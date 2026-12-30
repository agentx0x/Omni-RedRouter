import crypto from 'node:crypto';
import type {
  DefaultBudgetWindow,
  RateOverflowAction,
  RatePacingMode,
} from '@omni/provider-sdk';

export const DEFAULT_MAX_QUEUE_WAIT_MS = 45_000;
export const DEFAULT_MAX_QUEUE_DEPTH = 50;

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
  /** When blocked by a rate/concurrency window, estimated ms until next slot opens. */
  retryAfterMs?: number;
  /** True when the blocking window permits server-side pacing/queueing instead of immediate 429. */
  queueable?: boolean;
  concurrencyFull?: boolean;
  overflow?: RateOverflowAction;
  maxQueueWaitMs?: number;
  maxQueueDepth?: number;
  blockedBy?: { scopeKey: string; windowId: string; reason: string };
}

export interface PacingEvaluation {
  state: 'ready' | 'queueable' | 'blocked';
  waitMs: number;
  concurrencyFull: boolean;
  overflow: RateOverflowAction;
  maxQueueWaitMs: number;
  maxQueueDepth: number;
  blockingScopeKey?: string;
  windowId?: string;
  reason?: string;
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
  pacing?: RatePacingMode;
  overflow?: RateOverflowAction;
  minIntervalMs?: number;
  maxQueueWaitMs?: number;
  queuedCount?: number;
  nextSlotInMs?: number;
}

export interface HardCapCheck {
  capped: boolean;
  scopeKey?: string;
  windowId?: string;
  reason?: string;
  queuedWaitMs?: number;
  overflow?: RateOverflowAction;
}

const MIN_OUTPUT_FLOOR = 64;
const DISPATCH_RETENTION_MS = 24 * 3600_000;
const DISPATCH_SAFETY_JITTER_MS = 10;

export function isQueueableWindow(win: DefaultBudgetWindow): boolean {
  if (win.overflow !== 'queue' && win.overflow !== 'failover_then_queue') return false;
  return win.kind === 'rate' || win.kind === 'concurrency';
}

export function computeEffectiveMinIntervalMs(win: DefaultBudgetWindow): number {
  if (win.kind !== 'rate' || win.unit !== 'requests') return 0;
  if (typeof win.minIntervalMs === 'number' && Number.isFinite(win.minIntervalMs) && win.minIntervalMs > 0) {
    return Math.round(win.minIntervalMs);
  }
  if (win.pacing === 'smooth' && win.limit > 0) {
    const periodMs = Math.max(100, Math.round((win.periodSeconds ?? 60) * 1000));
    return Math.max(50, Math.ceil(periodMs / win.limit));
  }
  return 0;
}

export class BudgetEngine {
  private readonly policies = new Map<string, BudgetPolicy[]>();
  private readonly history = new Map<string, UsageEntry[]>(); // scopeKey -> usage entries
  private readonly requestDispatches = new Map<string, number[]>(); // scopeKey -> sorted dispatch timestamps (ms)
  private readonly activeReservations = new Map<string, Reservation>();
  private readonly concurrencyCount = new Map<string, number>();
  private readonly inferredLimits = new Map<string, { limit: number; recordedAt: number }>();
  private readonly resetFloors = new Map<string, number>();
  private readonly usageOffsets = new Map<string, UsageOffsetEntry>();
  private readonly exhaustedUntil = new Map<string, ExhaustedEntry>();
  private readonly ratePausedUntil = new Map<string, ExhaustedEntry>();
  private readonly releaseListeners = new Set<(scopeKeys: string[]) => void>();
  private queueCountProvider: ((scopeKey: string) => number) | null = null;

  setQueueCountProvider(fn: ((scopeKey: string) => number) | null): void {
    this.queueCountProvider = fn;
  }

  onRelease(fn: (scopeKeys: string[]) => void): () => void {
    this.releaseListeners.add(fn);
    return () => {
      this.releaseListeners.delete(fn);
    };
  }

