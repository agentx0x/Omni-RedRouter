# Omni-RedRouter — Project Guide (`GEMINI.md`)

**Omni-RedRouter** is a lightweight, self-hosted, modular multi-account AI gateway and smart router built with TypeScript, Hono, Node.js 22+ (`node:sqlite`), and a React 19 + Tailwind CSS v4 Command Center dashboard.

## 1. Monorepo Architecture

```text
apps/
  gateway/            # Hono HTTP server, admin API, SSE live feed, MCP bridge, static dashboard host (port 20128)
  dashboard/          # React 19 + Vite 6 + Tailwind v4 + Motion + React Flow UI (built to apps/dashboard/dist)
  cli/                # CLI entrypoint (`omni`)
packages/
  core/               # Routing engine, L0/L1/L2 failover, Stream Continuation Engine, hard budget reservation, circuit breakers
  db/                 # Node 22+ native `node:sqlite` (WAL mode), AES-256-GCM credential encryption, repositories
  provider-sdk/       # 3-level modular Provider SDK (YAML / extend adapter / full TS module), manifests, IR types
  surfaces/           # Inbound/outbound API adapters (OpenAI Chat & Responses, Anthropic Messages, Gemini)
  middleware/         # Token savers (RTK tool compressor, Caveman, Ponytail, Headroom hook, LRU response cache)
providers/
  builtin/            # 100+ built-in provider manifests & adapters
  workbuddy/          # WorkBuddy / CodeBuddy (Intl + CN, OAuth polling, billing quota sync, 11140/11128 handling)
  inferway/           # Inferway AI (dual OpenAI + Anthropic passthrough, 1.5M/day UTC guard, concurrency cap)
plugins/              # User hot-loaded Level 1 (*.provider.yaml) and Level 2/3 (*.mjs/*.ts) provider plugins
docs/                 # Technical design guide (DESIGN.md), plans, screenshots
```

## 2. Common Commands

- **Install dependencies**: `pnpm install`
- **Dev gateway (watch)**: `pnpm dev`
- **Dev dashboard (Vite HMR)**: `pnpm dev:ui`
- **Build dashboard (required for gateway static UI)**: `pnpm --filter @omni/dashboard build`
- **Build all workspaces**: `pnpm build`
- **Typecheck all workspaces**: `pnpm typecheck`
- **Typecheck dashboard only**: `pnpm --filter @omni/dashboard typecheck`
- **Run unit & integration tests (Vitest)**: `pnpm test`
- **Start production gateway**: `pnpm start` (defaults to `http://127.0.0.1:20128`)

## 3. Non-Negotiable Engineering Invariants

1. **Zero Native C++ Addons / Zero Chromium**:
   - Always use Node.js `22.5+` built-in `node:sqlite` (WAL mode) and pure JS/TS dependencies so RAM stays ~95 MB and installs work out-of-the-box on Windows, macOS, and Linux without `node-gyp`.
2. **Modular Provider Boundary**:
   - Never hardcode provider-specific branches inside `packages/core` or `apps/gateway`. Keep provider logic encapsulated inside `providers/*` or `plugins/` via `@omni/provider-sdk`.
3. **Hub-and-Spoke IR Translation**:
   - All API surfaces (`@omni/surfaces`) translate to/from the canonical IR defined in `@omni/provider-sdk`. Do not introduce direct N×M provider-to-provider translators.
4. **Hard Budget & Failover Safety**:
   - Hard token/cost limits must reserve atomically before dispatch and clamp `max_tokens` to remaining headroom.
   - Stream continuation (L2 failover) must keep tool-call buffering atomic so partial/corrupted tool calls never leak to clients.
5. **Security & Secret Hygiene**:
   - All provider credentials are encrypted at rest with AES-256-GCM (`OMNI_MASTER_KEY`).
   - Never log, print, return in error messages, or commit API keys, OAuth tokens, `.env`, or local SQLite databases (`apps/gateway/data/*.sqlite*`).
