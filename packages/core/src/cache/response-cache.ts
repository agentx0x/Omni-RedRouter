import crypto from 'node:crypto';
import type { IRRequest } from '@omni/provider-sdk';

export interface CachedResponse {
  text: string;
  model: string;
  providerId: string;
  inputTokens: number;
  outputTokens: number;
  cachedAt: number;
}

/**
 * Bounded LRU exact/normalized response cache (zero external dependencies).
 * Saves 100% of tokens and latency on repeated deterministic prompts.
 */
export class ResponseCache {
  private readonly store = new Map<string, CachedResponse>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  public hits = 0;
  public misses = 0;

  constructor(opts: { maxEntries?: number; ttlMs?: number } = {}) {
    this.maxEntries = opts.maxEntries ?? 500;
    this.ttlMs = opts.ttlMs ?? 10 * 60_000;
  }

  static computeKey(req: IRRequest): string | null {
    // Only cache deterministic / low-temperature text requests without tool execution
    if ((req.temperature ?? 0) > 0.25) return null;
    if (req.tools && req.tools.length > 0) return null;
    const normalized = JSON.stringify({
      model: req.model,
      system: req.system ?? [],
      messages: req.messages,
    });
    return crypto.createHash('sha256').update(normalized).digest('hex');
  }

  get(key: string, now = Date.now()): CachedResponse | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (now - entry.cachedAt > this.ttlMs) {
      this.store.delete(key);
      this.misses++;
      return null;
    }
    // Refresh LRU position
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    return entry;
  }

  set(key: string, value: CachedResponse): void {
    if (this.store.has(key)) this.store.delete(key);
    this.store.set(key, value);
    if (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest) this.store.delete(oldest);
    }
  }

  getStats() {
    return {
      entries: this.store.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
    };
  }
}
