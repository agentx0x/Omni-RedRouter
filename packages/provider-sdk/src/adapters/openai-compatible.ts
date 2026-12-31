import type {
  CallContext,
  IRAudioSpeechRequest,
  IRAudioSpeechResponse,
  IRAudioTranscriptionRequest,
  IRAudioTranscriptionResponse,
  IREmbeddingRequest,
  IREmbeddingResponse,
  IREvent,
  IRImageGenerationRequest,
  IRImageGenerationResponse,
  IRMessage,
  IRRequest,
  MediaCallResult,
  ProviderModelInfo,
  UpstreamErrorInfo,
} from '../types.ts';
import { defaultClassifyError, isRetryableErrorClass, parseRetryAfterMs } from '../define-provider.ts';

export interface OpenAICompatibleOptions {
  baseUrl: string | ((ctx: CallContext) => string);
  chatPath?: string; // defaults to '/chat/completions'
  modelsPath?: string; // defaults to '/models'
  embeddingsPath?: string; // defaults to '/embeddings'
  imagesPath?: string; // defaults to '/images/generations'
  speechPath?: string; // defaults to '/audio/speech'
  transcriptionsPath?: string; // defaults to '/audio/transcriptions'
  authHeader?: string; // defaults to 'Authorization'
  authPrefix?: string; // defaults to 'Bearer '
  headers?: (ctx: CallContext, req: IRRequest) => Record<string, string>;
  forceStream?: boolean;
  transformBody?: (body: Record<string, unknown>, req: IRRequest, ctx: CallContext) => Record<string, unknown>;
  classifyError?: (err: UpstreamErrorInfo) => import('../types.ts').ErrorClass | undefined;
}

export function irMessagesToOpenAI(req: IRRequest): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (req.system && req.system.length > 0) {
    out.push({ role: 'system', content: req.system.join('\n\n') });
  }
  for (const msg of req.messages) {
    out.push(...convertOneMessage(msg));
  }
  return out;
}

function convertOneMessage(msg: IRMessage): Array<Record<string, unknown>> {
  if (msg.role === 'tool') {
    return msg.content
      .filter((p): p is Extract<typeof p, { type: 'tool_result' }> => p.type === 'tool_result')
      .map((p) => ({
        role: 'tool',
        tool_call_id: p.toolUseId,
        content: p.content,
      }));
  }

  if (msg.role === 'assistant') {
    const textParts = msg.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text);
    const toolCalls = msg.content
      .filter((p): p is Extract<typeof p, { type: 'tool_use' }> => p.type === 'tool_use')
      .map((t) => ({
        id: t.id,
        type: 'function',
        function: { name: t.name, arguments: JSON.stringify(t.input ?? {}) },
      }));
    const obj: Record<string, unknown> = {
      role: 'assistant',
      content: textParts.length > 0 ? textParts.join('') : null,
    };
    if (toolCalls.length > 0) obj.tool_calls = toolCalls;
    return [obj];
  }

  // user
  const hasImage = msg.content.some((p) => p.type === 'image');
  if (!hasImage) {
    const text = msg.content
      .filter((p) => p.type === 'text')
      .map((p) => (p as { text: string }).text)
      .join('');
    return [{ role: 'user', content: text }];
  }
  const parts = msg.content
    .map((p) => {
      if (p.type === 'text') return { type: 'text', text: p.text };
      if (p.type === 'image') {
        const url = p.url ?? (p.base64 ? `data:${p.mediaType ?? 'image/png'};base64,${p.base64}` : '');
        return { type: 'image_url', image_url: { url } };
      }
      return null;
    })
    .filter(Boolean);
  return [{ role: 'user', content: parts }];
}

