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
import { OmniDatabase, OmniRepositories, loadOrCreateMasterKey } from '@omni/db';
import { registerBuiltinProviders } from '@omni/providers-builtin';

export interface RuntimeOptions {
  dataDir?: string;
  dbPath?: string;
  pluginsDir?: string;
  masterKeyEnv?: string;
  fetchImpl?: typeof globalThis.fetch;
  watchPlugins?: boolean;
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
  public readonly pluginsDir: string;
  public readonly startedAt: number;
  public readonly fetchImpl: typeof globalThis.fetch;

  constructor(opts: RuntimeOptions = {}) {
    this.startedAt = Date.now();
    const dataDir = opts.dataDir ?? process.env.DATA_DIR ?? path.resolve(process.cwd(), 'data');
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

    registerBuiltinProviders(this.registry);
    this.ensureDefaults();
    this.syncBudgetsFromDb();
    this.syncAlertsFromDb();

    if (opts.watchPlugins !== false) {
      void this.registry.loadDirectory(this.pluginsDir);
      this.registry.watchDirectory(this.pluginsDir);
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

  syncBudgetsFromDb(): void {
    const policies: BudgetPolicy[] = [];
    // Explicit user budgets from DB
    for (const b of this.repos.listBudgets()) {
      if (!b.enabled) continue;
      policies.push({
        id: b.id,
        scopeKey: `${b.scopeKind}:${b.scopeId}`,
        mode: b.mode,
        drainAt: b.drainAt,
        windows: b.windows,
      });
    }
    // Provider default budgets for connections that don't have an explicit override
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
  }

  syncAlertsFromDb(): void {
    const saved = this.repos.getSetting<NotifierChannel[]>('alert_channels');
    if (Array.isArray(saved)) {
      this.notifier.setChannels(saved);
    }
  }

  close(): void {
    this.registry.close();
    this.db.close();
  }
}
