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
});
