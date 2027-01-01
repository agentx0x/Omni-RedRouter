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
- **Tactile Inline Feedback**: Prefer clean, flat semantic surface states (subtle emerald tint for healthy/alive, amber for partial account/model issues, orange for degraded accounts, muted crossed-out rows for dead models) with zero decorative gradients or glows, and always support `prefers-reduced-motion`.
- **Keep Dist Synced**: Because `@omni/gateway` serves `apps/dashboard/dist`, run `pnpm --filter @omni/dashboard typecheck` and `pnpm --filter @omni/dashboard build` after UI edits.

## 5. Verification & Git Workflow

- Before claiming any task is complete, run the relevant verification commands (`pnpm typecheck`, `pnpm test`, and/or `pnpm --filter @omni/dashboard build`).
- Use Conventional Commits (`feat(dashboard): ...`, `fix(core): ...`, `chore: ...`).
- Never commit generated local state (`apps/gateway/data/`, `.env`, `node_modules/`).

## 6. Current Baseline (`v0.3.0-dev` — `main`)

> Last updated: 2027-01-01 · Baseline commit: `dd14804`

- **Build & Test Health**:
  - `pnpm typecheck`: passing across all 10 workspaces (`apps/*`, `packages/*`, `providers/*`).
  - `pnpm test`: **18/18 Vitest suites passing (70 tests)** covering SDK, DB, portable passphrase crypto & cross-machine export/import, atomic SQLite snapshots, core routing/budgets/per-account model failover/per-account model isolation/429 hard stops/learned 429 inference/rate-limit header sniffing/manual usage offset sync/smart daily exhaustion/hydration/resets, **Smart Request Rate Pacer & FIFO Queue** (smooth RPM/RPS spacing, multi-account pool spread, concurrency queue gating, combo overflow, `AbortSignal` cleanup, upstream `Retry-After` pause sync), pure-Node HTTP & RFC 1928/1929 SOCKS5 outbound proxy pools, surfaces, middleware, WorkBuddy, Inferway, builtin catalog (including **Adaption Labs**, **vLLM-SR (System Duo)**, AMD TokenLab, strict `source: 'builtin'` tagging, & OpenRouter/DeepSeek/Moonshot/SiliconFlow `fetchQuota`), **Provider Workspace Management** (custom YAML permanent file deletion + `PluginRegistry.unregister()`, built-in hide/restore/bulk-hide, `409` connected-account impact guard & `?cascade=1` cleanup, admin-only RBAC), token-free GitHub updater (`git ls-remote` / web-redirect fallback) & rollback, zero-bypass security/RBAC/2FA/SSRF/split-plane tunnels, CLI `.bak` config writers, and gateway E2E (Chat, smooth burst pacing, Embeddings, Images, Audio TTS/STT, live model discovery, multi-account model health checks & isolation).
  - Dashboard bundle: lean production build (~79.7 kB CSS, ~918 kB JS) with zero native C++ addons.
  - Runtime footprint: ~85–120 MB RSS on Node.js 22.5+ with native `node:sqlite` WAL mode.
- **Zero-Bypass Security & Access Control (`apps/gateway/src/security.ts`, `packages/db/src/crypto.ts`)**:
  - Default-deny authentication + RBAC (`viewer` / `operator` / `admin`) on all `/api/admin/*` routes and `/api/admin/events` SSE, with last-admin delete protection and first-run one-time `setupToken` for remote/headless deployments.
  - Universal proxy auth (`authenticateProxy`) enforced across OpenAI Chat, Anthropic Messages, `count_tokens`, `/v1/models`, OpenAI Responses, Google Gemini (`/v1beta/models/*` & `/e/:slug/v1beta/models/*`), Embeddings, Images, Audio TTS/STT, `/mcp`, and `/metrics`, with API key `scopes`, `allowedIps` (IP/CIDR), `endpoint.enabled`, and `endpoint.allowedModels`.
  - HKDF-SHA256 key separation (`sessionSecret` derived independently from `OMNI_MASTER_KEY`), server-side revocable SQLite `sessions`, pure-Node RFC 6238 **TOTP 2FA**, brute-force login lockout (`429` + `Retry-After`) & invalid API key flood blocking with Discord/Telegram `security_alert` hooks, DNS-rebinding `Host` allowlist (`421`), strict CORS & CSRF `Origin`/`Sec-Fetch-Site` checks, body size limits (`413`), CSP & security headers, DNS-resolving SSRF blocklist on YAML plugins/connections/webhooks, and SQLite `security_audit_logs`.
