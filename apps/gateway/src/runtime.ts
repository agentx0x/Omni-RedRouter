import crypto from 'node:crypto';
import path from 'node:path';
import {
  AlertNotifier,
  BudgetEngine,
  CircuitBreakerMap,
  OmniEventBus,
  OutboundProxyPool,
  PluginRegistry,
  RequestPacer,
  ResponseCache,
  RoutePlanner,
  extractProxyListFromCredential,
  type BudgetPolicy,
  type ExhaustedEntry,
  type NotifierChannel,
  type ProviderQuotaSnapshot,
  type UsageOffsetEntry,
} from '@omni/core';
import {
  OmniDatabase,
  OmniRepositories,
  deriveSubkey,
  loadOrCreateMasterKey,
  type BudgetRecord,
} from '@omni/db';
import { registerBuiltinProviders } from '@omni/providers-builtin';
import {
  BruteForceGuard,
  DEFAULT_SECURITY_CONFIG,
  type SecurityConfig,
} from './security.ts';
import {
  TunnelService,
  type TunnelExecFn,
  type TunnelSpawnFn,
} from './tunnel.ts';
import { UpdateService, type ExecCommandFn, type InstallMode } from './updater.ts';
import { getAppVersion } from './version.ts';

export interface RuntimeOptions {
  dataDir?: string;
  dbPath?: string;
  pluginsDir?: string;
  masterKeyEnv?: string;
  sessionSecretEnv?: string;
  setupToken?: string;
  port?: number;
  fetchImpl?: typeof globalThis.fetch;
  watchPlugins?: boolean;
  repoRoot?: string;
  updateRepo?: string;
  updateExecImpl?: ExecCommandFn;
  installModeOverride?: InstallMode;
  enableAutoUpdatePolling?: boolean;
  tunnelExecImpl?: TunnelExecFn;
  tunnelSpawnImpl?: TunnelSpawnFn;
}

export class OmniRuntime {
  public readonly db: OmniDatabase;
  public readonly repos: OmniRepositories;
  public readonly eventBus: OmniEventBus;
  public readonly registry: PluginRegistry;
  public readonly budget: BudgetEngine;
  public readonly pacer: RequestPacer;
  public readonly breakers: CircuitBreakerMap;
  public readonly planner: RoutePlanner;
  public readonly notifier: AlertNotifier;
  public readonly cache: ResponseCache;
  public readonly proxyPool: OutboundProxyPool;
  public readonly sessionSecret: Buffer;
  public readonly bruteForce: BruteForceGuard;
  public readonly tunnel: TunnelService;
  public readonly dataDir: string;
  public readonly pluginsDir: string;
  public readonly startedAt: number;
  public readonly version: string;
  public readonly fetchImpl: typeof globalThis.fetch;
  public readonly updater: UpdateService;
  public setupToken: string | null;

  constructor(opts: RuntimeOptions = {}) {
    this.startedAt = Date.now();
    this.version = getAppVersion(opts.repoRoot);
    const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data');
    this.dataDir = dataDir;
    const dbPath = opts.dbPath ?? (dataDir === ':memory:' ? ':memory:' : path.join(dataDir, 'omni.sqlite'));
    const keyPath = dbPath === ':memory:' ? undefined : path.join(dataDir, 'master.key');
    const masterKey = loadOrCreateMasterKey(opts.masterKeyEnv ?? process.env.OMNI_MASTER_KEY, keyPath);

    // Derive an independent session-signing secret (never reuse raw DB master key directly)
    const envSessionSecret = (opts.sessionSecretEnv ?? process.env.OMNI_SESSION_SECRET)?.trim();
    if (envSessionSecret && envSessionSecret.length > 0) {
      this.sessionSecret = /^[0-9a-fA-F]{64}$/.test(envSessionSecret)
        ? Buffer.from(envSessionSecret, 'hex')
        : crypto.createHash('sha256').update(envSessionSecret).digest();
    } else {
      this.sessionSecret = deriveSubkey(masterKey, 'omni-session-v1');
    }

    this.db = new OmniDatabase({ dbPath });
    this.repos = new OmniRepositories(this.db, masterKey);
    this.eventBus = new OmniEventBus(150);
    this.registry = new PluginRegistry(this.eventBus);
    this.budget = new BudgetEngine();
    this.pacer = new RequestPacer(this.budget);
    this.breakers = new CircuitBreakerMap();
    this.planner = new RoutePlanner();
    this.notifier = new AlertNotifier({ fetchImpl: opts.fetchImpl });
    this.cache = new ResponseCache();
    this.proxyPool = new OutboundProxyPool();
    this.bruteForce = new BruteForceGuard();
    this.pluginsDir = opts.pluginsDir ?? process.env.PLUGINS_DIR ?? path.resolve(process.cwd(), 'plugins');
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.tunnel = new TunnelService({
      repos: this.repos,
      eventBus: this.eventBus,
      masterKey,
      port: opts.port ?? Number(process.env.PORT ?? 20128),
      execImpl: opts.tunnelExecImpl,
      spawnImpl: opts.tunnelSpawnImpl,
    });
    this.updater = new UpdateService({
      db: this.db,
      repos: this.repos,
      eventBus: this.eventBus,
      dataDir: this.dataDir,
      repoRoot: opts.repoRoot,
      repoSlug: opts.updateRepo,
      fetchImpl: this.fetchImpl,
      execImpl: opts.updateExecImpl,
      installModeOverride: opts.installModeOverride,
    });

    if (this.repos.countUsers() === 0) {
      this.setupToken =
        opts.setupToken?.trim() ||
        process.env.OMNI_SETUP_TOKEN?.trim() ||
        crypto.randomBytes(12).toString('base64url');
    } else {
      this.setupToken = null;
    }

    registerBuiltinProviders(this.registry);
    this.ensureDefaults();
    this.syncBudgetsFromDb();
    this.hydrateBudgetUsageFromDb();
    this.syncAlertsFromDb();

    if (opts.watchPlugins !== false) {
      void this.registry.loadDirectory(this.pluginsDir);
      this.registry.watchDirectory(this.pluginsDir);
    }

    if (opts.enableAutoUpdatePolling === true) {
      this.updater.startBackgroundPolling();
    }
  }

