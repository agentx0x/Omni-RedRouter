import crypto from 'node:crypto';
import type { IRContentPart, IREvent, IRMessage, IRRequest, IRTool } from '@omni/provider-sdk';

export function decodeAnthropicMessagesRequest(
  body: Record<string, unknown>,
  meta: Partial<IRRequest['metadata']> = {}
): IRRequest {
  const system: string[] = [];
  if (typeof body.system === 'string') system.push(body.system);
  else if (Array.isArray(body.system)) {
    for (const s of body.system as Array<Record<string, unknown>>) {
      if (typeof s.text === 'string') system.push(s.text);
    }
  }

  const rawMessages = (body.messages as Array<Record<string, unknown>> | undefined) ?? [];
  const messages: IRMessage[] = [];
  for (const m of rawMessages) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const parts: IRContentPart[] = [];
    if (typeof m.content === 'string') {
      parts.push({ type: 'text', text: m.content });
    } else if (Array.isArray(m.content)) {
      for (const b of m.content as Array<Record<string, unknown>>) {
        if (b.type === 'text') parts.push({ type: 'text', text: String(b.text ?? '') });
        else if (b.type === 'thinking') {
          parts.push({
            type: 'thinking',
            text: String(b.thinking ?? ''),
            signature: typeof b.signature === 'string' ? b.signature : undefined,
            sourceProvider: 'anthropic',
          });
        } else if (b.type === 'tool_use') {
          parts.push({
            type: 'tool_use',
            id: String(b.id ?? ''),
            name: String(b.name ?? ''),
            input: (b.input as Record<string, unknown>) ?? {},
          });
        } else if (b.type === 'tool_result') {
          const c = typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? '');
          parts.push({
            type: 'tool_result',
            toolUseId: String(b.tool_use_id ?? ''),
            content: c,
            isError: Boolean(b.is_error),
          });
        }
      }
    }
    const isToolOnly = parts.length > 0 && parts.every((p) => p.type === 'tool_result');
    messages.push({ role: isToolOnly ? 'tool' : role, content: parts });
  }

  const tools: IRTool[] | undefined = Array.isArray(body.tools)
    ? (body.tools as Array<Record<string, unknown>>).map((t) => ({
        name: String(t.name ?? ''),
        description: typeof t.description === 'string' ? t.description : undefined,
        inputSchema: (t.input_schema as Record<string, unknown>) ?? { type: 'object', properties: {} },
      }))
    : undefined;

  return {
    model: String(body.model ?? ''),
    sourceFormat: 'anthropic',
    system: system.length > 0 ? system : undefined,
    messages,
    tools,
    maxOutputTokens: typeof body.max_tokens === 'number' ? body.max_tokens : 4096,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
    topP: typeof body.top_p === 'number' ? body.top_p : undefined,
    stop: Array.isArray(body.stop_sequences) ? body.stop_sequences.map(String) : undefined,
    stream: Boolean(body.stream),
    metadata: {
      requestId: meta.requestId ?? `msg_${crypto.randomBytes(6).toString('hex')}`,
      sessionId: meta.sessionId,
      endpointId: meta.endpointId,
      apiKeyId: meta.apiKeyId,
      bypassSavers: meta.bypassSavers,
    },
  };
}

export function encodeAnthropicSSEChunk(
  ev: IREvent,
  state: { id: string; model: string; textBlockStarted: boolean; usageOut: number }
): string | null {
  if (ev.type === 'start') {
    state.id = ev.id || state.id;
    state.model = ev.model || state.model;
    return `event: message_start\ndata: ${JSON.stringify({
      type: 'message_start',
      message: {
        id: state.id,
        type: 'message',
        role: 'assistant',
        model: state.model,
        content: [],
        stop_reason: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      },
    })}\n\n`;
  }
  if (ev.type === 'text.delta') {
    let prefix = '';
    if (!state.textBlockStarted) {
      state.textBlockStarted = true;
      prefix = `event: content_block_start\ndata: ${JSON.stringify({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      })}\n\n`;
    }
    return (
      prefix +
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: ev.text },
      })}\n\n`
    );
  }
  if (ev.type === 'usage') {
    state.usageOut = ev.usage.output;
    return null;
  }
  if (ev.type === 'finish') {
    const closeBlock = state.textBlockStarted
      ? `event: content_block_stop\ndata: ${JSON.stringify({ type: 'content_block_stop', index: 0 })}\n\n`
      : '';
    const stopReason = ev.reason === 'length' ? 'max_tokens' : ev.reason === 'tool_calls' ? 'tool_use' : 'end_turn';
    return (
      closeBlock +
      `event: message_delta\ndata: ${JSON.stringify({
        type: 'message_delta',
        delta: { stop_reason: stopReason },
        usage: { output_tokens: state.usageOut },
      })}\n\n` +
      `event: message_stop\ndata: ${JSON.stringify({ type: 'message_stop' })}\n\n`
    );
  }
  if (ev.type === 'error') {
    return `event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: ev.errorClass, message: ev.message } })}\n\n`;
  }
  return null;
}

export async function collectAnthropicJsonResponse(events: AsyncIterable<IREvent>, fallbackModel: string) {
  let id = `msg_${crypto.randomBytes(6).toString('hex')}`;
  let model = fallbackModel;
  let text = '';
  let stopReason = 'end_turn';
  let usage = { input_tokens: 0, output_tokens: 0 };
  const tools = new Map<number, { id: string; name: string; args: string }>();
  let errorEv: Extract<IREvent, { type: 'error' }> | null = null;

  for await (const ev of events) {
    if (ev.type === 'start') {
      id = ev.id || id;
      model = ev.model || model;
    } else if (ev.type === 'text.delta') text += ev.text;
    else if (ev.type === 'tool.start') tools.set(ev.index, { id: ev.id, name: ev.name, args: '' });
    else if (ev.type === 'tool.delta') {
      const t = tools.get(ev.index);
      if (t) t.args += ev.argsJson;
    } else if (ev.type === 'usage') usage = { input_tokens: ev.usage.input, output_tokens: ev.usage.output };
    else if (ev.type === 'finish') {
      stopReason = ev.reason === 'length' ? 'max_tokens' : ev.reason === 'tool_calls' ? 'tool_use' : 'end_turn';
    } else if (ev.type === 'error') errorEv = ev;
  }

  if (errorEv && !text && tools.size === 0) {
    return {
      status: errorEv.status ?? 502,
      body: { type: 'error', error: { type: errorEv.errorClass, message: errorEv.message } },
    };
  }

  const content: Array<Record<string, unknown>> = [];
  if (text) content.push({ type: 'text', text });
  for (const t of tools.values()) {
    let input: unknown = {};
    try {
      input = JSON.parse(t.args || '{}');
    } catch {
      input = { raw: t.args };
    }
    content.push({ type: 'tool_use', id: t.id, name: t.name, input });
  }

  return {
    status: 200,
    body: { id, type: 'message', role: 'assistant', model, content, stop_reason: stopReason, usage },
  };
}
