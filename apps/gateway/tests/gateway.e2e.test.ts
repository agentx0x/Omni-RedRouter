import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGatewayApp } from '../src/app.ts';
import { OmniRuntime } from '../src/runtime.ts';

async function authCookie(app: ReturnType<typeof createGatewayApp>): Promise<string> {
  const res = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'testadminpassword' }),
  });
  return (res.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)?.[0] ?? '';
}

describe('@omni/gateway E2E', () => {
  it('routes through custom endpoint, fails over from WorkBuddy 11140 to Inferway, and updates one-glance overview', async () => {
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('codebuddy.ai')) {
        // WorkBuddy account 1 hits Tencent 11140 restriction
        return new Response(JSON.stringify({ code: 11140, message: 'Account restricted' }), { status: 400 });
      }
      if (url.includes('inferway.ai')) {
        const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
        if (!reqBody.stream) {
          return new Response(
            JSON.stringify({
              id: 'iw_1',
              model: 'inferway/qwen4-35b-a3b-uncensored',
              choices: [{ index: 0, message: { role: 'assistant', content: 'Seamless failover to Inferway!' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 42, completion_tokens: 12 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const sse =
          `data: ${JSON.stringify({ id: 'iw_1', model: 'inferway/qwen4-35b-a3b-uncensored', choices: [{ index: 0, delta: { content: 'Seamless failover to Inferway!' } }] })}\n\n` +
          `data: ${JSON.stringify({ id: 'iw_1', model: 'inferway/qwen4-35b-a3b-uncensored', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 42, completion_tokens: 12 } })}\n\n` +
          'data: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: true });
    const cookie = await authCookie(app);

    // 1. Add WorkBuddy + Inferway accounts via Admin API
    const r1 = await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'workbuddy', label: 'WB Main', priority: 1, credential: { region: 'intl', apiKey: 'wb_tok' } }),
    });
    expect(r1.status).toBe(201);

    const r2 = await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'inferway', label: 'Inferway Free #1', priority: 2, credential: { apiKey: 'inferway_live_abc' } }),
    });
    expect(r2.status).toBe(201);

    // 2. Create Combo: WorkBuddy -> Inferway
    await app.request('/api/admin/combos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        name: 'coding-max',
        steps: [
          { id: 's1', target: 'workbuddy/glm-5' },
          { id: 's2', target: 'inferway/inferway/qwen4-35b-a3b-uncensored' },
        ],
      }),
    });

    // 3. Create custom endpoint + API key
    const epRes = await app.request('/api/admin/endpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ slug: 'coding', name: 'My Coding API', defaultModel: 'combo/coding-max' }),
    });
    const epJson = (await epRes.json()) as { endpoint: { id: string } };
    const keyRes = await app.request('/api/admin/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ label: 'Cursor', endpointId: epJson.endpoint.id }),
    });
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // 4. Call custom endpoint without key -> 401
    const unauth = await app.request('/e/coding/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'combo/coding-max', messages: [{ role: 'user', content: 'Hi' }] }),
    });
    expect(unauth.status).toBe(401);

    // 5. Call custom endpoint with key -> fails over seamlessly from WorkBuddy to Inferway!
    const chatRes = await app.request('/e/coding/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawKey}` },
      body: JSON.stringify({ model: 'combo/coding-max', stream: false, messages: [{ role: 'user', content: 'Hi' }] }),
    });
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as { choices: Array<{ message: { content: string } }> };
    expect(chatJson.choices[0]!.message.content).toBe('Seamless failover to Inferway!');

    // 6. Verify One-Glance Overview reflects the request & failover
    const ovRes = await app.request('/api/admin/overview', { headers: { Cookie: cookie } });
    const ov = (await ovRes.json()) as { stats: { requests: number; failovers: number } };
    expect(ov.stats.requests).toBe(1);
    expect(ov.stats.failovers).toBe(1);

    runtime.close();
  });

  it('enforces per-account model hard caps with auto-failover, 429 hard stop, SQLite restart persistence, manual reset, pause, and global freeze', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-budget-e2e-'));
    const servedTokens: string[] = [];

    const mockFetch: typeof globalThis.fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      const auth = headers.get('authorization') ?? '';
      const which = auth.includes('wb_tok_1') ? 'acct1' : auth.includes('wb_tok_2') ? 'acct2' : 'unknown';
      servedTokens.push(which);
      const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
      const model = String(reqBody.model ?? 'glm-5');
      if (!reqBody.stream) {
        return new Response(
          JSON.stringify({
            id: `chat_${servedTokens.length}`,
            model,
            choices: [{ index: 0, message: { role: 'assistant', content: `Reply from ${which}` }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 150 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const sse =
        `data: ${JSON.stringify({ id: `chat_${servedTokens.length}`, model, choices: [{ index: 0, delta: { content: `Reply from ${which}` } }] })}\n\n` +
        `data: ${JSON.stringify({ id: `chat_${servedTokens.length}`, model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 100, completion_tokens: 150 } })}\n\n` +
        'data: [DONE]\n\n';
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };

    let runtime: OmniRuntime | null = null;
    try {
      runtime = new OmniRuntime({ dataDir: tmpDir, watchPlugins: false, fetchImpl: mockFetch });
      let app = createGatewayApp(runtime, { requireApiKey: false });
      const cookie = await authCookie(app);

      // 1. Add 2 WorkBuddy accounts
      await app.request('/api/admin/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ providerId: 'workbuddy', label: 'WB Primary', priority: 1, credential: { region: 'intl', apiKey: 'wb_tok_1' } }),
      });
      await app.request('/api/admin/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ providerId: 'workbuddy', label: 'WB Backup', priority: 2, credential: { region: 'intl', apiKey: 'wb_tok_2' } }),
      });

      // 2. Create a `provider_each` hard cap of 300 tokens/day on `glm-5`
      const bRes = await app.request('/api/admin/budgets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          scopeKind: 'provider_each',
          scopeId: 'workbuddy',
          models: ['glm-5'],
          mode: 'hard',
          drainAt: 0.8,
          windows: [{ id: 'daily-hard', kind: 'calendar', unit: 'tokens', limit: 300, calendarPeriod: 'day', resetTimeUtc: '00:00' }],
        }),
      });
      expect(bRes.status).toBe(201);
      const bCreated = (await bRes.json()) as { budgets: Array<{ id: string; scopeId: string }> };
      const budgetId = bCreated.budgets[0]!.id;
      expect(bCreated.budgets[0]!.scopeId).toBe('workbuddy::glm-5');

      // 3. Check enriched GET /api/admin/budgets has provider name, model, and account breakdown
      const listRes = await app.request('/api/admin/budgets', { headers: { Cookie: cookie } });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        globalFreeze: boolean;
        budgets: Array<{
          id: string;
          display: { providerName?: string; modelId?: string };
          accountBreakdown: Array<{ label: string; state: string }>;
          allCapped: boolean;
        }>;
      };
      expect(listJson.globalFreeze).toBe(false);
      expect(listJson.budgets[0]!.display.providerName).toContain('WorkBuddy');
      expect(listJson.budgets[0]!.display.modelId).toBe('glm-5');
      expect(listJson.budgets[0]!.accountBreakdown.length).toBe(2);

      // 4. Call #1 -> WB Primary (uses 250 / 300 -> capped!)
      const c1 = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'workbuddy/glm-5', stream: false, max_tokens: 200, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(c1.status).toBe(200);
      expect(servedTokens).toEqual(['acct1']);

      // 5. Call #2 -> auto-fails over to WB Backup!
      const c2 = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'workbuddy/glm-5', stream: false, max_tokens: 200, messages: [{ role: 'user', content: 'hi again' }] }),
      });
      expect(c2.status).toBe(200);
      expect(servedTokens).toEqual(['acct1', 'acct2']);

      // 6. Call #3 -> ALL accounts capped -> strict 429 hard stop!
      const c3 = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'workbuddy/glm-5', stream: false, max_tokens: 200, messages: [{ role: 'user', content: 'third' }] }),
      });
      expect(c3.status).toBe(429);
      expect(servedTokens).toEqual(['acct1', 'acct2']);

      // 7. Restart runtime on same SQLite DB -> still hard-capped (429)!
      runtime.close();
      runtime = new OmniRuntime({ dataDir: tmpDir, watchPlugins: false, fetchImpl: mockFetch });
      app = createGatewayApp(runtime, { requireApiKey: false });

      const c4AfterRestart = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'workbuddy/glm-5', stream: false, max_tokens: 200, messages: [{ role: 'user', content: 'after restart' }] }),
      });
      expect(c4AfterRestart.status).toBe(429);

      // 8. Manual reset restores capacity immediately
      const resetRes = await app.request(`/api/admin/budgets/${budgetId}/reset`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      expect(resetRes.status).toBe(200);
      const c5AfterReset = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'workbuddy/glm-5', stream: false, max_tokens: 200, messages: [{ role: 'user', content: 'after reset' }] }),
      });
      expect(c5AfterReset.status).toBe(200);

      // 9. Global Emergency Freeze blocks with 503 until unfrozen
      const freezeRes = await app.request('/api/admin/budgets/freeze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ frozen: true }),
      });
      expect(freezeRes.status).toBe(200);
      const frozenCall = await app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'workbuddy/glm-5', stream: false, messages: [{ role: 'user', content: 'frozen' }] }),
      });
      expect(frozenCall.status).toBe(503);

      await app.request('/api/admin/budgets/freeze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ frozen: false }),
      });

      // 10. Pause budget via PATCH
      const patchRes = await app.request(`/api/admin/budgets/${budgetId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ enabled: false }),
      });
      expect(patchRes.status).toBe(200);

      runtime.close();
      runtime = null;
    } finally {
      try {
        runtime?.close();
      } catch {
        // ignore close error
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // ignore transient Windows SQLite lock cleanup
      }
    }
  });

  it('routes /v1/embeddings and /v1/images/generations with API key auth and multi-account failover', async () => {
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      if (url.endsWith('/embeddings')) {
        if (auth.includes('key_primary')) {
          return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 });
        }
        return new Response(
          JSON.stringify({
            object: 'list',
            model: 'text-embedding-3-small',
            data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2, 0.3] }],
            usage: { prompt_tokens: 12, total_tokens: 12 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/images/generations')) {
        return new Response(
          JSON.stringify({
            created: 1700000000,
            data: [{ url: 'https://cdn.example.com/gen_1.png' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: true });
    const cookie = await authCookie(app);

    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'openai', label: 'OAI #1', priority: 1, credential: { apiKey: 'key_primary' } }),
    });
    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'openai', label: 'OAI #2', priority: 2, credential: { apiKey: 'key_backup' } }),
    });
    const keyRes = await app.request('/api/admin/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ label: 'Media App' }),
    });
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // Unauthenticated rejected
    expect(
      (
        await app.request('/v1/embeddings', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'openai/text-embedding-3-small', input: 'hello' }),
        })
      ).status
    ).toBe(401);

    // Embeddings fails over from 429 primary to backup
    const embRes = await app.request('/v1/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawKey}` },
      body: JSON.stringify({ model: 'openai/text-embedding-3-small', input: 'hello world' }),
    });
    expect(embRes.status).toBe(200);
    const embJson = (await embRes.json()) as { data: Array<{ embedding: number[] }> };
    expect(embJson.data[0]?.embedding).toEqual([0.1, 0.2, 0.3]);

    // Image generation succeeds
    const imgRes = await app.request('/v1/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawKey}` },
      body: JSON.stringify({ model: 'openai/dall-e-3', prompt: 'red router neon' }),
    });
    expect(imgRes.status).toBe(200);
    const imgJson = (await imgRes.json()) as { data: Array<{ url: string }> };
    expect(imgJson.data[0]?.url).toBe('https://cdn.example.com/gen_1.png');

    runtime.close();
  });

  it('routes /v1/audio/speech (TTS) and /v1/audio/transcriptions (STT) with failover and auth', async () => {
    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0x00]);
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      if (url.endsWith('/audio/speech')) {
        if (auth.includes('audio_primary')) {
          return new Response(JSON.stringify({ error: { message: 'rate limited' } }), { status: 429 });
        }
        return new Response(fakeMp3, { status: 200, headers: { 'Content-Type': 'audio/mpeg' } });
      }
      if (url.endsWith('/audio/transcriptions')) {
        return new Response(JSON.stringify({ text: 'Hello from Omni Whisper gateway' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: true });
    const cookie = await authCookie(app);

    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'openai', label: 'Audio #1', priority: 1, credential: { apiKey: 'audio_primary' } }),
    });
    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'openai', label: 'Audio #2', priority: 2, credential: { apiKey: 'audio_backup' } }),
    });
    const keyRes = await app.request('/api/admin/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ label: 'Voice App' }),
    });
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // Unauthenticated TTS blocked
    expect(
      (
        await app.request('/v1/audio/speech', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'openai/tts-1', voice: 'alloy', input: 'Hi' }),
        })
      ).status
    ).toBe(401);

    // TTS fails over from primary 429 to backup and returns MP3 bytes
    const ttsRes = await app.request('/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawKey}` },
      body: JSON.stringify({ model: 'openai/tts-1', voice: 'alloy', input: 'Hello Omni' }),
    });
    expect(ttsRes.status).toBe(200);
    expect(ttsRes.headers.get('content-type')).toContain('audio/mpeg');
    const outBytes = new Uint8Array(await ttsRes.arrayBuffer());
    expect(Array.from(outBytes)).toEqual(Array.from(fakeMp3));

    // STT multipart/form-data upload returns transcript JSON
    const form = new FormData();
    form.append('model', 'openai/whisper-1');
    form.append('file', new Blob([fakeMp3], { type: 'audio/mpeg' }), 'sample.mp3');
    const sttRes = await app.request('/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${rawKey}` },
      body: form,
    });
    expect(sttRes.status).toBe(200);
    const sttJson = (await sttRes.json()) as { text: string };
    expect(sttJson.text).toBe('Hello from Omni Whisper gateway');

    runtime.close();
  });

  it('fetches provider models, checks health across accounts, highlights partial/dead states, and isolates bad account models from chains', async () => {
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [{ id: 'live-model-ok' }, { id: 'live-model-partial' }, { id: 'live-model-dead' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/chat/completions')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { model?: string };
        if (body.model === 'live-model-dead') {
          return new Response(JSON.stringify({ error: { message: 'Model not found' } }), { status: 404 });
        }
        if (body.model === 'live-model-partial' && auth.includes('acct_1_key')) {
          return new Response(JSON.stringify({ error: { message: 'Model permission denied' } }), { status: 403 });
        }
        return new Response(
          JSON.stringify({
            id: 'chatcmpl_probe',
            object: 'chat.completion',
            model: body.model ?? 'unknown',
            choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: false });
    const cookie = await authCookie(app);

    const c1Res = await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'amd-tokenlab', label: 'AMD #1', priority: 1, credential: { apiKey: 'acct_1_key' } }),
    });
    const { connection: c1 } = (await c1Res.json()) as { connection: { id: string } };
    const c2Res = await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'amd-tokenlab', label: 'AMD #2', priority: 2, credential: { apiKey: 'acct_2_key' } }),
    });
    const { connection: c2 } = (await c2Res.json()) as { connection: { id: string } };

    // 1. Fetch live models
    const fetchRes = await app.request('/api/admin/providers/amd-tokenlab/models/fetch', {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    expect(fetchRes.status).toBe(200);
    const fetchJson = (await fetchRes.json()) as {
      ok: boolean;
      fetchedCount: number;
      matrix: { models: Array<{ id: string }> };
    };
    expect(fetchJson.ok).toBe(true);
    expect(fetchJson.fetchedCount).toBe(3);
    expect(fetchJson.matrix.models.map((m) => m.id)).toEqual(
      expect.arrayContaining(['live-model-ok', 'live-model-partial', 'live-model-dead'])
    );

    // Discovered models appear in /v1/models
    const v1ModelsRes = await app.request('/v1/models');
    const v1Models = (await v1ModelsRes.json()) as { data: Array<{ id: string }> };
    expect(v1Models.data.some((m) => m.id === 'amd-tokenlab/live-model-ok')).toBe(true);

    // 2. Check all three live models across both accounts
    for (const modelId of ['live-model-ok', 'live-model-partial', 'live-model-dead']) {
      const checkRes = await app.request('/api/admin/providers/amd-tokenlab/models/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ modelId }),
      });
      expect(checkRes.status).toBe(200);
    }

    const matrixRes = await app.request('/api/admin/providers/amd-tokenlab/models', {
      headers: { Cookie: cookie },
    });
    const matrix = (await matrixRes.json()) as {
      models: Array<{
        id: string;
        aggregate: string;
        aliveCount: number;
        deadCount: number;
        accounts: Array<{ connectionId: string; status: string; disabled: boolean }>;
      }>;
    };

    const mOk = matrix.models.find((m) => m.id === 'live-model-ok')!;
    const mPartial = matrix.models.find((m) => m.id === 'live-model-partial')!;
    const mDead = matrix.models.find((m) => m.id === 'live-model-dead')!;

    expect(mOk.aggregate).toBe('alive');
    expect(mOk.aliveCount).toBe(2);

    expect(mPartial.aggregate).toBe('partial');
    expect(mPartial.aliveCount).toBe(1);
    expect(mPartial.deadCount).toBe(1);
    expect(mPartial.accounts.find((a) => a.connectionId === c1.id)?.disabled).toBe(true);
    expect(mPartial.accounts.find((a) => a.connectionId === c2.id)?.disabled).toBe(false);

    expect(mDead.aggregate).toBe('dead');
    expect(mDead.deadCount).toBe(2);

    // 3. Dry-run proves AMD #1 is isolated/skipped for live-model-partial while AMD #2 stays active in chain,
    //    AND AMD #1 still serves live-model-ok normally!
    const dryPartialRes = await app.request('/api/admin/routes/dry-run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ model: 'amd-tokenlab/live-model-partial' }),
    });
    const dryPartial = (await dryPartialRes.json()) as {
      candidates: Array<{ connectionId: string }>;
      skipped: Array<{ connectionId: string; reason: string }>;
    };
    expect(dryPartial.candidates.map((x) => x.connectionId)).toEqual([c2.id]);
    expect(dryPartial.skipped.some((s) => s.connectionId === c1.id && s.reason.includes('disabled'))).toBe(true);

    const dryOkRes = await app.request('/api/admin/routes/dry-run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ model: 'amd-tokenlab/live-model-ok' }),
    });
    const dryOk = (await dryOkRes.json()) as { candidates: Array<{ connectionId: string }> };
    expect(dryOk.candidates.map((x) => x.connectionId)).toEqual([c1.id, c2.id]);

    // 4. Re-enabling AMD #1 manually puts it back in the pool
    const toggleRes = await app.request(`/api/admin/connections/${c1.id}/models`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ modelId: 'live-model-partial', disabled: false }),
    });
    expect(toggleRes.status).toBe(200);
    const dryAfterToggle = (await (
      await app.request('/api/admin/routes/dry-run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ model: 'amd-tokenlab/live-model-partial' }),
      })
    ).json()) as { candidates: Array<{ connectionId: string }> };
    expect(dryAfterToggle.candidates.map((x) => x.connectionId)).toEqual([c1.id, c2.id]);

    runtime.close();
  });

  it('persists smooth request rate pacing rules via admin API and paces burst /v1/chat/completions cleanly without 429s', async () => {
    const dispatchTimes: number[] = [];
    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/chat/completions')) {
        dispatchTimes.push(Date.now());
        return new Response(
          JSON.stringify({
            id: 'chatcmpl_paced',
            object: 'chat.completion',
            model: 'gpt-4o-mini',
            choices: [{ index: 0, message: { role: 'assistant', content: 'paced ok' }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: false });
    const cookie = await authCookie(app);

    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'openai', label: 'Paced OpenAI', priority: 1, credential: { apiKey: 'sk-test' } }),
    });

    // Save a smooth pacing rule via /api/admin/budgets (1 req / 0.1s = 100ms spacing, failover_then_queue, 5s max wait)
    const saveRes = await app.request('/api/admin/budgets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        scopeKind: 'provider_each',
        scopeId: 'openai',
        mode: 'hard',
        drainAt: 0.85,
        windows: [
          {
            id: 'rate-rpm',
            kind: 'rate',
            unit: 'requests',
            limit: 1,
            periodSeconds: 0.12,
            pacing: 'smooth',
            minIntervalMs: 120,
            overflow: 'failover_then_queue',
            maxQueueWaitMs: 5000,
          },
        ],
      }),
    });
    expect(saveRes.status).toBe(201);

    // Verify enriched budgets surface pacing metadata
    const listRes = await app.request('/api/admin/budgets', { headers: { Cookie: cookie } });
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      budgets: Array<{ windows: Array<{ pacing?: string; overflow?: string; maxQueueWaitMs?: number }> }>;
      totalQueued: number;
    };
    expect(listJson.budgets[0]?.windows[0]?.pacing).toBe('smooth');
    expect(listJson.budgets[0]?.windows[0]?.overflow).toBe('failover_then_queue');
    expect(listJson.budgets[0]?.windows[0]?.maxQueueWaitMs).toBe(5000);

    // Fire 3 concurrent chat requests — all 3 should return HTTP 200 (zero 429s) and be spaced >= 90ms apart
    const fireChat = () =>
      app.request('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'openai/gpt-4o-mini',
          stream: false,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });

    const responses = await Promise.all([fireChat(), fireChat(), fireChat()]);
    for (const r of responses) {
      expect(r.status).toBe(200);
    }
    expect(dispatchTimes).toHaveLength(3);
    expect(dispatchTimes[1]! - dispatchTimes[0]!).toBeGreaterThanOrEqual(90);
    expect(dispatchTimes[2]! - dispatchTimes[1]!).toBeGreaterThanOrEqual(90);

    runtime.close();
  });
});
