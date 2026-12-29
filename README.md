<div align="center">

# ◉ Omni-RedRouter

**Lightweight, self-hosted, modular multi-account AI gateway & smart router.**  
*Zero-bypass security & 2FA · Built-in Cloudflare & Tailscale tunnels · Multimodal (Chat/Vision, Embeddings, Images, Audio TTS/STT) · Per-account SOCKS5/HTTP proxy pools · Hard token limits · 107+ providers.*

[![License: MIT](https://img.shields.io/badge/License-MIT-ef4444.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-10b981.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3b82f6.svg)](https://www.typescriptlang.org)
[![Docker](https://img.shields.io/badge/Docker-Alpine%20~110MB-06b6d4.svg)](./Dockerfile)

[Interface Previews](#-live-interface-previews) • [Quick Start](#-installation--quick-start) • [Security & Tunnels](#-security--safe-remote-access) • [Developer CLI](#-developer-cli-omni) • [Custom Providers](#-add-your-own-provider-module) • [Docker / VPS](#-docker--lightweight-vps-deployment)

</div>

---

## 📸 Live Interface Previews

### One-Glance Command Center (Dark Mode)
See live token usage, estimated savings, TTFT/success rate, **Traffic River** live routing flow, and **Account Quota Rings** with projected exhaustion countdowns & learned 429 inference.

<p align="center">
  <img src="./docs/screenshots/overview-dark.png" alt="Omni-RedRouter Overview Dark Mode" width="100%" />
</p>

### Security Center, TOTP 2FA & Built-In Safe Tunnels (`Settings & Ops`)
Launch **Cloudflare Quick/Named Tunnels** or **Tailscale Serve/Funnel** in one click with automatic **Split-Plane Isolation** (API keys enforced, Admin Dashboard blocked over public tunnels by default), pure-Node **TOTP 2FA**, revocable sessions, live **Security Audit Log**, **1-Click Safe Self-Updater**, and **Portable Encrypted Account/System Export & Import**.

<p align="center">
  <img src="./docs/screenshots/settings-security-tunnels.png" alt="Omni-RedRouter Security Center and Safe Tunnels" width="100%" />
</p>

### Multimodal Playground Studio (`Playground`)
Test **Chat & Vision** (image attachments across OpenAI, Anthropic, Responses, and Gemini), **Image Generations** (`/v1/images/generations`), **Embeddings & Cosine Similarity** (`/v1/embeddings`), and **Audio TTS & STT** (`/v1/audio/speech` & `/v1/audio/transcriptions`), plus zero-token Pre-Flight Route Checks, Raw Wire, and cURL inspection.

<p align="center">
  <img src="./docs/screenshots/playground-multimodal.png" alt="Omni-RedRouter Multimodal Playground Studio" width="100%" />
</p>

### Modular Provider & Plugin Store (`107+ Built-In` + Per-Account Proxy Pools)
Includes **WorkBuddy / CodeBuddy** (Intl + CN) and **Inferway AI** out of the box, procedural animated emblems, live inline gradient account health testing (`Test All`), **per-account encrypted HTTP/HTTPS/SOCKS5 outbound proxy pools**, quick Import/Export, and hot-loaded custom YAML/TS plugins.

<p align="center">
  <img src="./docs/screenshots/providers-store.png" alt="Omni-RedRouter Providers and Plugins Store" width="100%" />
</p>

### Visual Fallback Pipeline (`Routes & Combos`)
Build multi-tier backup playlists (`WorkBuddy → Inferway → OpenAI`) with animated fiber-optic conduits, live **Preview Failover**, and zero-cost **Dry-Run Simulation**.

<p align="center">
  <img src="./docs/screenshots/routes-combos.png" alt="Omni-RedRouter Routes and Combos Pipeline" width="100%" />
</p>

### Custom Endpoints, Virtual Keys & Tunnel HTTPS Snippets (`Endpoints & Keys`)
Create dedicated **OpenAI**, **Anthropic**, **Responses**, **Gemini**, or **Dual** endpoints with scoped virtual API keys, per-endpoint token savers, and copy-ready snippets that switch cleanly between **Local** and **Tunnel HTTPS** URLs.

<p align="center">
  <img src="./docs/screenshots/endpoints-keys.png" alt="Omni-RedRouter Endpoints and Keys Studio" width="100%" />
</p>

### Hard Token Limits & Auto-Failover Studio (`Token Limits`)
Apply caps per **Each Account** (automatic failover across accounts, strict HTTP `429` hard stop once all accounts finish), **One Account**, **Shared Pool**, **API Key**, **Endpoint**, or **Global** with restart-safe SQLite hydration, live **Auto-Failover Pool Order** strips, manual resets, and a **Global Emergency Freeze** (`503`) kill-switch.

<p align="center">
  <img src="./docs/screenshots/token-limits.png" alt="Omni-RedRouter Token Limits Studio" width="100%" />
</p>

### Crisp Light Mode & System Theme Support
Switch smoothly between **Light**, **Dark**, and **System** right from the top-right bar or `⌘K`.

<p align="center">
  <img src="./docs/screenshots/overview-light.png" alt="Omni-RedRouter Overview Light Mode" width="100%" />
</p>

---

## ✨ Key Features

| Feature | What It Does |
| --- | --- |
| **🔐 Zero-Bypass Security, RBAC & 2FA** | Default-deny auth + RBAC (`Admin` / `Operator` / `Viewer`) across all `/api/admin/*`, `/mcp`, `/metrics`, and proxy routes; HKDF-separated revocable SQLite sessions; pure-Node RFC 6238 **TOTP 2FA**; brute-force & key-flood lockouts with Discord/Telegram alerts; DNS-rebinding `Host` guard; strict CORS/CSRF; DNS-resolving **SSRF blocklist**; and persistent **Security Audit Log**. See [`docs/SECURITY.md`](./docs/SECURITY.md). |
| **🌍 Built-In Safe Tunnels (Cloudflare + Tailscale)** | Access your local or VPS gateway from anywhere over HTTPS with zero open firewall ports via **Cloudflare Quick/Named Tunnels** (`cloudflared`) or **Tailscale Serve/Funnel** (`tailscale`). **Split-Plane Isolation** automatically enforces API keys and blocks the Admin Dashboard over public tunnels by default. |
| **🎨 Full Multimodal API Surfaces** | Unified hub-and-spoke gateway serving **OpenAI Chat & Vision** (`/v1/chat/completions`), **Anthropic Messages** (`/v1/messages`, `count_tokens`), **OpenAI Responses** (`/v1/responses`), **Google Gemini** (`/v1beta/models/*` & `/e/{slug}/v1beta/models/*`), **Embeddings** (`/v1/embeddings`), **Image Generations** (`/v1/images/generations`), **Audio TTS** (`/v1/audio/speech`), and **Audio STT** (`/v1/audio/transcriptions`, 25 MB multipart). |
| **🔀 Per-Account Outbound Proxy Pools** | Route each connected account through its own **HTTP, HTTPS, SOCKS5, or SOCKS5h** proxy (or multi-line round-robin pool) using pure Node 22+ RFC 1928/1929 sockets — zero native addons, AES-256-GCM encrypted at rest, masked in UI/logs, with inline connectivity testing. |
| **🛡️ Hard Token Limits & Smarter Quotas** | Atomically reserves estimated tokens before dispatch and clamps `max_tokens` to remaining headroom. Supports `Each Account` auto-failover pools, strict HTTP `429` hard stops, SQLite startup hydration, **learned 429 quota inference (`inferred-5h`)**, projected exhaustion countdowns, manual resets, and **Global Emergency Freeze** (`503`). |
| **⚡ Seamless Multi-Account Failover (L0/L1/L2)** | Skips near-exhausted accounts (L0), retries transparently before the first byte (L1), and **continues interrupted streams mid-response on the next healthy account (L2)** with atomic tool-call buffering. |
| **🧩 107+ Providers & 3-Level Modular SDK** | Ships with **WorkBuddy / CodeBuddy** (Intl + CN, OAuth polling, quota sync, `11140`/`11128` handling), **Inferway AI** (dual OpenAI/Anthropic passthrough, `1.5M/day UTC` guard), OpenAI, Anthropic, Gemini, DeepSeek, Groq, GLM, OpenRouter, Ollama, and vLLM. Add new providers in **10 lines of YAML** — hot-loaded with zero restart. |
| **🗜️ Token Savers, Self-Updater & Portability** | Lossless **RTK** tool compressor, **Caveman/Ponytail** presets, LRU Response Cache, **1-Click Safe Self-Updater** with atomic SQLite `VACUUM INTO` backups & auto-rollback, and **scrypt + AES-256-GCM Portable Export/Import** (`omni-p1:...`) across machines. |
| **🪶 Ultra-Lightweight Footprint** | Built on **Hono + Node.js 22+ native `node:sqlite`** (WAL mode, zero C++ build tools, zero Chromium). Runs in **~85–120 MB RAM** on Windows, macOS, Linux, Raspberry Pi, or a \$4–\$6/mo VPS. |

---

## 🚀 Installation & Quick Start

**Prerequisites:**
- **Node.js `22.5+`** (uses native `node:sqlite` — no C++ compiler needed)
- **pnpm `10+`** (`corepack enable` or `npm install -g pnpm`)
- **Git**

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

Open **`http://127.0.0.1:20128`** in your browser. On first run, the **Admin Setup Wizard** will prompt you to create your primary Admin account (headless/remote installs also print a one-time `Setup Token` in the console).

> **Development mode (hot-reloading UI):** Run `pnpm dev` in one terminal and `pnpm dev:ui` in a second terminal (`http://localhost:5173` proxies to port `20128`).

---

## 🔐 Security & Safe Remote Access

Omni-RedRouter enforces a **Zero-Bypass, Split-Plane** architecture out of the box (full details in [`docs/SECURITY.md`](./docs/SECURITY.md)):

- **Public API Plane (`/v1/*`, `/e/*`, `/v1beta/*`):** Always requires a valid scoped `omni_sk_*` Virtual API Key over any tunnel or non-loopback host, with optional per-key **scopes**, **IP/CIDR allowlists**, and **allowed models**.
- **Private Admin Plane (`/api/admin/*`, `/`, `/mcp`, `/metrics`):** Blocked (`403`) on public tunnels by default—manage your Dashboard locally or over **Tailscale Serve** (private Tailnet). If you opt in to public remote Admin, **TOTP 2FA** is enforced by default.
- **Built-in Safe Tunnels (Settings & Ops → Remote access & safe tunnels):**
  - **Cloudflare Quick Tunnel:** 1-click instant `https://*.trycloudflare.com` URL (requires `cloudflared`).
  - **Cloudflare Named Tunnel:** Permanent custom domain (`api.yourdomain.com`) with Cloudflare WAF/DDoS protection; tunnel token is stored AES-256-GCM encrypted and injected via `TUNNEL_TOKEN` env var.
  - **Tailscale Serve (Private):** Exposes `https://<node>.ts.net` exclusively inside your private Tailnet—invisible to the public internet.
  - **Tailscale Funnel (Public):** Exposes `https://<node>.ts.net` publicly with automatic Split-Plane Admin lock.

---

## 💻 Developer CLI (`omni`)

Run any CLI command via `npx tsx apps/cli/src/index.ts <command>` (or global `omni` when linked):

```bash
# One-click .bak-backed client setup (automatically backs up existing config)
npx tsx apps/cli/src/index.ts configure claude-code --key omni_sk_YOUR_KEY --model combo/coding-max
npx tsx apps/cli/src/index.ts configure codex --tunnel --key omni_sk_YOUR_KEY --model combo/coding-max
npx tsx apps/cli/src/index.ts configure workbuddy --key omni_sk_YOUR_KEY
npx tsx apps/cli/src/index.ts configure cursor --dry-run

# Safe tunnel control
npx tsx apps/cli/src/index.ts tunnel status --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts tunnel start cloudflare-quick --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts tunnel start tailscale-serve --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts tunnel stop --key omni_sk_ADMIN_KEY

# Portable encrypted backup & restore
npx tsx apps/cli/src/index.ts export --scope full --passphrase "strong-pass" --out omni-backup.enc --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts import ./omni-backup.enc --mode skip --passphrase "strong-pass" --key omni_sk_ADMIN_KEY

# Check or apply 1-click safe updates & check health
npx tsx apps/cli/src/index.ts update --check --key omni_sk_ADMIN_KEY
npx tsx apps/cli/src/index.ts health
```

---

## 🧩 Add Your Own Provider Module

### Option A: From the Dashboard (10 Seconds)
Go to **Providers & Plugins** → click **`+ Add Custom YAML Provider`**, paste a YAML manifest, and click **Validate & Hot-Load**.

### Option B: Drop a YAML File into `plugins/` (or use the CLI)
```bash
npx tsx apps/cli/src/index.ts create provider acme
npx tsx apps/cli/src/index.ts test provider ./plugins/acme.provider.yaml
```

Example `plugins/acme.provider.yaml`:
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

Save the file — Omni-RedRouter watches `plugins/` and hot-loads it automatically!

---

## 🐳 Docker & Lightweight VPS Deployment

Designed for tiny **\$4–\$6/mo VPS** instances (1 vCPU / 512 MB–1 GB RAM):

```bash
# Hardened single-node container (loopback-only bind, read-only rootfs, cap_drop: ALL, 384MB RAM cap)
docker compose up -d --build

# Or start with the built-in Cloudflare Named Tunnel sidecar
CLOUDFLARE_TUNNEL_TOKEN="eyJ..." docker compose --profile cloudflare up -d --build
```

- Uses a multi-stage `node:22-alpine` image (`~110 MB`, non-root `omni` user, built-in `/api/health` check).
- For direct VPS HTTPS with Split-Plane isolation (public `/v1/*`, Tailscale-only `/api/admin/*`) and SSE streaming (`flush_interval -1`), see [`docs/Caddyfile.example`](./docs/Caddyfile.example).

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `20128` | HTTP server port (Dashboard + Proxy + Admin API) |
| `HOSTNAME` | `127.0.0.1` | Bind address (keep `127.0.0.1` behind Caddy/tunnels; `0.0.0.0` inside Docker) |
| `DATA_DIR` | `./data` | SQLite database (`omni.sqlite`), `backups/`, and auto-generated AES master key |
| `PLUGINS_DIR` | `./plugins` | Hot-watched folder for user `.provider.yaml` / `.provider.mjs` modules |
| `REQUIRE_API_KEY` | `true` | Enforce Virtual API Key on `/v1/*`, `/e/*`, and `/v1beta/*` (always `true` over tunnels) |
| `OMNI_MASTER_KEY` | Auto-generated | Optional 64-char hex AES-256-GCM master key for credential & proxy encryption |
| `OMNI_SESSION_SECRET` | HKDF-derived | Optional 64-char hex session-signing secret (derived from master key via HKDF if omitted) |
| `OMNI_SETUP_TOKEN` | Auto-generated | Optional one-time token required for headless/remote first-run Admin setup |
| `CLOUDFLARE_TUNNEL_TOKEN` | — | Optional token for the `docker compose --profile cloudflare` sidecar |
| `CLOUDFLARED_PATH` / `TAILSCALE_PATH` | Auto-detected | Optional explicit binary path override for tunnel CLIs |

---

## 🧪 Testing & Verification

```bash
# Strict TypeScript check across all 10 workspace packages
pnpm typecheck

# Run full unit, conformance, security, proxy, CLI, and E2E test suite (15 suites, 44 tests)
pnpm test
```

---

## 📄 License

**MIT License** — free for personal, open-source, and commercial use. See [LICENSE](./LICENSE) for details.
