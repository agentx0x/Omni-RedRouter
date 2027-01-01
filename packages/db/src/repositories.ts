import crypto from 'node:crypto';
import type { OmniDatabase } from './client.ts';
import {
  decryptJson,
  decryptWithPassphrase,
  encryptJson,
  encryptWithPassphrase,
  generateApiKey,
  hashApiKey,
  hashPassword,
  verifyPassword,
} from './crypto.ts';

export type ExportScope = 'accounts' | 'full';
export type ImportConflictMode = 'skip' | 'overwrite' | 'replace';

export interface PortableConnectionEntry {
  id: string;
  providerId: string;
  label: string;
  priority: number;
  enabled: boolean;
  credential: Record<string, unknown>;
  settings: Record<string, unknown>;
}

export interface PortableAlertChannelEntry {
  id: string;
  type: string;
  url: string;
  enabled: boolean;
}

export interface PortableExportData {
  connections: PortableConnectionEntry[];
  combos?: ComboRecord[];
  endpoints?: EndpointRecord[];
  budgets?: BudgetRecord[];
  alertChannels?: PortableAlertChannelEntry[];
}

export interface PortableExportEnvelope {
  format: 'omni-redrouter-export';
  schemaVersion: 1;
  scope: ExportScope;
  encrypted: boolean;
  exportedAt: number;
  appVersion: string;
  payload: string | PortableExportData;
}

export interface ParsedBackupBundle {
  sourceFormat: 'portable-encrypted' | 'portable-json' | 'legacy-master-key';
  scope: ExportScope;
  exportedAt: number;
  appVersion?: string;
  data: PortableExportData;
}

export interface ImportSectionPreview {
  total: number;
  newCount: number;
  conflictCount: number;
}

