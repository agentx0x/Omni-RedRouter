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
