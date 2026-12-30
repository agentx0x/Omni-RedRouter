import {
  DEFAULT_MAX_QUEUE_DEPTH,
  DEFAULT_MAX_QUEUE_WAIT_MS,
  type BudgetEngine,
  type ReserveResult,
} from './budget-engine.ts';

export interface PacerTarget {
  /** Caller-defined key (e.g. candidate index or connectionId::model) */
  id: string;
  scopeKeys: string[];
  estInputTokens: number;
  requestedMaxOutputTokens: number;
  estCostPerTokenUsd?: number;
}

export type PacerAcquireResult =
  | {
      ok: true;
      targetId: string;
      reservation: ReserveResult;
      waitedMs: number;
    }
  | {
      ok: false;
      reason: 'aborted' | 'timeout' | 'queue_full' | 'blocked';
      waitedMs: number;
      retryAfterMs?: number;
      message: string;
      blockedBy?: { scopeKey: string; windowId: string; reason: string };
    };

interface ActiveWaiter {
  id: number;
  targets: PacerTarget[];
  trackedScopes: string[];
  startedAt: number;
  deadlineAt: number;
  nextWakeAt: number;
  settled: boolean;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (result: PacerAcquireResult) => void;
}

/**
 * Pure-Node, zero-dependency FIFO request pacer and wait-queue for RPM / RPS / smooth-spacing / concurrency limits.
 * Coordinates with BudgetEngine so client harnesses wait smoothly instead of hitting immediate HTTP 429 bursts.
 */
export class RequestPacer {
  private readonly budget: BudgetEngine;
  private readonly waiters: ActiveWaiter[] = [];
  private readonly scopeCounts = new Map<string, number>();
  private nextWaiterId = 1;
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduledWakeAt: number | null = null;
  private readonly unsubscribeRelease: () => void;

  constructor(budget: BudgetEngine) {
    this.budget = budget;
    this.budget.setQueueCountProvider((sk) => this.getQueuedCount(sk));
    this.unsubscribeRelease = this.budget.onRelease((releasedScopes) => {
      if (this.waiters.length === 0) return;
      const releasedSet = new Set(releasedScopes);
      const relevant = this.waiters.some((w) => w.trackedScopes.some((s) => releasedSet.has(s)));
      if (relevant) {
        this.drainWaiters();
      }
    });
  }

  getQueuedCount(scopeKey: string): number {
    return this.scopeCounts.get(scopeKey) ?? 0;
  }

  getTotalQueued(): number {
    return this.waiters.length;
  }