6. **Strict TypeScript**:
   - Follow `tsconfig.base.json`: `strict: true`, `noUncheckedIndexedAccess: true`, ESM with `allowImportingTsExtensions: true`, and Zod validation for untrusted/admin payloads.

## 4. Dashboard & Design Standards

- **Aesthetic**: Dark-mode-first crimson/obsidian command center (`--omni-red`, `--omni-bg`, `--omni-surface`), with complete `html[data-theme="light"]` contrast parity.
- **No External Provider Logo Hunting**: Provider cards use the procedural animated SVG engine (`ProviderEmblem.tsx`) so any built-in or future YAML provider automatically gets a theme-matched emblem.
- **Tactile Inline Feedback**: Prefer inline card-level state transitions (e.g., flowing gradient test animation settling into adopted light-green for healthy and light-orange for degraded accounts) and always support `prefers-reduced-motion`.
- **Keep Dist Synced**: Because `@omni/gateway` serves `apps/dashboard/dist`, run `pnpm --filter @omni/dashboard typecheck` and `pnpm --filter @omni/dashboard build` after UI edits.

## 5. Verification & Git Workflow

- Before claiming any task is complete, run the relevant verification commands (`pnpm typecheck`, `pnpm test`, and/or `pnpm --filter @omni/dashboard build`).
- Use Conventional Commits (`feat(dashboard): ...`, `fix(core): ...`, `chore: ...`).
- Never commit generated local state (`apps/gateway/data/`, `.env`, `node_modules/`).

## 6. Current Baseline (`v0.1.0` — `main`)

> Last updated: 2026-12-29 · Baseline commit: `119b500`

- **Build & Test Health**:
  - `pnpm typecheck`: passing across all 10 workspaces (`apps/*`, `packages/*`, `providers/*`).
  - `pnpm test`: 10/10 Vitest suites passing (20 tests covering SDK, DB, core routing/budgets/per-account model failover/429 hard stops/hydration/resets, surfaces, middleware, WorkBuddy, Inferway, builtin catalog, and gateway E2E).
  - Runtime footprint: ~85–120 MB RSS on Node.js 22.5+ with native `node:sqlite` WAL mode.
- **Gateway & Core Capabilities**:
  - Universal API surfaces: OpenAI Chat (`/v1/chat/completions`, `/v1/models`), Anthropic Messages (`/v1/messages`, `count_tokens`), OpenAI Responses (`/v1/responses`), Google Gemini (`/v1beta/models/*`), and custom per-endpoint `/e/{slug}/v1/*` paths with per-endpoint surface enforcement (`openai`, `anthropic`, `responses`, `gemini`).
  - Routing & Resilience: multi-account pools, combos, L0/L1/L2 failover with Stream Continuation Engine & atomic tool-call buffering, per-account×model circuit breakers, and restart-safe hard/soft atomic budget reservation (`account`, `account_model`, `provider_each` independent per-account templates, `provider`, `model`, `apikey`, `endpoint`, `global`) with `max_tokens` clamping, automatic account failover on model caps, strict HTTP `429` (`quota_exhausted`) hard stop when every account exhausts, SQLite startup usage hydration, persistent manual window resets (`POST /api/admin/budgets/:id/reset`), pause/resume (`PATCH /api/admin/budgets/:id`), and Global Emergency Freeze (`POST /api/admin/budgets/freeze` → HTTP `503`).
  - Middleware & Ops: RTK tool-output compressor, Caveman & Ponytail presets, LRU response cache, SSE live event feed, Prometheus `/metrics`, MCP bridge (`POST /mcp`), and AES-256-GCM encrypted credentials/backups.
- **Providers (`107` built-in + hot-loaded `plugins/`)**:
  - First-class modules for **WorkBuddy / CodeBuddy** (Intl + CN, OAuth polling, quota sync, `11140`/`11128` handling) and **Inferway AI** (dual OpenAI + Anthropic passthrough, dynamic `/models`, `1.5M/day UTC` guard, concurrency cap), plus 100+ cloud, cheap, free-tier, OAuth, and local/self-hosted presets with official website URLs.
