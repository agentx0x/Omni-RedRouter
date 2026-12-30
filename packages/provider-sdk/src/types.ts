export type ErrorClass =
  | 'rate_limit'
  | 'quota_exhausted'
  | 'account_restricted'
  | 'overloaded'
  | 'server_error'
  | 'timeout'
  | 'network'
  | 'auth_invalid'
  | 'context_length'
  | 'bad_request'
  | 'content_filter'
  | 'unknown';

export type ProviderTier = 'subscription' | 'cheap' | 'free' | 'selfhosted' | 'cloud';

export type ProviderCapability =
  | 'chat'
  | 'stream'
  | 'tools'
  | 'vision'
  | 'reasoning'
  | 'prompt_cache'
  | 'json_schema'
  | 'embeddings'
  | 'images'
  | 'tts'
  | 'stt'
  | 'video'
  | 'web_search';

export type IRContentPart =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string; signature?: string; sourceProvider?: string }
  | { type: 'image'; url?: string; base64?: string; mediaType?: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; toolUseId: string; name?: string; content: string; isError?: boolean };

export interface IRMessage {
  role: 'user' | 'assistant' | 'tool';
  content: IRContentPart[];
}

export interface IRTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface IRRequest {
  model: string;
  sourceFormat?: 'openai' | 'anthropic' | 'responses' | 'gemini';
  system?: string[];
  messages: IRMessage[];
  tools?: IRTool[];
  toolChoice?: 'auto' | 'none' | 'required' | { name: string };
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  stream: boolean;
  reasoning?: { effort?: 'low' | 'medium' | 'high'; budgetTokens?: number };
  responseFormat?: { type: 'text' | 'json' | 'json_schema'; schema?: unknown };
  metadata: {
    requestId: string;
    sessionId?: string;
    endpointId?: string;
    apiKeyId?: string;
    bypassSavers?: boolean;
  };
  passthrough?: Record<string, unknown>;
}

export interface IRUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
}

export type IREvent =
  | { type: 'start'; id: string; model: string }
  | { type: 'text.delta'; index: number; text: string }
  | { type: 'reasoning.delta'; index: number; text: string; signature?: string }
  | { type: 'tool.start'; index: number; id: string; name: string }
  | { type: 'tool.delta'; index: number; argsJson: string }
  | { type: 'tool.end'; index: number }
  | { type: 'usage'; usage: IRUsage }
  | { type: 'finish'; reason: 'stop' | 'length' | 'tool_calls' | 'content_filter' }
  | {
      type: 'error';
      errorClass: ErrorClass;
      message: string;
      status?: number;
      code?: string;
      retryable: boolean;
      retryAfterMs?: number;
      raw?: unknown;
    };

export interface ModelPricing {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM?: number;
  cacheWritePerM?: number;
}

export interface ProviderModelInfo {
  id: string;
  name?: string;
  family?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  pricing?: ModelPricing;
  capabilities?: ProviderCapability[];
  free?: boolean;
}

export interface AuthFieldSpec {
  name: string;
  label: string;
  type: 'secret' | 'text' | 'url' | 'select' | 'boolean' | 'number' | 'textarea';
  required?: boolean;
  default?: string | number | boolean;
  placeholder?: string;
  description?: string;
  options?: Array<{ label: string; value: string }>;
}

export type RatePacingMode = 'smooth' | 'burst';
export type RateOverflowAction = 'failover_then_queue' | 'queue' | 'reject';

export interface DefaultBudgetWindow {
  id: string;
  kind: 'rate' | 'rolling' | 'calendar' | 'concurrency';
  unit: 'tokens' | 'requests' | 'usd' | 'concurrent';
  limit: number;
  periodSeconds?: number;
  calendarPeriod?: 'day' | 'week' | 'month';
  resetTimeUtc?: string;
  /** Spacing mode for rate windows: 'smooth' spaces dispatches evenly across the window; 'burst' allows full window burst. */
  pacing?: RatePacingMode;
  /** Optional explicit minimum spacing (ms) between dispatches. Overrides derived smooth interval when > 0. */
  minIntervalMs?: number;
  /** Behavior when a rate/concurrency window is temporarily full. */
  overflow?: RateOverflowAction;
  /** Maximum queue wait duration in ms before failing over or rejecting (default 45000). */
  maxQueueWaitMs?: number;
  /** Maximum queued waiters per scope before fast-rejecting (default 50). */
  maxQueueDepth?: number;
}

export interface ProviderQuotaSnapshot {
  windowKey: string;
  used: number;
  limitVal: number;
  unit: string;
  resetAt: number | null;
  inferred?: boolean;
}