export interface ImportPreview {
  sourceFormat: ParsedBackupBundle['sourceFormat'];
  scope: ExportScope;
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

export interface ImportResult {
  mode: ImportConflictMode;
  scope: ExportScope;
  accounts: { imported: number; updated: number; skipped: number };
  combos: { imported: number; updated: number; skipped: number };
  endpoints: { imported: number; updated: number; skipped: number };
  budgets: { imported: number; updated: number; skipped: number };
  alertChannels: { imported: number; updated: number; skipped: number };
}

export interface ConnectionRecord {
  id: string;
  providerId: string;
  label: string;
  priority: number;
  enabled: boolean;
  status: 'healthy' | 'degraded' | 'exhausted' | 'needs_reauth' | 'restricted' | 'disabled';
  credential: Record<string, unknown>;
  settings: Record<string, unknown>;
  lastError: string | null;
  cooldownUntil: number | null;
  disabledModels?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ProviderModelRecord {
  providerId: string;
  modelId: string;
  displayName: string;
  contextWindow: number | null;
  source: string;
  discoveredAt: number;
}

export type ConnectionModelStatus = 'alive' | 'dead' | 'degraded' | 'untested';

export interface ConnectionModelHealthRecord {
  connectionId: string;
  providerId: string;
  modelId: string;
  status: ConnectionModelStatus;
  disabled: boolean;
  latencyMs: number | null;
  errorClass: string | null;
  lastError: string | null;
  checkedAt: number;
}

export interface ComboStepRecord {
  id: string;
  target: string; // e.g. "workbuddy/glm-5", "inferway/qwen4-35b", "provider:inferway"
  strategy?: string;
  failoverOn?: string[];
  maxLatencyMs?: number;
}

export interface ComboRecord {
  id: string;
  name: string;
  description: string;
  strategy: string;
  stickySession: boolean;
  continuationMode: 'off' | 'text-only' | 'full';
  steps: ComboStepRecord[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EndpointRecord {
  id: string;
  slug: string;
  name: string;
  defaultModel: string;
  surfaces: { openai: boolean; anthropic: boolean; responses: boolean; gemini: boolean };
  allowedModels: string[];
  aliases: Record<string, string>;
  middleware: {
    rtk: boolean;
    caveman: 'off' | 'lite' | 'full';
    ponytail: 'off' | 'lite' | 'full' | 'ultra';
    systemPrefix: string;
  };
  continuationMode: 'off' | 'text-only' | 'full';
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ApiKeyRecord {
  id: string;
  endpointId: string | null;
  label: string;
  keyPrefix: string;
  scopes: string[];
  allowedIps: string[];
  expiresAt: number | null;
  enabled: boolean;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface UserRecord {
  id: string;
  username: string;
  role: 'admin' | 'operator' | 'viewer';
  totpEnabled: boolean;
  createdAt: number;
}

export interface SessionRecord {
  id: string;
  userId: string;
  ip: string | null;
  userAgent: string | null;
  createdAt: number;
  expiresAt: number;
  lastSeenAt: number;
  revokedAt: number | null;
}

export interface AuditLogRecord {
  id: string;
  ts: number;
  actorType: 'user' | 'apikey' | 'system' | 'anonymous';
  actorId: string | null;
  actorLabel: string | null;
  action: string;
  target: string | null;
  ip: string | null;
  status: 'ok' | 'denied' | 'error';
  detail: Record<string, unknown>;
}

export interface BudgetWindowSpec {
  id: string;
  kind: 'rate' | 'rolling' | 'calendar' | 'concurrency';
  unit: 'tokens' | 'requests' | 'usd' | 'concurrent';
  limit: number;
  periodSeconds?: number; // for rate/rolling (e.g. 1, 60, 18000 for 5h)
  calendarPeriod?: 'day' | 'week' | 'month';
  resetTimeUtc?: string; // "00:00"
  pacing?: 'smooth' | 'burst';
  minIntervalMs?: number;
  overflow?: 'failover_then_queue' | 'queue' | 'reject';
  maxQueueWaitMs?: number;
  maxQueueDepth?: number;
}

export interface BudgetRecord {
  id: string;
  scopeKind:
    | 'account'
    | 'account_model'
    | 'provider_each'
    | 'provider'
    | 'model'
    | 'apikey'
    | 'endpoint'
    | 'combo'
    | 'global';
  scopeId: string;
  mode: 'hard' | 'soft';
  drainAt: number;
  windows: BudgetWindowSpec[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface UsageHydrationRow {
  ts: number;
  connectionId: string;
  providerId: string;
  model: string;
  apiKeyId: string;
  endpointId: string;
  requests: number;
  tokens: number;
  costUsd: number;
}

export interface RequestLogRecord {
  id: string;
  ts: number;
  endpointId: string | null;
  apiKeyId: string | null;
  requestedModel: string;
  servedProvider: string | null;
  servedConnectionId: string | null;
  servedModel: string | null;
  inputTokens: number;
  outputTokens: number;
  savedTokens: number;
  costUsd: number;
  estimatedListUsd: number;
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
  metadata: Record<string, unknown>;
}

export interface QuotaSnapshotRecord {
  connectionId: string;
  windowKey: string;
  used: number;
  limitVal: number;
  unit: string;
  resetAt: number | null;
  inferred: boolean;
  updatedAt: number;
}

export class OmniRepositories {
  private readonly db: OmniDatabase;
  private readonly masterKey: Buffer;

  constructor(db: OmniDatabase, masterKey: Buffer) {
    this.db = db;
    this.masterKey = masterKey;
  }

  // --- Connections ---
  listConnections(providerId?: string): ConnectionRecord[] {
    const stmt = providerId
      ? this.db.sqlite.prepare('SELECT * FROM connections WHERE provider_id = ? ORDER BY priority ASC, created_at ASC')
      : this.db.sqlite.prepare('SELECT * FROM connections ORDER BY priority ASC, created_at ASC');
    const rows = (providerId ? stmt.all(providerId) : stmt.all()) as Record<string, unknown>[];
    const disabledMap = this.getDisabledModelMap(providerId);
    return rows.map((r) => {
      const conn = this.mapConnection(r);
      const disabled = disabledMap.get(conn.id);
      if (disabled && disabled.length > 0) conn.disabledModels = disabled;
      return conn;
    });
  }

  getConnection(id: string): ConnectionRecord | null {
    const row = this.db.sqlite.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const conn = this.mapConnection(row);
    const disabledRows = this.db.sqlite
      .prepare('SELECT model_id FROM connection_model_health WHERE connection_id = ? AND disabled = 1')
      .all(id) as Array<{ model_id: string }>;
    if (disabledRows.length > 0) {
      conn.disabledModels = disabledRows.map((d) => String(d.model_id));
    }
    return conn;
  }

  createConnection(input: {
    id?: string;
    providerId: string;
    label: string;
    priority?: number;
    enabled?: boolean;
    credential: Record<string, unknown>;
    settings?: Record<string, unknown>;
  }): ConnectionRecord {
    const now = Date.now();
    const id = input.id ?? `conn_${crypto.randomBytes(6).toString('hex')}`;
    const credEnc = encryptJson(input.credential, this.masterKey);
    this.db.sqlite
      .prepare(
        `INSERT INTO connections (id, provider_id, label, priority, enabled, status, credential_enc, settings_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'healthy', ?, ?, ?, ?)`
      )
      .run(
        id,
        input.providerId,
        input.label,
        input.priority ?? 100,
        input.enabled === false ? 0 : 1,
        credEnc,
        JSON.stringify(input.settings ?? {}),
        now,
        now
      );
    return this.getConnection(id)!;
  }

  updateConnection(
    id: string,
    patch: Partial<{
      label: string;
      priority: number;
      enabled: boolean;
      status: ConnectionRecord['status'];
      credential: Record<string, unknown>;
      settings: Record<string, unknown>;
      lastError: string | null;
      cooldownUntil: number | null;
    }>
  ): ConnectionRecord | null {
    const existing = this.getConnection(id);
    if (!existing) return null;
    const now = Date.now();
    const credEnc = patch.credential
      ? encryptJson(patch.credential, this.masterKey)
      : encryptJson(existing.credential, this.masterKey);
    this.db.sqlite
      .prepare(
        `UPDATE connections
         SET label = ?, priority = ?, enabled = ?, status = ?, credential_enc = ?, settings_json = ?,
             last_error = ?, cooldown_until = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(
        patch.label ?? existing.label,
        patch.priority ?? existing.priority,
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        patch.status ?? existing.status,
        credEnc,
        JSON.stringify(patch.settings ?? existing.settings),
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        patch.cooldownUntil !== undefined ? patch.cooldownUntil : existing.cooldownUntil,
        now,
        id
      );
    return this.getConnection(id);
  }

  deleteConnection(id: string): boolean {
    this.db.sqlite.prepare('DELETE FROM connection_model_health WHERE connection_id = ?').run(id);
    this.db.sqlite.prepare('DELETE FROM quota_snapshots WHERE connection_id = ?').run(id);
    const res = this.db.sqlite.prepare('DELETE FROM connections WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  deleteProviderData(
    providerId: string,
    opts: { deleteConnections?: boolean } = {}
  ): { deletedConnections: number; deletedBudgets: number } {
    this.db.sqlite.prepare('DELETE FROM provider_models WHERE provider_id = ?').run(providerId);
    this.db.sqlite.prepare('DELETE FROM connection_model_health WHERE provider_id = ?').run(providerId);

    let deletedConnections = 0;
    let deletedBudgets = 0;

    if (opts.deleteConnections) {
      const conns = this.listConnections(providerId);
      const connIds = new Set(conns.map((c) => c.id));
      for (const c of conns) {
        if (this.deleteConnection(c.id)) deletedConnections += 1;
      }

      const budgets = this.listBudgets();
      for (const b of budgets) {
        const matchesProvider =
          (b.scopeKind === 'provider' && b.scopeId === providerId) ||
          (b.scopeKind === 'provider_each' &&
            (b.scopeId === providerId || b.scopeId.startsWith(`${providerId}::`))) ||
          (b.scopeKind === 'model' && b.scopeId.startsWith(`${providerId}/`)) ||
          (b.scopeKind === 'account' && connIds.has(b.scopeId)) ||
          (b.scopeKind === 'account_model' &&
            Array.from(connIds).some((cid) => b.scopeId.startsWith(`${cid}::`)));
        if (matchesProvider && this.deleteBudget(b.id)) {
          deletedBudgets += 1;
        }
      }
    }

    return { deletedConnections, deletedBudgets };
  }

  // --- Discovered Provider Models & Per-Account Model Health ---
  private getDisabledModelMap(providerId?: string): Map<string, string[]> {
    const stmt = providerId
      ? this.db.sqlite.prepare(
          'SELECT connection_id, model_id FROM connection_model_health WHERE disabled = 1 AND provider_id = ?'
        )
      : this.db.sqlite.prepare('SELECT connection_id, model_id FROM connection_model_health WHERE disabled = 1');
    const rows = (providerId ? stmt.all(providerId) : stmt.all()) as Array<Record<string, unknown>>;
    const map = new Map<string, string[]>();
    for (const r of rows) {
      const cid = String(r.connection_id);
      const list = map.get(cid) ?? [];
      list.push(String(r.model_id));
      map.set(cid, list);
    }
    return map;
  }

  upsertProviderModels(
    providerId: string,
    models: Array<{ id: string; name?: string; contextWindow?: number }>,
    source: 'fetched' | 'manual' = 'fetched'
  ): number {
    const now = Date.now();
    const stmt = this.db.sqlite.prepare(
      `INSERT INTO provider_models (provider_id, model_id, display_name, context_window, source, discovered_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, model_id) DO UPDATE SET
         display_name = CASE WHEN excluded.display_name <> '' THEN excluded.display_name ELSE provider_models.display_name END,
         context_window = COALESCE(excluded.context_window, provider_models.context_window),
         source = excluded.source,
         discovered_at = excluded.discovered_at`
    );
    let count = 0;
    for (const m of models) {
      const modelId = m.id.trim();
      if (!modelId) continue;
      stmt.run(providerId, modelId, (m.name ?? modelId).trim(), m.contextWindow ?? null, source, now);
      count += 1;
    }
    return count;
  }

  listProviderModels(providerId?: string): ProviderModelRecord[] {
    const stmt = providerId
      ? this.db.sqlite.prepare('SELECT * FROM provider_models WHERE provider_id = ? ORDER BY model_id ASC')
      : this.db.sqlite.prepare('SELECT * FROM provider_models ORDER BY provider_id ASC, model_id ASC');
    const rows = (providerId ? stmt.all(providerId) : stmt.all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      providerId: String(r.provider_id),
      modelId: String(r.model_id),
      displayName: String(r.display_name || r.model_id),
      contextWindow: r.context_window != null ? Number(r.context_window) : null,
      source: String(r.source || 'fetched'),
      discoveredAt: Number(r.discovered_at),
    }));
  }

  upsertConnectionModelHealth(input: {
    connectionId: string;
    providerId: string;
    modelId: string;
    status: ConnectionModelStatus;
    disabled: boolean;
    latencyMs?: number | null;
    errorClass?: string | null;
    lastError?: string | null;
    checkedAt?: number;
  }): ConnectionModelHealthRecord {
    const checkedAt = input.checkedAt ?? Date.now();
    this.db.sqlite
      .prepare(
        `INSERT INTO connection_model_health
          (connection_id, provider_id, model_id, status, disabled, latency_ms, error_class, last_error, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id, model_id) DO UPDATE SET
          provider_id = excluded.provider_id,
          status = excluded.status,
          disabled = excluded.disabled,
          latency_ms = excluded.latency_ms,
          error_class = excluded.error_class,
          last_error = excluded.last_error,
          checked_at = excluded.checked_at`
      )
      .run(
        input.connectionId,
        input.providerId,
        input.modelId,
        input.status,
        input.disabled ? 1 : 0,
        input.latencyMs ?? null,
        input.errorClass ?? null,
        input.lastError ?? null,
        checkedAt
      );
    return {
      connectionId: input.connectionId,
      providerId: input.providerId,
      modelId: input.modelId,
      status: input.status,
      disabled: input.disabled,
      latencyMs: input.latencyMs ?? null,
      errorClass: input.errorClass ?? null,
      lastError: input.lastError ?? null,
      checkedAt,
    };
  }

  setConnectionModelDisabled(
    connectionId: string,
    providerId: string,
    modelId: string,
    disabled: boolean
  ): ConnectionModelHealthRecord {
    const existing = this.db.sqlite
      .prepare('SELECT * FROM connection_model_health WHERE connection_id = ? AND model_id = ?')
      .get(connectionId, modelId) as Record<string, unknown> | undefined;
    if (existing) {
      const nextStatus: ConnectionModelStatus = disabled
        ? (String(existing.status) as ConnectionModelStatus)
        : existing.status === 'dead'
          ? 'untested'
          : (String(existing.status) as ConnectionModelStatus);
      const now = Date.now();
      this.db.sqlite
        .prepare(
          'UPDATE connection_model_health SET disabled = ?, status = ?, checked_at = ? WHERE connection_id = ? AND model_id = ?'
        )
        .run(disabled ? 1 : 0, nextStatus, now, connectionId, modelId);
      return {
        connectionId,
        providerId: String(existing.provider_id),
        modelId,
        status: nextStatus,
        disabled,
        latencyMs: existing.latency_ms != null ? Number(existing.latency_ms) : null,
        errorClass: existing.error_class ? String(existing.error_class) : null,
        lastError: existing.last_error ? String(existing.last_error) : null,
        checkedAt: now,
      };
    }
    return this.upsertConnectionModelHealth({
      connectionId,
      providerId,
      modelId,
      status: 'untested',
      disabled,
      latencyMs: null,
      errorClass: null,
      lastError: null,
    });
  }

  listConnectionModelHealth(providerId?: string): ConnectionModelHealthRecord[] {
    const stmt = providerId
      ? this.db.sqlite.prepare('SELECT * FROM connection_model_health WHERE provider_id = ?')
      : this.db.sqlite.prepare('SELECT * FROM connection_model_health');
    const rows = (providerId ? stmt.all(providerId) : stmt.all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      connectionId: String(r.connection_id),
      providerId: String(r.provider_id),
      modelId: String(r.model_id),
      status: String(r.status || 'untested') as ConnectionModelStatus,
      disabled: Number(r.disabled) === 1,
      latencyMs: r.latency_ms != null ? Number(r.latency_ms) : null,
      errorClass: r.error_class ? String(r.error_class) : null,
      lastError: r.last_error ? String(r.last_error) : null,
      checkedAt: Number(r.checked_at),
    }));
  }

  private mapConnection(row: Record<string, unknown>): ConnectionRecord {
    return {
      id: String(row.id),
      providerId: String(row.provider_id),
      label: String(row.label),
      priority: Number(row.priority),
      enabled: Number(row.enabled) === 1,
      status: String(row.status) as ConnectionRecord['status'],
      credential: decryptJson<Record<string, unknown>>(String(row.credential_enc), this.masterKey),
      settings: JSON.parse(String(row.settings_json || '{}')) as Record<string, unknown>,
      lastError: row.last_error ? String(row.last_error) : null,
      cooldownUntil: row.cooldown_until ? Number(row.cooldown_until) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    };
  }

  // --- Combos ---
  listCombos(): ComboRecord[] {
    const rows = this.db.sqlite.prepare('SELECT * FROM combos ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapCombo(r));
  }

  getComboByName(name: string): ComboRecord | null {
    const row = this.db.sqlite.prepare('SELECT * FROM combos WHERE name = ? OR id = ?').get(name, name) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapCombo(row) : null;
  }

  upsertCombo(input: {
    id?: string;
    name: string;
    description?: string;
    strategy?: string;
    stickySession?: boolean;
    continuationMode?: 'off' | 'text-only' | 'full';
    steps: ComboStepRecord[];
    enabled?: boolean;
  }): ComboRecord {
    const now = Date.now();
    const existing = input.id ? this.getComboByName(input.id) : this.getComboByName(input.name);
    if (existing) {
      this.db.sqlite
        .prepare(
          `UPDATE combos SET name = ?, description = ?, strategy = ?, sticky_session = ?, continuation_mode = ?,
           steps_json = ?, enabled = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          input.name,
          input.description ?? existing.description,
          input.strategy ?? existing.strategy,
          (input.stickySession ?? existing.stickySession) ? 1 : 0,
          input.continuationMode ?? existing.continuationMode,
          JSON.stringify(input.steps),
          (input.enabled ?? existing.enabled) ? 1 : 0,
          now,
          existing.id
        );
      return this.getComboByName(existing.id)!;
    }
    const id = input.id ?? `combo_${crypto.randomBytes(6).toString('hex')}`;
    this.db.sqlite
      .prepare(
        `INSERT INTO combos (id, name, description, strategy, sticky_session, continuation_mode, steps_json, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.description ?? '',
        input.strategy ?? 'priority',
        input.stickySession === false ? 0 : 1,
        input.continuationMode ?? 'full',
        JSON.stringify(input.steps),
        input.enabled === false ? 0 : 1,
        now,
        now
      );
    return this.getComboByName(id)!;
  }

  deleteCombo(id: string): boolean {
    const res = this.db.sqlite.prepare('DELETE FROM combos WHERE id = ? OR name = ?').run(id, id);
    return Number(res.changes) > 0;
  }

  private mapCombo(r: Record<string, unknown>): ComboRecord {
    return {
      id: String(r.id),
      name: String(r.name),
      description: String(r.description ?? ''),
      strategy: String(r.strategy ?? 'priority'),
      stickySession: Number(r.sticky_session) === 1,
      continuationMode: String(r.continuation_mode ?? 'full') as ComboRecord['continuationMode'],
      steps: JSON.parse(String(r.steps_json || '[]')) as ComboStepRecord[],
      enabled: Number(r.enabled) === 1,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  // --- Endpoints ---
  listEndpoints(): EndpointRecord[] {
    const rows = this.db.sqlite.prepare('SELECT * FROM endpoints ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapEndpoint(r));
  }

  getEndpointBySlug(slug: string): EndpointRecord | null {
    const row = this.db.sqlite.prepare('SELECT * FROM endpoints WHERE slug = ? OR id = ?').get(slug, slug) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapEndpoint(row) : null;
  }

  upsertEndpoint(input: {
    id?: string;
    slug: string;
    name: string;
    defaultModel?: string;
    surfaces?: EndpointRecord['surfaces'];
    allowedModels?: string[];
    aliases?: Record<string, string>;
    middleware?: EndpointRecord['middleware'];
    continuationMode?: EndpointRecord['continuationMode'];
    enabled?: boolean;
  }): EndpointRecord {
    const now = Date.now();
    const existing = input.id ? this.getEndpointBySlug(input.id) : this.getEndpointBySlug(input.slug);
    const defaultSurfaces = { openai: true, anthropic: true, responses: false, gemini: false };
    const defaultMw = { rtk: true, caveman: 'off' as const, ponytail: 'off' as const, systemPrefix: '' };
    if (existing) {
      this.db.sqlite
        .prepare(
          `UPDATE endpoints SET slug = ?, name = ?, default_model = ?, surfaces_json = ?, allowed_models_json = ?,
           aliases_json = ?, middleware_json = ?, continuation_mode = ?, enabled = ?, updated_at = ? WHERE id = ?`
        )
        .run(
          input.slug,
          input.name,
          input.defaultModel ?? existing.defaultModel,
          JSON.stringify(input.surfaces ?? existing.surfaces),
          JSON.stringify(input.allowedModels ?? existing.allowedModels),
          JSON.stringify(input.aliases ?? existing.aliases),
          JSON.stringify(input.middleware ?? existing.middleware),
          input.continuationMode ?? existing.continuationMode,
          (input.enabled ?? existing.enabled) ? 1 : 0,
          now,
          existing.id
        );
      return this.getEndpointBySlug(existing.id)!;
    }
    const id = input.id ?? `ep_${crypto.randomBytes(6).toString('hex')}`;
    this.db.sqlite
      .prepare(
        `INSERT INTO endpoints (id, slug, name, default_model, surfaces_json, allowed_models_json, aliases_json, middleware_json, continuation_mode, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.slug,
        input.name,
        input.defaultModel ?? '',
        JSON.stringify(input.surfaces ?? defaultSurfaces),
        JSON.stringify(input.allowedModels ?? []),
        JSON.stringify(input.aliases ?? {}),
        JSON.stringify(input.middleware ?? defaultMw),
        input.continuationMode ?? 'full',
        input.enabled === false ? 0 : 1,
        now,
        now
      );
    return this.getEndpointBySlug(id)!;
  }

  deleteEndpoint(id: string): boolean {
    const res = this.db.sqlite.prepare('DELETE FROM endpoints WHERE id = ? OR slug = ?').run(id, id);
    return Number(res.changes) > 0;
  }

  private mapEndpoint(r: Record<string, unknown>): EndpointRecord {
    return {
      id: String(r.id),
      slug: String(r.slug),
      name: String(r.name),
      defaultModel: String(r.default_model ?? ''),
      surfaces: JSON.parse(String(r.surfaces_json || '{}')),
      allowedModels: JSON.parse(String(r.allowed_models_json || '[]')),
      aliases: JSON.parse(String(r.aliases_json || '{}')),
      middleware: JSON.parse(String(r.middleware_json || '{}')),
      continuationMode: String(r.continuation_mode ?? 'full') as EndpointRecord['continuationMode'],
      enabled: Number(r.enabled) === 1,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  // --- API Keys ---
  listApiKeys(): ApiKeyRecord[] {
    const rows = this.db.sqlite.prepare('SELECT * FROM api_keys ORDER BY created_at DESC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapApiKey(r));
  }

  createApiKey(input: {
    label: string;
    endpointId?: string | null;
    scopes?: string[];
    allowedIps?: string[];
    expiresAt?: number | null;
  }): {
    record: ApiKeyRecord;
    rawKey: string;
  } {
    const { raw, prefix, hash } = generateApiKey();
    const id = `key_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    this.db.sqlite
      .prepare(
        `INSERT INTO api_keys (id, endpoint_id, label, key_prefix, key_hash, scopes_json, allowed_ips_json, expires_at, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(
        id,
        input.endpointId ?? null,
        input.label,
        prefix,
        hash,
        JSON.stringify(input.scopes && input.scopes.length > 0 ? input.scopes : ['chat']),
        JSON.stringify(input.allowedIps ?? []),
        input.expiresAt ?? null,
        now
      );
    const row = this.db.sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>;
    return { record: this.mapApiKey(row), rawKey: raw };
  }

  updateApiKey(
    id: string,
    patch: Partial<{ label: string; enabled: boolean; scopes: string[]; allowedIps: string[]; expiresAt: number | null }>
  ): ApiKeyRecord | null {
    const existingRow = this.db.sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existingRow) return null;
    const existing = this.mapApiKey(existingRow);
    this.db.sqlite
      .prepare(
        `UPDATE api_keys
         SET label = ?, enabled = ?, scopes_json = ?, allowed_ips_json = ?, expires_at = ?
         WHERE id = ?`
      )
      .run(
        patch.label ?? existing.label,
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        JSON.stringify(patch.scopes ?? existing.scopes),
        JSON.stringify(patch.allowedIps ?? existing.allowedIps),
        patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
        id
      );
    const row = this.db.sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>;
    return this.mapApiKey(row);
  }

  verifyApiKey(rawKey: string): ApiKeyRecord | null {
    const hash = hashApiKey(rawKey);
    const row = this.db.sqlite.prepare('SELECT * FROM api_keys WHERE key_hash = ? AND enabled = 1').get(hash) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const rec = this.mapApiKey(row);
    if (rec.expiresAt && Date.now() > rec.expiresAt) return null;
    this.db.sqlite.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), rec.id);
    return rec;
  }

  deleteApiKey(id: string): boolean {
    const res = this.db.sqlite.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapApiKey(r: Record<string, unknown>): ApiKeyRecord {
    return {
      id: String(r.id),
      endpointId: r.endpoint_id ? String(r.endpoint_id) : null,
      label: String(r.label),
      keyPrefix: String(r.key_prefix),
      scopes: JSON.parse(String(r.scopes_json || '["chat"]')),
      allowedIps: JSON.parse(String(r.allowed_ips_json || '[]')),
      expiresAt: r.expires_at ? Number(r.expires_at) : null,
      enabled: Number(r.enabled) === 1,
      lastUsedAt: r.last_used_at ? Number(r.last_used_at) : null,
      createdAt: Number(r.created_at),
    };
  }

  // --- Budgets ---
  listBudgets(): BudgetRecord[] {
    const rows = this.db.sqlite.prepare('SELECT * FROM budgets ORDER BY created_at ASC').all() as Record<string, unknown>[];
    return rows.map((r) => this.mapBudget(r));
  }

  getBudget(id: string): BudgetRecord | null {
    const row = this.db.sqlite.prepare('SELECT * FROM budgets WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapBudget(row) : null;
  }

  patchBudget(
    id: string,
    patch: Partial<{
      scopeKind: BudgetRecord['scopeKind'];
      scopeId: string;
      mode: 'hard' | 'soft';
      drainAt: number;
      windows: BudgetWindowSpec[];
      enabled: boolean;
    }>
  ): BudgetRecord | null {
    const existing = this.getBudget(id);
    if (!existing) return null;
    return this.upsertBudget({
      id: existing.id,
      scopeKind: patch.scopeKind ?? existing.scopeKind,
      scopeId: patch.scopeId ?? existing.scopeId,
      mode: patch.mode ?? existing.mode,
      drainAt: patch.drainAt ?? existing.drainAt,
      windows: patch.windows ?? existing.windows,
      enabled: patch.enabled ?? existing.enabled,
    });
  }

  upsertBudget(input: {
    id?: string;
    scopeKind: BudgetRecord['scopeKind'];
    scopeId: string;
    mode?: 'hard' | 'soft';
    drainAt?: number;
    windows: BudgetWindowSpec[];
    enabled?: boolean;
  }): BudgetRecord {
    const now = Date.now();
    const id = input.id ?? `bdg_${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.db.sqlite.prepare('SELECT * FROM budgets WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (existing) {
      this.db.sqlite
        .prepare(
          `UPDATE budgets SET scope_kind = ?, scope_id = ?, mode = ?, drain_at = ?, windows_json = ?, enabled = ?, updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.scopeKind,
          input.scopeId,
          input.mode ?? 'hard',
          input.drainAt ?? 0.85,
          JSON.stringify(input.windows),
          input.enabled === false ? 0 : 1,
          now,
          id
        );
    } else {
      this.db.sqlite
        .prepare(
          `INSERT INTO budgets (id, scope_kind, scope_id, mode, drain_at, windows_json, enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          input.scopeKind,
          input.scopeId,
          input.mode ?? 'hard',
          input.drainAt ?? 0.85,
          JSON.stringify(input.windows),
          input.enabled === false ? 0 : 1,
          now,
          now
        );
    }
    const row = this.db.sqlite.prepare('SELECT * FROM budgets WHERE id = ?').get(id) as Record<string, unknown>;
    return this.mapBudget(row);
  }

  deleteBudget(id: string): boolean {
    const res = this.db.sqlite.prepare('DELETE FROM budgets WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapBudget(r: Record<string, unknown>): BudgetRecord {
    return {
      id: String(r.id),
      scopeKind: String(r.scope_kind) as BudgetRecord['scopeKind'],
      scopeId: String(r.scope_id),
      mode: String(r.mode) as 'hard' | 'soft',
      drainAt: Number(r.drain_at),
      windows: JSON.parse(String(r.windows_json || '[]')),
      enabled: Number(r.enabled) === 1,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    };
  }

  // --- Quota Snapshots ---
  upsertQuotaSnapshot(s: QuotaSnapshotRecord): void {
    this.db.sqlite
      .prepare(
        `INSERT INTO quota_snapshots (connection_id, window_key, used, limit_val, unit, reset_at, inferred, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(connection_id, window_key) DO UPDATE SET
           used = excluded.used, limit_val = excluded.limit_val, unit = excluded.unit,
           reset_at = excluded.reset_at, inferred = excluded.inferred, updated_at = excluded.updated_at`
      )
      .run(s.connectionId, s.windowKey, s.used, s.limitVal, s.unit, s.resetAt, s.inferred ? 1 : 0, s.updatedAt);
  }

  listQuotaSnapshots(connectionId?: string): QuotaSnapshotRecord[] {
    const rows = (
      connectionId
        ? this.db.sqlite.prepare('SELECT * FROM quota_snapshots WHERE connection_id = ?').all(connectionId)
        : this.db.sqlite.prepare('SELECT * FROM quota_snapshots').all()
    ) as Record<string, unknown>[];
    return rows.map((r) => ({
      connectionId: String(r.connection_id),
      windowKey: String(r.window_key),
      used: Number(r.used),
      limitVal: Number(r.limit_val),
      unit: String(r.unit),
      resetAt: r.reset_at ? Number(r.reset_at) : null,
      inferred: Number(r.inferred) === 1,
      updatedAt: Number(r.updated_at),
    }));
  }

  // --- Request Logs & Usage Buckets ---
  recordRequest(log: RequestLogRecord): void {
    this.db.sqlite
      .prepare(
        `INSERT INTO request_logs (
           id, ts, endpoint_id, api_key_id, requested_model, served_provider, served_connection_id, served_model,
           input_tokens, output_tokens, saved_tokens, cost_usd, estimated_list_usd, ttft_ms, total_ms,
           status, error_class, attempts_json, metadata_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        log.id,
        log.ts,
        log.endpointId,
        log.apiKeyId,
        log.requestedModel,
        log.servedProvider,
        log.servedConnectionId,
        log.servedModel,
        log.inputTokens,
        log.outputTokens,
        log.savedTokens,
        log.costUsd,
        log.estimatedListUsd,
        log.ttftMs,
        log.totalMs,
        log.status,
        log.errorClass,
        JSON.stringify(log.attempts),
        JSON.stringify(log.metadata)
      );

    const minuteTs = Math.floor(log.ts / 60000) * 60000;
    const isErr = log.status === 'error' ? 1 : 0;
    const isFailover = log.status === 'failover_ok' || log.attempts.length > 1 ? 1 : 0;
    this.db.sqlite
      .prepare(
        `INSERT INTO usage_buckets (
           minute_ts, connection_id, provider_id, model, api_key_id, endpoint_id,
           requests, errors, failovers, input_tokens, output_tokens, saved_tokens, cost_usd, estimated_list_usd
         ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(minute_ts, connection_id, model, api_key_id, endpoint_id) DO UPDATE SET
           requests = requests + 1,
           errors = errors + excluded.errors,
           failovers = failovers + excluded.failovers,
           input_tokens = input_tokens + excluded.input_tokens,
           output_tokens = output_tokens + excluded.output_tokens,
           saved_tokens = saved_tokens + excluded.saved_tokens,
           cost_usd = cost_usd + excluded.cost_usd,
           estimated_list_usd = estimated_list_usd + excluded.estimated_list_usd`
      )
      .run(
        minuteTs,
        log.servedConnectionId ?? '',
        log.servedProvider ?? '',
        log.servedModel ?? log.requestedModel,
        log.apiKeyId ?? '',
        log.endpointId ?? '',
        isErr,
        isFailover,
        log.inputTokens,
        log.outputTokens,
        log.savedTokens,
        log.costUsd,
        log.estimatedListUsd
      );
  }

  listRequestLogs(limit = 100): RequestLogRecord[] {
    const rows = this.db.sqlite.prepare('SELECT * FROM request_logs ORDER BY ts DESC LIMIT ?').all(limit) as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      id: String(r.id),
      ts: Number(r.ts),
      endpointId: r.endpoint_id ? String(r.endpoint_id) : null,
      apiKeyId: r.api_key_id ? String(r.api_key_id) : null,
      requestedModel: String(r.requested_model),
      servedProvider: r.served_provider ? String(r.served_provider) : null,
      servedConnectionId: r.served_connection_id ? String(r.served_connection_id) : null,
      servedModel: r.served_model ? String(r.served_model) : null,
      inputTokens: Number(r.input_tokens),
      outputTokens: Number(r.output_tokens),
      savedTokens: Number(r.saved_tokens),
      costUsd: Number(r.cost_usd),
      estimatedListUsd: Number(r.estimated_list_usd),
      ttftMs: r.ttft_ms != null ? Number(r.ttft_ms) : null,
      totalMs: Number(r.total_ms),
      status: String(r.status) as RequestLogRecord['status'],
      errorClass: r.error_class ? String(r.error_class) : null,
      attempts: JSON.parse(String(r.attempts_json || '[]')),
      metadata: JSON.parse(String(r.metadata_json || '{}')),
    }));
  }

  getOverviewStats(sinceMs: number): {
    requests: number;
    errors: number;
    failovers: number;
    inputTokens: number;
    outputTokens: number;
    savedTokens: number;
    costUsd: number;
    estimatedListUsd: number;
    avgTtftMs: number;
  } {
    const agg = this.db.sqlite
      .prepare(
        `SELECT
           COALESCE(SUM(requests), 0) AS requests,
           COALESCE(SUM(errors), 0) AS errors,
           COALESCE(SUM(failovers), 0) AS failovers,
           COALESCE(SUM(input_tokens), 0) AS input_tokens,
           COALESCE(SUM(output_tokens), 0) AS output_tokens,
           COALESCE(SUM(saved_tokens), 0) AS saved_tokens,
           COALESCE(SUM(cost_usd), 0) AS cost_usd,
           COALESCE(SUM(estimated_list_usd), 0) AS estimated_list_usd
         FROM usage_buckets WHERE minute_ts >= ?`
      )
      .get(sinceMs) as Record<string, unknown>;

    const ttft = this.db.sqlite
      .prepare('SELECT COALESCE(AVG(ttft_ms), 0) AS avg_ttft FROM request_logs WHERE ts >= ? AND ttft_ms IS NOT NULL')
      .get(sinceMs) as Record<string, unknown>;

    return {
      requests: Number(agg.requests ?? 0),
      errors: Number(agg.errors ?? 0),
      failovers: Number(agg.failovers ?? 0),
      inputTokens: Number(agg.input_tokens ?? 0),
      outputTokens: Number(agg.output_tokens ?? 0),
      savedTokens: Number(agg.saved_tokens ?? 0),
      costUsd: Number(agg.cost_usd ?? 0),
      estimatedListUsd: Number(agg.estimated_list_usd ?? 0),
      avgTtftMs: Math.round(Number(ttft.avg_ttft ?? 0)),
    };
  }

  getUsageByProvider(sinceMs: number): Array<{
    providerId: string;
    requests: number;
    tokens: number;
    costUsd: number;
    estimatedListUsd: number;
  }> {
    const rows = this.db.sqlite
      .prepare(
        `SELECT provider_id, SUM(requests) AS requests, SUM(input_tokens + output_tokens) AS tokens,
                SUM(cost_usd) AS cost_usd, SUM(estimated_list_usd) AS estimated_list_usd
         FROM usage_buckets WHERE minute_ts >= ? AND provider_id != ''
         GROUP BY provider_id ORDER BY tokens DESC`
      )
      .all(sinceMs) as Record<string, unknown>[];
    return rows.map((r) => ({
      providerId: String(r.provider_id),
      requests: Number(r.requests ?? 0),
      tokens: Number(r.tokens ?? 0),
      costUsd: Number(r.cost_usd ?? 0),
      estimatedListUsd: Number(r.estimated_list_usd ?? 0),
    }));
  }

  getTimeSeries(sinceMs: number): Array<{ minuteTs: number; requests: number; tokens: number; failovers: number }> {
    const rows = this.db.sqlite
      .prepare(
        `SELECT minute_ts, SUM(requests) AS requests, SUM(input_tokens + output_tokens) AS tokens, SUM(failovers) AS failovers
         FROM usage_buckets WHERE minute_ts >= ?
         GROUP BY minute_ts ORDER BY minute_ts ASC`
      )
      .all(sinceMs) as Record<string, unknown>[];
    return rows.map((r) => ({
      minuteTs: Number(r.minute_ts),
      requests: Number(r.requests ?? 0),
      tokens: Number(r.tokens ?? 0),
      failovers: Number(r.failovers ?? 0),
    }));
  }

  pruneOldLogs(maxAgeMs: number): number {
    const cutoff = Date.now() - maxAgeMs;
    const res = this.db.sqlite.prepare('DELETE FROM request_logs WHERE ts < ?').run(cutoff);
    return Number(res.changes);
  }

  /**
   * Returns timestamped usage rows since `sinceMs` for startup hydration of BudgetEngine.
   * Uses exact-millisecond `request_logs` where available, supplemented by older `usage_buckets`
   * if older logs were pruned.
   */
  listUsageForHydration(sinceMs: number): UsageHydrationRow[] {
    const logRows = this.db.sqlite
      .prepare(
        `SELECT ts, served_connection_id, served_provider, served_model, requested_model,
                api_key_id, endpoint_id, input_tokens, output_tokens, cost_usd, status
         FROM request_logs
         WHERE ts >= ? AND (input_tokens > 0 OR output_tokens > 0 OR status != 'error')
         ORDER BY ts ASC`
      )
      .all(sinceMs) as Record<string, unknown>[];

    const out: UsageHydrationRow[] = [];
    let earliestLogMinute = Number.POSITIVE_INFINITY;

    for (const r of logRows) {
      const ts = Number(r.ts);
      const minTs = Math.floor(ts / 60000) * 60000;
      if (minTs < earliestLogMinute) earliestLogMinute = minTs;
      out.push({
        ts,
        connectionId: r.served_connection_id ? String(r.served_connection_id) : '',
        providerId: r.served_provider ? String(r.served_provider) : '',
        model: r.served_model ? String(r.served_model) : String(r.requested_model ?? ''),
        apiKeyId: r.api_key_id ? String(r.api_key_id) : '',
        endpointId: r.endpoint_id ? String(r.endpoint_id) : '',
        requests: 1,
        tokens: Number(r.input_tokens ?? 0) + Number(r.output_tokens ?? 0),
        costUsd: Number(r.cost_usd ?? 0),
      });
    }

    const bucketRows = (
      Number.isFinite(earliestLogMinute)
        ? this.db.sqlite
            .prepare(
              `SELECT minute_ts, connection_id, provider_id, model, api_key_id, endpoint_id,
                      requests, input_tokens, output_tokens, cost_usd
               FROM usage_buckets
               WHERE minute_ts >= ? AND minute_ts < ?
               ORDER BY minute_ts ASC`
            )
            .all(sinceMs, earliestLogMinute)
        : this.db.sqlite
            .prepare(
              `SELECT minute_ts, connection_id, provider_id, model, api_key_id, endpoint_id,
                      requests, input_tokens, output_tokens, cost_usd
               FROM usage_buckets
               WHERE minute_ts >= ?
               ORDER BY minute_ts ASC`
            )
            .all(sinceMs)
    ) as Record<string, unknown>[];

    const bucketEntries: UsageHydrationRow[] = bucketRows.map((r) => ({
      ts: Number(r.minute_ts),
      connectionId: String(r.connection_id ?? ''),
      providerId: String(r.provider_id ?? ''),
      model: String(r.model ?? ''),
      apiKeyId: String(r.api_key_id ?? ''),
      endpointId: String(r.endpoint_id ?? ''),
      requests: Number(r.requests ?? 0),
      tokens: Number(r.input_tokens ?? 0) + Number(r.output_tokens ?? 0),
      costUsd: Number(r.cost_usd ?? 0),
    }));

    return [...bucketEntries, ...out];
  }

  // --- Settings ---
  getSetting<T = unknown>(key: string): T | null {
    const row = this.db.sqlite.prepare('SELECT value_json FROM settings WHERE key = ?').get(key) as
      | { value_json: string }
      | undefined;
    return row ? (JSON.parse(row.value_json) as T) : null;
  }

  setSetting(key: string, value: unknown): void {
    this.db.sqlite
      .prepare(
        `INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`
      )
      .run(key, JSON.stringify(value), Date.now());
  }

  // --- Users & RBAC ---
  countUsers(): number {
    const row = this.db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  countAdmins(): number {
    const row = this.db.sqlite.prepare("SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin'").get() as { cnt: number };
    return Number(row.cnt ?? 0);
  }

  listUsers(): UserRecord[] {
    const rows = this.db.sqlite
      .prepare('SELECT id, username, role, totp_enabled, created_at FROM users ORDER BY created_at ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      username: String(r.username),
      role: String(r.role) as 'admin' | 'operator' | 'viewer',
      totpEnabled: Number(r.totp_enabled ?? 0) === 1,
      createdAt: Number(r.created_at),
    }));
  }

  getUserById(id: string): UserRecord | null {
    const row = this.db.sqlite
      .prepare('SELECT id, username, role, totp_enabled, created_at FROM users WHERE id = ?')
      .get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      username: String(row.username),
      role: String(row.role) as 'admin' | 'operator' | 'viewer',
      totpEnabled: Number(row.totp_enabled ?? 0) === 1,
      createdAt: Number(row.created_at),
    };
  }

  createUser(input: { username: string; password: string; role: 'admin' | 'operator' | 'viewer' }): UserRecord {
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const cleanUser = input.username.trim().toLowerCase();
    this.db.sqlite
      .prepare('INSERT INTO users (id, username, password_hash, role, totp_enabled, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(id, cleanUser, hashPassword(input.password), input.role, now);
    return { id, username: cleanUser, role: input.role, totpEnabled: false, createdAt: now };
  }

  verifyUserLogin(username: string, password: string): UserRecord | null {
    const row = this.db.sqlite
      .prepare('SELECT id, username, password_hash, role, totp_enabled, created_at FROM users WHERE username = ?')
      .get(username.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (!verifyPassword(password, String(row.password_hash))) return null;
    return {
      id: String(row.id),
      username: String(row.username),
      role: String(row.role) as 'admin' | 'operator' | 'viewer',
      totpEnabled: Number(row.totp_enabled ?? 0) === 1,
      createdAt: Number(row.created_at),
    };
  }

  updateUserPassword(userId: string, newPassword: string): boolean {
    const res = this.db.sqlite
      .prepare('UPDATE users SET password_hash = ? WHERE id = ?')
      .run(hashPassword(newPassword), userId);
    if (Number(res.changes) > 0) {
      this.revokeAllUserSessions(userId);
      return true;
    }
    return false;
  }

  setUserTotp(userId: string, secret: string | null, enabled: boolean): boolean {
    const enc = secret ? encryptJson({ secret }, this.masterKey) : null;
    const res = this.db.sqlite
      .prepare('UPDATE users SET totp_secret_enc = ?, totp_enabled = ? WHERE id = ?')
      .run(enc, enabled ? 1 : 0, userId);
    return Number(res.changes) > 0;
  }

  getUserTotpSecret(userId: string): string | null {
    const row = this.db.sqlite.prepare('SELECT totp_secret_enc FROM users WHERE id = ?').get(userId) as
      | { totp_secret_enc?: string | null }
      | undefined;
    if (!row?.totp_secret_enc) return null;
    try {
      const parsed = decryptJson<{ secret?: string }>(String(row.totp_secret_enc), this.masterKey);
      return typeof parsed.secret === 'string' ? parsed.secret : null;
    } catch {
      return null;
    }
  }

  deleteUser(id: string): boolean {
    this.revokeAllUserSessions(id);
    const res = this.db.sqlite.prepare('DELETE FROM users WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  // --- Revocable Sessions ---
  createSession(input: { userId: string; ip?: string | null; userAgent?: string | null; ttlMs?: number }): SessionRecord {
    const id = `ses_${crypto.randomBytes(16).toString('base64url')}`;
    const now = Date.now();
    const expiresAt = now + (input.ttlMs ?? 7 * 86400_000);
    const ip = input.ip ? input.ip.slice(0, 128) : null;
    const ua = input.userAgent ? input.userAgent.slice(0, 256) : null;
    this.db.sqlite
      .prepare(
        `INSERT INTO sessions (id, user_id, ip, user_agent, created_at, expires_at, last_seen_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`
      )
      .run(id, input.userId, ip, ua, now, expiresAt, now);
    return { id, userId: input.userId, ip, userAgent: ua, createdAt: now, expiresAt, lastSeenAt: now, revokedAt: null };
  }

  getActiveSession(sessionId: string): SessionRecord | null {
    const now = Date.now();
    const row = this.db.sqlite
      .prepare('SELECT * FROM sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?')
      .get(sessionId, now) as Record<string, unknown> | undefined;
    if (!row) return null;
    const lastSeen = Number(row.last_seen_at);
    if (now - lastSeen > 60_000) {
      this.db.sqlite.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, sessionId);
    }
    return {
      id: String(row.id),
      userId: String(row.user_id),
      ip: row.ip ? String(row.ip) : null,
      userAgent: row.user_agent ? String(row.user_agent) : null,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      lastSeenAt: now - lastSeen > 60_000 ? now : lastSeen,
      revokedAt: null,
    };
  }

  listUserSessions(userId: string): SessionRecord[] {
    const now = Date.now();
    const rows = this.db.sqlite
      .prepare('SELECT * FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC')
      .all(userId, now) as Record<string, unknown>[];
    return rows.map((row) => ({
      id: String(row.id),
      userId: String(row.user_id),
      ip: row.ip ? String(row.ip) : null,
      userAgent: row.user_agent ? String(row.user_agent) : null,
      createdAt: Number(row.created_at),
      expiresAt: Number(row.expires_at),
      lastSeenAt: Number(row.last_seen_at),
      revokedAt: null,
    }));
  }

  revokeSession(sessionId: string): boolean {
    const res = this.db.sqlite
      .prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(Date.now(), sessionId);
    return Number(res.changes) > 0;
  }

  revokeAllUserSessions(userId: string): number {
    const res = this.db.sqlite
      .prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(Date.now(), userId);
    return Number(res.changes);
  }

  pruneExpiredSessions(): number {
    const cutoff = Date.now() - 86400_000;
    const res = this.db.sqlite
      .prepare('DELETE FROM sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)')
      .run(cutoff, cutoff);
    return Number(res.changes);
  }

  // --- Security Audit Logs ---
  recordAuditLog(input: {
    actorType: AuditLogRecord['actorType'];
    actorId?: string | null;
    actorLabel?: string | null;
    action: string;
    target?: string | null;
    ip?: string | null;
    status?: AuditLogRecord['status'];
    detail?: Record<string, unknown>;
  }): AuditLogRecord {
    const id = `aud_${crypto.randomBytes(6).toString('hex')}`;
    const ts = Date.now();
    const status = input.status ?? 'ok';
    const detail = input.detail ?? {};
    this.db.sqlite
      .prepare(
        `INSERT INTO security_audit_logs (id, ts, actor_type, actor_id, actor_label, action, target, ip, status, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        ts,
        input.actorType,
        input.actorId ?? null,
        input.actorLabel ?? null,
        input.action,
        input.target ?? null,
        input.ip ?? null,
        status,
        JSON.stringify(detail)
      );
    return {
      id,
      ts,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      actorLabel: input.actorLabel ?? null,
      action: input.action,
      target: input.target ?? null,
      ip: input.ip ?? null,
      status,
      detail,
    };
  }

  listAuditLogs(limit = 100): AuditLogRecord[] {
    const capped = Math.max(1, Math.min(500, limit));
    const rows = this.db.sqlite
      .prepare('SELECT * FROM security_audit_logs ORDER BY ts DESC LIMIT ?')
      .all(capped) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      ts: Number(r.ts),
      actorType: String(r.actor_type) as AuditLogRecord['actorType'],
      actorId: r.actor_id ? String(r.actor_id) : null,
      actorLabel: r.actor_label ? String(r.actor_label) : null,
      action: String(r.action),
      target: r.target ? String(r.target) : null,
      ip: r.ip ? String(r.ip) : null,
      status: String(r.status) as AuditLogRecord['status'],
      detail: JSON.parse(String(r.detail_json || '{}')) as Record<string, unknown>,
    }));
  }

  pruneOldAuditLogs(maxAgeMs: number): number {
    const cutoff = Date.now() - maxAgeMs;
    const res = this.db.sqlite.prepare('DELETE FROM security_audit_logs WHERE ts < ?').run(cutoff);
    return Number(res.changes);
  }

  exportBackupBundle(): string {
    const payload = {
      version: 1,
      exportedAt: Date.now(),
      combos: this.listCombos(),
      endpoints: this.listEndpoints(),
      budgets: this.listBudgets(),
      connections: this.listConnections(),
    };
    return encryptJson(payload, this.masterKey);
  }

  exportPortableBundle(opts: {
    scope: ExportScope;
    passphrase?: string;
    connectionIds?: string[];
    appVersion?: string;
  }): PortableExportEnvelope {
    const allConns = this.listConnections();
    const selectedConns =
      opts.connectionIds && opts.connectionIds.length > 0
        ? allConns.filter((c) => opts.connectionIds!.includes(c.id))
        : allConns;

    const connections: PortableConnectionEntry[] = selectedConns.map((c) => ({
      id: c.id,
      providerId: c.providerId,
      label: c.label,
      priority: c.priority,
      enabled: c.enabled,
      credential: c.credential,
      settings: c.settings,
    }));

    const data: PortableExportData = { connections };
    if (opts.scope === 'full') {
      data.combos = this.listCombos();
      data.endpoints = this.listEndpoints();
      data.budgets = this.listBudgets();
      const channels = this.getSetting<PortableAlertChannelEntry[]>('alert_channels');
      if (Array.isArray(channels)) {
        data.alertChannels = channels;
      }
    }

    const exportedAt = Date.now();
    const pass = opts.passphrase?.trim();
    const encrypted = Boolean(pass && pass.length > 0);
    return {
      format: 'omni-redrouter-export',
      schemaVersion: 1,
      scope: opts.scope,
      encrypted,
      exportedAt,
      appVersion: opts.appVersion ?? '0.1.0',
      payload: encrypted ? encryptWithPassphrase(data, pass!) : data,
    };
  }

  inspectBackupFormat(raw: string | Record<string, unknown>): {
    needsPassphrase: boolean;
    sourceFormat: ParsedBackupBundle['sourceFormat'];
    scope?: ExportScope;
    exportedAt?: number;
  } {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.startsWith('v1:')) {
        return { needsPassphrase: false, sourceFormat: 'legacy-master-key', scope: 'full' };
      }
      if (trimmed.startsWith('omni-p1:')) {
        return { needsPassphrase: true, sourceFormat: 'portable-encrypted' };
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        throw new Error('Unrecognized backup format. Expected an Omni-RedRouter .enc or .json export file.');
      }
      return this.inspectBackupFormat(parsed);
    }

    if (raw && raw.format === 'omni-redrouter-export') {
      const encrypted = raw.encrypted === true || typeof raw.payload === 'string';
      const scope = raw.scope === 'full' ? 'full' : 'accounts';
      return {
        needsPassphrase: encrypted,
        sourceFormat: encrypted ? 'portable-encrypted' : 'portable-json',
        scope,
        exportedAt: typeof raw.exportedAt === 'number' ? raw.exportedAt : undefined,
      };
    }

    if (raw && Array.isArray(raw.connections)) {
      const hasFull = Array.isArray(raw.combos) || Array.isArray(raw.endpoints) || Array.isArray(raw.budgets);
      return {
        needsPassphrase: false,
        sourceFormat: 'portable-json',
        scope: hasFull ? 'full' : 'accounts',
        exportedAt: typeof raw.exportedAt === 'number' ? raw.exportedAt : undefined,
      };
    }

    throw new Error('Unrecognized backup format. Expected an Omni-RedRouter export bundle.');
  }

  parseBackupBundle(raw: string | Record<string, unknown>, passphrase?: string): ParsedBackupBundle {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.startsWith('v1:')) {
        try {
          const decoded = decryptJson<{
            exportedAt?: number;
            connections?: PortableConnectionEntry[];
            combos?: ComboRecord[];
            endpoints?: EndpointRecord[];
            budgets?: BudgetRecord[];
          }>(trimmed, this.masterKey);
          return {
            sourceFormat: 'legacy-master-key',
            scope: 'full',
            exportedAt: Number(decoded.exportedAt ?? Date.now()),
            data: {
              connections: this.normalizePortableConnections(decoded.connections ?? []),
              combos: Array.isArray(decoded.combos) ? decoded.combos : [],
              endpoints: Array.isArray(decoded.endpoints) ? decoded.endpoints : [],
              budgets: Array.isArray(decoded.budgets) ? decoded.budgets : [],
            },
          };
        } catch {
          throw new Error(
            'Could not decrypt legacy backup with this instance master key. Legacy .enc backups only work on the original machine; use a passphrase-encrypted portable export to move between installs.'
          );
        }
      }
      if (trimmed.startsWith('omni-p1:')) {
        const decoded = decryptWithPassphrase<PortableExportData>(trimmed, passphrase ?? '');
        const hasFull = Array.isArray(decoded.combos) || Array.isArray(decoded.endpoints) || Array.isArray(decoded.budgets);
        return {
          sourceFormat: 'portable-encrypted',
          scope: hasFull ? 'full' : 'accounts',
          exportedAt: Date.now(),
          data: {
            connections: this.normalizePortableConnections(decoded.connections ?? []),
            combos: Array.isArray(decoded.combos) ? decoded.combos : undefined,
            endpoints: Array.isArray(decoded.endpoints) ? decoded.endpoints : undefined,
            budgets: Array.isArray(decoded.budgets) ? decoded.budgets : undefined,
            alertChannels: Array.isArray(decoded.alertChannels) ? decoded.alertChannels : undefined,
          },
        };
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        throw new Error('Invalid backup content: expected valid JSON or encrypted bundle text.');
      }
      return this.parseBackupBundle(parsed, passphrase);
    }

    if (raw && raw.format === 'omni-redrouter-export') {
      const scope: ExportScope = raw.scope === 'full' ? 'full' : 'accounts';
      const exportedAt = typeof raw.exportedAt === 'number' ? raw.exportedAt : Date.now();
      const appVersion = typeof raw.appVersion === 'string' ? raw.appVersion : undefined;
      const encrypted = raw.encrypted === true || typeof raw.payload === 'string';
      const decoded = encrypted
        ? decryptWithPassphrase<PortableExportData>(String(raw.payload ?? ''), passphrase ?? '')
        : ((raw.payload ?? {}) as PortableExportData);
      return {
        sourceFormat: encrypted ? 'portable-encrypted' : 'portable-json',
        scope,
        exportedAt,
        appVersion,
        data: {
          connections: this.normalizePortableConnections(decoded.connections ?? []),
          combos: Array.isArray(decoded.combos) ? decoded.combos : undefined,
          endpoints: Array.isArray(decoded.endpoints) ? decoded.endpoints : undefined,
          budgets: Array.isArray(decoded.budgets) ? decoded.budgets : undefined,
          alertChannels: Array.isArray(decoded.alertChannels) ? decoded.alertChannels : undefined,
        },
      };
    }

    if (raw && Array.isArray(raw.connections)) {
      const decoded = raw as unknown as PortableExportData & { exportedAt?: number; appVersion?: string };
      const hasFull = Array.isArray(decoded.combos) || Array.isArray(decoded.endpoints) || Array.isArray(decoded.budgets);
      return {
        sourceFormat: 'portable-json',
        scope: hasFull ? 'full' : 'accounts',
        exportedAt: typeof decoded.exportedAt === 'number' ? decoded.exportedAt : Date.now(),
        appVersion: typeof decoded.appVersion === 'string' ? decoded.appVersion : undefined,
        data: {
          connections: this.normalizePortableConnections(decoded.connections ?? []),
          combos: Array.isArray(decoded.combos) ? decoded.combos : undefined,
          endpoints: Array.isArray(decoded.endpoints) ? decoded.endpoints : undefined,
          budgets: Array.isArray(decoded.budgets) ? decoded.budgets : undefined,
          alertChannels: Array.isArray(decoded.alertChannels) ? decoded.alertChannels : undefined,
        },
      };
    }

    throw new Error('Unrecognized backup format.');
  }

  private normalizePortableConnections(rawList: unknown[]): PortableConnectionEntry[] {
    const out: PortableConnectionEntry[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const providerId = typeof rec.providerId === 'string' ? rec.providerId.trim() : '';
      const label = typeof rec.label === 'string' ? rec.label.trim() : '';
      if (!providerId || !label) continue;
      const credential =
        rec.credential && typeof rec.credential === 'object' && !Array.isArray(rec.credential)
          ? (rec.credential as Record<string, unknown>)
          : {};
      const settings =
        rec.settings && typeof rec.settings === 'object' && !Array.isArray(rec.settings)
          ? (rec.settings as Record<string, unknown>)
          : {};
      out.push({
        id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `conn_${crypto.randomBytes(6).toString('hex')}`,
        providerId,
        label,
        priority: typeof rec.priority === 'number' && Number.isFinite(rec.priority) ? rec.priority : 100,
        enabled: rec.enabled !== false,
        credential,
        settings,
      });
    }
    return out;
  }

  private findMatchingConnection(
    entry: PortableConnectionEntry,
    existing: ConnectionRecord[]
  ): ConnectionRecord | undefined {
    const byId = existing.find((c) => c.id === entry.id);
    if (byId) return byId;
    const key = `${entry.providerId}::${entry.label.toLowerCase()}`;
    return existing.find((c) => `${c.providerId}::${c.label.toLowerCase()}` === key);
  }

  previewImportBundle(parsed: ParsedBackupBundle): ImportPreview {
    const existingConns = this.listConnections();
    const existingCombos = this.listCombos();
    const existingEndpoints = this.listEndpoints();
    const existingBudgets = this.listBudgets();
    const existingAlerts = this.getSetting<PortableAlertChannelEntry[]>('alert_channels') ?? [];

    const byProviderMap = new Map<string, { providerId: string; count: number; conflictCount: number }>();
    const accountItems: ImportPreview['accounts']['items'] = [];
    let accountConflicts = 0;

    for (const c of parsed.data.connections) {
      const conflict = Boolean(this.findMatchingConnection(c, existingConns));
      if (conflict) accountConflicts += 1;
      accountItems.push({
        id: c.id,
        providerId: c.providerId,
        label: c.label,
        enabled: c.enabled,
        conflict,
      });
      const grp = byProviderMap.get(c.providerId) ?? { providerId: c.providerId, count: 0, conflictCount: 0 };
      grp.count += 1;
      if (conflict) grp.conflictCount += 1;
      byProviderMap.set(c.providerId, grp);
    }

    const combos = parsed.data.combos ?? [];
    const comboConflicts = combos.filter((c) => existingCombos.some((e) => e.id === c.id || e.name === c.name)).length;

    const endpoints = parsed.data.endpoints ?? [];
    const endpointConflicts = endpoints.filter((ep) => existingEndpoints.some((e) => e.id === ep.id || e.slug === ep.slug)).length;

    const budgets = parsed.data.budgets ?? [];
    const budgetConflicts = budgets.filter((b) =>
      existingBudgets.some((e) => e.id === b.id || (e.scopeKind === b.scopeKind && e.scopeId === b.scopeId))
    ).length;

    const alertChannels = parsed.data.alertChannels ?? [];
    const alertConflicts = alertChannels.filter((a) => existingAlerts.some((e) => e.id === a.id || e.url === a.url)).length;

    return {
      sourceFormat: parsed.sourceFormat,
      scope: parsed.scope,
      exportedAt: parsed.exportedAt,
      appVersion: parsed.appVersion,
      accounts: {
        total: accountItems.length,
        newCount: accountItems.length - accountConflicts,
        conflictCount: accountConflicts,
        byProvider: Array.from(byProviderMap.values()).sort((a, b) => b.count - a.count),
        items: accountItems,
      },
      combos: {
        total: combos.length,
        newCount: combos.length - comboConflicts,
        conflictCount: comboConflicts,
      },
      endpoints: {
        total: endpoints.length,
        newCount: endpoints.length - endpointConflicts,
        conflictCount: endpointConflicts,
      },
      budgets: {
        total: budgets.length,
        newCount: budgets.length - budgetConflicts,
        conflictCount: budgetConflicts,
      },
      alertChannels: {
        total: alertChannels.length,
        newCount: alertChannels.length - alertConflicts,
        conflictCount: alertConflicts,
      },
    };
  }

  importBackupData(parsed: ParsedBackupBundle, mode: ImportConflictMode): ImportResult {
    const result: ImportResult = {
      mode,
      scope: parsed.scope,
      accounts: { imported: 0, updated: 0, skipped: 0 },
      combos: { imported: 0, updated: 0, skipped: 0 },
      endpoints: { imported: 0, updated: 0, skipped: 0 },
      budgets: { imported: 0, updated: 0, skipped: 0 },
      alertChannels: { imported: 0, updated: 0, skipped: 0 },
    };

    this.db.sqlite.exec('BEGIN');
    try {
      // 1. Connections / Accounts
      if (mode === 'replace') {
        this.db.sqlite.prepare('DELETE FROM connections').run();
      }
      const existingConns = this.listConnections();
      for (const entry of parsed.data.connections) {
        const match = mode === 'replace' ? undefined : this.findMatchingConnection(entry, existingConns);
        if (match) {
          if (mode === 'skip') {
            result.accounts.skipped += 1;
            continue;
          }
          this.updateConnection(match.id, {
            label: entry.label,
            priority: entry.priority,
            enabled: entry.enabled,
            credential: entry.credential,
            settings: entry.settings,
          });
          result.accounts.updated += 1;
        } else {
          const created = this.createConnection({
            id: entry.id,
            providerId: entry.providerId,
            label: entry.label,
            priority: entry.priority,
            enabled: entry.enabled,
            credential: entry.credential,
            settings: entry.settings,
          });
          existingConns.push(created);
          result.accounts.imported += 1;
        }
      }

      // 2. Full-scope sections (combos, endpoints, budgets, alert channels)
      if (parsed.scope === 'full') {
        if (parsed.data.combos) {
          if (mode === 'replace') {
            this.db.sqlite.prepare('DELETE FROM combos').run();
          }
          for (const c of parsed.data.combos) {
            const match = mode === 'replace' ? null : this.getComboByName(c.id) ?? this.getComboByName(c.name);
            if (match) {
              if (mode === 'skip') {
                result.combos.skipped += 1;
                continue;
              }
              this.upsertCombo({
                id: match.id,
                name: c.name,
                description: c.description,
                strategy: c.strategy,
                stickySession: c.stickySession,
                continuationMode: c.continuationMode,
                steps: c.steps,
                enabled: c.enabled,
              });
              result.combos.updated += 1;
            } else {
              this.upsertCombo({
                id: c.id,
                name: c.name,
                description: c.description,
                strategy: c.strategy,
                stickySession: c.stickySession,
                continuationMode: c.continuationMode,
                steps: c.steps,
                enabled: c.enabled,
              });
              result.combos.imported += 1;
            }
          }
        }

        if (parsed.data.endpoints) {
          if (mode === 'replace') {
            this.db.sqlite.prepare("DELETE FROM endpoints WHERE slug != 'default'").run();
          }
          for (const ep of parsed.data.endpoints) {
            const match = mode === 'replace' ? (ep.slug === 'default' ? this.getEndpointBySlug('default') : null) : this.getEndpointBySlug(ep.id) ?? this.getEndpointBySlug(ep.slug);
            if (match) {
              if (mode === 'skip') {
                result.endpoints.skipped += 1;
                continue;
              }
              this.upsertEndpoint({
                id: match.id,
                slug: ep.slug,
                name: ep.name,
                defaultModel: ep.defaultModel,
                surfaces: ep.surfaces,
                allowedModels: ep.allowedModels,
                aliases: ep.aliases,
                middleware: ep.middleware,
                continuationMode: ep.continuationMode,
                enabled: ep.enabled,
              });
              result.endpoints.updated += 1;
            } else {
              this.upsertEndpoint({
                id: ep.id,
                slug: ep.slug,
                name: ep.name,
                defaultModel: ep.defaultModel,
                surfaces: ep.surfaces,
                allowedModels: ep.allowedModels,
                aliases: ep.aliases,
                middleware: ep.middleware,
                continuationMode: ep.continuationMode,
                enabled: ep.enabled,
              });
              result.endpoints.imported += 1;
            }
          }
        }

        if (parsed.data.budgets) {
          if (mode === 'replace') {
            this.db.sqlite.prepare('DELETE FROM budgets').run();
          }
          const existingBudgets = this.listBudgets();
          for (const b of parsed.data.budgets) {
            const match =
              mode === 'replace'
                ? undefined
                : existingBudgets.find((e) => e.id === b.id || (e.scopeKind === b.scopeKind && e.scopeId === b.scopeId));
            if (match) {
              if (mode === 'skip') {
                result.budgets.skipped += 1;
                continue;
              }
              this.upsertBudget({
                id: match.id,
                scopeKind: b.scopeKind,
                scopeId: b.scopeId,
                mode: b.mode,
                drainAt: b.drainAt,
                windows: b.windows,
                enabled: b.enabled,
              });
              result.budgets.updated += 1;
            } else {
              const created = this.upsertBudget({
                id: b.id,
                scopeKind: b.scopeKind,
                scopeId: b.scopeId,
                mode: b.mode,
                drainAt: b.drainAt,
                windows: b.windows,
                enabled: b.enabled,
              });
              existingBudgets.push(created);
              result.budgets.imported += 1;
            }
          }
        }

        if (parsed.data.alertChannels) {
          const existingAlerts = mode === 'replace' ? [] : [...(this.getSetting<PortableAlertChannelEntry[]>('alert_channels') ?? [])];
          for (const ch of parsed.data.alertChannels) {
            const idx = existingAlerts.findIndex((e) => e.id === ch.id || e.url === ch.url);
            if (idx >= 0) {
              if (mode === 'skip') {
                result.alertChannels.skipped += 1;
                continue;
              }
              existingAlerts[idx] = ch;
              result.alertChannels.updated += 1;
            } else {
              existingAlerts.push(ch);
              result.alertChannels.imported += 1;
            }
          }
          this.setSetting('alert_channels', existingAlerts);
        }
      }

      this.db.sqlite.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.sqlite.exec('ROLLBACK');
      throw err;
    }
  }
}
