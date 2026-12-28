import crypto from 'node:crypto';
import type { IRContentPart, IREvent, IRMessage, IRRequest, IRTool } from '@omni/provider-sdk';

export function decodeOpenAIChatRequest(
  body: Record<string, unknown>,
  meta: Partial<IRRequest['metadata']> = {}
): IRRequest {
  const rawMessages = (body.messages as Array<Record<string, unknown>> | undefined) ?? [];
  const system: string[] = [];
  const messages: IRMessage[] = [];

  for (const m of rawMessages) {
    const role = String(m.role ?? 'user');
    if (role === 'system' || role === 'developer') {
      if (typeof m.content === 'string') system.push(m.content);
      else if (Array.isArray(m.content)) {
        system.push(
          m.content
            .map((p: Record<string, unknown>) => (typeof p.text === 'string' ? p.text : ''))
            .filter(Boolean)
            .join('\n')
        );
      }
      continue;
    }

    if (role === 'tool') {
      messages.push({
        role: 'tool',
        content: [
          {
            type: 'tool_result',
            toolUseId: String(m.tool_call_id ?? 'call_0'),
            content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
          },
        ],
      });
      continue;
    }

    if (role === 'assistant') {
      const parts: IRContentPart[] = [];
      if (typeof m.content === 'string' && m.content.length > 0) {
        parts.push({ type: 'text', text: m.content });
      }
      const tcs = (m.tool_calls as Array<Record<string, unknown>> | undefined) ?? [];
      for (const tc of tcs) {
        const fn = (tc.function ?? {}) as Record<string, unknown>;
        let input: Record<string, unknown> = {};
        try {
          input = typeof fn.arguments === 'string' ? JSON.parse(fn.arguments) : ((fn.arguments as Record<string, unknown>) ?? {});
        } catch {
          input = { raw: fn.arguments };
        }
        parts.push({
          type: 'tool_use',
          id: String(tc.id ?? `call_${crypto.randomBytes(4).toString('hex')}`),
          name: String(fn.name ?? ''),
          input,
        });
      }
      messages.push({ role: 'assistant', content: parts });
      continue;
    }

    // user
    const parts: IRContentPart[] = [];
    if (typeof m.content === 'string') {
      parts.push({ type: 'text', text: m.content });
    } else if (Array.isArray(m.content)) {
      for (const p of m.content as Array<Record<string, unknown>>) {
        if (p.type === 'text') parts.push({ type: 'text', text: String(p.text ?? '') });
        else if (p.type === 'image_url') {
          const imgObj = p.image_url as { url?: string } | undefined;
          if (imgObj?.url) parts.push({ type: 'image', url: imgObj.url });
        }
      }
    }
    messages.push({ role: 'user', content: parts });
  }

  const tools: IRTool[] | undefined = Array.isArray(body.tools)
    ? (body.tools as Array<Record<string, unknown>>).map((t) => {
        const fn = (t.function ?? t) as Record<string, unknown>;
        return {
          name: String(fn.name ?? ''),
          description: typeof fn.description === 'string' ? fn.description : undefined,
          inputSchema: (fn.parameters as Record<string, unknown>) ?? { type: 'object', properties: {} },
        };
      })
    : undefined;

  return {
    model: String(body.model ?? ''),
    sourceFormat: 'openai',
    system: system.length > 0 ? system : undefined,
    messages,
    tools,
    maxOutputTokens:
      typeof body.max_completion_tokens === 'number'
        ? body.max_completion_tokens
        : typeof body.max_tokens === 'number'
          ? body.max_tokens
          : undefined,
    temperature: typeof body.temperature === 'number' ? body.temperature : undefined,
    topP: typeof body.top_p === 'number' ? body.top_p : undefined,
    stop: Array.isArray(body.stop) ? body.stop.map(String) : typeof body.stop === 'string' ? [body.stop] : undefined,
    stream: Boolean(body.stream),
    reasoning:
      typeof body.reasoning_effort === 'string'
        ? { effort: body.reasoning_effort as 'low' | 'medium' | 'high' }
        : undefined,
    metadata: {
      requestId: meta.requestId ?? `req_${crypto.randomBytes(6).toString('hex')}`,
      sessionId: meta.sessionId,
      endpointId: meta.endpointId,
      apiKeyId: meta.apiKeyId,
      bypassSavers: meta.bypassSavers,
    },
  };
}

