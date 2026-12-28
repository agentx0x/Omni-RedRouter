# Token Limits Studio & Per-Account Model Failover Design

**Date:** 2026-12-29  
**Status:** Approved for Implementation  
**Scope:** `@omni/core`, `@omni/db`, `@omni/gateway`, `@omni/dashboard`

---

## 1. Overview & Goals

Upgrade Omni-RedRouter's **Token Limits** capability from a basic raw-ID form into a complete, restart-safe hard/soft budget enforcement engine paired with a theme-matched **Token Limits Studio** UI.

### Core Requirements
1. **Human-Readable Provider, Account & Model Selection**: Never require raw connection IDs (`conn_...`). Users pick providers (with procedural `ProviderEmblem` icons and names), friendly account labels, and specific models from each provider's catalog (or custom model IDs).
2. **Three First-Class Scope Modes for Providers & Models**:
   - **Each Account Independently** (`provider_each`, default): Applies the cap independently to every connected account of a provider (for all models or a specific model), including accounts added in the future.
   - **Specific Account** (`account` or `account_model`): Caps one exact account across all models or on one specific model.
   - **Shared Pool Total** (`provider` or `model`): Caps combined usage across all accounts of a provider or model.
   - Plus existing `apikey`, `endpoint`, and `global` (`*`) scopes.
3. **Strict Auto-Failover → Hard Stop**:
   - When Account #1 reaches a hard cap on a model or account, the router automatically skips Account #1 and fails over to Account #2 (or uses L2 Stream Continuation when `max_tokens` clamping triggers `finish_reason: length`).
   - Once **every** eligible account hits its cap (or a shared/global cap is reached), execution stops strictly with **HTTP `429` (`quota_exhausted`)** without ever crossing the hard limit.
4. **Restart-Safe Counters & Manual Overrides**:
   - Active window usage is hydrated from SQLite `usage_buckets` on startup so hard limits persist across restarts.
   - Users can pause/resume rules, edit existing rules, reset a rule's usage window cleanly without deleting historical analytics, and toggle a **Global Emergency Freeze**.
5. **User-Friendly Studio UI**:
   - Matches Omni-RedRouter's obsidian/crimson Command Center aesthetic and `html[data-theme="light"]` contrast parity, with progressive disclosure (simple quick presets by default; multi-window, rolling/calendar/concurrency, USD/request/token, and drain-threshold controls cleanly expandable).

---

## 2. Backend Architecture

### 2.1 Backward-Compatible Scope Model (`@omni/db` + `@omni/core`)

No destructive SQLite schema migrations are required. The existing `budgets` table (`id`, `scope_kind`, `scope_id`, `mode`, `drain_at`, `windows_json`, `enabled`, `created_at`, `updated_at`) supports the extended `scope_kind` union:

| `scopeKind` | `scopeId` Format | Compiled Runtime `scopeKey` | Semantics |
| --- | --- | --- | --- |
| `provider_each` | `<providerId>` | `account:<connId>` per connection of `providerId` | Independent cap per account of that provider (all models); auto-failover across accounts |
| `provider_each` | `<providerId>::<modelId>` | `account_model:<connId>::<modelId>` per connection of `providerId` | Independent cap per account for that exact model; auto-failover across accounts |
| `account` | `<connectionId>` | `account:<connectionId>` | Cap for one specific account (all models) |
| `account_model` | `<connectionId>::<modelId>` | `account_model:<connectionId>::<modelId>` | Cap for one specific account on one specific model |
| `provider` | `<providerId>` | `provider:<providerId>` | Shared pool cap across all accounts of that provider |
| `model` | `<providerId>/<modelId>` | `model:<providerId>/<modelId>` | Shared pool cap for that model across all accounts |
| `apikey` | `<apiKeyId>` | `apikey:<apiKeyId>` | Cap for a virtual API key |
| `endpoint` | `<endpointId>` | `endpoint:<endpointId>` | Cap for a custom endpoint |
| `global` | `*` | `global:*` | Gateway-wide total cap |

**Model Normalization Rule**: When matching `account_model:<connId>::<modelId>` or `model:<providerId>/<modelId>`, if a provider's static model IDs include the provider prefix (e.g. `inferway/qwen4-35b`), normalization strips any redundant leading `<providerId>/` only when building `provider_each` / `account_model` keys, and the runtime checks both exact `cand.model` and unprefixed/prefixed variants if needed. Specifically:
- `cand.model` is stored as passed to the provider adapter (e.g., `glm-5` for WorkBuddy, `inferway/qwen4-35b-a3b-uncensored` for Inferway).
- UI sends the exact model ID string from `provider.staticModels[].id` (or user input) so DB rule keys and runtime `cand.model` match identically.

