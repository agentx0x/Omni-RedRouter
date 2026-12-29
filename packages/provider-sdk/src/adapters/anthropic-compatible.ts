import type { CallContext, IREvent, IRRequest, ProviderModelInfo, UpstreamErrorInfo } from '../types.ts';
import { defaultClassifyError, isRetryableErrorClass, parseRetryAfterMs } from '../define-provider.ts';

export interface AnthropicCompatibleOptions {
  baseUrl: string | ((ctx: CallContext) => string);
  messagesPath?: string; // defaults to '/messages'
  authHeader?: string; // defaults to 'x-api-key'
  authPrefix?: string; // defaults to ''
  anthropicVersion?: string;
  headers?: (ctx: CallContext, req: IRRequest) => Record<string, string>;
  classifyError?: (err: UpstreamErrorInfo) => import('../types.ts').ErrorClass | undefined;
}

export function irToAnthropicBody(req: IRRequest): Record<string, unknown> {
  const messages = req.messages.map((m) => {
    const role = m.role === 'tool' ? 'user' : m.role;
    const content = m.content
      .map((p) => {
        if (p.type === 'text') return { type: 'text', text: p.text };
        if (p.type === 'tool_use') return { type: 'tool_use', id: p.id, name: p.name, input: p.input };
        if (p.type === 'tool_result') {
          return { type: 'tool_result', tool_use_id: p.toolUseId, content: p.content, is_error: p.isError ?? false };
        }
        if (p.type === 'image' && p.base64) {
          return {
            type: 'image',
            source: { type: 'base64', media_type: p.mediaType ?? 'image/png', data: p.base64 },
          };
        }
        return null;
      })
      .filter(Boolean);
    return { role, content };
  });

  const body: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxOutputTokens ?? 4096,
    messages,
    stream: req.stream,
  };
  if (req.system && req.system.length > 0) body.system = req.system.join('\n\n');
  if (req.temperature != null) body.temperature = req.temperature;
  if (req.topP != null) body.top_p = req.topP;
  if (req.stop && req.stop.length > 0) body.stop_sequences = req.stop;
  if (req.tools && req.tools.length > 0) {
    body.tools = req.tools.map((t) => ({
      name: t.name,
      description: t.description ?? '',
      input_schema: t.inputSchema,
    }));
  }
  return body;
}

