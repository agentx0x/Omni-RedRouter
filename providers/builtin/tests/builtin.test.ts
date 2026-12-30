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
