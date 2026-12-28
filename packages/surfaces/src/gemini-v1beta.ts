import crypto from 'node:crypto';
import type { IREvent, IRMessage, IRRequest } from '@omni/provider-sdk';

export function decodeGeminiRequest(
  model: string,
  body: Record<string, unknown>,
  stream: boolean,
  meta: Partial<IRRequest['metadata']> = {}
): IRRequest {
  const system: string[] = [];
  const sysInst = body.systemInstruction as { parts?: Array<{ text?: string }> } | undefined;
  if (sysInst?.parts) {
    const s = sysInst.parts.map((p) => p.text ?? '').filter(Boolean).join('\n');
    if (s) system.push(s);
  }

  const contents = (body.contents as Array<{ role?: string; parts?: Array<{ text?: string }> }> | undefined) ?? [];
  const messages: IRMessage[] = contents.map((c) => ({
    role: c.role === 'model' ? 'assistant' : 'user',
    content: (c.parts ?? []).filter((p) => typeof p.text === 'string').map((p) => ({ type: 'text' as const, text: p.text! })),
  }));

  const gen = (body.generationConfig ?? {}) as Record<string, unknown>;
  return {
    model,
    sourceFormat: 'gemini',
    system: system.length > 0 ? system : undefined,
    messages,
    maxOutputTokens: typeof gen.maxOutputTokens === 'number' ? gen.maxOutputTokens : undefined,
    temperature: typeof gen.temperature === 'number' ? gen.temperature : undefined,
    topP: typeof gen.topP === 'number' ? gen.topP : undefined,
    stop: Array.isArray(gen.stopSequences) ? gen.stopSequences.map(String) : undefined,
    stream,
    metadata: {
      requestId: meta.requestId ?? `gem_${crypto.randomBytes(6).toString('hex')}`,
      sessionId: meta.sessionId,
      endpointId: meta.endpointId,
      apiKeyId: meta.apiKeyId,
      bypassSavers: meta.bypassSavers,
    },
  };
}

export function encodeGeminiSSEChunk(ev: IREvent): string | null {
  if (ev.type === 'text.delta') {
    return `data: ${JSON.stringify({
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: ev.text }] } }],
    })}\n\n`;
  }
  if (ev.type === 'finish') {
    return `data: ${JSON.stringify({
      candidates: [
        {
          index: 0,
          content: { role: 'model', parts: [] },
          finishReason: ev.reason === 'length' ? 'MAX_TOKENS' : 'STOP',
        },
      ],
    })}\n\n`;
  }
  if (ev.type === 'error') {
    return `data: ${JSON.stringify({ error: { code: ev.status ?? 502, message: ev.message, status: ev.errorClass } })}\n\n`;
  }
  return null;
}

export async function collectGeminiJsonResponse(events: AsyncIterable<IREvent>) {
  let text = '';
  let finishReason = 'STOP';
  let promptTokens = 0;
  let candidatesTokens = 0;
  let errorEv: Extract<IREvent, { type: 'error' }> | null = null;

  for await (const ev of events) {
    if (ev.type === 'text.delta') text += ev.text;
    else if (ev.type === 'usage') {
      promptTokens = ev.usage.input;
      candidatesTokens = ev.usage.output;
    } else if (ev.type === 'finish') {
      finishReason = ev.reason === 'length' ? 'MAX_TOKENS' : 'STOP';
    } else if (ev.type === 'error') errorEv = ev;
  }

  if (errorEv && !text) {
    return { status: errorEv.status ?? 502, body: { error: { message: errorEv.message, status: errorEv.errorClass } } };
  }

  return {
    status: 200,
    body: {
      candidates: [
        {
          index: 0,
          content: { role: 'model', parts: [{ text }] },
          finishReason,
        },
      ],
      usageMetadata: {
        promptTokenCount: promptTokens,
        candidatesTokenCount: candidatesTokens,
        totalTokenCount: promptTokens + candidatesTokens,
      },
    },
  };
}
