import { describe, expect, it } from 'vitest';
import {
  BudgetEngine,
  CircuitBreakerMap,
  PluginRegistry,
  RoutePlanner,
  compileYamlProvider,
  defineProvider,
  executePlan,
  sanitizeForProvider,
  trimContinuationOverlap,
  type IREvent,
  type IRRequest,
} from '../src/index.ts';

describe('@omni/core', () => {
  it('strips foreign thinking signatures and normalizes tool IDs', () => {
    const req: IRRequest = {
      model: 'glm-5',
      stream: true,
      messages: [
        {
          role: 'assistant',
          content: [
            { type: 'thinking', text: 'secret thought', signature: 'sig_abc', sourceProvider: 'anthropic' },
            { type: 'tool_use', id: 'weird:id/with spaces', name: 'ls', input: {} },
          ],
        },
        {
          role: 'tool',
          content: [{ type: 'tool_result', toolUseId: 'weird:id/with spaces', content: 'ok' }],
        },
      ],
      metadata: { requestId: 'r1' },
    };
    const clean = sanitizeForProvider(req, 'workbuddy', ['chat', 'stream', 'tools']);
    expect(clean.messages[0]!.content.some((p) => p.type === 'thinking')).toBe(false);
    const tu = clean.messages[0]!.content[0]!;
    const tr = clean.messages[1]!.content[0]!;
    if (tu.type === 'tool_use' && tr.type === 'tool_result') {
      expect(tu.id).toBe(tr.toolUseId);
      expect(/^[a-zA-Z0-9_-]+$/.test(tu.id)).toBe(true);
    }
  });

  it('compiles Level 1 YAML provider and registers aliases', () => {
    const mod = compileYamlProvider(`
id: my-fast-llm
name: My Fast LLM
aliases: [mfl]
extends: openai-compatible
baseUrl: https://api.fast.test/v1
tier: cheap
models:
  - id: fast-1
    contextWindow: 128000
`);
    const reg = new PluginRegistry();
    reg.register(mod);
    expect(reg.get('mfl')?.manifest.id).toBe('my-fast-llm');
  });

  it('enforces hard token limit atomically under 50 concurrent reservations', () => {
    const budget = new BudgetEngine();
    budget.addPolicy({
      id: 'b1',
      scopeKey: 'account:conn_1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [{ id: 'daily', kind: 'calendar', unit: 'tokens', limit: 10_000, calendarPeriod: 'day', resetTimeUtc: '00:00' }],
    });

    let grantedTotal = 0;
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      const r = budget.reserve({
        scopeKeys: ['account:conn_1'],
        estInputTokens: 500,
        requestedMaxOutputTokens: 1500,
      });
      if (r.granted && r.reservationId) {
        ids.push(r.reservationId);
        grantedTotal += 500 + (r.clampedMaxOutputTokens ?? 0);
      }
    }
    expect(grantedTotal).toBeLessThanOrEqual(10_000);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) budget.release(id);
  });

  it('performs seamless L1 failover on 429 and L2 mid-stream continuation without losing the task', async () => {
    const reg = new PluginRegistry();
    let callCount = 0;
    const mockProvider = defineProvider({
      manifest: {
        id: 'mock',
        name: 'Mock',
        version: '1.0.0',
        tier: 'free',
        category: 'free',
        capabilities: ['chat', 'stream'],
        authModes: ['apiKey'],
        authFields: [],
      },
      staticModels: [{ id: 'm1' }],
      async *chat(_req, ctx): AsyncIterable<IREvent> {
        callCount++;
        if (ctx.connectionId === 'c1') {
          // Account 1 streams partial text then dies mid-stream!
          yield { type: 'start', id: 's1', model: 'm1' };
          yield { type: 'text.delta', index: 0, text: 'The quick brown fox ' };
          yield { type: 'error', errorClass: 'quota_exhausted', message: 'Quota hit mid-stream', retryable: true };
          return;
        }
        // Account 2 seamlessly continues!
        yield { type: 'start', id: 's2', model: 'm1' };
        yield { type: 'text.delta', index: 0, text: 'brown fox jumps over the lazy dog.' };
        yield { type: 'usage', usage: { input: 20, output: 10 } };
        yield { type: 'finish', reason: 'stop' };
      },
    });
    reg.register(mockProvider);

    const budget = new BudgetEngine();
    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const plan = planner.buildPlan({
      requestedModel: 'mock/m1',
      connections: [
        { id: 'c1', providerId: 'mock', label: 'A1', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
        { id: 'c2', providerId: 'mock', label: 'A2', priority: 2, enabled: true, status: 'healthy', credential: {}, settings: {} },
      ],
      combos: [],
      registry: reg,
      budget,
      breakers,
    });

    const events: IREvent[] = [];
    for await (const ev of executePlan({
      request: { model: 'mock/m1', stream: true, messages: [{ role: 'user', content: [{ type: 'text', text: 'Finish' }] }], metadata: { requestId: 'req_cont' } },
      candidates: plan.candidates,
      continuationMode: 'full',
      registry: reg,
      budget,
      breakers,
      planner,
    })) {
      events.push(ev);
    }

    const fullText = events.filter((e) => e.type === 'text.delta').map((e) => e.text).join('');
    expect(callCount).toBe(2);
    expect(fullText).toBe('The quick brown fox jumps over the lazy dog.');
    expect(events.some((e) => e.type === 'finish' && e.reason === 'stop')).toBe(true);
    expect(trimContinuationOverlap('hello world ', 'world again')).toBe('world again');
    expect(trimContinuationOverlap('brown fox ', 'brown fox jumps')).toBe('jumps');
  });

  it('distinguishes soft vs hard budgets, supports SQLite usage hydration, and honors manual reset floors', () => {
    const now = Date.UTC(2026, 11, 29, 12, 0, 0);
    const budget = new BudgetEngine();

    // Soft policy: warns/drains without blocking or clamping
    budget.addPolicy({
      id: 'soft1',
      scopeKey: 'account:conn_soft',
      mode: 'soft',
      drainAt: 0.8,
      windows: [{ id: 'daily', kind: 'calendar', unit: 'tokens', limit: 1000, calendarPeriod: 'day', resetTimeUtc: '00:00' }],
    });
    budget.seedUsage([{ scopeKey: 'account:conn_soft', entry: { ts: now - 60_000, tokens: 1200, requests: 1, usd: 0 } }]);
    const softRes = budget.reserve({
      scopeKeys: ['account:conn_soft'],
      estInputTokens: 200,
      requestedMaxOutputTokens: 500,
      now,
    });
    expect(softRes.granted).toBe(true);
    expect(softRes.isDraining).toBe(true);
    expect(softRes.clampedMaxOutputTokens).toBe(500);
    budget.release(softRes.reservationId!);

    // Hard policy: hydrated usage blocks immediately until reset floor clears it
    budget.addPolicy({
      id: 'hard1',
      scopeKey: 'account_model:conn_1::glm-5',
      mode: 'hard',
      drainAt: 0.85,
      windows: [{ id: 'daily', kind: 'calendar', unit: 'tokens', limit: 1000, calendarPeriod: 'day', resetTimeUtc: '00:00' }],
    });
    budget.seedUsage([{ scopeKey: 'account_model:conn_1::glm-5', entry: { ts: now - 60_000, tokens: 980, requests: 1, usd: 0 } }]);
    expect(budget.isHardCapped(['account_model:conn_1::glm-5'], now).capped).toBe(true);

    const blocked = budget.reserve({
      scopeKeys: ['account_model:conn_1::glm-5'],
      estInputTokens: 50,
      requestedMaxOutputTokens: 200,
      now,
    });
    expect(blocked.granted).toBe(false);

    // Manual reset floor clears window usage without deleting historical entries
    budget.setResetFloor('account_model:conn_1::glm-5', now - 1000);
    expect(budget.isHardCapped(['account_model:conn_1::glm-5'], now).capped).toBe(false);
    const afterReset = budget.reserve({
      scopeKeys: ['account_model:conn_1::glm-5'],
      estInputTokens: 50,
      requestedMaxOutputTokens: 200,
      now,
    });
    expect(afterReset.granted).toBe(true);
    budget.release(afterReset.reservationId!);

    const statuses = budget.getScopeStatuses('account_model:conn_1::glm-5', now);
    expect(statuses[0]?.mode).toBe('hard');
    expect(statuses[0]?.isCapped).toBe(false);
    expect(statuses[0]?.remaining).toBe(1000);
  });

  it('auto-fails over to Account #2 when Account #1 hits a model-specific hard cap, and hard-stops with 429 when all accounts hit cap', async () => {
    const reg = new PluginRegistry();
    const servedBy: string[] = [];
    const mockProvider = defineProvider({
      manifest: {
        id: 'mockp',
        name: 'MockP',
        version: '1.0.0',
        tier: 'free',
        category: 'free',
        capabilities: ['chat', 'stream'],
        authModes: ['apiKey'],
        authFields: [],
      },
      staticModels: [{ id: 'glm-5' }, { id: 'fast-1' }],
      async *chat(req, ctx): AsyncIterable<IREvent> {
        servedBy.push(`${ctx.connectionId}:${req.model}`);
        yield { type: 'start', id: 's1', model: req.model };
        yield { type: 'text.delta', index: 0, text: `ok from ${ctx.connectionId}` };
        yield { type: 'usage', usage: { input: 100, output: 150 } };
        yield { type: 'finish', reason: 'stop' };
      },
    });
    reg.register(mockProvider);

    const budget = new BudgetEngine();
    budget.addPolicy({
      id: 'p_c1_glm',
      scopeKey: 'account_model:c1::glm-5',
      mode: 'hard',
      drainAt: 0.85,
      windows: [{ id: 'daily', kind: 'calendar', unit: 'tokens', limit: 300, calendarPeriod: 'day', resetTimeUtc: '00:00' }],
    });
    budget.addPolicy({
      id: 'p_c2_glm',
      scopeKey: 'account_model:c2::glm-5',
      mode: 'hard',
      drainAt: 0.85,
      windows: [{ id: 'daily', kind: 'calendar', unit: 'tokens', limit: 300, calendarPeriod: 'day', resetTimeUtc: '00:00' }],
    });

    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const connections = [
      { id: 'c1', providerId: 'mockp', label: 'Acct 1', priority: 1, enabled: true, status: 'healthy', credential: {}, settings: {} },
      { id: 'c2', providerId: 'mockp', label: 'Acct 2', priority: 2, enabled: true, status: 'healthy', credential: {}, settings: {} },
    ];

    const runReq = async (model: string) => {
      const plan = planner.buildPlan({ requestedModel: model, connections, combos: [], registry: reg, budget, breakers });
      const evs: IREvent[] = [];
      for await (const ev of executePlan({
        request: {
          model,
          stream: false,
          maxOutputTokens: 200,
          messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
          metadata: { requestId: `r_${Math.random()}` },
        },
        candidates: plan.candidates,
        continuationMode: 'full',
        registry: reg,
        budget,
        breakers,
        planner,
        planSkipped: plan.skipped,
      })) {
        evs.push(ev);
      }
      return evs;
    };

    // 1st glm-5 call -> Acct 1 (250/300 used -> 50 left < 64 floor -> capped)
    const ev1 = await runReq('mockp/glm-5');
    expect(ev1.some((e) => e.type === 'finish')).toBe(true);
    expect(servedBy[0]).toBe('c1:glm-5');

    // 2nd glm-5 call -> auto-fails over to Acct 2
    const ev2 = await runReq('mockp/glm-5');
    expect(ev2.some((e) => e.type === 'finish')).toBe(true);
    expect(servedBy[1]).toBe('c2:glm-5');

    // Acct 1 is STILL usable for fast-1
    const evOther = await runReq('mockp/fast-1');
    expect(evOther.some((e) => e.type === 'finish')).toBe(true);
    expect(servedBy[2]).toBe('c1:fast-1');

    // 3rd glm-5 call -> all accounts capped -> strict 429 quota_exhausted
    const ev3 = await runReq('mockp/glm-5');
    const err = ev3.find((e) => e.type === 'error');
    expect(err?.type).toBe('error');
    if (err?.type === 'error') {
      expect(err.status).toBe(429);
      expect(err.errorClass).toBe('quota_exhausted');
    }
    expect(servedBy.length).toBe(3);
  });

  it('learns inferred 5h quota ceiling on upstream 429 and surfaces inferred window status', () => {
    const budget = new BudgetEngine();
    const now = Date.now();
    budget.seedUsage([
      { scopeKey: 'account:c_inf', entry: { ts: now - 10 * 60_000, tokens: 12_000, requests: 1, usd: 0 } },
      { scopeKey: 'account:c_inf', entry: { ts: now - 2 * 60_000, tokens: 13_000, requests: 1, usd: 0 } },
    ]);

    const learned = budget.recordInferredExhaustion('account:c_inf', now);
    expect(learned).toBe(25_000);

    const statuses = budget.getScopeStatuses('account:c_inf', now);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.windowId).toBe('inferred-5h');
    expect(statuses[0]?.inferred).toBe(true);
    expect(statuses[0]?.limit).toBe(25_000);
    expect(statuses[0]?.utilization).toBe(1);
    expect(statuses[0]?.isDraining).toBe(true);
  });

  it('isolates a disabled (account, model) without breaking other accounts, other models, or combo chains', () => {
    const reg = new PluginRegistry();
    reg.register(
      defineProvider({
        manifest: {
          id: 'tokenlab-test',
          name: 'TokenLab Test',
          version: '1.0.0',
          tier: 'free',
          category: 'free',
          capabilities: ['chat', 'stream'],
          authModes: ['apiKey'],
          authFields: [],
        },
        staticModels: [{ id: 'model-a' }, { id: 'model-b' }],
        async *chat(): AsyncIterable<IREvent> {
          yield { type: 'finish', reason: 'stop' };
        },
      })
    );
    const budget = new BudgetEngine();
    const breakers = new CircuitBreakerMap();
    const planner = new RoutePlanner();
    const connections = [
      {
        id: 'c1',
        providerId: 'tokenlab-test',
        label: 'Account #1',
        priority: 1,
        enabled: true,
        status: 'healthy',
        credential: {},
        settings: {},
        disabledModels: ['model-a'],
      },
      {
        id: 'c2',
        providerId: 'tokenlab-test',
        label: 'Account #2',
        priority: 2,
        enabled: true,
        status: 'healthy',
        credential: {},
        settings: {},
      },
    ];
    const combos = [
      {
        id: 'combo_1',
        name: 'smart-chain',
        strategy: 'priority',
        stickySession: false,
        continuationMode: 'full' as const,
        steps: [
          { id: 's1', target: 'tokenlab-test/model-a' },
          { id: 's2', target: 'tokenlab-test/model-b' },
        ],
      },
    ];

    // Direct model-a skips only c1, routes to c2
    const directA = planner.buildPlan({
      requestedModel: 'tokenlab-test/model-a',
      connections,
      combos,
      registry: reg,
      budget,
      breakers,
    });
    expect(directA.candidates.map((x) => `${x.connection.id}:${x.model}`)).toEqual(['c2:model-a']);
    expect(directA.skipped).toEqual([
      { connectionId: 'c1', providerId: 'tokenlab-test', model: 'model-a', reason: 'Model disabled on account' },
    ]);

    // Direct model-b still uses c1 first!
    const directB = planner.buildPlan({
      requestedModel: 'tokenlab-test/model-b',
      connections,
      combos,
      registry: reg,
      budget,
      breakers,
    });
    expect(directB.candidates.map((x) => `${x.connection.id}:${x.model}`)).toEqual(['c1:model-b', 'c2:model-b']);

    // Combo chain seamlessly skips c1:model-a while preserving c2:model-a and both model-b fallbacks
    const chain = planner.buildPlan({
      requestedModel: 'combo/smart-chain',
      connections,
      combos,
      registry: reg,
      budget,
      breakers,
    });
    expect(chain.candidates.map((x) => `${x.connection.id}:${x.model}`)).toEqual([
      'c2:model-a',
      'c1:model-b',
      'c2:model-b',
    ]);
  });
});