export function anthropicCompatible(opts: AnthropicCompatibleOptions) {
  const resolveBase = (ctx: CallContext) =>
    (typeof opts.baseUrl === 'function' ? opts.baseUrl(ctx) : opts.baseUrl).replace(/\/+$/, '');

  const buildHeaders = (ctx: CallContext, req?: IRRequest): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': opts.anthropicVersion ?? '2023-06-01',
    };
    const apiKey = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '');
    if (apiKey) {
      h[opts.authHeader ?? 'x-api-key'] = `${opts.authPrefix ?? ''}${apiKey}`;
    }
    if (opts.headers && req) Object.assign(h, opts.headers(ctx, req));
    return h;
  };

  return {
    async fetchModels(ctx: CallContext): Promise<ProviderModelInfo[]> {
      const base = resolveBase(ctx);
      if (!base) throw new Error('Provider baseUrl is required');
      const res = await ctx.fetch(`${base}/models`, {
        method: 'GET',
        headers: buildHeaders(ctx),
        signal: ctx.signal,
      });
      if (!res.ok) return [];
      const json = (await res.json()) as { data?: Array<{ id: string; display_name?: string }> };
      return (json.data ?? []).map((m) => ({
        id: m.id,
        name: m.display_name || m.id,
      }));
    },

    async *chat(req: IRRequest, ctx: CallContext): AsyncIterable<IREvent> {
      const url = `${resolveBase(ctx)}${opts.messagesPath ?? '/messages'}`;
      let res: Response;
      try {
        res = await ctx.fetch(url, {
          method: 'POST',
          headers: buildHeaders(ctx, req),
          body: JSON.stringify(irToAnthropicBody(req)),
          signal: ctx.signal,
        });
      } catch (e) {
        yield {
          type: 'error',
          errorClass: ctx.signal?.aborted ? 'timeout' : 'network',
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        };
        return;
      }

      ctx.onRateLimitHeaders?.(res.headers);

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        let bodyJson: Record<string, unknown> | undefined;
        try {
          bodyJson = JSON.parse(bodyText);
        } catch {
          // ignore
        }
        const info: UpstreamErrorInfo = { status: res.status, bodyText, bodyJson };
        const errorClass = opts.classifyError?.(info) ?? defaultClassifyError(info);
        yield {
          type: 'error',
          errorClass,
          status: res.status,
          message: bodyText || `HTTP ${res.status}`,
          retryable: isRetryableErrorClass(errorClass),
          retryAfterMs: parseRetryAfterMs(res.headers),
          raw: bodyJson ?? bodyText,
        };
        return;
      }

      if (!req.stream) {
        const json = (await res.json()) as Record<string, unknown>;
        yield { type: 'start', id: String(json.id ?? req.metadata.requestId), model: String(json.model ?? req.model) };
        const blocks = (json.content as Array<Record<string, unknown>> | undefined) ?? [];
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i]!;
          if (b.type === 'text') yield { type: 'text.delta', index: i, text: String(b.text ?? '') };
          if (b.type === 'thinking') yield { type: 'reasoning.delta', index: i, text: String(b.thinking ?? '') };
          if (b.type === 'tool_use') {
            yield { type: 'tool.start', index: i, id: String(b.id ?? `tool_${i}`), name: String(b.name ?? '') };
            yield { type: 'tool.delta', index: i, argsJson: JSON.stringify(b.input ?? {}) };
            yield { type: 'tool.end', index: i };
          }
        }
        const u = json.usage as Record<string, number> | undefined;
        if (u) {
          yield {
            type: 'usage',
            usage: {
              input: Number(u.input_tokens ?? 0),
              output: Number(u.output_tokens ?? 0),
              cacheRead: u.cache_read_input_tokens,
              cacheWrite: u.cache_creation_input_tokens,
            },
          };
        }
        const sr = String(json.stop_reason ?? 'end_turn');
        yield { type: 'finish', reason: sr === 'max_tokens' ? 'length' : sr === 'tool_use' ? 'tool_calls' : 'stop' };
        return;
      }

      const reader = res.body?.getReader();
      if (!reader) {
        yield { type: 'error', errorClass: 'server_error', message: 'Empty stream body', retryable: true };
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      let inputTokens = 0;
      let outputTokens = 0;
      let finishReason: 'stop' | 'length' | 'tool_calls' | 'content_filter' = 'stop';

      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const data = trimmed.slice(5).trim();
            if (!data || data === '[DONE]') continue;
            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(data);
            } catch {
              continue;
            }
            const evType = String(parsed.type ?? '');
            if (evType === 'message_start') {
              const msg = (parsed.message ?? {}) as Record<string, unknown>;
              const u = msg.usage as Record<string, number> | undefined;
              if (u?.input_tokens) inputTokens = Number(u.input_tokens);
              yield { type: 'start', id: String(msg.id ?? req.metadata.requestId), model: String(msg.model ?? req.model) };
            } else if (evType === 'content_block_start') {
              const cb = (parsed.content_block ?? {}) as Record<string, unknown>;
              const idx = Number(parsed.index ?? 0);
              if (cb.type === 'tool_use') {
                yield { type: 'tool.start', index: idx, id: String(cb.id ?? `tool_${idx}`), name: String(cb.name ?? '') };
              }
            } else if (evType === 'content_block_delta') {
              const delta = (parsed.delta ?? {}) as Record<string, unknown>;
              const idx = Number(parsed.index ?? 0);
              if (delta.type === 'text_delta') {
                yield { type: 'text.delta', index: idx, text: String(delta.text ?? '') };
              } else if (delta.type === 'thinking_delta') {
                yield { type: 'reasoning.delta', index: idx, text: String(delta.thinking ?? '') };
              } else if (delta.type === 'input_json_delta') {
                yield { type: 'tool.delta', index: idx, argsJson: String(delta.partial_json ?? '') };
              }
            } else if (evType === 'content_block_stop') {
              // tool end is emitted safely if needed
            } else if (evType === 'message_delta') {
              const delta = (parsed.delta ?? {}) as Record<string, unknown>;
              if (delta.stop_reason === 'max_tokens') finishReason = 'length';
              else if (delta.stop_reason === 'tool_use') finishReason = 'tool_calls';
              const u = parsed.usage as Record<string, number> | undefined;
              if (u?.output_tokens) outputTokens = Number(u.output_tokens);
            }
          }
        }
      } finally {
        reader.releaseLock();
      }
      if (inputTokens > 0 || outputTokens > 0) {
        yield { type: 'usage', usage: { input: inputTokens, output: outputTokens } };
      }
      yield { type: 'finish', reason: finishReason };
    },
  };
}
