<div align="center">

<br />

# ◉ Omni-RedRouter

### **Lightweight, Self-Hosted, Modular Multi-Account AI Gateway & Smart Router**

*Zero-bypass security & TOTP 2FA · Built-in Cloudflare & Tailscale Split-Plane tunnels · L0/L1/L2 Stream Continuation · Hard atomic token limits · Per-account SOCKS5h/HTTP proxy pools · Full Multimodal API · 108+ providers in ~95 MB RAM.*

<br />

[![License: MIT](https://img.shields.io/badge/License-MIT-ef4444.svg?style=flat-square)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22.5%2B-10b981.svg?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8_Strict-3b82f6.svg?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![SQLite](https://img.shields.io/badge/Storage-Native_node:sqlite_WAL-0ea5e9.svg?style=flat-square)](https://nodejs.org/api/sqlite.html)
[![Docker](https://img.shields.io/badge/Docker-Alpine_~110MB-06b6d4.svg?style=flat-square&logo=docker&logoColor=white)](./Dockerfile)
[![Tests](https://img.shields.io/badge/Vitest-16_Suites_%7C_55_Tests-22c55e.svg?style=flat-square)](#-testing--verification)

<br />

[**How It Works**](#-architecture--how-omni-redrouter-works) · [**Interface Tour**](#-live-command-center-tour) · [**Routing & Combos**](#-smart-routing-multi-account-pools--combos) · [**L0/L1/L2 Failover**](#-l0--l1--l2-failover--stream-continuation) · [**Token Limits**](#%EF%B8%8F-hard-token-limits--quota-intelligence) · [**Security & Tunnels**](#-zero-bypass-security-2fa--safe-tunnels) · [**Quick Start**](#-installation--quick-start) · [**CLI**](#-developer-cli-omni)

</div>

---

> [!IMPORTANT]
> **Built for real production & power-user workflows — zero native C++ addons, zero Chromium.**  
> Powered by **Hono + Node.js 22.5+ built-in `node:sqlite` (WAL mode)**, Omni-RedRouter installs cleanly on Windows, macOS, Linux, Raspberry Pi, and \$4–\$6/mo VPS instances without `node-gyp`, running at **~85–120 MB RSS**.

---

## 🧭 Architecture & How Omni-RedRouter Works

Omni-RedRouter uses a **Hub-and-Spoke Canonical IR (Intermediate Representation)** architecture. Every inbound API format (OpenAI Chat, Anthropic Messages, OpenAI Responses, Google Gemini, Embeddings, Images, Audio, MCP) is normalized into a single typed IR, passed through budget/quota guards and token-saver middleware, routed across multi-account pools or fallback combos, and translated cleanly to any upstream provider.

```mermaid
flowchart LR
  subgraph Clients["Inbound Clients & IDEs"]
    C1["Claude Code / Anthropic SDK<br/>/v1/messages"]
    C2["Cursor / Cline / OpenAI SDK<br/>/v1/chat/completions · /v1/responses"]
    C3["Gemini SDK & Multimodal Apps<br/>/v1beta/models/* · /v1/audio · /v1/images"]
    C4["MCP Agents<br/>/mcp"]
  end

  subgraph Gate["Zero-Bypass Edge Gate"]
    AUTH["Split-Plane Auth<br/>Virtual API Keys · Scopes · IP/CIDR<br/>Brute-Force & Flood Guard"]
    IR["Canonical IR Translator<br/>+ Token Savers (RTK · Caveman · LRU Cache)"]
  end

  subgraph Brain["Smart Routing & Resilience Core"]
    ROUTER["Combo & Multi-Account Router<br/>Priority · Round-Robin · Sticky · Per-Model Health"]
    BUDGET["Atomic Hard Budget Guard<br/>Pre-Reserve + max_tokens Clamp + Freeze"]
    FAILOVER["L0 / L1 / L2 Failover Engine<br/>Stream Continuation + Atomic Tool Buffering"]
  end

  subgraph Egress["Outbound Network & 108+ Providers"]
    PROXY["Per-Account Proxy Pools<br/>HTTP / HTTPS / SOCKS5 / SOCKS5h"]
    P1["WorkBuddy / CodeBuddy<br/>Intl + CN Pools"]
    P2["Inferway AI<br/>1.5M/day UTC Guard"]
    P3["OpenAI · Anthropic · Gemini<br/>DeepSeek · AMD TokenLab · Ollama · YAML Plugins"]
  end

  C1 & C2 & C3 & C4 --> AUTH --> IR --> ROUTER
  ROUTER <--> BUDGET
  ROUTER --> FAILOVER --> PROXY
  PROXY --> P1 & P2 & P3
```

---

## 📸 Live Command Center Tour

### 1. One-Glance Command Center & Optical Flow Traffic River (Dark Mode)
Monitor 24h token volume, RTK token savings, TTFT, failovers, **Account Quota Rings** with projected exhaustion countdowns & learned 429 inference, and the **Linear Precision Optical Flow Traffic River** with live hover route isolation and interactive failover deflection.

<p align="center">
  <img src="./docs/screenshots/overview-dark.png" alt="Omni-RedRouter Overview Dark Mode with Linear Precision Traffic River" width="100%" />
</p>

### 2. Live Token-Stream Waterfall & Fallback Combos (`Routes & Combos`)
Compose multi-tier fallback playlists (`WorkBuddy → Inferway → Anthropic → OpenAI`) with DPR-scaled Canvas 2D studio equalizers, **L2 Crossfader** stream continuation visualization (`0 DROPPED TOKENS`), interactive **Preview Failover**, and zero-token **Dry-Run Route Simulation**.

<p align="center">
  <img src="./docs/screenshots/routes-combos.png" alt="Omni-RedRouter Routes and Combos Live Fallback Pipeline" width="100%" />
</p>

### 3. Modular Provider & Plugin Store (`108+ Built-In` + Per-Account Model Health & Proxy Pools)
Manage unlimited accounts per provider via the URL-persisted slide-over drawer (`Accounts` & `Models` tabs): inline quota bars, live balance/header syncing, manual external usage sync, per-account **HTTP/HTTPS/SOCKS5h proxy pools**, bounded-concurrency model health sweeps, and hot-loaded custom YAML/TS plugins.

<p align="center">
  <img src="./docs/screenshots/providers-store.png" alt="Omni-RedRouter Providers and Plugins Store" width="100%" />
</p>

<details>
<summary><b>📂 Expand All Command Center Views (Endpoints & Keys · Token Limits · Multimodal Playground · Security & Tunnels · Light Mode)</b></summary>

<br />

#### Custom Endpoints, Scoped Virtual Keys & Local / Tunnel HTTPS Snippets (`Endpoints & Keys`)
Create dedicated **OpenAI**, **Anthropic**, **Responses**, **Gemini**, or **Dual** endpoints with model allowlists, alias remapping, per-endpoint token savers, and copy-ready snippets that toggle between **Local** and **Tunnel HTTPS** URLs.

<p align="center">
  <img src="./docs/screenshots/endpoints-keys.png" alt="Omni-RedRouter Endpoints and Keys Studio" width="100%" />
</p>

#### Hard Token Limits & Auto-Failover Pool Studio (`Token Limits`)
Enforce hard or soft caps across **Each Account**, **One Account**, **Provider Pool**, **Model**, **API Key**, **Endpoint**, or **Global** scopes with live **Auto-Failover Pool Order** strips, manual window resets, and a **Global Emergency Freeze (`503`)** kill-switch.

<p align="center">
  <img src="./docs/screenshots/token-limits.png" alt="Omni-RedRouter Token Limits Studio" width="100%" />
</p>

#### Multimodal Playground Studio (`Playground`)
Test **Chat & Vision** (up to 4 image attachments across all 4 API surfaces), **Image Generations**, **Embeddings & Cosine Similarity**, and **Audio TTS & STT** alongside zero-token Pre-Flight Route Checks, Raw Wire, and cURL inspection.

<p align="center">
  <img src="./docs/screenshots/playground-multimodal.png" alt="Omni-RedRouter Multimodal Playground Studio" width="100%" />
</p>

#### Security Center, TOTP 2FA, Safe Tunnels & Token-Free Self-Updater (`Settings & Ops`)
Manage **Cloudflare Quick/Named Tunnels** and **Tailscale Serve/Funnel**, Split-Plane Admin lock, **TOTP 2FA**, revocable sessions, persistent **Security Audit Log**, **1-Click Token-Free Self-Updater** (`git ls-remote` + SQLite snapshot rollback), and **Portable Encrypted Export/Import**.

<p align="center">
  <img src="./docs/screenshots/settings-security-tunnels.png" alt="Omni-RedRouter Security Center and Safe Tunnels" width="100%" />
</p>

#### Crisp Light Mode & System Theme Parity
Full contrast parity across every chart, card, and drawer in **Light**, **Dark**, and **System** themes (`⌘K` or top-right switcher).

<p align="center">
  <img src="./docs/screenshots/overview-light.png" alt="Omni-RedRouter Overview Light Mode" width="100%" />
</p>

</details>

---

## 🔀 Smart Routing, Multi-Account Pools & Combos

### Multi-Account Pools (Scale One Provider Across Many Accounts)
Connect as many accounts as you want under any provider (`workbuddy`, `inferway`, `openai`, `anthropic`, `deepseek`, `amd-tokenlab`, etc.). Omni-RedRouter treats them as a resilient pool:

| Capability | How It Works |
| --- | --- |
| **Account Selection Strategies** | Supports **Priority** (drain Account #1, then auto-spill to #2, #3…), **Round-Robin**, **Weighted**, and **Least-Used**. |
| **Sticky Sessions** | Pins a conversation/session to the same healthy account so upstream **KV prompt caches** stay warm (maximizing cache hit rates and cutting latency/cost). |
| **Per-Account × Model Health Isolation** | SQLite-persisted `connection_model_health` tracks health per `(connection, model)` pair. If Account #1 returns `404` / `403` / unsupported model for `claude-opus`, **only that `(connection, model)` pair is quarantined** — Account #1 continues serving other models, and Account #2 seamlessly serves `claude-opus`. |
| **Per-Account Outbound Proxy Pools** | Assign each account its own **HTTP, HTTPS, SOCKS5, or SOCKS5h** proxy (or multi-line round-robin pool) using pure Node 22+ RFC 1928/1929 sockets. Credentials are AES-256-GCM encrypted at rest, masked in UI/logs, and testable inline. |

### Combos (Cross-Provider Backup Playlists)
A **Combo** (`model: "combo/coding-max"`) lets you chain completely different providers, models, and API protocols behind a single virtual model name:

```text
Client requests:  model = "combo/coding-max"
  ├─ Tier 1:  workbuddy/glm-5             (Account #1 -> Account #2 -> Account #3)
  ├─ Tier 2:  inferway/qwen3-coder        (Account #1 -> Account #2, 1.5M/day UTC guard)
  ├─ Tier 3:  anthropic/claude-sonnet-4-5 (Direct Claude fallback)
  └─ Tier 4:  openai/gpt-4o               (Final safety net)
```

- **Protocol-Agnostic**: Call `combo/coding-max` from **Claude Code** (`/v1/messages`), **Cursor/Cline** (`/v1/chat/completions`), or **Codex** (`/v1/responses`) — Omni translates between Anthropic, OpenAI, and Gemini formats on the fly via Canonical IR.
- **Zero-Token Dry-Run Simulator**: Test any model or combo in **Routes & Combos** (or Playground Pre-Flight) to see the exact winning account, tier, and quota headroom without spending a single token.

---

## ⚡ L0 / L1 / L2 Failover & Stream Continuation

Most AI proxies fail the entire request when a provider hits `429` or drops an SSE stream mid-answer. Omni-RedRouter implements **three-layer failover**:

| Layer | Trigger Point | What Omni-RedRouter Does | Client Experience |
| --- | --- | --- | --- |
| **L0 — Proactive Drain** | *Before dispatch* | Checks hard budgets, `drainAt` thresholds (e.g. 90%), open per-model circuit breakers, and smart daily exhaustion flags. Skips unhealthy/near-full accounts immediately. | Zero wasted latency; hits a healthy account on attempt 1. |
| **L1 — Pre-First-Byte Retry** | *Before first token streams* | On `429`, `5xx`, timeout, quota error (`11140`/`11128`), or model-unavailable (`404`/`403`), records cooldown/circuit state and retries the next account or combo tier transparently. | Seamless single response; no error returned to client. |
| **L2 — Stream Continuation** | *Mid-response SSE drop* | If an upstream disconnects or errors **after** streaming partial text, Omni's **Stream Continuation Engine** synthesizes a continuation prompt with the already-emitted text and resumes seamlessly on the next healthy account/tier. | **Zero dropped responses** — stream finishes cleanly in one unbroken turn. |

> [!TIP]
> **Atomic Tool-Call Buffering (L2 Safety):** During streaming, partial tool-call JSON deltas are buffered atomically until complete before forwarding. If an L2 failover occurs mid-tool-call, corrupted or half-emitted tool calls **never** leak to Claude Code, Cursor, or your agent SDK.

```mermaid
sequenceDiagram
  autonumber
  participant IDE as Client (Claude Code / Cursor)
  participant OMNI as Omni-RedRouter Core
  participant A1 as Tier 1 · Account #1
  participant A2 as Tier 2 · Account #2

  IDE->>OMNI: POST /v1/messages (stream: true, model: combo/coding-max)
  OMNI->>OMNI: L0 Check (Budget reserve + Circuit breaker + Model health)
  OMNI->>A1: Forward normalized request
  A1-->>OMNI: SSE tokens ("Here is the refactored...")
  OMNI-->>IDE: Stream tokens live
  A1--xOMNI: Upstream 429 / Connection Reset mid-stream!
  OMNI->>OMNI: L2 Stream Continuation (snapshot emitted text + atomic tool buffer)
  OMNI->>A2: Resume seamlessly from partial output
  A2-->>OMNI: Remaining SSE tokens + finish_reason: stop
  OMNI-->>IDE: Unbroken stream completes (0 dropped tokens)
```

---

## 🛡️ Hard Token Limits & Quota Intelligence

Omni-RedRouter treats quotas as a **first-class routing primitive**, not an afterthought:

1. **Atomic Pre-Dispatch Reservation & `max_tokens` Clamping**:
   - Before calling any upstream, `BudgetManager` atomically reserves estimated input + output tokens and clamps `max_tokens` to the remaining headroom.
   - If a **Hard** limit is reached on `Each Account` (`provider_each`), Omni automatically fails over to the next account with headroom — and returns a strict `HTTP 429` hard stop once every account in the pool is exhausted.
   - All counters hydrate from SQLite `usage_buckets` on startup so limits remain **100% restart-safe**.
2. **8 Granular Budget Scopes**:
   - `account` · `account_model` · `provider_each` (per-account cap across a provider) · `provider` (shared pool) · `model` · `apikey` · `endpoint` · `global`.
   - Supports **Rate** (per-minute), **Rolling** (e.g. 5-hour), **Calendar** (daily/weekly/monthly with UTC reset time), and **Concurrency** windows across `tokens`, `requests`, `usd`, or `concurrent` units.
3. **Automatic Rate-Limit Sniffing, Live Balances & Smart Exhaustion**:
   - **Header Sniffer**: Automatically parses `x-ratelimit-*` and `anthropic-ratelimit-*` response headers to update live account quota rings without extra API calls.
   - **Built-in `fetchQuota()` Balance Sync**: Live balance/credit polling for **WorkBuddy**, **OpenRouter**, **DeepSeek**, **Kimi/Moonshot**, and **SiliconFlow**.
   - **Learned 429 Inference (`inferred-5h`)**: Even when a provider hides its quota API, Omni learns approximate window limits from observed 429s and displays projected exhaustion countdowns.
   - **Smart Daily Exhaustion Detection**: Distinguishes true daily/credit exhaustion (marks account capped until next reset) from transient RPM spikes (short cooldown only).
   - **Manual External Usage Sync**: Used your account outside Omni? Sync exact `Used`, `Remaining`, `Mark exhausted`, or `Reset` offsets right from the account drawer (`POST /api/admin/connections/:id/usage-sync`); offsets persist in SQLite and auto-expire when the next window resets.
   - **Global Emergency Freeze (`503`)**: One-click kill-switch in the header/Token Limits studio to immediately halt all outbound spend.

---

## 🔐 Zero-Bypass Security, 2FA & Safe Tunnels

Omni-RedRouter is engineered with a **Zero-Bypass, Split-Plane** security model (full threat model in [`docs/SECURITY.md`](./docs/SECURITY.md)):

| Security Control | Implementation Details |
| --- | --- |
| **Split-Plane Tunnel Isolation** | Public tunnels (`Cloudflare Quick/Named`, `Tailscale Funnel`) automatically enforce Virtual API Keys on `/v1/*`, `/e/*`, `/v1beta/*` and **block `/api/admin/*`, `/api/auth/*`, `/mcp`, `/metrics`, and Dashboard UI (`403 REMOTE_ADMIN_DISABLED`)** by default unless explicitly unlocked with **TOTP 2FA**. |
| **Default-Deny RBAC & Revocable Sessions** | `Admin`, `Operator`, and `Viewer` roles enforced across all admin & SSE endpoints, with last-admin delete protection, one-time first-run `OMNI_SETUP_TOKEN` for headless VPS installs, and server-side revocable SQLite `sessions`. |
| **HKDF Key Separation & AES-256-GCM** | Provider API keys, OAuth tokens, tunnel tokens, and proxy pools are encrypted at rest with **AES-256-GCM** (`OMNI_MASTER_KEY`). Session signing uses an independent **HKDF-SHA256** derived secret (`OMNI_SESSION_SECRET`). |
| **Pure-Node RFC 6238 TOTP 2FA** | Built-in authenticator app enrollment (QR + secret + verification) with zero external auth dependencies. |
| **Active Intrusion & SSRF Defense** | Brute-force login lockout (`429` + `Retry-After`), invalid API-key flood blocking with **Discord/Telegram `security_alert` webhooks**, DNS-rebinding `Host` allowlist (`421`), strict CORS/CSRF `Origin`/`Sec-Fetch-Site` guards, body size caps (`413`), DNS-resolving **SSRF blocklist** on custom YAML plugins & webhooks, and persistent SQLite `security_audit_logs`. |

### Built-In Safe Tunnels (Zero Open Firewall Ports)
Launch directly from **Settings & Ops → Remote access & safe tunnels** or via CLI:
- **Cloudflare Quick Tunnel**: 1-click ephemeral `https://*.trycloudflare.com` URL (`cloudflared`).
- **Cloudflare Named Tunnel**: Permanent custom domain (`api.yourdomain.com`) behind Cloudflare WAF/DDoS; token is stored AES-256-GCM encrypted and injected via `TUNNEL_TOKEN` env var.
- **Tailscale Serve (Private)**: Exposes `https://<node>.ts.net` exclusively inside your private Tailnet — completely invisible to the public internet.
- **Tailscale Funnel (Public)**: Exposes `https://<node>.ts.net` publicly with automatic Split-Plane Admin lock.

---

## 🎨 Multimodal API Surfaces & Token-Saver Middleware

### Unified API Endpoints
| Surface | Default Route | Custom Endpoint Route | Highlights |
| --- | --- | --- | --- |
| **OpenAI Chat & Vision** | `POST /v1/chat/completions` | `POST /e/:slug/v1/chat/completions` | Streaming SSE, tool calls, vision images, combos, L2 continuation |
| **Anthropic Messages** | `POST /v1/messages` | `POST /e/:slug/v1/messages` | Native Claude Code support, `count_tokens`, thinking blocks, tool calls |
| **OpenAI Responses** | `POST /v1/responses` | `POST /e/:slug/v1/responses` | Native Codex CLI & Responses API streaming + tool use |
| **Google Gemini** | `POST /v1beta/models/:model` | `POST /e/:slug/v1beta/models/:model` | `generateContent` & `streamGenerateContent` |
| **Embeddings** | `POST /v1/embeddings` | `POST /e/:slug/v1/embeddings` | Multi-account failover + Playground cosine similarity |
| **Image Generations** | `POST /v1/images/generations` | `POST /e/:slug/v1/images/generations` | Inline preview & download in Playground Studio |
| **Audio TTS & STT** | `POST /v1/audio/speech`<br/>`POST /v1/audio/transcriptions` | `POST /e/:slug/v1/audio/*` | Inline `<audio>` playback + 25 MB multipart transcription |
| **MCP Bridge & Metrics** | `POST /mcp` · `GET /metrics` | — | Authenticated MCP tool bridge & Prometheus-compatible metrics |

### Built-In Token Savers (`@omni/middleware`)
- **RTK Tool Compressor**: Losslessly compacts noisy CLI/JSON/test-runner tool outputs before sending them to expensive LLMs (often saving **20–40% of input tokens** in coding agents).
- **Caveman / Ponytail Presets**: Configurable output-conciseness directives per endpoint.
- **LRU Response Cache**: Instant zero-cost responses for identical non-streaming deterministic prompts.

---

## 🔄 Token-Free Self-Updater & Portable Encrypted Backups

- **1-Click Safe Self-Updater (`apps/gateway/src/updater.ts`)**:
  - **Zero GitHub API Rate Limits**: Uses `git ls-remote` for Git installs and `/releases/latest` web redirects for Docker installs — **neither you nor your clients ever need a `GITHUB_TOKEN`** for public repos.
  - **Atomic SQLite Backup & Auto-Rollback**: Creates a live `VACUUM INTO` database snapshot before pulling, runs `pnpm install` + dashboard build, and automatically runs `git reset --hard` rollback if any step fails.
- **Cross-Machine Portable Export/Import (`omni-p1:...`)**:
  - Export your accounts, combos, endpoints, token limits, and alert webhooks into a passphrase-encrypted **scrypt + AES-256-GCM** `.enc` bundle and import it cleanly onto a brand-new machine with a different `OMNI_MASTER_KEY` (`skip` / `overwrite` / `replace` modes with pre-import preview).

---

## 🚀 Installation & Quick Start

**Prerequisites:** **Node.js `22.5+`** (built-in `node:sqlite`), **pnpm `10+`**, and **Git**.

### 🪟 Windows (PowerShell)
```powershell
git clone https://github.com/agentx0x/Omni-RedRouter.git
cd Omni-RedRouter
pnpm install
pnpm --filter @omni/dashboard build
pnpm start
```

### 🍎 macOS / 🐧 Linux
```bash
git clone https://github.com/agentx0x/Omni-RedRouter.git
cd Omni-RedRouter
pnpm install
pnpm --filter @omni/dashboard build
pnpm start
```

Open **`http://127.0.0.1:20128`**. On first run, the **Admin Setup Wizard** guides you through creating your primary Admin account (headless/VPS installs print a one-time `Setup Token` in the terminal).

> **Development mode (Vite HMR):** Run `pnpm dev` in terminal 1 and `pnpm dev:ui` in terminal 2 (`http://localhost:5173` proxies API calls to port `20128`).

---

## 💻 Developer CLI (`omni`)

Run via `npx tsx apps/cli/src/index.ts <command>` (or `omni` when linked globally):

```bash
# 1-click .bak-backed IDE & CLI configuration (automatically backs up existing config)
npx tsx apps/cli/src/index.ts configure claude-code --key omni_sk_YOUR_KEY --model combo/coding-max
npx tsx apps/cli/src/index.ts configure codex --tunnel --key omni_sk_YOUR_KEY --model combo/coding-max
npx tsx apps/cli/src/index.ts configure workbuddy --key omni_sk_YOUR_KEY
npx tsx apps/cli/src/index.ts configure cursor --dry-run

# Safe tunnel management
npx tsx apps/cli/src/index.ts tunnel status --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts tunnel start cloudflare-quick --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts tunnel start tailscale-serve --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts tunnel stop --key omni_sk_ADMIN_KEY

# Portable encrypted backup & restore
npx tsx apps/cli/src/index.ts export --scope full --passphrase "strong-pass" --out omni-backup.enc --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts import ./omni-backup.enc --mode skip --passphrase "strong-pass" --key omni_sk_ADMIN_KEY

# Token-free updates & health check
npx tsx apps/cli/src/index.ts update --check --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts health
```

---

## 🧩 Add Any Provider in 10 Lines of YAML

Drop a `*.provider.yaml` file into `plugins/` (or paste it in **Providers & Plugins → `+ Add Custom YAML Provider`**) — Omni validates it with Zod and hot-loads it with **zero restart**:

```yaml
id: acme
name: Acme AI
aliases: [acm]
extends: openai-compatible
baseUrl: https://api.acme.example/v1
tier: cheap
category: apikey
color: "#38bdf8"
capabilities: [chat, stream, tools, embeddings, images]
models:
  - id: acme-large
    contextWindow: 128000
    pricing:
      inputPerM: 0.5
      outputPerM: 1.5
```

```bash
# Scaffold & validate a custom provider via CLI
npx tsx apps/cli/src/index.ts create provider acme
npx tsx apps/cli/src/index.ts test provider ./plugins/acme.provider.yaml
```

---

## 🐳 Docker & Lightweight VPS Deployment

Engineered for **\$4–\$6/mo VPS** instances (1 vCPU / 512 MB–1 GB RAM):

```bash
# Hardened single-node container (loopback bind, read-only rootfs, cap_drop: ALL, 384MB RAM cap)
docker compose up -d --build

# Or launch with the built-in Cloudflare Named Tunnel sidecar
CLOUDFLARE_TUNNEL_TOKEN="eyJ..." docker compose --profile cloudflare up -d --build
```

- Multi-stage `node:22-alpine` image (`~110 MB`, non-root `omni` user, built-in `/api/health` check).
- For direct VPS HTTPS with Split-Plane isolation and SSE streaming (`flush_interval -1`), see [`docs/Caddyfile.example`](./docs/Caddyfile.example).

<details>
<summary><b>⚙️ Environment Variables Reference</b></summary>

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `20128` | HTTP server port (Dashboard + Proxy + Admin API) |
| `HOSTNAME` | `127.0.0.1` | Bind address (keep `127.0.0.1` behind Caddy/tunnels; `0.0.0.0` inside Docker) |
| `DATA_DIR` | `./data` | SQLite database (`omni.sqlite`), `backups/`, and auto-generated AES master key |
| `PLUGINS_DIR` | `./plugins` | Hot-watched folder for user `.provider.yaml` / `.provider.mjs` modules |
| `REQUIRE_API_KEY` | `true` | Enforce Virtual API Key on `/v1/*`, `/e/*`, and `/v1beta/*` (always `true` over tunnels) |
| `OMNI_MASTER_KEY` | Auto-generated | Optional 64-char hex AES-256-GCM master key for credential & proxy encryption |
| `OMNI_SESSION_SECRET` | HKDF-derived | Optional 64-char hex session-signing secret (derived via HKDF-SHA256 if omitted) |
| `OMNI_SETUP_TOKEN` | Auto-generated | Optional one-time token required for headless/remote first-run Admin setup |
| `OMNI_UPDATE_INTERVAL_MS` | `3600000` (60m) | Optional background update-check interval (token-free via `git ls-remote`) |
| `CLOUDFLARE_TUNNEL_TOKEN` | — | Optional token for the `docker compose --profile cloudflare` sidecar |
| `CLOUDFLARED_PATH` / `TAILSCALE_PATH` | Auto-detected | Optional explicit binary path override for tunnel CLIs |

</details>

---

## 🧪 Testing & Verification

```bash
# Strict TypeScript check across all 10 workspace packages
pnpm typecheck

# Full unit, conformance, security, proxy, updater, CLI & E2E suite (16 suites, 55 tests)
pnpm test
```

---

## 📄 License

**MIT License** — free for personal, open-source, and commercial use. See [LICENSE](./LICENSE) for details.