export function encodeOpenAISSEChunk(ev: IREvent, state: { id: string; model: string; created: number }): string | null {
  if (ev.type === 'start') {
    state.id = ev.id || state.id;
    state.model = ev.model || state.model;
    return null;
  }
  if (ev.type === 'text.delta') {
    return `data: ${JSON.stringify({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [{ index: 0, delta: { content: ev.text }, finish_reason: null }],
    })}\n\n`;
  }
  if (ev.type === 'reasoning.delta') {
    return `data: ${JSON.stringify({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [{ index: 0, delta: { reasoning_content: ev.text }, finish_reason: null }],
    })}\n\n`;
  }
  if (ev.type === 'tool.start') {
    return `data: ${JSON.stringify({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: ev.index, id: ev.id, type: 'function', function: { name: ev.name, arguments: '' } }],
          },
          finish_reason: null,
        },
      ],
    })}\n\n`;
  }
  if (ev.type === 'tool.delta') {
    return `data: ${JSON.stringify({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [
        {
          index: 0,
          delta: { tool_calls: [{ index: ev.index, function: { arguments: ev.argsJson } }] },
          finish_reason: null,
        },
      ],
    })}\n\n`;
  }
  if (ev.type === 'usage') {
    return `data: ${JSON.stringify({
      id: state.id,
      object: 'chat.completion.chunk',
      created: state.created,
      model: state.model,
      choices: [],
      usage: {
        prompt_tokens: ev.usage.input,
        completion_tokens: ev.usage.output,
        total_tokens: ev.usage.input + ev.usage.output,
      },
    })}\n\n`;
  }
  if (ev.type === 'finish') {
    return (
      `data: ${JSON.stringify({
        id: state.id,
        object: 'chat.completion.chunk',
        created: state.created,
        model: state.model,
        choices: [{ index: 0, delta: {}, finish_reason: ev.reason }],
      })}\n\n` + `data: [DONE]\n\n`
    );
  }
  if (ev.type === 'error') {
    return `data: ${JSON.stringify({ error: { message: ev.message, type: ev.errorClass } })}\n\ndata: [DONE]\n\n`;
  }
  return null;
}

export async function collectOpenAIJsonResponse(events: AsyncIterable<IREvent>, fallbackModel: string) {
  let id = `chatcmpl_${crypto.randomBytes(6).toString('hex')}`;
  let model = fallbackModel;
  let content = '';
  let reasoning = '';
  let finishReason = 'stop';
  let usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  const tools = new Map<number, { id: string; name: string; args: string }>();
  let errorEv: Extract<IREvent, { type: 'error' }> | null = null;

  for await (const ev of events) {
    if (ev.type === 'start') {
      id = ev.id || id;
      model = ev.model || model;
    } else if (ev.type === 'text.delta') content += ev.text;
    else if (ev.type === 'reasoning.delta') reasoning += ev.text;
    else if (ev.type === 'tool.start') tools.set(ev.index, { id: ev.id, name: ev.name, args: '' });
    else if (ev.type === 'tool.delta') {
      const t = tools.get(ev.index);
      if (t) t.args += ev.argsJson;
    } else if (ev.type === 'usage') {
      usage = {
        prompt_tokens: ev.usage.input,
        completion_tokens: ev.usage.output,
        total_tokens: ev.usage.input + ev.usage.output,
      };
    } else if (ev.type === 'finish') finishReason = ev.reason;
    else if (ev.type === 'error') errorEv = ev;
  }

  if (errorEv && !content && tools.size === 0) {
    return {
      status: errorEv.status ?? 502,
      body: { error: { message: errorEv.message, type: errorEv.errorClass } },
    };
  }

  const toolCalls = Array.from(tools.values()).map((t) => ({
    id: t.id,
    type: 'function',
    function: { name: t.name, arguments: t.args || '{}' },
  }));

  return {
    status: 200,
    body: {
      id,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: content || null,
            ...(reasoning ? { reasoning_content: reasoning } : {}),
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
          },
          finish_reason: finishReason,
        },
      ],
      usage,
    },
  };
}
