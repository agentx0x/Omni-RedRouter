# Omni-RedRouter Security & Remote Access Guide

Omni-RedRouter uses a **Zero-Bypass, Defense-in-Depth** security model designed for both local workstations and remote VPS deployments.

## 1. Zero-Bypass Access Control

- **Default-Deny Admin Control Plane**: Every `/api/admin/*` route (including `/api/admin/events` SSE) requires an authenticated, server-side revocable SQLite session cookie (`HttpOnly; SameSite=Strict`) or an `admin`-scoped Virtual API Key.
- **Role-Based Access Control (RBAC)**:
  - `viewer`: Read-only access to overview, logs, and status endpoints.
  - `operator`: Operational mutations (accounts, combos, endpoints, API keys, budgets, dry-run). Cannot manage users, export/import backups, write YAML plugins, apply updates, or control tunnels/security config.
  - `admin`: Full control (last remaining admin account cannot be deleted).
- **Universal Proxy Auth**: All API surfaces (`/v1/chat/completions`, `/v1/messages`, `/v1/messages/count_tokens`, `/v1/models`, `/v1/responses`, `/v1beta/models/*`, `/e/:slug/*`, `/mcp`, `/metrics`) enforce Virtual API Key verification, endpoint scoping, scope checks (`chat`, `models`, `mcp`, `metrics`, `admin`), IP/CIDR allowlists, `endpoint.enabled`, and `endpoint.allowedModels`.
- **No Localhost Tunnel Bypass**: Whenever traffic arrives over a tunnel or forwarded proxy header (`CF-Connecting-IP`, `Tailscale-Funnel-Request`, `X-Forwarded-For`, or non-loopback `Host`), API key authentication is **always** enforced regardless of local settings.

## 2. Split-Plane Tunnel Isolation

By default (`allowRemoteAdmin: false`), Omni-RedRouter separates the **Public API Plane** from the **Private Admin Plane**:

| Plane | Exposed Over Public Tunnel? | Access Method |
|---|---|---|
| **Public API** (`/v1/*`, `/e/*`, `/v1beta/*`) | Yes (HTTPS + valid `omni_sk_*` key) | Cloudflare Quick/Named Tunnel, Tailscale Funnel, or VPS Caddy |
| **Admin Dashboard & Control** (`/api/admin/*`, `/`, `/mcp`, `/metrics`) | **Blocked (`403`)** by default | Localhost (`127.0.0.1:20128`) or **Tailscale Serve** (private Tailnet) |

If you explicitly enable remote Admin over a public tunnel in **Settings & Ops → Security**, TOTP 2FA is required by default (`require2faForRemoteAdmin: true`).

## 3. Built-in Safe Tunnels

Start and stop tunnels from **Settings & Ops → Remote access & safe tunnels** or via CLI (`omni tunnel start ...`):

1. **Cloudflare Quick Tunnel (`cloudflared`)**: Instant `https://*.trycloudflare.com` URL with zero account or port forwarding.
2. **Cloudflare Named Tunnel (`cloudflared`)**: Permanent custom domain (`api.yourdomain.com`) with Cloudflare DDoS/WAF protection. The tunnel token is stored AES-256-GCM encrypted in SQLite and passed via `TUNNEL_TOKEN` env var (never CLI arguments).
3. **Tailscale Serve (Private — Recommended for personal/team)**: Exposes `https://<node>.ts.net` exclusively inside your private Tailnet—invisible to the public internet.
4. **Tailscale Funnel (Public HTTPS)**: Exposes `https://<node>.ts.net` publicly with automatic Split-Plane Admin lock.

## 4. Additional Hardening Layers

- **HKDF Key Separation**: Session signing keys are derived via HKDF-SHA256 from `OMNI_MASTER_KEY` (or overridden via `OMNI_SESSION_SECRET`).
- **Pure-Node TOTP 2FA (RFC 6238)**: Compatible with Google Authenticator, Authy, and 1Password with zero native addons.
- **Brute-Force & Key-Flood Lockout**: Locks login after 5 failed attempts (`429` + `Retry-After`) and blocks IPs flooding invalid API keys (20 failures / 5 min), firing optional Discord/Telegram security alerts.
- **Web & SSRF Protection**: DNS Rebinding `Host` allowlist (`421`), Strict CORS & CSRF Origin/Sec-Fetch-Site verification (`403`), request body size caps (`413`), CSP & security headers, and DNS-resolving SSRF guard on YAML plugins and alert webhooks.
- **Security Audit Log**: Persists logins, failures, role denials, key changes, backups, plugin writes, and tunnel toggles in SQLite (`security_audit_logs`).