### 2.2 Budget Engine Enhancements (`packages/core/src/budget/budget-engine.ts`)

1. **Hard vs Soft Enforcement**:
   - `mode === 'hard'`:
     - Atomically reserves `estInputTokens + clampedMaxOutputTokens` (and concurrency slot) before dispatch.
     - Clamps `maxOutputTokens` to remaining headroom (`>= MIN_OUTPUT_FLOOR = 64`).
     - If headroom is insufficient (`< estInputTokens + 64` for tokens, `< 1` for requests, or insufficient USD/concurrency), returns `granted: false` with structured `blockedBy: { scopeKey, windowId, reason }`.
   - `mode === 'soft'`:
     - Computes utilization and marks `isDraining = util >= policy.drainAt` (and `isCapped = util >= 1`), allowing `quota-aware` routing to prefer fresher accounts, **without** blocking or clamping the request.
2. **Startup Hydration (`seedHistory`)**:
   - Add `seedUsage(entries: Array<{ scopeKey: string; entry: UsageEntry }>)` on `BudgetEngine`.
   - On `OmniRuntime` startup, `OmniRepositories.listUsageBucketsSince(sinceMs)` reads the last 31 days of `usage_buckets` rows and seeds `BudgetEngine` across:
     - `account:<connection_id>`
     - `account_model:<connection_id>::<model>`
     - `provider:<provider_id>`
     - `model:<provider_id>/<model>`
     - `apikey:<api_key_id>` (when non-empty)
     - `endpoint:<endpoint_id>` (when non-empty)
     - `global:*`
3. **Manual Window Reset (`setResetFloor` / `setResetFloors`)**:
   - Track `resetFloors: Map<string, number>` (`scopeKey -> timestampMs`) inside `BudgetEngine`, persisted in SQLite `settings` under key `'budget_reset_floors'`.
   - `computeWindowUsage()` uses `effectiveStart = Math.max(windowStart, resetFloors.get(scopeKey) ?? 0)` so resetting a guard clears its live counter immediately and persists across restarts without deleting analytics in `usage_buckets`.
4. **Richer `WindowStatus` & Cap Helper**:
   - Extend `WindowStatus` with `mode: 'hard' | 'soft'`, `isCapped: boolean`, and `remaining: number`.
   - Add `isHardCapped(scopeKeys: string[], now?: number): { capped: boolean; reason?: string }` so `RoutePlanner` and the UI can inspect whether an account×model pair is currently hard-capped without reserving tokens.

### 2.3 Executor & Route Planner Failover (`packages/core/src/executor/executor.ts` & `plan-builder.ts`)

1. **Candidate Scope Keys (`executor.ts`)**:
   ```ts
   const scopeKeys = [
     `account:${cand.connection.id}`,
     `account_model:${cand.connection.id}::${cand.model}`,
     `provider:${cand.providerId}`,
     `model:${cand.providerId}/${cand.model}`,
     'global:*',
   ];
   if (params.request.metadata.apiKeyId) scopeKeys.push(`apikey:${params.request.metadata.apiKeyId}`);
   if (params.request.metadata.endpointId) scopeKeys.push(`endpoint:${params.request.metadata.endpointId}`);
   ```
2. **Auto-Failover & Clean HTTP `429` Hard Stop (`executor.ts`)**:
   - When `reservation.granted === false`:
     - Record the skipped attempt (`status: 'error'`, `errorClass: 'quota_exhausted'`, `errorMessage: reservation.blockedBy?.reason`).
     - Record `lastBudgetError` (`status: 429`, `errorClass: 'quota_exhausted'`, `message: "Hard token limit reached: <reason>"`, `retryable: false`).
     - Emit `request.failover` when moving to a subsequent candidate, and `continue` to try the next eligible account.
   - When all candidates are exhausted:
     - If `lastError` is null and `lastBudgetError` is set, yield `lastBudgetError` (`status: 429`, `errorClass: 'quota_exhausted'`) instead of a generic `502`.
     - Existing L2 continuation when `wasClamped && finishReason === 'length' && hasNextCandidate` remains intact, ensuring seamless mid-response rollover to Account #2.
