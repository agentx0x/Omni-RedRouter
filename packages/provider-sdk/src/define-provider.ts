import { z } from 'zod';
import type { ErrorClass, ProviderModule, UpstreamErrorInfo } from './types.ts';

export const ProviderManifestSchema = z.object({
  id: z.string().min(1).regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  aliases: z.array(z.string()).optional(),
  version: z.string().default('1.0.0'),
  description: z.string().optional(),
  tier: z.enum(['subscription', 'cheap', 'free', 'selfhosted', 'cloud']),
  category: z.enum(['apikey', 'oauth', 'free', 'freeTier', 'selfhosted']),
  color: z.string().optional(),
  website: z.string().optional(),
  signupUrl: z.string().optional(),
  capabilities: z.array(z.string()).min(1),
  authModes: z.array(z.enum(['apiKey', 'oauth-poll', 'oauth-pkce', 'none'])).min(1),
  authFields: z.array(
    z.object({
      name: z.string().min(1),
      label: z.string().min(1),
      type: z.enum(['secret', 'text', 'url', 'select', 'boolean', 'number', 'textarea']),
      required: z.boolean().optional(),
      default: z.union([z.string(), z.number(), z.boolean()]).optional(),
      placeholder: z.string().optional(),
      description: z.string().optional(),
      options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
    })
  ),
  defaultBudgets: z.array(z.any()).optional(),
});

export function defineProvider(mod: ProviderModule): ProviderModule {
  ProviderManifestSchema.parse(mod.manifest);
  return mod;
}

export function defaultClassifyError(err: UpstreamErrorInfo): ErrorClass {
  const s = err.status;
  const txt = (err.bodyText || '').toLowerCase();
  if (s === 401 || s === 403) {
    if (txt.includes('quota') || txt.includes('billing') || txt.includes('credit')) return 'quota_exhausted';
    return 'auth_invalid';
  }
  if (s === 402) return 'quota_exhausted';
  if (s === 429) {
    if (txt.includes('quota') || txt.includes('insufficient_quota') || txt.includes('limit reached') || txt.includes('daily')) {
      return 'quota_exhausted';
    }
    return 'rate_limit';
  }
  if (s === 400 || s === 422) {
    if (txt.includes('context_length') || txt.includes('maximum context') || txt.includes('too many tokens')) {
      return 'context_length';
    }
    return 'bad_request';
  }
  if (s === 529 || s === 503) return 'overloaded';
  if (s >= 500) return 'server_error';
  return 'unknown';
}

export function isRetryableErrorClass(cls: ErrorClass): boolean {
  return cls !== 'bad_request' && cls !== 'content_filter';
}

export function parseRetryAfterMs(headers?: Headers | Record<string, string>): number | undefined {
  if (!headers) return undefined;
  const raw = headers instanceof Headers ? headers.get('retry-after') : headers['retry-after'];
  if (!raw) return undefined;
  const sec = Number(raw);
  if (Number.isFinite(sec)) return Math.max(0, sec * 1000);
  const dt = Date.parse(raw);
  if (Number.isFinite(dt)) return Math.max(0, dt - Date.now());
  return undefined;
}
