import path from 'node:path';
import {
  AlertNotifier,
  BudgetEngine,
  CircuitBreakerMap,
  OmniEventBus,
  PluginRegistry,
  ResponseCache,
  RoutePlanner,
  type BudgetPolicy,
  type NotifierChannel,
} from '@omni/core';
import { OmniDatabase, OmniRepositories, loadOrCreateMasterKey, type BudgetRecord } from '@omni/db';
import { registerBuiltinProviders } from '@omni/providers-builtin';
import { UpdateService, type ExecCommandFn, type InstallMode } from './updater.ts';
import { getAppVersion } from './version.ts';

export interface RuntimeOptions {
  dataDir?: string;
  dbPath?: string;
  pluginsDir?: string;
  masterKeyEnv?: string;
  fetchImpl?: typeof globalThis.fetch;
  watchPlugins?: boolean;
  repoRoot?: string;
  updateRepo?: string;
  updateExecImpl?: ExecCommandFn;
  installModeOverride?: InstallMode;
  enableAutoUpdatePolling?: boolean;
}

export class OmniRuntime {
  public readonly db: OmniDatabase;
  public readonly repos: OmniRepositories;
  public readonly eventBus: OmniEventBus;
  public readonly registry: PluginRegistry;
  public readonly budget: BudgetEngine;
  public readonly breakers: CircuitBreakerMap;
  public readonly planner: RoutePlanner;
  public readonly notifier: AlertNotifier;
  public readonly cache: ResponseCache;
  public readonly sessionSecret: Buffer;
  public readonly dataDir: string;
  public readonly pluginsDir: string;
  public readonly startedAt: number;
  public readonly version: string;
  public readonly fetchImpl: typeof globalThis.fetch;
  public readonly updater: UpdateService;

  constructor(opts: RuntimeOptions = {}) {
    this.startedAt = Date.now();
    this.version = getAppVersion(opts.repoRoot);
    const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data');
    this.dataDir = dataDir;
    const dbPath = opts.dbPath ?? (dataDir === ':memory:' ? ':memory:' : path.join(dataDir, 'omni.sqlite'));
    const keyPath = dbPath === ':memory:' ? undefined : path.join(dataDir, 'master.key');
    const masterKey = loadOrCreateMasterKey(opts.masterKeyEnv ?? process.env.OMNI_MASTER_KEY, keyPath);

    this.db = new OmniDatabase({ dbPath });
    this.repos = new OmniRepositories(this.db, masterKey);
    this.eventBus = new OmniEventBus(150);
    this.registry = new PluginRegistry(this.eventBus);
    this.budget = new BudgetEngine();
    this.breakers = new CircuitBreakerMap();
    this.planner = new RoutePlanner();
    this.notifier = new AlertNotifier({ fetchImpl: opts.fetchImpl });
    this.cache = new ResponseCache();
    this.sessionSecret = masterKey;
    this.pluginsDir = opts.pluginsDir ?? process.env.PLUGINS_DIR ?? path.resolve(process.cwd(), 'plugins');
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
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

  resetBudgetScope(budgetId: string, now = Date.now()): boolean {
    const b = this.repos.getBudget(budgetId);
    if (!b) return false;
    const floors = { ...this.getBudgetResetFloors() };
    const expanded = this.expandBudgetScopeKeys(b);
    for (const sk of expanded) {
      floors[sk] = now;
    }
    floors[`${b.scopeKind}:${b.scopeId}`] = now;
    this.repos.setSetting('budget_reset_floors', floors);
    this.budget.setResetFloors(floors);
    return true;
  }

  isGlobalFrozen(): boolean {
    return this.repos.getSetting<boolean>('global_freeze') === true;
  }

  setGlobalFrozen(frozen: boolean): void {
    this.repos.setSetting('global_freeze', frozen);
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
  }

  syncBudgetsFromDb(): void {
    const policies: BudgetPolicy[] = [];
    // Explicit user budgets from DB (expanding `provider_each` templates across every connection of that provider)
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
    // Provider default budgets for connections that don't have an explicit whole-account override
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

  close(): void {
    this.updater.stopBackgroundPolling();
    this.registry.close();
    this.db.close();
  }
}
