---
trigger: always_on
description: Core architecture, TypeScript, lightweight runtime, and security rules for Omni-RedRouter.
---

# Omni-RedRouter Core & Security Rules

## Runtime & Footprint
- Target **Node.js 22.5+** and **pnpm workspaces** (`packages/*`, `providers/*`, `apps/*`).
- **Do not add native C++ addons** (`better-sqlite3`, `bcrypt`, `sharp`, etc.) or Chromium/Puppeteer dependencies. Use Node's built-in `node:sqlite`, `node:crypto`, and pure JS/TS libraries.
- Respect `tsconfig.base.json`: `strict: true`, `noUncheckedIndexedAccess: true`, ESM (`"type": "module"`). Handle possibly-`undefined` array/record lookups safely instead of silencing with `any`.

## Architecture Boundaries
- Keep provider-specific behavior inside `providers/*` or `plugins/` using `@omni/provider-sdk`. Never add provider ID `if/else` hacks in `packages/core` or `apps/gateway`.
- Keep format conversion hub-and-spoke through canonical IR (`@omni/surfaces` ↔ `@omni/provider-sdk`).
- Validate all external HTTP, admin API, and plugin YAML inputs with **Zod**.

## Security & Secrets
- Encrypt stored credentials using the existing AES-256-GCM layer in `@omni/db` (`OMNI_MASTER_KEY`).
- Never log, return in HTTP error bodies, or commit secrets, bearer tokens, cookies, `.env`, or `apps/gateway/data/*.sqlite*`.
- Never disable auth/key checks or bypass budget/rate-limit enforcement.

## Verification & Commits
- Run `pnpm typecheck` and `pnpm test` after backend/package changes.
- Run `pnpm --filter @omni/dashboard typecheck` and `pnpm --filter @omni/dashboard build` after dashboard changes.
- Use Conventional Commits (`feat(...)`, `fix(...)`, `refactor(...)`, `docs(...)`).
