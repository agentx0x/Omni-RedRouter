import { describe, expect, it } from 'vitest';
import { runProviderConformanceSuite } from '@omni/provider-sdk';
import {
  classifyWorkBuddyError,
  generateWorkBuddyClientConfig,
  parseWorkBuddyQuotaPayload,
  workbuddyProvider,
} from '../src/index.ts';

describe('@omni/provider-workbuddy', () => {
  it('passes provider conformance suite and sends required channel headers', async () => {
    let seenHeaders: Record<string, string> = {};
    const res = await runProviderConformanceSuite(workbuddyProvider, {
      credential: { region: 'intl', apiKey: 'wb_test_token' },
      mockFetch: async (_input, init) => {
        seenHeaders = (init?.headers ?? {}) as Record<string, string>;
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (body.model === '__trigger_429__') {
          return new Response(JSON.stringify({ code: 11140, message: 'account restricted' }), { status: 429 });
        }
        const sse =
          `data: ${JSON.stringify({ id: 'wb_1', model: 'glm-5', choices: [{ index: 0, delta: { content: 'Hello from WorkBuddy' } }] })}\n\n` +
          `data: ${JSON.stringify({ id: 'wb_1', model: 'glm-5', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 15, completion_tokens: 8 } })}\n\n` +
          'data: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      },
    });
    expect(seenHeaders['x-codebuddy-request']).toBe('1');
    expect(seenHeaders['X-Product']).toBe('SaaS');
    expect(res.checks.find((c) => c.name === 'stream_chat')?.ok).toBe(true);
  });

  it('classifies Tencent 11140 risk-control block as account_restricted and parses billing quota', () => {
    expect(classifyWorkBuddyError({ status: 400, bodyText: '{"code":11140}', bodyJson: { code: 11140 } })).toBe(
      'account_restricted'
    );
    expect(classifyWorkBuddyError({ status: 400, bodyText: '{"code":11128}', bodyJson: { code: 11128 } })).toBe(
      'server_error'
    );

    const quotas = parseWorkBuddyQuotaPayload({
      data: {
        Response: {
          Data: {
            Accounts: [{ PackageName: 'Monthly Pro', Total: 1000, Remain: 350, ExpireTime: 1800000000 }],
          },
        },
      },
    });
    expect(quotas).toHaveLength(1);
    expect(quotas[0]!.used).toBe(650);
    expect(quotas[0]!.limitVal).toBe(1000);

    const clientCfg = generateWorkBuddyClientConfig({
      baseUrl: 'http://localhost:20128',
      apiKey: 'omni_sk_test',
      model: 'combo/coding-max',
    });
    expect(clientCfg.content).toContain('http://localhost:20128/v1/chat/completions');
  });
});