- **Safe Remote Access & Outbound Networking (`apps/gateway/src/tunnel.ts`, `packages/core/src/net/proxy-fetch.ts`)**:
  - Built-in **Safe Tunnel Manager** supporting **Cloudflare Quick Tunnel**, **Cloudflare Named Tunnel** (AES-256-GCM encrypted token passed via `TUNNEL_TOKEN` env var, Windows/macOS/Linux binary auto-resolution), **Tailscale Serve** (private Tailnet), and **Tailscale Funnel** (public HTTPS).
  - **Split-Plane Tunnel Isolation**: public tunnels automatically enforce API keys on `/v1/*`, `/e/*`, `/v1beta/*` and block `/api/admin/*`, `/api/auth/*`, `/mcp`, `/metrics`, and Dashboard UI (`403 REMOTE_ADMIN_DISABLED`) by default unless explicitly unlocked with TOTP 2FA.
  - **Per-Account Outbound Proxy Pools**: pure-Node HTTP, HTTPS, SOCKS5, and SOCKS5h (RFC 1928/1929 auth + remote DNS) fetch engine with round-robin pool rotation, AES-256-GCM encrypted storage inside account credentials, masked display, and live connectivity tester (`PATCH/POST /api/admin/connections/:id/proxy`).
- **Gateway, Multimodal & Core Capabilities**:
  - Universal API surfaces: OpenAI Chat, Anthropic Messages, OpenAI Responses, Google Gemini (default & custom `/e/:slug/v1beta/models/*`), **Embeddings** (`/v1/embeddings`), **Image Generations** (`/v1/images/generations`), **Audio TTS** (`/v1/audio/speech`), and **Audio STT** (`/v1/audio/transcriptions`, 25 MB multipart).
  - Built-in Provider Catalog (`providers/builtin`): 110+ providers including WorkBuddy, Inferway, **Adaption Labs** (`adaption` / `adaptionlabs.ai`), **vLLM-SR (System Duo)** (`vllm-sr` / `app.vllm-sr.ai`), **AMD TokenLab** (`amd-tokenlab` / `notebooks.amd.com/tokenlab`), OpenAI, Anthropic, Gemini, GLM, MiniMax, Kimi, OpenCode, Kiro, Claude Code, Codex, GitHub Copilot, Ollama/vLLM, media & search providers, accurate `source: 'builtin'` tagging across all compiled presets, live `/v1/models` discovery on both OpenAI- and Anthropic-compatible adapters (exposed via `/api/admin/providers` `discoveredModels`), built-in balance/quota `fetchQuota()` sync for WorkBuddy, OpenRouter, DeepSeek, Kimi/Moonshot, and SiliconFlow, and admin-guarded **Provider Hide/Delete & Restore** (`DELETE /api/admin/providers/:id`, `POST /api/admin/providers/bulk-hide`, `POST /api/admin/providers/:id/restore`, `POST /api/admin/providers/restore-all`) that filters hidden providers out of `/api/admin/providers`, `/api/admin/overview`, `/v1/models`, and MCP `omni_list_providers`.
  - Routing, Model Health & Resilience: multi-account pools, Zod-validated combos, L0/L1/L2 failover with Stream Continuation Engine & atomic tool-call buffering, per-account×model circuit breakers, **SQLite-persisted provider model discovery (`provider_models`) & per-account model health/isolation (`connection_model_health`)** so hard failures (`404`/`403`/`401`/unsupported model) auto-disable only that `(connection, model)` pair without impacting other accounts, other models, or combo chains, restart-safe hard/soft atomic budget reservation (`account`, `account_model`, `provider_each`, `provider`, `model`, `apikey`, `endpoint`, `global`), **Smart Request Rate Pacer & FIFO Queue (`packages/core/src/budget/request-pacer.ts`)** with dispatch-time RPM/RPS/custom-interval accounting, Smooth Pacing (even request spacing to prevent free-tier burst 429s), Concurrency Queue gating, `Failover First → Queue & Wait (45s)` / `Queue` / `Reject 429` overflow policies, `AbortSignal` cleanup, `request.queued` SSE telemetry, and automatic upstream `Retry-After` / `x-ratelimit-remaining-requests` pause sync across all Chat & Media surfaces, **automatic `x-ratelimit-*` / `anthropic-ratelimit-*` response header quota sniffer**, **smart daily-exhausted detection** (marks quota-exhausted accounts capped until their next reset while leaving transient RPM limits on short cooldown), **manual per-account external usage sync** (`POST /api/admin/connections/:id/usage-sync` with restart-safe SQLite offsets that auto-expire on window reset), learned 429 quota inference (`inferred-5h`) + projected exhaustion countdowns, manual window resets, pause/resume, and Global Emergency Freeze (`503`).
  - Self-Update Engine (`apps/gateway/src/updater.ts`) with token-free `git ls-remote` zero-API-quota update checks, Docker `/releases/latest` web-redirect fallback, `x-ratelimit-reset` cooldown backoff, atomic SQLite `VACUUM INTO` pre-update backups & automatic rollback, plus Portable Passphrase-Encrypted Export/Import (`omni-p1:...`).
  - Developer CLI (`apps/cli`): `omni configure <claude-code|codex|workbuddy|cursor|cline>` (`.bak`-backed), `omni tunnel`, `omni export/import`, `omni update`, `omni create/test provider`, `omni health`.
