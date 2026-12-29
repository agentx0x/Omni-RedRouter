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

export interface UsageOffsetEntry {
  ts: number;
  tokens: number;
  requests: number;
  usd: number;
}

export interface ExhaustedEntry {
  until: number;
  reason: string;
}

export interface WindowStatus {
  scopeKey: string;
  windowId: string;
  kind: DefaultBudgetWindow['kind'];
  unit: DefaultBudgetWindow['unit'];
  mode: 'hard' | 'soft';
  used: number;
  reserved: number;
  remaining: number;
  limit: number;
  utilization: number;
  resetAt: number | null;
  isDraining: boolean;
  isCapped: boolean;
  projectedExhaustionAt?: number | null;
  inferred?: boolean;
  manualOffset?: boolean;
  exhaustedReason?: string;
}

export interface HardCapCheck {
  capped: boolean;
  scopeKey?: string;
  windowId?: string;
  reason?: string;
}

const MIN_OUTPUT_FLOOR = 64;

export class BudgetEngine {
  private readonly policies = new Map<string, BudgetPolicy[]>();
  private readonly history = new Map<string, UsageEntry[]>(); // scopeKey -> usage entries
  private readonly activeReservations = new Map<string, Reservation>();
  private readonly concurrencyCount = new Map<string, number>();
  private readonly inferredLimits = new Map<string, { limit: number; recordedAt: number }>();
  private readonly resetFloors = new Map<string, number>();
  private readonly usageOffsets = new Map<string, UsageOffsetEntry>();
  private readonly exhaustedUntil = new Map<string, ExhaustedEntry>();

  clearHistory(): void {
    this.history.clear();
  }

  seedUsage(items: Array<{ scopeKey: string; entry: UsageEntry }>): void {
    for (const item of items) {
      const list = this.history.get(item.scopeKey) ?? [];
      list.push(item.entry);
      this.history.set(item.scopeKey, list);
    }
  }

  setResetFloor(scopeKey: string, ts: number): void {
    this.resetFloors.set(scopeKey, ts);
  }

