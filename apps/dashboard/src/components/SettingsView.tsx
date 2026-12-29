import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserPlus,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, type UpdateStatusResponse } from '../lib/api';
import { PortabilityPanel } from './PortabilityPanel';
import { SecurityCenterPanel } from './SecurityCenterPanel';
import { TunnelPanel } from './TunnelPanel';
import { UpdateChangelogView, UpdateProgressView } from './UpdateBeacon';

type UserRole = 'admin' | 'operator' | 'viewer';
type HookType = 'discord' | 'telegram' | 'webhook';

interface UserItem {
  id: string;
  username: string;
  role: UserRole | string;
}

interface AlertChannel {
  id: string;
  type: HookType | string;
  url: string;
  enabled: boolean;
}

interface HealthData {
  status: string;
  version: string;
  startedAt?: number;
  uptimeSec: number;
  memoryRssMb: number;
  heapUsedMb: number;
  providersLoaded: number;
  connectionsCount: number;
}

interface CacheStats {
  entries: number;
  maxEntries: number;
  hits: number;
  misses: number;
}

const ROLE_META: Record<UserRole, { label: string; hint: string; badgeCls: string }> = {
  admin: { label: 'Admin', hint: 'Full access', badgeCls: 'bg-red-500/15 text-red-300' },
  operator: { label: 'Operator', hint: 'Routes and keys', badgeCls: 'bg-amber-500/15 text-amber-300' },
  viewer: { label: 'Viewer', hint: 'Read-only', badgeCls: 'bg-sky-500/15 text-sky-300' },
};

const HOOK_META: Record<HookType, { label: string; placeholder: string }> = {
  discord: { label: 'Discord', placeholder: 'https://discord.com/api/webhooks/...' },
  telegram: { label: 'Telegram', placeholder: 'https://api.telegram.org/bot<TOKEN>/sendMessage?chat_id=...' },
  webhook: { label: 'HTTP webhook', placeholder: 'https://hooks.example.com/omni-alerts' },
};

const ACTIVE_UPDATE_PHASES = new Set([
  'backing_up',
  'fetching',
  'pulling',
  'installing',
  'building',
  'restarting',
]);