- **Dashboard Command Center (`apps/dashboard`)**:
  - **AuthGate & Shell**: Apex Bypass brand mark (`OmniBrandMark.tsx`) + adaptive SVG favicon, First-run Setup Wizard & 2FA-capable Login Screen, sidebar user badge + Sign out, Light/Dark/System theme toggle, `FROZEN` pill, live SSE pause/resume, `⌘K` command palette, `UpdateBeacon`, and mobile drawer.
  - **Overview**: Flat 24h KPI cards, **Linear Precision Optical Flow Traffic River** (`TrafficRiver.tsx` — Retina vector SVG cubic-bezier waveguides with `animateMotion` photon pulses, rotating brushed-metal conic core featuring `OmniBrandMark`, hover route isolation, amber failover deflection arc, and compact live routing log strip), Account Quota Rings with projected exhaustion countdowns & `Inferred` badges, Recent Requests + Attempt Waterfall + Playground Replay, and Token Limits summary.
  - **Providers & Plugins (`ProvidersView.tsx`, `ProviderCard.tsx`, `ProviderAccountDrawer.tsx`, `ProviderModelsPanel.tsx`, `ProviderRateLimitsPanel.tsx`, `ConnectedAccountCard.tsx`)**: Two-mode URL-persisted workspace — **`My Providers`** (default: shows only connected providers & custom plugins, cross-view Catalog search matches, Quick Start empty state, `Needs attention` filter, and `Test all accounts`) and **`Catalog`** (`?view=catalog`: 110+ providers filterable by `Free`/`Cheap`/`Subscription`/`Cloud`/`Self-Hosted`/`Media & Search`/`Custom`, capped 18-item **`Show more`**, **Grid | Compact List** density toggle, **Bulk remove** multi-select, inline 2-step Remove/Delete on catalog items, and **`Removed (N)`** Restore modal) — plus `deslop-ui` audited flat Provider Cards with exception-only badges (`Custom`, `degraded`, `model issues`), smart degraded/issue-first sorting, URL-persisted slide-over drawer (`?provider=...&drawerTab=accounts|models|limits`) with three tabs — **`Accounts`** (inline Add Account form, search for 6+ accounts, inline per-account Quota Progress Bar + live Balance/Header limits + live `N queued` badge, inline `Sync external usage` (`Used`/`Remaining`/`Mark exhausted`/`Reset`), Pause/Resume, inline Priority, Quota Sync, encrypted Proxy pool editor/tester, 2-step Remove), **`Models`** (`Fetch models`, bounded-concurrency `Check all` with live progress & `Stop`, 4-state rows for Alive / Amber Account Issue / Crossed-out Dead / Untested, expandable per-account diagnostics & enable/disable toggles, capped list with `Show more`), and **`Rate limits`** (one-click free-tier presets `10/20/25/60 RPM`, `1 RPS`, `1 req / 3s`, `2 Concurrent`, RPM/RPS/Min-gap/Concurrency inputs, Smooth Pacing + `Failover → Queue (45s)` defaults, pooled multi-account RPM preview, and live queued counters) — plus drawer footer **Delete / Remove Provider** with `409` impact guard for connected accounts & affected combos, 12-emblem procedural SVG engine, Import/Export modal, and YAML hot-load.
  - **Routes & Combos / Endpoints & Keys / Token Limits / Translator IR**: **Live Token-Stream Waterfall & L2 Crossfader** pipeline (`RouteFlowBuilder.tsx` — DPR-scaled Canvas 2D studio equalizers with peak-hold caps, dual-lane SSE token-stream ribbons, Burst cadence toggle, and spring-animated L2 continuation crossfader) + dry-run simulator, searchable `ModelCombobox` dropdowns (`ModelCombobox.tsx`) backed by merged static + live-discovered models across Combo tiers, Dry-Run, and Endpoint default model/combo pickers, OpenAI/Anthropic/Dual endpoints + **Local | Tunnel HTTPS** snippet switcher, Hard Token & Request Rate Limits studio (`BudgetsView.tsx` with RPM/RPS/10s/Custom-Interval windows, Smooth Pacing & Queue Wait controls, live queued telemetry, and Auto-Failover Pool Order strips), and 4-format Translator IR workbench.
  - **Multimodal Playground Studio (`PlaygroundView.tsx`, `MultimodalStudioPanel.tsx`)**: **Chat & Vision** (up to 4 image attachments across OpenAI/Anthropic/Responses/Gemini, with merged static + live-fetched model chips), **Images** (inline preview & save), **Embeddings** (dimensions + cosine similarity), **Audio** (inline TTS `<audio>` player + STT upload), plus Pre-Flight dry-run, Raw Wire, and cURL tabs.
  - **Settings & Ops (`SettingsView.tsx`, `TunnelPanel.tsx`, `SecurityCenterPanel.tsx`)**: Remote Access & Safe Tunnels (Cloudflare + Tailscale), Security & Zero-Bypass Policy (Split-Plane, Allowed Hosts, TOTP 2FA enrollment, active sessions revoke, live Audit Log), System Updates, Portable Export/Import, RBAC users, Alert Webhooks, Cache meter, MCP Ping, and `/metrics` preview.

