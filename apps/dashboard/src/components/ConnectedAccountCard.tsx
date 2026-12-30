import { useEffect, useRef, useState } from 'react';
import { Check, Gauge, Globe, Loader2, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, type OverviewData } from '../lib/api';

type ConnectionItem = OverviewData['connections'][number];

function formatCompactCount(val: number, unit: string): string {
  if (unit === 'usd') return `$${val.toFixed(val < 1 ? 4 : 2)}`;
  if (unit === 'cny') return `¥${val.toFixed(2)}`;
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(val % 1_000_000 === 0 ? 1 : 2)}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(val >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(val));
}

function formatResetShort(resetAt: number | null): string | null {
  if (!resetAt) return null;
  const diffMs = resetAt - Date.now();
  if (diffMs <= 0) return 'resets soon';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `resets ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hrs < 24) return remMins > 0 ? `resets ${hrs}h ${remMins}m` : `resets ${hrs}h`;
  return `resets ${Math.round(hrs / 24)}d`;
}

function parseTokenShorthand(raw: string): number | null {
  const cleaned = raw.trim().toLowerCase().replace(/[,_\s]/g, '');
  if (!cleaned) return null;
  const match = /^(\d+(?:\.\d+)?)(k|m|b)?$/.exec(cleaned);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num < 0) return null;
  const mult = match[2] === 'b' ? 1e9 : match[2] === 'm' ? 1e6 : match[2] === 'k' ? 1e3 : 1;
  return Math.round(num * mult);
}

type TestState =
  | { phase: 'idle' }
  | { phase: 'testing' }
  | { phase: 'success'; latencyMs: number; message?: string }
  | { phase: 'error'; latencyMs?: number; message: string };

type AdoptedHealth = 'healthy' | 'error';

const SUCCESS_DISPLAY_MS = 3500;
const ERROR_DISPLAY_MS = 4500;

function deriveConnectionHealth(connection: ConnectionItem): AdoptedHealth {
  const status = connection.status.toLowerCase();
  if (connection.lastError || !connection.enabled || status !== 'healthy') {
    return 'error';
  }
  return 'healthy';
}

export function ConnectedAccountCard({
  connection,
  onRefresh,
  testTrigger = 0,
  testDelayMs = 0,
  hasQuotaSync = false,
  onTestFinished,
}: {
  connection: ConnectionItem;
  onRefresh: () => void;
  testTrigger?: number;
  testDelayMs?: number;
  hasQuotaSync?: boolean;
  onTestFinished?: (ok: boolean) => void;
}) {
  const [testState, setTestState] = useState<TestState>({ phase: 'idle' });
  const [lastOutcome, setLastOutcome] = useState<AdoptedHealth | null>(null);
  const [proxyOpen, setProxyOpen] = useState(false);
  const [proxyInput, setProxyInput] = useState('');
  const [proxyBusy, setProxyBusy] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [usageMode, setUsageMode] = useState<'used' | 'remaining'>('used');
  const [usageInput, setUsageInput] = useState('');
  const [usageBusy, setUsageBusy] = useState(false);
  const [togglingEnabled, setTogglingEnabled] = useState(false);
  const [syncingQuota, setSyncingQuota] = useState(false);
  const [editingPriority, setEditingPriority] = useState(false);
  const [priorityDraft, setPriorityDraft] = useState(String(connection.priority));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const resetTimerRef = useRef<number | null>(null);
  const lastTriggerRef = useRef(testTrigger);
  const handleTestRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (testTrigger === 0 || testTrigger === lastTriggerRef.current) return;
    lastTriggerRef.current = testTrigger;
    const delayTimer = window.setTimeout(() => {
      void handleTestRef.current();
    }, testDelayMs);
    return () => window.clearTimeout(delayTimer);
  }, [testTrigger, testDelayMs]);

  const clearResetTimer = () => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  const handleTest = async () => {
    if (testState.phase === 'testing') return;
    clearResetTimer();
    setTestState({ phase: 'testing' });

    try {
      const r = await apiFetch<{ ok: boolean; latencyMs?: number; message?: string }>(
        `/api/admin/connections/${connection.id}/test`,
        { method: 'POST' },
      );

      if (r.ok) {
        setLastOutcome('healthy');
        setTestState({
          phase: 'success',
          latencyMs: r.latencyMs ?? 0,
          message: r.message,
        });
        resetTimerRef.current = window.setTimeout(() => {
          setTestState({ phase: 'idle' });
          resetTimerRef.current = null;
        }, SUCCESS_DISPLAY_MS);
      } else {
        setLastOutcome('error');
        setTestState({
          phase: 'error',
          latencyMs: r.latencyMs,
          message: r.message?.trim() || 'Connection test failed',
        });
        resetTimerRef.current = window.setTimeout(() => {
          setTestState({ phase: 'idle' });
          resetTimerRef.current = null;
        }, ERROR_DISPLAY_MS);
      }
      onTestFinished?.(r.ok);
      onRefresh();
    } catch (err) {
      setLastOutcome('error');
      setTestState({
        phase: 'error',
        message: err instanceof Error ? err.message : 'Connection test failed',
      });
      resetTimerRef.current = window.setTimeout(() => {
        setTestState({ phase: 'idle' });
        resetTimerRef.current = null;
      }, ERROR_DISPLAY_MS);
      onTestFinished?.(false);
    }
  };
  handleTestRef.current = handleTest;

  const handleToggleEnabled = async () => {
    if (togglingEnabled) return;
    setTogglingEnabled(true);
    try {
      await apiFetch(`/api/admin/connections/${connection.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !connection.enabled }),
      });
      toast.success(connection.enabled ? `Paused ${connection.label}` : `Resumed ${connection.label}`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update account');
    } finally {
      setTogglingEnabled(false);
    }
  };

  const handleSavePriority = async () => {
    const parsed = Number.parseInt(priorityDraft, 10);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 9999) {
      toast.error('Priority must be between 1 and 9999');
      return;
    }
    setEditingPriority(false);
    if (parsed === connection.priority) return;
    try {
      await apiFetch(`/api/admin/connections/${connection.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ priority: parsed }),
      });
      toast.success(`Updated priority to ${parsed}`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update priority');
    }
  };

  const handleSyncQuota = async () => {
    if (syncingQuota) return;
    setSyncingQuota(true);
    try {
      await apiFetch(`/api/admin/connections/${connection.id}/sync-quota`, { method: 'POST' });
      toast.success(`Synced quota for ${connection.label}`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Quota sync failed');
    } finally {
      setSyncingQuota(false);
    }
  };

  const handleDelete = async () => {
    clearResetTimer();
    await apiFetch(`/api/admin/connections/${connection.id}`, { method: 'DELETE' });
    toast.success(`Removed ${connection.label}`);
    onRefresh();
  };

  const handleSaveProxy = async (clear = false) => {
    setProxyBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; proxyMasked: string | null; proxyPoolCount: number }>(
        `/api/admin/connections/${connection.id}/proxy`,
        {
          method: 'PATCH',
          body: JSON.stringify({ proxyUrls: clear ? [] : proxyInput }),
        }
      );
      toast.success(
        res.proxyPoolCount > 0
          ? `Saved ${res.proxyPoolCount} proxy URL(s)`
          : 'Cleared account proxy'
      );
      setProxyInput('');
      setProxyOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save proxy');
    } finally {
      setProxyBusy(false);
    }
  };

  const handleTestProxy = async () => {
    setProxyBusy(true);
    try {
      const firstLine = proxyInput
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .find(Boolean);
      const res = await apiFetch<{ ok: boolean; latencyMs: number; maskedProxy: string; error?: string }>(
        `/api/admin/connections/${connection.id}/proxy/test`,
        {
          method: 'POST',
          body: JSON.stringify(firstLine ? { proxyUrl: firstLine } : {}),
        }
      );
      toast.success(`Proxy reachable (${res.maskedProxy}, ${res.latencyMs}ms)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Proxy unreachable');
    } finally {
      setProxyBusy(false);
    }
  };

  const handleSaveUsage = async () => {
    const parsed = parseTokenShorthand(usageInput);
    if (parsed === null) {
      toast.error('Enter a valid number (e.g. 1200000, 1.2m, or 300k)');
      return;
    }
    setUsageBusy(true);
    try {
      await apiFetch(`/api/admin/connections/${connection.id}/usage-sync`, {
        method: 'POST',
        body: JSON.stringify(usageMode === 'used' ? { usedTokens: parsed } : { remainingTokens: parsed }),
      });
      toast.success(
        usageMode === 'used'
          ? `Set ${connection.label} usage to ${formatCompactCount(parsed, 'tokens')}`
          : `Set ${connection.label} remaining to ${formatCompactCount(parsed, 'tokens')}`
      );
      setUsageInput('');
      setUsageOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to sync usage');
    } finally {
      setUsageBusy(false);
    }
  };

  const handleMarkExhausted = async () => {
    setUsageBusy(true);
    try {
      await apiFetch(`/api/admin/connections/${connection.id}/usage-sync`, {
        method: 'POST',
        body: JSON.stringify({ markExhausted: true }),
      });
      toast.success(`Marked ${connection.label} exhausted until reset`);
      setUsageOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to mark exhausted');
    } finally {
      setUsageBusy(false);
    }
  };

  const handleResetUsage = async () => {
    setUsageBusy(true);
    try {
      await apiFetch(`/api/admin/connections/${connection.id}/usage-sync`, {
        method: 'POST',
        body: JSON.stringify({ reset: true }),
      });
      toast.success(`Reset usage window for ${connection.label}`);
      setUsageInput('');
      setUsageOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset usage');
    } finally {
      setUsageBusy(false);
    }
  };

  const primaryWindow =
    connection.windows.find((w) => w.kind !== 'concurrency' && w.unit === 'tokens') ??
    connection.windows.find((w) => w.kind !== 'concurrency') ??
    null;
  const snapshots = connection.snapshots ?? [];
  const headerTokenSnap = snapshots.find((s) => s.windowKey === 'header-tokens');
  const balanceSnap = snapshots.find((s) => s.windowKey.endsWith('-balance'));
  const quotaSnap = snapshots.find((s) => !s.windowKey.endsWith('-balance') && s.limitVal > 0);

  const isPaused = !connection.enabled;
  const adoptedHealth: AdoptedHealth = lastOutcome ?? deriveConnectionHealth(connection);

  const cardStateClass =
    testState.phase === 'testing'
      ? 'account-card-testing'
      : testState.phase === 'success'
        ? 'account-card-success'
        : testState.phase === 'error'
          ? 'account-card-error'
          : isPaused
            ? 'border-zinc-800 bg-zinc-900/50 opacity-75'
            : adoptedHealth === 'healthy'
              ? 'account-card-adopted-success'
              : 'account-card-adopted-error';

  return (
    <div className={`rounded-lg border p-3 text-xs transition-colors duration-200 ${cardStateClass}`}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <div className="truncate font-medium text-zinc-100">{connection.label}</div>
            {(connection.queuedCount ?? 0) > 0 && (
              <span
                title={`${connection.queuedCount} request(s) currently waiting in rate-limit pacing queue`}
                className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 tabular-nums"
              >
                {connection.queuedCount} queued
              </span>
            )}
            {connection.proxyMasked && (
              <span
                title={`Outbound proxy: ${connection.proxyMasked}${connection.proxyPoolCount && connection.proxyPoolCount > 1 ? ` (+${connection.proxyPoolCount - 1} in pool)` : ''}`}
                className="shrink-0 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
              >
                {connection.proxyPoolCount && connection.proxyPoolCount > 1
                  ? `Proxy x${connection.proxyPoolCount}`
                  : 'Proxy'}
              </span>
            )}
          </div>

          <div className="mt-1 min-h-[18px]">
            {testState.phase === 'testing' ? (
              <div className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-300">
                <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                <span>Testing connection...</span>
              </div>
            ) : testState.phase === 'success' ? (
              <div className="flex items-center gap-2 font-mono text-[11px] text-emerald-300">
                <span>OK</span>
                <span className="tabular-nums">{testState.latencyMs}ms</span>
                {testState.message && <span className="truncate text-zinc-400">{testState.message}</span>}
              </div>
            ) : testState.phase === 'error' ? (
              <div
                title={testState.message}
                className="flex items-center gap-2 font-mono text-[11px] text-orange-300"
              >
                <span>Failed</span>
                <span className="truncate">{testState.message}</span>
              </div>
            ) : (
              <div
                title={connection.lastError ?? undefined}
                className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-400"
              >
                {editingPriority ? (
                  <span className="inline-flex items-center gap-1">
                    <span>pri</span>
                    <input
                      type="number"
                      min={1}
                      max={9999}
                      value={priorityDraft}
                      onChange={(e) => setPriorityDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleSavePriority();
                        if (e.key === 'Escape') {
                          setPriorityDraft(String(connection.priority));
                          setEditingPriority(false);
                        }
                      }}
                      autoFocus
                      className="w-14 rounded border border-zinc-700 bg-zinc-950 px-1 py-0.5 text-[11px] text-zinc-100 outline-none focus:border-red-500"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSavePriority()}
                      className="rounded p-0.5 text-emerald-400 hover:bg-emerald-500/15"
                      title="Save priority"
                    >
                      <Check className="h-3 w-3" />
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setPriorityDraft(String(connection.priority));
                      setEditingPriority(true);
                    }}
                    title="Click to edit failover priority (lower runs first)"
                    className="rounded px-1 py-0.5 text-zinc-400 transition-colors hover:bg-zinc-800/80 hover:text-zinc-200 tabular-nums"
                  >
                    pri {connection.priority}
                  </button>
                )}
                <span
                  className={
                    isPaused
                      ? 'text-zinc-400'
                      : adoptedHealth === 'healthy'
                        ? 'text-emerald-300'
                        : 'text-orange-300'
                  }
                >
                  {isPaused ? 'paused' : adoptedHealth === 'healthy' ? 'healthy' : connection.status || 'degraded'}
                </span>
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasQuotaSync && (
            <button
              type="button"
              disabled={syncingQuota}
              onClick={() => void handleSyncQuota()}
              title="Sync billing quota"
              aria-label="Sync billing quota"
              className="rounded p-1.5 text-zinc-400 transition-colors hover:text-emerald-300 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncingQuota ? 'animate-spin text-emerald-300' : ''}`} />
            </button>
          )}
          <button
            type="button"
            disabled={togglingEnabled}
            onClick={() => void handleToggleEnabled()}
            title={isPaused ? 'Resume account in routing pool' : 'Pause account (exclude from routing)'}
            aria-label={isPaused ? 'Resume account' : 'Pause account'}
            className={`rounded p-1.5 transition-colors ${
              isPaused ? 'text-amber-300 hover:text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => {
              setUsageOpen((v) => !v);
              setProxyOpen(false);
            }}
            title="Set current usage or mark exhausted"
            aria-label="Set current usage or mark exhausted"
            className={`rounded p-1.5 transition-colors ${
              usageOpen || primaryWindow?.isCapped
                ? 'text-amber-300 hover:text-amber-200'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Gauge className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setProxyOpen((v) => !v);
              setUsageOpen(false);
            }}
            title={connection.proxyMasked ? `Proxy: ${connection.proxyMasked}` : 'Configure outbound proxy'}
            aria-label="Configure outbound proxy"
            className={`rounded p-1.5 transition-colors ${
              connection.proxyMasked || proxyOpen
                ? 'text-sky-300 hover:text-sky-200'
                : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={testState.phase === 'testing'}
            onClick={handleTest}
            className="omni-press inline-flex items-center gap-1 rounded border border-zinc-700/80 bg-zinc-900 px-2.5 py-1 text-[11px] text-zinc-200 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:cursor-wait disabled:opacity-60"
          >
            {testState.phase === 'testing' ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" />
                Testing
              </>
            ) : (
              'Test'
            )}
          </button>
          {confirmDelete ? (
            <button
              type="button"
              onClick={() => void handleDelete()}
              onMouseLeave={() => setConfirmDelete(false)}
              className="omni-press rounded border border-red-500/60 bg-red-500/20 px-2 py-1 text-[11px] font-medium text-red-200 hover:bg-red-500/30"
              title="Click again to permanently remove"
            >
              Remove?
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label="Remove account"
              className="rounded p-1.5 text-zinc-400 transition-colors hover:text-red-400"
              title="Remove account"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inline Quota / Balance Strip */}
      {(primaryWindow || headerTokenSnap || balanceSnap || quotaSnap) && (
        <div className="mt-2.5 space-y-1.5 border-t border-zinc-800/70 pt-2">
          {primaryWindow && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
                <span className="truncate text-zinc-300">
                  {primaryWindow.isCapped && primaryWindow.exhaustedReason ? (
                    <span className="text-orange-300">Exhausted</span>
                  ) : (
                    <>
                      <span>{formatCompactCount(primaryWindow.used, primaryWindow.unit)}</span>
                      <span className="text-zinc-500"> / {formatCompactCount(primaryWindow.limit, primaryWindow.unit)}</span>
                    </>
                  )}
                  {primaryWindow.manualOffset && (
                    <span className="ml-1.5 rounded bg-zinc-800 px-1 py-0.5 text-[9.5px] text-zinc-400">synced</span>
                  )}
                </span>
                <span className="shrink-0 text-zinc-400">
                  {primaryWindow.isCapped
                    ? formatResetShort(primaryWindow.resetAt) ?? 'capped'
                    : `${formatCompactCount(Math.max(0, primaryWindow.limit - primaryWindow.used), primaryWindow.unit)} left`}
                  {!primaryWindow.isCapped && formatResetShort(primaryWindow.resetAt)
                    ? ` · ${formatResetShort(primaryWindow.resetAt)}`
                    : ''}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/90">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    primaryWindow.isCapped || primaryWindow.utilization >= 0.95
                      ? 'bg-red-500'
                      : primaryWindow.utilization >= 0.75
                        ? 'bg-amber-500'
                        : 'bg-emerald-500/85'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, primaryWindow.utilization * 100))}%` }}
                />
              </div>
            </div>
          )}

          {!primaryWindow && quotaSnap && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] tabular-nums">
                <span className="truncate text-zinc-300">
                  <span>{formatCompactCount(quotaSnap.used, quotaSnap.unit)}</span>
                  <span className="text-zinc-500"> / {formatCompactCount(quotaSnap.limitVal, quotaSnap.unit)}</span>
                  <span className="ml-1.5 rounded bg-zinc-800 px-1 py-0.5 text-[9.5px] text-zinc-400">
                    {quotaSnap.windowKey.startsWith('header-') ? 'header' : 'live'}
                  </span>
                </span>
                <span className="shrink-0 text-zinc-400">
                  {formatCompactCount(Math.max(0, quotaSnap.limitVal - quotaSnap.used), quotaSnap.unit)} left
                  {formatResetShort(quotaSnap.resetAt) ? ` · ${formatResetShort(quotaSnap.resetAt)}` : ''}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800/90">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    quotaSnap.used / quotaSnap.limitVal >= 0.95
                      ? 'bg-red-500'
                      : quotaSnap.used / quotaSnap.limitVal >= 0.75
                        ? 'bg-amber-500'
                        : 'bg-emerald-500/85'
                  }`}
                  style={{ width: `${Math.min(100, Math.max(0, (quotaSnap.used / quotaSnap.limitVal) * 100))}%` }}
                />
              </div>
            </div>
          )}

          {primaryWindow && headerTokenSnap && headerTokenSnap.limitVal > 0 && (
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-zinc-400 tabular-nums">
              <span>
                Header limit: {formatCompactCount(Math.max(0, headerTokenSnap.limitVal - headerTokenSnap.used), 'tokens')}{' '}
                / {formatCompactCount(headerTokenSnap.limitVal, 'tokens')} left
              </span>
              {formatResetShort(headerTokenSnap.resetAt) && <span>{formatResetShort(headerTokenSnap.resetAt)}</span>}
            </div>
          )}

          {balanceSnap && (
            <div className="flex items-center justify-between gap-2 font-mono text-[10.5px] text-zinc-300 tabular-nums">
              <span className="text-zinc-400">Balance</span>
              <span className="text-emerald-300">{formatCompactCount(balanceSnap.limitVal, balanceSnap.unit)}</span>
            </div>
          )}
        </div>
      )}

      {/* Inline Manual Usage Sync Panel */}
      {usageOpen && (
        <div className="mt-3 space-y-2.5 border-t border-zinc-800/80 pt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-zinc-300">Sync external usage</span>
            <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-950 p-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => setUsageMode('used')}
                className={`rounded px-2 py-0.5 transition-colors ${
                  usageMode === 'used' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Used
              </button>
              <button
                type="button"
                onClick={() => setUsageMode('remaining')}
                className={`rounded px-2 py-0.5 transition-colors ${
                  usageMode === 'remaining' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Remaining
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={usageInput}
              onChange={(e) => setUsageInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSaveUsage();
              }}
              placeholder={usageMode === 'used' ? 'e.g. 1.2m or 1200000' : 'e.g. 300k or 300000'}
              className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-100 outline-none focus:border-red-500/70"
            />
            <button
              type="button"
              disabled={usageBusy || !usageInput.trim()}
              onClick={() => void handleSaveUsage()}
              className="rounded bg-red-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-red-500 disabled:opacity-45"
            >
              Save
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={usageBusy}
                onClick={() => void handleMarkExhausted()}
                className="rounded border border-orange-500/40 bg-orange-500/10 px-2 py-1 text-orange-300 hover:bg-orange-500/20 disabled:opacity-45"
              >
                Mark exhausted
              </button>
              <button
                type="button"
                disabled={usageBusy}
                onClick={() => void handleResetUsage()}
                className="rounded border border-zinc-800 px-2 py-1 text-zinc-400 hover:text-zinc-200 disabled:opacity-45"
              >
                Reset
              </button>
            </div>
            <button
              type="button"
              onClick={() => setUsageOpen(false)}
              className="px-2 py-1 text-zinc-400 hover:text-zinc-200"
            >
              Close
            </button>
          </div>
        </div>
      )}

      {proxyOpen && (
        <div className="mt-3 space-y-2 border-t border-zinc-800/80 pt-3">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <label htmlFor={`proxy-${connection.id}`}>Outbound proxy URLs</label>
            {connection.proxyMasked && (
              <span className="truncate font-mono text-[10.5px] text-sky-300">{connection.proxyMasked}</span>
            )}
          </div>
          <textarea
            id={`proxy-${connection.id}`}
            rows={2}
            value={proxyInput}
            onChange={(e) => setProxyInput(e.target.value)}
            placeholder="socks5://user:pass@proxy.example.com:1080"
            className="w-full rounded-md border border-zinc-800 bg-zinc-950 p-2 font-mono text-[11px] text-zinc-100 outline-none focus:border-sky-500/60"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={proxyBusy || (!proxyInput.trim() && !connection.proxyMasked)}
                onClick={() => void handleTestProxy()}
                className="rounded border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800 disabled:opacity-45"
              >
                Test proxy
              </button>
              {connection.proxyMasked && (
                <button
                  type="button"
                  disabled={proxyBusy}
                  onClick={() => void handleSaveProxy(true)}
                  className="rounded border border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 hover:text-red-300 disabled:opacity-45"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setProxyOpen(false)}
                className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={proxyBusy || !proxyInput.trim()}
                onClick={() => void handleSaveProxy(false)}
                className="rounded bg-red-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-500 disabled:opacity-45"
              >
                Save proxy
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
