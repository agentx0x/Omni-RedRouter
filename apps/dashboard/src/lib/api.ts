import { useEffect, useState } from 'react';

export type RatePacingMode = 'smooth' | 'burst';
export type RateOverflowAction = 'failover_then_queue' | 'queue' | 'reject';

export interface BudgetWindowSpec {
  id: string;
  kind: 'rate' | 'rolling' | 'calendar' | 'concurrency';
  unit: 'tokens' | 'requests' | 'usd' | 'concurrent';
  limit: number;
  periodSeconds?: number;
  calendarPeriod?: 'day' | 'week' | 'month';
  resetTimeUtc?: string;
  pacing?: RatePacingMode;
  minIntervalMs?: number;
  overflow?: RateOverflowAction;
  maxQueueWaitMs?: number;
  maxQueueDepth?: number;
}

export interface BudgetWindowStatus {
  scopeKey: string;
  windowId: string;
  kind: string;
  unit: string;
  mode: 'hard' | 'soft';
  used: number;
  reserved: number;
  remaining: number;
  limit: number;
  utilization: number;
  resetAt: number | null;
  isDraining: boolean;
  isCapped: boolean;
  projectedExhaustionAt?: number | null;
  pacing?: RatePacingMode;
  overflow?: RateOverflowAction;
  minIntervalMs?: number;
  maxQueueWaitMs?: number;
  queuedCount?: number;
  nextSlotInMs?: number;
}

export interface BudgetAccountBreakdownItem {
  connectionId: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: string;
  state: 'active' | 'draining' | 'capped' | 'standby' | 'disabled';
  maxUtilization: number;
  windows: BudgetWindowStatus[];
}

export interface EnrichedBudgetItem {
  id: string;
  scopeKind: string;
  scopeId: string;
  mode: 'hard' | 'soft';
  drainAt: number;
  enabled: boolean;
  windows: BudgetWindowSpec[];
  statuses: BudgetWindowStatus[];
  display?: {
    title: string;
    subtitle: string;
    providerId?: string;
    providerName?: string;
    providerColor?: string;
    connectionId?: string;
    accountLabel?: string;
    modelId?: string;
    scopeBadge: string;
  };
  accountBreakdown?: BudgetAccountBreakdownItem[];
  allCapped?: boolean;
}

export interface DefaultGuardItem {
  id: string;
  connectionId: string;
  providerId: string;
  providerName: string;
  providerColor?: string;
  accountLabel: string;
  windows: BudgetWindowSpec[];
  statuses: BudgetWindowStatus[];
}

export interface BudgetsResponse {
  budgets: EnrichedBudgetItem[];
  defaultGuards: DefaultGuardItem[];
  globalFreeze: boolean;
  totalQueued?: number;
}

export interface OverviewData {
  stats: {
    requests: number;
    errors: number;
    failovers: number;
    inputTokens: number;
    outputTokens: number;
    savedTokens: number;
    costUsd: number;
    estimatedListUsd: number;
    avgTtftMs: number;
  };
  byProvider: Array<{ providerId: string; requests: number; tokens: number; costUsd: number; estimatedListUsd: number }>;
  series: Array<{ minuteTs: number; requests: number; tokens: number; failovers: number }>;
  connections: Array<{
    id: string;
    providerId: string;
    label: string;
    priority: number;
    enabled: boolean;
    status: string;
    lastError: string | null;
    utilization: number;
    isDraining: boolean;
    inferred?: boolean;
    projectedExhaustionAt?: number | null;
    proxyMasked?: string | null;
    proxyPoolCount?: number;
    queuedCount?: number;
    windows: Array<{
      windowId: string;
      kind: string;
      unit: string;
      used: number;
      reserved: number;
      remaining?: number;
      limit: number;
      utilization: number;
      resetAt: number | null;
      isDraining: boolean;
      isCapped?: boolean;
      inferred?: boolean;
      manualOffset?: boolean;
      exhaustedReason?: string;
      projectedExhaustionAt?: number | null;
      pacing?: RatePacingMode;
      overflow?: RateOverflowAction;
      minIntervalMs?: number;
      maxQueueWaitMs?: number;
      queuedCount?: number;
      nextSlotInMs?: number;
    }>;
    snapshots?: Array<{
      windowKey: string;
      used: number;
      limitVal: number;
      unit: string;
      resetAt: number | null;
      inferred: boolean;
      updatedAt: number;
    }>;
  }>;
  budgets: EnrichedBudgetItem[];
  globalFreeze?: boolean;
  openBreakers: Array<{ key: string; state: { lastErrorClass?: string; openUntil: number } }>;
  recentLogs: Array<{
    id: string;
    ts: number;
    requestedModel: string;
    servedProvider: string | null;
    servedModel: string | null;
    inputTokens: number;
    outputTokens: number;
    savedTokens: number;
    ttftMs: number | null;
    totalMs: number;
    status: 'ok' | 'failover_ok' | 'error';
    errorClass: string | null;
    attempts: Array<{
      ord: number;
      connectionId: string;
      providerId: string;
      model: string;
      status: 'ok' | 'error';
      errorClass?: string;
      errorMessage?: string;
      ttftMs?: number;
      durationMs: number;
      continuation?: boolean;
    }>;
  }>;
  system: {
    version?: string;
    uptimeSec: number;
    memoryRssMb: number;
    providersCount: number;
    combosCount: number;
    endpointsCount: number;
    queuedTotal?: number;
  };
}

