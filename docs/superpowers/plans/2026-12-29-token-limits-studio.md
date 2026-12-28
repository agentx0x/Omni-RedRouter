# Token Limits Studio & Per-Account Model Failover Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade Omni-RedRouter's Token Limits engine and UI with human-readable provider/account/model selection, per-account×model automatic failover with strict HTTP `429` hard stop when all accounts exhaust, restart-safe SQLite counter hydration, manual window resets, global emergency freeze, and a theme-matched Token Limits Studio UI.

**Architecture:** Extend `BudgetEngine` (`@omni/core`) with non-blocking soft mode, restart hydration (`seedUsage`), persistent reset floors (`setResetFloors`), and `isHardCapped()`. Extend `executePlan` and `RoutePlanner` to evaluate `account_model:<connId>::<model>` alongside existing scopes, auto-failover across accounts, and yield HTTP `429` (`quota_exhausted`) when all eligible accounts are capped. Keep the SQLite `budgets` table backward-compatible by adding `account_model` and `provider_each` scope kinds expanded by `OmniRuntime.syncBudgetsFromDb()`, expose Zod-validated enriched admin APIs in `apps/gateway`, and build a dedicated `BudgetsView.tsx` Studio component in `apps/dashboard`.

**Tech Stack:** TypeScript (strict + `noUncheckedIndexedAccess`), Node.js 22.5+ (`node:sqlite`), Hono, Zod, Vitest, React 19, Tailwind CSS v4, Motion, Lucide, Sonner.

