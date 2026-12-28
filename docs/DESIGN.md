# Omni-RedRouter: Feature & Technical Design Guide

A self-hosted, modular, multi-account AI gateway, built as a 9Router alternative that goes further.

> [!NOTE]
> This is the plan for review. Nothing has been built yet. The decisions I need from you are listed in [§20](#20-decisions-needed-from-you).

---

## 0. TL;DR

Omni-RedRouter gives you one local endpoint (OpenAI, Anthropic and Gemini compatible) in front of all your providers and accounts. It:

1. **Routes** every request to the best account using pools, combos and model-equivalence groups.
2. **Enforces token and cost limits** at every level (account, key, endpoint, provider, global). It reserves budget *before* sending, so a hard limit is never crossed.
3. **Fails over without dropping the task.** It retries before the first byte is sent, and if a stream dies halfway, the **Stream Continuation Engine** resumes the answer on the next account in the same response stream.
4. **Loads provider modules as plugins.** Drop a module (or a 10-line YAML file) into `plugins/`. It's validated and hot-loaded, its settings form shows up in the dashboard, and it can take traffic right away.
5. **Runs a modern dashboard**: shadcn/ui, live traffic, quota rings, a visual drag-and-drop route builder, and a request inspector with an attempt timeline.

### What 9Router has vs what we add

| Area | 9Router | Omni-RedRouter |
|---|---|---|
| Fallback | Combo chain on error or quota | Combo chain **plus** same-model/other-account first, model-equivalence groups, and conditional edges (on 429, latency, cost) |
| Mid-stream failure | Request fails | **Stream continuation**: the partial answer is kept and resumed on the next account in the same SSE stream |
| Limits | Quota tracking and countdown | **Budget reservation engine**: multi-window, multi-scope, hard/soft modes, `max_tokens` clamping, drain mode |
| Providers | Built in to core | **Plugin SDK** with 3 levels (YAML → extend a base adapter → full module), hot reload, conformance test kit, scaffold CLI |
| Endpoints | One `/v1` | **User-created endpoints**, each with its own keys, combo, savers and limits, on several API surfaces |
| Translation | Per-pair translators | **Hub-and-spoke IR**: N inbound + M outbound adapters instead of N×M translators |
| Dashboard | Functional | Mission control, live flight board, React Flow route builder, ⌘K, request replay, dry-run simulator |
| Ops | Logs | OpenTelemetry traces (one span per attempt), Prometheus metrics, alerts (Telegram/Discord/webhook) |

---

## 1. Goals and non-goals

**Goals**
- Match all of 9Router's core features: universal endpoint, format translation, multi-account, combos, quota tracking, OAuth refresh, token savers, analytics, request logs, Docker/npm deploy.
- Use a **modular provider architecture**, so adding a provider never touches core code.
- **Never cross a configured hard limit.** Fall back smoothly, and never lose in-flight work.
- Ship a dashboard that is good to use: fast, keyboard-first, real-time, dark-mode first.
- Run as a single process on a single port with zero external dependencies by default (SQLite). Scale up with Postgres/Redis when needed.

**Non-goals (for v1)**
- A hosted SaaS or billing for other people.
- Training, fine-tuning or model hosting. We route; we don't serve models. Self-hosted servers like vLLM and llama.cpp plug in as providers.

---

## 2. Core concepts

| Concept | Meaning |
|---|---|
| **Provider module** | Code or a manifest that knows how to talk to one upstream (e.g. `anthropic`, `glm`, `openrouter`). Installed as a plugin. |
| **Connection / Account** | One set of credentials for a provider (API key, OAuth session). A provider can have many accounts. |
| **Model** | A provider-specific model id, e.g. `glm/glm-5.1`. |
| **Model family (equivalence group)** | A canonical model served by several providers, e.g. `family:claude-sonnet-4.5` → Anthropic API, Claude Code, Copilot, Kiro, Vertex. |
| **Pool** | A set of accounts that can serve a target, plus a selection strategy. |
| **Combo (Route)** | A named fallback graph of targets (models, families, pools) with conditions. Exposed as a model name, e.g. `combo/coding-max`. |
| **Endpoint** | A public API you create: slug, enabled surfaces, default combo, savers, limits, keys. |
| **API key (virtual key)** | A key issued by Omni to a client/tool, with scopes, budgets, expiry and an IP allowlist. |
| **Budget** | A limit (tokens / requests / USD) over a window (rate, rolling, calendar), attached to a scope. |
| **Session** | A conversation identity used for sticky routing (prompt-cache hits) and continuation. |
| **IR** | Internal Representation: the single canonical request/event format every adapter converts to and from. |

---

## 3. Feature specification

Priority: **P1** = MVP, **P2** = v1.0, **P3** = later.

### 3.1 Gateway and API surfaces
| Feature | Pri |
|---|---|
| OpenAI Chat Completions surface `/v1/chat/completions`, `/v1/models` | P1 |
| Anthropic Messages surface `/v1/messages` (+ `count_tokens`), so Claude Code can point at it directly | P1 |
| OpenAI Responses surface `/v1/responses` (Codex-style clients) | P2 |
| Gemini surface `/v1beta/models/*:generateContent` / `:streamGenerateContent` | P2 |
| Embeddings, audio (STT/TTS) and images routing through the same pools | P2/P3 |
| Per-endpoint base paths `/e/{slug}/v1/...` that expose all surfaces | P1 |
| SSE streaming with keepalive comments during failover | P1 |
| Tool calling, vision, reasoning/thinking passthrough, prompt-cache passthrough | P1 |

### 3.2 Routing and multi-account
| Feature | Pri |
|---|---|
| Multiple accounts per provider; enable/disable; priority drag-reorder | P1 |
| Selection strategies: `priority`, `round-robin`, `weighted`, `least-used`, `quota-aware` (most headroom), `fill-first` (drain subscriptions before resets), `latency-aware`, `cost-optimized` | P1/P2 |
| Combos with ordered fallback steps and per-step conditions | P1 |
| Model-equivalence groups (same model, any provider) | P2 |
| Sticky sessions (same conversation → same account for cache hits) with automatic migration on failover | P1 |
| Per-account × model circuit breakers, cooldown that honors `retry-after` | P1 |
| Dry-run simulator: "which account would serve this right now, and why" | P2 |
| Auto-router (`model: auto`): pick a cheap or strong model from request heuristics | P3 |
| Shadow / A-B traffic to compare models | P3 |

### 3.3 Limits, quotas and budgets
| Feature | Pri |
|---|---|
| Budgets on scopes: account, provider, model, API key, endpoint, combo, global | P1 |
| Windows: rate (RPM/TPM), rolling (e.g. 5h), calendar (daily/weekly/monthly with reset time + timezone) | P1 |
| Units: tokens (input/output/total), requests, USD | P1 |
| **Hard mode**: reserve before dispatch, clamp `max_tokens`, continue elsewhere. Never exceeds the limit. | P1 |
| **Soft mode**: allow in-flight overshoot; block new requests | P1 |
| Drain threshold (e.g. 85%): no new sessions, existing sticky sessions finish | P1 |
| Upstream quota sync from rate-limit headers and provider quota APIs | P2 |
| Learned quotas (infer a limit from 429 history when none is published) | P2 |
| Reset countdowns, projected exhaustion time ("runs out in ~2h at current pace") | P2 |

### 3.4 Resilience and continuity
| Feature | Pri |
|---|---|
| Pre-first-byte transparent failover | P1 |
| Error classification → retry / failover / return-to-client | P1 |
| **Stream Continuation Engine** (mid-stream resume on another account) | P2 |
| Atomic tool-call buffering (partial tool calls never leak to the client) | P2 |
| Cross-provider sanitizer (thinking signatures, tool-call id formats, unsupported params) | P1 |
| Global request deadline and max-attempt caps | P1 |

### 3.5 Providers and plugins
| Feature | Pri |
|---|---|
| Plugin SDK (`@omni/provider-sdk`) with `defineProvider()` | P1 |
| Level 1: declarative YAML providers (`extends: openai-compatible`) | P1 |
| Level 2: extend base adapters (OpenAI-, Anthropic-, Gemini-compatible) and override hooks | P1 |
| Level 3: full custom module (custom auth, custom wire protocol) | P1 |
| Hot reload from `plugins/` and `~/.omni/plugins` | P2 |
| Dashboard forms auto-generated from the module's Zod schema | P1 |
| `omni create provider` scaffold + `omni test provider` conformance suite | P2 |
| OAuth flows (PKCE, device code) with automatic token refresh | P2 |
| Other plugin types: middleware, notifier, exporter, auth | P3 |

### 3.6 Token savers and middleware
| Feature | Pri |
|---|---|
| Tool-output compressor (RTK-style: git status/diff, ls/tree/find, test runners, logs, dedup) | P2 |
| Terse-output prompt presets (Caveman-style) and "minimal code" presets | P2 |
| External compressor hook (Headroom-style `/compress`, fails open) | P3 |
| Per-request bypass header `X-Omni-Savers: off` | P2 |
| Prompt injection presets per endpoint (system prompt prefix/suffix) | P2 |
| PII/secret redaction before upstream | P3 |
| Semantic/exact response cache | P3 |

### 3.7 Observability, analytics, ops
| Feature | Pri |
|---|---|
| Usage analytics by provider / model / account / key / endpoint | P1 |
| Cost: actual vs list price ("saved" metric), token-saver savings | P2 |
| Request logs with attempt timeline; replay in the playground | P1/P2 |
| OpenTelemetry traces, Prometheus `/metrics`, structured logs | P2 |
| Alerts: account exhausted, needs re-auth, circuit open, budget at X% | P2 |
| Encrypted backup/export/import; optional sync (S3/Git/WebDAV) | P2 |
| One-click CLI tool setup (Claude Code, Codex, Cursor, Cline, OpenCode, Continue...) | P2 |
| Multi-user + RBAC (admin / operator / viewer) | P3 |

---

## 4. Architecture

```mermaid
flowchart LR
  subgraph Clients
    CC["Claude Code"]
    CX["Codex / Cursor / Cline"]
    APP["Your apps / scripts"]
  end

  subgraph Gateway["Omni-RedRouter process (single port)"]
    direction TB
    SURF["Inbound surfaces: OpenAI, Anthropic, Responses, Gemini"]
    AUTH["Auth and endpoint policy"]
    PIPE["Middleware pipeline: savers, prompts, redaction"]
    ROUTER["Router: plan builder and selection strategies"]
    BUDGET["Budget engine: reserve, clamp, commit"]
    EXEC["Executor: attempts, circuit breakers, continuation"]
    REG["Plugin registry: provider modules, hot reload"]
    METER["Metering, logs, traces"]
    ADMIN["Admin API (typed, OpenAPI)"]
    UI["Dashboard SPA (static)"]
  end

  subgraph Storage
    DB[("SQLite or Postgres")]
    KV[("In-memory or Redis counters")]
  end

  subgraph Upstreams
    P1["Anthropic / Claude Code"]
    P2["OpenAI / Codex"]
    P3["Gemini / Vertex"]
    P4["GLM, MiniMax, Kimi, DeepSeek"]
    P5["OpenRouter, Groq, local vLLM..."]
  end

  CC --> SURF
  CX --> SURF
  APP --> SURF
  SURF --> AUTH --> PIPE --> ROUTER --> BUDGET --> EXEC
  EXEC --> REG
  REG --> P1
  REG --> P2
  REG --> P3
  REG --> P4
  REG --> P5
  EXEC --> METER
  BUDGET <--> KV
  METER --> DB
  ADMIN <--> DB
  UI --> ADMIN
```

**Key design choices**
- **Hub-and-spoke translation via the IR.** Inbound surfaces decode client formats into the IR. Provider modules encode the IR into the upstream wire format and decode upstream streams back into IR events. Adding a provider never needs new translators for each client format.
- **The data plane and control plane share a process but stay logically separate.** `/v1/*` (hot path) never waits on dashboard work. The admin API and dashboard live under `/api/admin/*` and `/`.
- **Everything is a plugin, built-in providers included.** First-party providers are ordinary modules loaded the same way as user modules. That keeps the SDK honest.

---

## 5. Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant S as Surface
  participant R as Router
  participant B as Budget
  participant E as Executor
  participant A as Account A
  participant X as Account B

  C->>S: POST /v1/messages (stream)
  S->>S: auth key, resolve endpoint, decode to IR
  S->>R: IR request + session id
  R->>R: build plan (combo, pools, strategy order)
  R->>B: reserve(estimate) for candidate A
  B-->>R: ok, clamp max_tokens to headroom
  R->>E: execute(plan)
  E->>A: upstream request
  A-->>E: 429 before first token
  E->>B: release A, mark cooldown
  E->>B: reserve for B
  E->>X: upstream request
  X-->>E: stream events
  E-->>S: IR events
  S-->>C: SSE in client format
  Note over E,X: if B dies mid-stream, continuation resumes on the next candidate
  E->>B: commit actual usage
  E->>E: emit trace, usage event, log
```

---

## 6. Unified IR and format translation

### 6.1 IR request (simplified)
```ts
interface IRRequest {
  model: string;                 // resolved target, e.g. "glm/glm-5.1"
  system?: IRContent[];
  messages: IRMessage[];         // role: user | assistant | tool
  tools?: IRTool[];
  toolChoice?: 'auto' | 'none' | 'required' | { name: string };
  maxOutputTokens?: number;
  temperature?: number; topP?: number; stop?: string[];
  reasoning?: { effort?: 'low' | 'medium' | 'high'; budgetTokens?: number };
  responseFormat?: { type: 'text' | 'json' | 'json_schema'; schema?: unknown };
  cache?: { breakpoints: number[] };       // prompt-cache hints
  metadata: { sessionId?: string; endpointId: string; apiKeyId: string; requestId: string };
  passthrough?: Record<string, unknown>;   // provider-specific extras
}
```

### 6.2 IR stream events
```ts
type IREvent =
  | { type: 'start'; id: string; model: string }
  | { type: 'text.delta'; index: number; text: string }
  | { type: 'reasoning.delta'; index: number; text: string; signature?: string }
  | { type: 'tool.start'; index: number; id: string; name: string }
  | { type: 'tool.delta'; index: number; argsJson: string }
  | { type: 'tool.end'; index: number }
  | { type: 'usage'; input: number; output: number; cacheRead?: number; cacheWrite?: number; reasoning?: number }
  | { type: 'finish'; reason: 'stop' | 'length' | 'tool_calls' | 'content_filter' }
  | { type: 'error'; class: ErrorClass; retryable: boolean; retryAfterMs?: number; raw?: unknown };
```

### 6.3 Cross-provider sanitizer
Runs whenever a request goes to a provider other than the one that produced earlier turns:
- **Thinking blocks**: never forward provider A's signed thinking to provider B. Convert the text to plain context or drop it, per policy.
- **Tool-call ids**: normalize to each provider's format (some need short alphanumeric ids, Gemini matches by name/order) and keep a stable mapping, so the client sees its original ids.
- **Unsupported params**: drop or translate (e.g. `reasoning.effort` → `budgetTokens`) based on the module's declared capabilities.
- **Content types**: images as URL or base64 per provider; PDFs/files where supported, otherwise return a clear error.

---

## 7. Routing engine

### 7.1 Building the plan
For each request the router produces an ordered list of **candidates** `(account, model)`:

1. Resolve the requested model: a direct model (`glm/glm-5.1`), an alias, a family (`family:claude-sonnet-4.5`), or a combo (`combo/coding-max`).
2. Expand each combo step into candidates using its pool and strategy.
3. Filter out candidates with an open circuit, insufficient budget headroom, a missing capability (tools, vision, context length), or disabled/needs-reauth status.
4. Apply **session affinity**: if this session was last served by account X and X is still healthy, move X to the front.
5. Apply the **failover preference order** (configurable):
   1. Same model, another account of the same provider (best continuity, same tokenizer and style).
   2. Same model family, another provider.
   3. Next combo step.

### 7.2 Combo definition (stored in DB, editable visually or as YAML)
```yaml
name: coding-max
sticky: session            # keep a conversation on one account (prompt-cache hits)
continuation: full         # off | text-only | full
deadlineMs: 600000
steps:
  - target: family:claude-sonnet-4.5
    pool: { strategy: fill-first, providers: [claude-code, anthropic, copilot] }
    failoverOn: [rate_limit, quota_exhausted, overloaded, server_error, timeout, auth_invalid]
  - target: glm/glm-5.1
    pool: { strategy: quota-aware }
    budget: { usdPerDay: 2 }
  - target: kr/claude-sonnet-4.5
    when: { latencyP95Ms: { lt: 20000 } }   # conditional edge
```

### 7.3 Error classification
| Class | Examples | Action |
|---|---|---|
| `rate_limit` | 429 with short `retry-after` | Cooldown account × model, fail over |
| `quota_exhausted` | 429/402 "usage limit", subscription window used up | Mark exhausted until the reset time, fail over |
| `overloaded` | 529, 503 | Short cooldown, fail over |
| `server_error` | 500, 502, 504 | Count toward circuit, fail over |
| `timeout` / `network` | TTFB timeout, ECONNRESET | Fail over |
| `auth_invalid` | 401/403, refresh failed | Try one token refresh, then mark "needs re-auth", alert, fail over |
| `context_length` | Prompt too long | Fail over **only** to candidates with a larger context window |
| `bad_request` | Invalid schema/params | **Return to client** (another provider will fail the same way) |
| `content_filter` | Safety refusal | Configurable: return to client (default) or fail over |

Provider modules can override classification (`classifyError`) because upstreams phrase errors differently.

### 7.4 Health: circuit breakers
Each `account × model` pair has a breaker: **closed → open** after N failures in a window (or right away on `quota_exhausted`). Cooldown uses `retry-after` / reset headers if present, otherwise exponential backoff. After the cooldown it goes **half-open**, lets one probe request through, and closes on success.

---

## 8. Token limits and budget engine

This is what makes "never cross the limit, but never stop working" possible.

### 8.1 Budget model
```yaml
budgets:
  - scope: account:anthropic/work-1
    mode: hard                       # hard = never exceed; soft = in-flight may overshoot
    drainAt: 0.85                    # stop new sessions at 85%
    windows:
      - { kind: rate,     per: 1m,  rpm: 50, tpm: 400000 }
      - { kind: rolling,  period: 5h, tokens: 4000000 }
      - { kind: calendar, period: week, resetAt: "mon 00:00", tz: "Asia/Dhaka", tokens: 40000000 }
  - scope: apikey:cursor-laptop
    mode: hard
    windows:
      - { kind: calendar, period: month, usd: 30 }
  - scope: global
    windows:
      - { kind: calendar, period: day, usd: 10 }
```
Provider modules ship **default windows** (e.g. a 5-hour rolling window plus a weekly one for subscription-style providers), which you can override per account.

### 8.2 Reservation algorithm (hard mode)
```
estIn  = countTokens(request)            // model-family tokenizer, prefix-cached; +5% safety margin
estOut = min(request.maxOutputTokens ?? model.defaultMax, p95Output(apiKey, model))

for candidate in plan:
    scopes   = [account, provider, model, apiKey, endpoint, combo, global]
    headroom = min over all windows in scopes of (limit - used - reserved)
    if headroom < estIn + MIN_OUTPUT_FLOOR:   continue        // skip, try the next candidate
    reserve(candidate, estIn + min(estOut, headroom - estIn))  // atomic across all scopes
    request.maxOutputTokens = min(requested, headroom - estIn) // clamp output so the limit can't be crossed
    dispatch(candidate)
    break

on usage event:  commit(actual); release(reserved - actual)
on finish=length caused by the clamp (not the user's own max_tokens):
    → continuation on the next candidate (see §9), so the task completes
```
- **Atomicity**: an in-process lock per counter by default; a Redis Lua script in cluster mode.
- **Rolling windows** use per-minute buckets (rolling sum over N buckets). Calendar windows reset on a cron + timezone.
- **USD budgets** convert tokens with the module's pricing table (input, output, cache read/write and reasoning priced separately).

### 8.3 Keeping counters honest
- **Commit actual usage** from upstream `usage` events (estimates are only for reservation).
- **Upstream sync**: modules parse rate-limit headers (e.g. remaining tokens and reset time) and optional quota APIs, and correct local counters when the upstream knows better.
- **Learned limits**: if an account returns `quota_exhausted` at a usage level we didn't know about, record it as an inferred limit (shown with an "inferred" badge) and use it next time.

---

## 9. Seamless failover: the Stream Continuation Engine

Goal: **the client's current task never breaks** when an account fails or runs out.

### 9.1 Three levels of protection
| Level | When | What happens | Client sees |
|---|---|---|---|
| **L0 Prevent** | Before dispatch | The budget engine skips accounts without headroom; drain mode routes new sessions away from near-exhausted accounts | Nothing |
| **L1 Transparent retry** | Failure before the first content token | Retry on the next candidate; SSE keepalive comments hold the connection open | Slightly slower first token |
| **L2 Continuation** | Failure or clamp **mid-stream** | Keep the partial output, ask the next candidate to continue it, and splice the result into the **same** stream | One uninterrupted answer |

Because coding agents resend the full history on every turn, switching accounts **between** turns is already seamless once the sanitizer (§6.3) has run. L2 covers the hard case: failure *inside* a turn.

### 9.2 How L2 works
```mermaid
stateDiagram-v2
  [*] --> Dispatching
  Dispatching --> Streaming: first token
  Dispatching --> Dispatching: pre-token error, next candidate (L1)
  Streaming --> Completed: finish stop or tool_calls
  Streaming --> Continuing: error mid-stream or finish length from clamp
  Continuing --> Streaming: next candidate accepted continuation
  Continuing --> Failed: no candidates left or deadline hit
  Completed --> [*]
  Failed --> [*]
```

1. **Journal.** The executor records every IR event already sent to the client (text, finished tool calls, reasoning).
2. **Build the continuation request** = original request + an assistant turn holding the partial output:
   - Providers that support **assistant prefill** (e.g. Anthropic-style): send the partial text as the start of the assistant message, and the model continues mid-sentence.
   - Providers without prefill: add the partial assistant message plus a short system note: *"Continue exactly where the previous response stopped. Do not repeat anything."*
3. **Overlap trimming.** Compare the start of the new output with the end of the journal (longest suffix/prefix match, up to ~300 chars) and drop any duplicate.
4. **Splice.** The new events are re-indexed (content block indices, message ids) so the client sees one continuous message: one `message_start`, monotonic indices, and a single final `usage` that sums all segments.
5. **Tool calls are atomic.** In `full` mode, tool-call argument deltas are buffered until `tool.end` before they're sent. If a failure hits in the middle of a tool call, the partial call is thrown away and regenerated by the next candidate, so the client never gets broken JSON.
6. **Reasoning.** Thinking from provider A is never sent to provider B with a signature. It's passed as plain text or dropped.
7. **Preference.** For a continuation, the router strongly prefers **the same model on another account**, which gives near-identical style and tokenizer. Switching to another model is only used after that.

**Modes per endpoint/combo:** `off` (L1 only), `text-only` (continue text; restart turns that contain tool calls), `full` (default).

> [!IMPORTANT]
> Continuation across *different* models can shift style slightly at the join. That's why the order prefers same model → same family → next combo step, and why the join point is recorded in the request inspector.

---

## 10. Modular provider system

### 10.1 Three levels of module
| Level | You write | Good for |
|---|---|---|
| **1. Declarative** | ~10 lines of YAML | Any OpenAI-, Anthropic- or Gemini-compatible API (most new providers) |
| **2. Extend** | A small TS file overriding a few hooks | Compatible APIs with quirks (custom headers, odd errors, quota headers) |
| **3. Full module** | A complete TS module | Custom auth (OAuth/device code), custom wire protocols, special quota APIs |

**Level 1 example** (`plugins/acme.provider.yaml`):
```yaml
id: acme
name: Acme AI
extends: openai-compatible
baseUrl: https://api.acme.ai/v1
auth: { kind: apiKey, header: Authorization, prefix: "Bearer " }
models: { fetch: /models }
tier: cheap
quota:
  fromHeaders: { remainingTokens: x-ratelimit-remaining-tokens, resetTokens: x-ratelimit-reset-tokens }
```

**Level 2/3 example** (`plugins/acme/index.ts`):
```ts
import { defineProvider, openAICompatible, z } from '@omni/provider-sdk';

export default defineProvider({
  manifest: {
    id: 'acme', name: 'Acme AI', version: '1.0.0', sdk: '^1',
    icon: './acme.svg', tier: 'cheap',
    capabilities: ['chat', 'stream', 'tools', 'vision'],
  },
  auth: {
    kind: 'apiKey',
    schema: z.object({
      apiKey: z.string().min(10).describe('API key'),           // rendered as a secret field
      baseUrl: z.string().url().default('https://api.acme.ai/v1'),
      region: z.enum(['us', 'eu']).default('us'),
    }),
  },
  models: {
    fetch: true,
    static: [{ id: 'acme-large', family: 'acme-large', context: 256_000,
               pricing: { inputPerM: 0.5, outputPerM: 1.5 } }],
  },
  quota: {
    defaults: [{ kind: 'rolling', period: '5h', tokens: 2_000_000 }],
  },
  ...openAICompatible({
    headers: (cred) => ({ 'X-Acme-Region': cred.region }),
  }),
  classifyError(res) {
    if (res.status === 402) return 'quota_exhausted';
  },
});
```

### 10.2 Full module contract
```ts
interface ProviderModule {
  manifest: ProviderManifest;                 // id, version, sdk range, capabilities, tier, icon
  auth: AuthSpec;                             // apiKey | oauth-pkce | device-code | none | custom
  models: ModelSpec;                          // static list and/or fetch(), families, pricing, context
  chat(req: IRRequest, ctx: CallContext): AsyncIterable<IREvent>;
  embed?(req: IREmbedRequest, ctx: CallContext): Promise<IREmbedResult>;
  audio?: { transcribe?: Fn; speak?: Fn };
  images?: { generate?: Fn };
  countTokens?(req: IRRequest, ctx: CallContext): Promise<number>;
  quota?: QuotaSpec;                          // default windows, fromHeaders(), fetch()
  classifyError?(e: UpstreamError): ErrorClass | undefined;
  refreshAuth?(cred: Credential, ctx: Ctx): Promise<Credential>;
  healthCheck?(ctx: CallContext): Promise<HealthResult>;
  lifecycle?: { onLoad?(); onUnload?(); onConnectionAdded?(conn) };
}
```
`CallContext` gives modules a pooled HTTP client (undici, with per-connection proxy support), the decrypted credential, a logger, an abort signal and a metrics hook. Modules never see other accounts' secrets.

### 10.3 Plugin lifecycle (how a new module goes live)
```mermaid
flowchart LR
  A["Drop module in plugins/ or install from npm, URL or the dashboard"] --> B["Registry detects change (file watcher)"]
  B --> C["Validate manifest and SDK version (Zod)"]
  C --> D["Load in isolated module scope"]
  D --> E["Run quick self-check (conformance smoke test)"]
  E --> F["Register: models, auth form, quota defaults"]
  F --> G["Appears in dashboard Provider Store"]
  G --> H["Add an account, then it is routable in pools and combos"]
  C -- invalid --> X["Reject and show error in Plugins page"]
  E -- fails --> X
```
- **Hot reload**: when an updated module loads, in-flight requests finish on the old instance and new requests use the new one (versioned registry, reference counted).
- **Isolation**: trusted modules run in-process (fastest). Optionally, untrusted modules run in a `worker_thread` and only reach the network through `ctx.http`.
- **Tooling**:
  - `omni create provider acme --level 2` scaffolds a module with tests.
  - `omni test provider ./plugins/acme` runs the **conformance suite** against a mock upstream (and optionally live): streaming, tool calls, errors → classes, usage reporting, abort handling.
  - `omni pack` builds a distributable plugin (an npm package or `.omni` zip).

### 10.4 Other plugin types (same registry)
`middleware` (savers, redaction, prompt presets), `notifier` (Telegram, Discord, webhook), `exporter` (OTel, ClickHouse), `auth` (OAuth flows reused across providers).

---

## 11. Endpoints and API keys ("create your own APIs")

**Endpoint** = a product you publish to your tools or apps.

| Setting | Example |
|---|---|
| Slug | `coding` → `http://host:20128/e/coding/v1` |
| Surfaces | OpenAI ✓, Anthropic ✓, Responses ✓, Gemini ✗ |
| Default model | `combo/coding-max` (used when the client sends an unknown or blank model) |
| Allowed models | Allowlist / denylist, model aliases (`gpt-4o` → `combo/cheap-fast`) |
| Middleware | Tool-output compressor on, terse mode lite, custom system prefix |
| Limits | Endpoint budgets + per-key budgets |
| Continuation | `full` |
| CORS / IP allowlist | For browser apps or LAN-only access |

**API keys**: `omni_sk_...`, stored hashed (only shown once), scoped to endpoints and models, with budgets, expiry, IP allowlist, labels (e.g. "Cursor on laptop") and per-key analytics.

**Tool setup snippets**: every endpoint page generates copy-paste config (and optionally writes it for you) for Claude Code (`ANTHROPIC_BASE_URL`), Codex, Cursor, Cline, Continue, OpenCode and so on.

---

## 12. Middleware pipeline

```
decode → auth → endpoint policy → normalize to IR
   → pre-hooks: [redaction] → [prompt presets] → [tool-output compressor] → [external compressor]
   → route + reserve → execute (provider module)
   → stream hooks: [metering] → [continuation guard] → [response cache write]
   → encode to client format → log + trace
```
Each hook is a middleware plugin with `{ id, phase, order, configSchema, run(ctx, next) }`. Hooks **fail open**: if a saver throws or makes the payload bigger, the original is used. Savers run on the IR, **before** provider encoding, so they work for every format.

---

## 13. Dashboard design

### 13.1 Is shadcn/ui + Tailwind the core? Yes, as the foundation, not the whole building

**shadcn/ui + Tailwind v4 is the core.** It covers about 90% of the UI: layout, buttons, forms, dialogs, tables, tabs, menus. You own every component's source, so restyling has no limits. On top of it we add **purpose-picked layers** for motion, data visualization and interaction. Most of these layers use the same copy-in, own-the-code approach (shadcn-compatible registries installed through the `shadcn` CLI), so the whole thing still looks and feels like one design system.

```mermaid
flowchart TB
  L0["L0 Tokens: Tailwind v4 + OKLCH CSS variables + motion tokens"]
  L1["L1 Primitives: shadcn/ui on Radix (core, about 90 percent of UI)"]
  L2["L2 Animated components: Animate UI, Magic UI, Motion Primitives (copy-in, restyled to our tokens)"]
  L3["L3 Motion engine: Motion springs, layout and gestures + CSS/WAAPI + View Transitions"]
  L4["L4 Data viz and canvas: shadcn Charts, visx/d3, React Flow, optional R3F"]
  L5["L5 Interaction: dnd-kit, react-grid-layout, resizable panels, cmdk, Vaul, Sonner, Rive"]
  L0 --> L1 --> L2 --> L3 --> L4 --> L5
```

| Layer | Library | Role | Used in |
|---|---|---|---|
| Tokens | **Tailwind CSS v4**, CSS variables (OKLCH) | Colors, spacing, radii, **motion tokens** | Everywhere |
| Primitives | **shadcn/ui** (Radix) | Accessible base components | Everywhere |
| Animated components | **Animate UI** (animated shadcn variants), **Magic UI** (animated beam, number ticker, border beam, animated list), **Motion Primitives** (morphing dialog, sliding highlight, text effects) | Ready-made animated pieces, restyled to our tokens | Overview, Live Traffic, Provider Store |
| Accent effects | **Aceternity UI** (spotlight, glowing borders), *sparingly* | Moments of delight | Hero widgets, empty states, login |
| Motion engine | **Motion** (`motion/react`) | Springs, `AnimatePresence`, shared-layout morphs, drag gestures | All interactive motion |
| Compositor animations | CSS transitions, `@starting-style`, **WAAPI** | Predetermined animations that stay smooth under load | Rings, shimmers, pulses |
| Page transitions | **View Transitions API** via TanStack Router | Route-to-route morphs | Navigation |
| Standard charts | **shadcn Charts** (Recharts) | Area, bar and line charts, sparklines | Analytics, KPI cards |
| Custom viz | **visx + d3** (d3-sankey, d3-shape) + Canvas 2D | Traffic River, quota rings, heatmaps | Overview, Analytics |
| Graph editor | **React Flow (xyflow)** | Visual route/combo builder with animated edges | Routes & Combos |
| Drag & layout | **dnd-kit**, **react-grid-layout**, **react-resizable-panels** | Priority reorder, customizable widget board, split views | Accounts, Overview, Logs |
| Interactive illustrations | **Rive** (state machines), Lottie fallback | Router Core mascot, empty states, onboarding | Overview, empty pages |
| Numbers | **NumberFlow** / Magic UI Number Ticker | Rolling digits for counters and countdowns | KPIs, reset timers |
| Shell utilities | **cmdk**, **Sonner**, **Vaul** | Command palette, toasts, mobile drawers | Global |
| Optional 3D | **React Three Fiber** | Optional "Router Core" orb hero, lazy-loaded, off by default | Overview (opt-in) |

> [!TIP]
> Heavy layers (React Flow, visx, Rive, R3F) are **lazy-loaded per route**, so the first load stays small and the `/v1` hot path is never affected. The dashboard is static files.

### 13.2 Motion rules

Motion here has a job: it **makes invisible router behavior visible** (traffic flowing, quotas draining, failovers happening). It isn't there as decoration.

**Frequency budget** (how often a user sees it decides how much it moves):

| Frequency | Examples | Motion |
|---|---|---|
| 100+ times a day | ⌘K palette, keyboard shortcuts, table `j/k` navigation, tab switches | **None** (instant) |
| Tens of times a day | Hover, row select, toggles | Tiny (100–160 ms, color/opacity, press `scale(0.97)`) |
| Occasional | Dialogs, sheets, toasts, page changes, failover pill | Standard (200–350 ms, springs without bounce) |
| Ambient / live data | Traffic River, beams, rings, counters | Continuous but calm, driven by real data |
| Rare | First-run setup, plugin installed, first request ever | Delight allowed (choreographed entrance, Rive celebration) |

**Motion tokens** (one source of truth, shared by CSS and TS):
```ts
// packages/ui/src/motion.ts
export const motionTokens = {
  duration: { press: 0.12, tooltip: 0.15, dropdown: 0.2, panel: 0.3, modal: 0.35 },
  ease: {
    out:    [0.23, 1, 0.32, 1],      // enter / exit
    inOut:  [0.77, 0, 0.175, 1],     // on-screen movement
    drawer: [0.32, 0.72, 0, 1],      // sheets / drawers
  },
  spring: {
    ui:      { type: 'spring', duration: 0.4,  bounce: 0 },    // default, no overshoot
    layout:  { type: 'spring', duration: 0.35, bounce: 0 },    // shared-layout morphs
    gesture: { type: 'spring', duration: 0.4,  bounce: 0.2 },  // only after a drag or flick
  },
} as const;
```
```css
:root {
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);
  --dur-press: 120ms; --dur-dropdown: 200ms; --dur-panel: 300ms;
}
```

**Craft rules**
- Animate only `transform` and `opacity` (plus `clip-path` and small blur). Never animate `width`, `height` or `top`.
- Never animate from `scale(0)`; enter from `scale(0.95)` with `opacity: 0`. Popovers scale from their trigger; modals stay centered.
- Exits are faster than entrances. Hover effects only apply under `@media (hover: hover) and (pointer: fine)`.
- Everything stays **interruptible**: springs or CSS transitions for UI state, never keyframes that restart on every click.
- **Live-data performance**: batch incoming SSE events into one update per animation frame. At high request rates, one particle stands for N requests. Pause all ambient animation when the tab is hidden or the widget is off-screen (IntersectionObserver). Use Canvas instead of SVG once there are more than ~200 moving items.
- **A Live / Paused toggle** on every real-time view freezes the motion so you can inspect a moment.
- **Accessibility**: `prefers-reduced-motion` switches movement to short cross-fades (data still updates). `prefers-reduced-transparency` makes glass surfaces solid. Every animated visual has a text or table equivalent.

### 13.3 Motion objects that make it feel alive

Each of these shows real data, not filler.

| # | Element | What it shows | How it moves | Built with |
|---|---|---|---|---|
| 1 | **Traffic River** (Overview hero) | Live flow: clients → endpoints → combos → providers → accounts | Sankey bands widen and narrow with tokens/min; particles travel along the bands, one per request (or per N), colored by status; **a failover makes a particle jump to another band with a red flash** | visx + d3-sankey + Canvas particles |
| 2 | **Routing Beams** (compact alternative hero) | Tool icons (Claude Code, Cursor, Codex) → Router Core → provider logos | Each real request fires a beam pulse; beam color = tier (subscription, cheap, free) | Magic UI Animated Beam |
| 3 | **Router Core** | Overall health and load | Glow "breathes" faster with requests per second; changes state for idle, busy, failover and error | Rive state machine (or CSS); optional R3F orb |
| 4 | **Quota Rings** | Per-account windows (5h, weekly, monthly) | Arcs fill with a spring; green → amber → red; **drain mode shows a hatched segment**; rolling-digit reset countdown; a projection tick marks "runs out at ~21:40" | SVG + Motion + NumberFlow |
| 5 | **Live Flight Board** | Every request as it happens | New rows slide in (8 px + fade, 200 ms), others reflow with layout animation; status chip morphs *queued → streaming (shimmer) → done/failover*; token counter ticks while streaming | TanStack Table (virtualized) + `AnimatePresence` + `layout` |
| 6 | **Failover Pill** | "cc/work-1 → cc/alt · quota" | A small capsule at the top expands into a detail card on hover or click, then collapses back | Motion shared layout (`layoutId`) |
| 7 | **Attempt Waterfall + Stream Replay** (Request Inspector) | Each attempt, retry and continuation join | Bars grow in sequence on a timeline; a **splice marker** shows where continuation took over; a scrubber **replays the stream** so the text re-types exactly as it arrived | visx + Motion + scrubber |
| 8 | **Route Builder dry-run** | Which path a request would take *right now* | Edges flow (animated dash); pressing *Dry-run* sends a glowing token along the chosen path; skipped nodes dim with a reason badge ("91% of 5h window, draining") | React Flow custom edges + Motion |
| 9 | **Sortable account priority** | Failover order | Drag cards with spring physics and a velocity hand-off on drop; the routing preview reflows live | dnd-kit + Motion |
| 10 | **KPI cards** | Requests, tokens, success rate, money saved | Digits roll only when the value changes; sparkline draws in once; cursor-following spotlight on desktop | NumberFlow, shadcn Charts, spotlight effect |
| 11 | **Provider Store / plugin hot-load** | Module installed or updated | The install button morphs into a progress ring, then a check; a hot-loaded module's card **materializes** (blur + scale-in) with a "Live" badge | Motion + Animate UI button |
| 12 | **Budget matrix** | Usage vs limits for every scope | Bars fill with a spring; crossing the soft threshold triggers **one** amber pulse (not a loop) | CSS transitions + WAAPI |
| 13 | **Usage heatmap** | Tokens by hour × weekday | Cells cross-fade on update; hovering shows a crosshair across the row and column | visx heatmap |
| 14 | **Shared-element navigation** | Account card → account detail | The card morphs into the detail page header (no hard cut) | View Transitions / `layoutId` |
| 15 | **Ambient background** | — (atmosphere) | Very subtle animated grid/noise with a soft red radial glow behind the hero; static under reduced motion | CSS only |

### 13.4 Interactive layouts

- **App shell**: an icon rail sidebar that expands with a spring (⌘B), and a translucent sticky top bar (backdrop blur) with a **live status capsule**: requests/s, active streams, open alerts. Content scrolls underneath with a soft edge fade instead of hard borders.
- **Customizable bento Overview**: the Overview is a grid of widgets (Traffic River, Quota Rings, Failovers, KPIs, Top models, Alerts). **Edit mode** lets you drag, resize, add and remove widgets, saved per user. Presets: "Ops", "Cost", "Minimal".
- **Focus mode**: any widget expands to full screen with a shared-layout morph and collapses back on `Esc`.
- **Split views**: Live Traffic, Logs and Accounts use list | detail panels you can resize. On mobile the detail becomes a Vaul bottom sheet with momentum swipe-to-dismiss.
- **Persistent Inspector**: a right-hand panel (Figma-style) keeps the selected request, account or node open while you move between pages.
- **Keyboard-first**: ⌘K for everything, `g o` / `g t` / `g r` to jump between pages, `j/k` and `Enter` in tables, `?` for a shortcut sheet. No animation on any keyboard action.
- **Context menus** on every row and node (right-click): disable account, test now, open in playground, copy as cURL.
- **Themes**: dark (default), light, and a high-contrast mode; an accent picker (Omni Red by default); theme changes cross-fade instead of flashing.

### 13.5 Visual direction
- **Dark-first**, zinc/neutral surfaces with an **Omni Red** accent (crimson in OKLCH) for primary actions and live activity. Amber means drain/warning and emerald means healthy, used consistently in rings, chips, beams and particles.
- **Geist Sans + Geist Mono**; tabular numbers for all metrics; tighter letter-spacing on large display numbers.
- **Depth through material**: an opaque sidebar, translucent floating chrome (top bar, inspector, pills), solid cards. Translucent layers are never stacked on each other.
- Restraint: one hero animation per screen. Everything else stays calm until the data changes.

### 13.6 Information architecture
```
Sidebar
├── Overview          (customizable bento, Traffic River hero)
├── Live Traffic      (flight board + request inspector + stream replay)
├── Endpoints         (create APIs, snippets, keys per endpoint)
├── Routes & Combos   (React Flow builder, dry-run simulator)
├── Providers         (Provider Store: installed / available / custom)
│   └── Accounts      (quota rings, health, OAuth, drag priority)
├── Models            (catalog, families, aliases, pricing)
├── API Keys
├── Budgets & Limits  (matrix view across scopes)
├── Analytics         (usage, cost, savings, heatmaps)
├── Playground        (chat, side-by-side compare, raw IR view)
├── Logs
├── Plugins           (modules, versions, conformance results, reload)
└── Settings          (security, backups/sync, notifications, appearance)
```

### 13.7 Overview layout (default "Ops" preset)
```
┌─ ▣ rail ─┬─────────────────────────────────────────────────────────────────────┐
│ ◉ Omni   │ ░░ translucent top bar ░░   ● 42 req/s · 7 streams · 1 alert    ⌘K  │
│ ⌂ Over.  ├──────────────┬──────────────┬──────────────┬────────────────────────┤
│ ⚡ Live   │ Requests 24h │ Tokens       │ Success      │ Saved                  │
│ ⇄ Routes │ 12,480 ▲8%   │ 41.2M ~~~    │ 99.6% ~~~    │ ≈ $212  ~~~            │
│ ⬡ Provid.├──────────────┴──────────────┴──────────────┼────────────────────────┤
│ ⚿ Keys   │  TRAFFIC RIVER (live Sankey + particles)    │ FAILOVERS              │
│ ▤ Budget │  Claude Code ═╗        ╔═ Anthropic ═ work-1│ ● 19:41 work-1 → alt   │
│ ◔ Analyt.│  Cursor     ══╬═ coding ╬═ GLM ═══ main     │   quota · 5h window    │
│ ▶ Play   │  Codex      ══╝  combo  ╚═ Kiro ═══ free    │ ● 19:12 glm 429 → kimi │
│ ⧉ Plugins│        · · ·  particles flow left → right   │   continued at tok 1204│
│ ⚙ Setting├─────────────────────────────────────────────┴────────────────────────┤
│          │ ACCOUNTS  ◔ work-1 72% ⏱1:12:09  ◑ alt 41%  ◕ GLM 90% ▨DRAIN  ● Kiro │
└──────────┴─────────────────────────────────────────────────────────────────────┘
```

> [!NOTE]
> Rollout: Phase 1 ships the shadcn core, Quota Rings, Flight Board, KPI tickers and the failover pill. Phase 2 adds the Traffic River, React Flow builder with dry-run, stream replay, the customizable bento grid and Rive illustrations. The optional R3F orb comes in Phase 3.

---

## 14. Data model

```mermaid
erDiagram
  PROVIDER_MODULE ||--o{ CONNECTION : has
  PROVIDER_MODULE ||--o{ MODEL : offers
  MODEL }o--o| MODEL_FAMILY : belongs_to
  CONNECTION ||--o{ QUOTA_STATE : tracks
  COMBO ||--o{ COMBO_STEP : contains
  COMBO_STEP }o--o| POOL : uses
  POOL }o--o{ CONNECTION : includes
  ENDPOINT }o--o| COMBO : defaults_to
  ENDPOINT ||--o{ API_KEY : issues
  BUDGET }o--|| SCOPE_REF : applies_to
  REQUEST_LOG ||--o{ ATTEMPT : has
  ATTEMPT }o--|| CONNECTION : served_by
  REQUEST_LOG }o--|| API_KEY : made_with
  USAGE_BUCKET }o--|| CONNECTION : aggregates
  SESSION }o--o| CONNECTION : pinned_to

  PROVIDER_MODULE { string id PK string version string source bool enabled }
  CONNECTION { string id PK string providerId string label blob credentialEnc int priority string status json settings }
  MODEL { string id PK string providerId string familyId int context json pricing json caps }
  MODEL_FAMILY { string id PK string name }
  QUOTA_STATE { string connectionId string window int used int limit datetime resetAt bool inferred }
  COMBO { string id PK string name json policy }
  COMBO_STEP { string id PK string comboId int ord string target json conditions }
  POOL { string id PK string strategy }
  ENDPOINT { string id PK string slug json surfaces json middleware json policy }
  API_KEY { string id PK string hash string label json scopes datetime expiresAt }
  BUDGET { string id PK string scope string mode json windows float drainAt }
  SCOPE_REF { string kind string refId }
  REQUEST_LOG { string id PK datetime ts string endpointId string model int inTok int outTok float cost string status }
  ATTEMPT { string id PK string requestId int ord string connectionId string errorClass int ttftMs bool continuation }
  USAGE_BUCKET { string connectionId datetime minute int inTok int outTok int reqs float cost }
  SESSION { string id PK string connectionId datetime lastSeen }
```

---

## 15. Tech stack and repo layout

| Layer | Choice | Why |
|---|---|---|
| Runtime | **Node.js 22 LTS** (Bun-compatible), TypeScript strict | Mature streaming, wide ecosystem |
| HTTP | **Hono** + `@hono/node-server`; **undici** for upstream calls | Very fast, streaming-first, portable (Node, Bun, Workers), typed RPC |
| Validation | **Zod** (+ `@hono/zod-openapi`) | One schema for API validation, OpenAPI docs and dashboard forms |
| DB | **Drizzle ORM** on **SQLite** (default) or **Postgres** (team mode) | Zero-dependency local use, clean migrations |
| Counters | In-memory + periodic persist; **Redis** optional for multi-instance | Hot-path speed |
| Jobs | `croner` scheduler | Token refresh, quota sync, resets, backups |
| Tokenizers | `gpt-tokenizer` / wasm tiktoken, family heuristics, provider `count_tokens` where available | Accurate reservation |
| Logs / telemetry | `pino`, OpenTelemetry SDK, `prom-client` | Production-grade observability |
| Dashboard | shadcn/ui core + motion/viz layers, see §13.1 | — |
| Tests | Vitest, mock upstream server, conformance kit, Playwright | — |
| Monorepo | **pnpm workspaces + Turborepo** | Many small packages |
| Packaging | npm global package, Docker image, optional Bun single binary | Same deploy options as 9Router |

```
omni-redrouter/
├── apps/
│   ├── gateway/          # Hono server: /v1 surfaces, /api/admin, serves dashboard build
│   ├── dashboard/        # Vite + React + shadcn SPA
│   └── cli/              # `omni` start | create provider | test provider | configure <tool>
├── packages/
│   ├── core/             # IR types, router, budget engine, executor, continuation
│   ├── surfaces/         # inbound: openai-chat, openai-responses, anthropic, gemini
│   ├── provider-sdk/     # defineProvider, base adapters, conformance test kit
│   ├── middleware/       # savers, prompt presets, redaction
│   ├── db/               # drizzle schema, migrations, repositories
│   ├── ui/               # shared shadcn components and theme tokens
│   └── config/           # tsconfig, eslint, prettier presets
├── providers/            # first-party modules (each its own package)
│   ├── openai/  anthropic/  gemini/  vertex/  openrouter/
│   ├── glm/  minimax/  kimi/  deepseek/  groq/  mistral/  xai/
│   ├── claude-code/  codex/  copilot/        # OAuth/subscription modules
│   └── presets/                              # Level 1 YAML presets (together, fireworks, cerebras...)
├── plugins/              # local drop-in dir (hot-loaded); also ~/.omni/plugins
└── docs/
```

**Why not Next.js like 9Router?** The proxy's hot path needs fine control over long-lived streams, backpressure and aborts, with minimal overhead. A lean Hono server plus a static SPA still runs on one port as one process, starts faster, and could later run on Bun or edge runtimes. (Next.js is still an option; see the decisions below.)

---

## 16. Security

- **Dashboard auth**: password (argon2id) + optional TOTP/passkey; secure, httpOnly, sameSite cookies. No default password; first-run setup wizard instead.
- **Secrets at rest**: provider credentials encrypted with AES-256-GCM using a master key from env or the OS keychain. Shown masked; never logged.
- **API keys**: hashed, shown once, scoped. `/v1/*` **requires a key** whenever the server binds to anything other than localhost.
- **Log redaction**: headers and known secret patterns are scrubbed; request-body logging is opt-in per endpoint.
- **Plugins**: an explicit trust prompt when installing third-party modules; optional worker isolation; checksum pinning.
- **Admin hardening**: rate limits on the admin API, audit log of config changes, CSRF protection, strict CORS.

---

## 17. Observability

- **Traces**: one span per request, a child span per attempt (account, model, error class, TTFT, tokens), and a continuation span marking the join.
- **Metrics**: `omni_requests_total{endpoint,provider,model,status}`, `omni_tokens_total{dir}`, `omni_failovers_total{from,to,class}`, `omni_budget_utilization{scope,window}`, `omni_ttft_seconds` histogram.
- **Alerts** (notifier plugins): account exhausted, needs re-auth, circuit open longer than X minutes, budget at 80/95/100%, plugin load failure.

---

## 18. Deployment

- `npm i -g omni-redrouter && omni` → dashboard at `http://localhost:20128` (same port convention, so 9Router users can switch easily).
- Docker: `docker run -p 20128:20128 -v omni-data:/data ghcr.io/<you>/omni-redrouter`.
- Docker Compose profile with Postgres and Redis for team or multi-instance mode.
- Reverse proxy guide (Caddy/Nginx) with HTTPS; an SSE-friendly config (buffering off, long timeouts).

---

## 19. Roadmap

```mermaid
flowchart LR
  P0["Phase 0: Foundations"] --> P1["Phase 1: MVP gateway and dashboard"]
  P1 --> P2["Phase 2: Resilience and plugins v1.0"]
  P2 --> P3["Phase 3: Scale and intelligence"]
```

| Phase | Scope |
|---|---|
| **0. Foundations** | Monorepo, IR types, DB schema, provider SDK skeleton, mock upstream and test harness, design tokens and shadcn setup |
| **1. MVP** | OpenAI + Anthropic surfaces; providers: OpenAI, Anthropic, Gemini, OpenRouter, generic OpenAI-compatible (YAML), GLM, DeepSeek; multi-account pools; combos; budget reservation (hard/soft, multi-window); L1 failover; circuit breakers; endpoints + API keys; dashboard: Overview, Providers/Accounts, Combos (list/YAML), Endpoints, Keys, Live Traffic, basic Analytics |
| **2. v1.0** | **Stream Continuation Engine (L2)**; Responses + Gemini surfaces; OAuth modules (refresh); quota sync + learned limits; model families; React Flow route builder + dry-run; plugin hot reload, scaffold CLI, conformance kit; token savers; request inspector + replay; alerts; backups; one-click tool setup |
| **3. Scale** | Teams/RBAC; Postgres/Redis cluster mode; semantic cache; auto-router; shadow/A-B traffic; OTel exporters; plugin marketplace; embeddings/audio/images routing |

---

## 20. Decisions needed from you

1. **Stack**: **Hono gateway + Vite/React SPA** (recommended: leaner, better streaming control) or **Next.js full-stack** (like 9Router, one framework)?
2. **Scope of use**: **personal/local single user** (SQLite, simple auth) or **multi-user / team on a VPS** (RBAC, Postgres/Redis from the start)?
3. **First providers**: which providers and accounts do you actually have today? They'll be the first modules and the conformance baseline.
4. **Default continuation mode**: `full` (resume text and regenerate tool calls) or the more conservative `text-only`?
5. **Plugin trust**: trusted in-process modules only (simpler, faster), or worker-sandbox support in v1?
6. **Visual direction**: is the dark + "Omni Red" accent right, or do you have brand colors or a reference dashboard you like?

> [!WARNING]
> **Provider terms of service.** Sending consumer *subscription* accounts (e.g. Claude Pro/Max, ChatGPT Plus, Copilot) through a third-party proxy, or rotating several accounts to get around per-account limits, may break those providers' terms and can lead to account suspension. The architecture supports these modules, but official API keys are the safe default. Use subscription modules at your own risk.