  getQueuedByScope(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const [k, v] of this.scopeCounts.entries()) {
      if (v > 0) out[k] = v;
    }
    return out;
  }

  /**
   * Attempts to immediately reserve one of `targets` (in order).
   * If all queueable targets are temporarily paced or concurrency-full, parks the request in a FIFO queue
   * until the earliest target opens (or until maxQueueWaitMs / AbortSignal triggers).
   */
  async acquire(params: {
    targets: PacerTarget[];
    signal?: AbortSignal;
    onQueued?: (info: { targetId: string; waitMs: number; queueDepth: number; reason: string }) => void;
  }): Promise<PacerAcquireResult> {
    const startedAt = Date.now();
    if (params.targets.length === 0) {
      return {
        ok: false,
        reason: 'blocked',
        waitedMs: 0,
        message: 'No pacing targets provided.',
      };
    }

    if (params.signal?.aborted) {
      return {
        ok: false,
        reason: 'aborted',
        waitedMs: 0,
        message: 'Client aborted request before dispatch.',
      };
    }

    // 1. Fast path: try immediate synchronous reserve across targets in priority order
    let bestQueueable: {
      target: PacerTarget;
      res: ReserveResult;
      waitMs: number;
    } | null = null;
    let lastBlocked: ReserveResult | null = null;
    const queueableTargets: PacerTarget[] = [];
    let effectiveMaxWaitMs = 0;
    let effectiveMaxDepth = 0;

    for (const target of params.targets) {
      const res = this.budget.reserve({
        scopeKeys: target.scopeKeys,
        estInputTokens: target.estInputTokens,
        requestedMaxOutputTokens: target.requestedMaxOutputTokens,
        estCostPerTokenUsd: target.estCostPerTokenUsd,
        now: startedAt,
      });

      if (res.granted) {
        return { ok: true, targetId: target.id, reservation: res, waitedMs: 0 };
      }

      lastBlocked = res;
      if (res.queueable) {
        const tMaxWait = res.maxQueueWaitMs ?? DEFAULT_MAX_QUEUE_WAIT_MS;
        const tMaxDepth = res.maxQueueDepth ?? DEFAULT_MAX_QUEUE_DEPTH;
        const tWait = Math.max(10, res.retryAfterMs ?? 250);
        // If not concurrency-driven and the required wait alone already exceeds max wait, skip queuing this target
        if (!res.concurrencyFull && tWait > tMaxWait) {
          continue;
        }
        queueableTargets.push(target);
        effectiveMaxWaitMs = Math.max(effectiveMaxWaitMs, tMaxWait);
        effectiveMaxDepth = Math.max(effectiveMaxDepth, tMaxDepth);
        if (!bestQueueable || tWait < bestQueueable.waitMs) {
          bestQueueable = { target, res, waitMs: tWait };
        }
      }
    }

    if (queueableTargets.length === 0 || !bestQueueable || effectiveMaxWaitMs <= 0) {
      return {
        ok: false,
        reason: 'blocked',
        waitedMs: 0,
        retryAfterMs: lastBlocked?.retryAfterMs,
        blockedBy: lastBlocked?.blockedBy,
        message: lastBlocked?.blockedBy?.reason ?? 'Rate or budget limit reached',
      };
    }

    // 2. Check queue depth cap on the primary blocking scopes
    const trackedScopes = Array.from(new Set(queueableTargets.flatMap((t) => t.scopeKeys)));
    const primaryScope = bestQueueable.res.blockedBy?.scopeKey ?? queueableTargets[0]!.scopeKeys[0]!;
    const currentDepth = this.getQueuedCount(primaryScope);
    if (currentDepth >= effectiveMaxDepth) {
      return {
        ok: false,
        reason: 'queue_full',
        waitedMs: 0,
        retryAfterMs: bestQueueable.waitMs,
        blockedBy: bestQueueable.res.blockedBy,
        message: `Pacing queue full (${currentDepth}/${effectiveMaxDepth}) for ${primaryScope}`,
      };
    }

    // 3. Enqueue waiter in FIFO order
    return new Promise<PacerAcquireResult>((resolve) => {
      const waiter: ActiveWaiter = {
        id: this.nextWaiterId++,
        targets: queueableTargets,
        trackedScopes,
        startedAt,
        deadlineAt: startedAt + effectiveMaxWaitMs,
        nextWakeAt: startedAt + bestQueueable!.waitMs,
        settled: false,
        signal: params.signal,
        resolve,
      };

      for (const sk of trackedScopes) {
        this.scopeCounts.set(sk, (this.scopeCounts.get(sk) ?? 0) + 1);
      }

      if (params.signal) {
        const onAbort = () => {
          this.settleWaiter(waiter, {
            ok: false,
            reason: 'aborted',
            waitedMs: Date.now() - waiter.startedAt,
            message: 'Client disconnected while waiting in pacing queue.',
          });
          this.rescheduleTimer();
        };
        waiter.onAbort = onAbort;
        params.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.waiters.push(waiter);

      params.onQueued?.({
        targetId: bestQueueable!.target.id,
        waitMs: bestQueueable!.waitMs,
        queueDepth: this.getQueuedCount(primaryScope),
        reason: bestQueueable!.res.blockedBy?.reason ?? 'Rate paced',
      });

      this.rescheduleTimer();
    });
  }

  /**
   * Cancels all queued waiters (used during graceful shutdown).
   */
  close(): void {
    this.unsubscribeRelease();
    this.budget.setQueueCountProvider(null);
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
      this.scheduledWakeAt = null;
    }
    while (this.waiters.length > 0) {
      const w = this.waiters[0]!;
      this.settleWaiter(w, {
        ok: false,
        reason: 'aborted',
        waitedMs: Date.now() - w.startedAt,
        message: 'Gateway shutting down.',
      });
    }
  }

  private settleWaiter(waiter: ActiveWaiter, result: PacerAcquireResult): void {
    if (waiter.settled) return;
    waiter.settled = true;

    const idx = this.waiters.indexOf(waiter);
    if (idx >= 0) this.waiters.splice(idx, 1);

    for (const sk of waiter.trackedScopes) {
      const next = (this.scopeCounts.get(sk) ?? 1) - 1;
      if (next <= 0) this.scopeCounts.delete(sk);
      else this.scopeCounts.set(sk, next);
    }

    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort);
    }

    waiter.resolve(result);
  }

  private drainWaiters(): void {
    const now = Date.now();
    // Snapshot current waiters so we iterate strictly FIFO even as settled ones are removed
    const snapshot = [...this.waiters];

    for (const waiter of snapshot) {
      if (waiter.settled) continue;

      if (waiter.signal?.aborted) {
        this.settleWaiter(waiter, {
          ok: false,
          reason: 'aborted',
          waitedMs: now - waiter.startedAt,
          message: 'Client disconnected while waiting in pacing queue.',
        });
        continue;
      }

      let earliestWaitMs = Number.POSITIVE_INFINITY;
      let anyQueueable = false;
      let anyConcurrencyFull = false;
      let lastBlocked: ReserveResult | null = null;
      let granted = false;

      for (const target of waiter.targets) {
        const res = this.budget.reserve({
          scopeKeys: target.scopeKeys,
          estInputTokens: target.estInputTokens,
          requestedMaxOutputTokens: target.requestedMaxOutputTokens,
          estCostPerTokenUsd: target.estCostPerTokenUsd,
          now,
        });

        if (res.granted) {
          this.settleWaiter(waiter, {
            ok: true,
            targetId: target.id,
            reservation: res,
            waitedMs: now - waiter.startedAt,
          });
          granted = true;
          break;
        }

        lastBlocked = res;
        if (res.queueable) {
          anyQueueable = true;
          if (res.concurrencyFull) anyConcurrencyFull = true;
          const wMs = Math.max(10, res.retryAfterMs ?? 250);
          if (wMs < earliestWaitMs) earliestWaitMs = wMs;
        }
      }

      if (granted) continue;

      if (!anyQueueable) {
        this.settleWaiter(waiter, {
          ok: false,
          reason: 'blocked',
          waitedMs: now - waiter.startedAt,
          retryAfterMs: lastBlocked?.retryAfterMs,
          blockedBy: lastBlocked?.blockedBy,
          message: lastBlocked?.blockedBy?.reason ?? 'Hard cap reached while queued',
        });
        continue;
      }

      const remainingBudgetMs = waiter.deadlineAt - now;
      if (remainingBudgetMs <= 0) {
        this.settleWaiter(waiter, {
          ok: false,
          reason: 'timeout',
          waitedMs: now - waiter.startedAt,
          retryAfterMs: Number.isFinite(earliestWaitMs) ? earliestWaitMs : undefined,
          blockedBy: lastBlocked?.blockedBy,
          message: `Pacing queue timeout after ${Math.round((now - waiter.startedAt) / 1000)}s (${lastBlocked?.blockedBy?.reason ?? 'rate limit'})`,
        });
        continue;
      }

      // If purely rate-paced (not waiting on concurrency release) and the next slot opens after our deadline, fail fast
      if (!anyConcurrencyFull && Number.isFinite(earliestWaitMs) && earliestWaitMs > remainingBudgetMs + 50) {
        this.settleWaiter(waiter, {
          ok: false,
          reason: 'timeout',
          waitedMs: now - waiter.startedAt,
          retryAfterMs: earliestWaitMs,
          blockedBy: lastBlocked?.blockedBy,
          message: `Next rate-limit slot opens in ${Math.ceil(earliestWaitMs / 1000)}s, exceeding max queue wait (${Math.ceil((waiter.deadlineAt - waiter.startedAt) / 1000)}s)`,
        });
        continue;
      }

      const nextDelay = Number.isFinite(earliestWaitMs) ? Math.min(earliestWaitMs, remainingBudgetMs) : remainingBudgetMs;
      waiter.nextWakeAt = now + Math.max(10, nextDelay);
    }

    this.rescheduleTimer();
  }

  private rescheduleTimer(): void {
    if (this.waiters.length === 0) {
      if (this.wakeTimer) {
        clearTimeout(this.wakeTimer);
        this.wakeTimer = null;
        this.scheduledWakeAt = null;
      }
      return;
    }

    let earliest = Number.POSITIVE_INFINITY;
    for (const w of this.waiters) {
      const targetAt = Math.min(w.nextWakeAt, w.deadlineAt);
      if (targetAt < earliest) earliest = targetAt;
    }

    if (!Number.isFinite(earliest)) return;

    if (this.wakeTimer && this.scheduledWakeAt != null && this.scheduledWakeAt <= earliest) {
      return;
    }

    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = null;
    }

    const delay = Math.max(5, earliest - Date.now());
    this.scheduledWakeAt = Date.now() + delay;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = null;
      this.scheduledWakeAt = null;
      this.drainWaiters();
    }, delay);
    if (typeof this.wakeTimer.unref === 'function') {
      this.wakeTimer.unref();
    }
  }
}
