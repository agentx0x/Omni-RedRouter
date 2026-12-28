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

- **Aesthetic**: Clean, flat dark-mode-first crimson/obsidian command center (`--omni-red`, `--omni-bg`, `--omni-surface`), with complete `html[data-theme="light"]` contrast parity and mobile/tablet slide-over navigation drawer.
- **Zero-Slop Craft (`deslop-ui`)**: Keep views calm and scannable above the fold — avoid fake placeholder metrics, decorative gradients/glows/sparkle icons, redundant KPI strips, and nested card borders; use one filled primary action button per view and persist active tabs in the URL (`?tab=...`).
- **No External Provider Logo Hunting**: Provider cards use the procedural animated SVG engine (`ProviderEmblem.tsx`) so any built-in or future YAML provider automatically gets a theme-matched emblem.
- **Tactile Inline Feedback**: Prefer inline card-level state transitions (e.g., flowing gradient test animation settling into adopted light-green for healthy and light-orange for degraded accounts) and always support `prefers-reduced-motion`.
- **Keep Dist Synced**: Because `@omni/gateway` serves `apps/dashboard/dist`, run `pnpm --filter @omni/dashboard typecheck` and `pnpm --filter @omni/dashboard build` after UI edits.

## 5. Verification & Git Workflow

- Before claiming any task is complete, run the relevant verification commands (`pnpm typecheck`, `pnpm test`, and/or `pnpm --filter @omni/dashboard build`).
- Use Conventional Commits (`feat(dashboard): ...`, `fix(core): ...`, `chore: ...`).
- Never commit generated local state (`apps/gateway/data/`, `.env`, `node_modules/`).

## 6. Current Baseline (`v0.2.0` — `main`)

> Last updated: 2026-12-29 · Baseline commit: `1fc91ef` (tag `v0.2.0`)

- **Build & Test Health**:
  - `pnpm typecheck`: passing across all 10 workspaces (`apps/*`, `packages/*`, `providers/*`).
  - `pnpm test`: 12/12 Vitest suites passing (30 tests covering SDK, DB, portable passphrase crypto & cross-machine account/full export-import, atomic SQLite snapshots, core routing/budgets/per-account model failover/429 hard stops/hydration/resets, surfaces, middleware, WorkBuddy, Inferway, builtin catalog, GitHub updater/rollback, and gateway E2E).
  - Dashboard bundle: lean production build (~79.5 kB CSS, ~778 kB JS) with zero native addons.
  - Runtime footprint: ~85–120 MB RSS on Node.js 22.5+ with native `node:sqlite` WAL mode.
