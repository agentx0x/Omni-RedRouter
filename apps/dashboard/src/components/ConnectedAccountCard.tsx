import { useEffect, useRef, useState } from 'react';
import { Check, Globe, Loader2, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, type OverviewData } from '../lib/api';

type ConnectionItem = OverviewData['connections'][number];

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
            onClick={() => setProxyOpen((v) => !v)}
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
