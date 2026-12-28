---
trigger: glob
globs: apps/gateway/**, packages/core/**, packages/db/**, packages/surfaces/**, packages/middleware/**
description: Rules for the gateway server, routing core, SQLite storage, API surfaces, and token-saver middleware.
---

# Gateway, Core Routing & Storage Rules

## Hard Budgets & Failover Integrity
- **Atomic Budget Reservation**: Hard-mode budgets must reserve estimated tokens/USD *before* upstream dispatch, clamp `max_tokens` to remaining headroom, and reconcile actual usage (or release on failure) in `finally` paths.
- **L0 / L1 / L2 Failover**:
  - L0: Skip accounts in drain/exhausted/open-breaker states.
  - L1: Transparent pre-first-byte retry/failover across healthy accounts and combo targets.
  - L2: Stream Continuation Engine must buffer tool calls atomically so broken/partial tool JSON is never emitted to clients mid-failover.
- **Error Classification**: Map upstream HTTP statuses (401/403, 429 + `retry-after`, 5xx, timeout, context overflow) accurately so circuit breakers and failovers trigger appropriately.

## API Surfaces & Compatibility
- Maintain protocol compatibility across all exposed surfaces:
  - OpenAI Chat (`/v1/chat/completions`, `/v1/models`) & Responses (`/v1/responses`)
  - Anthropic Messages (`/v1/messages`, `count_tokens`)
  - Google Gemini (`/v1beta/models/*`)
  - Scoped custom endpoints (`/e/{slug}/...`)
- Keep SSE streams resilient with keepalive comments during failover and proper `[DONE]` / final event framing.

## Database (`@omni/db`)
- Use `node:sqlite` in WAL mode with parameterized prepared statements—never interpolate user input into SQL strings.
- Keep schema migrations backward-compatible with existing local `omni.sqlite` files.

## Required Verification
- Run `pnpm typecheck` and `pnpm test` after every backend/core/surface/db change.
