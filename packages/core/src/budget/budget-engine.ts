import crypto from 'node:crypto';
import type { DefaultBudgetWindow } from '@omni/provider-sdk';

export interface BudgetPolicy {
  id: string;
  scopeKey: string; // e.g. "account:conn_1", "apikey:key_1", "global:*"
  mode: 'hard' | 'soft';
  drainAt: number; // 0.85
  windows: DefaultBudgetWindow[];
}

export interface UsageEntry {
  ts: number;
  tokens: number;
  requests: number;
  usd: number;
}

export interface Reservation {
  id: string;
  scopeKeys: string[];
  tokens: number;
  usd: number;
  createdAt: number;
  committed: boolean;
}

export interface ReserveResult {
  granted: boolean;
  reservationId?: string;
  clampedMaxOutputTokens?: number;
  isDraining: boolean;
  blockedBy?: { scopeKey: string; windowId: string; reason: string };
}

export interface WindowStatus {
  scopeKey: string;
  windowId: string;
  kind: DefaultBudgetWindow['kind'];
  unit: DefaultBudgetWindow['unit'];
  used: number;
  reserved: number;
  limit: number;
  utilization: number;
  resetAt: number | null;
  isDraining: boolean;
  projectedExhaustionAt?: number | null;
  inferred?: boolean;
}

const MIN_OUTPUT_FLOOR = 64;

export class BudgetEngine {
  private readonly policies = new Map<string, BudgetPolicy[]>();
  private readonly history = new Map<string, UsageEntry[]>(); // scopeKey -> usage entries
  private readonly activeReservations = new Map<string, Reservation>();
  private readonly concurrencyCount = new Map<string, number>();
  private readonly inferredLimits = new Map<string, { limit: number; recordedAt: number }>();

  /**
   * Learned quota inference: when an account returns 429/quota_exhausted without published headers,
   * record the current rolling usage level as an inferred soft ceiling for future routing decisions.
   */
  recordInferredExhaustion(scopeKey: string, now = Date.now()): number {
    const entries = this.history.get(scopeKey) ?? [];
    const last5h = entries.filter((e) => e.ts >= now - 5 * 3600_000).reduce((s, e) => s + e.tokens, 0);
    const inferredLimit = Math.max(10_000, last5h);
    this.inferredLimits.set(scopeKey, { limit: inferredLimit, recordedAt: now });
    return inferredLimit;
  }

  getInferredLimit(scopeKey: string): { limit: number; recordedAt: number } | undefined {
    return this.inferredLimits.get(scopeKey);
  }

  /**
   * Projects exhaustion timestamp based on burn rate over the last 30 minutes.
   */
  projectExhaustionAt(scopeKey: string, remaining: number, unit: 'tokens' | 'requests' | 'usd', now = Date.now()): number | null {
    if (remaining <= 0) return now;
    const lookbackMs = 30 * 60_000;
    const recent = (this.history.get(scopeKey) ?? []).filter((e) => e.ts >= now - lookbackMs);
    if (recent.length < 2) return null;
    const burned = recent.reduce(
      (s, e) => s + (unit === 'tokens' ? e.tokens : unit === 'requests' ? e.requests : e.usd),
      0
    );
    if (burned <= 0) return null;
    const ratePerMs = burned / lookbackMs;
    return Math.round(now + remaining / ratePerMs);
  }

  setPolicies(list: BudgetPolicy[]): void {
    this.policies.clear();
    for (const p of list) {
      const arr = this.policies.get(p.scopeKey) ?? [];
      arr.push(p);
      this.policies.set(p.scopeKey, arr);
    }
  }

  addPolicy(p: BudgetPolicy): void {
    const arr = this.policies.get(p.scopeKey) ?? [];
    arr.push(p);
    this.policies.set(p.scopeKey, arr);
  }