- **Gateway & Core Capabilities**:
  - Universal API surfaces: OpenAI Chat (`/v1/chat/completions`, `/v1/models`), Anthropic Messages (`/v1/messages`, `count_tokens`), OpenAI Responses (`/v1/responses`), Google Gemini (`/v1beta/models/*`), and custom per-endpoint `/e/{slug}/v1/*` paths with per-endpoint surface enforcement (`openai`, `anthropic`, `responses`, `gemini`).
  - Routing & Resilience: multi-account pools, combos, L0/L1/L2 failover with Stream Continuation Engine & atomic tool-call buffering, per-account×model circuit breakers, and restart-safe hard/soft atomic budget reservation (`account`, `account_model`, `provider_each` independent per-account templates, `provider`, `model`, `apikey`, `endpoint`, `global`) with `max_tokens` clamping, automatic account failover on model caps, strict HTTP `429` (`quota_exhausted`) hard stop when every account exhausts, SQLite startup usage hydration, persistent manual window resets (`POST /api/admin/budgets/:id/reset`), pause/resume (`PATCH /api/admin/budgets/:id`), and Global Emergency Freeze (`POST /api/admin/budgets/freeze` → HTTP `503`).
  - Self-Update Engine (`apps/gateway/src/updater.ts`, `version.ts`): dynamic root `package.json` versioning, hybrid GitHub Release + `main` commit changelog checking (with ETag caching, background 6h polling, manual `POST /api/admin/update/check`, and persistent snooze/dismiss), install-mode detection (`git` vs `docker`), and 1-click data-safe updates (`POST /api/admin/update/apply`) with atomic SQLite `VACUUM INTO` pre-update backups (`data/backups/omni-pre-update-*.sqlite`), optional dirty-tree auto-stash, automatic `git reset --hard` rollback on install/build failure, and port-releasing detached handoff restart (preserving `data/`, `master.key`, `.env`, and `plugins/`).
  - Portable Account & System Backup (`packages/db/src/crypto.ts`, `repositories.ts`): pure-Node `scrypt` + AES-256-GCM passphrase-encrypted portable export (`omni-p1:...`) plus optional plain JSON export, auto-detecting dry-run preview (`POST /api/admin/backup/preview`) supporting encrypted portable, plain JSON, and legacy `v1:` machine-key bundles, and atomic SQLite transaction import (`POST /api/admin/backup/import`) with `skip`, `overwrite`, and `replace` conflict modes and immediate runtime re-sync.
  - Middleware & Ops: RTK tool-output compressor, Caveman & Ponytail presets, LRU response cache, SSE live event feed (including `update.available` and `update.progress`), Prometheus `/metrics`, MCP bridge (`POST /mcp`), and AES-256-GCM encrypted credentials/backups.
- **Providers (`107` built-in + hot-loaded `plugins/`)**:
  - First-class modules for **WorkBuddy / CodeBuddy** (Intl + CN, OAuth polling, quota sync, `11140`/`11128` handling) and **Inferway AI** (dual OpenAI + Anthropic passthrough, dynamic `/models`, `1.5M/day UTC` guard, concurrency cap), plus 100+ cloud, cheap, free-tier, OAuth, and local/self-hosted presets with official website URLs.
- **Dashboard Command Center (`apps/dashboard`)**:
  - **Shell & Navigation**: Flat single-line sidebar + mobile/tablet slide-over drawer, URL `?tab=` state persistence, Light/Dark/System theme toggle, top-bar `FROZEN` alert pill, live SSE pause/resume, instant `⌘K` command palette, `top-right` toast notifications, and a global bottom-right animated **`UpdateBeacon`** (`UpdateBeacon.tsx`) visible across all tabs with changelog viewer, 6-step live update progress, and automatic reconnect/reload.
  - **Overview**: Flat 24h KPI cards (real telemetry, zero fake sparklines), animated Traffic River, Account Quota Rings, Recent Requests feed + Attempt Waterfall drawer with one-click **Replay** into Playground, and human-readable Token Limits summary.
  - **Providers & Plugins**: Connected Accounts deck with inline gradient test glow settling into adopted healthy (light-green) / degraded (light-orange) states, staggered `Test All`, collapse/group controls, tier/status filters, 12-emblem procedural SVG engine (`ProviderEmblem.tsx`), official website links, quick **Import Accounts** / **Export Accounts** modal (`PortabilityPanel.tsx`), and YAML hot-load modal.
  - **Routes & Combos**: Visual pipeline (`RouteFlowBuilder.tsx`), reorderable multi-tier combo builder, and free route dry-run simulator.
  - **Endpoints & Keys (`EndpointsView.tsx`)**: OpenAI / Anthropic / Dual protocol presets, fine-grained surface checkboxes, live URL preview, RTK/Caveman/L2 middleware controls, scoped Virtual API Keys, and tabbed Client Setup Snippets (Cursor, Codex, Claude Code, cURL OpenAI/Claude, WorkBuddy).
  - **Token Limits (`BudgetsView.tsx`)**: Visual Provider/Account/Model pickers (`ProviderEmblem`), `Each Account` (auto-failover pool) / `One Account` / `Shared Pool` + `API Key` / `Endpoint` / `Global` scopes, searchable catalog + custom model chips, quick presets, expandable multi-window/Hard-vs-Soft/drain-threshold/UTC reset controls, live Guard Cards with Auto-Failover Pool Order strips, inline Edit/Pause/Reset/Delete, Built-in Provider Default Guards with one-click Override, and guarded Global Emergency Freeze kill-switch.
  - **Translator IR (`TranslatorWorkbench.tsx`)**: Hub-and-spoke wire codec workbench supporting OpenAI Chat, Anthropic Messages, OpenAI Responses, and Google Gemini with direction swap, live auto-translate, per-format samples (`Simple chat`, `Tool calling`, `Multi-turn`), syntax-highlighted Target Wire / Canonical IR / Full JSON inspection, round-trip testing, and one-click handoff to Playground.
  - **Playground (`PlaygroundView.tsx`)**: Multi-surface live streaming console supporting Combos, Providers (`ProviderEmblem` + model chips), `Auto`, and Custom targets across default `/v1` and custom `/e/:slug` endpoints, collapsible parameters/system/header/API-key controls, zero-token Pre-Flight Route Check (`dry-run`), inline TTFT/latency/tok/s/cache telemetry, Raw Wire & cURL tabs, streaming `Stop`, and handoff to Translator IR.
  - **Settings & Ops (`SettingsView.tsx`)**: Compact runtime status bar, **System updates** card (version/commit info, install mode, auto-check toggle, manual **Check for updates**, changelog viewer, 1-click update), **Accounts and backup export / import** (`PortabilityPanel.tsx` for Accounts-only and Full-system portable snapshots), RBAC user management (`Admin`/`Operator`/`Viewer`), Alert Webhooks (Discord/Telegram/HTTP with pause/resume/delete), LRU Response Cache meter, live `Ping MCP` JSON-RPC bridge & config copy, and Prometheus `/metrics` live preview.