  private ensureDefaults(): void {
    if (!this.repos.getEndpointBySlug('default')) {
      this.repos.upsertEndpoint({
        slug: 'default',
        name: 'Default Gateway',
        defaultModel: '',
        surfaces: { openai: true, anthropic: true, responses: false, gemini: false },
        middleware: { rtk: true, caveman: 'off', ponytail: 'off', systemPrefix: '' },
        continuationMode: 'full',
      });
    }
  }

  getSecurityConfig(): SecurityConfig {
    const saved = this.repos.getSetting<Partial<SecurityConfig>>('security_config');
    return {
      ...DEFAULT_SECURITY_CONFIG,
      ...(saved ?? {}),
      allowedHosts: Array.isArray(saved?.allowedHosts) ? saved.allowedHosts : DEFAULT_SECURITY_CONFIG.allowedHosts,
      corsOrigins: Array.isArray(saved?.corsOrigins) ? saved.corsOrigins : DEFAULT_SECURITY_CONFIG.corsOrigins,
    };
  }

  hasSavedSecurityConfig(): boolean {
    return this.repos.getSetting('security_config') !== null;
  }

  updateSecurityConfig(patch: Partial<SecurityConfig>): SecurityConfig {
    const next: SecurityConfig = {
      ...this.getSecurityConfig(),
      ...patch,
    };
    this.repos.setSetting('security_config', next);
    return next;
  }

  expandBudgetScopeKeys(b: BudgetRecord): string[] {
    if (b.scopeKind === 'provider_each') {
      const sep = b.scopeId.indexOf('::');
      const providerId = sep >= 0 ? b.scopeId.slice(0, sep) : b.scopeId;
      const modelId = sep >= 0 ? b.scopeId.slice(sep + 2) : '';
      const conns = this.repos.listConnections(providerId);
      return conns.map((c) => (modelId ? `account_model:${c.id}::${modelId}` : `account:${c.id}`));
    }
    return [`${b.scopeKind}:${b.scopeId}`];
  }

  getBudgetResetFloors(): Record<string, number> {
    return this.repos.getSetting<Record<string, number>>('budget_reset_floors') ?? {};
  }

  getBudgetUsageOffsets(): Record<string, UsageOffsetEntry> {
    return this.repos.getSetting<Record<string, UsageOffsetEntry>>('budget_usage_offsets') ?? {};
  }

  getBudgetExhaustedMap(): Record<string, ExhaustedEntry> {
    return this.repos.getSetting<Record<string, ExhaustedEntry>>('budget_exhausted_until') ?? {};
  }

  markConnectionExhausted(connectionId: string, until: number, reason: string, now = Date.now()): void {
    const scopeKey = `account:${connectionId}`;
    const map = { ...this.getBudgetExhaustedMap() };
    if (!Number.isFinite(until) || until <= now) {
      delete map[scopeKey];
      this.budget.clearExhausted(scopeKey);
    } else {
      map[scopeKey] = { until, reason };
      this.budget.markExhaustedUntil(scopeKey, until, reason, now);
    }
    this.repos.setSetting('budget_exhausted_until', map);
  }

