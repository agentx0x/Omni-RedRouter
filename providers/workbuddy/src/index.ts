import crypto from 'node:crypto';
import {
  defineProvider,
  openAICompatible,
  type CallContext,
  type ErrorClass,
  type ProviderModelInfo,
  type ProviderQuotaSnapshot,
  type UpstreamErrorInfo,
} from '@omni/provider-sdk';

export type WorkBuddyRegion = 'intl' | 'cn' | 'custom';

export const WORKBUDDY_ENDPOINTS: Record<'intl' | 'cn', { baseUrl: string; platform: string; userAgent: string; ideType: string }> = {
  intl: {
    baseUrl: 'https://www.codebuddy.ai',
    platform: 'ide',
    userAgent: 'IDE/2.108.1 CodeBuddy/2.108.1',
    ideType: 'IDE',
  },
  cn: {
    baseUrl: 'https://copilot.tencent.com',
    platform: 'CLI',
    userAgent: 'CLI/2.108.1 CodeBuddy/2.108.1',
    ideType: 'CLI',
  },
};

export const WORKBUDDY_STATIC_MODELS: ProviderModelInfo[] = [
  { id: 'glm-5', name: 'GLM-5 (WorkBuddy)', family: 'glm-5', contextWindow: 200_000, maxOutputTokens: 16_384, capabilities: ['chat', 'stream', 'tools', 'reasoning'] },
  { id: 'deepseek-v3.2', name: 'DeepSeek V3.2 (WorkBuddy)', family: 'deepseek-v3', contextWindow: 128_000, maxOutputTokens: 16_384, capabilities: ['chat', 'stream', 'tools', 'reasoning'] },
  { id: 'kimi-k2.5', name: 'Kimi K2.5 (WorkBuddy)', family: 'kimi-k2', contextWindow: 256_000, maxOutputTokens: 16_384, capabilities: ['chat', 'stream', 'tools', 'reasoning'] },
  { id: 'minimax-m2.5', name: 'MiniMax M2.5 (WorkBuddy)', family: 'minimax-m2', contextWindow: 200_000, maxOutputTokens: 16_384, capabilities: ['chat', 'stream', 'tools'] },
  { id: 'hunyuan-turbos', name: 'Tencent Hunyuan TurboS', family: 'hunyuan', contextWindow: 128_000, maxOutputTokens: 8_192, capabilities: ['chat', 'stream', 'tools'] },
];

function resolveRegionConfig(credential: Record<string, unknown>) {
  const region = (credential.region === 'cn' ? 'cn' : credential.region === 'custom' ? 'custom' : 'intl') as WorkBuddyRegion;
  const preset = region === 'cn' ? WORKBUDDY_ENDPOINTS.cn : WORKBUDDY_ENDPOINTS.intl;
  const customBase = typeof credential.baseUrl === 'string' && credential.baseUrl.trim() ? credential.baseUrl.trim().replace(/\/+$/, '') : '';
  return {
    region,
    baseUrl: region === 'custom' && customBase ? customBase : preset.baseUrl,
    platform: preset.platform,
    userAgent: preset.userAgent,
    ideType: preset.ideType,
  };
}

export function classifyWorkBuddyError(err: UpstreamErrorInfo): ErrorClass | undefined {
  const body = err.bodyText || '';
  const code = String(err.bodyJson?.code ?? (err.bodyJson?.error as Record<string, unknown> | undefined)?.code ?? '');
  // 11140: Tencent risk-control generation restriction (auth/billing still works, generation is restricted)
  if (code === '11140' || body.includes('11140')) {
    return 'account_restricted';
  }
  // 11128: Channel / identity header mismatch
  if (code === '11128' || body.includes('11128')) {
    return 'server_error';
  }
  return undefined;
}