  /**
   * Synchronously (atomically in JS event loop) evaluates all scopes & windows,
   * reserves estimated tokens/concurrency, and clamps maxOutputTokens so hard limits are never crossed.
   */
  reserve(params: {
    scopeKeys: string[];
    estInputTokens: number;
    requestedMaxOutputTokens: number;
    estCostPerTokenUsd?: number;
    allowDraining?: boolean;
    now?: number;
  }): ReserveResult {
    const now = params.now ?? Date.now();
    const costPerToken = params.estCostPerTokenUsd ?? 0;
    let maxAllowedOutput = params.requestedMaxOutputTokens;
    let isDraining = false;

    for (const scopeKey of params.scopeKeys) {
      const list = this.policies.get(scopeKey);
      if (!list) continue;

      for (const policy of list) {
        for (const win of policy.windows) {
          if (win.kind === 'concurrency') {
            const cur = this.concurrencyCount.get(scopeKey) ?? 0;
            if (cur >= win.limit) {
              return {
                granted: false,
                isDraining: true,
                blockedBy: { scopeKey, windowId: win.id, reason: `Concurrency cap (${cur}/${win.limit})` },
              };
            }
            continue;
          }

          const { used, reserved } = this.computeWindowUsage(scopeKey, win, now);
          const totalUsed = used + reserved;
          const util = win.limit > 0 ? totalUsed / win.limit : 0;
          if (util >= policy.drainAt) {
            isDraining = true;
            if (!params.allowDraining && policy.mode === 'hard') {
              // For non-sticky new sessions, draining accounts can be skipped if caller requests
            }
          }

          const remaining = win.limit - totalUsed;

          if (win.unit === 'requests') {
            if (remaining < 1) {
              return {
                granted: false,
                isDraining: true,
                blockedBy: { scopeKey, windowId: win.id, reason: `Request limit reached (${totalUsed}/${win.limit})` },
              };
            }
          } else if (win.unit === 'tokens') {
            if (policy.mode === 'hard') {
              if (remaining < params.estInputTokens + MIN_OUTPUT_FLOOR) {
                return {
                  granted: false,
                  isDraining: true,
                  blockedBy: {
                    scopeKey,
                    windowId: win.id,
                    reason: `Token headroom too low (${Math.max(0, Math.floor(remaining))} left, need >= ${params.estInputTokens + MIN_OUTPUT_FLOOR})`,
                  },
                };
              }
              const availOut = Math.floor(remaining - params.estInputTokens);
              if (availOut < maxAllowedOutput) {
                maxAllowedOutput = Math.max(MIN_OUTPUT_FLOOR, availOut);
              }
            } else if (remaining <= 0) {
              return {
                granted: false,
                isDraining: true,
                blockedBy: { scopeKey, windowId: win.id, reason: `Soft token limit exceeded (${totalUsed}/${win.limit})` },
              };
            }
          } else if (win.unit === 'usd') {
            const estTotalUsd = (params.estInputTokens + maxAllowedOutput) * costPerToken;
            if (remaining <= 0 || (policy.mode === 'hard' && costPerToken > 0 && remaining < params.estInputTokens * costPerToken)) {
              return {
                granted: false,
                isDraining: true,
                blockedBy: { scopeKey, windowId: win.id, reason: `USD budget exhausted ($${totalUsed.toFixed(4)}/$${win.limit})` },
              };
            }
            if (policy.mode === 'hard' && costPerToken > 0 && estTotalUsd > remaining) {
              const affordOut = Math.floor(remaining / costPerToken - params.estInputTokens);
              if (affordOut < MIN_OUTPUT_FLOOR) {
                return {
                  granted: false,
                  isDraining: true,
                  blockedBy: { scopeKey, windowId: win.id, reason: 'USD headroom too low for minimum output' },
                };
              }
              maxAllowedOutput = Math.min(maxAllowedOutput, affordOut);
            }
          }
        }
      }
    }

    const reservedTokens = params.estInputTokens + maxAllowedOutput;
    const reservedUsd = reservedTokens * costPerToken;
    const id = `res_${crypto.randomBytes(6).toString('hex')}`;
    this.activeReservations.set(id, {
      id,
      scopeKeys: [...params.scopeKeys],
      tokens: reservedTokens,
      usd: reservedUsd,
      createdAt: now,
      committed: false,
    });
    for (const sk of params.scopeKeys) {
      this.concurrencyCount.set(sk, (this.concurrencyCount.get(sk) ?? 0) + 1);
    }

    return {
      granted: true,
      reservationId: id,
      clampedMaxOutputTokens: maxAllowedOutput,
      isDraining,
    };
  }

  commit(reservationId: string, actual: { inputTokens: number; outputTokens: number; costUsd?: number }, now = Date.now()): void {
    const res = this.activeReservations.get(reservationId);
    if (!res || res.committed) return;
    res.committed = true;
    this.activeReservations.delete(reservationId);

    const totalTokens = actual.inputTokens + actual.outputTokens;
    for (const sk of res.scopeKeys) {
      this.decrementConcurrency(sk);
      const list = this.history.get(sk) ?? [];
      list.push({ ts: now, tokens: totalTokens, requests: 1, usd: actual.costUsd ?? 0 });
      this.history.set(sk, list);
    }
  }