  recordRateLimitSnapshots(
    connectionId: string,
    providerId: string,
    snapshots: ProviderQuotaSnapshot[],
    now = Date.now()
  ): void {
    for (const s of snapshots) {
      this.repos.upsertQuotaSnapshot({
        connectionId,
        windowKey: s.windowKey,
        used: s.used,
        limitVal: s.limitVal,
        unit: s.unit,
        resetAt: s.resetAt,
        inferred: Boolean(s.inferred),
        updatedAt: now,
      });
    }
    const maxSnapUtil = snapshots.reduce((m, s) => (s.limitVal > 0 ? Math.max(m, s.used / s.limitVal) : m), 0);
    this.eventBus.emit({
      type: 'quota.update',
      ts: now,
      connectionId,
      providerId,
      utilization: Math.min(1, Math.max(this.budget.getMaxUtilization(`account:${connectionId}`, now), maxSnapUtil)),
      isDraining: maxSnapUtil >= 0.85,
    });
  }

  setConnectionUsageSync(
    connectionId: string,
    opts: { usedTokens?: number; remainingTokens?: number; markExhausted?: boolean; reset?: boolean },
    now = Date.now()
  ): void {
    const scopeKey = `account:${connectionId}`;
    const offsets = { ...this.getBudgetUsageOffsets() };
    const exhausted = { ...this.getBudgetExhaustedMap() };

    if (opts.reset) {
      delete offsets[scopeKey];
      delete exhausted[scopeKey];
      this.budget.clearUsageOffset(scopeKey);
      this.budget.clearExhausted(scopeKey);
      const floors = { ...this.getBudgetResetFloors(), [scopeKey]: now };
      this.repos.setSetting('budget_reset_floors', floors);
      this.repos.setSetting('budget_usage_offsets', offsets);
      this.repos.setSetting('budget_exhausted_until', exhausted);
      this.budget.setResetFloors(floors);
      return;
    }

    if (opts.markExhausted) {
      const nextReset = this.budget.resolveNextResetAt(scopeKey, now) ?? now + 24 * 3600_000;
      this.markConnectionExhausted(connectionId, nextReset, 'Manually marked exhausted until reset', now);
      return;
    }

    // Clear any prior exhausted flag when user explicitly sets used/remaining
    if (exhausted[scopeKey]) {
      delete exhausted[scopeKey];
      this.budget.clearExhausted(scopeKey);
      this.repos.setSetting('budget_exhausted_until', exhausted);
    }

    // Compute baseline tracked usage without any prior manual offset
    this.budget.clearUsageOffset(scopeKey);
    const statuses = this.budget.getScopeStatuses(scopeKey, now);
    const tokenWin = statuses.find((w) => w.unit === 'tokens' && w.kind !== 'concurrency');
    const trackedUsed = tokenWin ? tokenWin.used : 0;

    let targetUsed: number;
    if (typeof opts.remainingTokens === 'number' && Number.isFinite(opts.remainingTokens) && tokenWin && tokenWin.limit > 0) {
      targetUsed = Math.max(0, Math.round(tokenWin.limit - opts.remainingTokens));
    } else {
      targetUsed = Math.max(0, Math.round(opts.usedTokens ?? 0));
    }

    const delta = targetUsed - trackedUsed;
    const entry: UsageOffsetEntry = { ts: now, tokens: delta, requests: 0, usd: 0 };
    offsets[scopeKey] = entry;
    this.budget.setUsageOffset(scopeKey, entry);
    this.repos.setSetting('budget_usage_offsets', offsets);
  }

  resetBudgetScope(budgetId: string, now = Date.now()): boolean {
    const b = this.repos.getBudget(budgetId);
    if (!b) return false;
    const floors = { ...this.getBudgetResetFloors() };
    const offsets = { ...this.getBudgetUsageOffsets() };
    const exhausted = { ...this.getBudgetExhaustedMap() };
    const expanded = this.expandBudgetScopeKeys(b);
    for (const sk of expanded) {
      floors[sk] = now;
      delete offsets[sk];
      delete exhausted[sk];
      this.budget.clearUsageOffset(sk);
      this.budget.clearExhausted(sk);
    }
    const baseKey = `${b.scopeKind}:${b.scopeId}`;
    floors[baseKey] = now;
    delete offsets[baseKey];
    delete exhausted[baseKey];
    this.repos.setSetting('budget_reset_floors', floors);
    this.repos.setSetting('budget_usage_offsets', offsets);
    this.repos.setSetting('budget_exhausted_until', exhausted);
    this.budget.setResetFloors(floors);
    return true;
  }

  isGlobalFrozen(): boolean {
    return this.repos.getSetting<boolean>('global_freeze') === true;
  }

  setGlobalFrozen(frozen: boolean): void {
    this.repos.setSetting('global_freeze', frozen);
  }