export function parseWorkBuddyQuotaPayload(json: Record<string, unknown>): ProviderQuotaSnapshot[] {
  const data = (json.data ?? json) as Record<string, unknown>;
  const resp = (data.Response ?? data) as Record<string, unknown>;
  const inner = (resp.Data ?? resp) as Record<string, unknown>;
  const accounts = (inner.Accounts as Array<Record<string, unknown>> | undefined) ?? [];
  const now = Date.now();
  return accounts.map((acc, i) => {
    const total = Number(acc.Total ?? acc.Quota ?? acc.Limit ?? 0);
    const remain = Number(acc.Remain ?? acc.Remaining ?? acc.Balance ?? 0);
    const used = Math.max(0, total - remain);
    const resetRaw = acc.ExpireTime ?? acc.ResetAt;
    const resetAt = typeof resetRaw === 'number' ? (resetRaw < 1e12 ? resetRaw * 1000 : resetRaw) : typeof resetRaw === 'string' ? Date.parse(resetRaw) || null : null;
    return {
      windowKey: String(acc.PackageName ?? acc.Type ?? `bucket_${i}`),
      used,
      limitVal: total,
      unit: 'credits',
      resetAt,
      inferred: false,
    };
  });
}

export function generateWorkBuddyClientConfig(opts: { baseUrl: string; apiKey: string; model: string }) {
  const fullChatUrl = `${opts.baseUrl.replace(/\/+$/, '')}/v1/chat/completions`;
  return {
    filePath: '~/.workbuddy/models.json',
    content: JSON.stringify(
      {
        models: [
          {
            name: `Omni-RedRouter (${opts.model})`,
            model: opts.model,
            apiBase: fullChatUrl,
            apiKey: opts.apiKey,
            provider: 'openai',
          },
        ],
      },
      null,
      2
    ),
  };
}

const adapter = openAICompatible({
  baseUrl: (ctx) => resolveRegionConfig(ctx.credential).baseUrl,
  chatPath: '/v2/chat/completions',
  modelsPath: '/v2/models',
  forceStream: true,
  headers: (ctx, req) => {
    const cfg = resolveRegionConfig(ctx.credential);
    return {
      'User-Agent': cfg.userAgent,
      'X-Product': 'SaaS',
      'X-IDE-Type': cfg.ideType,
      'X-IDE-Name': cfg.ideType,
      'x-requested-with': 'XMLHttpRequest',
      'x-codebuddy-request': '1',
      'x-request-id': req.metadata.requestId || crypto.randomUUID(),
      'x-conversation-id': req.metadata.sessionId || crypto.randomUUID(),
    };
  },
  classifyError: classifyWorkBuddyError,
});