- **Dashboard Command Center (`apps/dashboard`)**:
  - **Overview**: KPI spotlight cards, animated Traffic River, Account Quota Rings, Live Request Feed + Attempt Waterfall drawer, human-readable Hard Token Limits card, top-bar `FROZEN (503)` alert pill, Light/Dark/System themes, `⌘K` palette.
  - **Providers & Plugins**: Connected Accounts deck with flowing gradient test glow, adopted light-green (healthy) / light-orange (degraded) states, staggered `Test All`, collapse/group controls, tier/status filter pills, 12-emblem procedural SVG engine (`ProviderEmblem.tsx`), direct website URL chips, animated `+ Connect` button, and YAML hot-load modal.
  - **Endpoints & Keys**: Redesigned Studio with OpenAI / Anthropic / Dual endpoint presets, fine-grained surface toggles, live URL preview, RTK/Caveman/L2 controls, scoped Virtual API Keys, and tabbed Client Setup Snippets (Cursor, Codex, Claude Code, cURL OAI/Claude, WorkBuddy).
  - **Token Limits Studio (`BudgetsView.tsx`)**: Redesigned Studio with visual Provider/Account/Model pickers (`ProviderEmblem`, zero raw IDs), `Each Account` (auto-failover pool) / `One Account` / `Shared Pool` + `API Key` / `Endpoint` / `Global` scopes, searchable catalog + custom model chips, quick presets, expandable multi-window/Hard-vs-Soft/drain-threshold/UTC reset controls, live Guard Cards with Auto-Failover Pool Order strips (`ACTIVE → STANDBY → CAPPED`), inline Edit/Pause/Reset/Delete, Built-in Provider Default Guards with one-click Override, and a guarded Global Emergency Freeze kill-switch.
  - **Routes & Combos, Translator IR, Playground, Settings & Ops** live with current previews in `docs/screenshots/`.

## 7. Project Roadmap

### Phase 1 — Near-Term Polish & CLI Ergonomics (`v0.2`)
- **Custom Gemini Endpoints & Surface Completeness**: Add `/e/{slug}/v1beta/models/*` scoped Gemini routing + `/v1/responses/compact` support and dedicated E2E tests for surface toggling.
- **Dashboard Studio Parity**: Upgrade **Playground** UI to match the redesigned Providers, Endpoints, and Token Limits studios, plus one-click request replay from the Live Request Feed into Playground.
- **Smarter Quotas**: Add learned 429 quota inference and projected exhaustion countdowns on Account Quota Rings.
- **Developer CLI & Auto-Config**: Implement `omni create provider` / `omni test provider` conformance commands and safe `.bak`-backed one-click config writers for Claude Code, Codex, Cursor, Cline, and WorkBuddy.

### Phase 2 — Multimodal, Search & Edge Operations (`v0.3`)
- **Media & Search Surfaces**: Route `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/search`, and `/v1/web/fetch` through unified multi-account pools and budgets.
- **Privacy & External Compression**: Add optional fail-open Headroom `/v1/compress` hook and configurable pre-upstream PII/secret redaction middleware.
- **Networking & Tunnels**: Add per-account outbound HTTP/SOCKS proxy pools and lightweight status/control wrappers for `cloudflared` and `tailscale serve`.

### Phase 3 — Scale, Observability & Ecosystem (`v1.0`)
- **Advanced Routing**: Visual model-equivalence family manager, heuristic Auto-Router (`model: auto`), and Shadow / A-B traffic evaluation.
- **Deep Observability & Alerts**: OpenTelemetry trace spans per routing attempt and live alert test/delivery rules for Discord, Telegram, and custom webhooks.
- **Backup Sync & Optional Multi-Node**: Encrypted cloud sync (S3 / Git / WebDAV), optional Postgres/Redis adapters for scaled deployments, and opt-in WebCookie plugin pack kept strictly outside the lightweight core.