function formatUptime(sec?: number): string {
  if (sec == null) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${sec % 60}s`;
}

function formatRelativeTime(ts?: number | null): string {
  if (!ts) return 'Never';
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (sec < 60) return 'Just now';
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

export function SettingsView({ onSessionInvalidated }: { onSessionInvalidated?: () => void } = {}) {
  const qc = useQueryClient();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<UserRole>('operator');
  const [addingUser, setAddingUser] = useState(false);

  const [hookType, setHookType] = useState<HookType>('discord');
  const [hookUrl, setHookUrl] = useState('');
  const [savingHook, setSavingHook] = useState(false);

  const [mcpTools, setMcpTools] = useState<Array<{ name: string; description: string }> | null>(null);
  const [mcpTesting, setMcpTesting] = useState(false);
  const [metricsText, setMetricsText] = useState<string | null>(null);
  const [metricsOpen, setMetricsOpen] = useState(false);
  const [metricsLoading, setMetricsLoading] = useState(false);

  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [showUpdateLogs, setShowUpdateLogs] = useState(false);
  const [autoStash, setAutoStash] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:20128';

  const healthQ = useQuery({
    queryKey: ['health'],
    queryFn: () => apiFetch<HealthData>('/api/health'),
    refetchInterval: 8000,
  });

  const usersQ = useQuery({
    queryKey: ['users'],
    queryFn: () => apiFetch<{ users: UserItem[] }>('/api/admin/users'),
  });

  const cacheQ = useQuery({
    queryKey: ['cache'],
    queryFn: () => apiFetch<CacheStats>('/api/admin/cache'),
    refetchInterval: 6000,
  });

  const alertsQ = useQuery({
    queryKey: ['alerts'],
    queryFn: () => apiFetch<{ channels: AlertChannel[] }>('/api/admin/alerts'),
  });

  const updateQ = useQuery({
    queryKey: ['update-status'],
    queryFn: () => apiFetch<UpdateStatusResponse>('/api/admin/update/status'),
    refetchInterval: (q) => {
      const phase = q.state.data?.job.phase;
      return phase && ACTIVE_UPDATE_PHASES.has(phase) ? 1200 : 30_000;
    },
  });

  const users = usersQ.data?.users ?? [];
  const channels = alertsQ.data?.channels ?? [];
  const cache = cacheQ.data;
  const health = healthQ.data;
  const updateStatus = updateQ.data;
  const updateCheck = updateStatus?.check ?? null;
  const updateJob = updateStatus?.job;
  const isUpdating = Boolean(updateJob && ACTIVE_UPDATE_PHASES.has(updateJob.phase));

  const cacheHitRate = useMemo(() => {
    const total = (cache?.hits ?? 0) + (cache?.misses ?? 0);
    if (total === 0) return '—';
    return `${Math.round(((cache?.hits ?? 0) / total) * 100)}%`;
  }, [cache]);

  const cacheFillPct = useMemo(() => {
    if (!cache || cache.maxEntries <= 0) return 0;
    return Math.min(100, Math.round((cache.entries / cache.maxEntries) * 100));
  }, [cache]);

  const mcpSnippet = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'omni-redrouter': {
              url: `${origin}/mcp`,
              transport: 'http',
            },
          },
        },
        null,
        2
      ),
    [origin]
  );

  const copyText = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success(label);
      window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1800);
    } catch {
      toast.error('Clipboard permission denied');
    }
  };

  const handleManualUpdateCheck = async () => {
    setCheckingUpdate(true);
    try {
      const res = await apiFetch<UpdateStatusResponse>('/api/admin/update/check', { method: 'POST' });
      void qc.setQueryData(['update-status'], res);
      if (res.check?.error) {
        toast.error(res.check.error);
      } else if (res.check?.updateAvailable) {
        toast.success(`Update available: ${res.check.latestRef ?? 'new commits'}`);
      } else {
        toast.success(`You are on the latest version (v${res.currentVersion})`);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to check for updates');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleToggleAutoCheck = async (enabled: boolean) => {
    try {
      await apiFetch('/api/admin/update/settings', {
        method: 'POST',
        body: JSON.stringify({ autoCheckEnabled: enabled }),
      });
      void qc.invalidateQueries({ queryKey: ['update-status'] });
      toast.success(enabled ? 'Automatic GitHub update checks enabled' : 'Automatic update checks paused');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to update setting');
    }
  };

  const handleApplyUpdate = async () => {
    setApplyingUpdate(true);
    try {
      await apiFetch('/api/admin/update/apply', {
        method: 'POST',
        body: JSON.stringify({ autoStash }),
      });
      toast.info('Update started. Backing up database and pulling latest code...');
      void qc.invalidateQueries({ queryKey: ['update-status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start update');
    } finally {
      setApplyingUpdate(false);
    }
  };

  const handleAddUser = async () => {
    const cleanUser = username.trim();
    if (!cleanUser || password.length < 8) {
      toast.error('Enter a username and a password (at least 8 characters)');
      return;
    }
    setAddingUser(true);
    try {
      await apiFetch('/api/admin/users', {
        method: 'POST',
        body: JSON.stringify({ username: cleanUser, password, role }),
      });
      toast.success(`Added ${role}: ${cleanUser}`);
      setUsername('');
      setPassword('');
      void qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to create user');
    } finally {
      setAddingUser(false);
    }
  };

  const handleDeleteUser = async (u: UserItem) => {
    try {
      await apiFetch(`/api/admin/users/${u.id}`, { method: 'DELETE' });
      toast.success(`Removed user ${u.username}`);
      void qc.invalidateQueries({ queryKey: ['users'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to delete user');
    }
  };

  const saveAlertChannels = async (next: AlertChannel[], successMsg: string) => {
    setSavingHook(true);
    try {
      await apiFetch('/api/admin/alerts', {
        method: 'POST',
        body: JSON.stringify({ channels: next }),
      });
      toast.success(successMsg);
      void qc.invalidateQueries({ queryKey: ['alerts'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save alert channels');
    } finally {
      setSavingHook(false);
    }
  };

  const handleAddHook = async () => {
    const clean = hookUrl.trim();
    if (!clean) {
      toast.error('Enter a webhook URL');
      return;
    }
    const next: AlertChannel[] = [
      ...channels,
      { id: `al_${Date.now()}`, type: hookType, url: clean, enabled: true },
    ];
    await saveAlertChannels(next, `Added ${HOOK_META[hookType].label} channel`);
    setHookUrl('');
  };

  const handleToggleHook = async (id: string) => {
    const target = channels.find((c) => c.id === id);
    if (!target) return;
    const next = channels.map((c) => (c.id === id ? { ...c, enabled: !c.enabled } : c));
    await saveAlertChannels(next, target.enabled ? 'Channel paused' : 'Channel resumed');
  };

  const handleDeleteHook = async (id: string) => {
    const next = channels.filter((c) => c.id !== id);
    await saveAlertChannels(next, 'Channel removed');
  };

  const handlePingMcp = async () => {
    setMcpTesting(true);
    try {
      const res = await apiFetch<{
        result?: { tools?: Array<{ name: string; description: string }> };
        error?: { message?: string };
      }>('/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      if (res.error) throw new Error(res.error.message ?? 'MCP error');
      const tools = res.result?.tools ?? [];
      setMcpTools(tools);
      toast.success(`MCP bridge responded with ${tools.length} tools`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to ping /mcp');
    } finally {
      setMcpTesting(false);
    }
  };

  const handleToggleMetrics = async () => {
    if (metricsOpen) {
      setMetricsOpen(false);
      return;
    }
    setMetricsLoading(true);
    setMetricsOpen(true);
    try {
      const res = await fetch('/metrics');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setMetricsText(await res.text());
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load /metrics');
    } finally {
      setMetricsLoading(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Compact Runtime Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
          <span className="font-medium text-zinc-100">Gateway v{health?.version ?? updateStatus?.currentVersion ?? '0.1.0'}</span>
          <span className="text-zinc-400">
            RAM <strong className="font-mono font-medium text-zinc-200 tabular-nums">{health?.memoryRssMb ?? '—'} MB</strong>
          </span>
          <span className="text-zinc-400">
            Uptime <strong className="font-mono font-medium text-zinc-200 tabular-nums">{formatUptime(health?.uptimeSec)}</strong>
          </span>
          <span className="text-zinc-400">
            Providers <strong className="font-mono font-medium text-zinc-200 tabular-nums">{health?.providersLoaded ?? '—'}</strong>
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            void qc.invalidateQueries({ queryKey: ['health'] });
            void qc.invalidateQueries({ queryKey: ['cache'] });
            void qc.invalidateQueries({ queryKey: ['update-status'] });
          }}
          className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
        >
          <RefreshCw className="h-3 w-3" /> Refresh
        </button>
      </div>

      {/* Main 2-Column Grid */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Left Column: Remote Tunnels, Security Policy, System Updates, Access & Alerts */}
        <div className="space-y-4">
          {/* Remote Access & Safe Tunnels (Cloudflare + Tailscale) */}
          <TunnelPanel />

          {/* Security Center (Zero-Bypass Policy, 2FA, Sessions & Audit Log) */}
          <SecurityCenterPanel onSessionInvalidated={onSessionInvalidated} />

          {/* System Updates (Manual Check + 1-Click Safe Update) */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-zinc-100">System updates</h2>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
                  <span className="font-mono text-zinc-200">
                    v{updateStatus?.currentVersion ?? health?.version ?? '0.1.0'}
                    {updateCheck?.currentCommit ? ` (${updateCheck.currentCommit})` : ''}
                  </span>
                  <span>Mode: {updateStatus?.installMode === 'docker' ? 'Docker' : updateStatus?.installMode === 'git' ? 'Git' : 'Standalone'}</span>
                  <span>Checked: {formatRelativeTime(updateCheck?.checkedAt)}</span>
                </div>
              </div>
              <button
                type="button"
                disabled={checkingUpdate || isUpdating}
                onClick={() => void handleManualUpdateCheck()}
                className="omni-press inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
              >
                {checkingUpdate ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                {checkingUpdate ? 'Checking...' : 'Check for updates'}
              </button>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-3 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-2 text-zinc-300">
                <input
                  type="checkbox"
                  checked={updateStatus?.autoCheckEnabled !== false}
                  onChange={(e) => void handleToggleAutoCheck(e.target.checked)}
                  className="rounded border-zinc-700 accent-red-600"
                />
                Automatically check GitHub for new releases & commits
              </label>
              {updateStatus?.repo && (
                <a
                  href={`https://github.com/${updateStatus.repo}`}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-zinc-400 hover:text-zinc-200"
                >
                  {updateStatus.repo}
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            {updateCheck?.error && (
              <div className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                {updateCheck.error}
              </div>
            )}

            {updateCheck && !updateCheck.error && !updateCheck.updateAvailable && !isUpdating && (
              <div className="mt-3 flex items-center gap-2 rounded-lg bg-zinc-950 px-3 py-2 text-xs text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                <span>Omni-RedRouter is up to date.</span>
              </div>
            )}

            {updateCheck?.updateAvailable && (
              <div className="mt-3 space-y-3 border-t border-zinc-800 pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-medium text-zinc-100">
                    {updateCheck.title ?? 'Update ready'}
                    {updateCheck.latestRef && (
                      <span className="ml-2 rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[11px] text-red-300">
                        {updateCheck.latestRef}
                      </span>
                    )}
                  </div>
                  {updateCheck.releaseUrl && (
                    <a
                      href={updateCheck.releaseUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
                    >
                      GitHub diff <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>

                {updateJob && (isUpdating || updateJob.phase === 'failed') ? (
                  <UpdateProgressView
                    job={updateJob}
                    reconnecting={updateJob.phase === 'restarting'}
                    showLogs={showUpdateLogs}
                    onToggleLogs={() => setShowUpdateLogs((v) => !v)}
                  />
                ) : (
                  <UpdateChangelogView check={updateCheck} />
                )}

                {updateJob?.phase === 'failed' && updateJob.dirtyFiles.length > 0 && (
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                    <input
                      type="checkbox"
                      checked={autoStash}
                      onChange={(e) => setAutoStash(e.target.checked)}
                      className="rounded border-zinc-700 accent-red-600"
                    />
                    Auto-stash local tracked edits before updating
                  </label>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] text-zinc-400">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    Auto-snapshots SQLite DB; preserves accounts & plugins
                  </span>
                  {updateStatus?.canSelfUpdate ? (
                    <button
                      type="button"
                      disabled={applyingUpdate || isUpdating}
                      onClick={() => void handleApplyUpdate()}
                      className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                    >
                      {applyingUpdate || isUpdating ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <ArrowUpCircle className="h-3.5 w-3.5" />
                      )}
                      {isUpdating ? 'Updating...' : 'Update now'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(
                          'docker-update',
                          'docker compose pull && docker compose up -d',
                          'Copied Docker update command'
                        )
                      }
                      className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                    >
                      {copiedId === 'docker-update' ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      Copy Docker update
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* Users & RBAC */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-zinc-100">Users and access control</h2>
              <span className="text-xs text-zinc-500">{users.length} users</span>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-1.5 rounded-lg bg-zinc-950 p-1">
              {(['admin', 'operator', 'viewer'] as const).map((r) => {
                const meta = ROLE_META[r];
                const selected = role === r;
                return (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setRole(r)}
                    title={meta.hint}
                    className={`rounded-md px-2.5 py-1.5 text-center text-xs font-medium transition-colors ${
                      selected ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                aria-label="Username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username"
                className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60 sm:col-span-5"
              />
              <div className="relative sm:col-span-4">
                <input
                  aria-label="Password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleAddUser();
                  }}
                  placeholder="Password (8+)"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-8 pl-3 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                >
                  {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={addingUser}
                onClick={() => void handleAddUser()}
                className="omni-press inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50 sm:col-span-3"
              >
                <UserPlus className="h-3.5 w-3.5 shrink-0" /> Add user
              </button>
            </div>

            <div className="mt-4 divide-y divide-zinc-800 border-t border-zinc-800">
              {users.length === 0 ? (
                <p className="pt-4 text-xs text-zinc-500">
                  Add an admin account to require login for the dashboard.
                </p>
              ) : (
                users.map((u) => {
                  const rm = ROLE_META[(u.role as UserRole) in ROLE_META ? (u.role as UserRole) : 'viewer'];
                  return (
                    <div key={u.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="truncate font-medium text-zinc-100">{u.username}</span>
                        <span className={`shrink-0 rounded-md px-2 py-0.5 text-[11px] font-medium ${rm.badgeCls}`}>
                          {rm.label}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteUser(u)}
                        aria-label={`Delete ${u.username}`}
                        className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* Alert Webhooks */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-zinc-100">Alert webhooks</h2>
              <span className="text-xs text-zinc-500">{channels.length} channels</span>
            </div>

            <div className="mt-3 inline-flex rounded-lg bg-zinc-950 p-1">
              {(['discord', 'telegram', 'webhook'] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setHookType(t)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    hookType === t ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {HOOK_META[t].label}
                </button>
              ))}
            </div>

            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="Webhook URL"
                value={hookUrl}
                onChange={(e) => setHookUrl(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAddHook();
                }}
                placeholder={HOOK_META[hookType].placeholder}
                className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
              <button
                type="button"
                disabled={savingHook}
                onClick={() => void handleAddHook()}
                className="omni-press inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Add channel
              </button>
            </div>

            <div className="mt-4 divide-y divide-zinc-800 border-t border-zinc-800">
              {channels.length === 0 ? (
                <p className="pt-4 text-xs text-zinc-500">
                  Receive alerts on Discord, Telegram, or HTTP when failovers or quota caps trigger.
                </p>
              ) : (
                channels.map((ch) => {
                  const hm = HOOK_META[(ch.type as HookType) in HOOK_META ? (ch.type as HookType) : 'webhook'];
                  return (
                    <div
                      key={ch.id}
                      className={`flex items-center justify-between gap-2 py-2.5 text-xs ${ch.enabled ? '' : 'opacity-60'}`}
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <span className="shrink-0 font-medium text-zinc-300">{hm.label}</span>
                        <span className="truncate font-mono text-[11px] text-zinc-400">{ch.url}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => void handleToggleHook(ch.id)}
                          title={ch.enabled ? 'Pause channel' : 'Resume channel'}
                          aria-label={ch.enabled ? 'Pause channel' : 'Resume channel'}
                          className="rounded-lg p-1.5 text-zinc-400 hover:text-zinc-100"
                        >
                          {ch.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 text-emerald-400" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteHook(ch.id)}
                          aria-label="Remove channel"
                          className="rounded-lg p-1.5 text-zinc-500 hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>
        </div>

        {/* Right Column: Portable Backup/Import + Cache, MCP & Metrics */}
        <div className="space-y-4">
          {/* Portable Backup, Export & Import */}
          <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <div className="mb-4">
              <h2 className="text-sm font-semibold text-zinc-100">Accounts and backup export / import</h2>
              <p className="mt-0.5 text-xs text-zinc-400">
                Export connected accounts or your entire configuration into a portable file and restore it anytime without retyping credentials.
              </p>
            </div>
            <PortabilityPanel initialTab="export" initialScope="accounts" allowFullScope={true} />
          </section>

          {/* Flat Divided Cache + MCP + Metrics Panel */}
          <section className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-900/60">
            {/* Response Cache */}
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-zinc-100">Response cache</h2>
                <span className="font-mono text-xs text-zinc-400 tabular-nums">
                  {cache?.entries ?? 0} / {cache?.maxEntries ?? 500}
                </span>
              </div>

              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-zinc-800">
                <div className="h-full rounded-full bg-emerald-500 transition-all duration-300" style={{ width: `${cacheFillPct}%` }} />
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-zinc-400">
                <span>
                  Hits <strong className="font-mono font-medium text-emerald-400 tabular-nums">{cache?.hits ?? 0}</strong>
                </span>
                <span>
                  Misses <strong className="font-mono font-medium text-zinc-200 tabular-nums">{cache?.misses ?? 0}</strong>
                </span>
                <span>
                  Hit rate <strong className="font-mono font-medium text-zinc-200 tabular-nums">{cacheHitRate}</strong>
                </span>
              </div>
            </div>

            {/* MCP Bridge */}
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-zinc-100">MCP bridge</h2>
                  <div className="mt-0.5 truncate font-mono text-xs text-zinc-500">POST {origin}/mcp</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={mcpTesting}
                    onClick={() => void handlePingMcp()}
                    className="omni-press inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
                  >
                    <Zap className="h-3.5 w-3.5 text-emerald-400" />
                    {mcpTesting ? 'Pinging...' : 'Ping MCP'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyText('mcp-cfg', mcpSnippet, 'Copied MCP config')}
                    className="omni-press inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                  >
                    {copiedId === 'mcp-cfg' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    Config
                  </button>
                </div>
              </div>

              {mcpTools && (
                <div className="mt-3 space-y-2 border-t border-zinc-800/80 pt-3">
                  {mcpTools.map((t) => (
                    <div key={t.name} className="text-xs">
                      <code className="font-mono font-medium text-zinc-100">{t.name}</code>
                      <p className="mt-0.5 text-zinc-400">{t.description}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Prometheus Metrics */}
            <div className="p-5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold text-zinc-100">Prometheus metrics</h2>
                  <div className="mt-0.5 truncate font-mono text-xs text-zinc-500">GET {origin}/metrics</div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleToggleMetrics()}
                    className="omni-press whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                  >
                    {metricsOpen ? 'Hide' : 'Preview'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyText('metrics-url', `${origin}/metrics`, 'Copied metrics URL')}
                    className="omni-press inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                  >
                    {copiedId === 'metrics-url' ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                    URL
                  </button>
                </div>
              </div>

              {metricsOpen && (
                <pre className="mt-3 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-3 font-mono text-[11px] text-emerald-300">
                  {metricsLoading ? 'Loading /metrics...' : metricsText || 'No metrics returned.'}
                </pre>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
