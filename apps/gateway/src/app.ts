import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  classifyAutoModel,
  compileYamlProvider,
  estimateInputTokens,
  executePlan,
  extractProxyListFromCredential,
  maskProxyUrl,
  parseProxyUrl,
  ResponseCache,
  testProxyConnectivity,
  type ExecutionSummary,
  type IREvent,
  type WindowStatus,
} from '@omni/core';
import {
  buildTotpUri,
  generateTotpSecret,
  signSessionToken,
  verifySessionToken,
  verifyTotpCode,
  type BudgetRecord,
  type UserRecord,
} from '@omni/db';
import {
  classifyRequestPlane,
  ensurePathInsideDir,
  getRequiredRoleForAdminRoute,
  hasRequiredRole,
  isHostAllowed,
  isHttpsRequest,
  isIpAllowed,
  isOriginAllowed,
  resolveClientIp,
  validateExternalUrl,
  validatePluginId,
  type RequestPlane,
  type SecurityConfig,
  type UserRole,
} from './security.ts';
import type { TunnelMode } from './tunnel.ts';
import { applyMiddlewarePipeline } from '@omni/middleware';
import {
  collectAnthropicJsonResponse,
  collectGeminiJsonResponse,
  collectOpenAIJsonResponse,
  collectResponsesJsonResponse,
  decodeAnthropicMessagesRequest,
  decodeGeminiRequest,
  decodeOpenAIChatRequest,
  decodeOpenAIResponsesRequest,
  encodeAnthropicSSEChunk,
  encodeGeminiSSEChunk,
  encodeOpenAISSEChunk,
  encodeResponsesSSEChunk,
  translatePayload,
  type WireFormat,
} from '@omni/surfaces';
import { generateWorkBuddyClientConfig } from '@omni/providers-builtin';
import type { OmniRuntime } from './runtime.ts';

const BudgetWindowSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(['rate', 'rolling', 'calendar', 'concurrency']),
  unit: z.enum(['tokens', 'requests', 'usd', 'concurrent']),
  limit: z.number().positive(),
  periodSeconds: z.number().positive().max(31_536_000).optional(),
  calendarPeriod: z.enum(['day', 'week', 'month']).optional(),
  resetTimeUtc: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  pacing: z.enum(['smooth', 'burst']).optional(),
  minIntervalMs: z.number().positive().max(3_600_000).optional(),
  overflow: z.enum(['failover_then_queue', 'queue', 'reject']).optional(),
  maxQueueWaitMs: z.number().int().min(1000).max(300_000).optional(),
  maxQueueDepth: z.number().int().min(1).max(500).optional(),
});

const ScopeKindSchema = z.enum([
  'account',
  'account_model',
  'provider_each',
  'provider',
  'model',
  'apikey',
  'endpoint',
  'combo',
  'global',
]);

const UpsertBudgetSchema = z.object({
  id: z.string().min(1).optional(),
  scopeKind: ScopeKindSchema,
  scopeId: z.string().min(1),
  models: z.array(z.string().min(1)).optional(),
  mode: z.enum(['hard', 'soft']).optional(),
  drainAt: z.number().min(0.1).max(1).optional(),
  windows: z.array(BudgetWindowSchema).min(1),
  enabled: z.boolean().optional(),
});

const PatchBudgetSchema = z.object({
  scopeKind: ScopeKindSchema.optional(),
  scopeId: z.string().min(1).optional(),
  mode: z.enum(['hard', 'soft']).optional(),
  drainAt: z.number().min(0.1).max(1).optional(),
  windows: z.array(BudgetWindowSchema).min(1).optional(),
  enabled: z.boolean().optional(),
});

const FreezeSchema = z.object({
  frozen: z.boolean(),
});

const SetupAuthSchema = z.object({
  username: z.string().trim().min(2).max(32).regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, digits, ., _, -'),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  setupToken: z.string().optional(),
});

const LoginAuthSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
  totpCode: z.string().trim().optional(),
});

const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

const TotpVerifySchema = z.object({
  code: z.string().trim().min(6).max(10),
});

const TotpDisableSchema = z.object({
  password: z.string().min(1).max(128),
  code: z.string().trim().optional(),
});

const SecurityConfigPatchSchema = z.object({
  requireApiKey: z.boolean().optional(),
  allowRemoteAdmin: z.boolean().optional(),
  require2faForRemoteAdmin: z.boolean().optional(),
  trustProxy: z.enum(['auto', 'cloudflare', 'tailscale', 'caddy', 'none']).optional(),
  allowedHosts: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  corsOrigins: z.array(z.string().trim().min(1).max(255)).max(50).optional(),
  allowPrivateUrls: z.boolean().optional(),
  maxLoginAttempts: z.number().int().min(3).max(20).optional(),
  lockoutMinutes: z.number().int().min(1).max(120).optional(),
});

const StartTunnelSchema = z.object({
  mode: z.enum(['cloudflare-quick', 'cloudflare-named', 'tailscale-serve', 'tailscale-funnel']),
  port: z.number().int().min(1).max(65535).optional(),
  cloudflareToken: z.string().trim().min(1).optional(),
  cloudflareHostname: z.string().trim().max(255).optional(),
  saveToken: z.boolean().optional(),
});

const CreateKeySchema = z.object({
  label: z.string().trim().min(1).max(100),
  endpointId: z.string().nullable().optional(),
  scopes: z.array(z.enum(['chat', 'models', 'mcp', 'metrics', 'admin', '*'])).min(1).optional(),
  allowedIps: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  expiresAt: z.number().int().positive().nullable().optional(),
});

const PatchKeySchema = z.object({
  label: z.string().trim().min(1).max(100).optional(),
  enabled: z.boolean().optional(),
  scopes: z.array(z.enum(['chat', 'models', 'mcp', 'metrics', 'admin', '*'])).min(1).optional(),
  allowedIps: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
  expiresAt: z.number().int().positive().nullable().optional(),
});

interface SessionTokenPayload {
  sid: string;
  id: string;
  username: string;
  role: UserRole;
  exp: number;
}

interface AuthActor {
  type: 'user' | 'apikey';
  id: string;
  label: string;
  role: UserRole;
  sessionId?: string;
  user?: UserRecord;
}

export interface GatewayAppOptions {
  dashboardDistDir?: string;
  requireApiKey?: boolean;
  requireSetupToken?: boolean;
}

