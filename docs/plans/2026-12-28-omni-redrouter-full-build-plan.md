# Omni-RedRouter — Full Build & Architecture Plan

> **Status:** Planning only — **no source code has been written yet.** Review this plan first; once approved, we execute Milestone 1 task-by-task using `subagent-driven-development` or `executing-plans`.
> **Companion Design Spec:** [docs/DESIGN.md](file:///d:/AI/Tools-apps/Omni-RedRouter/docs/DESIGN.md)

**Goal:** Build **Omni-RedRouter**, a lightweight, self-hosted, modular multi-account AI gateway that delivers **100% feature and provider parity with 9Router** (chat, OAuth, free tiers, self-hosted, media, search/fetch, token savers, CLI auto-setup, tunnels, proxy pools), ships **WorkBuddy** and **Inferway** as first-class modules in **Build 1**, adds **hard token-limit reservation + mid-stream failover continuation**, and pairs it with a **one-glance animated shadcn/ui dashboard** that runs smoothly on a tiny 512MB–1GB RAM server.

**Architecture:** Single-process **Hono** HTTP/SSE gateway (Node 22 LTS / Bun compatible) serving a pre-built static **React 19 + Vite + shadcn/ui + Tailwind v4 + Motion** dashboard on one port (`20128`). All upstream protocols translate through a **hub-and-spoke Internal Representation (IR)** so every provider module works automatically with OpenAI, Anthropic, Responses, and Gemini clients. All providers — built-in and user-added — run through the same **3-level Plugin SDK** (`YAML` → `Extend Base Adapter` → `Full TS Module`) with hot reload and Zod-driven UI forms.

**Tech Stack:** TypeScript 5.8 (strict), pnpm workspaces + Turborepo, Hono + `@hono/node-server` + `undici`, Zod + `@hono/zod-openapi`, Drizzle ORM + `better-sqlite3` (WAL mode; optional Postgres/Redis), `croner`, `pino`, React 19, Vite 6, Tailwind CSS v4, shadcn/ui (Radix), Motion (`motion/react`), Animate UI / Magic UI / Motion Primitives, TanStack Router/Query/Table, shadcn Charts (Recharts), visx + d3-sankey, React Flow (xyflow), dnd-kit, NumberFlow, cmdk, Sonner, Vaul, Vitest + Playwright.

## Global Constraints

- **Single port, single process by default:** Dashboard + Admin API + Proxy Surfaces all run on `PORT=20128` with zero mandatory external services (no Docker Compose, no Redis, no Postgres required for default use).
- **Lightweight memory ceiling:** Idle gateway RSS `≤ 95 MB`; under 25 concurrent SSE streams `≤ 220 MB`; zero Chromium/Playwright loaded unless the user explicitly enables optional WebCookie provider modules.
- **Hard limit guarantee:** Any budget with `mode: "hard"` MUST reserve estimated tokens atomically before dispatch and clamp `maxOutputTokens` so committed usage never exceeds the configured window limit.
- **Zero-code-change extensibility:** Dropping a valid `.provider.yaml` or `.ts` module into `plugins/` (or `~/.omni/plugins/`) makes it live in routing and dashboard forms without editing core files or rebuilding.
- **Security by default:** First-run setup wizard (no hardcoded default password), AES-256-GCM encrypted credentials at rest, hashed API keys shown once, mandatory Bearer key on `/v1/*` whenever bound to non-localhost.
- **No silent cloud fallback for self-hosted providers:** Missing `baseUrl` on self-hosted modules fails fast with a configuration error.
- **Test-first core:** Every core engine (IR translator, router, budget reservation, circuit breaker, continuation, plugin loader, WorkBuddy & Inferway modules) has automated Vitest unit + mock-upstream integration tests before moving to the next task.

---

## 1. Complete 9Router Parity + Omni-RedRouter Upgrade Matrix

Every function and provider category present in 9Router (`decolua/9router`) is mapped below so nothing is missed, alongside where Omni-RedRouter improves on it.

### 1.1 API Surfaces & Functions

| Category | 9Router Function | Omni-RedRouter Plan | Build |
|---|---|---|---|
| **Chat / LLM** | `/v1/chat/completions`, `/v1/messages`, `/v1/messages/count_tokens`, `/v1/responses`, `/v1/responses/compact`, `/v1beta/models/*`, `/v1/models`, `/v1/models/info` | All supported via hub-and-spoke IR + **per-endpoint custom paths** `/e/{slug}/v1/...` | **Build 1** (Chat, Messages, Models, Count Tokens) / **Build 2** (Responses, Compact, Gemini v1beta) |
| **Multimodal & Media** | `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/speech`, `/v1/audio/transcriptions`, `/v1/audio/voices`, `/v1/videos/*` | Unified multi-account pools & budgets for Embeddings, Image, TTS, STT, Video | **Build 2** |
| **Web Search & Fetch** | `/v1/search`, `/v1/web/fetch` (SearXNG, Tavily, Brave, Exa, Firecrawl, Jina, Serper, Perplexity, etc.) | Modular search/fetch provider plugins with fallback chains | **Build 2** |
| **Token Savers** | RTK (tool-output compression), Headroom (`/v1/compress` hook), Caveman (terse output), Ponytail (minimal YAGNI code), bypass header | All 4 built as toggleable middleware plugins (per-endpoint + `X-Omni-Savers: off`), with live before/after token-saved diffs | **Build 1** (RTK core + Caveman/Ponytail presets) / **Build 2** (Headroom + custom regex/PII redaction) |
| **Multi-Account & Routing** | Round-robin, priority, combos, 3-tier fallback (Sub → Cheap → Free), thinking/thought-signature stores | All of 9Router + **8 strategies** (`priority`, `round-robin`, `weighted`, `least-used`, `quota-aware`, `fill-first`, `latency-aware`, `cost-optimized`), **model-equivalence families**, **sticky sessions**, **per-account×model circuit breakers**, **conditional edges**, **dry-run simulator** | **Build 1** (Core strategies, combos, sticky, breakers) / **Build 2** (Families, visual graph, dry-run) |
| **Quota & Token Limits** | Quota tracking, reset countdowns, usage by key, pricing estimates | **Atomic Budget Reservation Engine**: hard/soft modes, multi-window (RPM/TPM, rolling 5h, daily/weekly/monthly with TZ), `max_tokens` clamping, drain threshold (85%), upstream header/API quota sync, learned 429 quotas | **Build 1** (Reservation engine + header/API sync) / **Build 2** (Learned quotas + projections) |
| **Mid-Stream Resilience** | Pre-stream fallback, empty-response failover | **3-Level Protection:** L0 pre-dispatch skip/drain → L1 pre-first-byte retry with SSE keepalives → **L2 Stream Continuation Engine** (resume partial answer on next account in same SSE stream + atomic tool-call buffering) | **Build 1** (L0 + L1 + empty failover) / **Build 2** (L2 Stream Continuation) |
| **CLI Tool Auto-Setup** | Auto-config cards for Claude Code, Codex, Cursor, Cline, OpenCode, OpenClaw, Copilot, Roo, Kilo, Continue, Droid, DeepSeek TUI, Grok Build, Devin, etc. | One-click config generator + safe file writer (with automatic `.bak` backup) for all 20+ CLI tools **plus WorkBuddy desktop (`~/.workbuddy/models.json`)** | **Build 1** (Copy snippets + Claude/Codex/Cursor/Cline/WorkBuddy) / **Build 2** (Full 20+ one-click writers) |
| **Translator Debugger** | Live format translator playground (inspect & test OpenAI ↔ Claude ↔ Gemini payloads) | Built-in **IR & Translator Inspector** + **Playground** (chat, side-by-side compare, replay any logged request) | **Build 1** (Playground) / **Build 2** (Side-by-side + IR diff debugger) |
| **Outbound Proxy Pools** | Per-account HTTP/SOCKS proxy + edge relay deploys (Cloudflare/Deno/Vercel/Netlify) | Per-connection `proxyUrl` via `undici` ProxyAgent + Proxy Pool manager & relay templates | **Build 1** (Per-account proxy URL) / **Build 2** (Pools + edge deploy helpers) |
| **Remote Access / Tunnels** | Cloudflare Tunnel + Tailscale integration | Built-in status/control wrapper for `cloudflared` & `tailscale serve` (optional external binary; zero RAM when off) | **Build 2** |
| **Local MITM / MCP / Sync** | Local MITM proxy, MCP bridge, Cloud config sync, Auto-backup | Encrypted JSON/SQLite backup & restore in **Build 1**; optional S3/WebDAV/Git sync, MCP server bridge & local MITM helper in **Build 2/3** | **Build 1** (Encrypted backup) / **Build 2–3** (Sync, MCP, MITM) |

### 1.2 Full Provider Catalog (All 150+ 9Router Providers + WorkBuddy + Inferway)

Because our plugin system uses **Level 1 declarative YAML** for OpenAI/Anthropic/Gemini-compatible providers, shipping **all 95+ API-key & 20+ free-tier providers** costs only a single YAML preset pack (tens of KB total, lazy-loaded on demand — zero memory overhead for unused providers!).

| Tier / Category | Included in **Build 1 (First Build)** | Added in **Build 2 (Full Catalog Pack)** |
|---|---|---|
| **Priority Custom Modules (Requested)** | **1. WorkBuddy (`workbuddy` / `wb`)** — Tencent Cloud WorkBuddy / CodeBuddy (Intl + CN, OAuth + API key, billing quota sync, `11140`/`11128` handling)<br>**2. Inferway (`inferway` / `iw`)** — Dual OpenAI + Anthropic passthrough, dynamic `/models`, 1.5M/day free-tier UTC reset tracker + concurrency cap | — |
| **Core Cloud API Keys** | OpenAI, Anthropic, Google Gemini (AI Studio), Vertex AI (+ Vertex Partner), OpenRouter, DeepSeek, Groq, xAI, Mistral, GLM (`glm` & `glm-cn`), MiniMax (`minimax` & `minimax-cn`), Kimi (Moonshot), Perplexity, Together, Fireworks, Cerebras, Cohere, NVIDIA NIM, SiliconFlow, Nebius, Chutes, Hyperbolic, Alibaba/Qwen (`alicode`, `alicode-intl`, `qwencloud`), Azure OpenAI, AWS Bedrock, Volcengine Ark, Tencent Hunyuan, Cloudflare AI, Vercel AI Gateway, Venice, SambaNova, HuggingFace | Full remaining 9Router YAML preset pack (60+ long-tail compatible providers: Agnes, Atria, Baidu Qianfan, Blackbox, BytePlus, Dahl, DeepRelay, Featherless, Kilo Gateway, LLM7, Morph, Nous, SenseNova, Synthetic, TokenHarbor, TokenRouter, Xiaomi MiMo, etc.) + Custom OpenAI/Anthropic/Gemini wizard |
| **Free & Self-Hosted** | **Inferway Free**, Kiro AI, OpenCode Free / Zen / Go, Ollama Local, Self-Hosted OpenAI-compatible (vLLM, llama.cpp, LM Studio) | Ollama Cloud, Self-Hosted STT (whisper.cpp/faster-whisper), Self-Hosted TTS (Kokoro/openedai-speech), Self-Hosted Embedding (llama-server/vLLM/Infinity), Kimchi, MiMo Free |
| **OAuth / Subscription Modules** | **WorkBuddy / CodeBuddy (`codebuddy-intl`, `codebuddy-cn`)**, Claude Code (`cc`), OpenAI Codex (`cx`), GitHub Copilot (`gh`), Antigravity (`ag`), GLM OAuth, Kimi OAuth | Cursor IDE, MiniMax Code (CN/Global), Windsurf, Trae, Qoder (Intl/CN), Zed, Kilo Code, Cline / ClinePass, Grok CLI, Google AI Ultra, ChatGPT Plan, Muse, OpenDesign, Xiaomi MiMo OAuth |
| **Media & Search Providers** | — | **Image:** OpenAI, Gemini, Flux/BFL, Stability, Fal.ai, ComfyUI, SD WebUI, Recraft, Runway, NanoBanana, Topaz<br>**TTS/STT:** ElevenLabs, Deepgram, AssemblyAI, Edge TTS, Fish Audio, Cartesia, Google TTS, AWS Polly, PlayHT, Inworld<br>**Embeddings:** OpenAI, Gemini, Voyage, Jina, Mistral<br>**Video:** Vertex, OpenRouter, Inferway (MiniMax H3 / HappyWan)<br>**Search/Fetch:** SearXNG, Tavily, Brave, Exa, Firecrawl, Jina Reader, Serper, Linkup, You.com, Desearch |
| **WebCookie Providers (Opt-In Add-On)** | — | Separate optional plugin pack (`@omni/plugin-webcookie`) for ChatGPT Web, DeepSeek Web, Gemini Web, Grok Web, Perplexity Web, Muse Web — **kept out of the core image** so the lightweight server never bundles Chromium |

---

## 2. First-Build Deep Dive: WorkBuddy & Inferway Modules

Both modules ship natively in **Build 1** under `providers/workbuddy/` and `providers/inferway/` using `@omni/provider-sdk`, serving as the reference implementations for Level 3 (custom OAuth + quota API + custom headers) and Level 2 (dual-transport passthrough + daily free-tier tracking).

### 2.1 WorkBuddy Module (`providers/workbuddy/`)

Supports both **WorkBuddy / CodeBuddy International** (`www.codebuddy.ai` / `workbuddy.ai`) and **WorkBuddy / CodeBuddy CN** (`copilot.tencent.com`) via a region selector on the connection form — plus a **Client Auto-Configurator** to connect the WorkBuddy desktop app back to Omni-RedRouter (`~/.workbuddy/models.json`).

- **Module ID & Aliases:** `workbuddy` (aliases: `wb`, `cbai`, `cbcn`; regions: `intl` | `cn` | `custom`).
- **Auth Modes (Dual Auth):**
  1. **OAuth Device/Polling Flow:** Interactive browser login via `/v2/plugin/auth/state` → poll `/v2/plugin/auth/token` → automatic background refresh via `/v2/plugin/auth/token/refresh`.
  2. **Session JSON / API Key Import:** Paste an API key or import an existing `workbuddy-<uid>.json` session token directly in the dashboard.
- **Wire Protocol & Channel Headers:**
  - OpenAI-compatible SSE chat completions (`/v2/chat/completions`, `forceStream: true`), unified `reasoning_effort` thinking format across Tencent Hunyuan, DeepSeek, GLM, MiniMax, and Kimi models.
  - Injects required channel identity headers (`User-Agent`, `X-Product: SaaS`, `X-IDE-Type`, `X-IDE-Name`, `x-requested-with: XMLHttpRequest`, `x-codebuddy-request: 1`) plus per-request/conversation correlation IDs so upstream never rejects with `11128`.
- **Live Quota Sync:**
  - Polls `/v2/billing/meter/get-user-resource` (`data.Response.Data.Accounts[]`) to populate exact remaining credits, bonus/recurring buckets, and reset dates into the Budget Engine & Quota Rings.
- **Specialized Error Classifier:**
  - `11140` (risk-control restriction on generation) → classifies as `quota_exhausted` / `account_restricted`, places account into exponential block backoff (with a distinct dashboard badge so you know auth is fine but generation is throttled), and immediately fails over to another WorkBuddy account or fallback provider.
  - `11128` (channel/header rejection) → logs diagnostic warning, refreshes channel metadata, fails over cleanly.
- **Catalog:** Ships offline static catalog (Hunyuan, DeepSeek, GLM, MiniMax, Kimi) + live product-config refresh on connection test and scheduled sync.

### 2.2 Inferway Module (`providers/inferway/`)

- **Module ID & Aliases:** `inferway` (alias: `iw`).
- **Auth Mode:** API Key (`inferway_live_...`), validated on save against `GET /v1/models`.
- **Dual-Format Zero-Translation Passthrough:**
  - Exposes **two native transports**:
    - OpenAI: `https://api.inferway.ai/v1/chat/completions`
    - Anthropic: `https://api.inferway.ai/v1/messages`
  - When a client hits Omni-RedRouter via `/v1/messages` (e.g., Claude Code), the Inferway module routes directly to Inferway's Anthropic endpoint with minimal IR rewriting, preserving prompt caching, tool calling, and structured outputs. OpenAI clients route directly to `/v1/chat/completions`.
- **Dynamic Model Discovery & Pricing:**
  - Auto-fetches `https://api.inferway.ai/v1/models` (cached with 1h TTL + manual refresh button) so newly added free/open-weight models (Qwen, DeepSeek, MiMo, MiniMax, etc.) appear immediately without updating code.
  - Supports 500k–1M+ context windows and 65k–131k output caps.
- **Free Daily Allowance & Concurrency Guard:**
  - Ships default budget preset: **1,500,000 token-equivalents / day** resetting at **`00:00 UTC`** (user-editable per account, plus optional "Stop before touching paid wallet" toggle in hard mode!).
  - Built-in **per-account concurrency semaphore** (default `15` in-flight requests for free accounts, configurable) so burst requests queue briefly or spill over to another Inferway account instead of hitting 60s queue timeouts or 429s.
- **Multi-Account Pooling:** Combine multiple Inferway accounts with `quota-aware` or `fill-first` strategy to multiply daily free allowances seamlessly.

---

## 3. One-Glance "Command Center" Dashboard Design

Your goal: **open the dashboard and see ALL usage, quotas, active traffic, limits, cost/savings, and account health in one glance — smooth, interactive, and alive.**

### 3.1 Single-Glance Overview Layout (Zero-Scroll Above the Fold on 1440×900)

```
┌─Rail─┬──────────────────────────────────────────────────────────────────────────────────┐
│ ◉ OR │ [Glass Topbar]  ● 14 req/s · 4 streams · 99.8% OK · Next reset: 48m   [Live][⌘K] │
├──────┼──────────────────────────────────────────────────────────────────────────────────┤
│ ⌂    │ ┌─KPI 1────────────┐ ┌─KPI 2────────────┐ ┌─KPI 3────────────┐ ┌─KPI 4─────────┐ │
│ ⚡   │ │ TOKENS (24H)     │ │ EST. SAVED       │ │ AVG TTFT / OK    │ │ FAILOVERS     │ │
│ ⇄    │ │ 18.4M  ▲12%      │ │ $46.20  ($0 paid)│ │ 340ms · 99.8%    │ │ 7 seamless    │ │
│ ⬡    │ │ ▁▂▃▅▆▅▇ (spark)  │ │ RTK: -31% saved  │ │ 0 dropped tasks  │ │ 2 mid-stream  │ │
│ ⚿    │ └──────────────────┘ └──────────────────┘ └──────────────────┘ └───────────────┘ │
│ ▤    │                                                                                  │
│ ◔    │ ┌─TRAFFIC RIVER / ROUTING BEAMS (60%)──────┐ ┌─ACCOUNT QUOTA RINGS (40%)───────┐ │
│ ▶    │ │  Claude Code ═╗         ╔═ WorkBuddy #1  │ │ [◔] WorkBuddy #1  72%  ⏱ 1h12m │ │
│ ⧉    │ │  Cursor      ═╬═ coding ╬═ Inferway  #1  │ │ [◑] Inferway #1   48%  ⏱ 3h18m │ │
│ ⚙    │ │  WorkBuddy   ═╝  combo  ╚═ GLM-5.1   #1  │ │ [◕] GLM #1        88%  ▨ DRAIN │ │
│      │ │  • live animated particles per request   │ │ [◔] Claude #1     21%  ⏱ 4h05m │ │
│      │ │  • red flash jump on failover            │ │ [●] Kiro Free     12%  ⏱ 18d   │ │
│      │ └──────────────────────────────────────────┘ │ [+ Add Account]  [All 12 →]     │ │
│      │                                              └─────────────────────────────────┘ │
│      │ ┌─LIVE REQUEST STREAM (55%)────────────────┐ ┌─BUDGETS & HEALTH ALERTS (45%)───┐ │
│      │ │ 20:41 ● streaming  wb/glm-5   1.4k tok   │ │ Global Daily USD   [████░░] 42% │ │
│      │ │ 20:40 ⇄ failover   iw→wb      4.2k tok   │ │ Key: cursor-dev    [██████] 79% │ │
│      │ │ 20:39 ✓ 200 OK     iw/qwen4   8.1k tok   │ │ ● Inferway #2: 14/15 concurrent │ │
│      │ │ (click row → slide-over Attempt Waterfall)│ │ ▲ Codex #1: OAuth expires 2h  │ │
│      │ └──────────────────────────────────────────┘ └─────────────────────────────────┘ │
└──────┴──────────────────────────────────────────────────────────────────────────────────┘
```

### 3.2 Visual & Motion System (shadcn/ui Core + Rich Motion Layers)

- **Foundation (90% of UI):** `shadcn/ui` (Radix primitives) + **Tailwind CSS v4** with OKLCH design tokens (`#09090b` zinc canvas, elevated `#111114` cards, subtle `1px` borders, **Omni Red** `#ef4444` / `oklch(0.63 0.24 25)` accent, emerald healthy, amber drain/warning).
- **Motion & Alive Layer (10% surgical additions):**
  - **Motion (`motion/react`):** Critically damped springs (`bounce: 0, duration: 0.35s`) for cards, drawers, and `layoutId` shared morphs (e.g., top failover pill expanding into a trace card; clicking any widget enters Focus Mode).
  - **NumberFlow / Magic UI Number Ticker:** Smooth rolling digits for live token counts, savings, requests/sec, and quota reset countdowns.
  - **Magic UI Animated Beam + visx/d3-sankey Canvas:** Powers the Traffic River (switching cleanly to a compact Routing Beams mode on smaller screens). Particles move along real active routes and jump lanes on failover.
  - **Animate UI & Motion Primitives:** Animated tabs, status badges, press-responsive buttons (`scale(0.97)` on `:active`), and materializing cards when a new plugin hot-loads.
  - **React Flow (xyflow):** Visual drag-and-drop Combo/Fallback Route Builder with animated flowing edges and a glowing **Dry-Run** simulator token.
  - **dnd-kit + react-grid-layout + react-resizable-panels:** Drag-to-reorder account failover priority, customizable Overview bento layout (with *Ops*, *Cost*, and *Minimal* presets), and resizable list/detail inspectors.
- **Strict Speed & Calm Guardrails:**
  - Zero animation on keyboard shortcuts (`⌘K`, `j/k`, `g+key`).
  - SSE events batched at max 1 frame update per `requestAnimationFrame` (capped at 10–15 Hz for charts).
  - All ambient animations pause automatically when the browser tab is hidden or when the user toggles **Pause Live**.
  - Full `prefers-reduced-motion` support and lazy-loaded route bundles (Overview initial JS target `< 180 KB` gzipped).

---

## 4. Lightweight Server & Deployment Plan

9Router's biggest pain point on cheap servers is **Next.js build RAM** (requiring a 2GB swap file just to run `npm run build`) and heavy runtime memory (~350–600MB idle, or >1GB with browser automation). Omni-RedRouter is engineered specifically to run on **the smallest, cheapest VPS or a local laptop/Raspberry Pi**.

### 4.1 Why It's Lightweight by Design

| Bottleneck in 9Router | Omni-RedRouter Lightweight Solution | Savings |
|---|---|---|
| Next.js full-stack SSR server + build step | **Hono + `@hono/node-server`** serving pre-built static Vite SPA (gzip/brotli). Build runs in CI/Docker multi-stage — server never compiles UI. | **~70% less RAM**, instant startup (< 400ms) |
| All 150+ providers eagerly imported at boot | **Lazy manifest index:** only tiny JSON metadata loads at startup; provider modules dynamically `import()` only when an account of that provider is enabled. | **~40–80 MB RAM saved** |
| Unbounded logs & analytics tables | **SQLite in WAL mode** (`synchronous=NORMAL`, `mmap_size=64MB`) + 1-minute usage rollup buckets + automatic retention pruner (e.g., raw bodies 24h, request logs 14d, buckets forever). | Disk stays **< 100 MB/year** |
| Heavy browser automation bundled in core | **Zero Chromium in core.** WebCookie providers live in an optional sidecar/plugin pack installed only if you opt in. | Docker image **~95 MB** vs 1GB+ |
| High-frequency DB writes per streaming chunk | In-memory atomic counters + ring-buffer live feed; batched SQLite flush every 2 seconds (and immediate write on request finish). | Handles **200+ req/s on 1 vCPU** |

### 4.2 Server Sizing Tiers

| Tier | Hardware / Cost | Expected Load | Configuration |
|---|---|---|---|
| **Tier 0: Local Dev / Mini-PC / Pi 4** | Your laptop or Raspberry Pi (`256 MB` RAM free) | 1–3 coding agents (5–20 concurrent streams) | `npx omni-redrouter` or native binary; SQLite local |
| **Tier 1: Ultra-Light VPS (Recommended)** | **1 vCPU / 512 MB–1 GB RAM / 10 GB SSD** (Hetzner CX22 €3.79, DigitalOcean \$4–\$6, Vultr \$5, Oracle Always Free ARM, Fly.io `shared-cpu-1x` 512MB) | Personal 24/7 gateway + multiple devices (up to ~60 concurrent SSE streams) | Single Docker container (`NODE_OPTIONS=--max-old-space-size=384`) + Caddy or Cloudflare Tunnel |
| **Tier 2: Small Team VPS** | **2 vCPU / 2 GB RAM / 25 GB SSD** (\$10–\$12/mo) | 5–20 users, heavy logging + Playground + RTK compression | Docker + SQLite WAL + automated daily encrypted backup to R2/S3 |
| **Tier 3: HA / Multi-Instance** | 2+ nodes (1–2 GB each) + managed Postgres + Redis | High-availability / team SLA | Swap DB driver to Postgres & budget locks to Redis Lua (same code, env-flag switch) |

### 4.3 Production Hardening & Reverse Proxy Rules

- **SSE-Safe Reverse Proxy (Caddy / Nginx):** Disable response buffering (`flush_interval -1` in Caddy; `proxy_buffering off; proxy_cache off;` in Nginx), `proxy_read_timeout 600s`, HTTP/2 enabled.
- **Zero-Port-Exposure Option:** Pair with **Cloudflare Tunnel (`cloudflared`)** or **Tailscale** so port `20128` binds strictly to `127.0.0.1` and is never exposed to the public internet.
- **Docker Footprint:** Multi-stage `node:22-alpine` (or `oven/bun:1-alpine`), non-root user, read-only root FS except `/data`, built-in `HEALTHCHECK` hitting `/api/health`.

---

## 5. Monorepo File Structure

```
omni-redrouter/
├── package.json                      # pnpm workspaces root scripts
├── pnpm-workspace.yaml
├── turbo.json
├── Dockerfile                        # Multi-stage alpine (~95 MB)
├── docker-compose.yml                # Default SQLite + optional Postgres/Redis profile
├── packages/
│   ├── core/                         # Pure TypeScript domain engines (no HTTP framework lock-in)
│   │   └── src/
│   │       ├── ir/                   # types.ts, sanitizer.ts, tokenizer.ts
│   │       ├── router/               # plan-builder.ts, strategies.ts, session-affinity.ts, circuit-breaker.ts, error-classifier.ts
│   │       ├── budget/               # budget-engine.ts, windows.ts, lock-memory.ts, lock-redis.ts, pricing.ts
│   │       ├── executor/             # executor.ts, stream-journal.ts, continuation.ts, tool-buffer.ts
│   │       ├── plugins/              # registry.ts, loader.ts, watcher.ts, yaml-compiler.ts
│   │       └── events/               # event-bus.ts (live traffic + quota ticks → SSE)
│   ├── provider-sdk/                 # Public SDK for built-in & third-party modules
│   │   └── src/
│   │       ├── define-provider.ts    # defineProvider(), Zod manifest/auth schemas
│   │       ├── adapters/             # openai-compatible.ts, anthropic-compatible.ts, gemini-compatible.ts
│   │       ├── oauth/                # pkce.ts, device-poll.ts, token-refresher.ts
│   │       └── conformance/          # mock-upstream.ts, test-suite.ts
│   ├── surfaces/                     # Inbound wire-format decoders/encoders ↔ IR
│   │   └── src/
│   │       ├── openai-chat.ts        # /v1/chat/completions, /v1/models
│   │       ├── anthropic-messages.ts # /v1/messages, /v1/messages/count_tokens
│   │       ├── openai-responses.ts   # /v1/responses, /v1/responses/compact (Build 2)
│   │       ├── gemini-v1beta.ts      # /v1beta/models/* (Build 2)
│   │       └── media-search.ts       # embeddings, images, audio, video, search, fetch (Build 2)
│   ├── middleware/                   # Pre/post IR pipeline hooks
│   │   └── src/
│   │       ├── pipeline.ts
│   │       ├── rtk-compressor.ts     # Lossless tool_result filters (git, ls, tree, find, pytest, go-test, logs)
│   │       ├── prompt-presets.ts     # Caveman + Ponytail + custom system prompt injection
│   │       └── headroom.ts           # Optional external /v1/compress fail-open hook (Build 2)
│   ├── db/                           # Drizzle ORM schema + migrations + encrypted secret vault
│   │   └── src/
│   │       ├── schema.ts             # All 16 tables from §14
│   │       ├── crypto.ts             # AES-256-GCM credential vault + argon2id password + key hashing
│   │       ├── client.ts             # SQLite WAL + optional Postgres switch
│   │       └── repositories/         # connections, combos, endpoints, keys, budgets, logs, usage-buckets
│   └── ui/                           # Shared shadcn/ui primitives, OKLCH theme tokens, motion tokens
├── providers/                        # First-party provider plugins (all use @omni/provider-sdk)
│   ├── workbuddy/                    # ★ Build 1: Tencent WorkBuddy / CodeBuddy (Intl + CN, OAuth + API Key + Quota + 11140/11128)
│   ├── inferway/                     # ★ Build 1: Inferway (Dual OpenAI/Anthropic passthrough + 1.5M/day UTC + Concurrency guard)
│   ├── openai/
│   ├── anthropic/
│   ├── gemini/
│   ├── vertex/
│   ├── claude-code/                  # OAuth subscription module
│   ├── codex/                        # OAuth subscription module
│   ├── copilot/                      # OAuth subscription module
│   ├── kiro/                         # Free-tier module
│   ├── opencode/                     # Free no-auth auto-fetch module
│   ├── glm/                          # Dual OAuth/API key + Anthropic/OpenAI transports
│   ├── kimi/
│   ├── minimax/
│   ├── ollama-local/
│   ├── selfhosted/                   # OpenAI-compat / STT / TTS / Embedding (no cloud fallback)
│   └── presets/                      # Level 1 YAML presets (OpenRouter, DeepSeek, Groq, xAI, Mistral, Together, Fireworks, Cerebras, NVIDIA, SiliconFlow, Alibaba, etc. — 90+ presets)
├── apps/
│   ├── gateway/                      # Hono server: /v1/*, /e/:slug/v1/*, /api/admin/*, /api/stream (SSE), static UI
│   │   └── src/
│   │       ├── index.ts
│   │       ├── routes/               # proxy.ts, admin-*.ts, oauth-callback.ts, sse-events.ts, health.ts
│   │       └── jobs/                 # token-refresh.ts, quota-sync.ts, log-pruner.ts, backup.ts
│   ├── dashboard/                    # React 19 + Vite + shadcn/ui + Tailwind v4 SPA
│   │   └── src/
│   │       ├── routes/               # overview, live, endpoints, combos, providers, models, keys, budgets, analytics, playground, logs, plugins, tools, settings
│   │       ├── components/           # traffic-river, quota-ring, flight-board, failover-pill, attempt-waterfall, route-builder, schema-form
│   │       └── hooks/                # use-live-stream, use-api, use-hotkeys
│   └── cli/                          # `omni` CLI: start | create provider | test provider | configure <tool> | backup
└── plugins/                          # User drop-in hot-loaded directory (gitignored except README)
```

---

## 6. Phased Full Build Plan (Task-by-Task)

We organize the full build into **3 Milestones**. **Build 1 (Tasks 1–16)** delivers a complete, usable, production-ready Omni-RedRouter with WorkBuddy, Inferway, core 9Router providers, hard token limits, multi-account seamless failover, and the one-glance animated dashboard. **Build 2 (Tasks 17–24)** adds Stream Continuation (L2), the React Flow visual builder, the full 150+ provider/media/search catalog, and tunnels/proxy pools. **Build 3 (Tasks 25–27)** adds team scale and intelligence.

---

### Milestone 1 — Build 1: Core Engine, WorkBuddy & Inferway, One-Glance Dashboard

#### Task 1: Workspace, Tooling & Shared Config
- **Files:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `.gitignore`, `.env.example`, `packages/core/package.json`, `packages/provider-sdk/package.json`, `packages/surfaces/package.json`, `packages/middleware/package.json`, `packages/db/package.json`, `packages/ui/package.json`, `apps/gateway/package.json`, `apps/dashboard/package.json`, `apps/cli/package.json`.
- **Produces:** Working pnpm + Turborepo monorepo with strict TypeScript, Vitest workspace config, ESLint/Prettier.
- **Verification:** `pnpm install && pnpm typecheck && pnpm test` passes with zero errors.

#### Task 2: Database Schema, Encrypted Vault & Repositories (`packages/db`)
- **Files:** `packages/db/src/schema.ts`, `crypto.ts`, `client.ts`, `repositories/{connections,combos,endpoints,keys,budgets,logs,usage-buckets,settings}.ts`, `tests/db.test.ts`.
- **Produces:**
  - SQLite WAL initialization (`PRAGMA journal_mode=WAL; synchronous=NORMAL; foreign_keys=ON;`).
  - `encryptCredential(plain, masterKey)` / `decryptCredential(blob, masterKey)` (AES-256-GCM with random IV & auth tag).
  - `hashApiKey(raw)` / `verifyApiKey(raw, hash)` + `hashPassword` / `verifyPassword` (argon2id).
  - Typed CRUD repositories for all core tables.
- **Verification:** `pnpm --filter @omni/db test` verifies migrations, WAL mode, round-trip encryption, tamper detection, and repository queries.

#### Task 3: Unified IR Types, Tokenizer & Cross-Provider Sanitizer (`packages/core/src/ir`)
- **Files:** `packages/core/src/ir/{types,sanitizer,tokenizer}.ts`, `tests/ir.test.ts`.
- **Produces:**
  - `IRRequest`, `IREvent`, `ErrorClass`, `ProviderCapabilities`.
  - `estimateInputTokens(req, family)` using fast tokenizer + prefix cache + 5% safety buffer.
  - `sanitizeForProvider(req, targetCaps, idMap)`: strips foreign thinking signatures, normalizes tool-call IDs with bi-directional mapping, drops/maps unsupported params (`reasoning.effort` ↔ `budgetTokens`).
- **Verification:** `pnpm --filter @omni/core test ir` confirms signature stripping, tool-ID round-trip preservation, and token counting accuracy.

#### Task 4: Provider SDK & Base Adapters (`packages/provider-sdk`)
- **Files:** `packages/provider-sdk/src/{define-provider,adapters/openai-compatible,adapters/anthropic-compatible,adapters/gemini-compatible,oauth/device-poll,oauth/pkce,conformance/mock-upstream,conformance/test-suite}.ts`, `tests/sdk.test.ts`.
- **Produces:**
  - `defineProvider(spec)` with Zod validation for manifest, auth form schema, models, and quota defaults.
  - Reusable `openAICompatible()`, `anthropicCompatible()`, and `geminiCompatible()` adapters supporting streaming SSE, tool calls, vision, reasoning, usage extraction, rate-limit header parsing, and per-connection proxy URLs via `undici`.
  - `runProviderConformanceSuite(module, mockServer)` verifying streaming, tool calls, 429/401/500 classification, abort propagation, and usage accounting.
- **Verification:** `pnpm --filter @omni/provider-sdk test` passes conformance tests against the built-in mock upstream.

#### Task 5: Plugin Registry, YAML Compiler & Hot Watcher (`packages/core/src/plugins`)
- **Files:** `packages/core/src/plugins/{registry,yaml-compiler,loader,watcher}.ts`, `tests/plugins.test.ts`.
- **Produces:**
  - Level 1 YAML compiler (`*.provider.yaml` → `ProviderModule`).
  - Lazy manifest scanner (reads lightweight metadata at startup; loads full module on first use).
  - Versioned `PluginRegistry` with reference counting so hot-reloading a file in `plugins/` drains in-flight requests on v1 while new requests route to v2.
- **Verification:** `pnpm --filter @omni/core test plugins` verifies YAML compilation, invalid manifest rejection, and live hot-reload without dropping an active mock stream.

#### Task 6: Atomic Budget Reservation Engine (`packages/core/src/budget`)
- **Files:** `packages/core/src/budget/{windows,pricing,lock-memory,budget-engine}.ts`, `tests/budget.test.ts`.
- **Produces:**
  - Multi-scope (`account`, `provider`, `model`, `apiKey`, `endpoint`, `combo`, `global`) × multi-window (`rate` RPM/TPM, `rolling` e.g. 5h, `calendar` daily/weekly/monthly with IANA timezone & reset time, plus `concurrency` semaphore).
  - `reserve(scopes, estIn, estOut, mode)` → `{ granted, reservationId, clampedMaxOutputTokens, isDraining }`.
  - `commit(reservationId, actualUsage)` & `release(reservationId)`.
  - `syncUpstreamQuota(connectionId, snapshot)` for header/API quota reconciliation.
- **Verification:** `pnpm --filter @omni/core test budget` proves under 50 concurrent Promise calls that a hard token budget of 10,000 tokens is **never** exceeded by even 1 token, clamping works, and UTC/TZ calendar resets roll over cleanly.

#### Task 7: Routing Engine, Circuit Breakers & L0/L1 Executor (`packages/core/src/router`, `executor`)
- **Files:** `packages/core/src/router/{error-classifier,circuit-breaker,strategies,session-affinity,plan-builder}.ts`, `packages/core/src/executor/executor.ts`, `tests/router-executor.test.ts`.
- **Produces:**
  - Strategies: `priority`, `round-robin`, `weighted`, `least-used`, `quota-aware`, `fill-first`, `latency-aware`, `cost-optimized`.
  - Sticky session affinity with automatic migration when the pinned account drains or trips its breaker.
  - Per-`account × model` circuit breaker honoring `retry-after` and reset timestamps.
  - L0 (skip low-headroom/draining accounts) + L1 (transparent pre-first-byte retry + empty-response failover + SSE keepalive comments) + attempt journal emitting live events to `EventBus`.
- **Verification:** `pnpm --filter @omni/core test router` tests multi-account failover on 429, 500, auth error, hard-limit exhaustion, and sticky session preservation.

#### Task 8: Inbound Surfaces (`packages/surfaces`) & Token-Saver Middleware (`packages/middleware`)
- **Files:** `packages/surfaces/src/{openai-chat,anthropic-messages}.ts`, `packages/middleware/src/{pipeline,rtk-compressor,prompt-presets}.ts`, `tests/surfaces-middleware.test.ts`.
- **Produces:**
  - OpenAI `/v1/chat/completions`, `/v1/models` and Anthropic `/v1/messages`, `/v1/messages/count_tokens` bidirectional IR converters (streaming SSE + non-streaming + tools + thinking + vision).
  - RTK tool-output compressor (`git-status`, `git-diff`, `ls`, `tree`, `find`, `pytest`, `go-test`, `dedup-log`, fail-open safety if output isn't smaller).
  - Caveman (terse) & Ponytail (Lite/Full/Ultra) prompt presets + `X-Omni-Savers: off` bypass header.
- **Verification:** Cross-format round-trip tests (Anthropic client → OpenAI mock upstream; OpenAI client → Anthropic mock upstream) + RTK compression ratio & fail-open tests.

#### Task 9: ★ WorkBuddy Provider Module (`providers/workbuddy`)
- **Files:** `providers/workbuddy/{package.json,src/index.ts,src/catalog.ts,src/headers.ts,src/quota.ts,src/oauth.ts,src/client-config.ts,tests/workbuddy.test.ts}`.
- **Produces:**
  - Full Level 3 `ProviderModule` supporting `intl` (`codebuddy.ai` / `workbuddy.ai`) & `cn` (`copilot.tencent.com`), dual auth (OAuth device polling + API key / session JSON import), channel headers + request/conversation ID hook, `reasoning_effort` mapping, `/v2/billing/meter/get-user-resource` quota sync, `11140` risk-control backoff & `11128` classification, offline+live catalog.
  - Client snippet generator for `~/.workbuddy/models.json` (using full `/v1/chat/completions` URL).
- **Verification:** `pnpm --filter @omni/provider-workbuddy test` passes full SDK conformance suite + dedicated tests for `11140`, `11128`, billing payload parsing, and OAuth refresh.

#### Task 10: ★ Inferway Provider Module (`providers/inferway`)
- **Files:** `providers/inferway/{package.json,src/index.ts,src/models.ts,tests/inferway.test.ts}`.
- **Produces:**
  - Dual-transport `ProviderModule` (native OpenAI `/v1/chat/completions` AND native Anthropic `/v1/messages` passthrough), `inferway_live_...` API key validation, live `/v1/models` sync, default `1,500,000 tokens/day @ 00:00 UTC` budget preset with optional "Free Allowance Only" hard stop, and default `15` concurrent request guard.
- **Verification:** `pnpm --filter @omni/provider-inferway test` passes SDK conformance suite for both OpenAI & Anthropic transports, daily UTC reset behavior, and concurrency spillover across two Inferway accounts.

#### Task 11: Core First-Build Provider Pack (`providers/*`)
- **Files:**
  - Dedicated TS modules: `providers/{openai,anthropic,gemini,vertex,glm,kimi,minimax,claude-code,codex,copilot,kiro,opencode,ollama-local,selfhosted}/`.
  - Declarative Level 1 YAML presets: `providers/presets/{openrouter,deepseek,groq,xai,mistral,perplexity,together,fireworks,cerebras,cohere,nvidia,siliconflow,nebius,chutes,hyperbolic,alicode,alicode-intl,qwencloud,azure,bedrock,volcengine-ark,tencent,cloudflare-ai,vercel-ai-gateway,venice,sambanova,huggingface}.provider.yaml`.
- **Verification:** Automated test iterates every provider module & YAML preset through manifest validation + SDK conformance smoke test.

#### Task 12: Hono Gateway Server, Admin API, SSE Stream & Background Jobs (`apps/gateway`)
- **Files:** `apps/gateway/src/{index,server,auth-middleware}.ts`, `routes/{proxy,admin-overview,admin-providers,admin-connections,admin-combos,admin-endpoints,admin-keys,admin-budgets,admin-logs,admin-plugins,admin-tools,admin-backup,oauth,sse-events,health}.ts`, `jobs/{scheduler,token-refresh,quota-sync,usage-flusher,log-pruner}.ts`, `tests/gateway.e2e.test.ts`.
- **Produces:**
  - Single-port Hono server (`PORT=20128`) hosting `/v1/*`, `/e/:slug/v1/*`, `/api/admin/*` (Zod OpenAPI + Hono RPC types), `/api/admin/events` (SSE live traffic/quota/failover stream), `/api/health`, and static dashboard serving with Brotli/Gzip.
  - First-run onboarding password setup, argon2id session cookie auth, encrypted backup/restore endpoints.
- **Verification:** End-to-end test boots gateway against mock upstreams, creates 2 accounts (WorkBuddy + Inferway), configures a hard token limit + combo + endpoint + API key, streams chat requests through `/e/coding/v1/chat/completions`, verifies hard-limit failover and SSE live events.

#### Task 13: Dashboard Foundation, Theme & One-Glance Command Center (`apps/dashboard` Part 1)
- **Files:** `packages/ui/src/{tokens.css,motion.ts,components/*}`, `apps/dashboard/src/{main,router,layouts/app-shell}.tsx`, `hooks/use-live-stream.ts`, `routes/overview.tsx`, `components/{kpi-strip,routing-beams,quota-ring,live-mini-feed,failover-pill,budget-bars}.tsx`.
- **Produces:**
  - Dark-first OKLCH Omni Red theme + light/high-contrast toggle, collapsible rail sidebar, glass sticky topbar with live status capsule, `⌘K` command palette (zero animation).
  - **One-Glance Overview** showing KPI rolling tickers (Tokens, Saved \$, TTFT/Success, Failovers), animated live Routing Beams / Traffic River preview, live Account Quota Rings with reset countdowns & drain hatching, Live Mini Request Feed, and Budget/Alert bars — all above the fold, with `Pause Live` toggle and `prefers-reduced-motion`.
- **Verification:** `pnpm --filter @omni/dashboard build` succeeds, bundle size check `< 180 KB` gzipped initial chunk, Playwright smoke test verifies Overview renders with live SSE updates.

#### Task 14: Provider Store, Multi-Account Manager, Endpoints & API Keys UI (`apps/dashboard` Part 2)
- **Files:** `apps/dashboard/src/routes/{providers,provider-detail,endpoints,keys,budgets,plugins}.tsx`, `components/{schema-form,oauth-modal,account-card,endpoint-snippets,budget-matrix}.tsx`.
- **Produces:**
  - Provider Store (highlighting **WorkBuddy** & **Inferway** + all built-in + custom YAML wizard + "Reload Plugins" hot-reload UI with conformance status).
  - Auto-generated Zod credential forms, OAuth modal (PKCE & device-poll flows like WorkBuddy/Claude/Codex), drag-to-reorder priority (`dnd-kit`), one-click "Test Connection" & "Sync Quota".
  - Endpoints creator (slug, surfaces, default combo, RTK/Caveman/Ponytail toggles, copy-paste snippets for Claude Code, Codex, Cursor, Cline, **WorkBuddy**).
  - API Keys manager (scoped, hashed, shown once) & inline-editable **Budgets Matrix**.
- **Verification:** Playwright E2E flow: login → add Inferway & WorkBuddy accounts → create combo → create endpoint & key → verify snippet & budget matrix.

#### Task 15: Live Traffic Flight Board, Request Inspector, Playground & Analytics (`apps/dashboard` Part 3)
- **Files:** `apps/dashboard/src/routes/{live,combos,analytics,playground,logs,settings}.tsx`, `components/{flight-board,attempt-waterfall,token-saver-diff,usage-charts}.tsx`.
- **Produces:**
  - Virtualized Live Flight Board (`TanStack Table` + `AnimatePresence`) with slide-over **Request Inspector** (attempt waterfall, error classes, RTK before/after diff, raw payloads, "Replay in Playground").
  - Combos editor (ordered drag-and-drop list + YAML view), Analytics (usage by provider/model/key/endpoint, actual vs saved cost, RTK token savings), Playground (live streaming chat + model/combo switcher), Settings (password, encrypted backup/restore, appearance).
- **Verification:** Playwright verifies live row streaming, opening inspector waterfall after a failover, and Playground chat completion.

#### Task 16: CLI (`omni`), Lightweight Docker Image & Deployment Verification
- **Files:** `apps/cli/src/{index,commands/{start,create-provider,test-provider,configure,backup}}.ts`, `Dockerfile`, `docker-compose.yml`, `deploy/{Caddyfile.example,nginx.conf.example}`.
- **Produces:**
  - `omni` CLI (`omni start`, `omni create provider <name>`, `omni test provider <path>`, `omni configure <claude|codex|cursor|cline|workbuddy>`).
  - Multi-stage Alpine Docker image (`< 120 MB`), non-root, `/api/health`, memory benchmark script verifying idle RSS `≤ 95 MB`.
- **Verification:** Build Docker image, run container with `memory: 256m` limit, run 20 concurrent streaming requests + failover test, assert zero OOM and healthy `/api/health`.

---

### Milestone 2 — Build 2: Stream Continuation, Visual Route Builder & Full 150+ Parity

- **Task 17 — Stream Continuation Engine (L2):** `packages/core/src/executor/{stream-journal,continuation,tool-buffer}.ts` — mid-stream failover resumption (assistant prefill + prompt fallback), overlap suffix/prefix trimming (up to 300 chars), monotonic SSE re-indexing, atomic tool-call buffering, and `finish=length` clamp continuation.
- **Task 18 — Remaining Inbound Surfaces:** `packages/surfaces/src/{openai-responses,gemini-v1beta,media-search}.ts` — `/v1/responses`, `/v1/responses/compact`, `/v1beta/models/*`, `/v1/embeddings`, `/v1/images/generations`, `/v1/audio/*`, `/v1/videos/*`, `/v1/search`, `/v1/web/fetch`.
- **Task 19 — Full 150+ Provider, Media, Search & OAuth Pack:** Remaining 60+ YAML presets, remaining OAuth modules (Cursor, Windsurf, Trae, Qoder, Zed, MiniMax Code, Kilo, Cline, Grok CLI, Google AI Ultra), Media & Search provider plugins, plus separate opt-in `@omni/plugin-webcookie` package.
- **Task 20 — Traffic River (Sankey + Canvas) & Customizable Bento Overview:** Full visx + d3-sankey + Canvas particle hero, `react-grid-layout` editable widgets (*Ops* / *Cost* / *Minimal* presets), Focus Mode morph, Stream Replay scrubber in Request Inspector.
- **Task 21 — React Flow Visual Route Builder & Dry-Run Simulator:** Drag-and-drop fallback graph, conditional edges (`on 429`, `on quota`, `latency < 20s`), model-equivalence families, and live Dry-Run path highlighter with skip-reason badges.
- **Task 22 — Headroom External Compressor, Learned Quotas & Exhaustion Projections:** Optional `/v1/compress` fail-open middleware, inferred quota learning from 429 history, "runs out in ~Xh" projections.
- **Task 23 — Full 20+ CLI Auto-Configurators, Proxy Pools, Tunnels & Alerts:** One-click config writers for all 20+ CLI tools, outbound Proxy Pools + edge relay templates, `cloudflared` / `tailscale` tunnel control, Notifier plugins (Telegram, Discord, Webhook) for exhaustion/re-auth/circuit alerts.
- **Task 24 — OpenTelemetry, Prometheus `/metrics` & Translator Debugger:** Per-attempt OTel spans, `/metrics` endpoint, interactive OpenAI ↔ Claude ↔ Gemini payload translator workbench.

---

### Milestone 3 — Build 3: Scale, Teams & Intelligence

- **Task 25 — Multi-User RBAC & Postgres/Redis Cluster Mode:** Admin/Operator/Viewer roles, Postgres Drizzle adapter, Redis Lua atomic budget locks.
- **Task 26 — Smart Auto-Router, Semantic Cache & A/B Shadow Traffic:** `model: auto` complexity classifier, exact/semantic response cache, side-by-side shadow evaluation.
- **Task 27 — MCP Bridge, Cloud Sync & Plugin Marketplace:** Built-in MCP server bridge, encrypted S3/Git/WebDAV sync, optional R3F 3D Router Core, community plugin index.

---

## 7. Quick Pre-Flight Confirmation Before Coding

Before I write the first line of code in **Task 1**, please confirm these 3 quick defaults (or tell me what to change):

1. **Runtime:** **Node.js 22 LTS + Hono** (widest native `better-sqlite3` & npm compatibility, ~80MB idle) — or prefer **Bun**?
2. **WorkBuddy Region Default:** Default WorkBuddy connections to **International (`codebuddy.ai` / `workbuddy.ai`)** with a toggle for **CN (`copilot.tencent.com`)**?
3. **Execution Style:** Once you say "go", do you want me to build **Milestone 1 (Tasks 1–16)** step-by-step with checkpoints after Core Engine (Task 8), Providers & Gateway (Task 12), and Dashboard & Docker (Task 16)?