export function openAICompatible(opts: OpenAICompatibleOptions) {
  const resolveBase = (ctx: CallContext): string => {
    const raw = typeof opts.baseUrl === 'function' ? opts.baseUrl(ctx) : opts.baseUrl;
    return raw.replace(/\/+$/, '');
  };

  const buildHeaders = (ctx: CallContext, req?: IRRequest): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    const apiKey = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '');
    if (apiKey) {
      const headerName = opts.authHeader ?? 'Authorization';
      const prefix = opts.authPrefix ?? 'Bearer ';
      h[headerName] = `${prefix}${apiKey}`;
    }
    if (opts.headers && req) {
      Object.assign(h, opts.headers(ctx, req));
    } else if (opts.headers && !req) {
      Object.assign(h, opts.headers(ctx, { model: '', messages: [], stream: false, metadata: { requestId: 'health' } }));
    }
    return h;
  };

  return {
    async fetchModels(ctx: CallContext): Promise<ProviderModelInfo[]> {
      const base = resolveBase(ctx);
      if (!base) throw new Error('Provider baseUrl is required');
      const url = `${base}${opts.modelsPath ?? '/models'}`;
      const res = await ctx.fetch(url, { method: 'GET', headers: buildHeaders(ctx), signal: ctx.signal });
      if (!res.ok) return [];
      const json = (await res.json()) as { data?: Array<{ id: string; context_length?: number }> };
      return (json.data ?? []).map((m) => ({
        id: m.id,
        name: m.id,
        contextWindow: m.context_length,
      }));
    },

    async healthCheck(ctx: CallContext) {
      const t0 = Date.now();
      const base = resolveBase(ctx);
      if (!base) return { ok: false, latencyMs: 0, message: 'Missing baseUrl' };
      try {
        const res = await ctx.fetch(`${base}${opts.modelsPath ?? '/models'}`, {
          method: 'GET',
          headers: buildHeaders(ctx),
          signal: ctx.signal,
        });
        const latencyMs = Date.now() - t0;
        if (!res.ok) {
          return { ok: false, latencyMs, message: `HTTP ${res.status}` };
        }
        const json = (await res.json().catch(() => ({}))) as { data?: unknown[] };
        return { ok: true, latencyMs, modelsCount: Array.isArray(json.data) ? json.data.length : undefined };
      } catch (e) {
        return { ok: false, latencyMs: Date.now() - t0, message: e instanceof Error ? e.message : String(e) };
      }
    },

    async *chat(req: IRRequest, ctx: CallContext): AsyncIterable<IREvent> {
      const base = resolveBase(ctx);
      if (!base) {
        yield {
          type: 'error',
          errorClass: 'bad_request',
          message: 'Provider baseUrl is not configured',
          retryable: false,
        };
        return;
      }

      const stream = opts.forceStream ? true : req.stream;
      let body: Record<string, unknown> = {
        model: req.model,
        messages: irMessagesToOpenAI(req),
        stream,
      };
      if (stream) body.stream_options = { include_usage: true };
      if (req.maxOutputTokens != null) body.max_tokens = req.maxOutputTokens;
      if (req.temperature != null) body.temperature = req.temperature;
      if (req.topP != null) body.top_p = req.topP;
      if (req.stop && req.stop.length > 0) body.stop = req.stop;
      if (req.reasoning?.effort) body.reasoning_effort = req.reasoning.effort;
      if (req.tools && req.tools.length > 0) {
        body.tools = req.tools.map((t) => ({
          type: 'function',
          function: { name: t.name, description: t.description ?? '', parameters: t.inputSchema },
        }));
      }
      if (req.toolChoice) {
        body.tool_choice =
          typeof req.toolChoice === 'string'
            ? req.toolChoice
            : { type: 'function', function: { name: req.toolChoice.name } };
      }
      if (opts.transformBody) {
        body = opts.transformBody(body, req, ctx);
      }

      const url = `${base}${opts.chatPath ?? '/chat/completions'}`;
      let res: Response;
      try {
        res = await ctx.fetch(url, {
          method: 'POST',
          headers: buildHeaders(ctx, req),
          body: JSON.stringify(body),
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
        const info: UpstreamErrorInfo = {
          status: res.status,
          bodyText,
          bodyJson,
          headers: Object.fromEntries(res.headers.entries()),
        };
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

      if (!stream) {
        const json = (await res.json()) as Record<string, unknown>;
        yield { type: 'start', id: String(json.id ?? req.metadata.requestId), model: String(json.model ?? req.model) };
        const choice = (json.choices as Array<Record<string, unknown>> | undefined)?.[0];
        const msg = (choice?.message ?? {}) as Record<string, unknown>;
        const reasoningText =
          typeof msg.reasoning_content === 'string' && msg.reasoning_content.length > 0
            ? msg.reasoning_content
            : typeof msg.reasoning === 'string' && msg.reasoning.length > 0
              ? msg.reasoning
              : '';
        if (reasoningText) {
          yield { type: 'reasoning.delta', index: 0, text: reasoningText };
        }
        if (typeof msg.content === 'string' && msg.content.length > 0) {
          yield { type: 'text.delta', index: 0, text: msg.content };
        }
        const toolCalls = (msg.tool_calls as Array<Record<string, unknown>> | undefined) ?? [];
        for (let i = 0; i < toolCalls.length; i++) {
          const tc = toolCalls[i]!;
          const fn = (tc.function ?? {}) as Record<string, unknown>;
          yield { type: 'tool.start', index: i, id: String(tc.id ?? `call_${i}`), name: String(fn.name ?? '') };
          yield { type: 'tool.delta', index: i, argsJson: String(fn.arguments ?? '{}') };
          yield { type: 'tool.end', index: i };
        }
        const u = json.usage as Record<string, number> | undefined;
        if (u) {
          yield {
            type: 'usage',
            usage: {
              input: Number(u.prompt_tokens ?? 0),
              output: Number(u.completion_tokens ?? 0),
            },
          };
        }
        const finishRaw = String(choice?.finish_reason ?? 'stop');
        yield {
          type: 'finish',
          reason: finishRaw === 'length' ? 'length' : finishRaw === 'tool_calls' ? 'tool_calls' : 'stop',
        };
        return;
      }

      // SSE Streaming
      const reader = res.body?.getReader();
      if (!reader) {
        yield { type: 'error', errorClass: 'server_error', message: 'Empty stream body', retryable: true };
        return;
      }
      const decoder = new TextDecoder();
      let buffer = '';
      let started = false;
      const startedTools = new Set<number>();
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
            if (!trimmed || trimmed.startsWith(':')) continue;
            if (!trimmed.startsWith('data:')) continue;
            const data = trimmed.slice(5).trim();
            if (data === '[DONE]') continue;

            let parsed: Record<string, unknown>;
            try {
              parsed = JSON.parse(data);
            } catch {
              continue;
            }

            if (parsed.error) {
              const errObj = parsed.error as Record<string, unknown>;
              const info: UpstreamErrorInfo = { status: 500, bodyText: JSON.stringify(errObj), bodyJson: parsed };
              const errorClass = opts.classifyError?.(info) ?? defaultClassifyError(info);
              yield {
                type: 'error',
                errorClass,
                message: String(errObj.message ?? 'Upstream stream error'),
                retryable: isRetryableErrorClass(errorClass),
                raw: parsed,
              };
              return;
            }

            if (!started) {
              started = true;
              yield {
                type: 'start',
                id: String(parsed.id ?? req.metadata.requestId),
                model: String(parsed.model ?? req.model),
              };
            }

            const choice = (parsed.choices as Array<Record<string, unknown>> | undefined)?.[0];
            const delta = (choice?.delta ?? {}) as Record<string, unknown>;
            const reasoningDelta =
              typeof delta.reasoning_content === 'string' && delta.reasoning_content.length > 0
                ? delta.reasoning_content
                : typeof delta.reasoning === 'string' && delta.reasoning.length > 0
                  ? delta.reasoning
                  : '';
            if (reasoningDelta) {
              yield { type: 'reasoning.delta', index: 0, text: reasoningDelta };
            }
            if (typeof delta.content === 'string' && delta.content.length > 0) {
              yield { type: 'text.delta', index: 0, text: delta.content };
            }
            const tcs = (delta.tool_calls as Array<Record<string, unknown>> | undefined) ?? [];
            for (const tc of tcs) {
              const idx = Number(tc.index ?? 0);
              const fn = (tc.function ?? {}) as Record<string, unknown>;
              if (!startedTools.has(idx) && (tc.id || fn.name)) {
                startedTools.add(idx);
                yield { type: 'tool.start', index: idx, id: String(tc.id ?? `call_${idx}`), name: String(fn.name ?? '') };
              }
              if (typeof fn.arguments === 'string' && fn.arguments.length > 0) {
                yield { type: 'tool.delta', index: idx, argsJson: fn.arguments };
              }
            }
            if (choice?.finish_reason) {
              const fr = String(choice.finish_reason);
              finishReason =
                fr === 'length'
                  ? 'length'
                  : fr === 'tool_calls'
                    ? 'tool_calls'
                    : fr === 'content_filter'
                      ? 'content_filter'
                      : 'stop';
            }
            const u = parsed.usage as Record<string, number> | undefined;
            if (u) {
              yield {
                type: 'usage',
                usage: {
                  input: Number(u.prompt_tokens ?? 0),
                  output: Number(u.completion_tokens ?? 0),
                },
              };
            }
          }
        }
      } finally {
        reader.releaseLock();
      }

      for (const idx of startedTools) {
        yield { type: 'tool.end', index: idx };
      }
      if (!started) {
        yield { type: 'start', id: req.metadata.requestId, model: req.model };
      }
      yield { type: 'finish', reason: finishReason };
    },

    async embeddings(
      req: IREmbeddingRequest,
      ctx: CallContext
    ): Promise<MediaCallResult<IREmbeddingResponse>> {
      const base = resolveBase(ctx);
      if (!base) {
        return { ok: false, status: 400, errorClass: 'bad_request', message: 'Missing baseUrl', retryable: false };
      }
      const url = `${base}${opts.embeddingsPath ?? '/embeddings'}`;
      try {
        const res = await ctx.fetch(url, {
          method: 'POST',
          headers: buildHeaders(ctx),
          body: JSON.stringify(req),
          signal: ctx.signal,
        });
        ctx.onRateLimitHeaders?.(res.headers);
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          let bodyJson: Record<string, unknown> | undefined;
          try {
            bodyJson = JSON.parse(bodyText) as Record<string, unknown>;
          } catch {
            // plain text
          }
          const errInfo: UpstreamErrorInfo = { status: res.status, bodyText, bodyJson };
          const errorClass = opts.classifyError?.(errInfo) ?? defaultClassifyError(errInfo);
          return {
            ok: false,
            status: res.status,
            errorClass,
            message: bodyText.slice(0, 400) || `Upstream HTTP ${res.status}`,
            retryable: isRetryableErrorClass(errorClass),
            retryAfterMs: parseRetryAfterMs(res.headers),
          };
        }
        const data = (await res.json()) as IREmbeddingResponse;
        const usageTokens = Number(data.usage?.total_tokens ?? data.usage?.prompt_tokens ?? 0);
        return { ok: true, data, usageTokens };
      } catch (e) {
        return {
          ok: false,
          status: 502,
          errorClass: 'network',
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        };
      }
    },

    async images(
      req: IRImageGenerationRequest,
      ctx: CallContext
    ): Promise<MediaCallResult<IRImageGenerationResponse>> {
      const base = resolveBase(ctx);
      if (!base) {
        return { ok: false, status: 400, errorClass: 'bad_request', message: 'Missing baseUrl', retryable: false };
      }
      const url = `${base}${opts.imagesPath ?? '/images/generations'}`;
      try {
        const res = await ctx.fetch(url, {
          method: 'POST',
          headers: buildHeaders(ctx),
          body: JSON.stringify(req),
          signal: ctx.signal,
        });
        ctx.onRateLimitHeaders?.(res.headers);
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          let bodyJson: Record<string, unknown> | undefined;
          try {
            bodyJson = JSON.parse(bodyText) as Record<string, unknown>;
          } catch {
            // plain text
          }
          const errInfo: UpstreamErrorInfo = { status: res.status, bodyText, bodyJson };
          const errorClass = opts.classifyError?.(errInfo) ?? defaultClassifyError(errInfo);
          return {
            ok: false,
            status: res.status,
            errorClass,
            message: bodyText.slice(0, 400) || `Upstream HTTP ${res.status}`,
            retryable: isRetryableErrorClass(errorClass),
            retryAfterMs: parseRetryAfterMs(res.headers),
          };
        }
        const data = (await res.json()) as IRImageGenerationResponse;
        return { ok: true, data, usageTokens: 0 };
      } catch (e) {
        return {
          ok: false,
          status: 502,
          errorClass: 'network',
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        };
      }
    },

    async speech(
      req: IRAudioSpeechRequest,
      ctx: CallContext
    ): Promise<MediaCallResult<IRAudioSpeechResponse>> {
      const base = resolveBase(ctx);
      if (!base) {
        return { ok: false, status: 400, errorClass: 'bad_request', message: 'Missing baseUrl', retryable: false };
      }
      const url = `${base}${opts.speechPath ?? '/audio/speech'}`;
      try {
        const res = await ctx.fetch(url, {
          method: 'POST',
          headers: buildHeaders(ctx),
          body: JSON.stringify(req),
          signal: ctx.signal,
        });
        ctx.onRateLimitHeaders?.(res.headers);
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          let bodyJson: Record<string, unknown> | undefined;
          try {
            bodyJson = JSON.parse(bodyText) as Record<string, unknown>;
          } catch {
            // plain text
          }
          const errInfo: UpstreamErrorInfo = { status: res.status, bodyText, bodyJson };
          const errorClass = opts.classifyError?.(errInfo) ?? defaultClassifyError(errInfo);
          return {
            ok: false,
            status: res.status,
            errorClass,
            message: bodyText.slice(0, 400) || `Upstream HTTP ${res.status}`,
            retryable: isRetryableErrorClass(errorClass),
            retryAfterMs: parseRetryAfterMs(res.headers),
          };
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        const contentType = res.headers.get('content-type') || 'audio/mpeg';
        const estTokens = Math.max(1, Math.ceil(req.input.length / 4));
        return { ok: true, data: { bytes: buf, contentType }, usageTokens: estTokens };
      } catch (e) {
        return {
          ok: false,
          status: 502,
          errorClass: 'network',
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        };
      }
    },

    async transcriptions(
      req: IRAudioTranscriptionRequest,
      ctx: CallContext
    ): Promise<MediaCallResult<IRAudioTranscriptionResponse>> {
      const base = resolveBase(ctx);
      if (!base) {
        return { ok: false, status: 400, errorClass: 'bad_request', message: 'Missing baseUrl', retryable: false };
      }
      const url = `${base}${opts.transcriptionsPath ?? '/audio/transcriptions'}`;
      try {
        const form = new FormData();
        form.append('file', req.file, req.fileName || 'audio.wav');
        form.append('model', req.model);
        if (req.language) form.append('language', req.language);
        if (req.prompt) form.append('prompt', req.prompt);
        if (req.response_format) form.append('response_format', req.response_format);
        if (typeof req.temperature === 'number') form.append('temperature', String(req.temperature));

        // Omit Content-Type so fetch sets multipart/form-data boundary automatically
        const headers = buildHeaders(ctx);
        delete headers['Content-Type'];

        const res = await ctx.fetch(url, {
          method: 'POST',
          headers,
          body: form,
          signal: ctx.signal,
        });
        ctx.onRateLimitHeaders?.(res.headers);
        if (!res.ok) {
          const bodyText = await res.text().catch(() => '');
          let bodyJson: Record<string, unknown> | undefined;
          try {
            bodyJson = JSON.parse(bodyText) as Record<string, unknown>;
          } catch {
            // plain text
          }
          const errInfo: UpstreamErrorInfo = { status: res.status, bodyText, bodyJson };
          const errorClass = opts.classifyError?.(errInfo) ?? defaultClassifyError(errInfo);
          return {
            ok: false,
            status: res.status,
            errorClass,
            message: bodyText.slice(0, 400) || `Upstream HTTP ${res.status}`,
            retryable: isRetryableErrorClass(errorClass),
            retryAfterMs: parseRetryAfterMs(res.headers),
          };
        }
        const contentType = res.headers.get('content-type') || 'application/json';
        if (contentType.includes('application/json')) {
          const raw = (await res.json()) as { text?: string };
          const text = typeof raw.text === 'string' ? raw.text : JSON.stringify(raw);
          return {
            ok: true,
            data: { text, contentType, raw },
            usageTokens: Math.max(1, Math.ceil(text.length / 4)),
          };
        }
        const text = await res.text();
        return {
          ok: true,
          data: { text, contentType },
          usageTokens: Math.max(1, Math.ceil(text.length / 4)),
        };
      } catch (e) {
        return {
          ok: false,
          status: 502,
          errorClass: 'network',
          message: e instanceof Error ? e.message : String(e),
          retryable: true,
        };
      }
    },
  };
}
