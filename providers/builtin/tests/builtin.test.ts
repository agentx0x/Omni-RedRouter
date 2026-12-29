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
    expect(reg.get('selfhosted-openai')?.manifest.id).toBe('selfhosted-openai');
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