  getHiddenProviderIds(): Set<string> {
    const saved = this.repos.getSetting<string[]>('hidden_providers');
    if (!Array.isArray(saved)) return new Set();
    return new Set(saved.filter((x): x is string => typeof x === 'string' && x.trim().length > 0));
  }

  isProviderHidden(providerId: string): boolean {
    return this.getHiddenProviderIds().has(providerId);
  }

  hideProviders(ids: string[]): string[] {
    const next = this.getHiddenProviderIds();
    for (const raw of ids) {
      const resolved = this.registry.resolveId(raw) ?? raw;
      if (resolved.trim()) next.add(resolved);
    }
    const list = Array.from(next).sort();
    this.repos.setSetting('hidden_providers', list);
    return list;
  }

  restoreProviders(ids?: string[]): string[] {
    if (!ids || ids.length === 0) {
      this.repos.setSetting('hidden_providers', []);
      return [];
    }
    const next = this.getHiddenProviderIds();
    for (const raw of ids) {
      next.delete(raw);
      const resolved = this.registry.resolveId(raw);
      if (resolved) next.delete(resolved);
    }
    const list = Array.from(next).sort();
    this.repos.setSetting('hidden_providers', list);
    return list;
  }

  hydrateBudgetUsageFromDb(): void {
    const sinceMs = Date.now() - 32 * 86400_000;
    const rows = this.repos.listUsageForHydration(sinceMs);
    this.budget.clearHistory();
    const seedItems: Array<{ scopeKey: string; entry: { ts: number; tokens: number; requests: number; usd: number } }> = [];
    for (const r of rows) {
      const entry = { ts: r.ts, tokens: r.tokens, requests: r.requests, usd: r.costUsd };
      if (r.connectionId) {
        seedItems.push({ scopeKey: `account:${r.connectionId}`, entry });
        if (r.model) {
          seedItems.push({ scopeKey: `account_model:${r.connectionId}::${r.model}`, entry });
        }
      }
      if (r.providerId) {
        seedItems.push({ scopeKey: `provider:${r.providerId}`, entry });
        if (r.model) {
          seedItems.push({ scopeKey: `model:${r.providerId}/${r.model}`, entry });
        }
      }
      if (r.apiKeyId) {
        seedItems.push({ scopeKey: `apikey:${r.apiKeyId}`, entry });
      }
      if (r.endpointId) {
        seedItems.push({ scopeKey: `endpoint:${r.endpointId}`, entry });
      }
      seedItems.push({ scopeKey: 'global:*', entry });
    }
    this.budget.seedUsage(seedItems);
    this.budget.setResetFloors(this.getBudgetResetFloors());
    this.budget.setUsageOffsets(this.getBudgetUsageOffsets());
    this.budget.setExhaustedMap(this.getBudgetExhaustedMap());
  }

  syncBudgetsFromDb(): void {
    const policies: BudgetPolicy[] = [];
    for (const b of this.repos.listBudgets()) {
      if (!b.enabled) continue;
      const scopeKeys = this.expandBudgetScopeKeys(b);
      for (const scopeKey of scopeKeys) {
        policies.push({
          id: b.scopeKind === 'provider_each' ? `${b.id}:${scopeKey}` : b.id,
          scopeKey,
          mode: b.mode,
          drainAt: b.drainAt,
          windows: b.windows,
        });
      }
    }
    const explicitAccountIds = new Set(
      policies.filter((p) => p.scopeKey.startsWith('account:')).map((p) => p.scopeKey.slice(8))
    );
    for (const conn of this.repos.listConnections()) {
      if (explicitAccountIds.has(conn.id)) continue;
      const mod = this.registry.get(conn.providerId);
      if (mod?.manifest.defaultBudgets && mod.manifest.defaultBudgets.length > 0) {
        policies.push({
          id: `default_${conn.id}`,
          scopeKey: `account:${conn.id}`,
          mode: 'hard',
          drainAt: 0.85,
          windows: mod.manifest.defaultBudgets,
        });
      }
    }
    this.budget.setPolicies(policies);
    this.budget.setResetFloors(this.getBudgetResetFloors());
  }

  syncAlertsFromDb(): void {
    const saved = this.repos.getSetting<NotifierChannel[]>('alert_channels');
    if (Array.isArray(saved)) {
      this.notifier.setChannels(saved);
    }
  }

  getFetchForConnection(conn: { id: string; credential: Record<string, unknown> }): typeof globalThis.fetch {
    const proxies = extractProxyListFromCredential(conn.credential);
    if (proxies.length > 0) {
      const proxied = this.proxyPool.getFetch(conn.id, proxies);
      if (proxied) return proxied;
    }
    return this.fetchImpl;
  }

  close(): void {
    this.pacer.close();
    this.tunnel.close();
    this.updater.stopBackgroundPolling();
    this.registry.close();
    this.db.close();
  }
}