  setResetFloors(floors: Record<string, number>): void {
    this.resetFloors.clear();
    for (const [k, v] of Object.entries(floors)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        this.resetFloors.set(k, v);
      }
    }
  }

  setUsageOffset(scopeKey: string, entry: UsageOffsetEntry): void {
    this.usageOffsets.set(scopeKey, entry);
  }

  clearUsageOffset(scopeKey: string): void {
    this.usageOffsets.delete(scopeKey);
  }

  setUsageOffsets(offsets: Record<string, UsageOffsetEntry>): void {
    this.usageOffsets.clear();
    for (const [k, v] of Object.entries(offsets)) {
      if (v && typeof v.ts === 'number' && Number.isFinite(v.ts)) {
        this.usageOffsets.set(k, {
          ts: v.ts,
          tokens: Number(v.tokens) || 0,
          requests: Number(v.requests) || 0,
          usd: Number(v.usd) || 0,
        });
      }
    }
  }

  markExhaustedUntil(scopeKey: string, until: number, reason: string, now = Date.now()): void {
    if (!Number.isFinite(until) || until <= now) {
      this.exhaustedUntil.delete(scopeKey);
      return;
    }
    this.exhaustedUntil.set(scopeKey, { until, reason });
  }

  clearExhausted(scopeKey: string): void {
    this.exhaustedUntil.delete(scopeKey);
  }

  setExhaustedMap(entries: Record<string, ExhaustedEntry>): void {
    this.exhaustedUntil.clear();
    const now = Date.now();
    for (const [k, v] of Object.entries(entries)) {
      if (v && typeof v.until === 'number' && v.until > now) {
        this.exhaustedUntil.set(k, { until: v.until, reason: String(v.reason || 'Quota exhausted until reset') });
      }
    }
  }

  getExhaustedUntil(scopeKey: string, now = Date.now()): ExhaustedEntry | undefined {
    const ex = this.exhaustedUntil.get(scopeKey);
    if (!ex) return undefined;
    if (ex.until <= now) {
      this.exhaustedUntil.delete(scopeKey);
      return undefined;
    }
    return ex;
  }

  /**
   * Returns the next calendar or rolling reset timestamp for a scope (preferring calendar windows).
   */
  resolveNextResetAt(scopeKey: string, now = Date.now()): number | null {
    const list = this.policies.get(scopeKey) ?? [];
    let calendarReset: number | null = null;
    let rollingReset: number | null = null;
    for (const policy of list) {
      for (const win of policy.windows) {
        if (win.kind === 'calendar') {
          const { resetAt } = getWindowBounds(win, now);
          if (resetAt != null && (calendarReset == null || resetAt < calendarReset)) {
            calendarReset = resetAt;
          }
        } else if (win.kind === 'rolling' && (win.periodSeconds ?? 0) >= 3600) {
          const { resetAt } = getWindowBounds(win, now);
          if (resetAt != null && (rollingReset == null || resetAt < rollingReset)) {
            rollingReset = resetAt;
          }
        }
      }
    }
    return calendarReset ?? rollingReset;
  }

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
    const floor = this.resetFloors.get(scopeKey) ?? 0;
    const cutoff = Math.max(now - lookbackMs, floor);
    const recent = (this.history.get(scopeKey) ?? []).filter((e) => e.ts >= cutoff);
    if (recent.length < 2) return null;
    const burned = recent.reduce(
      (s, e) => s + (unit === 'tokens' ? e.tokens : unit === 'requests' ? e.requests : e.usd),
      0
    );
    if (burned <= 0) return null;
    const spanMs = Math.max(60_000, now - cutoff);
    const ratePerMs = burned / spanMs;
    return Math.round(now + remaining / ratePerMs);
  }

  /**
   * Read-only pre-flight check: returns whether any HARD policy across `scopeKeys` is already exhausted.
   */
  isHardCapped(scopeKeys: string[], now = Date.now()): HardCapCheck {
    for (const scopeKey of scopeKeys) {
      const ex = this.getExhaustedUntil(scopeKey, now);
      if (ex) {
        return {
          capped: true,
          scopeKey,
          windowId: 'exhausted',
          reason: ex.reason,
        };
      }
      const list = this.policies.get(scopeKey);
      if (!list) continue;
      for (const policy of list) {
        if (policy.mode !== 'hard') continue;
        for (const win of policy.windows) {
          if (win.kind === 'concurrency') {
            const cur = this.concurrencyCount.get(scopeKey) ?? 0;
            if (cur >= win.limit) {
              return {
                capped: true,
                scopeKey,
                windowId: win.id,
                reason: `Concurrency cap (${cur}/${win.limit})`,
              };
            }
            continue;
          }
          const { used, reserved } = this.computeWindowUsage(scopeKey, win, now);
          const totalUsed = used + reserved;
          const remaining = win.limit - totalUsed;
          if (win.unit === 'requests' && remaining < 1) {
            return {
              capped: true,
              scopeKey,
              windowId: win.id,
              reason: `Request limit reached (${totalUsed}/${win.limit})`,
            };
          }
          if (win.unit === 'tokens' && remaining < MIN_OUTPUT_FLOOR) {
            return {
              capped: true,
              scopeKey,
              windowId: win.id,
              reason: `Token hard cap reached (${Math.floor(totalUsed)}/${win.limit})`,
            };
          }
          if (win.unit === 'usd' && remaining <= 0) {
            return {
              capped: true,
              scopeKey,
              windowId: win.id,
              reason: `USD hard cap reached ($${totalUsed.toFixed(4)}/$${win.limit})`,
            };
          }
        }
      }
    }
    return { capped: false };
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
      const ex = this.getExhaustedUntil(scopeKey, now);
      if (ex) {
        return {
          granted: false,
          isDraining: true,
          blockedBy: { scopeKey, windowId: 'exhausted', reason: ex.reason },
        };
      }
      const list = this.policies.get(scopeKey);
      if (!list) continue;

      for (const policy of list) {
        for (const win of policy.windows) {
          if (win.kind === 'concurrency') {
            const cur = this.concurrencyCount.get(scopeKey) ?? 0;
            if (win.limit > 0 && cur / win.limit >= policy.drainAt) {
              isDraining = true;
            }
            if (policy.mode === 'hard' && cur >= win.limit) {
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
          }

          // Soft policies warn and signal draining to prefer fresher accounts without blocking or clamping
          if (policy.mode === 'soft') {
            continue;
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
          } else if (win.unit === 'usd') {
            const estTotalUsd = (params.estInputTokens + maxAllowedOutput) * costPerToken;
            if (remaining <= 0 || (costPerToken > 0 && remaining < params.estInputTokens * costPerToken)) {
              return {
                granted: false,
                isDraining: true,
                blockedBy: { scopeKey, windowId: win.id, reason: `USD budget exhausted ($${totalUsed.toFixed(4)}/$${win.limit})` },
              };
            }
            if (costPerToken > 0 && estTotalUsd > remaining) {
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
          const remaining = Math.max(0, win.limit - cur);
          out.push({
            scopeKey,
            windowId: win.id,
            kind: win.kind,
            unit: win.unit,
            mode: policy.mode,
            used: cur,
            reserved: 0,
            remaining,
            limit: win.limit,
            utilization: win.limit > 0 ? cur / win.limit : 0,
            resetAt: null,
            isDraining: win.limit > 0 && cur / win.limit >= policy.drainAt,
            isCapped: cur >= win.limit,
          });
          continue;
        }
        const { used, reserved, resetAt, hasManualOffset } = this.computeWindowUsage(scopeKey, win, now);
        const total = used + reserved;
        const remaining = Math.max(0, win.limit - total);
        const util = win.limit > 0 ? total / win.limit : 0;
        const isCapped =
          win.unit === 'tokens'
            ? win.limit - total < MIN_OUTPUT_FLOOR
            : win.unit === 'requests'
              ? win.limit - total < 1
              : win.limit - total <= 0;
        const proj =
          win.unit !== 'concurrent'
            ? this.projectExhaustionAt(scopeKey, remaining, win.unit, now)
            : null;
        out.push({
          scopeKey,
          windowId: win.id,
          kind: win.kind,
          unit: win.unit,
          mode: policy.mode,
          used,
          reserved,
          remaining,
          limit: win.limit,
          utilization: util,
          resetAt,
          isDraining: util >= policy.drainAt,
          isCapped,
          projectedExhaustionAt: proj,
          manualOffset: hasManualOffset || undefined,
        });
      }
    }

    const ex = this.getExhaustedUntil(scopeKey, now);
    if (ex) {
      let appliedToExisting = false;
      for (const w of out) {
        if (w.kind !== 'concurrency') {
          appliedToExisting = true;
          w.used = Math.max(w.used, w.limit);
          w.remaining = 0;
          w.utilization = 1;
          w.isDraining = true;
          w.isCapped = true;
          w.resetAt = w.resetAt ?? ex.until;
          w.exhaustedReason = ex.reason;
        }
      }
      if (!appliedToExisting) {
        out.push({
          scopeKey,
          windowId: 'exhausted',
          kind: 'calendar',
          unit: 'tokens',
          mode: 'hard',
          used: 1,
          reserved: 0,
          remaining: 0,
          limit: 1,
          utilization: 1,
          resetAt: ex.until,
          isDraining: true,
          isCapped: true,
          exhaustedReason: ex.reason,
        });
      }
    }

    // Surface learned 429 inferred quota window when no explicit token window is present (expires after 24h)
    const inferred = this.inferredLimits.get(scopeKey);
    if (inferred && now - inferred.recordedAt <= 24 * 3600_000 && !out.some((w) => w.unit === 'tokens')) {
      const periodMs = 5 * 3600_000;
      const floor = this.resetFloors.get(scopeKey) ?? 0;
      const effectiveStart = Math.max(now - periodMs, floor);
      const used = (this.history.get(scopeKey) ?? [])
        .filter((e) => e.ts >= effectiveStart)
        .reduce((s, e) => s + e.tokens, 0);
      const remaining = Math.max(0, inferred.limit - used);
      const util = inferred.limit > 0 ? used / inferred.limit : 0;
      const proj = this.projectExhaustionAt(scopeKey, remaining, 'tokens', now);
      out.push({
        scopeKey,
        windowId: 'inferred-5h',
        kind: 'rolling',
        unit: 'tokens',
        mode: 'soft',
        used,
        reserved: 0,
        remaining,
        limit: inferred.limit,
        utilization: util,
        resetAt: inferred.recordedAt + periodMs,
        isDraining: util >= 0.85,
        isCapped: false,
        projectedExhaustionAt: proj,
        inferred: true,
      });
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
  ): { used: number; reserved: number; resetAt: number | null; hasManualOffset: boolean } {
    const { windowStart, resetAt } = getWindowBounds(win, now);
    const floor = this.resetFloors.get(scopeKey) ?? 0;
    const effectiveStart = Math.max(windowStart, floor);
    const entries = this.history.get(scopeKey) ?? [];
    let used = 0;
    for (const e of entries) {
      if (e.ts >= effectiveStart) {
        if (win.unit === 'tokens') used += e.tokens;
        else if (win.unit === 'requests') used += e.requests;
        else if (win.unit === 'usd') used += e.usd;
      }
    }

    let hasManualOffset = false;
    const offset = this.usageOffsets.get(scopeKey);
    if (offset && offset.ts >= effectiveStart) {
      const delta =
        win.unit === 'tokens' ? offset.tokens : win.unit === 'requests' ? offset.requests : win.unit === 'usd' ? offset.usd : 0;
      if (delta !== 0) {
        used = Math.max(0, used + delta);
        hasManualOffset = true;
      }
    }

    let reserved = 0;
    for (const r of this.activeReservations.values()) {
      if (!r.scopeKeys.includes(scopeKey)) continue;
      if (win.unit === 'tokens') reserved += r.tokens;
      else if (win.unit === 'requests') reserved += 1;
      else if (win.unit === 'usd') reserved += r.usd;
    }

    return { used, reserved, resetAt, hasManualOffset };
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
