import type { ErrorClass } from '@omni/provider-sdk';

export interface BreakerState {
  state: 'closed' | 'open' | 'half-open';
  failures: number;
  openUntil: number;
  lastErrorClass?: ErrorClass;
  lastErrorMessage?: string;
}

export class CircuitBreakerMap {
  private readonly states = new Map<string, BreakerState>();
  private readonly failureThreshold: number;
  private readonly baseCooldownMs: number;

  constructor(failureThreshold = 3, baseCooldownMs = 30_000) {
    this.failureThreshold = failureThreshold;
    this.baseCooldownMs = baseCooldownMs;
  }

  private key(connectionId: string, model: string): string {
    return `${connectionId}::${model}`;
  }

  canExecute(connectionId: string, model: string, now = Date.now()): boolean {
    const s = this.states.get(this.key(connectionId, model));
    if (!s || s.state === 'closed') return true;
    if (now >= s.openUntil) {
      s.state = 'half-open';
      return true;
    }
    return false;
  }

  recordSuccess(connectionId: string, model: string): void {
    this.states.delete(this.key(connectionId, model));
  }

  recordFailure(
    connectionId: string,
    model: string,
    errorClass: ErrorClass,
    message: string,
    retryAfterMs?: number,
    now = Date.now()
  ): void {
    const k = this.key(connectionId, model);
    const existing = this.states.get(k) ?? { state: 'closed' as const, failures: 0, openUntil: 0 };
    existing.failures += 1;
    existing.lastErrorClass = errorClass;
    existing.lastErrorMessage = message;

    const immediateOpen =
      errorClass === 'quota_exhausted' ||
      errorClass === 'account_restricted' ||
      errorClass === 'auth_invalid' ||
      errorClass === 'rate_limit';

    if (immediateOpen || existing.failures >= this.failureThreshold) {
      existing.state = 'open';
      const defaultCooldown =
        errorClass === 'quota_exhausted' || errorClass === 'account_restricted'
          ? 10 * 60_000
          : errorClass === 'auth_invalid'
            ? 30 * 60_000
            : this.baseCooldownMs * Math.min(8, 2 ** (existing.failures - 1));
      existing.openUntil = now + (retryAfterMs ?? defaultCooldown);
    }
    this.states.set(k, existing);
  }

  getState(connectionId: string, model: string): BreakerState | undefined {
    return this.states.get(this.key(connectionId, model));
  }

  listOpen(now = Date.now()): Array<{ key: string; state: BreakerState }> {
    const out: Array<{ key: string; state: BreakerState }> = [];
    for (const [key, state] of this.states.entries()) {
      if (state.state === 'open' && now < state.openUntil) {
        out.push({ key, state });
      }
    }
    return out;
  }
}
