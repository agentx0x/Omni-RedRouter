import { describe, expect, it } from 'vitest';
import {
  BudgetEngine,
  CircuitBreakerMap,
  PluginRegistry,
  RequestPacer,
  RoutePlanner,
  defineProvider,
  executePlan,
  type IREvent,
} from '../src/index.ts';

function makeMockProvider(
  id: string,
  opts?: {
    delayMs?: number;
    onCall?: (connectionId: string, model: string, ts: number) => void;
    onEnd?: (connectionId: string) => void;
  }
) {
  return defineProvider({
    manifest: {
      id,
      name: id,
      version: '1.0.0',
      tier: 'free',
      category: 'free',
      capabilities: ['chat', 'stream'],
      authModes: ['apiKey'],
      authFields: [],
    },
    staticModels: [{ id: 'm1' }],
    async *chat(req, ctx): AsyncIterable<IREvent> {
      opts?.onCall?.(ctx.connectionId, req.model, Date.now());
      if (opts?.delayMs) {
        await new Promise((r) => setTimeout(r, opts.delayMs));
      }
      yield { type: 'start', id: `s_${ctx.connectionId}`, model: req.model };
      yield { type: 'text.delta', index: 0, text: `ok:${ctx.connectionId}:${req.model}` };
      yield { type: 'usage', usage: { input: 10, output: 10 } };
      yield { type: 'finish', reason: 'stop' };
      opts?.onEnd?.(ctx.connectionId);
    },
  });
}