3. **Per-Account × Model Utilization in `RoutePlanner` (`plan-builder.ts`)**:
   - `orderConnections()` computes utilization using `Math.max(budget.getMaxUtilization('account:' + id), budget.getMaxUtilization('account_model:' + id + '::' + model))`.
   - `buildPlan()` checks `budget.isHardCapped(...)` for each candidate:
     - Hard-capped candidates are still skipped cleanly in `buildPlan()` (or recorded in `skipped` with reason `"Hard limit reached: ..."`), preventing wasted reservation loops and immediately exposing capped accounts in `/api/admin/routes/dry-run`!
     - If `plan.candidates.length === 0` solely because all eligible accounts were skipped due to hard limits, `executePlan()` yields HTTP `429` (`quota_exhausted`) with the exact limit reason.
4. **Global Emergency Freeze (`apps/gateway/src/app.ts` & `runtime.ts`)**:
   - Stored in SQLite `settings` under `'global_freeze'` (`boolean`, default `false`).
   - Checked at the entry of `/v1/chat/completions`, `/v1/messages`, `/v1/responses`, `/v1beta/models/*`, and `/e/:slug/v1/*`: when frozen, immediately rejects with HTTP `503` (`error.type: 'gateway_frozen'`, clear message `"Traffic is paused by Global Emergency Freeze in Token Limits"`).

---

## 3. Admin API Design (`apps/gateway/src/app.ts`)

All write routes validate payloads with **Zod** and return structured `400` errors on invalid input.

1. **`GET /api/admin/budgets`**:
   - Returns `{ budgets, defaultGuards, globalFreeze }`.
   - Each item in `budgets` includes:
     - Base DB fields (`id`, `scopeKind`, `scopeId`, `mode`, `drainAt`, `windows`, `enabled`, `createdAt`, `updatedAt`).
     - `display`: `{ title, subtitle, providerId?, providerName?, connectionId?, accountLabel?, modelId?, scopeBadge }`.
     - `statuses`: live `WindowStatus[]` (for `provider_each`, aggregated summary across accounts + worst-case utilization).
     - `accountBreakdown`: for `provider_each`, ordered list of connected accounts for that provider with `{ connectionId, label, priority, enabled, status, state: 'active' | 'draining' | 'capped' | 'standby' | 'disabled', maxUtilization, windows: WindowStatus[] }`.
     - `allCapped`: boolean (`true` when every connected account is capped, or a single-target hard cap is reached).
   - `defaultGuards`: active built-in provider default budgets (e.g. Inferway `1.5M/day UTC + 15 concurrent`) currently active for connections without an explicit account override, with live `statuses`.
2. **`POST /api/admin/budgets`**:
   - Accepts a single budget upsert OR batch `models?: string[]` (for `provider_each`, `account_model`, or `model` scopes) so selecting multiple specific models creates one clean guard per model atomically.
   - Calls `runtime.syncBudgetsFromDb()` immediately.
3. **`PATCH /api/admin/budgets/:id`**:
   - Partial update for `enabled`, `mode`, `drainAt`, `windows`. Calls `runtime.syncBudgetsFromDb()`.
4. **`POST /api/admin/budgets/:id/reset`**:
   - Records `now` in `budget_reset_floors` for all runtime `scopeKey`s belonging to that budget policy (including all expanded connection keys for `provider_each`), syncs `BudgetEngine`, and returns refreshed statuses.
5. **`POST /api/admin/budgets/freeze`**:
   - Body `{ frozen: boolean }`. Updates `'global_freeze'` setting and returns `{ frozen }`.
6. **`GET /api/admin/overview`**:
   - Includes `globalFreeze` and enriched `budgets` (with `display` and `allCapped`) so Overview's "Hard Token Limits & Health" card shows human-readable Provider/Account/Model names.

---

## 4. Token Limits Studio UI (`apps/dashboard/src/components/BudgetsView.tsx`)

### Visual & UX Principles
- Matches the redesigned **Providers & Plugins** and **Endpoints & Keys** studios: obsidian/crimson dark theme + full `html[data-theme="light"]` contrast parity, procedural `ProviderEmblem`, `tabular-nums`, `.omni-press` tactile feedback, `prefers-reduced-motion`.
- **Zero raw IDs**: Users always see `ProviderEmblem`, Provider Name, Account Label, and Model Name.
- **Simple first, power expandable**: Default builder requires just 3 quick choices + 1 click; multi-window stacking, rolling/calendar/rate/concurrency, USD/request units, Soft mode, UTC reset time, and drain % live inside a clean collapsible **Advanced Controls** panel.

### Layout Structure
1. **Top Command Bar**:
   - Live status strip: `Active Hard Caps`, `Draining`, `Exhausted Pools` (only highlighting non-zero alerts in amber/red).
   - Right side: **Global Freeze** toggle button with inline confirmation state (crimson banner when frozen).