  clearHistory(): void {
    this.history.clear();
    this.requestDispatches.clear();
    this.ratePausedUntil.clear();
  }

  seedUsage(items: Array<{ scopeKey: string; entry: UsageEntry }>): void {
    const recentCutoff = Date.now() - 3600_000;
    for (const item of items) {
      const list = this.history.get(item.scopeKey) ?? [];
      list.push(item.entry);
      this.history.set(item.scopeKey, list);

      if (item.entry.requests > 0 && item.entry.ts >= recentCutoff) {
        const dispatches = this.requestDispatches.get(item.scopeKey) ?? [];
        const count = Math.min(200, Math.round(item.entry.requests));
        for (let i = 0; i < count; i++) {
          dispatches.push(item.entry.ts);
        }
        dispatches.sort((a, b) => a - b);
        this.requestDispatches.set(item.scopeKey, dispatches);
      }
    }
  }

  setResetFloor(scopeKey: string, ts: number): void {
    this.resetFloors.set(scopeKey, ts);
    this.ratePausedUntil.delete(scopeKey);
    const list = this.requestDispatches.get(scopeKey);
    if (list) {
      const kept = list.filter((t) => t >= ts);
      if (kept.length === 0) this.requestDispatches.delete(scopeKey);
      else this.requestDispatches.set(scopeKey, kept);
    }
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

  /**
   * Records a short transient upstream rate-limit pause (e.g. from Retry-After or
   * x-ratelimit-remaining-requests: 0) so pacing queues wait cleanly instead of hammering upstream.
   */
  pauseRateUntil(scopeKey: string, until: number, reason = 'Upstream rate limit pause', now = Date.now()): void {
    if (!Number.isFinite(until) || until <= now) {
      this.ratePausedUntil.delete(scopeKey);
      return;
    }
    const existing = this.ratePausedUntil.get(scopeKey);
    if (!existing || until > existing.until) {
      this.ratePausedUntil.set(scopeKey, { until, reason });
    }
  }

  getRatePausedUntil(scopeKey: string, now = Date.now()): ExhaustedEntry | undefined {
    const entry = this.ratePausedUntil.get(scopeKey);
    if (!entry) return undefined;
    if (entry.until <= now) {
      this.ratePausedUntil.delete(scopeKey);
      return undefined;
    }
    return entry;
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
   * Evaluates pacing & hard-cap state across `scopeKeys` without mutating state.
   * Distinguishes non-queueable hard caps (daily/token/USD/reject) from queueable RPM/RPS/concurrency waits.
   */
  evaluatePacing(scopeKeys: string[], now = Date.now()): PacingEvaluation {
    let waitMs = 0;
    let concurrencyFull = false;
    let anyQueueableWait = false;
    let hasQueueablePolicy = false;
    let strictQueue = false;
    let maxQueueWaitMs = DEFAULT_MAX_QUEUE_WAIT_MS;
    let maxQueueDepth = DEFAULT_MAX_QUEUE_DEPTH;
    let blockingScopeKey: string | undefined;
    let windowId: string | undefined;
    let reason: string | undefined;

    for (const scopeKey of scopeKeys) {
      const ex = this.getExhaustedUntil(scopeKey, now);
      if (ex) {
        return {
          state: 'blocked',
          waitMs: Math.max(0, ex.until - now),
          concurrencyFull: false,
          overflow: 'reject',
          maxQueueWaitMs: 0,
          maxQueueDepth: 0,
          blockingScopeKey: scopeKey,
          windowId: 'exhausted',
          reason: ex.reason,
        };
      }

      const list = this.policies.get(scopeKey);
      if (!list) continue;

      let scopeHasQueueableRate = false;
      let scopeQueueWaitMs = DEFAULT_MAX_QUEUE_WAIT_MS;
      let scopeQueueDepth = DEFAULT_MAX_QUEUE_DEPTH;
      let scopeStrictQueue = false;

      for (const policy of list) {
        if (policy.mode !== 'hard') continue;
        for (const win of policy.windows) {
          const queueable = isQueueableWindow(win);
          if (queueable) {
            hasQueueablePolicy = true;
            if (win.kind === 'rate') {
              scopeHasQueueableRate = true;
              scopeQueueWaitMs = Math.min(scopeQueueWaitMs, win.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS);
              scopeQueueDepth = Math.min(scopeQueueDepth, win.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH);
              if (win.overflow === 'queue') scopeStrictQueue = true;
            }
          }

          if (win.kind === 'concurrency') {
            const cur = this.concurrencyCount.get(scopeKey) ?? 0;
            if (cur >= win.limit) {
              const msg = `Concurrency cap (${cur}/${win.limit})`;
              if (!queueable) {
                return {
                  state: 'blocked',
                  waitMs: 0,
                  concurrencyFull: true,
                  overflow: 'reject',
                  maxQueueWaitMs: 0,
                  maxQueueDepth: 0,
                  blockingScopeKey: scopeKey,
                  windowId: win.id,
                  reason: msg,
                };
              }
              anyQueueableWait = true;
              concurrencyFull = true;
              maxQueueWaitMs = Math.min(maxQueueWaitMs, win.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS);
              maxQueueDepth = Math.min(maxQueueDepth, win.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH);
              if (win.overflow === 'queue') strictQueue = true;
              if (waitMs < 250) {
                waitMs = 250;
                blockingScopeKey = scopeKey;
                windowId = win.id;
                reason = msg;
              }
            }
            continue;
          }

          if (win.kind === 'rate' && win.unit === 'requests') {
            const rateCheck = this.evaluateRateRequestWindow(scopeKey, win, now);
            if (rateCheck.waitMs > 0) {
              if (!queueable) {
                return {
                  state: 'blocked',
                  waitMs: rateCheck.waitMs,
                  concurrencyFull: false,
                  overflow: 'reject',
                  maxQueueWaitMs: 0,
                  maxQueueDepth: 0,
                  blockingScopeKey: scopeKey,
                  windowId: win.id,
                  reason: rateCheck.reason,
                };
              }
              anyQueueableWait = true;
              maxQueueWaitMs = Math.min(maxQueueWaitMs, win.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS);
              maxQueueDepth = Math.min(maxQueueDepth, win.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH);
              if (win.overflow === 'queue') strictQueue = true;
              if (rateCheck.waitMs >= waitMs) {
                waitMs = rateCheck.waitMs;
                blockingScopeKey = scopeKey;
                windowId = win.id;
                reason = rateCheck.reason;
              }
            }
            continue;
          }

          const { used, reserved } = this.computeWindowUsage(scopeKey, win, now);
          const totalUsed = used + reserved;
          const remaining = win.limit - totalUsed;
          if (win.unit === 'requests' && remaining < 1) {
            return {
              state: 'blocked',
              waitMs: 0,
              concurrencyFull: false,
              overflow: 'reject',
              maxQueueWaitMs: 0,
              maxQueueDepth: 0,
              blockingScopeKey: scopeKey,
              windowId: win.id,
              reason: `Request limit reached (${totalUsed}/${win.limit})`,
            };
          }
          if (win.unit === 'tokens' && remaining < MIN_OUTPUT_FLOOR) {
            return {
              state: 'blocked',
              waitMs: 0,
              concurrencyFull: false,
              overflow: 'reject',
              maxQueueWaitMs: 0,
              maxQueueDepth: 0,
              blockingScopeKey: scopeKey,
              windowId: win.id,
              reason: `Token hard cap reached (${Math.floor(totalUsed)}/${win.limit})`,
            };
          }
          if (win.unit === 'usd' && remaining <= 0) {
            return {
              state: 'blocked',
              waitMs: 0,
              concurrencyFull: false,
              overflow: 'reject',
              maxQueueWaitMs: 0,
              maxQueueDepth: 0,
              blockingScopeKey: scopeKey,
              windowId: win.id,
              reason: `USD hard cap reached ($${totalUsed.toFixed(4)}/$${win.limit})`,
            };
          }
        }
      }

      // Honor short upstream Retry-After / rate-limit header pauses when this scope has pacing enabled
      const paused = this.getRatePausedUntil(scopeKey, now);
      if (paused && scopeHasQueueableRate) {
        const pWait = Math.max(1, paused.until - now);
        anyQueueableWait = true;
        maxQueueWaitMs = Math.min(maxQueueWaitMs, scopeQueueWaitMs);
        maxQueueDepth = Math.min(maxQueueDepth, scopeQueueDepth);
        if (scopeStrictQueue) strictQueue = true;
        if (pWait >= waitMs) {
          waitMs = pWait;
          blockingScopeKey = scopeKey;
          windowId = 'upstream-pause';
          reason = paused.reason;
        }
      }
    }

    if (anyQueueableWait) {
      return {
        state: 'queueable',
        waitMs,
        concurrencyFull,
        overflow: strictQueue ? 'queue' : 'failover_then_queue',
        maxQueueWaitMs,
        maxQueueDepth,
        blockingScopeKey,
        windowId,
        reason,
      };
    }

    return {
      state: 'ready',
      waitMs: 0,
      concurrencyFull: false,
      overflow: hasQueueablePolicy ? (strictQueue ? 'queue' : 'failover_then_queue') : 'reject',
      maxQueueWaitMs,
      maxQueueDepth,
    };
  }

  /**
   * Read-only pre-flight check: returns whether any HARD policy across `scopeKeys` is already exhausted.
   * When `opts.allowQueued` is true, temporarily paced/queueable RPM/RPS/concurrency windows are NOT treated as hard-capped.
   */
  isHardCapped(scopeKeys: string[], now = Date.now(), opts?: { allowQueued?: boolean }): HardCapCheck {
    const evalRes = this.evaluatePacing(scopeKeys, now);
    if (evalRes.state === 'blocked') {
      return {
        capped: true,
        scopeKey: evalRes.blockingScopeKey,
        windowId: evalRes.windowId,
        reason: evalRes.reason,
      };
    }
    if (evalRes.state === 'queueable') {
      if (opts?.allowQueued) {
        // If estimated non-concurrency wait already exceeds maxQueueWaitMs, treat as capped so planner skips fast
        if (!evalRes.concurrencyFull && evalRes.waitMs > evalRes.maxQueueWaitMs) {
          return {
            capped: true,
            scopeKey: evalRes.blockingScopeKey,
            windowId: evalRes.windowId,
            reason: `${evalRes.reason ?? 'Rate limited'} (wait ${Math.ceil(evalRes.waitMs / 1000)}s > max ${Math.ceil(evalRes.maxQueueWaitMs / 1000)}s)`,
          };
        }
        return {
          capped: false,
          queuedWaitMs: evalRes.waitMs,
          overflow: evalRes.overflow,
        };
      }
      return {
        capped: true,
        scopeKey: evalRes.blockingScopeKey,
        windowId: evalRes.windowId,
        reason: evalRes.reason,
      };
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
   * reserves estimated tokens/concurrency/request dispatch, and clamps maxOutputTokens so hard limits are never crossed.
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

    // Track if any queueable rate/concurrency window requires waiting, while still verifying no non-queueable hard cap is breached
    let pacedBlock: ReserveResult | null = null;

    for (const scopeKey of params.scopeKeys) {
      const ex = this.getExhaustedUntil(scopeKey, now);
      if (ex) {
        return {
          granted: false,
          isDraining: true,
          queueable: false,
          overflow: 'reject',
          blockedBy: { scopeKey, windowId: 'exhausted', reason: ex.reason },
        };
      }
      const list = this.policies.get(scopeKey);
      if (!list) continue;

      let scopeHasQueueableRate = false;
      let scopeQueueWaitMs = DEFAULT_MAX_QUEUE_WAIT_MS;
      let scopeQueueDepth = DEFAULT_MAX_QUEUE_DEPTH;
      let scopeOverflow: RateOverflowAction = 'failover_then_queue';

      for (const policy of list) {
        for (const win of policy.windows) {
          const queueable = policy.mode === 'hard' && isQueueableWindow(win);
          if (queueable && win.kind === 'rate') {
            scopeHasQueueableRate = true;
            scopeQueueWaitMs = Math.min(scopeQueueWaitMs, win.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS);
            scopeQueueDepth = Math.min(scopeQueueDepth, win.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH);
            if (win.overflow === 'queue') scopeOverflow = 'queue';
          }

          if (win.kind === 'concurrency') {
            const cur = this.concurrencyCount.get(scopeKey) ?? 0;
            if (win.limit > 0 && cur / win.limit >= policy.drainAt) {
              isDraining = true;
            }
            if (policy.mode === 'hard' && cur >= win.limit) {
              const reason = `Concurrency cap (${cur}/${win.limit})`;
              if (!queueable) {
                return {
                  granted: false,
                  isDraining: true,
                  queueable: false,
                  concurrencyFull: true,
                  overflow: 'reject',
                  blockedBy: { scopeKey, windowId: win.id, reason },
                };
              }
              pacedBlock = mergePacedBlock(pacedBlock, {
                granted: false,
                isDraining: true,
                retryAfterMs: 250,
                queueable: true,
                concurrencyFull: true,
                overflow: win.overflow ?? 'failover_then_queue',
                maxQueueWaitMs: win.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS,
                maxQueueDepth: win.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH,
                blockedBy: { scopeKey, windowId: win.id, reason },
              });
            }
            continue;
          }

          if (win.kind === 'rate' && win.unit === 'requests') {
            const rateCheck = this.evaluateRateRequestWindow(scopeKey, win, now);
            const util = win.limit > 0 ? rateCheck.used / win.limit : 0;
            if (util >= policy.drainAt) {
              isDraining = true;
            }
            if (policy.mode === 'soft') continue;

            if (rateCheck.waitMs > 0) {
              if (!queueable) {
                return {
                  granted: false,
                  isDraining: true,
                  retryAfterMs: rateCheck.waitMs,
                  queueable: false,
                  overflow: 'reject',
                  blockedBy: { scopeKey, windowId: win.id, reason: rateCheck.reason },
                };
              }
              pacedBlock = mergePacedBlock(pacedBlock, {
                granted: false,
                isDraining: true,
                retryAfterMs: rateCheck.waitMs,
                queueable: true,
                concurrencyFull: false,
                overflow: win.overflow ?? 'failover_then_queue',
                maxQueueWaitMs: win.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS,
                maxQueueDepth: win.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH,
                blockedBy: { scopeKey, windowId: win.id, reason: rateCheck.reason },
              });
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
                queueable: false,
                overflow: 'reject',
                blockedBy: { scopeKey, windowId: win.id, reason: `Request limit reached (${totalUsed}/${win.limit})` },
              };
            }
          } else if (win.unit === 'tokens') {
            if (remaining < params.estInputTokens + MIN_OUTPUT_FLOOR) {
              return {
                granted: false,
                isDraining: true,
                queueable: false,
                overflow: 'reject',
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
                queueable: false,
                overflow: 'reject',
                blockedBy: { scopeKey, windowId: win.id, reason: `USD budget exhausted ($${totalUsed.toFixed(4)}/$${win.limit})` },
              };
            }
            if (costPerToken > 0 && estTotalUsd > remaining) {
              const affordOut = Math.floor(remaining / costPerToken - params.estInputTokens);
              if (affordOut < MIN_OUTPUT_FLOOR) {
                return {
                  granted: false,
                  isDraining: true,
                  queueable: false,
                  overflow: 'reject',
                  blockedBy: { scopeKey, windowId: win.id, reason: 'USD headroom too low for minimum output' },
                };
              }
              maxAllowedOutput = Math.min(maxAllowedOutput, affordOut);
            }
          }
        }
      }

      const paused = this.getRatePausedUntil(scopeKey, now);
      if (paused && scopeHasQueueableRate) {
        const pWait = Math.max(1, paused.until - now);
        pacedBlock = mergePacedBlock(pacedBlock, {
          granted: false,
          isDraining: true,
          retryAfterMs: pWait,
          queueable: true,
          concurrencyFull: false,
          overflow: scopeOverflow,
          maxQueueWaitMs: scopeQueueWaitMs,
          maxQueueDepth: scopeQueueDepth,
          blockedBy: { scopeKey, windowId: 'upstream-pause', reason: paused.reason },
        });
      }
    }

    if (pacedBlock) {
      return pacedBlock;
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
      this.recordRequestDispatch(sk, now);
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
    this.notifyReleased(res.scopeKeys);
  }

  release(reservationId: string, opts?: { revertDispatch?: boolean }): void {
    const res = this.activeReservations.get(reservationId);
    if (!res) return;
    this.activeReservations.delete(reservationId);
    for (const sk of res.scopeKeys) {
      this.decrementConcurrency(sk);
      if (opts?.revertDispatch) {
        const list = this.requestDispatches.get(sk);
        if (list) {
          const idx = list.lastIndexOf(res.createdAt);
          if (idx >= 0) list.splice(idx, 1);
        }
      }
    }
    this.notifyReleased(res.scopeKeys);
  }

  getScopeStatuses(scopeKey: string, now = Date.now()): WindowStatus[] {
    const list = this.policies.get(scopeKey) ?? [];
    const out: WindowStatus[] = [];
    const queuedCount = this.queueCountProvider ? this.queueCountProvider(scopeKey) : 0;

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
            overflow: win.overflow,
            maxQueueWaitMs: win.maxQueueWaitMs,
            queuedCount: queuedCount > 0 ? queuedCount : undefined,
          });
          continue;
        }

        if (win.kind === 'rate' && win.unit === 'requests') {
          const rateCheck = this.evaluateRateRequestWindow(scopeKey, win, now);
          const paused = this.getRatePausedUntil(scopeKey, now);
          const pauseWait = paused ? Math.max(0, paused.until - now) : 0;
          const nextSlotInMs = Math.max(rateCheck.waitMs, pauseWait);
          const remaining = Math.max(0, win.limit - rateCheck.used);
          const util = win.limit > 0 ? rateCheck.used / win.limit : 0;
          const minIntervalMs = computeEffectiveMinIntervalMs(win);
          out.push({
            scopeKey,
            windowId: win.id,
            kind: win.kind,
            unit: win.unit,
            mode: policy.mode,
            used: rateCheck.used,
            reserved: 0,
            remaining,
            limit: win.limit,
            utilization: util,
            resetAt: rateCheck.resetAt,
            isDraining: util >= policy.drainAt || nextSlotInMs > 0,
            isCapped: remaining < 1,
            pacing: win.pacing,
            overflow: win.overflow,
            minIntervalMs: minIntervalMs > 0 ? minIntervalMs : undefined,
            maxQueueWaitMs: win.maxQueueWaitMs,
            queuedCount: queuedCount > 0 ? queuedCount : undefined,
            nextSlotInMs: nextSlotInMs > 0 ? nextSlotInMs : undefined,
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
        if (w.kind !== 'concurrency' && w.kind !== 'rate') {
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

  private notifyReleased(scopeKeys: string[]): void {
    for (const fn of this.releaseListeners) {
      try {
        fn(scopeKeys);
      } catch {
        // isolate listener errors
      }
    }
  }

  private recordRequestDispatch(scopeKey: string, ts: number): void {
    let list = this.requestDispatches.get(scopeKey);
    if (!list) {
      list = [];
      this.requestDispatches.set(scopeKey, list);
    }
    list.push(ts);
    if (list.length > 2000) {
      const cutoff = ts - DISPATCH_RETENTION_MS;
      const pruned = list.filter((t) => t >= cutoff);
      this.requestDispatches.set(scopeKey, pruned);
    }
  }

  private evaluateRateRequestWindow(
    scopeKey: string,
    win: DefaultBudgetWindow,
    now: number
  ): { used: number; waitMs: number; resetAt: number | null; reason: string } {
    const periodMs = Math.max(100, Math.round((win.periodSeconds ?? 60) * 1000));
    const floor = this.resetFloors.get(scopeKey) ?? 0;
    const effectiveStart = Math.max(now - periodMs, floor);
    const dispatches = this.requestDispatches.get(scopeKey) ?? [];

    // Collect timestamps inside the active sliding window
    let firstIdx = dispatches.length;
    for (let i = dispatches.length - 1; i >= 0; i--) {
      if (dispatches[i]! >= effectiveStart) {
        firstIdx = i;
      } else {
        break;
      }
    }
    const activeCount = dispatches.length - firstIdx;

    let windowWaitMs = 0;
    let resetAt: number | null = activeCount > 0 ? dispatches[firstIdx]! + periodMs : null;

    if (activeCount >= win.limit && win.limit > 0) {
      const limitingIdx = dispatches.length - win.limit;
      const limitingTs = dispatches[limitingIdx] ?? now;
      const openAt = limitingTs + periodMs + DISPATCH_SAFETY_JITTER_MS;
      windowWaitMs = Math.max(1, openAt - now);
      resetAt = openAt;
    }

    let spacingWaitMs = 0;
    const minIntervalMs = computeEffectiveMinIntervalMs(win);
    if (minIntervalMs > 0 && dispatches.length > 0) {
      const lastTs = dispatches[dispatches.length - 1]!;
      if (lastTs >= floor) {
        const nextAllowedAt = lastTs + minIntervalMs;
        if (nextAllowedAt > now) {
          spacingWaitMs = nextAllowedAt - now;
          if (resetAt == null || nextAllowedAt < resetAt) {
            resetAt = nextAllowedAt;
          }
        }
      }
    }

    const waitMs = Math.max(windowWaitMs, spacingWaitMs);
    const periodLabel =
      periodMs % 60_000 === 0
        ? `${periodMs / 60_000}m`
        : `${Math.round((periodMs / 1000) * 10) / 10}s`;
    const reason =
      windowWaitMs >= spacingWaitMs && windowWaitMs > 0
        ? `Request rate limit (${activeCount}/${win.limit} per ${periodLabel})`
        : spacingWaitMs > 0
          ? `Smooth pacing (${(minIntervalMs / 1000).toFixed(1)}s spacing for ${win.limit}/${periodLabel})`
          : '';

    return { used: activeCount, waitMs, resetAt, reason };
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

function mergePacedBlock(prev: ReserveResult | null, next: ReserveResult): ReserveResult {
  if (!prev) return next;
  const prevWait = prev.retryAfterMs ?? 0;
  const nextWait = next.retryAfterMs ?? 0;
  const overflow: RateOverflowAction =
    prev.overflow === 'queue' || next.overflow === 'queue' ? 'queue' : 'failover_then_queue';
  return {
    granted: false,
    isDraining: true,
    retryAfterMs: Math.max(prevWait, nextWait),
    queueable: true,
    concurrencyFull: Boolean(prev.concurrencyFull || next.concurrencyFull),
    overflow,
    maxQueueWaitMs: Math.min(
      prev.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS,
      next.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS
    ),
    maxQueueDepth: Math.min(
      prev.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH,
      next.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH
    ),
    blockedBy: nextWait >= prevWait ? next.blockedBy : prev.blockedBy,
  };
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
