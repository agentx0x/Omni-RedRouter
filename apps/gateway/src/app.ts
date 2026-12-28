import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import {
  classifyAutoModel,
  compileYamlProvider,
  estimateInputTokens,
  executePlan,
  ResponseCache,
  type ExecutionSummary,
  type IREvent,
} from '@omni/core';
import { signSessionToken, verifySessionToken } from '@omni/db';
import { applyMiddlewarePipeline } from '@omni/middleware';
import {
  collectAnthropicJsonResponse,
  collectGeminiJsonResponse,
  collectOpenAIJsonResponse,
  collectResponsesJsonResponse,
  decodeAnthropicMessagesRequest,
  decodeGeminiRequest,
  decodeOpenAIChatRequest,
  decodeOpenAIResponsesRequest,
  encodeAnthropicSSEChunk,
  encodeGeminiSSEChunk,
  encodeOpenAISSEChunk,
  encodeResponsesSSEChunk,
  translatePayload,
  type WireFormat,
} from '@omni/surfaces';
import { generateWorkBuddyClientConfig } from '@omni/providers-builtin';
import type { OmniRuntime } from './runtime.ts';

export function createGatewayApp(runtime: OmniRuntime, opts: { dashboardDistDir?: string; requireApiKey?: boolean } = {}) {
  const app = new Hono();
  app.use('*', cors());

  // --- Health ---
  app.get('/api/health', (c) => {
    const mem = process.memoryUsage();
    return c.json({
      status: 'ok',
      version: '0.1.0',
      uptimeSec: Math.floor((Date.now() - runtime.startedAt) / 1000),
      memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      providersLoaded: runtime.registry.list().length,
      connectionsCount: runtime.repos.listConnections().length,
    });
  });

  // --- Proxy Helper ---
  const authenticateProxy = (authHeader: string | undefined, xApiKey: string | undefined, endpointId: string) => {
    const raw = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : xApiKey?.trim();
    if (!raw) {
      if (opts.requireApiKey) return { ok: false as const, error: 'Missing API key' };
      return { ok: true as const, apiKeyId: undefined };
    }
    const verified = runtime.repos.verifyApiKey(raw);
    if (!verified) {
      if (opts.requireApiKey) return { ok: false as const, error: 'Invalid API key' };
      return { ok: true as const, apiKeyId: undefined };
    }
    if (verified.endpointId && verified.endpointId !== endpointId) {
      return { ok: false as const, error: 'API key is not scoped to this endpoint' };
    }
    return { ok: true as const, apiKeyId: verified.id };
  };

  const handleOpenAIChat = async (c: import('hono').Context, slug: string) => {
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.openai === false) {
      return c.json({ error: { message: `OpenAI Chat surface is disabled on endpoint "${ep.slug}"`, type: 'surface_disabled' } }, 403);
    }
    const auth = authenticateProxy(c.req.header('authorization'), c.req.header('x-api-key'), ep.id);
    if (!auth.ok) return c.json({ error: { message: auth.error, type: 'auth_error' } }, 401);

    const body = (await c.req.json()) as Record<string, unknown>;
    const bypass =
      c.req.header('x-omni-savers') === 'off' || c.req.header('x-9router-token-saver') === 'off';
    const reqModel = String(body.model || ep.defaultModel || '');
    let irReq = decodeOpenAIChatRequest({ ...body, model: reqModel }, {
      endpointId: ep.id,
      apiKeyId: auth.apiKeyId,
      sessionId: c.req.header('x-omni-session-id') ?? undefined,
      bypassSavers: bypass,
    });

    const mw = applyMiddlewarePipeline(irReq, ep.middleware);
    irReq = mw.request;

    // Smart Auto-Router when model === 'auto'
    if (irReq.model === 'auto') {
      const autoCfg = runtime.repos.getSetting<{ fast: string; balanced: string; reasoning: string }>('auto_router') ?? {
        fast: 'inferway/inferway/mimo-v2.6-flash',
        balanced: 'workbuddy/glm-5',
        reasoning: 'workbuddy/deepseek-v3.2',
      };
      const decision = classifyAutoModel(irReq, autoCfg);
      irReq = { ...irReq, model: decision.selectedModel };
    }

    // Response Cache check (skip if X-Omni-Cache: off)
    const cacheKey = c.req.header('x-omni-cache') === 'off' ? null : ResponseCache.computeKey(irReq);
    if (cacheKey && !irReq.stream) {
      const hit = runtime.cache.get(cacheKey);
      if (hit) {
        c.header('X-Omni-Cache', 'HIT');
        return c.json({
          id: `chatcmpl_cache_${crypto.randomBytes(4).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: hit.model,
          choices: [{ index: 0, message: { role: 'assistant', content: hit.text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      }
    }

    const plan = runtime.planner.buildPlan({
      requestedModel: irReq.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      sessionId: irReq.metadata.sessionId,
    });

    const onSummary = (summary: ExecutionSummary) => {
      runtime.repos.recordRequest({
        id: irReq.metadata.requestId,
        ts: Date.now(),
        endpointId: ep.id,
        apiKeyId: auth.apiKeyId ?? null,
        requestedModel: irReq.model,
        servedProvider: summary.servedProvider,
        servedConnectionId: summary.servedConnectionId,
        servedModel: summary.servedModel,
        inputTokens: summary.usage.input,
        outputTokens: summary.usage.output,
        savedTokens: mw.savedTokens,
        costUsd: 0,
        estimatedListUsd: ((summary.usage.input * 3 + summary.usage.output * 15) / 1_000_000),
        ttftMs: summary.ttftMs,
        totalMs: summary.totalMs,
        status: summary.status,
        errorClass: summary.errorClass,
        attempts: summary.attempts,
        metadata: { appliedMiddleware: mw.applied },
      });
    };

    const events = executePlan({
      request: irReq,
      candidates: plan.candidates,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
      onSummary,
    });

    if (!irReq.stream) {
      const res = await collectOpenAIJsonResponse(events, irReq.model);
      if (cacheKey && res.status === 200) {
        const msgText = (res.body as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content;
        if (typeof msgText === 'string' && msgText.length > 0) {
          runtime.cache.set(cacheKey, {
            text: msgText,
            model: irReq.model,
            providerId: 'cached',
            inputTokens: 0,
            outputTokens: 0,
            cachedAt: Date.now(),
          });
        }
      }
      c.header('X-Omni-Cache', 'MISS');
      return c.json(res.body, res.status as 200);
    }

    const state = {
      id: `chatcmpl_${crypto.randomBytes(6).toString('hex')}`,
      model: irReq.model,
      created: Math.floor(Date.now() / 1000),
    };
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const ev of events) {
            const chunk = encodeOpenAISSEChunk(ev, state);
            if (chunk) controller.enqueue(encoder.encode(chunk));
          }
        } finally {
          controller.close();
        }
      },
    });
    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  };

  const handleAnthropicMessages = async (c: import('hono').Context, slug: string) => {
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.anthropic === false) {
      return c.json({ type: 'error', error: { type: 'permission_error', message: `Anthropic Messages surface is disabled on endpoint "${ep.slug}"` } }, 403);
    }
    const auth = authenticateProxy(c.req.header('authorization'), c.req.header('x-api-key'), ep.id);
    if (!auth.ok) return c.json({ type: 'error', error: { type: 'authentication_error', message: auth.error } }, 401);

    const body = (await c.req.json()) as Record<string, unknown>;
    const bypass =
      c.req.header('x-omni-savers') === 'off' || c.req.header('x-9router-token-saver') === 'off';
    const reqModel = String(body.model || ep.defaultModel || '');
    let irReq = decodeAnthropicMessagesRequest({ ...body, model: reqModel }, {
      endpointId: ep.id,
      apiKeyId: auth.apiKeyId,
      sessionId: c.req.header('x-omni-session-id') ?? undefined,
      bypassSavers: bypass,
    });

    const mw = applyMiddlewarePipeline(irReq, ep.middleware);
    irReq = mw.request;

    // Smart Auto-Router when model === 'auto'
    if (irReq.model === 'auto') {
      const autoCfg = runtime.repos.getSetting<{ fast: string; balanced: string; reasoning: string }>('auto_router') ?? {
        fast: 'inferway/inferway/mimo-v2.6-flash',
        balanced: 'workbuddy/glm-5',
        reasoning: 'workbuddy/deepseek-v3.2',
      };
      const decision = classifyAutoModel(irReq, autoCfg);
      irReq = { ...irReq, model: decision.selectedModel };
    }

    // Response Cache check (skip if X-Omni-Cache: off)
    const cacheKey = c.req.header('x-omni-cache') === 'off' ? null : ResponseCache.computeKey(irReq);
    if (cacheKey && !irReq.stream) {
      const hit = runtime.cache.get(cacheKey);
      if (hit) {
        c.header('X-Omni-Cache', 'HIT');
        return c.json({
          id: `chatcmpl_cache_${crypto.randomBytes(4).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: hit.model,
          choices: [{ index: 0, message: { role: 'assistant', content: hit.text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      }
    }

    const plan = runtime.planner.buildPlan({
      requestedModel: irReq.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      sessionId: irReq.metadata.sessionId,
    });

    const onSummary = (summary: ExecutionSummary) => {
      runtime.repos.recordRequest({
        id: irReq.metadata.requestId,
        ts: Date.now(),
        endpointId: ep.id,
        apiKeyId: auth.apiKeyId ?? null,
        requestedModel: irReq.model,
        servedProvider: summary.servedProvider,
        servedConnectionId: summary.servedConnectionId,
        servedModel: summary.servedModel,
        inputTokens: summary.usage.input,
        outputTokens: summary.usage.output,
        savedTokens: mw.savedTokens,
        costUsd: 0,
        estimatedListUsd: ((summary.usage.input * 3 + summary.usage.output * 15) / 1_000_000),
        ttftMs: summary.ttftMs,
        totalMs: summary.totalMs,
        status: summary.status,
        errorClass: summary.errorClass,
        attempts: summary.attempts,
        metadata: { appliedMiddleware: mw.applied },
      });
    };

    const events = executePlan({
      request: irReq,
      candidates: plan.candidates,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
      onSummary,
    });

    if (!irReq.stream) {
      const res = await collectAnthropicJsonResponse(events, irReq.model);
      return c.json(res.body, res.status as 200);
    }

    const state = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      model: irReq.model,
      textBlockStarted: false,
      usageOut: 0,
    };
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const ev of events) {
            const chunk = encodeAnthropicSSEChunk(ev, state);
            if (chunk) controller.enqueue(encoder.encode(chunk));
          }
        } finally {
          controller.close();
        }
      },
    });
    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  };

  const handleListModels = (c: import('hono').Context) => {
    const models: Array<{ id: string; object: string; owned_by: string }> = [];
    for (const combo of runtime.repos.listCombos()) {
      if (combo.enabled) {
        models.push({ id: `combo/${combo.name}`, object: 'model', owned_by: 'omni-combo' });
      }
    }
    for (const entry of runtime.registry.list()) {
      for (const m of entry.module.staticModels) {
        models.push({ id: `${entry.module.manifest.id}/${m.id}`, object: 'model', owned_by: entry.module.manifest.id });
      }
    }
    return c.json({ object: 'list', data: models });
  };

  // Default /v1/* routes
  app.post('/v1/chat/completions', (c) => handleOpenAIChat(c, 'default'));
  app.post('/v1/messages', (c) => handleAnthropicMessages(c, 'default'));
  app.post('/v1/messages/count_tokens', async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const ir = decodeAnthropicMessagesRequest(body);
    return c.json({ input_tokens: estimateInputTokens(ir) });
  });
  app.get('/v1/models', handleListModels);

  // Custom Endpoint /e/:slug/v1/* routes
  app.post('/e/:slug/v1/chat/completions', (c) => handleOpenAIChat(c, c.req.param('slug')));
  app.post('/e/:slug/v1/messages', (c) => handleAnthropicMessages(c, c.req.param('slug')));
  app.post('/e/:slug/v1/messages/count_tokens', async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const ir = decodeAnthropicMessagesRequest(body);
    return c.json({ input_tokens: estimateInputTokens(ir) });
  });
  app.get('/e/:slug/v1/models', handleListModels);

  // --- OpenAI Responses Surface (/v1/responses & /e/:slug/v1/responses) ---
  const handleResponses = async (c: import('hono').Context, slug: string) => {
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.responses === false && ep.slug !== 'default') {
      return c.json({ error: { message: `OpenAI Responses surface is disabled on endpoint "${ep.slug}"`, type: 'surface_disabled' } }, 403);
    }
    const auth = authenticateProxy(c.req.header('authorization'), c.req.header('x-api-key'), ep.id);
    if (!auth.ok) return c.json({ error: { message: auth.error, type: 'auth_error' } }, 401);
    const body = (await c.req.json()) as Record<string, unknown>;
    const reqModel = String(body.model || ep.defaultModel || '');
    const mw = applyMiddlewarePipeline(
      decodeOpenAIResponsesRequest({ ...body, model: reqModel }, { endpointId: ep.id, apiKeyId: auth.apiKeyId }),
      ep.middleware
    );
    const plan = runtime.planner.buildPlan({
      requestedModel: mw.request.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
    });
    const events = executePlan({
      request: mw.request,
      candidates: plan.candidates,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
    });
    if (!mw.request.stream) {
      const res = await collectResponsesJsonResponse(events, mw.request.model);
      return c.json(res.body, res.status as 200);
    }
    const state = { id: `resp_${crypto.randomBytes(6).toString('hex')}`, model: mw.request.model };
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(ctrl) {
          for await (const ev of events) {
            const chunk = encodeResponsesSSEChunk(ev, state);
            if (chunk) ctrl.enqueue(enc.encode(chunk));
          }
          ctrl.close();
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } }
    );
  };
  app.post('/v1/responses', (c) => handleResponses(c, 'default'));
  app.post('/e/:slug/v1/responses', (c) => handleResponses(c, c.req.param('slug')));

  // --- Google Gemini v1beta Surface (/v1beta/models/:modelAction) ---
  app.post('/v1beta/models/:modelAction', async (c) => {
    const raw = c.req.param('modelAction');
    const [modelPart = '', action = 'generateContent'] = raw.split(':');
    const isStream = action === 'streamGenerateContent';
    const body = (await c.req.json()) as Record<string, unknown>;
    const ep = runtime.repos.getEndpointBySlug('default')!;
    const irReq = decodeGeminiRequest(modelPart || ep.defaultModel, body, isStream, { endpointId: ep.id });
    const plan = runtime.planner.buildPlan({
      requestedModel: irReq.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
    });
    const events = executePlan({
      request: irReq,
      candidates: plan.candidates,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
    });
    if (!isStream) {
      const res = await collectGeminiJsonResponse(events);
      return c.json(res.body, res.status as 200);
    }
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(ctrl) {
          for await (const ev of events) {
            const chunk = encodeGeminiSSEChunk(ev);
            if (chunk) ctrl.enqueue(enc.encode(chunk));
          }
          ctrl.close();
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } }
    );
  });

  // --- Prometheus /metrics ---
  app.get('/metrics', (c) => {
    const now = Date.now();
    const stats = runtime.repos.getOverviewStats(now - 24 * 3600_000);
    const mem = process.memoryUsage();
    const openBreakers = runtime.breakers.listOpen(now).length;
    const lines = [
      '# HELP omni_requests_24h_total Total proxy requests in the last 24h',
      '# TYPE omni_requests_24h_total gauge',
      `omni_requests_24h_total ${stats.requests}`,
      '# HELP omni_failovers_24h_total Seamless failovers in the last 24h',
      '# TYPE omni_failovers_24h_total gauge',
      `omni_failovers_24h_total ${stats.failovers}`,
      '# HELP omni_tokens_24h_total Tokens processed in the last 24h',
      '# TYPE omni_tokens_24h_total gauge',
      `omni_tokens_24h_total{dir="input"} ${stats.inputTokens}`,
      `omni_tokens_24h_total{dir="output"} ${stats.outputTokens}`,
      `omni_tokens_24h_total{dir="saved"} ${stats.savedTokens}`,
      '# HELP omni_open_circuit_breakers Number of currently open circuit breakers',
      '# TYPE omni_open_circuit_breakers gauge',
      `omni_open_circuit_breakers ${openBreakers}`,
      '# HELP omni_memory_rss_bytes Process resident set size in bytes',
      '# TYPE omni_memory_rss_bytes gauge',
      `omni_memory_rss_bytes ${mem.rss}`,
    ];
    return new Response(lines.join('\n') + '\n', { headers: { 'Content-Type': 'text/plain; version=0.0.4' } });
  });

  // --- Admin: Interactive Translator Workbench & Alert Webhooks ---
  app.post('/api/admin/translate', async (c) => {
    const { from, to, payload } = (await c.req.json()) as {
      from: WireFormat;
      to: WireFormat;
      payload: Record<string, unknown>;
    };
    return c.json(translatePayload(from, to, payload));
  });

  app.get('/api/admin/alerts', (c) => {
    return c.json({ channels: runtime.repos.getSetting('alert_channels') ?? [] });
  });

  app.post('/api/admin/alerts', async (c) => {
    const { channels } = (await c.req.json()) as { channels: unknown[] };
    runtime.repos.setSetting('alert_channels', channels);
    runtime.syncAlertsFromDb();
    return c.json({ ok: true, count: channels.length });
  });

  // --- Auth & Multi-User RBAC ---
  app.get('/api/auth/status', (c) => {
    const totalUsers = runtime.repos.countUsers();
    const cookie = c.req.header('cookie') ?? '';
    const match = cookie.match(/omni_session=([^;]+)/);
    const session = match?.[1] ? verifySessionToken<{ id: string; username: string; role: string }>(match[1], runtime.sessionSecret) : null;
    return c.json({ needsSetup: totalUsers === 0, authenticated: Boolean(session), user: session });
  });

  app.post('/api/auth/setup', async (c) => {
    if (runtime.repos.countUsers() > 0) return c.json({ error: 'Setup already completed' }, 400);
    const { username, password } = (await c.req.json()) as { username: string; password: string };
    if (!username || !password || password.length < 6) return c.json({ error: 'Password must be at least 6 chars' }, 400);
    const user = runtime.repos.createUser({ username, password, role: 'admin' });
    const token = signSessionToken({ ...user, exp: Date.now() + 7 * 86400_000 }, runtime.sessionSecret);
    c.header('Set-Cookie', `omni_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
    return c.json({ ok: true, user }, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const { username, password } = (await c.req.json()) as { username: string; password: string };
    const user = runtime.repos.verifyUserLogin(username, password);
    if (!user) return c.json({ error: 'Invalid credentials' }, 401);
    const token = signSessionToken({ ...user, exp: Date.now() + 7 * 86400_000 }, runtime.sessionSecret);
    c.header('Set-Cookie', `omni_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=604800`);
    return c.json({ ok: true, user });
  });

  app.post('/api/auth/logout', (c) => {
    c.header('Set-Cookie', 'omni_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
    return c.json({ ok: true });
  });

  app.get('/api/admin/users', (c) => c.json({ users: runtime.repos.listUsers() }));
  app.post('/api/admin/users', async (c) => {
    const body = (await c.req.json()) as { username: string; password: string; role: 'admin' | 'operator' | 'viewer' };
    return c.json({ user: runtime.repos.createUser(body) }, 201);
  });
  app.delete('/api/admin/users/:id', (c) => c.json({ ok: runtime.repos.deleteUser(c.req.param('id')) }));

  // --- Cache Stats & Encrypted Backup ---
  app.get('/api/admin/cache', (c) => c.json(runtime.cache.getStats()));
  app.get('/api/admin/backup/export', (c) => {
    return c.json({ encryptedBundle: runtime.repos.exportBackupBundle(), exportedAt: Date.now() });
  });

  // --- Built-in MCP Server Bridge (JSON-RPC 2.0) ---
  app.post('/mcp', async (c) => {
    const req = (await c.req.json()) as { jsonrpc?: string; id?: unknown; method: string; params?: Record<string, unknown> };
    const id = req.id ?? null;

    if (req.method === 'initialize') {
      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'omni-redrouter-mcp', version: '0.1.0' },
          capabilities: { tools: {} },
        },
      });
    }

    if (req.method === 'tools/list') {
      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            { name: 'omni_route_status', description: 'Get 24h gateway usage, memory RSS, and open circuit breakers', inputSchema: { type: 'object', properties: {} } },
            { name: 'omni_list_providers', description: 'List installed provider plugins and connected accounts count', inputSchema: { type: 'object', properties: {} } },
            {
              name: 'omni_dry_run',
              description: 'Simulate which provider account would serve a model or combo right now',
              inputSchema: { type: 'object', properties: { model: { type: 'string' } }, required: ['model'] },
            },
          ],
        },
      });
    }

    if (req.method === 'tools/call') {
      const name = String(req.params?.name ?? '');
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      let payload: unknown = {};
      if (name === 'omni_route_status') {
        payload = {
          stats24h: runtime.repos.getOverviewStats(Date.now() - 24 * 3600_000),
          cache: runtime.cache.getStats(),
          openBreakers: runtime.breakers.listOpen(),
          memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        };
      } else if (name === 'omni_list_providers') {
        payload = { total: runtime.registry.list().length, connections: runtime.repos.listConnections().length };
      } else if (name === 'omni_dry_run') {
        const plan = runtime.planner.buildPlan({
          requestedModel: String(args.model ?? 'combo/coding-max'),
          connections: runtime.repos.listConnections(),
          combos: runtime.repos.listCombos(),
          registry: runtime.registry,
          budget: runtime.budget,
          breakers: runtime.breakers,
        });
        payload = {
          candidates: plan.candidates.map((x) => ({ label: x.connection.label, providerId: x.providerId, model: x.model })),
          skipped: plan.skipped,
        };
      }
      return c.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
      });
    }

    return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } });
  });

  // --- Admin API: One-Glance Overview ---
  app.get('/api/admin/overview', (c) => {
    const now = Date.now();
    const since24h = now - 24 * 3600_000;
    const stats = runtime.repos.getOverviewStats(since24h);
    const byProvider = runtime.repos.getUsageByProvider(since24h);
    const series = runtime.repos.getTimeSeries(since24h);
    const connections = runtime.repos.listConnections().map((conn) => {
      const windows = runtime.budget.getScopeStatuses(`account:${conn.id}`, now);
      const snapshots = runtime.repos.listQuotaSnapshots(conn.id);
      const maxUtil = windows.length > 0 ? Math.max(...windows.map((w) => w.utilization)) : 0;
      return {
        id: conn.id,
        providerId: conn.providerId,
        label: conn.label,
        priority: conn.priority,
        enabled: conn.enabled,
        status: conn.status,
        lastError: conn.lastError,
        utilization: Math.min(1, maxUtil),
        isDraining: windows.some((w) => w.isDraining),
        windows,
        snapshots,
      };
    });
    const budgets = runtime.repos.listBudgets().map((b) => ({
      ...b,
      statuses: runtime.budget.getScopeStatuses(`${b.scopeKind}:${b.scopeId}`, now),
    }));
    const recentLogs = runtime.repos.listRequestLogs(30);
    const mem = process.memoryUsage();
    return c.json({
      stats,
      byProvider,
      series,
      connections,
      budgets,
      openBreakers: runtime.breakers.listOpen(now),
      recentLogs,
      system: {
        uptimeSec: Math.floor((now - runtime.startedAt) / 1000),
        memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        providersCount: runtime.registry.list().length,
        combosCount: runtime.repos.listCombos().length,
        endpointsCount: runtime.repos.listEndpoints().length,
      },
    });
  });

  // Live SSE Event Stream for Dashboard
  app.get('/api/admin/events', (c) => {
    return streamSSE(c, async (stream) => {
      for (const ev of runtime.eventBus.getRecent().slice(-15)) {
        await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
      }
      const unsub = runtime.eventBus.subscribe((ev) => {
        void stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
      });
      const hb = setInterval(() => {
        void stream.writeSSE({ event: 'heartbeat', data: JSON.stringify({ ts: Date.now() }) });
      }, 15_000);
      stream.onAbort(() => {
        clearInterval(hb);
        unsub();
      });
      await new Promise(() => {});
    });
  });

  // --- Providers & Plugins ---
  app.get('/api/admin/providers', (c) => {
    const conns = runtime.repos.listConnections();
    const list = runtime.registry.list().map((entry) => ({
      manifest: entry.module.manifest,
      source: entry.module.source ?? 'builtin',
      staticModels: entry.module.staticModels,
      loadedAt: entry.loadedAt,
      accountsCount: conns.filter((x) => x.providerId === entry.module.manifest.id).length,
      hasOAuth: Boolean(entry.module.oauth?.startPoll),
      hasQuotaSync: Boolean(entry.module.fetchQuota),
    }));
    return c.json({ providers: list, errors: runtime.registry.getErrors() });
  });

  app.post('/api/admin/plugins/yaml', async (c) => {
    const { yaml } = (await c.req.json()) as { yaml: string };
    try {
      const mod = compileYamlProvider(yaml);
      fs.mkdirSync(runtime.pluginsDir, { recursive: true });
      const filePath = path.join(runtime.pluginsDir, `${mod.manifest.id}.provider.yaml`);
      fs.writeFileSync(filePath, yaml, 'utf8');
      runtime.registry.register(mod, filePath);
      return c.json({ ok: true, id: mod.manifest.id, name: mod.manifest.name, filePath });
    } catch (e) {
      return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  app.post('/api/admin/plugins/reload', async (c) => {
    const result = await runtime.registry.loadDirectory(runtime.pluginsDir);
    return c.json(result);
  });

  // --- Connections / Multi-Account ---
  app.get('/api/admin/connections', (c) => {
    const list = runtime.repos.listConnections().map((conn) => ({
      ...conn,
      credential: Object.fromEntries(
        Object.entries(conn.credential).map(([k, v]) => [
          k,
          k.toLowerCase().includes('key') || k.toLowerCase().includes('token')
            ? typeof v === 'string' && v.length > 8
              ? `${v.slice(0, 4)}••••${v.slice(-4)}`
              : '••••'
            : v,
        ])
      ),
    }));
    return c.json({ connections: list });
  });

  app.post('/api/admin/connections', async (c) => {
    const body = (await c.req.json()) as {
      providerId: string;
      label: string;
      priority?: number;
      credential: Record<string, unknown>;
      settings?: Record<string, unknown>;
    };
    const mod = runtime.registry.get(body.providerId);
    if (!mod) return c.json({ error: `Unknown provider: ${body.providerId}` }, 400);
    const created = runtime.repos.createConnection({
      providerId: mod.manifest.id,
      label: body.label,
      priority: body.priority,
      credential: body.credential,
      settings: body.settings,
    });
    runtime.syncBudgetsFromDb();
    return c.json({ connection: { ...created, credential: { masked: true } } }, 201);
  });

  app.patch('/api/admin/connections/:id', async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const updated = runtime.repos.updateConnection(c.req.param('id'), body);
    if (!updated) return c.json({ error: 'Not found' }, 404);
    runtime.syncBudgetsFromDb();
    return c.json({ ok: true, id: updated.id });
  });

  app.delete('/api/admin/connections/:id', (c) => {
    const ok = runtime.repos.deleteConnection(c.req.param('id'));
    runtime.syncBudgetsFromDb();
    return c.json({ ok });
  });

  app.post('/api/admin/connections/:id/test', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Not found' }, 404);
    const mod = runtime.registry.get(conn.providerId);
    if (!mod?.healthCheck) return c.json({ ok: true, latencyMs: 0, message: 'No healthCheck implemented' });
    const res = await mod.healthCheck({
      connectionId: conn.id,
      providerId: conn.providerId,
      credential: conn.credential,
      settings: conn.settings,
      fetch: runtime.fetchImpl,
    });
    runtime.repos.updateConnection(conn.id, {
      status: res.ok ? 'healthy' : 'degraded',
      lastError: res.ok ? null : res.message ?? 'Health check failed',
    });
    return c.json(res);
  });

  app.post('/api/admin/connections/:id/sync-quota', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Not found' }, 404);
    const mod = runtime.registry.get(conn.providerId);
    if (!mod?.fetchQuota) return c.json({ snapshots: [] });
    const snaps = await mod.fetchQuota({
      connectionId: conn.id,
      providerId: conn.providerId,
      credential: conn.credential,
      settings: conn.settings,
      fetch: runtime.fetchImpl,
    });
    const now = Date.now();
    for (const s of snaps) {
      runtime.repos.upsertQuotaSnapshot({
        connectionId: conn.id,
        windowKey: s.windowKey,
        used: s.used,
        limitVal: s.limitVal,
        unit: s.unit,
        resetAt: s.resetAt,
        inferred: Boolean(s.inferred),
        updatedAt: now,
      });
    }
    return c.json({ snapshots: snaps });
  });

  // OAuth start/poll (e.g. WorkBuddy)
  app.post('/api/admin/oauth/:provider/start', async (c) => {
    const mod = runtime.registry.get(c.req.param('provider'));
    if (!mod?.oauth?.startPoll) return c.json({ error: 'OAuth poll not supported for this provider' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { region?: string };
    const result = await mod.oauth.startPoll({ region: body.region, fetch: runtime.fetchImpl });
    return c.json(result);
  });

  app.post('/api/admin/oauth/:provider/poll', async (c) => {
    const mod = runtime.registry.get(c.req.param('provider'));
    if (!mod?.oauth?.checkPoll) return c.json({ error: 'OAuth poll not supported' }, 400);
    const body = (await c.req.json()) as { pollToken: string; region?: string };
    const result = await mod.oauth.checkPoll({ pollToken: body.pollToken, region: body.region, fetch: runtime.fetchImpl });
    return c.json(result);
  });

  // --- Combos & Dry-Run ---
  app.get('/api/admin/combos', (c) => c.json({ combos: runtime.repos.listCombos() }));
  app.post('/api/admin/combos', async (c) => {
    const body = (await c.req.json()) as Parameters<typeof runtime.repos.upsertCombo>[0];
    return c.json({ combo: runtime.repos.upsertCombo(body) }, 201);
  });
  app.delete('/api/admin/combos/:id', (c) => c.json({ ok: runtime.repos.deleteCombo(c.req.param('id')) }));

  app.post('/api/admin/routes/dry-run', async (c) => {
    const body = (await c.req.json()) as { model: string; sessionId?: string };
    const plan = runtime.planner.buildPlan({
      requestedModel: body.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      sessionId: body.sessionId,
    });
    return c.json({
      continuationMode: plan.continuationMode,
      candidates: plan.candidates.map((x) => ({
        connectionId: x.connection.id,
        label: x.connection.label,
        providerId: x.providerId,
        model: x.model,
        stepIndex: x.stepIndex,
      })),
      skipped: plan.skipped,
    });
  });

  // --- Endpoints & CLI Tool Snippets ---
  app.get('/api/admin/endpoints', (c) => c.json({ endpoints: runtime.repos.listEndpoints() }));
  app.post('/api/admin/endpoints', async (c) => {
    const body = (await c.req.json()) as Parameters<typeof runtime.repos.upsertEndpoint>[0];
    return c.json({ endpoint: runtime.repos.upsertEndpoint(body) }, 201);
  });
  app.delete('/api/admin/endpoints/:id', (c) => c.json({ ok: runtime.repos.deleteEndpoint(c.req.param('id')) }));

  app.get('/api/admin/endpoints/:slug/snippets', (c) => {
    const slug = c.req.param('slug');
    const ep = runtime.repos.getEndpointBySlug(slug);
    const origin = new URL(c.req.url).origin;
    const base = slug === 'default' ? origin : `${origin}/e/${slug}`;
    const model = ep?.defaultModel || 'combo/coding-max';
    const key = '<YOUR_OMNI_API_KEY>';
    return c.json({
      baseUrl: `${base}/v1`,
      openaiBaseUrl: `${base}/v1`,
      anthropicBaseUrl: base,
      surfaces: ep?.surfaces ?? { openai: true, anthropic: true, responses: false, gemini: false },
      snippets: {
        claudeCode: `export ANTHROPIC_BASE_URL="${base}"\nexport ANTHROPIC_AUTH_TOKEN="${key}"\nexport ANTHROPIC_MODEL="${model}"\nclaude`,
        codex: `export OPENAI_BASE_URL="${base}/v1"\nexport OPENAI_API_KEY="${key}"\ncodex --model ${model}`,
        cursor: `Base URL: ${base}/v1\nAPI Key: ${key}\nModel: ${model}`,
        workbuddy: generateWorkBuddyClientConfig({ baseUrl: base, apiKey: key, model }),
        curl: `curl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}],"stream":true}'`,
        anthropicCurl: `curl ${base}/v1/messages \\\n  -H "x-api-key: ${key}" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","max_tokens":1024,"messages":[{"role":"user","content":"Hello"}],"stream":true}'`,
      },
    });
  });

  // --- API Keys ---
  app.get('/api/admin/keys', (c) => c.json({ keys: runtime.repos.listApiKeys() }));
  app.post('/api/admin/keys', async (c) => {
    const body = (await c.req.json()) as { label: string; endpointId?: string | null; scopes?: string[] };
    const created = runtime.repos.createApiKey(body);
    return c.json(created, 201);
  });
  app.delete('/api/admin/keys/:id', (c) => c.json({ ok: runtime.repos.deleteApiKey(c.req.param('id')) }));

  // --- Budgets ---
  app.get('/api/admin/budgets', (c) => {
    const now = Date.now();
    const list = runtime.repos.listBudgets().map((b) => ({
      ...b,
      statuses: runtime.budget.getScopeStatuses(`${b.scopeKind}:${b.scopeId}`, now),
    }));
    return c.json({ budgets: list });
  });
  app.post('/api/admin/budgets', async (c) => {
    const body = (await c.req.json()) as Parameters<typeof runtime.repos.upsertBudget>[0];
    const saved = runtime.repos.upsertBudget(body);
    runtime.syncBudgetsFromDb();
    return c.json({ budget: saved }, 201);
  });
  app.delete('/api/admin/budgets/:id', (c) => {
    const ok = runtime.repos.deleteBudget(c.req.param('id'));
    runtime.syncBudgetsFromDb();
    return c.json({ ok });
  });

  // --- Logs ---
  app.get('/api/admin/logs', (c) => {
    const limit = Math.min(500, Number(c.req.query('limit') ?? 100));
    return c.json({ logs: runtime.repos.listRequestLogs(limit) });
  });

  // --- Static Dashboard Serving (Single-Port Production) ---
  const distDir = opts.dashboardDistDir;
  if (distDir && fs.existsSync(distDir)) {
    const MIME: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.json': 'application/json',
      '.woff2': 'font/woff2',
    };
    app.get('*', (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath);
      const data = fs.readFileSync(filePath);
      return new Response(data, {
        headers: {
          'Content-Type': MIME[ext] ?? 'application/octet-stream',
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        },
      });
    });
  }

  return app;
}