export interface ProviderItem {
  manifest: {
    id: string;
    name: string;
    aliases?: string[];
    description?: string;
    tier: string;
    category: string;
    color?: string;
    website?: string;
    signupUrl?: string;
    capabilities: string[];
    authModes: string[];
    authFields: Array<{
      name: string;
      label: string;
      type: string;
      required?: boolean;
      default?: string | number | boolean;
      placeholder?: string;
      description?: string;
      options?: Array<{ label: string; value: string }>;
    }>;
  };
  source: string;
  hidden?: boolean;
  staticModels: Array<{ id: string; name?: string; free?: boolean }>;
  discoveredModels?: Array<{ id: string; name?: string }>;
  discoveredModelsCount?: number;
  modelIssuesCount?: number;
  accountsCount: number;
  hasOAuth: boolean;
  hasQuotaSync: boolean;
  canFetchModels?: boolean;
}

export interface ProviderModelAccountStatus {
  connectionId: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: 'alive' | 'dead' | 'degraded' | 'untested';
  disabled: boolean;
  latencyMs: number | null;
  errorClass: string | null;
  lastError: string | null;
  checkedAt: number | null;
}

export interface ProviderModelMatrixRow {
  id: string;
  name: string;
  source: 'static' | 'fetched';
  contextWindow: number | null;
  free: boolean;
  aggregate: 'alive' | 'partial' | 'dead' | 'untested';
  aliveCount: number;
  issueCount: number;
  deadCount: number;
  degradedCount: number;
  untestedCount: number;
  activeAccountCount: number;
  fastestLatencyMs: number | null;
  accounts: ProviderModelAccountStatus[];
}

export interface ProviderModelsMatrixResponse {
  providerId: string;
  providerName: string;
  canFetchModels: boolean;
  canProbeChat: boolean;
  accounts: Array<{
    id: string;
    label: string;
    priority: number;
    enabled: boolean;
    status: string;
  }>;
  models: ProviderModelMatrixRow[];
}

export interface ChangelogEntry {
  sha?: string;
  message: string;
  author?: string;
  date?: string;
  url?: string;
}

export interface UpdateCheckResult {
  checkedAt: number;
  currentVersion: string;
  currentCommit: string | null;
  currentBranch: string | null;
  installMode: 'git' | 'docker' | 'unknown';
  canSelfUpdate: boolean;
  repo: string;
  updateAvailable: boolean;
  channel: 'release' | 'commits' | null;
  latestRef: string | null;
  latestVersion: string | null;
  title: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  commits: ChangelogEntry[];
  aheadBy: number;
  dismissed: boolean;
  autoCheckEnabled: boolean;
  error: string | null;
}

