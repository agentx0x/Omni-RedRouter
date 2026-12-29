export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  label TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'healthy',
  credential_enc TEXT NOT NULL,
  settings_json TEXT NOT NULL DEFAULT '{}',
  last_error TEXT,
  cooldown_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_connections_provider ON connections(provider_id, enabled, priority);

CREATE TABLE IF NOT EXISTS combos (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  strategy TEXT NOT NULL DEFAULT 'priority',
  sticky_session INTEGER NOT NULL DEFAULT 1,
  continuation_mode TEXT NOT NULL DEFAULT 'full',
  steps_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS endpoints (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  default_model TEXT NOT NULL DEFAULT '',
  surfaces_json TEXT NOT NULL DEFAULT '{"openai":true,"anthropic":true,"responses":false,"gemini":false}',
  allowed_models_json TEXT NOT NULL DEFAULT '[]',
  aliases_json TEXT NOT NULL DEFAULT '{}',
  middleware_json TEXT NOT NULL DEFAULT '{"rtk":true,"caveman":"off","ponytail":"off","systemPrefix":""}',
  continuation_mode TEXT NOT NULL DEFAULT 'full',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT,
  label TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL DEFAULT '["chat"]',
  allowed_ips_json TEXT NOT NULL DEFAULT '[]',
  expires_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'hard',
  drain_at REAL NOT NULL DEFAULT 0.85,
  windows_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_budgets_scope ON budgets(scope_kind, scope_id, enabled);

CREATE TABLE IF NOT EXISTS quota_snapshots (
  connection_id TEXT NOT NULL,
  window_key TEXT NOT NULL,
  used REAL NOT NULL DEFAULT 0,
  limit_val REAL NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'tokens',
  reset_at INTEGER,
  inferred INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (connection_id, window_key)
);

CREATE TABLE IF NOT EXISTS request_logs (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  endpoint_id TEXT,
  api_key_id TEXT,
  requested_model TEXT NOT NULL,
  served_provider TEXT,
  served_connection_id TEXT,
  served_model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  estimated_list_usd REAL NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  total_ms INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  error_class TEXT,
  attempts_json TEXT NOT NULL DEFAULT '[]',
  metadata_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_request_logs_ts ON request_logs(ts DESC);

CREATE TABLE IF NOT EXISTS usage_buckets (
  minute_ts INTEGER NOT NULL,
  connection_id TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  api_key_id TEXT NOT NULL DEFAULT '',
  endpoint_id TEXT NOT NULL DEFAULT '',
  requests INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  failovers INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  saved_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  estimated_list_usd REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (minute_ts, connection_id, model, api_key_id, endpoint_id)
);

CREATE INDEX IF NOT EXISTS idx_usage_buckets_ts ON usage_buckets(minute_ts DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  totp_secret_enc TEXT,
  totp_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS security_audit_logs (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_label TEXT,
  action TEXT NOT NULL,
  target TEXT,
  ip TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  detail_json TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_security_audit_ts ON security_audit_logs(ts DESC);

CREATE TABLE IF NOT EXISTS provider_models (
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  context_window INTEGER,
  source TEXT NOT NULL DEFAULT 'fetched',
  discovered_at INTEGER NOT NULL,
  PRIMARY KEY (provider_id, model_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_models_provider ON provider_models(provider_id);

CREATE TABLE IF NOT EXISTS connection_model_health (
  connection_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'untested',
  disabled INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  error_class TEXT,
  last_error TEXT,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (connection_id, model_id)
);

CREATE INDEX IF NOT EXISTS idx_conn_model_health_provider ON connection_model_health(provider_id, model_id);
CREATE INDEX IF NOT EXISTS idx_conn_model_health_disabled ON connection_model_health(disabled);
`;

export const MIGRATION_STATEMENTS: string[] = [
  "ALTER TABLE users ADD COLUMN totp_secret_enc TEXT",
  "ALTER TABLE users ADD COLUMN totp_enabled INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE api_keys ADD COLUMN allowed_ips_json TEXT NOT NULL DEFAULT '[]'",
];