export function createGatewayApp(runtime: OmniRuntime, opts: GatewayAppOptions = {}) {
  const app = new Hono<{ Variables: { authActor?: AuthActor; requestPlane?: RequestPlane; clientIp?: string } }>();

  const parseSessionCookie = (c: import('hono').Context): { sessionId: string; user: UserRecord } | null => {
    const cookie = c.req.header('cookie') ?? '';
    const match = cookie.match(/(?:^|;\s*)omni_session=([^;]+)/);
    const rawToken = match?.[1];
    if (!rawToken) return null;
    const payload = verifySessionToken<SessionTokenPayload>(rawToken, runtime.sessionSecret);
    if (!payload?.sid || !payload?.id) return null;
    const active = runtime.repos.getActiveSession(payload.sid);
    if (!active || active.userId !== payload.id) return null;
    const user = runtime.repos.getUserById(payload.id);
    if (!user) return null;
    return { sessionId: active.id, user };
  };

  const buildSessionCookieHeader = (c: import('hono').Context, token: string, maxAgeSec: number): string => {
    const secure = isHttpsRequest(c) ? '; Secure' : '';
    return `omni_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secure}`;
  };

  const emitSecurityAlert = (action: string, ip: string | null, detail: string) => {
    runtime.eventBus.emit({ type: 'security.alert', ts: Date.now(), action, ip, detail });
    void runtime.notifier.notify({ kind: 'security_alert', action, ip, detail });
  };

  const isEffectiveRequireApiKey = (plane: RequestPlane, secCfg: SecurityConfig): boolean => {
    // Public tunnels & remote hosts ALWAYS require an API key — zero bypass!
    if (plane !== 'loopback' || runtime.tunnel.isPublicTunnelActive()) return true;
    if (opts.requireApiKey === true) return true;
    if (runtime.hasSavedSecurityConfig()) return secCfg.requireApiKey;
    if (opts.requireApiKey === false) return false;
    return secCfg.requireApiKey;
  };

  // --- Global Defense-in-Depth Middleware (Headers, Host Guard, Strict CORS, Body Limits, Split-Plane) ---
  app.use('*', async (c, next) => {
    const secCfg = runtime.getSecurityConfig();
    const tunnelInfo = runtime.tunnel.getActiveInfo();
    const clientIp = resolveClientIp(c, secCfg.trustProxy);
    const plane = classifyRequestPlane(c, secCfg, tunnelInfo);
    c.set('clientIp', clientIp);
    c.set('requestPlane', plane);

    // Baseline security headers on every response
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    // 1. DNS Rebinding / Host Header Guard
    const hostHeader = c.req.header('host');
    if (!isHostAllowed(hostHeader, secCfg, tunnelInfo)) {
      runtime.repos.recordAuditLog({
        actorType: 'anonymous',
        action: 'access.denied',
        target: c.req.path,
        ip: clientIp,
        status: 'denied',
        detail: { reason: 'host_not_allowed', host: hostHeader ?? '' },
      });
      return c.json({ error: 'Host header is not allowed', code: 'HOST_NOT_ALLOWED' }, 421);
    }

    // 2. Strict CORS
    const origin = c.req.header('origin');
    const originOk = isOriginAllowed(origin, hostHeader, secCfg, tunnelInfo);
    if (origin && originOk) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Vary', 'Origin');
      c.header('Access-Control-Allow-Credentials', 'true');
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      c.header(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-api-key, x-goog-api-key, anthropic-version, x-omni-session-id, x-omni-savers, x-omni-cache, x-omni-playground'
      );
    }
    if (c.req.method === 'OPTIONS') {
      return origin && !originOk ? c.json({ error: 'CORS origin denied' }, 403) : c.body(null, 204);
    }
    if (origin && !originOk && (c.req.path.startsWith('/api/admin') || c.req.path.startsWith('/api/auth'))) {
      runtime.repos.recordAuditLog({
        actorType: 'anonymous',
        action: 'access.denied',
        target: c.req.path,
        ip: clientIp,
        status: 'denied',
        detail: { reason: 'cors_origin_denied', origin },
      });
      return c.json({ error: 'Cross-origin request blocked', code: 'CORS_DENIED' }, 403);
    }

    // 3. Body Size Limits (DoS protection)
    const contentLengthRaw = c.req.header('content-length');
    if (contentLengthRaw) {
      const len = Number(contentLengthRaw);
      const reqPath = c.req.path;
      const limitBytes = reqPath.startsWith('/api/admin/backup')
        ? 10 * 1024 * 1024
        : reqPath.includes('/audio/transcriptions')
          ? 25 * 1024 * 1024
          : reqPath.startsWith('/v1') || reqPath.startsWith('/e/') || reqPath.startsWith('/v1beta')
            ? 16 * 1024 * 1024
            : 2 * 1024 * 1024;
      if (Number.isFinite(len) && len > limitBytes) {
        return c.json({ error: 'Request payload exceeds size limit', code: 'PAYLOAD_TOO_LARGE' }, 413);
      }
    }

    // 4. Split-Plane Tunnel Guard: Public tunnels expose ONLY API proxy routes unless remote admin is explicitly enabled
    if (plane === 'public-tunnel' && !secCfg.allowRemoteAdmin) {
      const p = c.req.path;
      const isPublicApiPath =
        p === '/api/health' ||
        p === '/v1' ||
        p.startsWith('/v1/') ||
        p.startsWith('/e/') ||
        p.startsWith('/v1beta/');
      if (!isPublicApiPath) {
        if (p.startsWith('/api/') || p === '/mcp' || p === '/metrics') {
          runtime.repos.recordAuditLog({
            actorType: 'anonymous',
            action: 'access.denied',
            target: p,
            ip: clientIp,
            status: 'denied',
            detail: { reason: 'remote_admin_disabled', plane },
          });
        }
        return c.json(
          {
            error:
              'Admin dashboard and control routes are disabled over public tunnels. Access Dashboard locally or via Tailscale Serve.',
            code: 'REMOTE_ADMIN_DISABLED',
          },
          403
        );
      }
    }

    await next();
  });

  // --- Default-Deny Admin Auth + CSRF + RBAC Middleware ---
  app.use('/api/admin/*', async (c, next) => {
    const secCfg = runtime.getSecurityConfig();
    const tunnelInfo = runtime.tunnel.getActiveInfo();
    const clientIp = c.get('clientIp') ?? '127.0.0.1';
    const plane = c.get('requestPlane') ?? 'loopback';

    // CSRF protection for mutating requests
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method.toUpperCase())) {
      const secFetchSite = c.req.header('sec-fetch-site')?.toLowerCase();
      if (secFetchSite === 'cross-site') {
        runtime.repos.recordAuditLog({
          actorType: 'anonymous',
          action: 'access.denied',
          target: c.req.path,
          ip: clientIp,
          status: 'denied',
          detail: { reason: 'csrf_cross_site' },
        });
        return c.json({ error: 'Cross-site mutation blocked (CSRF protection)', code: 'CSRF_BLOCKED' }, 403);
      }
      const origin = c.req.header('origin');
      if (origin && !isOriginAllowed(origin, c.req.header('host'), secCfg, tunnelInfo)) {
        return c.json({ error: 'Origin mismatch (CSRF protection)', code: 'CSRF_BLOCKED' }, 403);
      }
    }

    // Resolve actor via revocable Session Cookie OR Admin-scoped Bearer API Key
    let actor: AuthActor | null = null;
    const session = parseSessionCookie(c);
    if (session) {
      actor = {
        type: 'user',
        id: session.user.id,
        label: session.user.username,
        role: session.user.role,
        sessionId: session.sessionId,
        user: session.user,
      };
    } else {
      const authHeader = c.req.header('authorization');
      const rawKey = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
      if (rawKey) {
        const flood = runtime.bruteForce.checkApiKeyFlood(clientIp);
        if (!flood.allowed) {
          c.header('Retry-After', String(flood.retryAfterSec));
          return c.json({ error: 'Too many invalid key attempts. Try again later.', code: 'RATE_LIMITED' }, 429);
        }
        const verified = runtime.repos.verifyApiKey(rawKey);
        if (!verified) {
          runtime.bruteForce.recordInvalidApiKey(clientIp);
          return c.json({ error: 'Invalid API key', code: 'AUTH_REQUIRED' }, 401);
        }
        if (!isIpAllowed(clientIp, verified.allowedIps)) {
          return c.json({ error: 'Client IP is not permitted for this API key', code: 'IP_DENIED' }, 403);
        }
        if (verified.scopes.includes('admin') || verified.scopes.includes('*')) {
          actor = { type: 'apikey', id: verified.id, label: verified.label, role: 'admin' };
        }
      }
    }

    if (!actor) {
      const needsSetup = runtime.repos.countUsers() === 0;
      return c.json(
        {
          error: needsSetup ? 'Admin setup required before accessing control API' : 'Authentication required',
          code: needsSetup ? 'SETUP_REQUIRED' : 'AUTH_REQUIRED',
        },
        401
      );
    }

    // Enforce 2FA for remote admin sessions over public tunnels
    if (
      plane === 'public-tunnel' &&
      secCfg.allowRemoteAdmin &&
      secCfg.require2faForRemoteAdmin &&
      actor.type === 'user' &&
      !actor.user?.totpEnabled
    ) {
      return c.json(
        {
          error: 'TOTP 2FA must be enabled on your account before managing Omni-RedRouter over a public tunnel',
          code: 'TOTP_REQUIRED',
        },
        403
      );
    }

    // RBAC Check
    const requiredRole = getRequiredRoleForAdminRoute(c.req.method, c.req.path);
    if (!hasRequiredRole(actor.role, requiredRole)) {
      runtime.repos.recordAuditLog({
        actorType: actor.type,
        actorId: actor.id,
        actorLabel: actor.label,
        action: 'access.denied',
        target: `${c.req.method} ${c.req.path}`,
        ip: clientIp,
        status: 'denied',
        detail: { requiredRole, currentRole: actor.role },
      });
      return c.json(
        {
          error: `Requires "${requiredRole}" role (your role: "${actor.role}")`,
          code: 'FORBIDDEN',
          requiredRole,
          currentRole: actor.role,
        },
        403
      );
    }

    c.set('authActor', actor);
    await next();
  });

  const buildEnrichedBudgets = (now = Date.now()) => {
    const allConns = runtime.repos.listConnections();
    const connById = new Map(allConns.map((c) => [c.id, c]));
    const apiKeyById = new Map(runtime.repos.listApiKeys().map((k) => [k.id, k]));
    const endpointById = new Map(runtime.repos.listEndpoints().map((e) => [e.id, e]));
    const allBudgets = runtime.repos.listBudgets();

    const getProviderMeta = (providerId?: string) => {
      if (!providerId) return { name: undefined as string | undefined, color: undefined as string | undefined };
      const mod = runtime.registry.get(providerId);
      return { name: mod?.manifest.name ?? providerId, color: mod?.manifest.color };
    };

    const enriched = allBudgets.map((b: BudgetRecord) => {
      let providerId: string | undefined;
      let connectionId: string | undefined;
      let accountLabel: string | undefined;
      let modelId: string | undefined;
      let title = `${b.scopeKind}:${b.scopeId}`;
      let subtitle = '';
      let scopeBadge: string = b.scopeKind;

      if (b.scopeKind === 'provider_each') {
        const sep = b.scopeId.indexOf('::');
        providerId = sep >= 0 ? b.scopeId.slice(0, sep) : b.scopeId;
        modelId = sep >= 0 ? b.scopeId.slice(sep + 2) : undefined;
        const pm = getProviderMeta(providerId);
        const count = allConns.filter((c) => c.providerId === providerId).length;
        title = pm.name ?? providerId;
        subtitle = `Each account (${count} connected)`;
        scopeBadge = 'Each Account';
      } else if (b.scopeKind === 'account_model') {
        const sep = b.scopeId.indexOf('::');
        connectionId = sep >= 0 ? b.scopeId.slice(0, sep) : b.scopeId;
        modelId = sep >= 0 ? b.scopeId.slice(sep + 2) : undefined;
        const conn = connById.get(connectionId);
        providerId = conn?.providerId;
        accountLabel = conn?.label ?? connectionId;
        const pm = getProviderMeta(providerId);
        title = `${pm.name ?? providerId ?? 'Account'} · ${accountLabel}`;
        subtitle = 'Specific account & model';
        scopeBadge = 'Account + Model';
      } else if (b.scopeKind === 'account') {
        connectionId = b.scopeId;
        const conn = connById.get(connectionId);
        providerId = conn?.providerId;
        accountLabel = conn?.label ?? connectionId;
        const pm = getProviderMeta(providerId);
        title = `${pm.name ?? providerId ?? 'Account'} · ${accountLabel}`;
        subtitle = 'All models on this account';
        scopeBadge = 'Account';
      } else if (b.scopeKind === 'provider') {
        providerId = b.scopeId;
        const pm = getProviderMeta(providerId);
        const count = allConns.filter((c) => c.providerId === providerId).length;
        title = pm.name ?? providerId;
        subtitle = `Shared pool across ${count} account(s)`;
        scopeBadge = 'Shared Pool';
      } else if (b.scopeKind === 'model') {
        const slash = b.scopeId.indexOf('/');
        providerId = slash > 0 ? b.scopeId.slice(0, slash) : undefined;
        modelId = slash > 0 ? b.scopeId.slice(slash + 1) : b.scopeId;
        const pm = getProviderMeta(providerId);
        title = pm.name ? `${pm.name} · Shared Model Pool` : 'Shared Model Pool';
        subtitle = 'Combined limit across all accounts';
        scopeBadge = 'Shared Model';
      } else if (b.scopeKind === 'apikey') {
        const key = apiKeyById.get(b.scopeId);
        title = key ? `API Key · ${key.label}` : `API Key · ${b.scopeId}`;
        subtitle = key ? `${key.keyPrefix}...` : 'Virtual API key';
        scopeBadge = 'API Key';
      } else if (b.scopeKind === 'endpoint') {
        const ep = endpointById.get(b.scopeId);
        title = ep ? `Endpoint · ${ep.name}` : `Endpoint · ${b.scopeId}`;
        subtitle = ep ? `/e/${ep.slug}` : 'Custom endpoint';
        scopeBadge = 'Endpoint';
      } else if (b.scopeKind === 'global') {
        title = 'Global Gateway Ceiling';
        subtitle = 'Applies to all providers & accounts';
        scopeBadge = 'Global';
      }

      const pm = getProviderMeta(providerId);
      let statuses: WindowStatus[] = [];
      let accountBreakdown: Array<{
        connectionId: string;
        label: string;
        priority: number;
        enabled: boolean;
        status: string;
        state: 'active' | 'draining' | 'capped' | 'standby' | 'disabled';
        maxUtilization: number;
        windows: WindowStatus[];
      }> = [];
      let allCapped = false;

      if (b.scopeKind === 'provider_each' && providerId) {
        const providerConns = allConns
          .filter((c) => c.providerId === providerId)
          .sort((a, z) => a.priority - z.priority || a.createdAt - z.createdAt);

        let assignedActive = false;
        accountBreakdown = providerConns.map((conn) => {
          const sk = modelId ? `account_model:${conn.id}::${modelId}` : `account:${conn.id}`;
          const ws = b.enabled ? runtime.budget.getScopeStatuses(sk, now).filter((w) => b.windows.some((bw) => bw.id === w.windowId)) : [];
          const maxUtil = ws.length > 0 ? Math.max(...ws.map((w) => w.utilization)) : 0;
          const isCapped = b.mode === 'hard' && ws.some((w) => w.isCapped);
          const isDraining = ws.some((w) => w.isDraining);
          let state: 'active' | 'draining' | 'capped' | 'standby' | 'disabled';
          if (!conn.enabled || conn.status === 'disabled') {
            state = 'disabled';
          } else if (isCapped) {
            state = 'capped';
          } else if (!assignedActive) {
            assignedActive = true;
            state = isDraining ? 'draining' : 'active';
          } else {
            state = isDraining ? 'draining' : 'standby';
          }
          return {
            connectionId: conn.id,
            label: conn.label,
            priority: conn.priority,
            enabled: conn.enabled,
            status: conn.status,
            state,
            maxUtilization: maxUtil,
            windows: ws,
          };
        });

        const enabledAccounts = accountBreakdown.filter((a) => a.state !== 'disabled');
        allCapped = b.enabled && b.mode === 'hard' && enabledAccounts.length > 0 && enabledAccounts.every((a) => a.state === 'capped');

        statuses = b.windows.map((win) => {
          const matching = enabledAccounts
            .map((a) => a.windows.find((w) => w.windowId === win.id))
            .filter((w): w is WindowStatus => Boolean(w));
          const count = Math.max(1, enabledAccounts.length);
          const used = matching.reduce((s, w) => s + w.used, 0);
          const reserved = matching.reduce((s, w) => s + w.reserved, 0);
          const poolLimit = win.limit * count;
          const remaining = matching.length > 0 ? matching.reduce((s, w) => s + w.remaining, 0) : poolLimit;
          const resetAt = matching.map((w) => w.resetAt).find((r) => r != null) ?? null;
          const proj = matching
            .map((w) => w.projectedExhaustionAt)
            .filter((p): p is number => typeof p === 'number')
            .sort((a, z) => a - z)[0] ?? null;
          const queuedCount = matching.reduce((s, w) => s + (w.queuedCount ?? 0), 0);
          const nextSlotCandidates = matching
            .map((w) => w.nextSlotInMs)
            .filter((v): v is number => typeof v === 'number' && v > 0);
          const nextSlotInMs =
            nextSlotCandidates.length === enabledAccounts.length && nextSlotCandidates.length > 0
              ? Math.min(...nextSlotCandidates)
              : undefined;
          const minIntervalMs = matching.map((w) => w.minIntervalMs).find((v) => typeof v === 'number' && v > 0);
          return {
            scopeKey: `${b.scopeKind}:${b.scopeId}`,
            windowId: win.id,
            kind: win.kind,
            unit: win.unit,
            mode: b.mode,
            used,
            reserved,
            remaining,
            limit: poolLimit,
            utilization: poolLimit > 0 ? (used + reserved) / poolLimit : 0,
            resetAt,
            isDraining: enabledAccounts.length > 0 && enabledAccounts.every((a) => a.state === 'draining' || a.state === 'capped'),
            isCapped: allCapped,
            projectedExhaustionAt: proj,
            pacing: win.pacing,
            overflow: win.overflow,
            minIntervalMs,
            maxQueueWaitMs: win.maxQueueWaitMs,
            queuedCount: queuedCount > 0 ? queuedCount : undefined,
            nextSlotInMs,
          };
        });
      } else {
        statuses = b.enabled ? runtime.budget.getScopeStatuses(`${b.scopeKind}:${b.scopeId}`, now) : [];
        allCapped = b.enabled && b.mode === 'hard' && statuses.some((s) => s.isCapped);
      }

      return {
        ...b,
        display: {
          title,
          subtitle,
          providerId,
          providerName: pm.name,
          providerColor: pm.color,
          connectionId,
          accountLabel,
          modelId,
          scopeBadge,
        },
        statuses,
        accountBreakdown,
        allCapped,
      };
    });

    // Built-in provider defaults currently active (connections without explicit whole-account override)
    const explicitAccountIds = new Set<string>();
    for (const b of allBudgets) {
      if (!b.enabled) continue;
      for (const sk of runtime.expandBudgetScopeKeys(b)) {
        if (sk.startsWith('account:')) explicitAccountIds.add(sk.slice(8));
      }
    }
    const defaultGuards = allConns
      .filter((conn) => !explicitAccountIds.has(conn.id))
      .flatMap((conn) => {
        const mod = runtime.registry.get(conn.providerId);
        if (!mod?.manifest.defaultBudgets || mod.manifest.defaultBudgets.length === 0) return [];
        return [
          {
            id: `default_${conn.id}`,
            connectionId: conn.id,
            providerId: conn.providerId,
            providerName: mod.manifest.name,
            providerColor: mod.manifest.color,
            accountLabel: conn.label,
            windows: mod.manifest.defaultBudgets,
            statuses: runtime.budget.getScopeStatuses(`account:${conn.id}`, now),
          },
        ];
      });

    return {
      budgets: enriched,
      defaultGuards,
      globalFreeze: runtime.isGlobalFrozen(),
      totalQueued: runtime.pacer.getTotalQueued(),
    };
  };

  // --- Health ---
  app.get('/api/health', (c) => {
    const plane = c.get('requestPlane') ?? 'loopback';
    if (plane === 'public-tunnel') {
      // Minimal probe response over public tunnels — never leak memory/version/account counts
      return c.json({ status: 'ok' });
    }
    const mem = process.memoryUsage();
    return c.json({
      status: 'ok',
      version: runtime.version,
      startedAt: runtime.startedAt,
      uptimeSec: Math.floor((Date.now() - runtime.startedAt) / 1000),
      memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
      providersLoaded: runtime.registry.list().length,
      connectionsCount: runtime.repos.listConnections().length,
    });
  });

  // --- Proxy Helper (Zero-Bypass Auth + Scope + IP + Flood Guard) ---
  const authenticateProxy = (
    c: import('hono').Context,
    endpointId: string | null,
    requiredScope: 'chat' | 'models' | 'mcp' | 'metrics' = 'chat'
  ): { ok: true; apiKeyId?: string } | { ok: false; status: 401 | 403 | 429; error: string; retryAfterSec?: number } => {
    const secCfg = runtime.getSecurityConfig();
    const plane = c.get('requestPlane') ?? 'loopback';
    const clientIp = c.get('clientIp') ?? '127.0.0.1';

    const flood = runtime.bruteForce.checkApiKeyFlood(clientIp);
    if (!flood.allowed) {
      return {
        ok: false,
        status: 429,
        error: 'Too many invalid API key attempts. Temporarily blocked.',
        retryAfterSec: flood.retryAfterSec,
      };
    }

    const authHeader = c.req.header('authorization');
    const xApiKey = c.req.header('x-api-key') ?? c.req.header('x-goog-api-key');
    const raw = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : xApiKey?.trim();

    if (raw) {
      const verified = runtime.repos.verifyApiKey(raw);
      if (!verified) {
        const rec = runtime.bruteForce.recordInvalidApiKey(clientIp);
        runtime.repos.recordAuditLog({
          actorType: 'anonymous',
          action: 'apikey.invalid',
          target: c.req.path,
          ip: clientIp,
          status: 'denied',
          detail: { locked: rec.locked },
        });
        if (rec.locked) {
          emitSecurityAlert('apikey.flood_locked', clientIp, 'IP blocked after 20 invalid API key attempts');
        }
        return { ok: false, status: 401, error: 'Invalid or expired API key' };
      }
      if (verified.endpointId && endpointId && verified.endpointId !== endpointId) {
        return { ok: false, status: 403, error: 'API key is not scoped to this endpoint' };
      }
      const allowedScope =
        verified.scopes.includes('*') ||
        verified.scopes.includes('admin') ||
        verified.scopes.includes(requiredScope) ||
        (requiredScope === 'models' && verified.scopes.includes('chat'));
      if (!allowedScope) {
        return { ok: false, status: 403, error: `API key lacks required "${requiredScope}" scope` };
      }
      if (!isIpAllowed(clientIp, verified.allowedIps)) {
        runtime.repos.recordAuditLog({
          actorType: 'apikey',
          actorId: verified.id,
          actorLabel: verified.label,
          action: 'apikey.ip_denied',
          target: c.req.path,
          ip: clientIp,
          status: 'denied',
        });
        return { ok: false, status: 403, error: 'Client IP is not permitted for this API key' };
      }
      return { ok: true, apiKeyId: verified.id };
    }

    // Allow authenticated Dashboard users on same-origin requests (e.g. Playground, Ping MCP, Metrics preview)
    const secFetchSite = c.req.header('sec-fetch-site')?.toLowerCase();
    if (secFetchSite !== 'cross-site' && (plane !== 'public-tunnel' || secCfg.allowRemoteAdmin)) {
      const session = parseSessionCookie(c);
      if (session) {
        if (requiredScope === 'metrics' || session.user.role === 'admin' || session.user.role === 'operator') {
          return { ok: true, apiKeyId: undefined };
        }
      }
    }

    // Strict ops surfaces (/mcp, /metrics) ALWAYS require auth
    if (requiredScope === 'mcp' || requiredScope === 'metrics') {
      return { ok: false, status: 401, error: `Authentication required for ${requiredScope} endpoint` };
    }

    if (isEffectiveRequireApiKey(plane, secCfg)) {
      return { ok: false, status: 401, error: 'Missing API key' };
    }
    return { ok: true, apiKeyId: undefined };
  };

  const checkEndpointAccess = (
    ep: ReturnType<typeof runtime.repos.getEndpointBySlug>,
    reqModel: string
  ): { ok: true } | { ok: false; error: string; type: string } => {
    if (!ep) return { ok: false, error: 'Endpoint not found', type: 'endpoint_not_found' };
    if (ep.enabled === false) {
      return { ok: false, error: `Endpoint "${ep.slug}" is currently disabled`, type: 'endpoint_disabled' };
    }
    if (reqModel && ep.allowedModels.length > 0 && !ep.allowedModels.includes(reqModel)) {
      return {
        ok: false,
        error: `Model "${reqModel}" is not in allowedModels for endpoint "${ep.slug}"`,
        type: 'model_not_allowed',
      };
    }
    return { ok: true };
  };

  const handleOpenAIChat = async (c: import('hono').Context, slug: string) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { error: { message: 'Traffic is paused by Global Emergency Freeze in Token Limits.', type: 'gateway_frozen' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.openai === false) {
      return c.json({ error: { message: `OpenAI Chat surface is disabled on endpoint "${ep.slug}"`, type: 'surface_disabled' } }, 403);
    }
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, type: 'auth_error' } }, auth.status);
    }

    const body = (await c.req.json()) as Record<string, unknown>;
    const bypass =
      c.req.header('x-omni-savers') === 'off' || c.req.header('x-9router-token-saver') === 'off';
    const reqModel = String(body.model || ep.defaultModel || '');
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) return c.json({ error: { message: epCheck.error, type: epCheck.type } }, 403);
    let irReq = decodeOpenAIChatRequest({ ...body, model: reqModel }, {
      endpointId: ep.id,
      apiKeyId: auth.apiKeyId,
      sessionId: c.req.header('x-omni-session-id') ?? undefined,
      bypassSavers: bypass,
    });

    const mw = applyMiddlewarePipeline(irReq, ep.middleware);
    irReq = mw.request;

    // Smart Auto-Router when model === 'auto'
    if (irReq.model === 'auto') {
      const autoCfg = runtime.repos.getSetting<{ fast: string; balanced: string; reasoning: string }>('auto_router') ?? {
        fast: 'inferway/inferway/mimo-v2.6-flash',
        balanced: 'workbuddy/glm-5',
        reasoning: 'workbuddy/deepseek-v3.2',
      };
      const decision = classifyAutoModel(irReq, autoCfg);
      irReq = { ...irReq, model: decision.selectedModel };
    }

    // Response Cache check (skip if X-Omni-Cache: off)
    const cacheKey = c.req.header('x-omni-cache') === 'off' ? null : ResponseCache.computeKey(irReq);
    if (cacheKey && !irReq.stream) {
      const hit = runtime.cache.get(cacheKey);
      if (hit) {
        c.header('X-Omni-Cache', 'HIT');
        return c.json({
          id: `chatcmpl_cache_${crypto.randomBytes(4).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: hit.model,
          choices: [{ index: 0, message: { role: 'assistant', content: hit.text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      }
    }

    const plan = runtime.planner.buildPlan({
      requestedModel: irReq.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      sessionId: irReq.metadata.sessionId,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });

    const onSummary = (summary: ExecutionSummary) => {
      runtime.repos.recordRequest({
        id: irReq.metadata.requestId,
        ts: Date.now(),
        endpointId: ep.id,
        apiKeyId: auth.apiKeyId ?? null,
        requestedModel: irReq.model,
        servedProvider: summary.servedProvider,
        servedConnectionId: summary.servedConnectionId,
        servedModel: summary.servedModel,
        inputTokens: summary.usage.input,
        outputTokens: summary.usage.output,
        savedTokens: mw.savedTokens,
        costUsd: 0,
        estimatedListUsd: ((summary.usage.input * 3 + summary.usage.output * 15) / 1_000_000),
        ttftMs: summary.ttftMs,
        totalMs: summary.totalMs,
        status: summary.status,
        errorClass: summary.errorClass,
        attempts: summary.attempts,
        metadata: { appliedMiddleware: mw.applied },
      });
    };

    const events = executePlan({
      request: irReq,
      candidates: plan.candidates,
      planSkipped: plan.skipped,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      pacer: runtime.pacer,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
      resolveFetch: (cand) => runtime.getFetchForConnection(cand.connection),
      signal: c.req.raw.signal,
      onRateLimitSnapshots: (connId, provId, snaps) => runtime.recordRateLimitSnapshots(connId, provId, snaps),
      onBudgetExhausted: (connId, until, reason) => runtime.markConnectionExhausted(connId, until, reason),
      onSummary,
    });

    if (!irReq.stream) {
      const res = await collectOpenAIJsonResponse(events, irReq.model);
      if (cacheKey && res.status === 200) {
        const msgText = (res.body as { choices?: Array<{ message?: { content?: string } }> }).choices?.[0]?.message?.content;
        if (typeof msgText === 'string' && msgText.length > 0) {
          runtime.cache.set(cacheKey, {
            text: msgText,
            model: irReq.model,
            providerId: 'cached',
            inputTokens: 0,
            outputTokens: 0,
            cachedAt: Date.now(),
          });
        }
      }
      c.header('X-Omni-Cache', 'MISS');
      return c.json(res.body, res.status as 200);
    }

    const state = {
      id: `chatcmpl_${crypto.randomBytes(6).toString('hex')}`,
      model: irReq.model,
      created: Math.floor(Date.now() / 1000),
    };
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const ev of events) {
            const chunk = encodeOpenAISSEChunk(ev, state);
            if (chunk) controller.enqueue(encoder.encode(chunk));
          }
        } finally {
          controller.close();
        }
      },
    });
    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  };

  const handleAnthropicMessages = async (c: import('hono').Context, slug: string) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { type: 'error', error: { type: 'gateway_frozen', message: 'Traffic is paused by Global Emergency Freeze in Token Limits.' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.anthropic === false) {
      return c.json({ type: 'error', error: { type: 'permission_error', message: `Anthropic Messages surface is disabled on endpoint "${ep.slug}"` } }, 403);
    }
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ type: 'error', error: { type: 'authentication_error', message: auth.error } }, auth.status);
    }

    const body = (await c.req.json()) as Record<string, unknown>;
    const bypass =
      c.req.header('x-omni-savers') === 'off' || c.req.header('x-9router-token-saver') === 'off';
    const reqModel = String(body.model || ep.defaultModel || '');
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) return c.json({ type: 'error', error: { type: 'permission_error', message: epCheck.error } }, 403);
    let irReq = decodeAnthropicMessagesRequest({ ...body, model: reqModel }, {
      endpointId: ep.id,
      apiKeyId: auth.apiKeyId,
      sessionId: c.req.header('x-omni-session-id') ?? undefined,
      bypassSavers: bypass,
    });

    const mw = applyMiddlewarePipeline(irReq, ep.middleware);
    irReq = mw.request;

    // Smart Auto-Router when model === 'auto'
    if (irReq.model === 'auto') {
      const autoCfg = runtime.repos.getSetting<{ fast: string; balanced: string; reasoning: string }>('auto_router') ?? {
        fast: 'inferway/inferway/mimo-v2.6-flash',
        balanced: 'workbuddy/glm-5',
        reasoning: 'workbuddy/deepseek-v3.2',
      };
      const decision = classifyAutoModel(irReq, autoCfg);
      irReq = { ...irReq, model: decision.selectedModel };
    }

    // Response Cache check (skip if X-Omni-Cache: off)
    const cacheKey = c.req.header('x-omni-cache') === 'off' ? null : ResponseCache.computeKey(irReq);
    if (cacheKey && !irReq.stream) {
      const hit = runtime.cache.get(cacheKey);
      if (hit) {
        c.header('X-Omni-Cache', 'HIT');
        return c.json({
          id: `chatcmpl_cache_${crypto.randomBytes(4).toString('hex')}`,
          object: 'chat.completion',
          created: Math.floor(Date.now() / 1000),
          model: hit.model,
          choices: [{ index: 0, message: { role: 'assistant', content: hit.text }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        });
      }
    }

    const plan = runtime.planner.buildPlan({
      requestedModel: irReq.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      sessionId: irReq.metadata.sessionId,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });

    const onSummary = (summary: ExecutionSummary) => {
      runtime.repos.recordRequest({
        id: irReq.metadata.requestId,
        ts: Date.now(),
        endpointId: ep.id,
        apiKeyId: auth.apiKeyId ?? null,
        requestedModel: irReq.model,
        servedProvider: summary.servedProvider,
        servedConnectionId: summary.servedConnectionId,
        servedModel: summary.servedModel,
        inputTokens: summary.usage.input,
        outputTokens: summary.usage.output,
        savedTokens: mw.savedTokens,
        costUsd: 0,
        estimatedListUsd: ((summary.usage.input * 3 + summary.usage.output * 15) / 1_000_000),
        ttftMs: summary.ttftMs,
        totalMs: summary.totalMs,
        status: summary.status,
        errorClass: summary.errorClass,
        attempts: summary.attempts,
        metadata: { appliedMiddleware: mw.applied },
      });
    };

    const events = executePlan({
      request: irReq,
      candidates: plan.candidates,
      planSkipped: plan.skipped,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      pacer: runtime.pacer,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
      resolveFetch: (cand) => runtime.getFetchForConnection(cand.connection),
      signal: c.req.raw.signal,
      onRateLimitSnapshots: (connId, provId, snaps) => runtime.recordRateLimitSnapshots(connId, provId, snaps),
      onBudgetExhausted: (connId, until, reason) => runtime.markConnectionExhausted(connId, until, reason),
      onSummary,
    });

    if (!irReq.stream) {
      const res = await collectAnthropicJsonResponse(events, irReq.model);
      return c.json(res.body, res.status as 200);
    }

    const state = {
      id: `msg_${crypto.randomBytes(6).toString('hex')}`,
      model: irReq.model,
      textBlockStarted: false,
      usageOut: 0,
    };
    const encoder = new TextEncoder();
    const readable = new ReadableStream({
      async start(controller) {
        try {
          for await (const ev of events) {
            const chunk = encodeAnthropicSSEChunk(ev, state);
            if (chunk) controller.enqueue(encoder.encode(chunk));
          }
        } finally {
          controller.close();
        }
      },
    });
    return new Response(readable, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      },
    });
  };

  const handleListModels = (c: import('hono').Context, slug = 'default') => {
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    const auth = authenticateProxy(c, ep.id, 'models');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, type: 'auth_error' } }, auth.status);
    }
    if (ep.enabled === false) {
      return c.json({ error: { message: `Endpoint "${ep.slug}" is disabled`, type: 'endpoint_disabled' } }, 403);
    }
    const models: Array<{ id: string; object: string; owned_by: string }> = [];
    for (const combo of runtime.repos.listCombos()) {
      if (combo.enabled) {
        models.push({ id: `combo/${combo.name}`, object: 'model', owned_by: 'omni-combo' });
      }
    }
    const seenModels = new Set<string>();
    const discoveredByProvider = new Map<string, string[]>();
    for (const pm of runtime.repos.listProviderModels()) {
      const arr = discoveredByProvider.get(pm.providerId) ?? [];
      arr.push(pm.modelId);
      discoveredByProvider.set(pm.providerId, arr);
    }
    const hiddenProviders = runtime.getHiddenProviderIds();
    for (const entry of runtime.registry.list()) {
      const pid = entry.module.manifest.id;
      if (hiddenProviders.has(pid)) continue;
      for (const m of entry.module.staticModels) {
        const fullId = `${pid}/${m.id}`;
        if (seenModels.has(fullId)) continue;
        seenModels.add(fullId);
        models.push({ id: fullId, object: 'model', owned_by: pid });
      }
      for (const mid of discoveredByProvider.get(pid) ?? []) {
        const fullId = `${pid}/${mid}`;
        if (seenModels.has(fullId)) continue;
        seenModels.add(fullId);
        models.push({ id: fullId, object: 'model', owned_by: pid });
      }
    }
    const filtered = ep.allowedModels.length > 0 ? models.filter((m) => ep.allowedModels.includes(m.id)) : models;
    return c.json({ object: 'list', data: filtered });
  };

  const handleCountTokens = async (c: import('hono').Context, slug: string) => {
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ type: 'error', error: { type: 'authentication_error', message: auth.error } }, auth.status);
    }
    const body = (await c.req.json()) as Record<string, unknown>;
    const ir = decodeAnthropicMessagesRequest(body);
    return c.json({ input_tokens: estimateInputTokens(ir) });
  };

  // Default /v1/* routes
  app.post('/v1/chat/completions', (c) => handleOpenAIChat(c, 'default'));
  app.post('/v1/messages', (c) => handleAnthropicMessages(c, 'default'));
  app.post('/v1/messages/count_tokens', (c) => handleCountTokens(c, 'default'));
  app.get('/v1/models', (c) => handleListModels(c, 'default'));

  // Custom Endpoint /e/:slug/v1/* routes
  app.post('/e/:slug/v1/chat/completions', (c) => handleOpenAIChat(c, c.req.param('slug')));
  app.post('/e/:slug/v1/messages', (c) => handleAnthropicMessages(c, c.req.param('slug')));
  app.post('/e/:slug/v1/messages/count_tokens', (c) => handleCountTokens(c, c.req.param('slug')));
  app.get('/e/:slug/v1/models', (c) => handleListModels(c, c.req.param('slug')));

  // --- OpenAI Responses Surface (/v1/responses & /e/:slug/v1/responses) ---
  const handleResponses = async (c: import('hono').Context, slug: string) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { error: { message: 'Traffic is paused by Global Emergency Freeze in Token Limits.', type: 'gateway_frozen' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.responses === false && ep.slug !== 'default') {
      return c.json({ error: { message: `OpenAI Responses surface is disabled on endpoint "${ep.slug}"`, type: 'surface_disabled' } }, 403);
    }
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, type: 'auth_error' } }, auth.status);
    }
    const body = (await c.req.json()) as Record<string, unknown>;
    const reqModel = String(body.model || ep.defaultModel || '');
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) return c.json({ error: { message: epCheck.error, type: epCheck.type } }, 403);
    const mw = applyMiddlewarePipeline(
      decodeOpenAIResponsesRequest({ ...body, model: reqModel }, { endpointId: ep.id, apiKeyId: auth.apiKeyId }),
      ep.middleware
    );
    const plan = runtime.planner.buildPlan({
      requestedModel: mw.request.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });
    const events = executePlan({
      request: mw.request,
      candidates: plan.candidates,
      planSkipped: plan.skipped,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      pacer: runtime.pacer,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
      resolveFetch: (cand) => runtime.getFetchForConnection(cand.connection),
      signal: c.req.raw.signal,
      onRateLimitSnapshots: (connId, provId, snaps) => runtime.recordRateLimitSnapshots(connId, provId, snaps),
      onBudgetExhausted: (connId, until, reason) => runtime.markConnectionExhausted(connId, until, reason),
    });
    if (!mw.request.stream) {
      const res = await collectResponsesJsonResponse(events, mw.request.model);
      return c.json(res.body, res.status as 200);
    }
    const state = { id: `resp_${crypto.randomBytes(6).toString('hex')}`, model: mw.request.model };
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(ctrl) {
          for await (const ev of events) {
            const chunk = encodeResponsesSSEChunk(ev, state);
            if (chunk) ctrl.enqueue(enc.encode(chunk));
          }
          ctrl.close();
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } }
    );
  };
  app.post('/v1/responses', (c) => handleResponses(c, 'default'));
  app.post('/e/:slug/v1/responses', (c) => handleResponses(c, c.req.param('slug')));

  // --- OpenAI Embeddings & Image Generations (/v1/embeddings, /v1/images/generations & /e/:slug/v1/*) ---
  const handleMediaRequest = async (
    c: import('hono').Context,
    slug: string,
    kind: 'embeddings' | 'images'
  ) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { error: { message: 'Traffic is paused by Global Emergency Freeze in Token Limits.', type: 'gateway_frozen' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, type: 'auth_error' } }, auth.status);
    }

    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const reqModel = String(body.model || ep.defaultModel || '');
    if (!reqModel) {
      return c.json({ error: { message: 'model is required', type: 'invalid_request_error' } }, 400);
    }
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) {
      return c.json({ error: { message: epCheck.error, type: epCheck.type } }, 403);
    }

    const plan = runtime.planner.buildPlan({
      requestedModel: reqModel,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });

    if (plan.candidates.length === 0) {
      const hasBudgetSkip = plan.skipped.some((s) => s.reason.toLowerCase().includes('hard cap'));
      return c.json(
        {
          error: {
            message: hasBudgetSkip
              ? 'All eligible accounts have reached their hard budget cap.'
              : `No eligible provider accounts for ${kind} model "${reqModel}".`,
            type: hasBudgetSkip ? 'quota_exhausted' : 'no_route',
          },
        },
        hasBudgetSkip ? 429 : 503
      );
    }

    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const startTs = Date.now();
    const attempts: Array<{
      ord: number;
      connectionId: string;
      providerId: string;
      model: string;
      status: 'ok' | 'error';
      errorClass?: string;
      errorMessage?: string;
      durationMs: number;
    }> = [];

    let lastStatus = 502;
    let lastErrorClass = 'unknown';
    let lastErrorMsg = `No provider supports ${kind} for "${reqModel}"`;

    for (const cand of plan.candidates) {
      const mod = runtime.registry.get(cand.providerId);
      const handler = kind === 'embeddings' ? mod?.embeddings : mod?.images;
      if (!mod || !handler) continue;

      const scopeKeys = [
        `account:${cand.connection.id}`,
        `account_model:${cand.connection.id}::${cand.model}`,
        `provider:${cand.providerId}`,
        `model:${cand.providerId}/${cand.model}`,
        'global:*',
      ];
      if (auth.apiKeyId) scopeKeys.push(`apikey:${auth.apiKeyId}`);
      scopeKeys.push(`endpoint:${ep.id}`);

      const acquired = await runtime.pacer.acquire({
        targets: [
          {
            id: cand.connection.id,
            scopeKeys,
            estInputTokens: kind === 'embeddings' ? 256 : 0,
            requestedMaxOutputTokens: 0,
          },
        ],
        signal: c.req.raw.signal,
      });
      if (!acquired.ok) {
        lastStatus = acquired.reason === 'aborted' ? 499 : 429;
        lastErrorClass = acquired.reason === 'timeout' || acquired.reason === 'queue_full' ? 'rate_limit' : 'quota_exhausted';
        lastErrorMsg = acquired.message;
        attempts.push({
          ord: attempts.length + 1,
          connectionId: cand.connection.id,
          providerId: cand.providerId,
          model: cand.model,
          status: 'error',
          errorClass: lastErrorClass,
          errorMessage: lastErrorMsg,
          durationMs: acquired.waitedMs,
        });
        if (acquired.reason === 'aborted') break;
        continue;
      }
      const reservation = acquired.reservation;

      const t0 = Date.now();
      const ctx = {
        connectionId: cand.connection.id,
        providerId: cand.providerId,
        credential: cand.connection.credential,
        settings: cand.connection.settings,
        fetch: runtime.getFetchForConnection(cand.connection),
      };
      const result =
        kind === 'embeddings'
          ? await mod.embeddings!(
              {
                model: cand.model,
                input: (body.input as string | string[]) ?? '',
                dimensions: typeof body.dimensions === 'number' ? body.dimensions : undefined,
                encoding_format: body.encoding_format === 'base64' ? 'base64' : body.encoding_format === 'float' ? 'float' : undefined,
                user: typeof body.user === 'string' ? body.user : undefined,
              },
              ctx
            )
          : await mod.images!(
              {
                model: cand.model,
                prompt: String(body.prompt ?? ''),
                n: typeof body.n === 'number' ? body.n : undefined,
                size: typeof body.size === 'string' ? body.size : undefined,
                quality: typeof body.quality === 'string' ? body.quality : undefined,
                response_format: body.response_format === 'b64_json' ? 'b64_json' : body.response_format === 'url' ? 'url' : undefined,
                style: typeof body.style === 'string' ? body.style : undefined,
                user: typeof body.user === 'string' ? body.user : undefined,
              },
              ctx
            );

      const durationMs = Date.now() - t0;
      if (result.ok) {
        runtime.budget.commit(reservation.reservationId!, {
          inputTokens: result.usageTokens,
          outputTokens: 0,
        });
        runtime.breakers.recordSuccess(cand.connection.id, cand.model);
        attempts.push({
          ord: attempts.length + 1,
          connectionId: cand.connection.id,
          providerId: cand.providerId,
          model: cand.model,
          status: 'ok',
          durationMs,
        });
        runtime.repos.recordRequest({
          id: requestId,
          ts: Date.now(),
          endpointId: ep.id,
          apiKeyId: auth.apiKeyId ?? null,
          requestedModel: reqModel,
          servedProvider: cand.providerId,
          servedConnectionId: cand.connection.id,
          servedModel: cand.model,
          inputTokens: result.usageTokens,
          outputTokens: 0,
          savedTokens: 0,
          costUsd: 0,
          estimatedListUsd: 0,
          ttftMs: durationMs,
          totalMs: Date.now() - startTs,
          status: attempts.length > 1 ? 'failover_ok' : 'ok',
          errorClass: null,
          attempts,
          metadata: { mediaKind: kind },
        });
        return c.json(result.data, 200);
      }

      runtime.budget.release(reservation.reservationId!);
      runtime.breakers.recordFailure(
        cand.connection.id,
        cand.model,
        result.errorClass,
        result.message,
        result.retryAfterMs
      );
      if (result.errorClass === 'rate_limit' || result.errorClass === 'quota_exhausted') {
        runtime.budget.recordInferredExhaustion(`account:${cand.connection.id}`);
      }
      attempts.push({
        ord: attempts.length + 1,
        connectionId: cand.connection.id,
        providerId: cand.providerId,
        model: cand.model,
        status: 'error',
        errorClass: result.errorClass,
        errorMessage: result.message,
        durationMs,
      });
      lastStatus = result.status;
      lastErrorClass = result.errorClass;
      lastErrorMsg = result.message;
      if (!result.retryable) break;
    }

    runtime.repos.recordRequest({
      id: requestId,
      ts: Date.now(),
      endpointId: ep.id,
      apiKeyId: auth.apiKeyId ?? null,
      requestedModel: reqModel,
      servedProvider: null,
      servedConnectionId: null,
      servedModel: null,
      inputTokens: 0,
      outputTokens: 0,
      savedTokens: 0,
      costUsd: 0,
      estimatedListUsd: 0,
      ttftMs: null,
      totalMs: Date.now() - startTs,
      status: 'error',
      errorClass: lastErrorClass,
      attempts,
      metadata: { mediaKind: kind },
    });
    return c.json({ error: { message: lastErrorMsg, type: lastErrorClass } }, lastStatus as 502);
  };

  app.post('/v1/embeddings', (c) => handleMediaRequest(c, 'default', 'embeddings'));
  app.post('/e/:slug/v1/embeddings', (c) => handleMediaRequest(c, c.req.param('slug'), 'embeddings'));
  app.post('/v1/images/generations', (c) => handleMediaRequest(c, 'default', 'images'));
  app.post('/e/:slug/v1/images/generations', (c) => handleMediaRequest(c, c.req.param('slug'), 'images'));

  // --- Audio Surfaces: TTS (/v1/audio/speech) & STT (/v1/audio/transcriptions) ---
  const handleAudioSpeech = async (c: import('hono').Context, slug: string) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { error: { message: 'Traffic is paused by Global Emergency Freeze in Token Limits.', type: 'gateway_frozen' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, type: 'auth_error' } }, auth.status);
    }
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const reqModel = String(body.model || ep.defaultModel || '');
    const input = String(body.input ?? '');
    const voice = String(body.voice || 'alloy');
    if (!reqModel || !input) {
      return c.json({ error: { message: 'model and input are required', type: 'invalid_request_error' } }, 400);
    }
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) return c.json({ error: { message: epCheck.error, type: epCheck.type } }, 403);

    const plan = runtime.planner.buildPlan({
      requestedModel: reqModel,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });
    if (plan.candidates.length === 0) {
      return c.json({ error: { message: `No eligible provider accounts for speech model "${reqModel}".`, type: 'no_route' } }, 503);
    }

    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const startTs = Date.now();
    const attempts: Array<{
      ord: number;
      connectionId: string;
      providerId: string;
      model: string;
      status: 'ok' | 'error';
      errorClass?: string;
      errorMessage?: string;
      durationMs: number;
    }> = [];
    let lastStatus = 502;
    let lastErrorClass = 'unknown';
    let lastErrorMsg = `No provider supports audio speech for "${reqModel}"`;

    for (const cand of plan.candidates) {
      const mod = runtime.registry.get(cand.providerId);
      if (!mod?.speech) continue;
      const scopeKeys = [
        `account:${cand.connection.id}`,
        `account_model:${cand.connection.id}::${cand.model}`,
        `provider:${cand.providerId}`,
        `model:${cand.providerId}/${cand.model}`,
        `endpoint:${ep.id}`,
        'global:*',
      ];
      if (auth.apiKeyId) scopeKeys.push(`apikey:${auth.apiKeyId}`);

      const reservation = runtime.budget.reserve({
        scopeKeys,
        estInputTokens: Math.max(1, Math.ceil(input.length / 4)),
        requestedMaxOutputTokens: 0,
      });
      if (!reservation.granted) {
        lastStatus = 429;
        lastErrorClass = 'quota_exhausted';
        lastErrorMsg = reservation.blockedBy?.reason ?? 'Hard limit reached';
        continue;
      }

      const t0 = Date.now();
      const result = await mod.speech(
        {
          model: cand.model,
          input,
          voice,
          response_format: (typeof body.response_format === 'string' ? body.response_format : undefined) as
            | 'mp3'
            | 'opus'
            | 'aac'
            | 'flac'
            | 'wav'
            | 'pcm'
            | undefined,
          speed: typeof body.speed === 'number' ? body.speed : undefined,
        },
        {
          connectionId: cand.connection.id,
          providerId: cand.providerId,
          credential: cand.connection.credential,
          settings: cand.connection.settings,
          fetch: runtime.getFetchForConnection(cand.connection),
        }
      );
      const durationMs = Date.now() - t0;
      if (result.ok) {
        runtime.budget.commit(reservation.reservationId!, { inputTokens: result.usageTokens, outputTokens: 0 });
        runtime.breakers.recordSuccess(cand.connection.id, cand.model);
        attempts.push({ ord: attempts.length + 1, connectionId: cand.connection.id, providerId: cand.providerId, model: cand.model, status: 'ok', durationMs });
        runtime.repos.recordRequest({
          id: requestId,
          ts: Date.now(),
          endpointId: ep.id,
          apiKeyId: auth.apiKeyId ?? null,
          requestedModel: reqModel,
          servedProvider: cand.providerId,
          servedConnectionId: cand.connection.id,
          servedModel: cand.model,
          inputTokens: result.usageTokens,
          outputTokens: 0,
          savedTokens: 0,
          costUsd: 0,
          estimatedListUsd: 0,
          ttftMs: durationMs,
          totalMs: Date.now() - startTs,
          status: attempts.length > 1 ? 'failover_ok' : 'ok',
          errorClass: null,
          attempts,
          metadata: { mediaKind: 'audio.speech', voice },
        });
        return new Response(Buffer.from(result.data.bytes), {
          status: 200,
          headers: { 'Content-Type': result.data.contentType, 'Cache-Control': 'no-store' },
        });
      }

      runtime.budget.release(reservation.reservationId!);
      runtime.breakers.recordFailure(cand.connection.id, cand.model, result.errorClass, result.message, result.retryAfterMs);
      if (result.errorClass === 'rate_limit' || result.errorClass === 'quota_exhausted') {
        runtime.budget.recordInferredExhaustion(`account:${cand.connection.id}`);
      }
      attempts.push({
        ord: attempts.length + 1,
        connectionId: cand.connection.id,
        providerId: cand.providerId,
        model: cand.model,
        status: 'error',
        errorClass: result.errorClass,
        errorMessage: result.message,
        durationMs,
      });
      lastStatus = result.status;
      lastErrorClass = result.errorClass;
      lastErrorMsg = result.message;
      if (!result.retryable) break;
    }

    return c.json({ error: { message: lastErrorMsg, type: lastErrorClass } }, lastStatus as 502);
  };

  const handleAudioTranscriptions = async (c: import('hono').Context, slug: string) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { error: { message: 'Traffic is paused by Global Emergency Freeze in Token Limits.', type: 'gateway_frozen' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, type: 'auth_error' } }, auth.status);
    }

    const form = await c.req.formData().catch(() => null);
    if (!form) {
      return c.json({ error: { message: 'multipart/form-data body with "file" and "model" is required', type: 'invalid_request_error' } }, 400);
    }
    const fileField = form.get('file');
    if (!fileField || typeof fileField === 'string') {
      return c.json({ error: { message: 'Audio "file" upload is required', type: 'invalid_request_error' } }, 400);
    }
    const reqModel = String(form.get('model') || ep.defaultModel || '');
    if (!reqModel) {
      return c.json({ error: { message: 'model is required', type: 'invalid_request_error' } }, 400);
    }
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) return c.json({ error: { message: epCheck.error, type: epCheck.type } }, 403);

    const fileName = 'name' in fileField && typeof fileField.name === 'string' && fileField.name ? fileField.name : 'audio.wav';
    const language = form.get('language');
    const prompt = form.get('prompt');
    const responseFormat = form.get('response_format');
    const tempRaw = form.get('temperature');

    const plan = runtime.planner.buildPlan({
      requestedModel: reqModel,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });
    if (plan.candidates.length === 0) {
      return c.json({ error: { message: `No eligible provider accounts for transcription model "${reqModel}".`, type: 'no_route' } }, 503);
    }

    const requestId = `req_${crypto.randomBytes(6).toString('hex')}`;
    const startTs = Date.now();
    const attempts: Array<{
      ord: number;
      connectionId: string;
      providerId: string;
      model: string;
      status: 'ok' | 'error';
      errorClass?: string;
      errorMessage?: string;
      durationMs: number;
    }> = [];
    let lastStatus = 502;
    let lastErrorClass = 'unknown';
    let lastErrorMsg = `No provider supports audio transcriptions for "${reqModel}"`;

    for (const cand of plan.candidates) {
      const mod = runtime.registry.get(cand.providerId);
      if (!mod?.transcriptions) continue;
      const scopeKeys = [
        `account:${cand.connection.id}`,
        `account_model:${cand.connection.id}::${cand.model}`,
        `provider:${cand.providerId}`,
        `model:${cand.providerId}/${cand.model}`,
        `endpoint:${ep.id}`,
        'global:*',
      ];
      if (auth.apiKeyId) scopeKeys.push(`apikey:${auth.apiKeyId}`);

      const reservation = runtime.budget.reserve({ scopeKeys, estInputTokens: 64, requestedMaxOutputTokens: 0 });
      if (!reservation.granted) {
        lastStatus = 429;
        lastErrorClass = 'quota_exhausted';
        lastErrorMsg = reservation.blockedBy?.reason ?? 'Hard limit reached';
        continue;
      }

      const t0 = Date.now();
      const result = await mod.transcriptions(
        {
          model: cand.model,
          file: fileField,
          fileName,
          language: typeof language === 'string' && language.trim() ? language.trim() : undefined,
          prompt: typeof prompt === 'string' && prompt.trim() ? prompt.trim() : undefined,
          response_format: (typeof responseFormat === 'string' ? responseFormat : undefined) as
            | 'json'
            | 'text'
            | 'srt'
            | 'verbose_json'
            | 'vtt'
            | undefined,
          temperature: typeof tempRaw === 'string' && tempRaw.trim() ? Number(tempRaw) : undefined,
        },
        {
          connectionId: cand.connection.id,
          providerId: cand.providerId,
          credential: cand.connection.credential,
          settings: cand.connection.settings,
          fetch: runtime.getFetchForConnection(cand.connection),
        }
      );
      const durationMs = Date.now() - t0;
      if (result.ok) {
        runtime.budget.commit(reservation.reservationId!, { inputTokens: 0, outputTokens: result.usageTokens });
        runtime.breakers.recordSuccess(cand.connection.id, cand.model);
        attempts.push({ ord: attempts.length + 1, connectionId: cand.connection.id, providerId: cand.providerId, model: cand.model, status: 'ok', durationMs });
        runtime.repos.recordRequest({
          id: requestId,
          ts: Date.now(),
          endpointId: ep.id,
          apiKeyId: auth.apiKeyId ?? null,
          requestedModel: reqModel,
          servedProvider: cand.providerId,
          servedConnectionId: cand.connection.id,
          servedModel: cand.model,
          inputTokens: 0,
          outputTokens: result.usageTokens,
          savedTokens: 0,
          costUsd: 0,
          estimatedListUsd: 0,
          ttftMs: durationMs,
          totalMs: Date.now() - startTs,
          status: attempts.length > 1 ? 'failover_ok' : 'ok',
          errorClass: null,
          attempts,
          metadata: { mediaKind: 'audio.transcriptions', fileName },
        });
        if (result.data.raw !== undefined) {
          return c.json(result.data.raw, 200);
        }
        return new Response(result.data.text, {
          status: 200,
          headers: { 'Content-Type': result.data.contentType },
        });
      }

      runtime.budget.release(reservation.reservationId!);
      runtime.breakers.recordFailure(cand.connection.id, cand.model, result.errorClass, result.message, result.retryAfterMs);
      if (result.errorClass === 'rate_limit' || result.errorClass === 'quota_exhausted') {
        runtime.budget.recordInferredExhaustion(`account:${cand.connection.id}`);
      }
      attempts.push({
        ord: attempts.length + 1,
        connectionId: cand.connection.id,
        providerId: cand.providerId,
        model: cand.model,
        status: 'error',
        errorClass: result.errorClass,
        errorMessage: result.message,
        durationMs,
      });
      lastStatus = result.status;
      lastErrorClass = result.errorClass;
      lastErrorMsg = result.message;
      if (!result.retryable) break;
    }

    return c.json({ error: { message: lastErrorMsg, type: lastErrorClass } }, lastStatus as 502);
  };

  app.post('/v1/audio/speech', (c) => handleAudioSpeech(c, 'default'));
  app.post('/e/:slug/v1/audio/speech', (c) => handleAudioSpeech(c, c.req.param('slug')));
  app.post('/v1/audio/transcriptions', (c) => handleAudioTranscriptions(c, 'default'));
  app.post('/e/:slug/v1/audio/transcriptions', (c) => handleAudioTranscriptions(c, c.req.param('slug')));

  // --- Google Gemini v1beta Surface (/v1beta/models/:modelAction & /e/:slug/v1beta/models/:modelAction) ---
  const handleGemini = async (c: import('hono').Context, slug: string) => {
    if (runtime.isGlobalFrozen()) {
      return c.json(
        { error: { message: 'Traffic is paused by Global Emergency Freeze in Token Limits.', status: 'UNAVAILABLE' } },
        503
      );
    }
    const ep = runtime.repos.getEndpointBySlug(slug) ?? runtime.repos.getEndpointBySlug('default')!;
    if (ep.surfaces && ep.surfaces.gemini === false && ep.slug !== 'default') {
      return c.json(
        { error: { message: `Gemini surface is disabled on endpoint "${ep.slug}"`, status: 'PERMISSION_DENIED' } },
        403
      );
    }
    const auth = authenticateProxy(c, ep.id, 'chat');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: { message: auth.error, status: 'UNAUTHENTICATED' } }, auth.status);
    }
    const raw = c.req.param('modelAction') ?? '';
    const [modelPart = '', action = 'generateContent'] = raw.split(':');
    const isStream = action === 'streamGenerateContent';
    const body = (await c.req.json()) as Record<string, unknown>;
    const reqModel = modelPart || ep.defaultModel;
    const epCheck = checkEndpointAccess(ep, reqModel);
    if (!epCheck.ok) {
      return c.json({ error: { message: epCheck.error, status: 'PERMISSION_DENIED' } }, 403);
    }
    const irReq = decodeGeminiRequest(reqModel, body, isStream, { endpointId: ep.id, apiKeyId: auth.apiKeyId });
    const plan = runtime.planner.buildPlan({
      requestedModel: irReq.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      aliases: ep.aliases,
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      apiKeyId: auth.apiKeyId,
      endpointId: ep.id,
    });
    const events = executePlan({
      request: irReq,
      candidates: plan.candidates,
      planSkipped: plan.skipped,
      continuationMode: ep.continuationMode ?? plan.continuationMode,
      registry: runtime.registry,
      budget: runtime.budget,
      pacer: runtime.pacer,
      breakers: runtime.breakers,
      planner: runtime.planner,
      eventBus: runtime.eventBus,
      fetchImpl: runtime.fetchImpl,
      resolveFetch: (cand) => runtime.getFetchForConnection(cand.connection),
      signal: c.req.raw.signal,
      onRateLimitSnapshots: (connId, provId, snaps) => runtime.recordRateLimitSnapshots(connId, provId, snaps),
      onBudgetExhausted: (connId, until, reason) => runtime.markConnectionExhausted(connId, until, reason),
    });
    if (!isStream) {
      const res = await collectGeminiJsonResponse(events);
      return c.json(res.body, res.status as 200);
    }
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream({
        async start(ctrl) {
          for await (const ev of events) {
            const chunk = encodeGeminiSSEChunk(ev);
            if (chunk) ctrl.enqueue(enc.encode(chunk));
          }
          ctrl.close();
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } }
    );
  };
  app.post('/v1beta/models/:modelAction', (c) => handleGemini(c, 'default'));
  app.post('/e/:slug/v1beta/models/:modelAction', (c) => handleGemini(c, c.req.param('slug')));

  // --- Prometheus /metrics (Auth-protected) ---
  app.get('/metrics', (c) => {
    const auth = authenticateProxy(c, null, 'metrics');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ error: auth.error }, auth.status);
    }
    const now = Date.now();
    const stats = runtime.repos.getOverviewStats(now - 24 * 3600_000);
    const mem = process.memoryUsage();
    const openBreakers = runtime.breakers.listOpen(now).length;
    const lines = [
      '# HELP omni_requests_24h_total Total proxy requests in the last 24h',
      '# TYPE omni_requests_24h_total gauge',
      `omni_requests_24h_total ${stats.requests}`,
      '# HELP omni_failovers_24h_total Seamless failovers in the last 24h',
      '# TYPE omni_failovers_24h_total gauge',
      `omni_failovers_24h_total ${stats.failovers}`,
      '# HELP omni_tokens_24h_total Tokens processed in the last 24h',
      '# TYPE omni_tokens_24h_total gauge',
      `omni_tokens_24h_total{dir="input"} ${stats.inputTokens}`,
      `omni_tokens_24h_total{dir="output"} ${stats.outputTokens}`,
      `omni_tokens_24h_total{dir="saved"} ${stats.savedTokens}`,
      '# HELP omni_open_circuit_breakers Number of currently open circuit breakers',
      '# TYPE omni_open_circuit_breakers gauge',
      `omni_open_circuit_breakers ${openBreakers}`,
      '# HELP omni_memory_rss_bytes Process resident set size in bytes',
      '# TYPE omni_memory_rss_bytes gauge',
      `omni_memory_rss_bytes ${mem.rss}`,
    ];
    return new Response(lines.join('\n') + '\n', { headers: { 'Content-Type': 'text/plain; version=0.0.4' } });
  });

  // --- Admin: Interactive Translator Workbench & Alert Webhooks ---
  app.post('/api/admin/translate', async (c) => {
    const { from, to, payload } = (await c.req.json()) as {
      from: WireFormat;
      to: WireFormat;
      payload: Record<string, unknown>;
    };
    return c.json(translatePayload(from, to, payload));
  });

  app.get('/api/admin/alerts', (c) => {
    return c.json({ channels: runtime.repos.getSetting('alert_channels') ?? [] });
  });

  app.post('/api/admin/alerts', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      channels?: Array<{ id?: string; type?: string; url?: string; chatId?: string; enabled?: boolean }>;
    };
    const channels = Array.isArray(body.channels) ? body.channels : [];
    const secCfg = runtime.getSecurityConfig();
    for (const ch of channels) {
      if (!ch || typeof ch.url !== 'string' || !ch.url.trim()) {
        return c.json({ error: 'Every alert channel requires a valid URL' }, 400);
      }
      const check = await validateExternalUrl(ch.url, { allowPrivate: secCfg.allowPrivateUrls });
      if (!check.ok) {
        return c.json({ error: `Webhook URL rejected: ${check.error}` }, 400);
      }
    }
    runtime.repos.setSetting('alert_channels', channels);
    runtime.syncAlertsFromDb();
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'alerts.update',
      ip: c.get('clientIp'),
      detail: { count: channels.length },
    });
    return c.json({ ok: true, count: channels.length });
  });

  // --- Auth, Revocable Sessions & Pure-Node TOTP 2FA ---
  app.get('/api/auth/status', (c) => {
    const totalUsers = runtime.repos.countUsers();
    const session = parseSessionCookie(c);
    const plane = c.get('requestPlane') ?? 'loopback';
    const secCfg = runtime.getSecurityConfig();
    const setupTokenRequired =
      totalUsers === 0 &&
      (plane !== 'loopback' || opts.requireSetupToken === true || Boolean(process.env.OMNI_SETUP_TOKEN));
    return c.json({
      needsSetup: totalUsers === 0,
      authenticated: Boolean(session),
      user: session?.user ?? null,
      setupTokenRequired,
      plane,
      tunnelActive: runtime.tunnel.getActiveInfo().running,
      tunnelPublic: runtime.tunnel.isPublicTunnelActive(),
      allowRemoteAdmin: secCfg.allowRemoteAdmin,
    });
  });

  app.post('/api/auth/setup', async (c) => {
    if (runtime.repos.countUsers() > 0) return c.json({ error: 'Setup already completed' }, 403);
    const parsed = SetupAuthSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const plane = c.get('requestPlane') ?? 'loopback';
    const clientIp = c.get('clientIp') ?? '127.0.0.1';
    const mustVerifyToken =
      plane !== 'loopback' || opts.requireSetupToken === true || Boolean(process.env.OMNI_SETUP_TOKEN);
    if (mustVerifyToken) {
      const provided = Buffer.from(parsed.data.setupToken?.trim() ?? '', 'utf8');
      const expected = Buffer.from(runtime.setupToken ?? '', 'utf8');
      const valid =
        expected.length > 0 &&
        provided.length === expected.length &&
        crypto.timingSafeEqual(provided, expected);
      if (!valid) {
        runtime.repos.recordAuditLog({
          actorType: 'anonymous',
          action: 'auth.setup.denied',
          ip: clientIp,
          status: 'denied',
          detail: { reason: 'invalid_setup_token' },
        });
        return c.json({ error: 'Valid one-time setup token from gateway console is required' }, 403);
      }
    }

    const user = runtime.repos.createUser({
      username: parsed.data.username,
      password: parsed.data.password,
      role: 'admin',
    });
    runtime.setupToken = null;
    const session = runtime.repos.createSession({
      userId: user.id,
      ip: clientIp,
      userAgent: c.req.header('user-agent'),
    });
    const token = signSessionToken(
      { sid: session.id, id: user.id, username: user.username, role: user.role, exp: session.expiresAt },
      runtime.sessionSecret
    );
    c.header('Set-Cookie', buildSessionCookieHeader(c, token, 604800));
    runtime.repos.recordAuditLog({
      actorType: 'user',
      actorId: user.id,
      actorLabel: user.username,
      action: 'auth.setup',
      ip: clientIp,
    });
    return c.json({ ok: true, user }, 201);
  });

  app.post('/api/auth/login', async (c) => {
    const parsed = LoginAuthSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Username and password are required' }, 400);
    const { username, password, totpCode } = parsed.data;
    const clientIp = c.get('clientIp') ?? '127.0.0.1';
    const plane = c.get('requestPlane') ?? 'loopback';
    const secCfg = runtime.getSecurityConfig();

    const bfCheck = runtime.bruteForce.checkLogin(clientIp, username);
    if (!bfCheck.allowed) {
      c.header('Retry-After', String(bfCheck.retryAfterSec));
      return c.json(
        {
          error: `Account login temporarily locked after repeated failures. Retry in ${bfCheck.retryAfterSec}s.`,
          code: 'LOCKED_OUT',
          retryAfterSec: bfCheck.retryAfterSec,
        },
        429
      );
    }

    const user = runtime.repos.verifyUserLogin(username, password);
    if (!user) {
      const fail = runtime.bruteForce.recordLoginFailure(clientIp, username, {
        maxAttempts: secCfg.maxLoginAttempts,
        lockoutMinutes: secCfg.lockoutMinutes,
      });
      runtime.repos.recordAuditLog({
        actorType: 'anonymous',
        actorLabel: username,
        action: 'auth.login.fail',
        ip: clientIp,
        status: 'denied',
        detail: { attempts: fail.attempts, locked: fail.locked },
      });
      if (fail.locked) {
        emitSecurityAlert(
          'auth.login.locked',
          clientIp,
          `Login locked for "${username}" after ${fail.attempts} failed attempts`
        );
      }
      return c.json({ error: 'Invalid credentials', code: 'INVALID_CREDENTIALS' }, 401);
    }

    if (user.totpEnabled) {
      const secret = runtime.repos.getUserTotpSecret(user.id);
      if (!totpCode) {
        return c.json({ error: 'Two-factor authentication code required', code: 'TOTP_REQUIRED', totpRequired: true }, 401);
      }
      if (!secret || !verifyTotpCode(secret, totpCode)) {
        const fail = runtime.bruteForce.recordLoginFailure(clientIp, username, {
          maxAttempts: secCfg.maxLoginAttempts,
          lockoutMinutes: secCfg.lockoutMinutes,
        });
        runtime.repos.recordAuditLog({
          actorType: 'user',
          actorId: user.id,
          actorLabel: user.username,
          action: 'auth.2fa.fail',
          ip: clientIp,
          status: 'denied',
          detail: { attempts: fail.attempts, locked: fail.locked },
        });
        return c.json({ error: 'Invalid 2FA code', code: 'INVALID_TOTP', totpRequired: true }, 401);
      }
    } else if (plane === 'public-tunnel' && secCfg.allowRemoteAdmin && secCfg.require2faForRemoteAdmin) {
      return c.json(
        {
          error: 'Enable TOTP 2FA locally before logging in over a public tunnel',
          code: 'TOTP_REQUIRED',
        },
        403
      );
    }

    runtime.bruteForce.clearLoginFailures(clientIp, username);
    const session = runtime.repos.createSession({
      userId: user.id,
      ip: clientIp,
      userAgent: c.req.header('user-agent'),
    });
    const token = signSessionToken(
      { sid: session.id, id: user.id, username: user.username, role: user.role, exp: session.expiresAt },
      runtime.sessionSecret
    );
    c.header('Set-Cookie', buildSessionCookieHeader(c, token, 604800));
    runtime.repos.recordAuditLog({
      actorType: 'user',
      actorId: user.id,
      actorLabel: user.username,
      action: 'auth.login.ok',
      ip: clientIp,
      detail: { plane, totp: user.totpEnabled },
    });
    return c.json({ ok: true, user });
  });

  app.post('/api/auth/logout', (c) => {
    const session = parseSessionCookie(c);
    if (session) {
      runtime.repos.revokeSession(session.sessionId);
      runtime.repos.recordAuditLog({
        actorType: 'user',
        actorId: session.user.id,
        actorLabel: session.user.username,
        action: 'auth.logout',
        ip: c.get('clientIp'),
      });
    }
    c.header('Set-Cookie', buildSessionCookieHeader(c, '', 0));
    return c.json({ ok: true });
  });

  app.post('/api/auth/logout-all', (c) => {
    const session = parseSessionCookie(c);
    if (!session) return c.json({ error: 'Authentication required' }, 401);
    const revoked = runtime.repos.revokeAllUserSessions(session.user.id);
    runtime.repos.recordAuditLog({
      actorType: 'user',
      actorId: session.user.id,
      actorLabel: session.user.username,
      action: 'auth.logout_all',
      ip: c.get('clientIp'),
      detail: { revoked },
    });
    c.header('Set-Cookie', buildSessionCookieHeader(c, '', 0));
    return c.json({ ok: true, revoked });
  });

  app.post('/api/auth/change-password', async (c) => {
    const session = parseSessionCookie(c);
    if (!session) return c.json({ error: 'Authentication required' }, 401);
    const parsed = ChangePasswordSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const verified = runtime.repos.verifyUserLogin(session.user.username, parsed.data.currentPassword);
    if (!verified) return c.json({ error: 'Current password is incorrect' }, 401);
    runtime.repos.updateUserPassword(session.user.id, parsed.data.newPassword);
    const newSession = runtime.repos.createSession({
      userId: session.user.id,
      ip: c.get('clientIp'),
      userAgent: c.req.header('user-agent'),
    });
    const token = signSessionToken(
      { sid: newSession.id, id: session.user.id, username: session.user.username, role: session.user.role, exp: newSession.expiresAt },
      runtime.sessionSecret
    );
    c.header('Set-Cookie', buildSessionCookieHeader(c, token, 604800));
    runtime.repos.recordAuditLog({
      actorType: 'user',
      actorId: session.user.id,
      actorLabel: session.user.username,
      action: 'auth.password.change',
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true });
  });

  app.post('/api/auth/2fa/enroll', (c) => {
    const session = parseSessionCookie(c);
    if (!session) return c.json({ error: 'Authentication required' }, 401);
    const secret = generateTotpSecret();
    runtime.repos.setUserTotp(session.user.id, secret, false);
    const uri = buildTotpUri({ secret, username: session.user.username });
    return c.json({ ok: true, secret, uri });
  });

  app.post('/api/auth/2fa/verify', async (c) => {
    const session = parseSessionCookie(c);
    if (!session) return c.json({ error: 'Authentication required' }, 401);
    const parsed = TotpVerifySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Enter a valid 6-digit code' }, 400);
    const secret = runtime.repos.getUserTotpSecret(session.user.id);
    if (!secret) return c.json({ error: 'Start 2FA enrollment first' }, 400);
    if (!verifyTotpCode(secret, parsed.data.code)) {
      return c.json({ error: 'Invalid verification code' }, 400);
    }
    runtime.repos.setUserTotp(session.user.id, secret, true);
    runtime.repos.recordAuditLog({
      actorType: 'user',
      actorId: session.user.id,
      actorLabel: session.user.username,
      action: 'auth.2fa.enable',
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true, totpEnabled: true });
  });

  app.post('/api/auth/2fa/disable', async (c) => {
    const session = parseSessionCookie(c);
    if (!session) return c.json({ error: 'Authentication required' }, 401);
    const parsed = TotpDisableSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Password is required to disable 2FA' }, 400);
    const verified = runtime.repos.verifyUserLogin(session.user.username, parsed.data.password);
    if (!verified) return c.json({ error: 'Incorrect password' }, 401);
    const secret = runtime.repos.getUserTotpSecret(session.user.id);
    if (verified.totpEnabled && secret && parsed.data.code && !verifyTotpCode(secret, parsed.data.code)) {
      return c.json({ error: 'Invalid 2FA code' }, 401);
    }
    runtime.repos.setUserTotp(session.user.id, null, false);
    runtime.repos.recordAuditLog({
      actorType: 'user',
      actorId: session.user.id,
      actorLabel: session.user.username,
      action: 'auth.2fa.disable',
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true, totpEnabled: false });
  });

  app.get('/api/admin/users', (c) => c.json({ users: runtime.repos.listUsers() }));
  app.post('/api/admin/users', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      username?: string;
      password?: string;
      role?: 'admin' | 'operator' | 'viewer';
    };
    if (!body.username?.trim() || !body.password || body.password.length < 8) {
      return c.json({ error: 'Username and password (at least 8 characters) are required' }, 400);
    }
    const role: UserRole = body.role === 'admin' || body.role === 'operator' ? body.role : 'viewer';
    try {
      const created = runtime.repos.createUser({ username: body.username, password: body.password, role });
      const actor = c.get('authActor');
      runtime.repos.recordAuditLog({
        actorType: actor?.type ?? 'system',
        actorId: actor?.id,
        actorLabel: actor?.label,
        action: 'user.create',
        target: created.username,
        ip: c.get('clientIp'),
        detail: { role: created.role },
      });
      return c.json({ user: created }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to create user' }, 400);
    }
  });
  app.delete('/api/admin/users/:id', (c) => {
    const targetId = c.req.param('id');
    const target = runtime.repos.getUserById(targetId);
    if (!target) return c.json({ error: 'User not found' }, 404);
    if (target.role === 'admin' && runtime.repos.countAdmins() <= 1) {
      return c.json({ error: 'Cannot delete the last remaining admin account' }, 400);
    }
    const ok = runtime.repos.deleteUser(targetId);
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'user.delete',
      target: target.username,
      ip: c.get('clientIp'),
    });
    return c.json({ ok });
  });

  // --- Security Center & Audit Logs ---
  app.get('/api/admin/security/status', (c) => {
    const actor = c.get('authActor');
    const config = runtime.getSecurityConfig();
    const plane = c.get('requestPlane') ?? 'loopback';
    const activeSessions = actor?.type === 'user' ? runtime.repos.listUserSessions(actor.id) : [];
    return c.json({
      config,
      plane,
      effectiveRequireApiKey: isEffectiveRequireApiKey(plane, config),
      tunnel: runtime.tunnel.getActiveInfo(),
      usersCount: runtime.repos.countUsers(),
      totpEnabled: Boolean(actor?.user?.totpEnabled),
      currentSessionId: actor?.sessionId ?? null,
      activeSessions,
    });
  });

  app.patch('/api/admin/security/config', async (c) => {
    const parsed = SecurityConfigPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const next = runtime.updateSecurityConfig(parsed.data);
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'security.config.update',
      ip: c.get('clientIp'),
      detail: parsed.data as Record<string, unknown>,
    });
    return c.json({ ok: true, config: next });
  });

  app.get('/api/admin/security/audit', (c) => {
    const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 100)));
    return c.json({ logs: runtime.repos.listAuditLogs(limit) });
  });

  app.delete('/api/admin/security/sessions/:id', (c) => {
    const actor = c.get('authActor');
    const sid = c.req.param('id');
    const ok = runtime.repos.revokeSession(sid);
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'session.revoke',
      target: sid,
      ip: c.get('clientIp'),
    });
    return c.json({ ok });
  });

  // --- Built-in Safe Tunnel Manager (Cloudflare Tunnel + Tailscale Serve/Funnel) ---
  app.get('/api/admin/tunnel/status', async (c) => {
    const status = runtime.tunnel.getStatus();
    if (!status.capabilities || c.req.query('detect') === '1') {
      await runtime.tunnel.detectCapabilities();
    }
    return c.json(runtime.tunnel.getStatus());
  });

  app.post('/api/admin/tunnel/detect', async (c) => {
    await runtime.tunnel.detectCapabilities();
    return c.json(runtime.tunnel.getStatus());
  });

  app.post('/api/admin/tunnel/start', async (c) => {
    const parsed = StartTunnelSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const actor = c.get('authActor');
    try {
      const status = await runtime.tunnel.start({
        mode: parsed.data.mode as TunnelMode,
        port: parsed.data.port,
        cloudflareToken: parsed.data.cloudflareToken,
        cloudflareHostname: parsed.data.cloudflareHostname,
        saveToken: parsed.data.saveToken,
      });
      runtime.repos.recordAuditLog({
        actorType: actor?.type ?? 'system',
        actorId: actor?.id,
        actorLabel: actor?.label,
        action: 'tunnel.start',
        target: parsed.data.mode,
        ip: c.get('clientIp'),
        detail: { isPublic: status.isPublic, publicUrl: status.publicUrl },
      });
      return c.json({ ok: true, status });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      runtime.repos.recordAuditLog({
        actorType: actor?.type ?? 'system',
        actorId: actor?.id,
        actorLabel: actor?.label,
        action: 'tunnel.start',
        target: parsed.data.mode,
        ip: c.get('clientIp'),
        status: 'error',
        detail: { error: message },
      });
      return c.json({ ok: false, error: message, status: runtime.tunnel.getStatus() }, 400);
    }
  });

  app.post('/api/admin/tunnel/stop', async (c) => {
    const actor = c.get('authActor');
    const prevMode = runtime.tunnel.getActiveInfo().mode;
    const status = await runtime.tunnel.stop();
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'tunnel.stop',
      target: prevMode,
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true, status });
  });

  app.delete('/api/admin/tunnel/token', (c) => {
    runtime.tunnel.clearSavedCloudflareToken();
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'tunnel.token.clear',
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true });
  });

  // --- Cache Stats & Portable Backup / Export / Import ---
  app.get('/api/admin/cache', (c) => c.json(runtime.cache.getStats()));
  app.get('/api/admin/backup/export', (c) => {
    return c.json({ encryptedBundle: runtime.repos.exportBackupBundle(), exportedAt: Date.now() });
  });

  const PortableExportSchema = z.object({
    scope: z.enum(['accounts', 'full']).default('accounts'),
    passphrase: z.string().optional(),
    unencrypted: z.boolean().optional(),
    connectionIds: z.array(z.string().min(1)).optional(),
  });

  app.post('/api/admin/backup/export', async (c) => {
    const parsed = PortableExportSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const { scope, passphrase, unencrypted, connectionIds } = parsed.data;
    const cleanPass = passphrase?.trim() ?? '';
    if (!unencrypted && cleanPass.length < 4) {
      return c.json({ error: 'Enter a passphrase (at least 4 characters) or explicitly choose unencrypted JSON.' }, 400);
    }

    const envelope = runtime.repos.exportPortableBundle({
      scope,
      passphrase: unencrypted ? undefined : cleanPass,
      connectionIds,
      appVersion: runtime.version,
    });
    const dateTag = new Date(envelope.exportedAt).toISOString().slice(0, 10);
    const ext = envelope.encrypted ? 'enc' : 'json';
    const prefix = scope === 'accounts' ? 'omni-accounts' : 'omni-backup';
    const filename = `${prefix}-${dateTag}.${ext}`;

    const allConns = runtime.repos.listConnections();
    const exportedConnsCount =
      connectionIds && connectionIds.length > 0 ? allConns.filter((x) => connectionIds.includes(x.id)).length : allConns.length;

    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'backup.export',
      target: scope,
      ip: c.get('clientIp'),
      detail: { encrypted: envelope.encrypted, accounts: exportedConnsCount },
    });

    return c.json({
      envelope,
      filename,
      exportedAt: envelope.exportedAt,
      encrypted: envelope.encrypted,
      counts: {
        accounts: exportedConnsCount,
        combos: scope === 'full' ? runtime.repos.listCombos().length : 0,
        endpoints: scope === 'full' ? runtime.repos.listEndpoints().length : 0,
        budgets: scope === 'full' ? runtime.repos.listBudgets().length : 0,
      },
    });
  });

  const BackupPreviewSchema = z.object({
    bundle: z.union([z.string().min(1), z.record(z.unknown())]),
    passphrase: z.string().optional(),
  });

  app.post('/api/admin/backup/preview', async (c) => {
    const parsed = BackupPreviewSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Provide a valid backup file or bundle text.' }, 400);
    }
    try {
      const info = runtime.repos.inspectBackupFormat(parsed.data.bundle);
      const cleanPass = parsed.data.passphrase?.trim() ?? '';
      if (info.needsPassphrase && !cleanPass) {
        return c.json({
          needsPassphrase: true,
          sourceFormat: info.sourceFormat,
          scope: info.scope,
          exportedAt: info.exportedAt,
        });
      }
      const bundle = runtime.repos.parseBackupBundle(parsed.data.bundle, cleanPass);
      const preview = runtime.repos.previewImportBundle(bundle);
      return c.json({ needsPassphrase: false, preview });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Could not inspect backup bundle' }, 400);
    }
  });

  const BackupImportSchema = z.object({
    bundle: z.union([z.string().min(1), z.record(z.unknown())]),
    passphrase: z.string().optional(),
    mode: z.enum(['skip', 'overwrite', 'replace']).default('skip'),
  });

  app.post('/api/admin/backup/import', async (c) => {
    const parsed = BackupImportSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    try {
      const bundle = runtime.repos.parseBackupBundle(parsed.data.bundle, parsed.data.passphrase?.trim());
      const result = runtime.repos.importBackupData(bundle, parsed.data.mode);
      runtime.syncBudgetsFromDb();
      runtime.hydrateBudgetUsageFromDb();
      runtime.syncAlertsFromDb();
      const actor = c.get('authActor');
      runtime.repos.recordAuditLog({
        actorType: actor?.type ?? 'system',
        actorId: actor?.id,
        actorLabel: actor?.label,
        action: 'backup.import',
        target: parsed.data.mode,
        ip: c.get('clientIp'),
        detail: { scope: result.scope, accounts: result.accounts },
      });
      return c.json({ ok: true, result });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : 'Failed to import backup' }, 400);
    }
  });

  // --- Self-Update Notifier & 1-Click Safe Updater ---
  app.get('/api/admin/update/status', (c) => {
    runtime.updater.triggerBackgroundRefreshIfStale();
    return c.json(runtime.updater.getStatus());
  });

  app.post('/api/admin/update/check', async (c) => {
    const check = await runtime.updater.checkForUpdates({ force: true });
    return c.json({ ...runtime.updater.getStatus(), check });
  });

  const UpdateSettingsSchema = z.object({
    autoCheckEnabled: z.boolean(),
  });

  app.post('/api/admin/update/settings', async (c) => {
    const parsed = UpdateSettingsSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid settings payload' }, 400);
    runtime.updater.setAutoCheckEnabled(parsed.data.autoCheckEnabled);
    return c.json({ ok: true, autoCheckEnabled: runtime.updater.isAutoCheckEnabled() });
  });

  const UpdateDismissSchema = z.object({
    ref: z.string().min(1).max(120),
  });

  app.post('/api/admin/update/dismiss', async (c) => {
    const parsed = UpdateDismissSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Missing release ref to dismiss' }, 400);
    runtime.updater.dismissUpdate(parsed.data.ref);
    return c.json({ ok: true });
  });

  const UpdateApplySchema = z.object({
    autoStash: z.boolean().optional(),
  });

  app.post('/api/admin/update/apply', async (c) => {
    const parsed = UpdateApplySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid update options' }, 400);
    const res = runtime.updater.startApplyUpdate({ autoStash: parsed.data.autoStash === true });
    if (!res.started) {
      const code = res.error?.includes('already in progress') ? 409 : 400;
      return c.json({ ok: false, error: res.error, job: res.job }, code);
    }
    return c.json({ ok: true, job: res.job }, 202);
  });

  // --- Built-in MCP Server Bridge (JSON-RPC 2.0, Auth-protected) ---
  app.post('/mcp', async (c) => {
    const auth = authenticateProxy(c, null, 'mcp');
    if (!auth.ok) {
      if (auth.retryAfterSec) c.header('Retry-After', String(auth.retryAfterSec));
      return c.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: auth.error } }, auth.status);
    }
    const req = (await c.req.json()) as { jsonrpc?: string; id?: unknown; method: string; params?: Record<string, unknown> };
    const id = req.id ?? null;

    if (req.method === 'initialize') {
      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'omni-redrouter-mcp', version: runtime.version },
          capabilities: { tools: {} },
        },
      });
    }

    if (req.method === 'tools/list') {
      return c.json({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            { name: 'omni_route_status', description: 'Get 24h gateway usage, memory RSS, and open circuit breakers', inputSchema: { type: 'object', properties: {} } },
            { name: 'omni_list_providers', description: 'List installed provider plugins and connected accounts count', inputSchema: { type: 'object', properties: {} } },
            {
              name: 'omni_dry_run',
              description: 'Simulate which provider account would serve a model or combo right now',
              inputSchema: { type: 'object', properties: { model: { type: 'string' } }, required: ['model'] },
            },
          ],
        },
      });
    }

    if (req.method === 'tools/call') {
      const name = String(req.params?.name ?? '');
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      let payload: unknown = {};
      if (name === 'omni_route_status') {
        payload = {
          stats24h: runtime.repos.getOverviewStats(Date.now() - 24 * 3600_000),
          cache: runtime.cache.getStats(),
          openBreakers: runtime.breakers.listOpen(),
          memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
        };
      } else if (name === 'omni_list_providers') {
        const hiddenIds = runtime.getHiddenProviderIds();
        const visibleTotal = runtime.registry.list().filter((e) => !hiddenIds.has(e.module.manifest.id)).length;
        payload = { total: visibleTotal, hidden: hiddenIds.size, connections: runtime.repos.listConnections().length };
      } else if (name === 'omni_dry_run') {
        const plan = runtime.planner.buildPlan({
          requestedModel: String(args.model ?? 'combo/coding-max'),
          connections: runtime.repos.listConnections(),
          combos: runtime.repos.listCombos(),
          registry: runtime.registry,
          budget: runtime.budget,
          breakers: runtime.breakers,
        });
        payload = {
          candidates: plan.candidates.map((x) => ({ label: x.connection.label, providerId: x.providerId, model: x.model })),
          skipped: plan.skipped,
        };
      }
      return c.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] },
      });
    }

    return c.json({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } });
  });

  // --- Admin API: One-Glance Overview ---
  app.get('/api/admin/overview', (c) => {
    const now = Date.now();
    const since24h = now - 24 * 3600_000;
    const stats = runtime.repos.getOverviewStats(since24h);
    const byProvider = runtime.repos.getUsageByProvider(since24h);
    const series = runtime.repos.getTimeSeries(since24h);
    const connections = runtime.repos.listConnections().map((conn) => {
      const windows = runtime.budget.getScopeStatuses(`account:${conn.id}`, now);
      const snapshots = runtime.repos.listQuotaSnapshots(conn.id);
      const maxUtil = windows.length > 0 ? Math.max(...windows.map((w) => w.utilization)) : 0;
      const projectedExhaustionAt =
        windows
          .map((w) => w.projectedExhaustionAt)
          .filter((p): p is number => typeof p === 'number' && p > now)
          .sort((a, z) => a - z)[0] ?? null;
      const proxies = extractProxyListFromCredential(conn.credential);
      return {
        id: conn.id,
        providerId: conn.providerId,
        label: conn.label,
        priority: conn.priority,
        enabled: conn.enabled,
        status: conn.status,
        lastError: conn.lastError,
        utilization: Math.min(1, maxUtil),
        isDraining: windows.some((w) => w.isDraining),
        inferred: windows.some((w) => w.inferred === true),
        projectedExhaustionAt,
        proxyMasked: proxies.length > 0 ? maskProxyUrl(proxies[0]!) : null,
        proxyPoolCount: proxies.length,
        queuedCount: runtime.pacer.getQueuedCount(`account:${conn.id}`),
        windows,
        snapshots,
      };
    });
    const { budgets, globalFreeze } = buildEnrichedBudgets(now);
    const recentLogs = runtime.repos.listRequestLogs(30);
    const mem = process.memoryUsage();
    return c.json({
      stats,
      byProvider,
      series,
      connections,
      budgets,
      globalFreeze,
      openBreakers: runtime.breakers.listOpen(now),
      recentLogs,
      system: {
        version: runtime.version,
        uptimeSec: Math.floor((now - runtime.startedAt) / 1000),
        memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        providersCount: runtime.registry.list().filter((e) => !runtime.isProviderHidden(e.module.manifest.id)).length,
        combosCount: runtime.repos.listCombos().length,
        endpointsCount: runtime.repos.listEndpoints().length,
        queuedTotal: runtime.pacer.getTotalQueued(),
      },
    });
  });

  // Live SSE Event Stream for Dashboard
  app.get('/api/admin/events', (c) => {
    return streamSSE(c, async (stream) => {
      for (const ev of runtime.eventBus.getRecent().slice(-15)) {
        await stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
      }
      const unsub = runtime.eventBus.subscribe((ev) => {
        void stream.writeSSE({ event: ev.type, data: JSON.stringify(ev) });
      });
      const hb = setInterval(() => {
        void stream.writeSSE({ event: 'heartbeat', data: JSON.stringify({ ts: Date.now() }) });
      }, 15_000);
      stream.onAbort(() => {
        clearInterval(hb);
        unsub();
      });
      await new Promise(() => {});
    });
  });

  // --- Providers & Plugins ---
  const sanitizeProbeError = (raw: string): string => {
    const collapsed = raw.replace(/\s+/g, ' ').trim();
    const redacted = collapsed
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/(sk-|gsk_|AIza|xai-)[A-Za-z0-9._-]{8,}/g, '$1[REDACTED]');
    return redacted.length > 220 ? `${redacted.slice(0, 217)}...` : redacted;
  };

  const buildProviderModelsMatrix = (providerId: string) => {
    const mod = runtime.registry.get(providerId);
    if (!mod) return null;
    const pid = mod.manifest.id;
    const conns = runtime.repos.listConnections(pid);
    const activeConns = conns.filter((x) => x.enabled);
    const discovered = runtime.repos.listProviderModels(pid);
    const healthRows = runtime.repos.listConnectionModelHealth(pid);
    const healthByKey = new Map(healthRows.map((h) => [`${h.connectionId}::${h.modelId}`, h]));

    const modelMap = new Map<
      string,
      { id: string; name: string; source: 'static' | 'fetched'; contextWindow: number | null; free: boolean }
    >();
    for (const m of mod.staticModels) {
      modelMap.set(m.id, {
        id: m.id,
        name: m.name || m.id,
        source: 'static',
        contextWindow: m.contextWindow ?? null,
        free: Boolean(m.free),
      });
    }
    for (const pm of discovered) {
      const prev = modelMap.get(pm.modelId);
      if (prev) {
        modelMap.set(pm.modelId, {
          ...prev,
          contextWindow: pm.contextWindow ?? prev.contextWindow,
          source: 'fetched',
        });
      } else {
        modelMap.set(pm.modelId, {
          id: pm.modelId,
          name: pm.displayName || pm.modelId,
          source: 'fetched',
          contextWindow: pm.contextWindow,
          free: mod.manifest.tier === 'free',
        });
      }
    }
    for (const h of healthRows) {
      if (!modelMap.has(h.modelId)) {
        modelMap.set(h.modelId, {
          id: h.modelId,
          name: h.modelId,
          source: 'fetched',
          contextWindow: null,
          free: mod.manifest.tier === 'free',
        });
      }
    }

    const models = Array.from(modelMap.values()).map((m) => {
      let aliveCount = 0;
      let deadCount = 0;
      let degradedCount = 0;
      let untestedCount = 0;
      let fastestLatencyMs: number | null = null;

      const accounts = conns.map((conn) => {
        const h = healthByKey.get(`${conn.id}::${m.id}`);
        const status = h?.status ?? 'untested';
        const disabled = Boolean(h?.disabled);
        const latencyMs = h?.latencyMs ?? null;
        if (conn.enabled) {
          if (disabled || status === 'dead') {
            deadCount += 1;
          } else if (status === 'alive') {
            aliveCount += 1;
            if (latencyMs != null && (fastestLatencyMs == null || latencyMs < fastestLatencyMs)) {
              fastestLatencyMs = latencyMs;
            }
          } else if (status === 'degraded') {
            degradedCount += 1;
          } else {
            untestedCount += 1;
          }
        }
        return {
          connectionId: conn.id,
          label: conn.label,
          priority: conn.priority,
          enabled: conn.enabled,
          status,
          disabled,
          latencyMs,
          errorClass: h?.errorClass ?? null,
          lastError: h?.lastError ?? null,
          checkedAt: h?.checkedAt ?? null,
        };
      });

      const activeTotal = activeConns.length;
      let aggregate: 'alive' | 'partial' | 'dead' | 'untested' = 'untested';
      if (activeTotal > 0) {
        if (aliveCount === activeTotal) {
          aggregate = 'alive';
        } else if (deadCount === activeTotal) {
          aggregate = 'dead';
        } else if (degradedCount > 0 || (aliveCount > 0 && deadCount > 0) || (deadCount > 0 && untestedCount > 0)) {
          aggregate = 'partial';
        } else if (aliveCount > 0) {
          aggregate = 'alive';
        } else {
          aggregate = 'untested';
        }
      }

      return {
        ...m,
        aggregate,
        aliveCount,
        issueCount: deadCount + degradedCount,
        deadCount,
        degradedCount,
        untestedCount,
        activeAccountCount: activeTotal,
        fastestLatencyMs,
        accounts,
      };
    });

    return {
      providerId: pid,
      providerName: mod.manifest.name,
      canFetchModels: Boolean(mod.fetchModels),
      canProbeChat: Boolean(mod.chat),
      accounts: conns.map((x) => ({
        id: x.id,
        label: x.label,
        priority: x.priority,
        enabled: x.enabled,
        status: x.status,
      })),
      models,
    };
  };

  app.get('/api/admin/providers', (c) => {
    const includeHidden = c.req.query('includeHidden') === '1' || c.req.query('includeHidden') === 'true';
    const hiddenSet = runtime.getHiddenProviderIds();
    const conns = runtime.repos.listConnections();
    const discoveredRows = runtime.repos.listProviderModels();
    const healthRows = runtime.repos.listConnectionModelHealth();
    const discoveredByProvider = new Map<string, Map<string, { id: string; name?: string }>>();
    for (const pm of discoveredRows) {
      const map = discoveredByProvider.get(pm.providerId) ?? new Map<string, { id: string; name?: string }>();
      map.set(pm.modelId, { id: pm.modelId, name: pm.displayName || undefined });
      discoveredByProvider.set(pm.providerId, map);
    }
    const activeConnIds = new Set(conns.filter((x) => x.enabled).map((x) => x.id));
    const issueModelsByProvider = new Map<string, Set<string>>();
    for (const h of healthRows) {
      if (!activeConnIds.has(h.connectionId)) continue;
      if (h.disabled || h.status === 'dead' || h.status === 'degraded') {
        const set = issueModelsByProvider.get(h.providerId) ?? new Set<string>();
        set.add(h.modelId);
        issueModelsByProvider.set(h.providerId, set);
      }
    }
    let hiddenCount = 0;
    const list = runtime.registry
      .list()
      .filter((entry) => {
        const isHidden = hiddenSet.has(entry.module.manifest.id);
        if (isHidden) hiddenCount += 1;
        return includeHidden || !isHidden;
      })
      .map((entry) => {
        const pid = entry.module.manifest.id;
        const discoveredMap = discoveredByProvider.get(pid);
        const mergedIds = new Set<string>(entry.module.staticModels.map((m) => m.id));
        for (const mid of discoveredMap?.keys() ?? []) mergedIds.add(mid);
        const discoveredModels = discoveredMap ? Array.from(discoveredMap.values()) : [];
        return {
          manifest: entry.module.manifest,
          source: entry.module.source ?? 'builtin',
          hidden: hiddenSet.has(pid),
          staticModels: entry.module.staticModels,
          discoveredModels,
          discoveredModelsCount: mergedIds.size,
          modelIssuesCount: issueModelsByProvider.get(pid)?.size ?? 0,
          loadedAt: entry.loadedAt,
          accountsCount: conns.filter((x) => x.providerId === pid).length,
          hasOAuth: Boolean(entry.module.oauth?.startPoll),
          hasQuotaSync: Boolean(entry.module.fetchQuota),
          canFetchModels: Boolean(entry.module.fetchModels),
        };
      });
    return c.json({ providers: list, hiddenCount, errors: runtime.registry.getErrors() });
  });

  const BulkHideProvidersSchema = z.object({
    ids: z.array(z.string().min(1)).min(1).max(200),
  });

  app.post('/api/admin/providers/bulk-hide', async (c) => {
    const parsed = BulkHideProvidersSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Invalid provider ids payload', issues: parsed.error.issues }, 400);
    }

    const removed: string[] = [];
    const skippedWithAccounts: string[] = [];
    const toHide: string[] = [];

    for (const rawId of parsed.data.ids) {
      const entry = runtime.registry.getEntry(rawId);
      if (!entry) continue;
      const pid = entry.module.manifest.id;
      const conns = runtime.repos.listConnections(pid);
      if (conns.length > 0) {
        skippedWithAccounts.push(pid);
        continue;
      }
      const isCustomPlugin = entry.module.source !== 'builtin' && Boolean(entry.sourcePath);
      if (isCustomPlugin && entry.sourcePath && ensurePathInsideDir(runtime.pluginsDir, entry.sourcePath)) {
        if (fs.existsSync(entry.sourcePath)) {
          fs.unlinkSync(entry.sourcePath);
        }
        runtime.registry.unregister(pid);
      } else {
        toHide.push(pid);
      }
      runtime.repos.deleteProviderData(pid, { deleteConnections: false });
      removed.push(pid);
    }

    if (toHide.length > 0) {
      runtime.hideProviders(toHide);
    }

    if (removed.length > 0) {
      const actor = c.get('authActor');
      runtime.repos.recordAuditLog({
        actorType: actor?.type ?? 'system',
        actorId: actor?.id,
        actorLabel: actor?.label,
        action: 'provider.bulk_remove',
        target: `${removed.length} providers`,
        ip: c.get('clientIp'),
        detail: { removed, skippedWithAccounts },
      });
    }

    return c.json({
      ok: true,
      removed,
      skippedWithAccounts,
      hiddenCount: runtime.getHiddenProviderIds().size,
    });
  });

  app.post('/api/admin/providers/restore-all', (c) => {
    runtime.restoreProviders();
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'provider.restore_all',
      target: 'all',
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true, hiddenCount: 0 });
  });

  app.post('/api/admin/providers/:id/restore', (c) => {
    const rawId = c.req.param('id');
    const entry = runtime.registry.getEntry(rawId);
    const pid = entry?.module.manifest.id ?? rawId;
    const remaining = runtime.restoreProviders([pid]);
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'provider.restore',
      target: pid,
      ip: c.get('clientIp'),
    });
    return c.json({ ok: true, id: pid, hiddenCount: remaining.length });
  });

  app.delete('/api/admin/providers/:id', (c) => {
    const rawId = c.req.param('id');
    const entry = runtime.registry.getEntry(rawId);
    if (!entry) return c.json({ error: 'Provider not found' }, 404);
    const pid = entry.module.manifest.id;
    const cascade = c.req.query('cascade') === '1' || c.req.query('cascade') === 'true';

    const conns = runtime.repos.listConnections(pid);
    const affectedCombos = runtime.repos
      .listCombos()
      .filter((combo) =>
        combo.steps.some((step) => {
          const slash = step.target.indexOf('/');
          const stepProvider = slash > 0 ? step.target.slice(0, slash) : step.target;
          return stepProvider === pid || runtime.registry.resolveId(stepProvider) === pid;
        })
      )
      .map((combo) => combo.name);
    const affectedEndpoints = runtime.repos
      .listEndpoints()
      .filter(
        (ep) =>
          ep.defaultModel.startsWith(`${pid}/`) ||
          ep.allowedModels.some((m) => m.startsWith(`${pid}/`))
      )
      .map((ep) => ep.slug);

    if (conns.length > 0 && !cascade) {
      return c.json(
        {
          error: `${entry.module.manifest.name} has ${conns.length} connected ${conns.length === 1 ? 'account' : 'accounts'}`,
          code: 'PROVIDER_HAS_CONNECTIONS',
          impact: {
            accountsCount: conns.length,
            affectedCombos,
            affectedEndpoints,
          },
        },
        409
      );
    }

    const isCustomPlugin = entry.module.source !== 'builtin' && Boolean(entry.sourcePath);
    if (isCustomPlugin) {
      if (entry.sourcePath && ensurePathInsideDir(runtime.pluginsDir, entry.sourcePath)) {
        if (fs.existsSync(entry.sourcePath)) {
          fs.unlinkSync(entry.sourcePath);
        }
      }
      runtime.registry.unregister(pid);
      runtime.restoreProviders([pid]);
    } else {
      runtime.hideProviders([pid]);
    }

    const cleaned = runtime.repos.deleteProviderData(pid, { deleteConnections: cascade });
    if (cleaned.deletedConnections > 0 || cleaned.deletedBudgets > 0) {
      runtime.syncBudgetsFromDb();
    }

    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: isCustomPlugin ? 'provider.delete' : 'provider.hide',
      target: pid,
      ip: c.get('clientIp'),
      detail: {
        cascade,
        deletedConnections: cleaned.deletedConnections,
        deletedBudgets: cleaned.deletedBudgets,
      },
    });

    return c.json({
      ok: true,
      id: pid,
      action: isCustomPlugin ? 'deleted' : 'hidden',
      deletedConnections: cleaned.deletedConnections,
      deletedBudgets: cleaned.deletedBudgets,
      hiddenCount: runtime.getHiddenProviderIds().size,
    });
  });

  app.get('/api/admin/providers/:id/models', (c) => {
    const matrix = buildProviderModelsMatrix(c.req.param('id'));
    if (!matrix) return c.json({ error: 'Provider not found' }, 404);
    return c.json(matrix);
  });

  app.post('/api/admin/providers/:id/models/fetch', async (c) => {
    const mod = runtime.registry.get(c.req.param('id'));
    if (!mod) return c.json({ error: 'Provider not found' }, 404);
    if (!mod.fetchModels) {
      return c.json({ error: `${mod.manifest.name} does not support remote model discovery` }, 400);
    }
    const pid = mod.manifest.id;
    const conns = runtime.repos.listConnections(pid).filter((x) => x.enabled);
    const allowsNoAuth = mod.manifest.authModes.includes('none');
    if (conns.length === 0 && !allowsNoAuth) {
      return c.json({ error: `Connect at least one ${mod.manifest.name} account before fetching models` }, 400);
    }

    const fetchedMap = new Map<string, { id: string; name?: string; contextWindow?: number }>();
    const accountErrors: Array<{ connectionId: string; label: string; error: string }> = [];

    const targets =
      conns.length > 0
        ? conns
        : [
            {
              id: 'anon',
              providerId: pid,
              label: mod.manifest.name,
              credential: {},
              settings: {},
            },
          ];

    await Promise.all(
      targets.map(async (conn) => {
        try {
          const list = await mod.fetchModels!({
            connectionId: conn.id,
            providerId: pid,
            credential: conn.credential,
            settings: conn.settings,
            fetch: conns.length > 0 ? runtime.getFetchForConnection(conn as typeof conns[number]) : fetch,
            signal: AbortSignal.timeout(15_000),
          });
          for (const item of list) {
            if (!item.id?.trim()) continue;
            if (!fetchedMap.has(item.id)) {
              fetchedMap.set(item.id, { id: item.id, name: item.name, contextWindow: item.contextWindow });
            }
          }
        } catch (err) {
          accountErrors.push({
            connectionId: conn.id,
            label: conn.label,
            error: sanitizeProbeError(err instanceof Error ? err.message : String(err)),
          });
        }
      })
    );

    const fetchedList = Array.from(fetchedMap.values());
    if (fetchedList.length > 0) {
      runtime.repos.upsertProviderModels(pid, fetchedList, 'fetched');
    }

    const matrix = buildProviderModelsMatrix(pid)!;
    return c.json({
      ok: fetchedList.length > 0 || accountErrors.length === 0,
      fetchedCount: fetchedList.length,
      totalCount: matrix.models.length,
      accountErrors,
      matrix,
    });
  });

  const CheckModelsSchema = z.object({
    modelId: z.string().min(1).optional(),
    connectionId: z.string().min(1).optional(),
    timeoutMs: z.number().int().min(3_000).max(45_000).optional(),
  });

  app.post('/api/admin/providers/:id/models/check', async (c) => {
    const mod = runtime.registry.get(c.req.param('id'));
    if (!mod) return c.json({ error: 'Provider not found' }, 404);
    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = CheckModelsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ error: 'Invalid model check payload', issues: parsed.error.issues }, 400);
    }

    const pid = mod.manifest.id;
    const allConns = runtime.repos.listConnections(pid);
    const targetConns = parsed.data.connectionId
      ? allConns.filter((x) => x.id === parsed.data.connectionId)
      : allConns.filter((x) => x.enabled);

    if (targetConns.length === 0) {
      return c.json({ error: 'No active accounts connected for this provider' }, 400);
    }

    const initialMatrix = buildProviderModelsMatrix(pid)!;
    const modelIds = parsed.data.modelId
      ? [parsed.data.modelId]
      : initialMatrix.models.map((m) => m.id);

    if (modelIds.length === 0) {
      return c.json({ error: 'No models available to check. Fetch models first.' }, 400);
    }

    const timeoutMs = parsed.data.timeoutMs ?? 20_000;
    const isHardModelFailure = (errorClass?: string, status?: number, message?: string): boolean => {
      if (status === 404 || status === 403 || status === 401 || status === 410) return true;
      if (errorClass === 'auth_invalid' || errorClass === 'account_restricted') return true;
      if (errorClass === 'bad_request') {
        const lower = (message ?? '').toLowerCase();
        if (
          lower.includes('model') ||
          lower.includes('not found') ||
          lower.includes('does not exist') ||
          lower.includes('unsupported') ||
          lower.includes('not available') ||
          lower.includes('permission') ||
          lower.includes('access')
        ) {
          return true;
        }
      }
      return false;
    };

    const probeOne = async (conn: (typeof targetConns)[number], modelId: string) => {
      const t0 = Date.now();
      try {
        const stream = mod.chat(
          {
            model: modelId,
            messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
            maxOutputTokens: 16,
            stream: false,
            metadata: { requestId: `probe_${crypto.randomBytes(4).toString('hex')}` },
          },
          {
            connectionId: conn.id,
            providerId: pid,
            credential: conn.credential,
            settings: conn.settings,
            fetch: runtime.getFetchForConnection(conn),
            signal: AbortSignal.timeout(timeoutMs),
          }
        );

        let sawSuccess = false;
        let errEvent: Extract<IREvent, { type: 'error' }> | null = null;
        for await (const ev of stream) {
          if (ev.type === 'error') {
            errEvent = ev;
            break;
          }
          if (
            ev.type === 'start' ||
            ev.type === 'text.delta' ||
            ev.type === 'reasoning.delta' ||
            ev.type === 'tool.start' ||
            ev.type === 'finish'
          ) {
            sawSuccess = true;
          }
        }

        const latencyMs = Date.now() - t0;
        if (errEvent) {
          const cleanErr = sanitizeProbeError(errEvent.message || `HTTP ${errEvent.status ?? 500}`);
          const hard = isHardModelFailure(errEvent.errorClass, errEvent.status, errEvent.message);
          return runtime.repos.upsertConnectionModelHealth({
            connectionId: conn.id,
            providerId: pid,
            modelId,
            status: hard ? 'dead' : 'degraded',
            disabled: hard,
            latencyMs,
            errorClass: errEvent.errorClass,
            lastError: cleanErr,
          });
        }

        if (sawSuccess) {
          return runtime.repos.upsertConnectionModelHealth({
            connectionId: conn.id,
            providerId: pid,
            modelId,
            status: 'alive',
            disabled: false,
            latencyMs,
            errorClass: null,
            lastError: null,
          });
        }

        return runtime.repos.upsertConnectionModelHealth({
          connectionId: conn.id,
          providerId: pid,
          modelId,
          status: 'degraded',
          disabled: false,
          latencyMs,
          errorClass: 'unknown',
          lastError: 'Empty response from upstream',
        });
      } catch (err) {
        const latencyMs = Date.now() - t0;
        const msg = sanitizeProbeError(err instanceof Error ? err.message : String(err));
        const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
        return runtime.repos.upsertConnectionModelHealth({
          connectionId: conn.id,
          providerId: pid,
          modelId,
          status: 'degraded',
          disabled: false,
          latencyMs,
          errorClass: isTimeout ? 'timeout' : 'network',
          lastError: msg,
        });
      }
    };

    // Bounded concurrency worker pool so Check All never floods rate limits
    const tasks: Array<() => Promise<unknown>> = [];
    for (const modelId of modelIds) {
      for (const conn of targetConns) {
        tasks.push(() => probeOne(conn, modelId));
      }
    }
    const results: unknown[] = [];
    const concurrency = 4;
    let cursor = 0;
    await Promise.all(
      Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
        while (cursor < tasks.length) {
          const idx = cursor++;
          const fn = tasks[idx];
          if (fn) results.push(await fn());
        }
      })
    );

    const matrix = buildProviderModelsMatrix(pid)!;
    return c.json({ ok: true, checked: results.length, matrix });
  });

  const ToggleConnectionModelSchema = z.object({
    modelId: z.string().min(1),
    disabled: z.boolean(),
  });

  app.patch('/api/admin/connections/:id/models', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Connection not found' }, 404);
    const parsed = ToggleConnectionModelSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: 'Invalid payload', issues: parsed.error.issues }, 400);
    }
    const record = runtime.repos.setConnectionModelDisabled(
      conn.id,
      conn.providerId,
      parsed.data.modelId,
      parsed.data.disabled
    );
    const matrix = buildProviderModelsMatrix(conn.providerId);
    return c.json({ ok: true, record, matrix });
  });

  app.post('/api/admin/plugins/yaml', async (c) => {
    const { yaml } = (await c.req.json().catch(() => ({}))) as { yaml?: string };
    if (!yaml || typeof yaml !== 'string') {
      return c.json({ ok: false, error: 'YAML content is required' }, 400);
    }
    try {
      const mod = compileYamlProvider(yaml);
      if (!validatePluginId(mod.manifest.id)) {
        return c.json({ ok: false, error: `Invalid plugin id "${mod.manifest.id}"` }, 400);
      }
      const secCfg = runtime.getSecurityConfig();
      const baseUrlField = mod.manifest.authFields.find((f) => f.name === 'baseUrl');
      if (typeof baseUrlField?.default === 'string' && baseUrlField.default.trim()) {
        const allowPrivate = secCfg.allowPrivateUrls || mod.manifest.tier === 'selfhosted';
        const urlCheck = await validateExternalUrl(baseUrlField.default, { allowPrivate });
        if (!urlCheck.ok) {
          return c.json({ ok: false, error: `Plugin baseUrl rejected: ${urlCheck.error}` }, 400);
        }
      }
      fs.mkdirSync(runtime.pluginsDir, { recursive: true });
      const filePath = path.join(runtime.pluginsDir, `${mod.manifest.id}.provider.yaml`);
      if (!ensurePathInsideDir(runtime.pluginsDir, filePath)) {
        return c.json({ ok: false, error: 'Invalid plugin target path' }, 400);
      }
      fs.writeFileSync(filePath, yaml, 'utf8');
      runtime.registry.register(mod, filePath);
      runtime.restoreProviders([mod.manifest.id]);
      const actor = c.get('authActor');
      runtime.repos.recordAuditLog({
        actorType: actor?.type ?? 'system',
        actorId: actor?.id,
        actorLabel: actor?.label,
        action: 'plugin.yaml.write',
        target: mod.manifest.id,
        ip: c.get('clientIp'),
      });
      return c.json({ ok: true, id: mod.manifest.id, name: mod.manifest.name, filePath });
    } catch (e) {
      return c.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 400);
    }
  });

  app.post('/api/admin/plugins/reload', async (c) => {
    const result = await runtime.registry.loadDirectory(runtime.pluginsDir);
    return c.json(result);
  });

  // --- Connections / Multi-Account ---
  app.get('/api/admin/connections', (c) => {
    const list = runtime.repos.listConnections().map((conn) => {
      const proxies = extractProxyListFromCredential(conn.credential);
      return {
        ...conn,
        proxyMasked: proxies.length > 0 ? maskProxyUrl(proxies[0]!) : null,
        proxyPoolCount: proxies.length,
        credential: Object.fromEntries(
          Object.entries(conn.credential).map(([k, v]) => {
            if (k === 'proxyUrl' && typeof v === 'string') return [k, maskProxyUrl(v)];
            if (k === 'proxyPool' && Array.isArray(v)) {
              return [k, v.map((item) => (typeof item === 'string' ? maskProxyUrl(item) : '••••'))];
            }
            if (k.toLowerCase().includes('key') || k.toLowerCase().includes('token') || k.toLowerCase().includes('pass')) {
              return [k, typeof v === 'string' && v.length > 8 ? `${v.slice(0, 4)}••••${v.slice(-4)}` : '••••'];
            }
            return [k, v];
          })
        ),
      };
    });
    return c.json({ connections: list });
  });

  app.post('/api/admin/connections', async (c) => {
    const body = (await c.req.json()) as {
      providerId: string;
      label: string;
      priority?: number;
      credential: Record<string, unknown>;
      settings?: Record<string, unknown>;
    };
    const mod = runtime.registry.get(body.providerId);
    if (!mod) return c.json({ error: `Unknown provider: ${body.providerId}` }, 400);
    const customBaseUrl = typeof body.credential?.baseUrl === 'string' ? body.credential.baseUrl.trim() : '';
    if (customBaseUrl) {
      const secCfg = runtime.getSecurityConfig();
      const allowPrivate = secCfg.allowPrivateUrls || mod.manifest.tier === 'selfhosted';
      const check = await validateExternalUrl(customBaseUrl, { allowPrivate });
      if (!check.ok) return c.json({ error: `Connection baseUrl rejected: ${check.error}` }, 400);
    }
    const created = runtime.repos.createConnection({
      providerId: mod.manifest.id,
      label: body.label,
      priority: body.priority,
      credential: body.credential,
      settings: body.settings,
    });
    runtime.syncBudgetsFromDb();
    return c.json({ connection: { ...created, credential: { masked: true } } }, 201);
  });

  app.patch('/api/admin/connections/:id', async (c) => {
    const body = (await c.req.json()) as Record<string, unknown>;
    const updated = runtime.repos.updateConnection(c.req.param('id'), body);
    if (!updated) return c.json({ error: 'Not found' }, 404);
    runtime.syncBudgetsFromDb();
    return c.json({ ok: true, id: updated.id });
  });

  app.delete('/api/admin/connections/:id', (c) => {
    const ok = runtime.repos.deleteConnection(c.req.param('id'));
    runtime.syncBudgetsFromDb();
    return c.json({ ok });
  });

  app.post('/api/admin/connections/:id/test', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Not found' }, 404);
    const mod = runtime.registry.get(conn.providerId);
    if (!mod?.healthCheck) return c.json({ ok: true, latencyMs: 0, message: 'No healthCheck implemented' });
    const res = await mod.healthCheck({
      connectionId: conn.id,
      providerId: conn.providerId,
      credential: conn.credential,
      settings: conn.settings,
      fetch: runtime.getFetchForConnection(conn),
    });
    runtime.repos.updateConnection(conn.id, {
      status: res.ok ? 'healthy' : 'degraded',
      lastError: res.ok ? null : res.message ?? 'Health check failed',
    });
    return c.json(res);
  });

  app.patch('/api/admin/connections/:id/proxy', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Connection not found' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { proxyUrls?: string[] | string | null };
    let urls: string[] = [];
    if (typeof body.proxyUrls === 'string') {
      urls = body.proxyUrls
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (Array.isArray(body.proxyUrls)) {
      urls = body.proxyUrls.map((s) => String(s).trim()).filter(Boolean);
    }
    for (const u of urls) {
      try {
        parseProxyUrl(u);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : 'Invalid proxy URL' }, 400);
      }
    }
    const nextCred: Record<string, unknown> = { ...conn.credential };
    delete nextCred.proxyUrl;
    if (urls.length > 0) {
      nextCred.proxyPool = urls;
    } else {
      delete nextCred.proxyPool;
    }
    runtime.repos.updateConnection(conn.id, { credential: nextCred });
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'connection.proxy.update',
      target: conn.label,
      ip: c.get('clientIp'),
      detail: { count: urls.length, primary: urls[0] ? maskProxyUrl(urls[0]) : null },
    });
    return c.json({
      ok: true,
      proxyMasked: urls[0] ? maskProxyUrl(urls[0]) : null,
      proxyPoolCount: urls.length,
    });
  });

  app.post('/api/admin/connections/:id/proxy/test', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Connection not found' }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { proxyUrl?: string };
    const candidate = body.proxyUrl?.trim() || extractProxyListFromCredential(conn.credential)[0];
    if (!candidate) {
      return c.json({ ok: false, error: 'No proxy URL configured on this account' }, 400);
    }
    const result = await testProxyConnectivity(candidate);
    return c.json(result, result.ok ? 200 : 502);
  });

  app.post('/api/admin/connections/:id/sync-quota', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Not found' }, 404);
    const mod = runtime.registry.get(conn.providerId);
    if (!mod?.fetchQuota) return c.json({ snapshots: [] });
    const snaps = await mod.fetchQuota({
      connectionId: conn.id,
      providerId: conn.providerId,
      credential: conn.credential,
      settings: conn.settings,
      fetch: runtime.getFetchForConnection(conn),
    });
    const now = Date.now();
    for (const s of snaps) {
      runtime.repos.upsertQuotaSnapshot({
        connectionId: conn.id,
        windowKey: s.windowKey,
        used: s.used,
        limitVal: s.limitVal,
        unit: s.unit,
        resetAt: s.resetAt,
        inferred: Boolean(s.inferred),
        updatedAt: now,
      });
    }
    return c.json({ snapshots: snaps });
  });

  app.post('/api/admin/connections/:id/usage-sync', async (c) => {
    const conn = runtime.repos.getConnection(c.req.param('id'));
    if (!conn) return c.json({ error: 'Not found' }, 404);
    const schema = z.object({
      usedTokens: z.number().min(0).max(1e12).optional(),
      remainingTokens: z.number().min(0).max(1e12).optional(),
      markExhausted: z.boolean().optional(),
      reset: z.boolean().optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: 'Invalid usage sync payload' }, 400);
    const now = Date.now();
    runtime.setConnectionUsageSync(conn.id, parsed.data, now);
    const windows = runtime.budget.getScopeStatuses(`account:${conn.id}`, now);
    const snapshots = runtime.repos.listQuotaSnapshots(conn.id);
    runtime.eventBus.emit({
      type: 'quota.update',
      ts: now,
      connectionId: conn.id,
      providerId: conn.providerId,
      utilization: Math.min(1, runtime.budget.getMaxUtilization(`account:${conn.id}`, now)),
      isDraining: windows.some((w) => w.isDraining),
    });
    return c.json({ ok: true, windows, snapshots });
  });

  // OAuth start/poll (e.g. WorkBuddy)
  app.post('/api/admin/oauth/:provider/start', async (c) => {
    const mod = runtime.registry.get(c.req.param('provider'));
    if (!mod?.oauth?.startPoll) return c.json({ error: 'OAuth poll not supported for this provider' }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { region?: string };
    const result = await mod.oauth.startPoll({ region: body.region, fetch: runtime.fetchImpl });
    return c.json(result);
  });

  app.post('/api/admin/oauth/:provider/poll', async (c) => {
    const mod = runtime.registry.get(c.req.param('provider'));
    if (!mod?.oauth?.checkPoll) return c.json({ error: 'OAuth poll not supported' }, 400);
    const body = (await c.req.json()) as { pollToken: string; region?: string };
    const result = await mod.oauth.checkPoll({ pollToken: body.pollToken, region: body.region, fetch: runtime.fetchImpl });
    return c.json(result);
  });

  // --- Combos & Dry-Run ---
  app.get('/api/admin/combos', (c) => c.json({ combos: runtime.repos.listCombos() }));
  app.post('/api/admin/combos', async (c) => {
    const schema = z.object({
      id: z.string().optional(),
      name: z.string().trim().min(1, 'Combo name is required'),
      description: z.string().optional(),
      strategy: z.string().optional(),
      stickySession: z.boolean().optional(),
      continuationMode: z.enum(['off', 'text-only', 'full']).optional(),
      steps: z
        .array(
          z.object({
            id: z.string().min(1),
            target: z.string().trim().min(1),
            strategy: z.string().optional(),
            failoverOn: z.array(z.string()).optional(),
          })
        )
        .min(1, 'At least one fallback tier is required'),
      enabled: z.boolean().optional(),
    });
    const parsed = schema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid combo payload' }, 400);
    }
    return c.json({ combo: runtime.repos.upsertCombo(parsed.data) }, 201);
  });
  app.delete('/api/admin/combos/:id', (c) => c.json({ ok: runtime.repos.deleteCombo(c.req.param('id')) }));

  app.post('/api/admin/routes/dry-run', async (c) => {
    const body = (await c.req.json()) as { model: string; sessionId?: string };
    const plan = runtime.planner.buildPlan({
      requestedModel: body.model,
      connections: runtime.repos.listConnections(),
      combos: runtime.repos.listCombos(),
      registry: runtime.registry,
      budget: runtime.budget,
      breakers: runtime.breakers,
      sessionId: body.sessionId,
    });
    return c.json({
      continuationMode: plan.continuationMode,
      candidates: plan.candidates.map((x) => ({
        connectionId: x.connection.id,
        label: x.connection.label,
        providerId: x.providerId,
        model: x.model,
        stepIndex: x.stepIndex,
      })),
      skipped: plan.skipped,
    });
  });

  // --- Endpoints & CLI Tool Snippets ---
  app.get('/api/admin/endpoints', (c) => c.json({ endpoints: runtime.repos.listEndpoints() }));
  app.post('/api/admin/endpoints', async (c) => {
    const body = (await c.req.json()) as Parameters<typeof runtime.repos.upsertEndpoint>[0];
    return c.json({ endpoint: runtime.repos.upsertEndpoint(body) }, 201);
  });
  app.delete('/api/admin/endpoints/:id', (c) => c.json({ ok: runtime.repos.deleteEndpoint(c.req.param('id')) }));

  app.get('/api/admin/endpoints/:slug/snippets', (c) => {
    const slug = c.req.param('slug');
    const ep = runtime.repos.getEndpointBySlug(slug);
    const localOrigin = new URL(c.req.url).origin;
    const tunnelInfo = runtime.tunnel.getActiveInfo();
    const useTunnel = c.req.query('target') === 'tunnel' && Boolean(tunnelInfo.publicUrl);
    const activeOrigin = useTunnel && tunnelInfo.publicUrl ? tunnelInfo.publicUrl.replace(/\/+$/, '') : localOrigin;
    const base = slug === 'default' ? activeOrigin : `${activeOrigin}/e/${slug}`;
    const localBase = slug === 'default' ? localOrigin : `${localOrigin}/e/${slug}`;
    const tunnelBase = tunnelInfo.publicUrl
      ? slug === 'default'
        ? tunnelInfo.publicUrl.replace(/\/+$/, '')
        : `${tunnelInfo.publicUrl.replace(/\/+$/, '')}/e/${slug}`
      : null;
    const model = ep?.defaultModel || 'combo/coding-max';
    const key = '<YOUR_OMNI_API_KEY>';
    return c.json({
      baseUrl: `${base}/v1`,
      openaiBaseUrl: `${base}/v1`,
      anthropicBaseUrl: base,
      localBaseUrl: `${localBase}/v1`,
      tunnelBaseUrl: tunnelBase ? `${tunnelBase}/v1` : null,
      tunnelPublicUrl: tunnelInfo.publicUrl,
      tunnelMode: tunnelInfo.mode,
      surfaces: ep?.surfaces ?? { openai: true, anthropic: true, responses: false, gemini: false },
      snippets: {
        claudeCode: `export ANTHROPIC_BASE_URL="${base}"\nexport ANTHROPIC_AUTH_TOKEN="${key}"\nexport ANTHROPIC_MODEL="${model}"\nclaude`,
        codex: `export OPENAI_BASE_URL="${base}/v1"\nexport OPENAI_API_KEY="${key}"\ncodex --model ${model}`,
        cursor: `Base URL: ${base}/v1\nAPI Key: ${key}\nModel: ${model}`,
        workbuddy: generateWorkBuddyClientConfig({ baseUrl: base, apiKey: key, model }),
        curl: `curl ${base}/v1/chat/completions \\\n  -H "Authorization: Bearer ${key}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","messages":[{"role":"user","content":"Hello"}],"stream":true}'`,
        anthropicCurl: `curl ${base}/v1/messages \\\n  -H "x-api-key: ${key}" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${model}","max_tokens":1024,"messages":[{"role":"user","content":"Hello"}],"stream":true}'`,
      },
    });
  });

  // --- API Keys ---
  app.get('/api/admin/keys', (c) => c.json({ keys: runtime.repos.listApiKeys() }));
  app.post('/api/admin/keys', async (c) => {
    const parsed = CreateKeySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const created = runtime.repos.createApiKey(parsed.data);
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'apikey.create',
      target: created.record.label,
      ip: c.get('clientIp'),
      detail: { keyPrefix: created.record.keyPrefix, scopes: created.record.scopes, endpointId: created.record.endpointId },
    });
    return c.json(created, 201);
  });
  app.patch('/api/admin/keys/:id', async (c) => {
    const parsed = PatchKeySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues.map((i) => i.message).join('; ') }, 400);
    }
    const updated = runtime.repos.updateApiKey(c.req.param('id'), parsed.data);
    if (!updated) return c.json({ error: 'API key not found' }, 404);
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'apikey.update',
      target: updated.label,
      ip: c.get('clientIp'),
      detail: parsed.data as Record<string, unknown>,
    });
    return c.json({ ok: true, key: updated });
  });
  app.delete('/api/admin/keys/:id', (c) => {
    const id = c.req.param('id');
    const ok = runtime.repos.deleteApiKey(id);
    const actor = c.get('authActor');
    runtime.repos.recordAuditLog({
      actorType: actor?.type ?? 'system',
      actorId: actor?.id,
      actorLabel: actor?.label,
      action: 'apikey.delete',
      target: id,
      ip: c.get('clientIp'),
    });
    return c.json({ ok });
  });

  // --- Budgets ---
  app.get('/api/admin/budgets', (c) => {
    return c.json(buildEnrichedBudgets(Date.now()));
  });

  app.post('/api/admin/budgets', async (c) => {
    const parsed = UpsertBudgetSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid budget payload', details: parsed.error.flatten() }, 400);
    }
    const body = parsed.data;
    const cleanedModels = (body.models ?? []).map((m) => m.trim()).filter(Boolean);
    const saved: BudgetRecord[] = [];

    if (cleanedModels.length > 0 && !body.id) {
      for (const m of cleanedModels) {
        let scopeKind = body.scopeKind;
        let scopeId = body.scopeId;
        if (scopeKind === 'provider_each') {
          const baseProvider = scopeId.split('::')[0] ?? scopeId;
          scopeId = `${baseProvider}::${m}`;
        } else if (scopeKind === 'account' || scopeKind === 'account_model') {
          const baseConn = scopeId.split('::')[0] ?? scopeId;
          scopeKind = 'account_model';
          scopeId = `${baseConn}::${m}`;
        } else if (scopeKind === 'provider' || scopeKind === 'model') {
          const baseProvider = scopeId.split('/')[0] ?? scopeId;
          scopeKind = 'model';
          scopeId = `${baseProvider}/${m}`;
        }
        saved.push(
          runtime.repos.upsertBudget({
            scopeKind,
            scopeId,
            mode: body.mode,
            drainAt: body.drainAt,
            windows: body.windows,
            enabled: body.enabled,
          })
        );
      }
    } else {
      let scopeKind = body.scopeKind;
      let scopeId = body.scopeId;
      const singleModel = cleanedModels[0];
      if (singleModel) {
        if (scopeKind === 'provider_each') {
          scopeId = `${scopeId.split('::')[0] ?? scopeId}::${singleModel}`;
        } else if (scopeKind === 'account' || scopeKind === 'account_model') {
          scopeKind = 'account_model';
          scopeId = `${scopeId.split('::')[0] ?? scopeId}::${singleModel}`;
        } else if (scopeKind === 'provider' || scopeKind === 'model') {
          scopeKind = 'model';
          scopeId = `${scopeId.split('/')[0] ?? scopeId}/${singleModel}`;
        }
      }
      saved.push(
        runtime.repos.upsertBudget({
          id: body.id,
          scopeKind,
          scopeId,
          mode: body.mode,
          drainAt: body.drainAt,
          windows: body.windows,
          enabled: body.enabled,
        })
      );
    }

    runtime.syncBudgetsFromDb();
    return c.json({ budget: saved[0], budgets: saved }, 201);
  });

  app.patch('/api/admin/budgets/:id', async (c) => {
    const parsed = PatchBudgetSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid budget patch', details: parsed.error.flatten() }, 400);
    }
    const updated = runtime.repos.patchBudget(c.req.param('id'), parsed.data);
    if (!updated) return c.json({ error: 'Budget not found' }, 404);
    runtime.syncBudgetsFromDb();
    return c.json({ budget: updated });
  });

  app.post('/api/admin/budgets/:id/reset', (c) => {
    const ok = runtime.resetBudgetScope(c.req.param('id'));
    if (!ok) return c.json({ error: 'Budget not found' }, 404);
    return c.json({ ok: true, ...buildEnrichedBudgets(Date.now()) });
  });

  app.post('/api/admin/budgets/freeze', async (c) => {
    const parsed = FreezeSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid freeze payload' }, 400);
    }
    runtime.setGlobalFrozen(parsed.data.frozen);
    return c.json({ ok: true, frozen: parsed.data.frozen });
  });

  app.delete('/api/admin/budgets/:id', (c) => {
    const ok = runtime.repos.deleteBudget(c.req.param('id'));
    runtime.syncBudgetsFromDb();
    return c.json({ ok });
  });

  // --- Logs ---
  app.get('/api/admin/logs', (c) => {
    const limit = Math.min(500, Number(c.req.query('limit') ?? 100));
    return c.json({ logs: runtime.repos.listRequestLogs(limit) });
  });

  // --- Static Dashboard Serving (Single-Port Production) ---
  const distDir = opts.dashboardDistDir;
  if (distDir && fs.existsSync(distDir)) {
    const MIME: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'application/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.json': 'application/json',
      '.woff2': 'font/woff2',
    };
    app.get('*', (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath);
      const data = fs.readFileSync(filePath);
      const headers: Record<string, string> = {
        'Content-Type': MIME[ext] ?? 'application/octet-stream',
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] =
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
      }
      return new Response(data, { headers });
    });
  }

  return app;
}