export interface UpdateJobState {
  phase:
    | 'idle'
    | 'backing_up'
    | 'fetching'
    | 'pulling'
    | 'installing'
    | 'building'
    | 'restarting'
    | 'completed'
    | 'failed';
  startedAt: number | null;
  finishedAt: number | null;
  targetRef: string | null;
  backupPath: string | null;
  previousCommit: string | null;
  rolledBack: boolean;
  dirtyFiles: string[];
  steps: Array<{ id: string; label: string; status: 'pending' | 'running' | 'done' | 'failed' }>;
  logs: string[];
  error: string | null;
}

export interface UpdateStatusResponse {
  check: UpdateCheckResult | null;
  job: UpdateJobState;
  autoCheckEnabled: boolean;
  currentVersion: string;
  installMode: 'git' | 'docker' | 'unknown';
  canSelfUpdate: boolean;
  repo: string;
}

export interface ImportSectionPreview {
  total: number;
  newCount: number;
  conflictCount: number;
}

export interface ImportPreviewData {
  sourceFormat: 'portable-encrypted' | 'portable-json' | 'legacy-master-key';
  scope: 'accounts' | 'full';
  exportedAt: number;
  appVersion?: string;
  accounts: ImportSectionPreview & {
    byProvider: Array<{ providerId: string; count: number; conflictCount: number }>;
    items: Array<{ id: string; providerId: string; label: string; enabled: boolean; conflict: boolean }>;
  };
  combos: ImportSectionPreview;
  endpoints: ImportSectionPreview;
  budgets: ImportSectionPreview;
  alertChannels: ImportSectionPreview;
}

export interface ImportPreviewResponse {
  needsPassphrase: boolean;
  sourceFormat?: 'portable-encrypted' | 'portable-json' | 'legacy-master-key';
  scope?: 'accounts' | 'full';
  exportedAt?: number;
  preview?: ImportPreviewData;
}

export interface ImportApplyResponse {
  ok: boolean;
  result: {
    mode: 'skip' | 'overwrite' | 'replace';
    scope: 'accounts' | 'full';
    accounts: { imported: number; updated: number; skipped: number };
    combos: { imported: number; updated: number; skipped: number };
    endpoints: { imported: number; updated: number; skipped: number };
    budgets: { imported: number; updated: number; skipped: number };
    alertChannels: { imported: number; updated: number; skipped: number };
  };
}

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'operator' | 'viewer';
  totpEnabled: boolean;
  createdAt?: number;
}

export interface AuthStatusResponse {
  needsSetup: boolean;
  authenticated: boolean;
  user: AuthUser | null;
  setupTokenRequired: boolean;
  plane: 'loopback' | 'tailscale-private' | 'public-tunnel';
  tunnelActive: boolean;
  tunnelPublic: boolean;
  allowRemoteAdmin: boolean;
}

export interface SecurityConfigData {
  requireApiKey: boolean;
  allowRemoteAdmin: boolean;
  require2faForRemoteAdmin: boolean;
  trustProxy: 'auto' | 'cloudflare' | 'tailscale' | 'caddy' | 'none';
  allowedHosts: string[];
  corsOrigins: string[];
  allowPrivateUrls: boolean;
  maxLoginAttempts: number;
  lockoutMinutes: number;
}

export interface ActiveSessionItem {
  id: string;
  userId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
}

export interface SecurityStatusResponse {
  config: SecurityConfigData;
  plane: 'loopback' | 'tailscale-private' | 'public-tunnel';
  effectiveRequireApiKey: boolean;
  tunnel: {
    running: boolean;
    mode: string | null;
    isPublic: boolean;
    publicUrl: string | null;
    hostname: string | null;
  };
  usersCount: number;
  totpEnabled: boolean;
  currentSessionId: string | null;
  activeSessions: ActiveSessionItem[];
}

export interface AuditLogItem {
  id: string;
  ts: number;
  actorType: string;
  actorId: string | null;
  actorLabel: string | null;
  action: string;
  target: string | null;
  ip: string | null;
  status: 'ok' | 'denied' | 'error';
  detail: Record<string, unknown>;
}