## 7. Project Roadmap

### Phase 1 — Near-Term Polish & Privacy (`v0.3.x`)
- **Adaptive Rate-Limit Auto-Learning & SSE Queue Keepalives**: Auto-tune per-provider RPM/RPS pacing from upstream `x-ratelimit-limit-requests` headers and emit optional SSE comment heartbeats (`: queued`) during long streaming queue waits.
- **Pre-Upstream PII & Secret Redaction Middleware (`@omni/middleware`)**: Per-endpoint opt-in scanner that masks leaked API keys, JWTs, private keys, emails, and PII before prompts/tool outputs reach third-party providers.
- **Unified Web Search & Fetch Surfaces**: Route `/v1/search` (Tavily, Brave, Serper, Exa, SearXNG) and SSRF-guarded `/v1/web/fetch` (clean Markdown extraction) through multi-account failover pools, budgets, and the `/mcp` bridge.
- **Headroom External Compression Hook**: Optional fail-open Headroom `/v1/compress` hook in `@omni/middleware`.
- **Scheduled Background Model Health Sweeps & Drawer Bulk Actions**: Optional periodic health re-checks for dead/partial models, batch account pause/resume, drag-to-reorder failover priority, custom provider pinning/folders in `My Providers`, and inline OAuth device/browser polling inside `ProviderAccountDrawer`.
- **Dashboard-Wide `deslop-ui` Polish Pass**: Extend the flat zero-slop & studio-motion audit from Providers & Plugins, Traffic River, and Live Fallback Pipeline to the remaining Endpoints, Token Limits, Playground, and Settings views.
- **CI & Automated Release Pipeline**: GitHub Actions workflows for PR typecheck/test/build verification and tagged GitHub Release + multi-arch Docker image publishing.

### Phase 2 — Advanced Routing & Observability (`v0.4`)
- **Visual Auto-Router & Model-Equivalence Family Manager**: Dashboard UI to configure `fast`, `balanced`, `reasoning`, and `vision` tier targets for `model: "auto"` plus reusable model alias families.
- **Shadow / A-B Traffic Evaluation**: Mirror a configurable percentage of requests to a secondary model/combo for side-by-side latency and quality comparison.
- **OpenTelemetry & Rich Alert Rules**: OTel trace spans per routing attempt and live test/rule builders for Discord, Telegram, and custom HTTP webhooks (including model-unavailable alerts).

### Phase 3 — Scale & Ecosystem (`v1.0`)
- **Scheduled Cloud Backup Sync**: Automated encrypted snapshot sync (S3 / Git / WebDAV) built on the portable `omni-p1` envelope.
- **Optional Multi-Node Adapters**: Opt-in Postgres/Redis state adapters for horizontally scaled clusters while keeping single-node SQLite zero-dependency by default.
- **Opt-In WebCookie Plugin Pack**: Strictly external plugin pack outside the lightweight core for browser-session providers.
