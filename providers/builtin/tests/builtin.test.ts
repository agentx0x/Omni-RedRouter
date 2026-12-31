import { describe, expect, it } from 'vitest';
import { PluginRegistry } from '@omni/core';
import { registerBuiltinProviders } from '../src/index.ts';

describe('@omni/providers-builtin', () => {
  it('registers WorkBuddy, Inferway, and all built-in 9Router providers cleanly', () => {
    const reg = new PluginRegistry();
    const count = registerBuiltinProviders(reg);
    expect(count).toBeGreaterThanOrEqual(100);
    expect(reg.get('workbuddy')?.manifest.id).toBe('workbuddy');
    expect(reg.get('inferway')?.manifest.id).toBe('inferway');
    expect(reg.get('searxng')?.manifest.id).toBe('searxng');
    expect(reg.get('cursor')?.manifest.id).toBe('cursor');
    expect(reg.get('selfhosted-stt')?.manifest.id).toBe('selfhosted-stt');
    expect(reg.get('wb')?.manifest.id).toBe('workbuddy');
    expect(reg.get('inferway')?.manifest.id).toBe('inferway');
    expect(reg.get('iw')?.manifest.id).toBe('inferway');
    expect(reg.get('openrouter')?.manifest.id).toBe('openrouter');
    expect(reg.get('amd-tokenlab')?.manifest.id).toBe('amd-tokenlab');
    expect(reg.get('tokenlab')?.manifest.id).toBe('amd-tokenlab');
    expect(reg.get('amd')?.manifest.id).toBe('amd-tokenlab');
    expect(reg.get('amd-tokenlab')?.manifest.website).toBe('https://notebooks.amd.com/tokenlab');
    expect(reg.get('adaption')?.manifest.id).toBe('adaption');
    expect(reg.get('adaptionlabs')?.manifest.id).toBe('adaption');
    expect(reg.get('adaption-labs')?.manifest.id).toBe('adaption');
    expect(reg.get('adaption')?.manifest.website).toBe('https://adaptionlabs.ai');
    expect(reg.get('vllm-sr')?.manifest.id).toBe('vllm-sr');
    expect(reg.get('vllmsr')?.manifest.id).toBe('vllm-sr');
    expect(reg.get('system-duo')?.manifest.id).toBe('vllm-sr');
    expect(reg.get('duo')?.manifest.id).toBe('vllm-sr');
    expect(reg.get('vllm-sr')?.manifest.signupUrl).toBe('https://app.vllm-sr.ai/keys');
    expect(reg.get('selfhosted-openai')?.manifest.id).toBe('selfhosted-openai');
  });

  it('configures Adaption Labs with OpenAI-compatible discovery, health check, and chat', async () => {
    const reg = new PluginRegistry();
    registerBuiltinProviders(reg);

    const mod = reg.get('adaption')!;
    expect(mod.manifest.authFields).toEqual([
      { name: 'apiKey', label: 'Adaption API Key', type: 'secret', required: true, placeholder: 'pt_live_...' },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.prod.adaptionlabs.ai/api/v1' },
    ]);
    expect(mod.staticModels?.map((m) => m.id)).toContain('glm-5.2');
    expect(mod.staticModels?.map((m) => m.id)).toContain('deepseek-v4-flash');
    expect(mod.staticModels?.map((m) => m.id)).toContain('qwen3.8-27b');

    const calls: Array<{ url: string; auth: string | null }> = [];
    const mockFetch: typeof globalThis.fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('authorization') });
      if (url.endsWith('/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'glm-5.2', context_length: 786432 }, { id: 'qwen3.8-27b' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-adaption-1',
          choices: [{ index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof globalThis.fetch;

    const ctx = {
      connectionId: 'c-adaption',
      providerId: 'adaption',
      credential: { apiKey: 'pt_live_test123' },
      settings: {},
      fetch: mockFetch,
    };

    const models = await mod.fetchModels!(ctx);
    expect(models.map((m) => m.id)).toEqual(['glm-5.2', 'qwen3.8-27b']);

    const health = await mod.healthCheck!(ctx);
    expect(health.ok).toBe(true);
    expect(health.modelsCount).toBe(2);

    const events = [];
    for await (const ev of mod.chat(
      {
        model: 'glm-5.2',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
        stream: false,
        metadata: { requestId: 'req-adaption-1' },
      },
      ctx
    )) {
      events.push(ev);
    }
    expect(events.some((e) => e.type === 'text.delta' && e.text === 'pong')).toBe(true);
    expect(calls[0]).toEqual({ url: 'https://api.prod.adaptionlabs.ai/api/v1/models', auth: 'Bearer pt_live_test123' });
    expect(calls[2]).toEqual({
      url: 'https://api.prod.adaptionlabs.ai/api/v1/chat/completions',
      auth: 'Bearer pt_live_test123',
    });
  });

  it('configures vLLM-SR (System Duo) with chat model filtering, key health check, reasoning stream, session header, and quota sync', async () => {
    const reg = new PluginRegistry();
    registerBuiltinProviders(reg);

    const mod = reg.get('vllm-sr')!;
    expect(mod.manifest.authFields).toEqual([
      { name: 'apiKey', label: 'System Duo API Key', type: 'secret', required: true, placeholder: 'sk-vsr-...' },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://app.vllm-sr.ai/v1' },
    ]);
    expect(mod.staticModels?.map((m) => m.id)).toEqual(['vllm-sr/auto', 'vllm-sr/norn-1', 'mobi']);

    const calls: Array<{ url: string; auth: string | null; sessionId: string | null }> = [];
    const mockFetch: typeof globalThis.fetch = (async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      calls.push({ url, auth: headers.get('authorization'), sessionId: headers.get('x-session-id') });
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'vllm-sr/mobius-1', object: 'model', owned_by: 'vllm-sr' },
              { id: 'vllm-sr/d3-ultra', alias_of: 'vllm-sr/mobius-1', object: 'model', owned_by: 'vllm-sr' },
              { id: 'vllm-sr/auto', object: 'model', owned_by: 'vllm-sr', system: 'two' },
              { id: 'mobi', object: 'model', owned_by: 'vllm-sr', system: 'two' },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/keys/self')) {
        if (headers.get('authorization') === 'Bearer sk-vsr-bad') {
          return new Response('', { status: 401 });
        }
        return new Response(JSON.stringify({ key_id: 'k1', status: 'active' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/keys/self/usage/s2')) {
        return new Response(
          JSON.stringify({
            quota: {
              tokens_today: 12500,
              tokens_per_day: 10_000_000_000,
              requests_today: 42,
              requests_per_day: 2_000_000,
              resets_at: '2027-01-01T00:00:00Z',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      const sse = [
        `data: ${JSON.stringify({ id: 'chatcmpl-vsr-1', model: 'moonshotai/kimi-k3.1-pro', choices: [{ delta: { reasoning: 'thinking...' } }] })}`,
        `data: ${JSON.stringify({ id: 'chatcmpl-vsr-1', model: 'moonshotai/kimi-k3.1-pro', choices: [{ delta: { content: 'ready' }, finish_reason: 'stop' }] })}`,
        'data: [DONE]',
      ].join('\n\n') + '\n\n';
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }) as typeof globalThis.fetch;

    const ctx = {
      connectionId: 'c-vsr',
      providerId: 'vllm-sr',
      credential: { apiKey: 'sk-vsr-testkey123' },
      settings: {},
      fetch: mockFetch,
    };

    const models = await mod.fetchModels!(ctx);
    expect(models.map((m) => m.id)).toEqual(['vllm-sr/auto', 'mobi']);

    const badHealth = await mod.healthCheck!({ ...ctx, credential: { apiKey: 'sk-vsr-bad' } });
    expect(badHealth.ok).toBe(false);
    expect(badHealth.message).toBe('HTTP 401');

    const health = await mod.healthCheck!(ctx);
    expect(health.ok).toBe(true);
    expect(health.modelsCount).toBe(2);

    const quota = await mod.fetchQuota!(ctx);
    expect(quota).toEqual([
      {
        windowKey: 'vllm-sr-daily-tokens',
        used: 12500,
        limitVal: 10_000_000_000,
        unit: 'tokens',
        resetAt: Date.parse('2027-01-01T00:00:00Z'),
        inferred: false,
      },
      {
        windowKey: 'vllm-sr-daily-requests',
        used: 42,
        limitVal: 2_000_000,
        unit: 'requests',
        resetAt: Date.parse('2027-01-01T00:00:00Z'),
        inferred: false,
      },
    ]);

    const events = [];
    for await (const ev of mod.chat(
      {
        model: 'vllm-sr/auto',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply ready' }] }],
        stream: true,
        metadata: { requestId: 'req-vsr-1', sessionId: 'sess-42' },
      },
      ctx
    )) {
      events.push(ev);
    }
    expect(events.some((e) => e.type === 'reasoning.delta' && e.text === 'thinking...')).toBe(true);
    expect(events.some((e) => e.type === 'text.delta' && e.text === 'ready')).toBe(true);
    const chatCall = calls.find((c) => c.url.endsWith('/chat/completions'));
    expect(chatCall).toEqual({
      url: 'https://app.vllm-sr.ai/v1/chat/completions',
      auth: 'Bearer sk-vsr-testkey123',
      sessionId: 'sess-42',
    });
  });

  it('supports fetchQuota for OpenRouter, DeepSeek, Kimi/Moonshot, and SiliconFlow', async () => {
    const reg = new PluginRegistry();
    registerBuiltinProviders(reg);

    const mockFetch = (payload: unknown): typeof globalThis.fetch =>
      (async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof globalThis.fetch;

    const orSnaps = await reg.get('openrouter')!.fetchQuota!({
      connectionId: 'c1',
      providerId: 'openrouter',
      credential: { apiKey: 'sk-or-test' },
      settings: {},
      fetch: mockFetch({ data: { usage: 3.5, limit: 10 } }),
    });
    expect(orSnaps[0]).toMatchObject({ windowKey: 'openrouter-credits', used: 3.5, limitVal: 10, unit: 'usd' });

    const dsSnaps = await reg.get('deepseek')!.fetchQuota!({
      connectionId: 'c2',
      providerId: 'deepseek',
      credential: { apiKey: 'sk-ds-test' },
      settings: {},
      fetch: mockFetch({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '8.42' }] }),
    });
    expect(dsSnaps[0]).toMatchObject({ windowKey: 'deepseek-balance', limitVal: 8.42, unit: 'usd' });

    const kimiSnaps = await reg.get('kimi')!.fetchQuota!({
      connectionId: 'c3',
      providerId: 'kimi',
      credential: { apiKey: 'sk-kimi-test' },
      settings: {},
      fetch: mockFetch({ data: { available_balance: 12.5 } }),
    });
    expect(kimiSnaps[0]).toMatchObject({ windowKey: 'moonshot-balance', limitVal: 12.5, unit: 'usd' });

    const sfSnaps = await reg.get('siliconflow')!.fetchQuota!({
      connectionId: 'c4',
      providerId: 'siliconflow',
      credential: { apiKey: 'sk-sf-test' },
      settings: {},
      fetch: mockFetch({ data: { totalBalance: '25.0' } }),
    });
    expect(sfSnaps[0]).toMatchObject({ windowKey: 'siliconflow-balance', limitVal: 25, unit: 'cny' });
  });
});
