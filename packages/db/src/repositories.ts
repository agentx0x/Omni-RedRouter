import crypto from 'node:crypto';
import type { OmniDatabase } from './client.ts';
import { decryptJson, encryptJson, generateApiKey, hashApiKey, hashPassword, verifyPassword } from './crypto.ts';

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
  createdAt: number;
  updatedAt: number;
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
  expiresAt: number | null;
  enabled: boolean;
  lastUsedAt: number | null;
  createdAt: number;
}

export interface BudgetWindowSpec {
  id: string;
  kind: 'rate' | 'rolling' | 'calendar' | 'concurrency';
  unit: 'tokens' | 'requests' | 'usd' | 'concurrent';
  limit: number;
  periodSeconds?: number; // for rate/rolling (e.g. 60, 18000 for 5h)
  calendarPeriod?: 'day' | 'week' | 'month';
  resetTimeUtc?: string; // "00:00"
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
    return rows.map((r) => this.mapConnection(r));
  }

  getConnection(id: string): ConnectionRecord | null {
    const row = this.db.sqlite.prepare('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.mapConnection(row) : null;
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
    const res = this.db.sqlite.prepare('DELETE FROM connections WHERE id = ?').run(id);
    return Number(res.changes) > 0;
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

  createApiKey(input: { label: string; endpointId?: string | null; scopes?: string[]; expiresAt?: number | null }): {
    record: ApiKeyRecord;
    rawKey: string;
  } {
    const { raw, prefix, hash } = generateApiKey();
    const id = `key_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    this.db.sqlite
      .prepare(
        `INSERT INTO api_keys (id, endpoint_id, label, key_prefix, key_hash, scopes_json, expires_at, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`
      )
      .run(id, input.endpointId ?? null, input.label, prefix, hash, JSON.stringify(input.scopes ?? ['chat']), input.expiresAt ?? null, now);
    const row = this.db.sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>;
    return { record: this.mapApiKey(row), rawKey: raw };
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

  listUsers(): Array<{ id: string; username: string; role: 'admin' | 'operator' | 'viewer'; createdAt: number }> {
    const rows = this.db.sqlite.prepare('SELECT id, username, role, created_at FROM users ORDER BY created_at ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      id: String(r.id),
      username: String(r.username),
      role: String(r.role) as 'admin' | 'operator' | 'viewer',
      createdAt: Number(r.created_at),
    }));
  }

  createUser(input: { username: string; password: string; role: 'admin' | 'operator' | 'viewer' }) {
    const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    this.db.sqlite
      .prepare('INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.username.trim().toLowerCase(), hashPassword(input.password), input.role, now);
    return { id, username: input.username.trim().toLowerCase(), role: input.role, createdAt: now };
  }

  verifyUserLogin(username: string, password: string): { id: string; username: string; role: 'admin' | 'operator' | 'viewer' } | null {
    const row = this.db.sqlite
      .prepare('SELECT id, username, password_hash, role FROM users WHERE username = ?')
      .get(username.trim().toLowerCase()) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (!verifyPassword(password, String(row.password_hash))) return null;
    return {
      id: String(row.id),
      username: String(row.username),
      role: String(row.role) as 'admin' | 'operator' | 'viewer',
    };
  }

  deleteUser(id: string): boolean {
    const res = this.db.sqlite.prepare('DELETE FROM users WHERE id = ?').run(id);
    return Number(res.changes) > 0;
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
}
