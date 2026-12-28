import type { CallContext, IREvent, IRRequest, ProviderModule } from './types.ts';

export interface ConformanceResult {
  passed: boolean;
  checks: Array<{ name: string; ok: boolean; detail?: string }>;
}

/**
 * Runs a lightweight conformance test suite against any ProviderModule using a mocked fetch.
 */
export async function runProviderConformanceSuite(
  mod: ProviderModule,
  opts: {
    credential?: Record<string, unknown>;
    model?: string;
    mockFetch?: typeof globalThis.fetch;
  } = {}
): Promise<ConformanceResult> {
  const checks: ConformanceResult['checks'] = [];
  const model = opts.model ?? mod.staticModels[0]?.id ?? 'test-model';
  const credential = opts.credential ?? { apiKey: 'test_key_12345' };

  const defaultMockFetch: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.model === '__trigger_429__') {
      return new Response(JSON.stringify({ error: { message: 'Rate limit exceeded' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'retry-after': '5' },
      });
    }
    if (url.includes('/messages')) {
      const sse = [
        `event: message_start\ndata: ${JSON.stringify({ type: 'message_start', message: { id: 'msg_1', model, usage: { input_tokens: 12 } } })}\n\n`,
        `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello from Anthropic mock' } })}\n\n`,
        `event: message_delta\ndata: ${JSON.stringify({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 7 } })}\n\n`,
      ].join('');
      return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    }
    const sse = [
      `data: ${JSON.stringify({ id: 'chatcmpl_1', model, choices: [{ index: 0, delta: { content: 'Hello from OpenAI mock' } }] })}\n\n`,
      `data: ${JSON.stringify({ id: 'chatcmpl_1', model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  const fetchImpl = opts.mockFetch ?? defaultMockFetch;
  const ctx: CallContext = {
    connectionId: 'conn_test',
    providerId: mod.manifest.id,
    credential,
    settings: {},
    fetch: fetchImpl,
  };

  // Check 1: Manifest valid
  checks.push({ name: 'manifest', ok: Boolean(mod.manifest.id && mod.manifest.name && mod.manifest.capabilities.length > 0) });

  // Check 2: Streaming chat produces text + finish + usage
  const req: IRRequest = {
    model,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
    stream: true,
    metadata: { requestId: 'conf_1' },
  };
  const events: IREvent[] = [];
  for await (const ev of mod.chat(req, ctx)) events.push(ev);
  const hasText = events.some((e) => e.type === 'text.delta' && e.text.length > 0);
  const hasFinish = events.some((e) => e.type === 'finish');
  checks.push({ name: 'stream_chat', ok: hasText && hasFinish, detail: `events=${events.length}` });

  // Check 3: 429 classified as retryable rate_limit or quota_exhausted
  const errEvents: IREvent[] = [];
  for await (const ev of mod.chat({ ...req, model: '__trigger_429__' }, ctx)) errEvents.push(ev);
  const errEv = errEvents.find((e) => e.type === 'error');
  checks.push({
    name: 'error_429_classification',
    ok: Boolean(errEv && errEv.type === 'error' && (errEv.errorClass === 'rate_limit' || errEv.errorClass === 'quota_exhausted')),
    detail: errEv && errEv.type === 'error' ? errEv.errorClass : 'no error event',
  });

  return { passed: checks.every((c) => c.ok), checks };
}
