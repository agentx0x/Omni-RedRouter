import { describe, expect, it } from 'vitest';
import { runProviderConformanceSuite, type IREvent } from '@omni/provider-sdk';
import { inferwayProvider } from '../src/index.ts';

describe('@omni/provider-inferway', () => {
  it('passes OpenAI conformance suite', async () => {
    const res = await runProviderConformanceSuite(inferwayProvider, {
      credential: { apiKey: 'inferway_live_test123' },
    });
    expect(res.passed).toBe(true);
  });

  it('routes Anthropic sourceFormat directly to Inferway /v1/messages passthrough', async () => {
    let hitUrl = '';
    const events: IREvent[] = [];
    for await (const ev of inferwayProvider.chat(
      {
        model: 'inferway/qwen4-35b-a3b-uncensored',
        sourceFormat: 'anthropic',
        stream: true,
        messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
        metadata: { requestId: 'iw_1' },
      },
      {
        connectionId: 'c1',
        providerId: 'inferway',
        credential: { apiKey: 'inferway_live_test123' },
        settings: {},
        fetch: async (input) => {
          hitUrl = String(input);
          const sse =
            `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'm1', model: 'qwen4', usage: { input_tokens: 5 } } })}\n\n` +
            `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'pong' } })}\n\n` +
            `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 2 } })}\n\n`;
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        },
      }
    )) {
      events.push(ev);
    }
    expect(hitUrl).toBe('https://api.inferway.ai/v1/messages');
    expect(events.some((e) => e.type === 'text.delta' && e.text === 'pong')).toBe(true);
  });
});
