import { compileYamlProvider, type PluginRegistry } from '@omni/core';
import {
  anthropicCompatible,
  defineProvider,
  openAICompatible,
  type CallContext,
  type ProviderModule,
  type ProviderQuotaSnapshot,
} from '@omni/provider-sdk';
import { inferwayProvider } from '@omni/provider-inferway';
import { generateWorkBuddyClientConfig, workbuddyProvider } from '@omni/provider-workbuddy';
import { EXTENDED_YAML_PRESETS } from './extended-catalog.ts';
export { generateWorkBuddyClientConfig };

// --- Dedicated Built-in Modules ---

const openaiProvider = defineProvider({
  manifest: {
    id: 'openai',
    name: 'OpenAI',
    aliases: ['oai'],
    version: '1.0.0',
    tier: 'cloud',
    category: 'apikey',
    color: '#10A37F',
    website: 'https://platform.openai.com',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning', 'json_schema'],
    authModes: ['apiKey'],
    authFields: [
      { name: 'apiKey', label: 'API Key', type: 'secret', required: true, placeholder: 'sk-...' },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.openai.com/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'gpt-5.4', name: 'GPT-5.4', family: 'gpt-5', contextWindow: 256_000, pricing: { inputPerM: 2.5, outputPerM: 10 } },
    { id: 'gpt-4o', name: 'GPT-4o', family: 'gpt-4o', contextWindow: 128_000, pricing: { inputPerM: 2.5, outputPerM: 10 } },
    { id: 'gpt-4o-mini', name: 'GPT-4o Mini', family: 'gpt-4o-mini', contextWindow: 128_000, pricing: { inputPerM: 0.15, outputPerM: 0.6 } },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.openai.com/v1') }),
});

const anthropicProvider = defineProvider({
  manifest: {
    id: 'anthropic',
    name: 'Anthropic',
    aliases: ['claude'],
    version: '1.0.0',
    tier: 'cloud',
    category: 'apikey',
    color: '#D97757',
    website: 'https://console.anthropic.com',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning', 'prompt_cache'],
    authModes: ['apiKey'],
    authFields: [
      { name: 'apiKey', label: 'Anthropic API Key', type: 'secret', required: true, placeholder: 'sk-ant-...' },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.anthropic.com/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', family: 'claude-opus-4', contextWindow: 200_000, pricing: { inputPerM: 15, outputPerM: 75 } },
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', family: 'claude-sonnet-4', contextWindow: 200_000, pricing: { inputPerM: 3, outputPerM: 15 } },
    { id: 'claude-haiku-4-5-20251001', name: 'Claude Haiku 4.5', family: 'claude-haiku-4', contextWindow: 200_000, pricing: { inputPerM: 0.8, outputPerM: 4 } },
  ],
  ...anthropicCompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.anthropic.com/v1') }),
});

const geminiProvider = defineProvider({
  manifest: {
    id: 'gemini',
    name: 'Google Gemini (AI Studio)',
    aliases: ['google'],
    version: '1.0.0',
    tier: 'free',
    category: 'freeTier',
    color: '#4285F4',
    website: 'https://aistudio.google.com',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning'],
    authModes: ['apiKey'],
    authFields: [
      { name: 'apiKey', label: 'Gemini API Key', type: 'secret', required: true, placeholder: 'AIza...' },
      { name: 'baseUrl', label: 'OpenAI-Compat Base URL', type: 'url', default: 'https://generativelanguage.googleapis.com/v1beta/openai' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', family: 'gemini-2.5-pro', contextWindow: 1_000_000, pricing: { inputPerM: 1.25, outputPerM: 10 } },
    { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', family: 'gemini-2.5-flash', contextWindow: 1_000_000, free: true, pricing: { inputPerM: 0.15, outputPerM: 0.6 } },
  ],
  ...openAICompatible({
    baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai'),
  }),
});

const adaptionProvider = defineProvider({
  manifest: {
    id: 'adaption',
    name: 'Adaption Labs',
    aliases: ['adaptionlabs', 'adaption-labs'],
    version: '1.0.0',
    description:
      'OpenAI-compatible adaptive inference for frontier open-weight models (GLM, DeepSeek, Qwen, Gemma, SEA-LION).',
    tier: 'cloud',
    category: 'apikey',
    color: '#0EA5E9',
    website: 'https://adaptionlabs.ai',
    signupUrl: 'https://adaptionlabs.ai',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning', 'json_schema'],
    authModes: ['apiKey'],
    authFields: [
      { name: 'apiKey', label: 'Adaption API Key', type: 'secret', required: true, placeholder: 'pt_live_...' },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.prod.adaptionlabs.ai/api/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'glm-5.2', name: 'GLM-5.2', family: 'glm-5', contextWindow: 786_432 },
    { id: 'glm-5.3-flash', name: 'GLM-5.3 Flash', family: 'glm-5', contextWindow: 1_048_576 },
    { id: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash', family: 'deepseek', contextWindow: 1_048_576 },
    { id: 'qwen3.8-27b', name: 'Qwen 3.8 27B', family: 'qwen', contextWindow: 262_144 },
    { id: 'gemma-4-26b-a4b-it', name: 'Gemma 4 26B A4B IT', family: 'gemma', contextWindow: 262_144 },
    { id: 'gemma-4-31b-it', name: 'Gemma 4 31B IT', family: 'gemma', contextWindow: 262_144 },
    { id: 'nemotron-SEA-LION-v4.8-120b-a12b', name: 'Nemotron SEA-LION v4.8 120B', family: 'nemotron', contextWindow: 262_144 },
    { id: 'qwen-SEA-LION-v5-397b-a17b-plus', name: 'Qwen SEA-LION v5 397B Plus', family: 'qwen', contextWindow: 262_144 },
    { id: 'qwen3.5-397b', name: 'Qwen 3.5 397B', family: 'qwen', contextWindow: 131_072 },
  ],
  ...openAICompatible({
    baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.prod.adaptionlabs.ai/api/v1'),
  }),
});

const vllmSrBase = openAICompatible({
  baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://app.vllm-sr.ai/v1'),
  headers: (_ctx, req): Record<string, string> =>
    req.metadata.sessionId ? { 'X-Session-Id': req.metadata.sessionId } : {},
});

const vllmSrProvider = defineProvider({
  manifest: {
    id: 'vllm-sr',
    name: 'vLLM-SR (System Duo)',
    aliases: ['vllmsr', 'system-duo', 'systemduo', 'duo'],
    version: '1.0.0',
    description:
      'Free OpenAI-compatible semantic routing gateway (System Duo) with automatic model & reasoning effort selection via vllm-sr/auto.',
    tier: 'free',
    category: 'freeTier',
    color: '#00C2DE',
    website: 'https://app.vllm-sr.ai',
    signupUrl: 'https://app.vllm-sr.ai/keys',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning', 'json_schema'],
    authModes: ['apiKey'],
    authFields: [
      { name: 'apiKey', label: 'System Duo API Key', type: 'secret', required: true, placeholder: 'sk-vsr-...' },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://app.vllm-sr.ai/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [
    {
      id: 'vllm-sr/auto',
      name: 'vLLM-SR Auto (System Two)',
      family: 'vllm-sr',
      contextWindow: 1_000_000,
      free: true,
      pricing: { inputPerM: 0, outputPerM: 0 },
    },
    {
      id: 'vllm-sr/norn-1',
      name: 'vLLM-SR Norn-1',
      family: 'vllm-sr',
      contextWindow: 1_000_000,
      free: true,
      pricing: { inputPerM: 0, outputPerM: 0 },
    },
    {
      id: 'mobi',
      name: 'Mobi (System Two)',
      family: 'vllm-sr',
      contextWindow: 1_000_000,
      free: true,
      pricing: { inputPerM: 0, outputPerM: 0 },
    },
  ],
  ...vllmSrBase,
  async fetchModels(ctx: CallContext) {
    const base = String(ctx.credential.baseUrl || 'https://app.vllm-sr.ai/v1').replace(/\/+$/, '');
    const apiKey = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '');
    const headers: Record<string, string> = {};
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await ctx.fetch(`${base}/models`, { method: 'GET', headers, signal: ctx.signal });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as {
      data?: Array<{ id: string; context_length?: number; system?: string }>;
    };
    const all = Array.isArray(json.data) ? json.data : [];
    const systemTwo = all.filter((m) => m.system === 'two');
    const selected = systemTwo.length > 0 ? systemTwo : all;
    return selected.map((m) => ({
      id: m.id,
      name: m.id,
      family: 'vllm-sr',
      contextWindow: m.context_length ?? 1_000_000,
      free: true,
    }));
  },
  async healthCheck(ctx: CallContext) {
    const t0 = Date.now();
    const base = String(ctx.credential.baseUrl || 'https://app.vllm-sr.ai/v1').replace(/\/+$/, '');
    const origin = base.replace(/\/v1$/i, '');
    const apiKey = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '').trim();
    if (!apiKey) {
      return { ok: false, latencyMs: 0, message: 'Missing System Duo API key' };
    }
    const selfPath = apiKey.startsWith('sk-pt-') ? '/pt/api/keys/self' : '/api/keys/self';
    try {
      const res = await ctx.fetch(`${origin}${selfPath}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: ctx.signal,
      });
      const latencyMs = Date.now() - t0;
      if (res.status === 404) {
        return await vllmSrBase.healthCheck(ctx);
      }
      if (!res.ok) {
        return { ok: false, latencyMs, message: `HTTP ${res.status}` };
      }
      const models = await vllmSrProvider.fetchModels!(ctx).catch(() => []);
      return { ok: true, latencyMs, modelsCount: models.length || undefined };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - t0, message: e instanceof Error ? e.message : String(e) };
    }
  },
  async fetchQuota(ctx: CallContext): Promise<ProviderQuotaSnapshot[]> {
    const apiKey = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '').trim();
    if (!apiKey) return [];
    const origin = String(ctx.credential.baseUrl || 'https://app.vllm-sr.ai/v1')
      .replace(/\/+$/, '')
      .replace(/\/v1$/i, '');
    const usagePath = apiKey.startsWith('sk-pt-') ? '/pt/api/keys/self/usage' : '/api/keys/self/usage/s2';
    const res = await ctx.fetch(`${origin}${usagePath}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctx.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as {
      quota?: {
        tokens_today?: number;
        tokens_per_day?: number;
        requests_today?: number;
        requests_per_day?: number;
        resets_at?: string;
      };
    };
    const q = json.quota;
    if (!q) return [];
    const parsedReset = q.resets_at ? Date.parse(q.resets_at) : NaN;
    const resetAt = Number.isFinite(parsedReset) ? parsedReset : null;
    const snaps: ProviderQuotaSnapshot[] = [];
    const tokLimit = Number(q.tokens_per_day);
    const tokUsed = Number(q.tokens_today ?? 0);
    if (Number.isFinite(tokLimit) && tokLimit > 0) {
      snaps.push({
        windowKey: 'vllm-sr-daily-tokens',
        used: Number.isFinite(tokUsed) ? Math.max(0, tokUsed) : 0,
        limitVal: tokLimit,
        unit: 'tokens',
        resetAt,
        inferred: false,
      });
    }
    const reqLimit = Number(q.requests_per_day);
    const reqUsed = Number(q.requests_today ?? 0);
    if (Number.isFinite(reqLimit) && reqLimit > 0) {
      snaps.push({
        windowKey: 'vllm-sr-daily-requests',
        used: Number.isFinite(reqUsed) ? Math.max(0, reqUsed) : 0,
        limitVal: reqLimit,
        unit: 'requests',
        resetAt,
        inferred: false,
      });
    }
    return snaps;
  },
});

const glmProvider = defineProvider({
  manifest: {
    id: 'glm',
    name: 'Zai GLM Coding',
    aliases: ['zai'],
    version: '1.0.0',
    tier: 'cheap',
    category: 'oauth',
    color: '#2563EB',
    website: 'https://open.bigmodel.cn',
    capabilities: ['chat', 'stream', 'tools', 'reasoning'],
    authModes: ['apiKey', 'oauth-poll'],
    authFields: [
      { name: 'apiKey', label: 'Zai / BigModel API Key', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.z.ai/api/coding/paas/v4' },
    ],
    defaultBudgets: [{ id: 'daily', kind: 'calendar', unit: 'tokens', limit: 5_000_000, calendarPeriod: 'day', resetTimeUtc: '02:00' }],
  },
  source: 'builtin',
  staticModels: [
    { id: 'glm-5.1', name: 'GLM-5.1', family: 'glm-5', contextWindow: 200_000, pricing: { inputPerM: 0.6, outputPerM: 0.6 } },
    { id: 'glm-5', name: 'GLM-5', family: 'glm-5', contextWindow: 200_000, pricing: { inputPerM: 0.6, outputPerM: 0.6 } },
    { id: 'glm-4.7', name: 'GLM-4.7', family: 'glm-4', contextWindow: 128_000, pricing: { inputPerM: 0.5, outputPerM: 0.5 } },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.z.ai/api/coding/paas/v4') }),
});

const minimaxProvider = defineProvider({
  manifest: {
    id: 'minimax',
    name: 'MiniMax Coding',
    aliases: ['mm'],
    version: '1.0.0',
    tier: 'cheap',
    category: 'apikey',
    color: '#E11D48',
    website: 'https://platform.minimaxi.com',
    capabilities: ['chat', 'stream', 'tools', 'reasoning'],
    authModes: ['apiKey'],
    authFields: [
      { name: 'apiKey', label: 'MiniMax API Key', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.minimax.io/v1' },
    ],
    defaultBudgets: [{ id: 'rolling-5h', kind: 'rolling', unit: 'tokens', limit: 5_000_000, periodSeconds: 18_000 }],
  },
  source: 'builtin',
  staticModels: [
    { id: 'MiniMax-M2.7', name: 'MiniMax M2.7', family: 'minimax-m2', contextWindow: 200_000, pricing: { inputPerM: 0.2, outputPerM: 0.6 } },
    { id: 'MiniMax-M2.5', name: 'MiniMax M2.5', family: 'minimax-m2', contextWindow: 200_000, pricing: { inputPerM: 0.2, outputPerM: 0.6 } },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.minimax.io/v1') }),
});

const kimiProvider = defineProvider({
  manifest: {
    id: 'kimi',
    name: 'Kimi (Moonshot AI)',
    aliases: ['moonshot'],
    version: '1.0.0',
    tier: 'cheap',
    category: 'oauth',
    color: '#6366F1',
    website: 'https://platform.moonshot.ai',
    capabilities: ['chat', 'stream', 'tools', 'reasoning'],
    authModes: ['apiKey', 'oauth-poll'],
    authFields: [
      { name: 'apiKey', label: 'Kimi API Key', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.moonshot.ai/v1' },
    ],
    defaultBudgets: [{ id: 'monthly', kind: 'calendar', unit: 'tokens', limit: 10_000_000, calendarPeriod: 'month', resetTimeUtc: '00:00' }],
  },
  source: 'builtin',
  staticModels: [
    { id: 'kimi-k2.5', name: 'Kimi K2.5', family: 'kimi-k2', contextWindow: 256_000, pricing: { inputPerM: 0.6, outputPerM: 2.0 } },
    { id: 'kimi-k2.5-thinking', name: 'Kimi K2.5 Thinking', family: 'kimi-k2', contextWindow: 256_000, pricing: { inputPerM: 0.6, outputPerM: 2.0 } },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.moonshot.ai/v1') }),
  async fetchQuota(ctx: CallContext): Promise<ProviderQuotaSnapshot[]> {
    const apiKey = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '');
    if (!apiKey) return [];
    const base = String(ctx.credential.baseUrl || 'https://api.moonshot.ai/v1').replace(/\/+$/, '');
    const res = await ctx.fetch(`${base}/users/me/balance`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctx.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as {
      data?: { available_balance?: number; voucher_balance?: number; cash_balance?: number };
    };
    const avail = Number(json.data?.available_balance);
    if (!Number.isFinite(avail)) return [];
    return [
      {
        windowKey: 'moonshot-balance',
        used: 0,
        limitVal: Math.max(0, avail),
        unit: 'usd',
        resetAt: null,
        inferred: false,
      },
    ];
  },
});

const opencodeFreeProvider = defineProvider({
  manifest: {
    id: 'opencode',
    name: 'OpenCode Free',
    aliases: ['oc'],
    version: '1.0.0',
    description: 'No-auth free tier with automatic model discovery from opencode.ai/zen/v1.',
    tier: 'free',
    category: 'free',
    color: '#14B8A6',
    website: 'https://opencode.ai',
    capabilities: ['chat', 'stream', 'tools'],
    authModes: ['none'],
    authFields: [
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://opencode.ai/zen/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [{ id: 'opencode-free-auto', name: 'OpenCode Free (Auto)', free: true, pricing: { inputPerM: 0, outputPerM: 0 } }],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://opencode.ai/zen/v1') }),
});

const kiroProvider = defineProvider({
  manifest: {
    id: 'kiro',
    name: 'Kiro AI',
    aliases: ['kr'],
    version: '1.0.0',
    description: 'Kiro AI free/pro tier (Claude 4.5, GLM-5, MiniMax).',
    tier: 'free',
    category: 'free',
    color: '#8B5CF6',
    website: 'https://kiro.dev',
    capabilities: ['chat', 'stream', 'tools'],
    authModes: ['apiKey', 'oauth-poll'],
    authFields: [
      { name: 'apiKey', label: 'Access Token / API Key', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Gateway Base URL', type: 'url', default: 'https://api.kiro.dev/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5 (Kiro)', family: 'claude-sonnet-4', free: true },
    { id: 'glm-5', name: 'GLM-5 (Kiro)', family: 'glm-5', free: true },
    { id: 'MiniMax-M2.5', name: 'MiniMax M2.5 (Kiro)', family: 'minimax-m2', free: true },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.kiro.dev/v1') }),
});

const claudeCodeProvider = defineProvider({
  manifest: {
    id: 'claude-code',
    name: 'Claude Code (Subscription)',
    aliases: ['cc'],
    version: '1.0.0',
    tier: 'subscription',
    category: 'oauth',
    color: '#D97757',
    website: 'https://claude.ai',
    capabilities: ['chat', 'stream', 'tools', 'vision', 'reasoning', 'prompt_cache'],
    authModes: ['oauth-pkce', 'apiKey'],
    authFields: [
      { name: 'apiKey', label: 'OAuth Token / Session Key', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.anthropic.com/v1' },
    ],
    defaultBudgets: [
      { id: 'rolling-5h', kind: 'rolling', unit: 'tokens', limit: 4_000_000, periodSeconds: 18_000 },
      { id: 'weekly', kind: 'calendar', unit: 'tokens', limit: 40_000_000, calendarPeriod: 'week', resetTimeUtc: '00:00' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'claude-opus-4-6', name: 'Claude Opus 4.6 (CC)', family: 'claude-opus-4', contextWindow: 200_000 },
    { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6 (CC)', family: 'claude-sonnet-4', contextWindow: 200_000 },
  ],
  ...anthropicCompatible({
    baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.anthropic.com/v1'),
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
  }),
});

const codexProvider = defineProvider({
  manifest: {
    id: 'codex',
    name: 'OpenAI Codex (Subscription)',
    aliases: ['cx'],
    version: '1.0.0',
    tier: 'subscription',
    category: 'oauth',
    color: '#10A37F',
    website: 'https://chatgpt.com',
    capabilities: ['chat', 'stream', 'tools', 'reasoning'],
    authModes: ['oauth-pkce', 'apiKey'],
    authFields: [
      { name: 'apiKey', label: 'Codex OAuth Token', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.openai.com/v1' },
    ],
    defaultBudgets: [
      { id: 'rolling-5h', kind: 'rolling', unit: 'tokens', limit: 4_000_000, periodSeconds: 18_000 },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'gpt-5.4', name: 'GPT-5.4 (Codex)', family: 'gpt-5', contextWindow: 256_000 },
    { id: 'gpt-5.3-codex', name: 'GPT-5.3 Codex', family: 'gpt-5', contextWindow: 256_000 },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.openai.com/v1') }),
});

const copilotProvider = defineProvider({
  manifest: {
    id: 'github-copilot',
    name: 'GitHub Copilot',
    aliases: ['gh', 'github'],
    version: '1.0.0',
    tier: 'subscription',
    category: 'oauth',
    color: '#6E7681',
    website: 'https://github.com/features/copilot',
    capabilities: ['chat', 'stream', 'tools'],
    authModes: ['oauth-poll', 'apiKey'],
    authFields: [
      { name: 'apiKey', label: 'Copilot Token', type: 'secret', required: true },
      { name: 'baseUrl', label: 'Base URL', type: 'url', default: 'https://api.githubcopilot.com' },
    ],
  },
  source: 'builtin',
  staticModels: [
    { id: 'claude-sonnet-4.6', name: 'Claude Sonnet 4.6 (Copilot)', family: 'claude-sonnet-4' },
    { id: 'gpt-5.4', name: 'GPT-5.4 (Copilot)', family: 'gpt-5' },
  ],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || 'https://api.githubcopilot.com') }),
});

const ollamaLocalProvider = defineProvider({
  manifest: {
    id: 'ollama-local',
    name: 'Ollama Local',
    aliases: ['ollama'],
    version: '1.0.0',
    tier: 'selfhosted',
    category: 'selfhosted',
    color: '#A1A1AA',
    website: 'https://ollama.com',
    capabilities: ['chat', 'stream', 'tools'],
    authModes: ['none'],
    authFields: [
      { name: 'baseUrl', label: 'Ollama Base URL', type: 'url', required: true, default: 'http://127.0.0.1:11434/v1' },
    ],
  },
  source: 'builtin',
  staticModels: [{ id: 'qwen2.5-coder:32b', name: 'Qwen 2.5 Coder 32B (Local)', free: true }],
  ...openAICompatible({
    // Strict no cloud fallback for self-hosted providers
    baseUrl: (ctx) => String(ctx.credential.baseUrl || ''),
  }),
});

const selfhostedProvider = defineProvider({
  manifest: {
    id: 'selfhosted-openai',
    name: 'Self-Hosted (vLLM / llama.cpp / LM Studio)',
    aliases: ['local', 'vllm', 'llamacpp'],
    version: '1.0.0',
    description: 'Any local OpenAI-compatible server. Never falls back to cloud if baseUrl is missing.',
    tier: 'selfhosted',
    category: 'selfhosted',
    color: '#71717A',
    capabilities: ['chat', 'stream', 'tools'],
    authModes: ['apiKey', 'none'],
    authFields: [
      { name: 'baseUrl', label: 'Server Base URL (include /v1)', type: 'url', required: true, placeholder: 'http://127.0.0.1:8080/v1' },
      { name: 'apiKey', label: 'API Key (placeholder if none)', type: 'secret', required: false, default: 'local' },
    ],
  },
  source: 'builtin',
  staticModels: [],
  ...openAICompatible({ baseUrl: (ctx) => String(ctx.credential.baseUrl || '') }),
});

// --- Level 1 Declarative YAML Preset Pack (9Router Cloud & Cheap API Providers) ---

const YAML_PRESETS: string[] = [
  `id: openrouter\nname: OpenRouter\naliases: [or]\nbaseUrl: https://openrouter.ai/api/v1\ntier: cloud\ncategory: freeTier\ncolor: "#6366F1"\nwebsite: https://openrouter.ai`,
  `id: deepseek\nname: DeepSeek\naliases: [ds]\nbaseUrl: https://api.deepseek.com/v1\ntier: cheap\ncategory: apikey\ncolor: "#3B82F6"\nwebsite: https://platform.deepseek.com\nmodels:\n  - { id: deepseek-chat, contextWindow: 128000, pricing: { inputPerM: 0.27, outputPerM: 1.1 } }\n  - { id: deepseek-reasoner, contextWindow: 128000, pricing: { inputPerM: 0.55, outputPerM: 2.19 } }`,
  `id: groq\nname: Groq\nbaseUrl: https://api.groq.com/openai/v1\ntier: free\ncategory: apikey\ncolor: "#F97316"\nwebsite: https://console.groq.com`,
  `id: xai\nname: xAI (Grok)\naliases: [grok]\nbaseUrl: https://api.x.ai/v1\ntier: cloud\ncategory: apikey\ncolor: "#E4E4E7"\nwebsite: https://console.x.ai`,
  `id: mistral\nname: Mistral AI\nbaseUrl: https://api.mistral.ai/v1\ntier: cloud\ncategory: apikey\ncolor: "#F59E0B"\nwebsite: https://console.mistral.ai`,
  `id: perplexity\nname: Perplexity\naliases: [pplx]\nbaseUrl: https://api.perplexity.ai\ntier: cloud\ncategory: apikey\ncolor: "#06B6D4"\nwebsite: https://www.perplexity.ai`,
  `id: together\nname: Together AI\nbaseUrl: https://api.together.xyz/v1\ntier: cloud\ncategory: apikey\ncolor: "#0EA5E9"\nwebsite: https://api.together.xyz`,
  `id: fireworks\nname: Fireworks AI\nbaseUrl: https://api.fireworks.ai/inference/v1\ntier: cloud\ncategory: apikey\ncolor: "#A855F7"\nwebsite: https://fireworks.ai`,
  `id: cerebras\nname: Cerebras\nbaseUrl: https://api.cerebras.ai/v1\ntier: free\ncategory: apikey\ncolor: "#EC4899"\nwebsite: https://cloud.cerebras.ai`,
  `id: nvidia\nname: NVIDIA NIM\naliases: [nim]\nbaseUrl: https://integrate.api.nvidia.com/v1\ntier: free\ncategory: freeTier\ncolor: "#76B900"\nwebsite: https://build.nvidia.com`,
  `id: amd-tokenlab\nname: AMD TokenLab\naliases: [tokenlab, amd]\ndescription: Free OpenAI-compatible open-weight inference on AMD Instinct & Radeon GPUs.\nbaseUrl: https://api.tokenlab.amd.com/v1\ntier: free\ncategory: freeTier\ncolor: "#ED1C24"\nwebsite: https://notebooks.amd.com/tokenlab\nsignupUrl: https://notebooks.amd.com/tokenlab\ncapabilities: [chat, stream, tools, vision, reasoning]\nmodels:\n  - { id: DeepSeek-V4.1-Flash, name: DeepSeek V4.1 Flash, family: deepseek, free: true }\n  - { id: DeepSeek-V4-Flash, name: DeepSeek V4 Flash, family: deepseek, free: true }\n  - { id: Qwen4-35B-A3B, name: Qwen 4 35B A3B, family: qwen, free: true }\n  - { id: Qwen3.8-27B, name: Qwen 3.8 27B, family: qwen, free: true }\n  - { id: Gemma-4-31B-IT, name: Gemma 4 31B IT, family: gemma, free: true }\n  - { id: MiniCPM-V-4.7-35B-A3B, name: MiniCPM-V 4.7 35B A3B, family: minicpm, free: true }\n  - { id: MiniCPM5-2B, name: MiniCPM5 2B, family: minicpm, free: true }`,
  `id: siliconflow\nname: SiliconFlow\nbaseUrl: https://api.siliconflow.cn/v1\ntier: cheap\ncategory: apikey\ncolor: "#6366F1"\nwebsite: https://cloud.siliconflow.cn`,
  `id: nebius\nname: Nebius AI\nbaseUrl: https://api.studio.nebius.ai/v1\ntier: cheap\ncategory: apikey\ncolor: "#38BDF8"\nwebsite: https://studio.nebius.ai`,
  `id: chutes\nname: Chutes AI\nbaseUrl: https://llm.chutes.ai/v1\ntier: cheap\ncategory: apikey\ncolor: "#22C55E"\nwebsite: https://chutes.ai`,
  `id: hyperbolic\nname: Hyperbolic\nbaseUrl: https://api.hyperbolic.xyz/v1\ntier: cheap\ncategory: apikey\ncolor: "#8B5CF6"\nwebsite: https://app.hyperbolic.xyz`,
  `id: alicode-intl\nname: Alibaba Coding (Qwen)\naliases: [qwen, dashscope]\nbaseUrl: https://dashscope-intl.aliyuncs.com/compatible-mode/v1\ntier: cheap\ncategory: apikey\ncolor: "#FF6A00"\nwebsite: https://modelstudio.console.alibabacloud.com`,
  `id: tencent\nname: Tencent Hunyuan\nbaseUrl: https://api.hunyuan.cloud.tencent.com/v1\ntier: cheap\ncategory: apikey\ncolor: "#0052D9"\nwebsite: https://cloud.tencent.com`,
  `id: volcengine-ark\nname: Volcengine Ark (ByteDance)\naliases: [ark, doubao]\nbaseUrl: https://ark.cn-beijing.volces.com/api/v3\ntier: cheap\ncategory: apikey\ncolor: "#3B82F6"\nwebsite: https://console.volcengine.com/ark`,
  `id: cloudflare-ai\nname: Cloudflare Workers AI\nbaseUrl: https://api.cloudflare.com/client/v4/accounts/ACCOUNT_ID/ai/v1\ntier: free\ncategory: freeTier\ncolor: "#F38020"\nwebsite: https://developers.cloudflare.com/workers-ai`,
  `id: vercel-ai-gateway\nname: Vercel AI Gateway\nbaseUrl: https://ai-gateway.vercel.sh/v1\ntier: cloud\ncategory: apikey\ncolor: "#E4E4E7"\nwebsite: https://vercel.com/ai-gateway`,
  `id: venice\nname: Venice AI\nbaseUrl: https://api.venice.ai/api/v1\ntier: cloud\ncategory: apikey\ncolor: "#EF4444"\nwebsite: https://venice.ai`,
  `id: sambanova\nname: SambaNova\nbaseUrl: https://api.sambanova.ai/v1\ntier: free\ncategory: apikey\ncolor: "#F97316"\nwebsite: https://cloud.sambanova.ai`,
  `id: huggingface\nname: HuggingFace Inference\naliases: [hf]\nbaseUrl: https://router.huggingface.co/v1\ntier: free\ncategory: apikey\ncolor: "#FFD21E"\nwebsite: https://huggingface.co`,
  `id: vertex\nname: Google Vertex AI\nbaseUrl: https://us-central1-aiplatform.googleapis.com/v1beta1/projects/PROJECT/locations/us-central1/endpoints/openapi\ntier: free\ncategory: freeTier\ncolor: "#4285F4"\nwebsite: https://console.cloud.google.com/vertex-ai`,
];

const BUILTIN_QUOTA_FETCHERS: Record<string, (ctx: CallContext) => Promise<ProviderQuotaSnapshot[]>> = {
  openrouter: async (ctx) => {
    const apiKey = String(ctx.credential.apiKey ?? '');
    if (!apiKey) return [];
    const base = String(ctx.credential.baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    const res = await ctx.fetch(`${base}/auth/key`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctx.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as {
      data?: { usage?: number; limit?: number | null; limit_remaining?: number | null };
    };
    const d = json.data;
    if (!d) return [];
    const used = Number(d.usage ?? 0);
    const limit = d.limit != null ? Number(d.limit) : null;
    const rem = d.limit_remaining != null ? Number(d.limit_remaining) : null;
    if (limit != null && Number.isFinite(limit) && limit > 0) {
      return [
        {
          windowKey: 'openrouter-credits',
          used: Number.isFinite(used) ? Math.max(0, used) : 0,
          limitVal: limit,
          unit: 'usd',
          resetAt: null,
          inferred: false,
        },
      ];
    }
    if (rem != null && Number.isFinite(rem)) {
      return [
        {
          windowKey: 'openrouter-balance',
          used: 0,
          limitVal: Math.max(0, rem),
          unit: 'usd',
          resetAt: null,
          inferred: false,
        },
      ];
    }
    return [];
  },

  deepseek: async (ctx) => {
    const apiKey = String(ctx.credential.apiKey ?? '');
    if (!apiKey) return [];
    const base = String(ctx.credential.baseUrl || 'https://api.deepseek.com/v1')
      .replace(/\/+$/, '')
      .replace(/\/v1$/, '');
    const res = await ctx.fetch(`${base}/user/balance`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctx.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as {
      balance_infos?: Array<{ currency?: string; total_balance?: string | number }>;
    };
    const infos = Array.isArray(json.balance_infos) ? json.balance_infos : [];
    const snaps: ProviderQuotaSnapshot[] = [];
    for (const info of infos) {
      const total = Number(info.total_balance);
      if (!Number.isFinite(total)) continue;
      snaps.push({
        windowKey: 'deepseek-balance',
        used: 0,
        limitVal: Math.max(0, total),
        unit: String(info.currency || 'USD').toLowerCase(),
        resetAt: null,
        inferred: false,
      });
    }
    return snaps;
  },

  siliconflow: async (ctx) => {
    const apiKey = String(ctx.credential.apiKey ?? '');
    if (!apiKey) return [];
    const base = String(ctx.credential.baseUrl || 'https://api.siliconflow.cn/v1').replace(/\/+$/, '');
    const res = await ctx.fetch(`${base}/user/info`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: ctx.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json().catch(() => ({}))) as {
      data?: { totalBalance?: string | number; balance?: string | number };
    };
    const total = Number(json.data?.totalBalance ?? json.data?.balance);
    if (!Number.isFinite(total)) return [];
    return [
      {
        windowKey: 'siliconflow-balance',
        used: 0,
        limitVal: Math.max(0, total),
        unit: 'cny',
        resetAt: null,
        inferred: false,
      },
    ];
  },
};

export function getBuiltinProviders(): ProviderModule[] {
  const dedicated: ProviderModule[] = [
    workbuddyProvider,
    inferwayProvider,
    openaiProvider,
    anthropicProvider,
    geminiProvider,
    adaptionProvider,
    vllmSrProvider,
    glmProvider,
    minimaxProvider,
    kimiProvider,
    opencodeFreeProvider,
    kiroProvider,
    claudeCodeProvider,
    codexProvider,
    copilotProvider,
    ollamaLocalProvider,
    selfhostedProvider,
  ];
  const yamlCompiled = [...YAML_PRESETS, ...EXTENDED_YAML_PRESETS].map((y) => {
    const mod = compileYamlProvider(y);
    const fetcher = BUILTIN_QUOTA_FETCHERS[mod.manifest.id];
    return fetcher ? { ...mod, source: 'builtin' as const, fetchQuota: fetcher } : { ...mod, source: 'builtin' as const };
  });
  return [...dedicated, ...yamlCompiled];
}

export function registerBuiltinProviders(registry: PluginRegistry): number {
  const all = getBuiltinProviders();
  for (const mod of all) {
    registry.register(mod);
  }
  return all.length;
}