2. **Two-Column Responsive Studio (`grid-cols-1 lg:grid-cols-12`)**:
   - **Left Column (`lg:col-span-5`) — Limit Rule Builder**:
     - Header showing `Create Token Limit` or `Editing Limit` (with Cancel button).
     - **Target Scope Tabs**: `Provider & Model` | `API Key` | `Endpoint` | `Global`.
     - **Provider & Model controls**:
       - **Provider selector** (connected providers grouped first with account count badge, plus `ProviderEmblem` preview).
       - **Account Scope selector**:
         - `Each Account (Auto-Failover)` *(default)*
         - `Specific Account` (dropdown showing friendly account labels, priority, health indicator)
         - `Shared Pool Total`
       - **Model selector**:
         - `All Models` vs `Specific Model(s)` toggle.
         - Searchable model picker populated from the selected provider's `staticModels` + custom model ID input with removable selected chips.
     - **Quick Preset Pills**: `250K / day`, `1M / day`, `1.5M / day UTC`, `500K / 5h`, `100 req / hr`, `$5 / day`, `10 concurrent`.
     - **Primary Window Row**: Cap value (supports compact entry or numeric input with live formatted readout), Unit (`Tokens` / `Requests` / `USD` / `Concurrent`), Reset Window (`Daily UTC`, `Weekly UTC`, `Monthly UTC`, `Rolling 5h`, `Rolling 1h`, `Per Minute`, `Concurrency`).
     - **Expandable Advanced Controls**:
       - Mode toggle: `Hard Cap (Never Cross)` vs `Soft Warn`.
       - Pre-Drain Threshold slider (`50%–98%`, default `85%`) with concise tooltip.
       - UTC Reset Time input (`HH:MM`, default `00:00`).
       - Multi-window stacker (`+ Add Window` / remove window) to combine e.g. daily token cap + concurrency limit.
     - Single filled crimson primary CTA: **Save Hard Limit** / **Update Limit**.
   - **Right Column (`lg:col-span-7`) — Active Guards & Failover Pools**:
     - Filter strip: Search input + Provider filter dropdown + Status filter pills (`All`, `Active`, `Draining`, `Capped`, `Paused`).
     - **Guard Cards**:
       - Top row: `ProviderEmblem`, human-readable title (Provider Name · Account Label or `Each Account (N)`), Model pill, `HARD`/`SOFT` badge, and inline icon actions (`Edit`, `Pause/Resume`, `Reset Counter`, `Delete`).
       - Window telemetry rows: Animated progress bar (`emerald` < drain, `amber` draining, `crimson` capped), `Used / Limit` (+ `reserved` badge if in-flight), remaining headroom, reset countdown, and projected exhaustion ETA.
       - **Failover Chain Strip** (for `provider_each` guards): Compact horizontal chain of connected accounts in routing priority order (`Account #1 · 100% CAPPED` → `Account #2 · 32% ACTIVE` → `Account #3 · 0% STANDBY`), or a crimson **`All accounts capped · Traffic stopped (429)`** banner when every account is exhausted.
     - **Built-in Provider Default Guards** (collapsible footer panel): Lists active provider-default guards (e.g. Inferway `1.5M/day UTC + 15 concurrent`) with live bars and a one-click **Override** action that loads the target into the builder.

---

## 5. Verification Plan

1. **Unit Tests (`packages/core/tests/core.test.ts`)**:
   - `account_model` hard cap triggers automatic failover from Account #1 to Account #2 on the capped model while leaving Account #1 available for other models.
   - Exhausting all accounts on a hard cap yields HTTP `429` (`quota_exhausted`) with zero token overage.
   - `soft` mode flags draining without blocking requests.
   - `seedUsage()` + `setResetFloor()` accurately restore usage after restart and honor manual window resets.
2. **Gateway E2E Tests (`apps/gateway/tests/gateway.e2e.test.ts`)**:
   - `provider_each` model guard via `POST /api/admin/budgets` expands independently across 2 accounts, auto-fails over when Account #1 hits cap, and returns HTTP `429` when Account #2 also hits cap.
   - `POST /api/admin/budgets/:id/reset` restores capacity immediately.
   - `PATCH /api/admin/budgets/:id` pauses/resumes enforcement.
   - `POST /api/admin/budgets/freeze` blocks proxy requests with HTTP `503` until unfrozen.
   - Restarting `OmniRuntime` on the same SQLite DB retains used tokens from `usage_buckets`.
3. **Full Build & Typecheck**:
   - `pnpm typecheck`
   - `pnpm test`
   - `pnpm --filter @omni/dashboard typecheck && pnpm --filter @omni/dashboard build`