  release(reservationId: string): void {
    const res = this.activeReservations.get(reservationId);
    if (!res) return;
    this.activeReservations.delete(reservationId);
    for (const sk of res.scopeKeys) {
      this.decrementConcurrency(sk);
    }
  }

  getScopeStatuses(scopeKey: string, now = Date.now()): WindowStatus[] {
    const list = this.policies.get(scopeKey) ?? [];
    const out: WindowStatus[] = [];
    for (const policy of list) {
      for (const win of policy.windows) {
        if (win.kind === 'concurrency') {
          const cur = this.concurrencyCount.get(scopeKey) ?? 0;
          out.push({
            scopeKey,
            windowId: win.id,
            kind: win.kind,
            unit: win.unit,
            used: cur,
            reserved: 0,
            limit: win.limit,
            utilization: win.limit > 0 ? cur / win.limit : 0,
            resetAt: null,
            isDraining: win.limit > 0 && cur / win.limit >= policy.drainAt,
          });
          continue;
        }
        const { used, reserved, resetAt } = this.computeWindowUsage(scopeKey, win, now);
        const util = win.limit > 0 ? (used + reserved) / win.limit : 0;
        const proj =
          win.unit !== 'concurrent'
            ? this.projectExhaustionAt(scopeKey, Math.max(0, win.limit - used - reserved), win.unit, now)
            : null;
        out.push({
          scopeKey,
          windowId: win.id,
          kind: win.kind,
          unit: win.unit,
          used,
          reserved,
          limit: win.limit,
          utilization: util,
          resetAt,
          isDraining: util >= policy.drainAt,
          projectedExhaustionAt: proj,
        });
      }
    }
    return out;
  }

  getMaxUtilization(scopeKey: string, now = Date.now()): number {
    const statuses = this.getScopeStatuses(scopeKey, now);
    if (statuses.length === 0) return 0;
    return Math.max(...statuses.map((s) => s.utilization));
  }

  private decrementConcurrency(sk: string): void {
    const cur = this.concurrencyCount.get(sk) ?? 0;
    if (cur <= 1) this.concurrencyCount.delete(sk);
    else this.concurrencyCount.set(sk, cur - 1);
  }

  private computeWindowUsage(
    scopeKey: string,
    win: DefaultBudgetWindow,
    now: number
  ): { used: number; reserved: number; resetAt: number | null } {
    const { windowStart, resetAt } = getWindowBounds(win, now);
    const entries = this.history.get(scopeKey) ?? [];
    let used = 0;
    for (const e of entries) {
      if (e.ts >= windowStart) {
        if (win.unit === 'tokens') used += e.tokens;
        else if (win.unit === 'requests') used += e.requests;
        else if (win.unit === 'usd') used += e.usd;
      }
    }

    let reserved = 0;
    for (const r of this.activeReservations.values()) {
      if (!r.scopeKeys.includes(scopeKey)) continue;
      if (win.unit === 'tokens') reserved += r.tokens;
      else if (win.unit === 'requests') reserved += 1;
      else if (win.unit === 'usd') reserved += r.usd;
    }

    return { used, reserved, resetAt };
  }
}

export function getWindowBounds(win: DefaultBudgetWindow, now: number): { windowStart: number; resetAt: number | null } {
  if (win.kind === 'rate' || win.kind === 'rolling') {
    const periodMs = (win.periodSeconds ?? 60) * 1000;
    return { windowStart: now - periodMs, resetAt: now + periodMs };
  }
  if (win.kind === 'calendar') {
    const d = new Date(now);
    const [hh = 0, mm = 0] = (win.resetTimeUtc ?? '00:00').split(':').map(Number);
    if (win.calendarPeriod === 'month') {
      const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, hh, mm, 0, 0);
      const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1, hh, mm, 0, 0);
      return { windowStart: start, resetAt: next };
    }
    if (win.calendarPeriod === 'week') {
      const day = d.getUTCDay(); // 0=Sun
      const diffToMon = (day + 6) % 7;
      const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon, hh, mm, 0, 0);
      return { windowStart: start, resetAt: start + 7 * 86400_000 };
    }
    // day
    let start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm, 0, 0);
    if (start > now) start -= 86400_000;
    return { windowStart: start, resetAt: start + 86400_000 };
  }
  return { windowStart: 0, resetAt: null };
}
