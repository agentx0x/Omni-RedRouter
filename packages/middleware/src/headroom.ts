import type { IRRequest } from '@omni/provider-sdk';

export interface HeadroomOptions {
  enabled: boolean;
  url?: string; // default http://127.0.0.1:8787
  timeoutMs?: number;
}

/**
 * Optional external Headroom `/v1/compress` hook.
 * Strictly fail-open: if Headroom is unreachable, times out, or returns a larger payload,
 * the original request is returned untouched without breaking routing.
 */
export async function applyHeadroomCompression(
  req: IRRequest,
  opts: HeadroomOptions,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch
): Promise<{ request: IRRequest; savedTokens: number; applied: boolean }> {
  if (!opts.enabled || req.metadata.bypassSavers) {
    return { request: req, savedTokens: 0, applied: false };
  }
  const baseUrl = (opts.url || 'http://127.0.0.1:8787').replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 2500);
  try {
    const res = await fetchImpl(`${baseUrl}/v1/compress`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: req.model, system: req.system, messages: req.messages }),
      signal: controller.signal,
    });
    if (!res.ok) return { request: req, savedTokens: 0, applied: false };
    const json = (await res.json()) as { messages?: IRRequest['messages']; saved_tokens?: number };
    if (!Array.isArray(json.messages)) return { request: req, savedTokens: 0, applied: false };
    return {
      request: { ...req, messages: json.messages },
      savedTokens: Math.max(0, Number(json.saved_tokens ?? 0)),
      applied: true,
    };
  } catch {
    return { request: req, savedTokens: 0, applied: false };
  } finally {
    clearTimeout(timer);
  }
}
