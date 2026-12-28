import crypto from 'node:crypto';
import type { IREvent, IRMessage, IRRequest } from '@omni/provider-sdk';

export function decodeOpenAIResponsesRequest(
  body: Record<string, unknown>,
  meta: Partial<IRRequest['metadata']> = {}
): IRRequest {
  const system: string[] = [];
  if (typeof body.instructions === 'string' && body.instructions.trim()) {
    system.push(body.instructions);
  }
  const messages: IRMessage[] = [];
  const input = body.input;
  if (typeof input === 'string') {
    messages.push({ role: 'user', content: [{ type: 'text', text: input }] });
  } else if (Array.isArray(input)) {
    for (const item of input as Array<Record<string, unknown>>) {
      const role = item.role === 'assistant' ? 'assistant' : item.role === 'system' ? 'system' : 'user';
      if (role === 'system') {
        if (typeof item.content === 'string') system.push(item.content);
        continue;
      }
      if (typeof item.content === 'string') {
        messages.push({ role, content: [{ type: 'text', text: item.content }] });
      } else if (Array.isArray(item.content)) {
        const text = (item.content as Array<Record<string, unknown>>)
          .map((p) => String(p.text ?? ''))
          .filter(Boolean)
          .join('\n');
        messages.push({ role, content: [{ type: 'text', text }] });
      }
    }
  }

  return {
    model: String(body.model ?? ''),
    sourceFormat: 'responses',
    system: system.length > 0 ? system : undefined,
    messages,
    maxOutputTokens: typeof body.max_output_tokens === 'number' ? body.max_output_tokens : undefined,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
    topP: typeof body.top_p === 'number' ? body.top_p : undefined,
    stream: Boolean(body.stream),
    reasoning:
      body.reasoning && typeof (body.reasoning as Record<string, unknown>).effort === 'string'
        ? { effort: (body.reasoning as { effort: 'low' | 'medium' | 'high' }).effort }
        : undefined,
    metadata: {
      requestId: meta.requestId ?? `resp_${crypto.randomBytes(6).toString('hex')}`,
      sessionId: meta.sessionId,
      endpointId: meta.endpointId,
      apiKeyId: meta.apiKeyId,
      bypassSavers: meta.bypassSavers,
    },
  };
}

export function encodeResponsesSSEChunk(ev: IREvent, state: { id: string; model: string }): string | null {
  if (ev.type === 'start') {
    state.id = ev.id || state.id;
    state.model = ev.model || state.model;
    return `event: response.created\ndata: ${JSON.stringify({ type: 'response.created', response: { id: state.id, model: state.model, status: 'in_progress' } })}\n\n`;
  }
  if (ev.type === 'text.delta') {
    return `event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: ev.text })}\n\n`;
  }
  if (ev.type === 'finish') {
    return `event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: { id: state.id, model: state.model, status: 'completed' } })}\n\n`;
  }
  if (ev.type === 'error') {
    return `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: ev.errorClass, message: ev.message } })}\n\n`;
  }
  return null;
}

export async function collectResponsesJsonResponse(events: AsyncIterable<IREvent>, fallbackModel: string) {
  let id = `resp_${crypto.randomBytes(6).toString('hex')}`;
  let model = fallbackModel;
  let text = '';
  let usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let errorEv: Extract<IREvent, { type: 'error' }> | null = null;

  for await (const ev of events) {
    if (ev.type === 'start') {
      id = ev.id || id;
      model = ev.model || model;
    } else if (ev.type === 'text.delta') text += ev.text;
    else if (ev.type === 'usage') {
      usage = {
        input_tokens: ev.usage.input,
        output_tokens: ev.usage.output,
        total_tokens: ev.usage.input + ev.usage.output,
      };
    } else if (ev.type === 'error') errorEv = ev;
  }

  if (errorEv && !text) {
    return { status: errorEv.status ?? 502, body: { error: { type: errorEv.errorClass, message: errorEv.message } } };
  }

  return {
    status: 200,
    body: {
      id,
      object: 'response',
      created_at: Math.floor(Date.now() / 1000),
      status: 'completed',
      model,
      output: [
        {
          id: `msg_${crypto.randomBytes(4).toString('hex')}`,
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        },
      ],
      output_text: text,
      usage,
    },
  };
}