export interface TunnelCapabilitiesData {
  cloudflared: { installed: boolean; version: string | null };
  tailscale: {
    installed: boolean;
    version: string | null;
    loggedIn: boolean;
    dnsName: string | null;
    backendState: string | null;
  };
}

export interface TunnelStatusData {
  state: 'stopped' | 'starting' | 'running' | 'error';
  mode: 'cloudflare-quick' | 'cloudflare-named' | 'tailscale-serve' | 'tailscale-funnel' | null;
  isPublic: boolean;
  publicUrl: string | null;
  hostname: string | null;
  targetPort: number;
  startedAt: number | null;
  pid: number | null;
  error: string | null;
  logs: string[];
  capabilities: TunnelCapabilitiesData | null;
  hasSavedCloudflareToken: boolean;
  savedCloudflareHostname: string | null;
}

export interface ProviderDeleteImpact {
  accountsCount: number;
  affectedCombos: string[];
  affectedEndpoints: string[];
}

export class ApiError extends Error {
  status: number;
  code?: string;
  totpRequired?: boolean;
  retryAfterSec?: number;
  impact?: ProviderDeleteImpact;

  constructor(
    message: string,
    status: number,
    extra?: { code?: string; totpRequired?: boolean; retryAfterSec?: number; impact?: ProviderDeleteImpact }
  ) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.totpRequired = extra?.totpRequired;
    this.retryAfterSec = extra?.retryAfterSec;
    this.impact = extra?.impact;
  }
}

export async function apiFetch<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    try {
      const parsed = JSON.parse(text) as {
        error?: string | { message?: string };
        message?: string;
        code?: string;
        totpRequired?: boolean;
        retryAfterSec?: number;
        impact?: ProviderDeleteImpact;
      };
      const msg =
        typeof parsed.error === 'string'
          ? parsed.error
          : parsed.error?.message || parsed.message || text || `HTTP ${res.status}`;
      throw new ApiError(msg, res.status, {
        code: parsed.code,
        totpRequired: parsed.totpRequired,
        retryAfterSec: parsed.retryAfterSec,
        impact: parsed.impact,
      });
    } catch (e) {
      if (e instanceof ApiError) throw e;
    }
    throw new ApiError(text || `HTTP ${res.status}`, res.status);
  }
  return (await res.json()) as T;
}

export interface LiveFeedEvent {
  type: string;
  ts: number;
  requestId?: string;
  requestedModel?: string;
  servedProvider?: string;
  fromProviderId?: string;
  toProviderId?: string;
  reason?: string;
  status?: string;
  inputTokens?: number;
  outputTokens?: number;
}

export function useLiveEvents(paused: boolean) {
  const [events, setEvents] = useState<LiveFeedEvent[]>([]);
  const [pulseCount, setPulseCount] = useState(0);
  const [lastFailover, setLastFailover] = useState<LiveFeedEvent | null>(null);

  useEffect(() => {
    if (paused) return;
    const es = new EventSource('/api/admin/events');
    const push = (e: MessageEvent) => {
      try {
        const data = JSON.parse(e.data) as LiveFeedEvent;
        setEvents((prev) => [data, ...prev].slice(0, 40));
        setPulseCount((c) => c + 1);
        if (data.type === 'request.failover') setLastFailover(data);
      } catch {
        // ignore
      }
    };
    es.addEventListener('request.start', push);
    es.addEventListener('request.finish', push);
    es.addEventListener('request.failover', push);
    es.addEventListener('plugin.reloaded', push);
    es.addEventListener('update.available', push);
    es.addEventListener('update.progress', push);
    es.addEventListener('tunnel.status', push);
    es.addEventListener('security.alert', push);
    return () => es.close();
  }, [paused]);

  return { events, pulseCount, lastFailover };
}

export function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatCountdown(resetAt: number | null): string {
  if (!resetAt) return '—';
  const diff = Math.max(0, resetAt - Date.now());
  const mins = Math.floor(diff / 60_000);
  const hrs = Math.floor(mins / 60);
  const days = Math.floor(hrs / 24);
  if (days > 0) return `${days}d ${hrs % 24}h`;
  if (hrs > 0) return `${hrs}h ${mins % 60}m`;
  return `${mins}m`;
}