export interface UpstreamErrorInfo {
  status: number;
  bodyText: string;
  bodyJson?: Record<string, unknown>;
  headers?: Record<string, string>;
}

export interface CallContext {
  connectionId: string;
  providerId: string;
  credential: Record<string, unknown>;
  settings: Record<string, unknown>;
  signal?: AbortSignal;
  fetch: typeof globalThis.fetch;
  onRateLimitHeaders?: (headers: Headers) => void;
}

export interface ProviderManifest {
  id: string;
  name: string;
  aliases?: string[];
  version: string;
  description?: string;
  tier: ProviderTier;
  category: 'apikey' | 'oauth' | 'free' | 'freeTier' | 'selfhosted';
  color?: string;
  website?: string;
  signupUrl?: string;
  capabilities: ProviderCapability[];
  authModes: Array<'apiKey' | 'oauth-poll' | 'oauth-pkce' | 'none'>;
  authFields: AuthFieldSpec[];
  defaultBudgets?: DefaultBudgetWindow[];
}

export interface OAuthPollStartResult {
  authUrl: string;
  pollToken: string;
  userCode?: string;
  intervalMs: number;
  expiresAt: number;
}

export interface OAuthPollCheckResult {
  status: 'pending' | 'complete' | 'expired' | 'error';
  credential?: Record<string, unknown>;
  error?: string;
}

export interface IREmbeddingRequest {
  model: string;
  input: string | string[];
  dimensions?: number;
  encoding_format?: 'float' | 'base64';
  user?: string;
}

export interface IREmbeddingResponse {
  object: 'list';
  data: Array<{ object: 'embedding'; index: number; embedding: number[] | string }>;
  model: string;
  usage?: { prompt_tokens: number; total_tokens: number };
}

export interface IRImageGenerationRequest {
  model: string;
  prompt: string;
  n?: number;
  size?: string;
  quality?: string;
  response_format?: 'url' | 'b64_json';
  style?: string;
  user?: string;
}

export interface IRImageGenerationResponse {
  created: number;
  data: Array<{ url?: string; b64_json?: string; revised_prompt?: string }>;
}

export interface IRAudioSpeechRequest {
  model: string;
  input: string;
  voice: string;
  response_format?: 'mp3' | 'opus' | 'aac' | 'flac' | 'wav' | 'pcm';
  speed?: number;
}

export interface IRAudioSpeechResponse {
  bytes: Uint8Array;
  contentType: string;
}

export interface IRAudioTranscriptionRequest {
  model: string;
  file: Blob;
  fileName: string;
  language?: string;
  prompt?: string;
  response_format?: 'json' | 'text' | 'srt' | 'verbose_json' | 'vtt';
  temperature?: number;
}

export interface IRAudioTranscriptionResponse {
  text: string;
  contentType: string;
  raw?: unknown;
}

export type MediaCallResult<T> =
  | { ok: true; data: T; usageTokens: number }
  | {
      ok: false;
      status: number;
      errorClass: ErrorClass;
      message: string;
      retryable: boolean;
      retryAfterMs?: number;
    };

export interface ProviderModule {
  manifest: ProviderManifest;
  source?: 'builtin' | 'yaml' | 'plugin';
  staticModels: ProviderModelInfo[];
  fetchModels?(ctx: CallContext): Promise<ProviderModelInfo[]>;
  chat(req: IRRequest, ctx: CallContext): AsyncIterable<IREvent>;
  embeddings?(req: IREmbeddingRequest, ctx: CallContext): Promise<MediaCallResult<IREmbeddingResponse>>;
  images?(req: IRImageGenerationRequest, ctx: CallContext): Promise<MediaCallResult<IRImageGenerationResponse>>;
  speech?(req: IRAudioSpeechRequest, ctx: CallContext): Promise<MediaCallResult<IRAudioSpeechResponse>>;
  transcriptions?(req: IRAudioTranscriptionRequest, ctx: CallContext): Promise<MediaCallResult<IRAudioTranscriptionResponse>>;
  classifyError?(err: UpstreamErrorInfo): ErrorClass | undefined;
  fetchQuota?(ctx: CallContext): Promise<ProviderQuotaSnapshot[]>;
  healthCheck?(ctx: CallContext): Promise<{ ok: boolean; latencyMs: number; message?: string; modelsCount?: number }>;
  oauth?: {
    startPoll?(ctx: { region?: string; fetch: typeof globalThis.fetch }): Promise<OAuthPollStartResult>;
    checkPoll?(ctx: { pollToken: string; region?: string; fetch: typeof globalThis.fetch }): Promise<OAuthPollCheckResult>;
    refresh?(credential: Record<string, unknown>, fetchImpl: typeof globalThis.fetch): Promise<Record<string, unknown>>;
  };
}
