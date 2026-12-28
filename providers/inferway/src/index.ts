import {
  anthropicCompatible,
  defineProvider,
  openAICompatible,
  type CallContext,
  type IREvent,
  type IRRequest,
  type ProviderModelInfo,
} from '@omni/provider-sdk';

export const INFERWAY_DEFAULT_BASE_URL = 'https://api.inferway.ai/v1';

export const INFERWAY_STATIC_MODELS: ProviderModelInfo[] = [
  {
    id: 'inferway/qwen4-35b-a3b-uncensored',
    name: 'Qwen4 35B-A3B Uncensored (Free Daily)',
    family: 'qwen4',
    contextWindow: 500_000,
    maxOutputTokens: 65_536,
    free: true,
    pricing: { inputPerM: 0, outputPerM: 0 },
    capabilities: ['chat', 'stream', 'tools', 'reasoning', 'json_schema'],
  },
  {
    id: 'inferway/mimo-v2.6-flash',
    name: 'MiMo v2.6 Flash',
    family: 'mimo',
    contextWindow: 256_000,
    maxOutputTokens: 65_536,
    free: true,
    pricing: { inputPerM: 0, outputPerM: 0 },
    capabilities: ['chat', 'stream', 'tools'],
  },
  {
    id: 'inferway/deepseek-v3.2',
    name: 'DeepSeek V3.2 (Inferway)',
    family: 'deepseek-v3',
    contextWindow: 128_000,
    maxOutputTokens: 65_536,
    capabilities: ['chat', 'stream', 'tools', 'reasoning'],
  },
];

const resolveBaseUrl = (ctx: CallContext) =>
  String(ctx.credential.baseUrl || INFERWAY_DEFAULT_BASE_URL).replace(/\/+$/, '');

const openaiTransport = openAICompatible({
  baseUrl: resolveBaseUrl,
  chatPath: '/chat/completions',
  modelsPath: '/models',
  transformBody: (body) => ({
    ...body,
    model:
      typeof body.model === 'string' && !body.model.includes('/') && body.model !== '__trigger_429__'
        ? `inferway/${body.model}`
        : body.model,
  }),
});

const anthropicTransport = anthropicCompatible({
  baseUrl: resolveBaseUrl,
  messagesPath: '/messages',
  authHeader: 'x-api-key',
  authPrefix: '',
});

export const inferwayProvider = defineProvider({
  manifest: {
    id: 'inferway',
    name: 'Inferway AI',
    aliases: ['iw'],
    version: '1.0.0',
    description:
      'Inferway inference platform with dual OpenAI + Anthropic native passthrough, live /models sync, 1.5M/day UTC free-tier guard, and concurrency limit protection.',
    tier: 'free',
    category: 'freeTier',
    color: '#10B981',
    website: 'https://inferway.ai',
    signupUrl: 'https://inferway.ai',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning', 'json_schema', 'video'],
    authModes: ['apiKey'],
    authFields: [
      {
        name: 'apiKey',
        label: 'Inferway API Key',
        type: 'secret',
        required: true,
        placeholder: 'inferway_live_...',
        description: 'Your Inferway API key (free or paid wallet)',
      },
      {
        name: 'baseUrl',
        label: 'Base URL',
        type: 'url',
        default: INFERWAY_DEFAULT_BASE_URL,
      },
      {
        name: 'dailyFreeTokens',
        label: 'Daily Free Token Cap (UTC reset)',
        type: 'number',
        default: 1_500_000,
        description: 'Hard stop before touching paid wallet (resets at 00:00 UTC)',
      },
      {
        name: 'maxConcurrency',
        label: 'Max Concurrent Requests',
        type: 'number',
        default: 15,
        description: 'Prevents hitting Inferway free-tier 15-request queue cap',
      },
    ],
    defaultBudgets: [
      {
        id: 'daily-free-utc',
        kind: 'calendar',
        unit: 'tokens',
        limit: 1_500_000,
        calendarPeriod: 'day',
        resetTimeUtc: '00:00',
      },
      {
        id: 'free-concurrency',
        kind: 'concurrency',
        unit: 'concurrent',
        limit: 15,
      },
    ],
  },
  source: 'builtin',
  staticModels: INFERWAY_STATIC_MODELS,
  fetchModels: openaiTransport.fetchModels,
  healthCheck: openaiTransport.healthCheck,

  /**
   * Dual-transport zero-translation routing:
   * - Anthropic clients (/v1/messages) hit Inferway's native /v1/messages endpoint.
   * - OpenAI / other clients hit Inferway's native /v1/chat/completions endpoint.
   */
  async *chat(req: IRRequest, ctx: CallContext): AsyncIterable<IREvent> {
    if (req.sourceFormat === 'anthropic') {
      yield* anthropicTransport.chat(req, ctx);
    } else {
      yield* openaiTransport.chat(req, ctx);
    }
  },
});

export default inferwayProvider;