**Spec:** [2026-12-29-token-limits-studio-design.md](file:///d:/AI/Tools-apps/Omni-RedRouter/docs/superpowers/specs/2026-12-29-token-limits-studio-design.md)

## Global Constraints

- Target Node.js 22.5+ and pnpm workspaces; zero native C++ addons and zero Chromium dependencies.
- Keep provider-specific logic strictly outside `packages/core` and `apps/gateway`.
- Follow `tsconfig.base.json`: `strict: true`, `noUncheckedIndexedAccess: true`, ESM with `.ts` extensions.
- Validate all admin write payloads with Zod; never log or leak credentials/secrets.
- Dashboard must support both dark mode (`--omni-bg`) and `html[data-theme="light"]`, reuse `ProviderEmblem`, respect `prefers-reduced-motion`, and rebuild `apps/dashboard/dist` after UI edits.
- Use Conventional Commits and verify with `pnpm typecheck`, `pnpm test`, and `pnpm --filter @omni/dashboard build`.

---

### Task 1: Core Budget Engine Enhancements (`@omni/core`)

**Files:**
- Modify: `packages/core/src/budget/budget-engine.ts`
- Test: `packages/core/tests/core.test.ts`

**Interfaces:**
- Consumes: `DefaultBudgetWindow` from `@omni/provider-sdk`
- Produces:
  - `WindowStatus` extended with `mode: 'hard' | 'soft'`, `isCapped: boolean`, `remaining: number`
  - `BudgetEngine.seedUsage(items: Array<{ scopeKey: string; entry: UsageEntry }>): void`
  - `BudgetEngine.clearHistory(): void`
  - `BudgetEngine.setResetFloor(scopeKey: string, ts: number): void`
  - `BudgetEngine.setResetFloors(floors: Record<string, number>): void`
  - `BudgetEngine.isHardCapped(scopeKeys: string[], now?: number): { capped: boolean; scopeKey?: string; windowId?: string; reason?: string }`
  - `BudgetEngine.reserve(...)` fixed so `policy.mode === 'soft'` marks `isDraining = true` without blocking or clamping.

- [ ] **Step 1: Write failing unit tests for soft mode, `seedUsage`, `setResetFloor`, and `isHardCapped`**

Add to `packages/core/tests/core.test.ts`:

```ts
  it('distinguishes soft vs hard budgets, supports SQLite usage hydration, and honors manual reset floors', () => {
    const now = Date.UTC(2026, 11, 29, 12, 0, 0);
    const budget = new BudgetEngine();

    // Soft policy: warns/drains but never blocks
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
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @omni/core test` (or `pnpm vitest run packages/core/tests/core.test.ts`)
Expected: FAIL (`seedUsage`, `isHardCapped`, `setResetFloor` do not exist; soft mode blocks).

- [ ] **Step 3: Implement `BudgetEngine` updates in `packages/core/src/budget/budget-engine.ts`**

Update `WindowStatus`, add `resetFloors` map, `seedUsage`, `clearHistory`, `setResetFloor`, `setResetFloors`, `isHardCapped`, fix `soft` mode in `reserve()`, and apply `Math.max(windowStart, resetFloor)` in `computeWindowUsage()`:

```ts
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
}
```

In `BudgetEngine`:
- Add `private readonly resetFloors = new Map<string, number>();`
- `clearHistory(): void { this.history.clear(); }`
- `seedUsage(items: Array<{ scopeKey: string; entry: UsageEntry }>): void` pushes entries into `this.history`.
- `setResetFloor(scopeKey: string, ts: number): void { this.resetFloors.set(scopeKey, ts); }`
- `setResetFloors(floors: Record<string, number>): void` replaces `this.resetFloors`.
- In `reserve()`:
  - When `policy.mode === 'soft'`, compute utilization and set `if (util >= policy.drainAt) isDraining = true;` and `continue;` (do not block or clamp).
  - For `concurrency` under `soft`, mark `isDraining` when `cur / win.limit >= policy.drainAt` without blocking; under `hard`, block when `cur >= win.limit`.
- `isHardCapped(scopeKeys: string[], now = Date.now())`:
  - Checks all `hard` policies across `scopeKeys`:
    - `concurrency`: capped if `cur >= win.limit`.
    - `requests`: capped if `remaining < 1`.
    - `tokens`: capped if `remaining < MIN_OUTPUT_FLOOR`.
    - `usd`: capped if `remaining <= 0`.
  - Returns `{ capped: true, scopeKey, windowId, reason }` on first hit, else `{ capped: false }`.
- In `computeWindowUsage()`:
  - `const floor = this.resetFloors.get(scopeKey) ?? 0;`
  - `const effectiveStart = Math.max(windowStart, floor);`
  - Count entries where `e.ts >= effectiveStart`.
- In `getScopeStatuses()`: populate `mode: policy.mode`, `remaining: Math.max(0, win.limit - used - reserved)`, and `isCapped` (`win.kind === 'concurrency' ? cur >= win.limit : win.unit === 'tokens' ? remaining < MIN_OUTPUT_FLOOR : win.unit === 'requests' ? remaining < 1 : remaining <= 0`).

- [ ] **Step 4: Run core tests & typecheck to verify pass**

Run: `pnpm vitest run packages/core/tests/core.test.ts; pnpm --filter @omni/core typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add packages/core/src/budget/budget-engine.ts packages/core/tests/core.test.ts
git commit -m "feat(core): add soft-mode draining, usage hydration, reset floors, and isHardCapped"
```

---

### Task 2: Per-Account Model Auto-Failover & Strict HTTP 429 Hard Stop (`@omni/core`)

**Files:**
- Modify: `packages/core/src/executor/executor.ts`
- Modify: `packages/core/src/router/plan-builder.ts`
- Test: `packages/core/tests/core.test.ts`

**Interfaces:**
- Consumes: `BudgetEngine.isHardCapped`, `BudgetEngine.getMaxUtilization`
- Produces:
  - `PlanResult` extended with `allBudgetCapped?: boolean` and `budgetBlockReason?: string`
  - `executePlan` evaluates `account_model:${cand.connection.id}::${cand.model}`, auto-fails over to next account when capped, and returns HTTP `429` (`errorClass: 'quota_exhausted'`) when all accounts are capped.

- [ ] **Step 1: Write failing unit tests for per-account×model auto-failover and all-capped 429 hard stop**

Add to `packages/core/tests/core.test.ts`:

```ts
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
    // Hard cap of 300 tokens on glm-5 per account (independently)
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
        request: { model, stream: false, maxOutputTokens: 200, messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }], metadata: { requestId: `r_${Math.random()}` } },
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

    // 1st glm-5 call -> Acct 1 (uses 250 / 300 -> only 50 left < 64 floor -> capped!)
    const ev1 = await runReq('mockp/glm-5');
    expect(ev1.some((e) => e.type === 'finish')).toBe(true);
    expect(servedBy[0]).toBe('c1:glm-5');

    // 2nd glm-5 call -> auto-fails over to Acct 2!
    const ev2 = await runReq('mockp/glm-5');
    expect(ev2.some((e) => e.type === 'finish')).toBe(true);
    expect(servedBy[1]).toBe('c2:glm-5');

    // Acct 1 is STILL usable for another model (fast-1)!
    const evOther = await runReq('mockp/fast-1');
    expect(evOther.some((e) => e.type === 'finish')).toBe(true);
    expect(servedBy[2]).toBe('c1:fast-1');

    // 3rd glm-5 call -> EVERY account capped -> strictly stops with HTTP 429 quota_exhausted!
    const ev3 = await runReq('mockp/glm-5');
    const err = ev3.find((e) => e.type === 'error');
    expect(err?.type).toBe('error');
    if (err?.type === 'error') {
      expect(err.status).toBe(429);
      expect(err.errorClass).toBe('quota_exhausted');
    }
    expect(servedBy.length).toBe(3);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/core/tests/core.test.ts`
Expected: FAIL (`account_model` not checked; `planSkipped` not accepted; status is 502/503 instead of 429).

- [ ] **Step 3: Update `packages/core/src/router/plan-builder.ts` and `packages/core/src/executor/executor.ts`**

In `packages/core/src/router/plan-builder.ts`:
- In `buildPlan()`, accept optional `apiKeyId?: string` and `endpointId?: string` so shared/key/endpoint hard caps are also surfaced accurately in `skipped`.
- Before pushing `cand` to `candidates`, check:
  ```ts
  const candidateScopes = [
    `account:${conn.id}`,
    `account_model:${conn.id}::${model}`,
    `provider:${providerId}`,
    `model:${providerId}/${model}`,
    'global:*',
  ];
  if (params.apiKeyId) candidateScopes.push(`apikey:${params.apiKeyId}`);
  if (params.endpointId) candidateScopes.push(`endpoint:${params.endpointId}`);
  const capCheck = params.budget.isHardCapped(candidateScopes, now);
  if (capCheck.capped) {
    skipped.push({
      connectionId: conn.id,
      providerId,
      model,
      reason: `Hard limit reached: ${capCheck.reason ?? capCheck.scopeKey}`,
    });
    continue;
  }
  ```
- In `orderConnections()`, accept `model: string` and compute effective utilization as:
  `Math.max(budget.getMaxUtilization(\`account:${c.id}\`, now), budget.getMaxUtilization(\`account_model:${c.id}::${model}\`, now))`.

In `packages/core/src/executor/executor.ts`:
- Accept optional `planSkipped?: Array<{ connectionId: string; providerId: string; model: string; reason: string }>` on `executePlan` params.
- When `params.candidates.length === 0`:
  - Check if `params.planSkipped` has entries with `reason.startsWith('Hard limit reached')`.
  - If so, yield `{ type: 'error', errorClass: 'quota_exhausted', message: firstHardCap.reason, status: 429, retryable: false }` instead of generic `503`.
- Inside candidate loop, include `` `account_model:${cand.connection.id}::${cand.model}` `` in `scopeKeys`.
- Track `let lastBudgetError: Extract<IREvent, { type: 'error' }> | null = null;`
- When `!reservation.granted`, set:
  ```ts
  lastBudgetError = {
    type: 'error',
    errorClass: 'quota_exhausted',
    message: `Hard limit reached (${reservation.blockedBy?.scopeKey ?? 'budget'}): ${reservation.blockedBy?.reason ?? 'Budget exceeded'}`,
    status: 429,
    retryable: false,
  };
  ```
- After loop ends (`All candidates failed`), use `const finalErr = lastError ?? lastBudgetError ?? { ...502 }`.

- [ ] **Step 4: Run tests and typecheck**

Run: `pnpm vitest run packages/core/tests/core.test.ts; pnpm --filter @omni/core typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add packages/core/src/router/plan-builder.ts packages/core/src/executor/executor.ts packages/core/tests/core.test.ts
git commit -m "feat(core): enforce per-account model auto-failover and strict 429 hard stop"
```

---

### Task 3: DB Repositories & Runtime Startup Hydration + Template Expansion (`@omni/db` + `@omni/gateway`)

**Files:**
- Modify: `packages/db/src/repositories.ts`
- Modify: `apps/gateway/src/runtime.ts`
- Test: `packages/db/tests/db.test.ts`

**Interfaces:**
- Consumes: `BudgetEngine.seedUsage`, `BudgetEngine.clearHistory`, `BudgetEngine.setResetFloors`
- Produces:
  - `BudgetRecord.scopeKind`: `'account' | 'account_model' | 'provider_each' | 'provider' | 'model' | 'apikey' | 'endpoint' | 'global'`
  - `OmniRepositories.getBudget(id: string): BudgetRecord | null`
  - `OmniRepositories.patchBudget(id: string, patch: Partial<...>): BudgetRecord | null`
  - `OmniRepositories.listUsageBucketsSince(sinceMs: number): UsageBucketRow[]`
  - `OmniRuntime.hydrateBudgetUsageFromDb(): void`
  - `OmniRuntime.getBudgetResetFloors(): Record<string, number>`
  - `OmniRuntime.resetBudgetScope(budgetId: string): boolean`
  - `OmniRuntime.isGlobalFrozen(): boolean` / `OmniRuntime.setGlobalFrozen(frozen: boolean): void`
  - `OmniRuntime.expandBudgetScopeKeys(b: BudgetRecord): string[]`

- [ ] **Step 1: Update `packages/db/src/repositories.ts`**

1. Expand `BudgetRecord['scopeKind']` union to include `'account_model' | 'provider_each'`.
2. Add `getBudget(id: string): BudgetRecord | null` and `patchBudget(id: string, patch: Partial<Pick<BudgetRecord, 'mode' | 'drainAt' | 'windows' | 'enabled' | 'scopeKind' | 'scopeId'>>): BudgetRecord | null`.
3. Add `listUsageBucketsSince(sinceMs: number)`:
```ts
export interface UsageBucketRow {
  minuteTs: number;
  connectionId: string;
  providerId: string;
  model: string;
  apiKeyId: string;
  endpointId: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

listUsageBucketsSince(sinceMs: number): UsageBucketRow[] {
  const rows = this.db.sqlite
    .prepare(
      `SELECT minute_ts, connection_id, provider_id, model, api_key_id, endpoint_id,
              requests, input_tokens, output_tokens, cost_usd
       FROM usage_buckets WHERE minute_ts >= ? ORDER BY minute_ts ASC`
    )
    .all(sinceMs) as Record<string, unknown>[];
  return rows.map((r) => ({
    minuteTs: Number(r.minute_ts),
    connectionId: String(r.connection_id ?? ''),
    providerId: String(r.provider_id ?? ''),
    model: String(r.model ?? ''),
    apiKeyId: String(r.api_key_id ?? ''),
    endpointId: String(r.endpoint_id ?? ''),
    requests: Number(r.requests ?? 0),
    inputTokens: Number(r.input_tokens ?? 0),
    outputTokens: Number(r.output_tokens ?? 0),
    costUsd: Number(r.cost_usd ?? 0),
  }));
}
```

- [ ] **Step 2: Update `apps/gateway/src/runtime.ts`**

1. Add `hydrateBudgetUsageFromDb()` called in constructor right after `syncBudgetsFromDb()`:
   - Reads `this.repos.listUsageBucketsSince(Date.now() - 32 * 86400_000)`.
   - Seeds `this.budget` across `account:${b.connectionId}`, `account_model:${b.connectionId}::${b.model}`, `provider:${b.providerId}`, `model:${b.providerId}/${b.model}`, `apikey:${b.apiKeyId}`, `endpoint:${b.endpointId}`, and `global:*` (for non-empty IDs).
   - Loads `budget_reset_floors` from `this.repos.getSetting<Record<string, number>>('budget_reset_floors')` and calls `this.budget.setResetFloors(floors)`.
2. Add `expandBudgetScopeKeys(b: BudgetRecord): string[]`:
   - If `b.scopeKind === 'provider_each'`:
     - Parse `const [providerId, modelId] = b.scopeId.split('::');`
     - Find all connections for `providerId` (`this.repos.listConnections(providerId)`).
     - Return `conns.map((c) => modelId ? \`account_model:${c.id}::${modelId}\` : \`account:${c.id}\`)`.
   - Else return `[`${b.scopeKind}:${b.scopeId}`]`.
3. Update `syncBudgetsFromDb()`:
   - For each enabled `b` in `this.repos.listBudgets()`, push a `BudgetPolicy` for every expanded scopeKey in `expandBudgetScopeKeys(b)` (`id: b.scopeKind === 'provider_each' ? `${b.id}:${sk}` : b.id`).
   - Keep automatic provider default budgets (`mod.manifest.defaultBudgets`) for connections that do NOT have an explicit `account:<connId>` override (either directly or from a whole-account `provider_each` rule).
   - Re-apply `this.budget.setResetFloors(this.getBudgetResetFloors())`.
4. Add `resetBudgetScope(budgetId: string): boolean`:
   - Loads `b = this.repos.getBudget(budgetId)`; if not found return `false`.
   - Computes `keys = this.expandBudgetScopeKeys(b)`, sets `floors[k] = Date.now()` for every key (and also for `b.scopeKind:b.scopeId`), persists via `this.repos.setSetting('budget_reset_floors', floors)`, and calls `this.budget.setResetFloors(floors)`.
5. Add `isGlobalFrozen(): boolean` and `setGlobalFrozen(frozen: boolean): void` backed by `settings` key `'global_freeze'`.

- [ ] **Step 3: Run DB & Gateway typecheck and existing tests**

Run: `pnpm --filter @omni/db typecheck; pnpm --filter @omni/db test; pnpm --filter @omni/gateway typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```powershell
git add packages/db/src/repositories.ts apps/gateway/src/runtime.ts
git commit -m "feat(db,gateway): add provider_each/account_model scopes, restart hydration, reset floors, and global freeze"
```

---

### Task 4: Enriched Admin Budgets API, Global Freeze Gate & Gateway E2E Tests (`@omni/gateway`)

**Files:**
- Modify: `apps/gateway/src/app.ts`
- Test: `apps/gateway/tests/gateway.e2e.test.ts`

**Interfaces:**
- Consumes: `OmniRuntime.expandBudgetScopeKeys`, `OmniRuntime.resetBudgetScope`, `OmniRuntime.isGlobalFrozen`, `OmniRuntime.setGlobalFrozen`, `OmniRepositories.patchBudget`
- Produces:
  - `GET /api/admin/budgets` -> `{ budgets: EnrichedBudget[], defaultGuards: DefaultGuard[], globalFreeze: boolean }`
  - `POST /api/admin/budgets` -> Zod-validated single or multi-model (`models?: string[]`) upsert
  - `PATCH /api/admin/budgets/:id` -> Zod-validated partial update
  - `POST /api/admin/budgets/:id/reset` -> resets active usage window for that policy
  - `POST /api/admin/budgets/freeze` -> toggles `{ frozen: boolean }`
  - `GET /api/admin/overview` -> includes `globalFreeze` and enriched `budgets` with `display` + `allCapped`
  - All proxy handlers check `runtime.isGlobalFrozen()` and pass `planSkipped: plan.skipped` + `apiKeyId` / `endpointId` to `buildPlan()` and `executePlan()`.

- [ ] **Step 1: Write failing Gateway E2E test covering `provider_each` model auto-failover, all-capped `429`, restart hydration, reset, pause, and global freeze**

Add a new `it(...)` test block in `apps/gateway/tests/gateway.e2e.test.ts`:
- Uses a temporary SQLite file in `os.tmpdir()` (cleaned up in `finally`) so restart hydration is tested for real.
- Creates 2 WorkBuddy accounts (`WB Primary`, `WB Backup`), creates a `provider_each` hard cap of `300` tokens/day on `glm-5` via `POST /api/admin/budgets` with `models: ['glm-5']`.
- Verifies `GET /api/admin/budgets` returns `display.providerName === 'WorkBuddy'`, `display.modelId === 'glm-5'`, and `accountBreakdown` with 2 accounts.
- Sends 1st `/v1/chat/completions` for `workbuddy/glm-5` -> served by `WB Primary` (consumes 250 tokens -> capped).
- Sends 2nd `/v1/chat/completions` for `workbuddy/glm-5` -> auto-fails over to `WB Backup` (consumes 250 tokens -> capped).
- Sends 3rd `/v1/chat/completions` for `workbuddy/glm-5` -> returns HTTP `429` (`quota_exhausted`), mock upstream NOT called a 3rd time!
- Closes and recreates `OmniRuntime` pointing to the same SQLite file -> verifies 4th call STILL returns HTTP `429` (restart-safe hydration!).
- Calls `POST /api/admin/budgets/:id/reset` -> 5th call succeeds (`200`)!
- Calls `POST /api/admin/budgets/freeze` with `{ frozen: true }` -> returns HTTP `503`; unfreezes -> succeeds again (`200`).
- Calls `PATCH /api/admin/budgets/:id` with `{ enabled: false }` -> pauses guard cleanly.

- [ ] **Step 2: Run E2E test to verify it fails**

Run: `pnpm vitest run apps/gateway/tests/gateway.e2e.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement Zod schemas, enriched budget helpers, admin routes, and freeze/planSkipped wiring in `apps/gateway/src/app.ts`**

1. Import `{ z } from 'zod'`.
2. Add Zod schemas for `BudgetWindowSchema`, `UpsertBudgetSchema` (supporting optional `models?: string[]`), `PatchBudgetSchema`, and `FreezeSchema`.
3. Add helper `buildEnrichedBudgets(now)` returning `{ budgets, defaultGuards, globalFreeze }`:
   - Resolves `providerName` from `runtime.registry.get(providerId)?.manifest.name`, `accountLabel` from `connections` map, `apiKeyLabel` from `apiKeys` map, `endpointName` from `endpoints` map.
   - For `provider_each`, computes `accountBreakdown` in priority order with each account's live state (`capped`, `draining`, `active`, `standby`, `disabled`) and aggregates summary `statuses` + `allCapped`.
   - Builds `defaultGuards` from connections that still use `mod.manifest.defaultBudgets` without an explicit account override.
4. Wire `GET /api/admin/budgets`, `POST /api/admin/budgets`, `PATCH /api/admin/budgets/:id`, `POST /api/admin/budgets/:id/reset`, `POST /api/admin/budgets/freeze`, and include `globalFreeze` + enriched `budgets` in `GET /api/admin/overview`.
5. In `handleOpenAIChat`, `handleAnthropicMessages`, `handleResponses`, and `/v1beta/models/:modelAction`:
   - If `runtime.isGlobalFrozen()`, immediately return HTTP `503` with a clear `gateway_frozen` error payload.
   - Pass `apiKeyId` and `endpointId` into `runtime.planner.buildPlan(...)` and `planSkipped: plan.skipped` into `executePlan(...)`.

- [ ] **Step 4: Run E2E tests and full workspace tests + typecheck**

Run: `pnpm vitest run apps/gateway/tests/gateway.e2e.test.ts; pnpm typecheck; pnpm test`
Expected: All tests pass.

- [ ] **Step 5: Commit**

```powershell
git add apps/gateway/src/app.ts apps/gateway/tests/gateway.e2e.test.ts
git commit -m "feat(gateway): add enriched budgets API, reset/pause/freeze routes, and E2E tests"
```

---

### Task 5: Token Limits Studio Dashboard UI (`@omni/dashboard`)

**Files:**
- Modify: `apps/dashboard/src/lib/api.ts`
- Create: `apps/dashboard/src/components/BudgetsView.tsx`
- Modify: `apps/dashboard/src/App.tsx`

**Interfaces:**
- Consumes:
  - `GET /api/admin/budgets`, `POST /api/admin/budgets`, `PATCH /api/admin/budgets/:id`, `POST /api/admin/budgets/:id/reset`, `POST /api/admin/budgets/freeze`
  - `ProviderEmblem` from `./ProviderEmblem`
  - `ProviderItem`, `OverviewData`, `apiFetch`, `formatCompact`, `formatCountdown` from `../lib/api`
- Produces:
  - `BudgetsView` exported component rendered in `App.tsx` for `tab === 'budgets'`
  - Updated Overview "Hard Token Limits & Health" card displaying `b.display?.title` / model badge instead of raw IDs.

- [ ] **Step 1: Update TypeScript interfaces in `apps/dashboard/src/lib/api.ts`**

Add `BudgetWindowStatus`, `BudgetAccountBreakdownItem`, `EnrichedBudgetItem`, `DefaultGuardItem`, and `BudgetsResponse` types, and extend `OverviewData` with `globalFreeze?: boolean` and enriched `budgets`.

- [ ] **Step 2: Create `apps/dashboard/src/components/BudgetsView.tsx`**

Implement the full **Token Limits Studio** matching `EndpointsView.tsx` and `Providers & Plugins` design tokens (crimson/obsidian dark mode + full `html[data-theme="light"]` parity, `ProviderEmblem`, `tabular-nums`, `.omni-press`, no raw IDs, simple-first builder + expandable Advanced Controls):
1. **Top Command Bar**: Active Hard Caps, Draining, Exhausted Pools counters + **Global Emergency Freeze** button (with inline confirm state and crimson active banner when frozen).
2. **Left Column (`lg:col-span-5`) — Limit Rule Builder**:
   - Scope Tabs: `Provider & Model` | `API Key` | `Endpoint` | `Global`.
   - Provider selector with `ProviderEmblem` preview and connected providers sorted first with account counts.
   - Account Scope pills: `Each Account (Auto-Failover)` (default) | `Specific Account` (friendly account label dropdown with priority & status) | `Shared Pool Total`.
   - Model selector: `All Models` vs `Specific Model(s)` with searchable provider catalog list + custom model input + selected model chips.
   - Quick Presets: `250K / day`, `1M / day`, `1.5M / day UTC`, `500K / 5h`, `100 req / hr`, `$5 / day`, `10 concurrent`.
   - Primary window inputs (Value with formatted readout, Unit, Reset Window).
   - Expandable **Advanced Controls**: Hard Cap vs Soft Warn toggle, Pre-Drain % slider (`50–98%`), UTC Reset Time (`HH:MM`), and Multi-Window stacker (`+ Add Window` / remove).
   - Primary CTA: **Save Hard Limit** (or **Update Limit** + **Cancel** when editing).
3. **Right Column (`lg:col-span-7`) — Active Guards & Live Failover Pools**:
   - Search + Provider filter + Status filter pills (`All`, `Active`, `Draining`, `Capped`, `Paused`).
   - Guard Cards with `ProviderEmblem`, human-readable Provider/Account/Model header, `HARD`/`SOFT` badge, Edit / Pause-Resume / Reset Counter (inline 2-click confirm) / Delete controls, live progress bars (`emerald` → `amber` → `crimson`), Used / Reserved / Remaining, Reset Countdown, Projected Exhaustion ETA, and **Failover Chain Strip** (`Acct #1 · 100% CAPPED` → `Acct #2 · 32% ACTIVE` → `Acct #3 · STANDBY` or `All accounts capped · Stopped (429)`).
   - Collapsible **Built-in Provider Defaults** footer section with one-click **Override** that pre-loads the builder.

- [ ] **Step 3: Wire `BudgetsView` into `apps/dashboard/src/App.tsx` and upgrade Overview card**

- Remove the inline bare `BudgetsView` function in `apps/dashboard/src/App.tsx`.
- Import `BudgetsView` from `./components/BudgetsView`.
- Pass `providers={providersQ.data?.providers ?? []}`, `connections={ov?.connections ?? []}`, `endpoints={endpointsQ.data?.endpoints ?? []}`, `keys={keysQ.data?.keys ?? []}`, and `onRefresh` to `<BudgetsView />`.
- Update the Overview "Hard Token Limits & Health" card to display `b.display?.title` + `b.display?.modelId` pill + `b.allCapped` badge (and show a Freeze indicator in the top bar if `ov?.globalFreeze` is active).

- [ ] **Step 4: Full Verification (Typecheck, Tests, Dashboard Build)**

Run:
```powershell
pnpm typecheck
pnpm test
pnpm --filter @omni/dashboard typecheck
pnpm --filter @omni/dashboard build
```
Expected: All 10 workspaces typecheck cleanly, all Vitest suites pass, and `apps/dashboard/dist` builds cleanly with zero errors.

- [ ] **Step 5: Commit**

```powershell
git add apps/dashboard/src/lib/api.ts apps/dashboard/src/components/BudgetsView.tsx apps/dashboard/src/App.tsx
git commit -m "feat(dashboard): add Token Limits Studio with provider/model pickers and failover monitors"
```