## 7. Project Roadmap

### Phase 1 — Near-Term Polish & CLI Ergonomics (`v0.2.x`)
- **Custom Gemini Endpoints & Surface Completeness**: Add `/e/{slug}/v1beta/models/*` scoped Gemini routing + `/v1/responses/compact` support and dedicated E2E tests for surface toggling.
- **Smarter Quotas**: Add learned 429 quota inference and projected exhaustion countdowns on Account Quota Rings.
- **Developer CLI & Auto-Config**: Extend `omni` CLI with safe `.bak`-backed one-click config writers for Claude Code, Codex, Cursor, Cline, and WorkBuddy, plus `omni update` and `omni export/import` CLI shortcuts.
- **Release Automation & Visual Docs**: Add a GitHub Actions workflow to auto-publish tagged GitHub Releases with generated changelogs & Docker images, refresh `docs/screenshots/` for the redesigned studios and `UpdateBeacon`, and tighten Traffic River dark-mode narrow-width fit.

### Phase 2 — Multimodal, Search & Edge Operations (`v0.3`)
- **Media & Search Surfaces**: Route `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/search`, and `/v1/web/fetch` through unified multi-account pools and budgets.
- **Privacy & External Compression**: Add optional fail-open Headroom `/v1/compress` hook and configurable pre-upstream PII/secret redaction middleware.
- **Networking & Tunnels**: Add per-account outbound HTTP/SOCKS proxy pools and lightweight status/control wrappers for `cloudflared` and `tailscale serve`.

### Phase 3 — Scale, Observability & Ecosystem (`v1.0`)
- **Advanced Routing**: Visual model-equivalence family manager, heuristic Auto-Router (`model: auto`), and Shadow / A-B traffic evaluation.
- **Deep Observability & Alerts**: OpenTelemetry trace spans per routing attempt and live alert test/delivery rules for Discord, Telegram, and custom webhooks.
- **Backup Sync & Optional Multi-Node**: Scheduled encrypted cloud sync (S3 / Git / WebDAV) building on the portable export envelope, optional Postgres/Redis adapters for scaled deployments, and opt-in WebCookie plugin pack kept strictly outside the lightweight core.
