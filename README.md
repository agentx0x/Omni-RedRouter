<div align="center">

# ◉ Omni-RedRouter

**Lightweight, self-hosted, modular multi-account AI gateway & smart router.**  
*Hard token limits · Zero-drop failover · 100+ providers (WorkBuddy, Inferway, Claude, OpenAI, GLM, local LLMs) · Live animated Command Center.*

[![License: MIT](https://img.shields.io/badge/License-MIT-ef4444.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-22%2B-10b981.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3b82f6.svg)](https://www.typescriptlang.org)
[![Docker](https://img.shields.io/badge/Docker-Alpine%20~110MB-06b6d4.svg)](./Dockerfile)

[Interface Previews](#-live-interface-previews) • [Quick Start (Win / Mac / Linux)](#-installation--quick-start) • [How to Use](#-how-to-use-step-by-step) • [Custom Providers](#-add-your-own-provider-module) • [Docker / VPS](#-docker--lightweight-vps-deployment)

</div>

---

## 📸 Live Interface Previews

### One-Glance Command Center (Dark Mode)
See live token usage, estimated savings, TTFT/success rate, **Traffic River** live routing flow, and **Account Quota Rings** in one view.

<p align="center">
  <img src="./docs/screenshots/overview-dark.png" alt="Omni-RedRouter Overview Dark Mode" width="100%" />
</p>

### Visual Fallback Pipeline (`Routes & Combos`)
Build multi-tier backup playlists (`WorkBuddy → Inferway → GLM`) with animated fiber-optic conduits, live **Preview Failover**, and zero-cost **Dry-Run Simulation**.

<p align="center">
  <img src="./docs/screenshots/routes-combos.png" alt="Omni-RedRouter Routes and Combos Pipeline" width="100%" />
</p>

### Modular Provider & Plugin Store (`100+ Built-in`)
Includes **WorkBuddy / CodeBuddy** (Intl + CN) and **Inferway AI** (dual OpenAI + Anthropic passthrough) out of the box, plus procedural animated emblems, direct provider website links, tier filters, live inline gradient account health testing (`Test All`), and hot-loaded custom YAML/TS plugins.

<p align="center">
  <img src="./docs/screenshots/providers-store.png" alt="Omni-RedRouter Providers and Plugins Store" width="100%" />
</p>

### Custom Endpoints, API Surfaces & Virtual Keys (`Endpoints & Keys`)
Create dedicated **OpenAI**, **Anthropic**, or **Dual** endpoints with per-endpoint token savers, scoped virtual API keys, and copy-ready setup snippets for Claude Code, Cursor, Codex, WorkBuddy, and cURL.

<p align="center">
  <img src="./docs/screenshots/endpoints-keys.png" alt="Omni-RedRouter Endpoints and Keys Studio" width="100%" />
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
| **🛡️ Hard Token Limits & Budget Engine** | Atomically reserves estimated tokens **before** dispatch and clamps `max_tokens` to remaining headroom so configured limits are never crossed. Supports rate (RPM/TPM), rolling (5h), calendar (daily/weekly/monthly UTC), USD, and concurrency caps. |
| **⚡ Seamless Multi-Account Failover (L0/L1/L2)** | Skips near-exhausted accounts (L0), retries transparently before the first byte (L1), and **continues interrupted streams mid-response on the next healthy account (L2)** with atomic tool-call buffering so your coding task never breaks. |
| **🧩 3-Level Modular Provider SDK** | Add new providers with **10 lines of YAML** (Level 1), extend a base adapter (Level 2), or write a full TypeScript module (Level 3). Drop into `plugins/` and it hot-loads with an auto-generated dashboard form — zero restart needed. |
| **🔌 100+ Built-In Providers** | Ships natively with **WorkBuddy / CodeBuddy** (`intl`/`cn`, `11140`/`11128` handling, billing quota sync), **Inferway AI** (dual OpenAI/Anthropic passthrough, `1.5M/day UTC` guard, `15`-concurrency cap), OpenAI, Anthropic, Gemini, Vertex, GLM, MiniMax, Kimi, Kiro, OpenCode Free, DeepSeek, Groq, OpenRouter, Ollama Local, and self-hosted vLLM/llama.cpp. |
| **🌐 Universal API Surfaces** | Single local gateway serving **OpenAI Chat** (`/v1/chat/completions`), **Anthropic Messages** (`/v1/messages`, `count_tokens`), **OpenAI Responses** (`/v1/responses`), **Google Gemini** (`/v1beta/models/*`), plus custom per-endpoint URLs (`/e/{slug}/v1/...`). |
| **🗜️ Built-In Token Savers** | Lossless **RTK** tool-output compressor (strips ANSI noise & collapses duplicate logs), **Caveman** terse-output presets, **Ponytail** minimal-code presets, optional **Headroom** `/v1/compress` hook, and an LRU **Response Cache**. |
| **🪶 Ultra-Lightweight Footprint** | Built on **Hono + Node.js 22+ built-in `node:sqlite`** (WAL mode, zero C++ build tools, zero Chromium in core). Runs in **~95 MB RAM** on a laptop, Raspberry Pi, or a \$4–\$6/mo VPS. |
| **🔭 Observability & Ops** | Live SSE request stream with Attempt Waterfall inspector, **Translator IR Workbench**, **Streaming Playground**, Prometheus `/metrics`, built-in **MCP Server Bridge** (`POST /mcp`), Discord/Telegram/HTTP webhook alerts, and AES-256-GCM encrypted credentials & backups. |

---

## 🚀 Installation & Quick Start

**Prerequisites:**
- **Node.js `22.5+`** (uses native `node:sqlite` — no C++ compiler needed)
- **pnpm `10+`** (`corepack enable` or `npm install -g pnpm`)
- **Git**

### 🪟 Windows (PowerShell)

```powershell
# 1. Clone the repository
git clone https://github.com/agentx0x/Omni-RedRouter.git
cd Omni-RedRouter

# 2. Install pnpm if you don't have it yet
npm install -g pnpm

# 3. Install dependencies & build the dashboard
pnpm install
pnpm --filter @omni/dashboard build

# 4. Start Omni-RedRouter
pnpm start
```

Open **`http://localhost:20128`** in your browser.

---

### 🍎 macOS (Terminal)

```bash
# 1. Install Node.js 22+ if needed (via Homebrew)
brew install node@22 pnpm

# 2. Clone the repository
git clone https://github.com/agentx0x/Omni-RedRouter.git
cd Omni-RedRouter

# 3. Install dependencies & build the dashboard
pnpm install
pnpm --filter @omni/dashboard build

# 4. Start Omni-RedRouter
pnpm start
```

Open **`http://localhost:20128`** in your browser.

---

### 🐧 Linux (Ubuntu / Debian / Arch / VPS)

```bash
# 1. Ensure Node.js 22+ is installed (example for Ubuntu/Debian via NodeSource)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
sudo npm install -g pnpm

# 2. Clone the repository
git clone https://github.com/agentx0x/Omni-RedRouter.git
cd Omni-RedRouter

# 3. Install dependencies & build the dashboard
pnpm install
pnpm --filter @omni/dashboard build

# 4. Start Omni-RedRouter (bind to 0.0.0.0 on a VPS and require API keys)
HOSTNAME=0.0.0.0 PORT=20128 REQUIRE_API_KEY=true pnpm start
```

> **Development mode (with hot-reloading UI):** Run `pnpm dev` in one terminal and `pnpm dev:ui` in a second terminal (UI opens at `http://localhost:5173` proxying to port `20128`).

---

## 📖 How to Use (Step-by-Step)

### Step 1: Connect Your Provider Accounts
1. Open **`http://localhost:20128`** → click **Providers & Plugins** in the sidebar.
2. Click **`+ Connect`** on **WorkBuddy / CodeBuddy**, **Inferway AI**, or any of the 100+ providers.
3. Enter your API key or token (all secrets are encrypted with **AES-256-GCM** in SQLite).
4. Add **multiple accounts** for the same provider if you want automatic load-balancing and quota pooling.
5. Click **Test** on any connected account to verify connectivity and latency.

### Step 2: Create a Fallback Combo ("Backup Playlist")
1. Go to **Routes & Combos**.
2. Name your combo (e.g., `coding-max`) and choose a multi-account strategy (`Priority`, `Quota-Aware`, `Fill-First`, `Round-Robin`, or `Latency-Aware`).
3. Use the **Add a Backup Tier** picker to stack your models:
   - **Tier 1:** `workbuddy/glm-5`
   - **Tier 2:** `inferway/qwen4-35b-a3b-uncensored`
   - **Tier 3:** `opencode/opencode-free-auto`
4. Click **Save Combo**, then click **Simulate** (free dry-run) to verify which account will answer right now.

### Step 3: Set Hard Token Limits
1. Go to **Token Limits**.
2. Choose an **Account** or **Global** scope and set a daily/rolling hard token cap.
3. Omni-RedRouter reserves tokens before every request and seamlessly fails over to your next account before a limit is ever crossed.

### Step 4: Create a Custom Endpoint & API Key
1. Go to **Endpoints & Keys**.
2. Create an endpoint (e.g., slug `coding` → `http://localhost:20128/e/coding/v1`, default model `combo/coding-max`).
3. Click **Generate Key** to mint a scoped `omni_sk_...` key (shown once, stored hashed).
4. Click **Snippets** to copy ready-made config for your tools.

### Step 5: Point Your Coding Tools at Omni-RedRouter

<details>
<summary><b>Claude Code</b></summary>

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="omni_sk_YOUR_KEY"
export ANTHROPIC_MODEL="combo/coding-max"
claude
```
</details>

<details>
<summary><b>Cursor / Cline / Roo Code / Continue</b></summary>

- **Base URL:** `http://localhost:20128/v1` (or `http://localhost:20128/e/coding/v1`)
- **API Key:** `omni_sk_YOUR_KEY`
- **Model:** `combo/coding-max` (or `auto` for Smart Auto-Routing)
</details>

<details>
<summary><b>Codex CLI</b></summary>

```bash
export OPENAI_BASE_URL="http://localhost:20128/v1"
export OPENAI_API_KEY="omni_sk_YOUR_KEY"
codex --model combo/coding-max
```
</details>

<details>
<summary><b>WorkBuddy Desktop (<code>~/.workbuddy/models.json</code>)</b></summary>

```json
{
  "models": [
    {
      "name": "Omni-RedRouter (combo/coding-max)",
      "model": "combo/coding-max",
      "apiBase": "http://localhost:20128/v1/chat/completions",
      "apiKey": "omni_sk_YOUR_KEY",
      "provider": "openai"
    }
  ]
}
```
</details>

---

## 🧩 Add Your Own Provider Module

Whenever you get access to a new AI provider, you don't need to edit core code:

### Option A: From the Dashboard (10 Seconds)
Go to **Providers & Plugins** → click **`+ Add Custom YAML Provider`**, paste a YAML manifest, and click **Validate & Hot-Load**.

### Option B: Drop a YAML File into `plugins/` (or use the CLI)
```bash
# Scaffold a new provider plugin
npx tsx apps/cli/src/index.ts create provider acme

# Run the built-in SDK conformance test suite against it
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
capabilities: [chat, stream, tools]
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
docker compose up -d --build
```

- Uses a multi-stage `node:22-alpine` image (`~110 MB`, non-root user, built-in `/api/health` check, `384 MB` memory cap).
- For HTTPS with SSE streaming (buffering disabled), see [`deploy/Caddyfile.example`](./deploy/Caddyfile.example).

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `20128` | HTTP server port (Dashboard + Proxy + Admin API) |
| `HOSTNAME` | `127.0.0.1` | Bind address (set `0.0.0.0` in Docker / VPS) |
| `DATA_DIR` | `./data` | SQLite database (`omni.sqlite`) and auto-generated AES master key |
| `PLUGINS_DIR` | `./plugins` | Hot-watched folder for user `.provider.yaml` / `.provider.mjs` modules |
| `REQUIRE_API_KEY` | `false` (auto `true` if non-localhost) | Require Bearer `omni_sk_...` key on `/v1/*` and `/e/*` |
| `OMNI_MASTER_KEY` | Auto-generated | Optional 64-char hex AES-256-GCM master key for credential encryption |

---

## 🧪 Testing & Verification

```bash
# Strict TypeScript check across all 12 workspace packages
pnpm typecheck

# Run full unit, conformance, and E2E test suite
pnpm test
```

---

## 📄 License

**MIT License** — free for personal, open-source, and commercial use. See [LICENSE](./LICENSE) for details.