export const workbuddyProvider = defineProvider({
  manifest: {
    id: 'workbuddy',
    name: 'WorkBuddy / CodeBuddy',
    aliases: ['wb', 'cbai', 'cbcn', 'codebuddy', 'codebuddy-intl', 'codebuddy-cn'],
    version: '1.0.0',
    description: 'Tencent Cloud WorkBuddy & CodeBuddy (Intl + CN) with OAuth polling, API key/session import, billing quota sync, and 11140 risk-control failover.',
    tier: 'subscription',
    category: 'oauth',
    color: '#006EFF',
    website: 'https://www.codebuddy.ai',
    signupUrl: 'https://www.codebuddy.ai',
    capabilities: ['chat', 'stream', 'tools', 'reasoning'],
    authModes: ['oauth-poll', 'apiKey'],
    authFields: [
      {
        name: 'region',
        label: 'Region / Channel',
        type: 'select',
        default: 'intl',
        options: [
          { label: 'International (codebuddy.ai / workbuddy.ai)', value: 'intl' },
          { label: 'China (copilot.tencent.com)', value: 'cn' },
          { label: 'Custom Endpoint', value: 'custom' },
        ],
      },
      {
        name: 'apiKey',
        label: 'Access Token / API Key',
        type: 'secret',
        required: true,
        placeholder: 'Paste OAuth access token or API key',
        description: 'Obtained via OAuth login or imported from workbuddy-<uid>.json',
      },
      {
        name: 'refreshToken',
        label: 'Refresh Token (optional)',
        type: 'secret',
        required: false,
      },
      {
        name: 'baseUrl',
        label: 'Custom Base URL (only for Custom region)',
        type: 'url',
        required: false,
        placeholder: 'https://www.codebuddy.ai',
      },
    ],
    defaultBudgets: [
      { id: 'rolling-5h', kind: 'rolling', unit: 'tokens', limit: 3_000_000, periodSeconds: 18_000 },
    ],
  },
  source: 'builtin',
  staticModels: WORKBUDDY_STATIC_MODELS,
  chat: adapter.chat,
  healthCheck: adapter.healthCheck,
  classifyError: classifyWorkBuddyError,

  async fetchQuota(ctx: CallContext): Promise<ProviderQuotaSnapshot[]> {
    const cfg = resolveRegionConfig(ctx.credential);
    const token = String(ctx.credential.apiKey ?? ctx.credential.accessToken ?? '');
    if (!token) return [];
    const res = await ctx.fetch(`${cfg.baseUrl}/v2/billing/meter/get-user-resource`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'User-Agent': cfg.userAgent,
        'X-Product': 'SaaS',
        'x-codebuddy-request': '1',
      },
      body: JSON.stringify({}),
      signal: ctx.signal,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as Record<string, unknown>;
    return parseWorkBuddyQuotaPayload(json);
  },

  oauth: {
    async startPoll({ region = 'intl', fetch: fetchImpl }) {
      const cfg = region === 'cn' ? WORKBUDDY_ENDPOINTS.cn : WORKBUDDY_ENDPOINTS.intl;
      const res = await fetchImpl(`${cfg.baseUrl}/v2/plugin/auth/state?platform=${cfg.platform}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': cfg.userAgent },
        body: JSON.stringify({ platform: cfg.platform }),
      });
      if (!res.ok) throw new Error(`WorkBuddy OAuth init failed: HTTP ${res.status}`);
      const json = (await res.json()) as Record<string, unknown>;
      const data = (json.data ?? json) as Record<string, unknown>;
      return {
        authUrl: String(data.authUrl ?? data.loginUrl ?? `${cfg.baseUrl}/login`),
        pollToken: String(data.state ?? data.pollToken ?? ''),
        intervalMs: 5000,
        expiresAt: Date.now() + 5 * 60_000,
      };
    },

    async checkPoll({ pollToken, region = 'intl', fetch: fetchImpl }) {
      const cfg = region === 'cn' ? WORKBUDDY_ENDPOINTS.cn : WORKBUDDY_ENDPOINTS.intl;
      const res = await fetchImpl(`${cfg.baseUrl}/v2/plugin/auth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': cfg.userAgent },
        body: JSON.stringify({ state: pollToken, platform: cfg.platform }),
      });
      if (res.status === 202 || res.status === 404) return { status: 'pending' };
      if (!res.ok) return { status: 'error', error: `HTTP ${res.status}` };
      const json = (await res.json()) as Record<string, unknown>;
      const data = (json.data ?? json) as Record<string, unknown>;
      const accessToken = data.accessToken ?? data.access_token;
      if (!accessToken) return { status: 'pending' };
      return {
        status: 'complete',
        credential: {
          region,
          apiKey: String(accessToken),
          refreshToken: data.refreshToken ?? data.refresh_token ?? '',
        },
      };
    },

    async refresh(credential, fetchImpl) {
      const cfg = resolveRegionConfig(credential);
      const refreshToken = String(credential.refreshToken ?? '');
      if (!refreshToken) return credential;
      const res = await fetchImpl(`${cfg.baseUrl}/v2/plugin/auth/token/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': cfg.userAgent },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) throw new Error(`WorkBuddy token refresh failed: HTTP ${res.status}`);
      const json = (await res.json()) as Record<string, unknown>;
      const data = (json.data ?? json) as Record<string, unknown>;
      return {
        ...credential,
        apiKey: String(data.accessToken ?? data.access_token ?? credential.apiKey),
        refreshToken: String(data.refreshToken ?? data.refresh_token ?? refreshToken),
      };
    },
  },
});

export default workbuddyProvider;