describe('RequestPacer & Smooth Rate Limiting', () => {
  it('smoothly paces burst requests on a single account in FIFO order without returning 429', async () => {
    const reg = new PluginRegistry();
    const callTimes: number[] = [];
    reg.register(
      makeMockProvider('free-p', {
        onCall: (_cid, _m, ts) => callTimes.push(ts),
      })
    );

    const budget = new BudgetEngine();
    const pacer = new RequestPacer(budget);
    // 1 req / 100ms (smooth spacing = 100ms) with queue enabled
    budget.addPolicy({
      id: 'smooth-rate',
      scopeKey: 'account:c1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'rate-1',
          kind: 'rate',
          unit: 'requests',
          limit: 1,
          periodSeconds: 0.1,
          pacing: 'smooth',
          minIntervalMs: 100,
          overflow: 'failover_then_queue',
          maxQueueWaitMs: 3000,
        },
      ],
    });

    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const connections = [
      { id: 'c1', providerId: 'free-p', label: 'Free #1', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
    ];

    const runOne = async (idx: number) => {
      const plan = planner.buildPlan({
        requestedModel: 'free-p/m1',
        connections,
        combos: [],
        registry: reg,
        budget,
        breakers,
      });
      const evs: IREvent[] = [];
      for await (const ev of executePlan({
        request: {
          model: 'free-p/m1',
          stream: false,
          messages: [{ role: 'user', content: [{ type: 'text', text: `req ${idx}` }] }],
          metadata: { requestId: `r_${idx}` },
        },
        candidates: plan.candidates,
        planSkipped: plan.skipped,
        continuationMode: 'full',
        registry: reg,
        budget,
        pacer,
        breakers,
        planner,
      })) {
        evs.push(ev);
      }
      return evs;
    };

    // Fire 3 concurrent requests at once — all 3 must succeed smoothly without 429
    const results = await Promise.all([runOne(1), runOne(2), runOne(3)]);
    pacer.close();

    for (const evs of results) {
      expect(evs.some((e) => e.type === 'error')).toBe(false);
      expect(evs.some((e) => e.type === 'finish' && e.reason === 'stop')).toBe(true);
    }
    expect(callTimes).toHaveLength(3);
    expect(callTimes[1]! - callTimes[0]!).toBeGreaterThanOrEqual(80);
    expect(callTimes[2]! - callTimes[1]!).toBeGreaterThanOrEqual(80);
    expect(pacer.getTotalQueued()).toBe(0);
  });

  it('spreads requests across pooled accounts immediately before queuing (failover_then_queue)', async () => {
    const reg = new PluginRegistry();
    const calls: Array<{ cid: string; ts: number }> = [];
    reg.register(
      makeMockProvider('pool-p', {
        onCall: (cid, _m, ts) => calls.push({ cid, ts }),
      })
    );

    const budget = new BudgetEngine();
    const pacer = new RequestPacer(budget);
    for (const cid of ['c1', 'c2']) {
      budget.addPolicy({
        id: `rate_${cid}`,
        scopeKey: `account:${cid}`,
        mode: 'hard',
        drainAt: 0.85,
        windows: [
          {
            id: 'rpm',
            kind: 'rate',
            unit: 'requests',
            limit: 1,
            periodSeconds: 0.14,
            pacing: 'smooth',
            minIntervalMs: 140,
            overflow: 'failover_then_queue',
            maxQueueWaitMs: 3000,
          },
        ],
      });
    }

    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const connections = [
      { id: 'c1', providerId: 'pool-p', label: 'A1', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
      { id: 'c2', providerId: 'pool-p', label: 'A2', priority: 2, enabled: true, status: 'healthy', credential: {}, settings: {} },
    ];

    const runOne = async (idx: number) => {
      const plan = planner.buildPlan({
        requestedModel: 'pool-p/m1',
        connections,
        combos: [],
        registry: reg,
        budget,
        breakers,
      });
      const evs: IREvent[] = [];
      for await (const ev of executePlan({
        request: {
          model: 'pool-p/m1',
          stream: false,
          messages: [{ role: 'user', content: [{ type: 'text', text: `r${idx}` }] }],
          metadata: { requestId: `pool_${idx}` },
        },
        candidates: plan.candidates,
        planSkipped: plan.skipped,
        continuationMode: 'full',
        registry: reg,
        budget,
        pacer,
        breakers,
        planner,
      })) {
        evs.push(ev);
      }
      return evs;
    };

    const t0 = Date.now();
    const results = await Promise.all([runOne(1), runOne(2), runOne(3)]);
    pacer.close();

    for (const evs of results) {
      expect(evs.some((e) => e.type === 'finish')).toBe(true);
    }
    expect(calls).toHaveLength(3);
    // First two calls should hit BOTH c1 and c2 almost immediately (< 60ms apart)
    const firstTwoIds = new Set([calls[0]!.cid, calls[1]!.cid]);
    expect(firstTwoIds).toEqual(new Set(['c1', 'c2']));
    expect(calls[1]!.ts - t0).toBeLessThan(80);
    // Third call should wait ~140ms for the earliest account to reopen
    expect(calls[2]!.ts - calls[0]!.ts).toBeGreaterThanOrEqual(110);
  });

  it('queues concurrent streams cleanly when concurrency limit is reached and wakes on completion', async () => {
    const reg = new PluginRegistry();
    let inFlight = 0;
    let maxInFlight = 0;
    reg.register(
      makeMockProvider('conc-p', {
        delayMs: 80,
        onCall: () => {
          inFlight++;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
        },
        onEnd: () => {
          inFlight--;
        },
      })
    );

    const budget = new BudgetEngine();
    const pacer = new RequestPacer(budget);
    budget.addPolicy({
      id: 'conc-1',
      scopeKey: 'account:c1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'c-win',
          kind: 'concurrency',
          unit: 'concurrent',
          limit: 1,
          overflow: 'queue',
          maxQueueWaitMs: 3000,
        },
      ],
    });

    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const connections = [
      { id: 'c1', providerId: 'conc-p', label: 'A1', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
    ];

    const runOne = async (idx: number) => {
      const plan = planner.buildPlan({
        requestedModel: 'conc-p/m1',
        connections,
        combos: [],
        registry: reg,
        budget,
        breakers,
      });
      const evs: IREvent[] = [];
      for await (const ev of executePlan({
        request: {
          model: 'conc-p/m1',
          stream: false,
          messages: [{ role: 'user', content: [{ type: 'text', text: `c${idx}` }] }],
          metadata: { requestId: `conc_${idx}` },
        },
        candidates: plan.candidates,
        planSkipped: plan.skipped,
        continuationMode: 'full',
        registry: reg,
        budget,
        pacer,
        breakers,
        planner,
      })) {
        evs.push(ev);
      }
      return evs;
    };

    const results = await Promise.all([runOne(1), runOne(2), runOne(3)]);
    pacer.close();

    expect(maxInFlight).toBe(1);
    for (const evs of results) {
      expect(evs.some((e) => e.type === 'finish' && e.reason === 'stop')).toBe(true);
    }
    expect(pacer.getTotalQueued()).toBe(0);
  });

  it('overflows to the next combo step when primary step queue wait exceeds maxQueueWaitMs', async () => {
    const reg = new PluginRegistry();
    const served: string[] = [];
    reg.register(makeMockProvider('slow-free', { onCall: (cid) => served.push(`slow-free:${cid}`) }));
    reg.register(makeMockProvider('backup-p', { onCall: (cid) => served.push(`backup-p:${cid}`) }));

    const budget = new BudgetEngine();
    const pacer = new RequestPacer(budget);
    // Primary allows only 1 req per 10s, with a tight 50ms maxQueueWaitMs
    budget.addPolicy({
      id: 'slow-rate',
      scopeKey: 'account:c_slow',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'rpm',
          kind: 'rate',
          unit: 'requests',
          limit: 1,
          periodSeconds: 10,
          pacing: 'smooth',
          overflow: 'failover_then_queue',
          maxQueueWaitMs: 50,
        },
      ],
    });

    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const connections = [
      { id: 'c_slow', providerId: 'slow-free', label: 'Slow', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
      { id: 'c_bak', providerId: 'backup-p', label: 'Backup', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
    ];
    const combos = [
      {
        id: 'cmb1',
        name: 'free-then-backup',
        strategy: 'priority',
        stickySession: false,
        continuationMode: 'full' as const,
        steps: [
          { id: 's1', target: 'slow-free/m1' },
          { id: 's2', target: 'backup-p/m1' },
        ],
      },
    ];

    const runOne = async (idx: number) => {
      const plan = planner.buildPlan({
        requestedModel: 'combo/free-then-backup',
        connections,
        combos,
        registry: reg,
        budget,
        breakers,
      });
      const evs: IREvent[] = [];
      for await (const ev of executePlan({
        request: {
          model: 'combo/free-then-backup',
          stream: false,
          messages: [{ role: 'user', content: [{ type: 'text', text: `hi ${idx}` }] }],
          metadata: { requestId: `cmb_${idx}` },
        },
        candidates: plan.candidates,
        planSkipped: plan.skipped,
        continuationMode: 'full',
        registry: reg,
        budget,
        pacer,
        breakers,
        planner,
      })) {
        evs.push(ev);
      }
      return evs;
    };

    const r1 = await runOne(1);
    const r2 = await runOne(2);
    pacer.close();

    expect(r1.some((e) => e.type === 'finish')).toBe(true);
    expect(r2.some((e) => e.type === 'finish')).toBe(true);
    expect(served).toEqual(['slow-free:c_slow', 'backup-p:c_bak']);
  });

  it('cleans up queued waiters immediately when client AbortSignal fires', async () => {
    const budget = new BudgetEngine();
    const pacer = new RequestPacer(budget);
    budget.addPolicy({
      id: 'rate-abort',
      scopeKey: 'account:c1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'rpm',
          kind: 'rate',
          unit: 'requests',
          limit: 1,
          periodSeconds: 10,
          pacing: 'smooth',
          overflow: 'queue',
          maxQueueWaitMs: 30_000,
        },
      ],
    });

    // Consume first immediate slot
    const first = await pacer.acquire({
      targets: [{ id: '0', scopeKeys: ['account:c1'], estInputTokens: 10, requestedMaxOutputTokens: 100 }],
    });
    expect(first.ok).toBe(true);

    // Queue a second request and abort it after 40ms
    const ac = new AbortController();
    let sawQueued = false;
    const secondPromise = pacer.acquire({
      targets: [{ id: '0', scopeKeys: ['account:c1'], estInputTokens: 10, requestedMaxOutputTokens: 100 }],
      signal: ac.signal,
      onQueued: () => {
        sawQueued = true;
      },
    });

    expect(sawQueued).toBe(true);
    expect(pacer.getQueuedCount('account:c1')).toBe(1);
    expect(budget.getScopeStatuses('account:c1')[0]?.queuedCount).toBe(1);

    setTimeout(() => ac.abort(), 30);
    const second = await secondPromise;
    pacer.close();

    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe('aborted');
    }
    expect(pacer.getQueuedCount('account:c1')).toBe(0);
    expect(pacer.getTotalQueued()).toBe(0);
  });

  it('honors short upstream Retry-After pause in pacing evaluation', async () => {
    const budget = new BudgetEngine();
    const pacer = new RequestPacer(budget);
    budget.addPolicy({
      id: 'rate-pause',
      scopeKey: 'account:c1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'rpm',
          kind: 'rate',
          unit: 'requests',
          limit: 60,
          periodSeconds: 60,
          pacing: 'burst',
          overflow: 'queue',
          maxQueueWaitMs: 5_000,
        },
      ],
    });

    const now = Date.now();
    budget.pauseRateUntil('account:c1', now + 120, 'Upstream Retry-After (120ms)', now);

    const t0 = Date.now();
    const res = await pacer.acquire({
      targets: [{ id: '0', scopeKeys: ['account:c1'], estInputTokens: 10, requestedMaxOutputTokens: 100 }],
    });
    const elapsed = Date.now() - t0;
    pacer.close();

    expect(res.ok).toBe(true);
    expect(elapsed).toBeGreaterThanOrEqual(95);
  });
});
