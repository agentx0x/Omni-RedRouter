import { describe, expect, it } from 'vitest';
import { defineProvider, openAICompatible, runProviderConformanceSuite } from '../src/index.ts';

describe('@omni/provider-sdk', () => {
  it('validates provider manifest and passes conformance suite with openAICompatible', async () => {
    const mod = defineProvider({
      manifest: {
        id: 'acme-test',
        name: 'Acme Test',
        version: '1.0.0',
        tier: 'cheap',
        category: 'apikey',
        capabilities: ['chat', 'stream', 'tools'],
        authModes: ['apiKey'],
        authFields: [{ name: 'apiKey', label: 'API Key', type: 'secret', required: true }],
      },
      staticModels: [{ id: 'acme-1', contextWindow: 128000 }],
      ...openAICompatible({ baseUrl: 'https://api.acme.test/v1' }),
    });

    const result = await runProviderConformanceSuite(mod);
    expect(result.passed).toBe(true);
  });
});
