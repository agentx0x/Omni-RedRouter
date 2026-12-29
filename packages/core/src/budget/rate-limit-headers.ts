import type { ProviderQuotaSnapshot } from '@omni/provider-sdk';

/**
 * Parses duration strings (e.g. "1h2m3s", "45s", "500ms", "2m30s", "1d"),
 * Unix epoch seconds/ms, or ISO-8601 timestamps into an absolute epoch-ms reset time.
 */
export function parseResetHeaderToMs(raw: string | null, now = Date.now()): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Numeric: either seconds-from-now, epoch seconds, or epoch ms
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) return null;
    if (num > 1e12) return Math.round(num); // epoch ms
    if (num > 1e9) return Math.round(num * 1000); // epoch sec
    return Math.round(now + num * 1000); // relative seconds
  }

  // Duration string like "1d2h3m4s", "6m0s", "250ms", "45.5s"
  const durRegex = /(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)/gi;
  let totalMs = 0;
  let matched = false;
  let match: RegExpExecArray | null;
  while ((match = durRegex.exec(trimmed)) !== null) {
    const val = Number(match[1]);
    const unit = match[2]!.toLowerCase();
    if (!Number.isFinite(val)) continue;
    matched = true;
    if (unit === 'ms') totalMs += val;
    else if (unit === 's') totalMs += val * 1000;
    else if (unit === 'm') totalMs += val * 60_000;
    else if (unit === 'h') totalMs += val * 3600_000;
    else if (unit === 'd') totalMs += val * 86400_000;
  }
  if (matched && totalMs > 0) {
    return Math.round(now + totalMs);
  }

  // ISO-8601 or HTTP-date
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate) && parsedDate > 0) {
    return parsedDate;
  }

  return null;
}

function readNum(headers: Headers, names: string[]): number | null {
  for (const name of names) {
    const v = headers.get(name);
    if (v != null && v.trim() !== '') {
      const n = Number(v.trim());
      if (Number.isFinite(n) && n >= 0) return n;
    }
  }
  return null;
}

function readStr(headers: Headers, names: string[]): string | null {
  for (const name of names) {
    const v = headers.get(name);
    if (v != null && v.trim() !== '') return v.trim();
  }
  return null;
}

/**
 * Extracts standardized quota snapshots from OpenAI / Groq / Cerebras / Together / Anthropic
 * response rate-limit headers.
 */
export function parseRateLimitHeaders(headers: Headers, now = Date.now()): ProviderQuotaSnapshot[] {
  const snapshots: ProviderQuotaSnapshot[] = [];

  // 1. Token rate-limit headers (OpenAI, Groq, Cerebras, Anthropic)
  const tokLimit = readNum(headers, [
    'x-ratelimit-limit-tokens',
    'anthropic-ratelimit-tokens-limit',
    'x-ratelimit-limit-tokens-day',
  ]);
  const tokRemaining = readNum(headers, [
    'x-ratelimit-remaining-tokens',
    'anthropic-ratelimit-tokens-remaining',
    'x-ratelimit-remaining-tokens-day',
  ]);
  const tokReset = parseResetHeaderToMs(
    readStr(headers, [
      'x-ratelimit-reset-tokens',
      'anthropic-ratelimit-tokens-reset',
      'x-ratelimit-reset-tokens-day',
    ]),
    now
  );

  if (tokLimit != null && tokLimit > 0 && tokRemaining != null) {
    snapshots.push({
      windowKey: 'header-tokens',
      used: Math.max(0, tokLimit - tokRemaining),
      limitVal: tokLimit,
      unit: 'tokens',
      resetAt: tokReset,
      inferred: false,
    });
  }

  // 2. Request rate-limit headers
  const reqLimit = readNum(headers, [
    'x-ratelimit-limit-requests',
    'anthropic-ratelimit-requests-limit',
    'x-ratelimit-limit-requests-day',
  ]);
  const reqRemaining = readNum(headers, [
    'x-ratelimit-remaining-requests',
    'anthropic-ratelimit-requests-remaining',
    'x-ratelimit-remaining-requests-day',
  ]);
  const reqReset = parseResetHeaderToMs(
    readStr(headers, [
      'x-ratelimit-reset-requests',
      'anthropic-ratelimit-requests-reset',
      'x-ratelimit-reset-requests-day',
    ]),
    now
  );

  if (reqLimit != null && reqLimit > 0 && reqRemaining != null) {
    snapshots.push({
      windowKey: 'header-requests',
      used: Math.max(0, reqLimit - reqRemaining),
      limitVal: reqLimit,
      unit: 'requests',
      resetAt: reqReset,
      inferred: false,
    });
  }

  return snapshots;
}
