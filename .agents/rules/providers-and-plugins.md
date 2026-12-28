---
trigger: glob
globs: providers/**, plugins/**, packages/provider-sdk/**
description: Rules for authoring and maintaining modular provider plugins and SDK adapters.
---

# Provider Modules & Plugin SDK Rules

## 3-Level Modular Architecture
- Follow `@omni/provider-sdk` levels:
  - **Level 1**: Declarative `*.provider.yaml` in `plugins/` (for standard OpenAI/Anthropic/Gemini-compatible upstreams).
  - **Level 2**: Extend a base adapter when only headers, auth, or error mapping differ.
  - **Level 3**: Full TypeScript module (like `providers/workbuddy` and `providers/inferway`) for custom OAuth flows, billing quota sync, or dual-surface passthrough.
- Keep all provider-specific error codes, rate-limit headers, and quota formulas inside the provider package—never leak them into `packages/core` or `apps/gateway`.

## Manifest & UX Completeness
- Populate `manifest.id`, `manifest.name`, `manifest.tier`, `manifest.category`, `manifest.authModes`, `manifest.authFields`, and `manifest.capabilities` completely so the dashboard can auto-generate credential forms, auth chips, and tier filters.
- Write concise, meaningful `manifest.description` text (avoid generic boilerplate like `"Modular apikey provider (...)"`).
- Implement `healthCheck` to return `{ ok, latencyMs, message }` cleanly without throwing raw unhandled exceptions or exposing credentials in `message`.

## Testing
- Add or update Vitest tests under the provider's `tests/` directory (e.g., `providers/<name>/tests/*.test.ts`) covering request encoding, error classification, and quota/health parsing.
- Run `pnpm test` and `pnpm typecheck` before finishing.
