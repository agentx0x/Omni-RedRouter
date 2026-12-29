import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, Check, CheckCircle2, Globe, Loader2, Pause, Play, RefreshCw, Trash2 } from 'lucide-react';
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
          ? `Saved ${res.proxyPoolCount} encrypted proxy URL(s)`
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
      toast.success(`Proxy reachable (${res.maskedProxy} · ${res.latencyMs}ms)`);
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

  const resultDurationMs = testState.phase === 'success' ? SUCCESS_DISPLAY_MS : ERROR_DISPLAY_MS;

  const isGreenTone =
    testState.phase === 'success' || (testState.phase === 'idle' && !isPaused && adoptedHealth === 'healthy');
  const isOrangeTone =
    testState.phase === 'error' || (testState.phase === 'idle' && !isPaused && adoptedHealth === 'error');

  return (
    <div
      className={`relative overflow-hidden rounded-lg border p-3 text-xs transition-all duration-500 ease-out ${cardStateClass}`}
    >
      {/* Sweeping gradient shimmer while testing */}
      <AnimatePresence>
        {testState.phase === 'testing' && (
          <motion.div
            key="testing-shimmer"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25 }}
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <div className="account-card-shimmer-beam absolute inset-y-0 -left-1/2 w-2/3" />
            <div className="absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-sky-400/0 via-indigo-300/90 to-sky-400/0" />
          </motion.div>
        )}

        {/* Luminous full-card gradient glow sweep on success (light green) or failure (light orange) */}
        {(testState.phase === 'success' || testState.phase === 'error') && (
          <motion.div
            key={`result-glow-${testState.phase}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, ease: 'easeOut' }}
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <div
              className="absolute inset-0"
              style={{
                background:
                  testState.phase === 'success'
                    ? 'linear-gradient(125deg, rgba(16, 185, 129, 0.24) 0%, rgba(110, 231, 183, 0.22) 50%, rgba(167, 243, 208, 0.18) 100%)'
                    : 'linear-gradient(125deg, rgba(249, 115, 22, 0.24) 0%, rgba(253, 186, 116, 0.22) 50%, rgba(254, 215, 170, 0.18) 100%)',
              }}
            />
            {/* Soft gradient sheen sweep across the card when result lands */}
            <motion.div
              initial={{ x: '-120%', opacity: 0.9 }}
              animate={{ x: '240%', opacity: 0 }}
              transition={{ duration: 0.95, ease: 'easeOut' }}
              className="absolute inset-y-0 w-1/2 -skew-x-12"
              style={{
                background:
                  testState.phase === 'success'
                    ? 'linear-gradient(90deg, transparent, rgba(167, 243, 208, 0.45), transparent)'
                    : 'linear-gradient(90deg, transparent, rgba(254, 215, 170, 0.48), transparent)',
              }}
            />
            <div
              className="absolute inset-x-0 top-0 h-[2px]"
              style={{
                background:
                  testState.phase === 'success'
                    ? 'linear-gradient(90deg, transparent, rgba(110, 231, 183, 0.95), rgba(52, 211, 153, 0.95), transparent)'
                    : 'linear-gradient(90deg, transparent, rgba(253, 186, 116, 0.95), rgba(251, 146, 60, 0.95), transparent)',
              }}
            />
            {/* Smooth auto-dismiss gradient progress bar along the bottom edge */}
            <motion.div
              initial={{ scaleX: 1 }}
              animate={{ scaleX: 0 }}
              transition={{ duration: resultDurationMs / 1000, ease: 'linear' }}
              style={{
                transformOrigin: 'left center',
                backgroundImage:
                  testState.phase === 'success'
                    ? 'linear-gradient(90deg, #10b981, #6ee7b7, #a7f3d0)'
                    : 'linear-gradient(90deg, #f97316, #fb923c, #fed7aa)',
              }}
              className="absolute inset-x-0 bottom-0 h-[2px]"
            />
          </motion.div>
        )}
      </AnimatePresence>

      <div className="relative z-10 flex items-center justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full transition-colors duration-300 ${
                testState.phase === 'testing'
                  ? 'animate-pulse bg-indigo-300'
                  : isPaused
                    ? 'bg-zinc-500'
                    : isGreenTone
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]'
                      : 'bg-orange-400 shadow-[0_0_8px_rgba(251,146,60,0.85)]'
              }`}
            />
            <div className="truncate font-medium text-zinc-100">{connection.label}</div>
            {isPaused && (
              <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                Paused
              </span>
            )}
            {connection.proxyMasked && (
              <span
                title={`Outbound proxy: ${connection.proxyMasked}${connection.proxyPoolCount && connection.proxyPoolCount > 1 ? ` (+${connection.proxyPoolCount - 1} in pool)` : ''}`}
                className="inline-flex shrink-0 items-center gap-1 rounded bg-sky-500/15 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
              >
                <Globe className="h-2.5 w-2.5" />
                {connection.proxyPoolCount && connection.proxyPoolCount > 1
                  ? `Proxy ×${connection.proxyPoolCount}`
                  : 'Proxy'}
              </span>
            )}
          </div>

          <div className="mt-0.5 min-h-[16px]">
            <AnimatePresence mode="wait" initial={false}>
              {testState.phase === 'testing' ? (
                <motion.div
                  key="status-testing"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.18 }}
                  className="flex items-center gap-1.5 font-mono text-[11px] text-zinc-200"
                >
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-indigo-300" />
                  <span>Testing connection...</span>
                </motion.div>
              ) : testState.phase === 'success' ? (
                <motion.div
                  key="status-success"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.22 }}
                  className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-emerald-200"
                >
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-300" />
                  <span className="truncate">
                    OK · {testState.latencyMs}ms
                    {testState.message ? ` · ${testState.message}` : ''}
                  </span>
                </motion.div>
              ) : testState.phase === 'error' ? (
                <motion.div
                  key="status-error"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.22 }}
                  title={testState.message}
                  className="flex items-center gap-1.5 font-mono text-[11px] font-medium text-orange-200"
                >
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-orange-300" />
                  <span className="truncate">
                    Failed · {testState.message}
                  </span>
                </motion.div>
              ) : (
                <motion.div
                  key="status-idle"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.22 }}
                  title={connection.lastError ?? undefined}
                  className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-zinc-400"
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
                      className="rounded px-1 py-0.5 text-zinc-400 transition-colors hover:bg-zinc-800/80 hover:text-zinc-200"
                    >
                      pri {connection.priority}
                    </button>
                  )}
                  <span
                    className={
                      isPaused
                        ? 'font-medium text-zinc-400'
                        : adoptedHealth === 'healthy'
                          ? 'font-medium text-emerald-300'
                          : 'font-medium text-orange-300'
                    }
                  >
                    {isPaused ? 'paused' : adoptedHealth === 'healthy' ? 'healthy' : connection.status || 'degraded'}
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {hasQuotaSync && (
            <button
              type="button"
              disabled={syncingQuota}
              onClick={() => void handleSyncQuota()}
              title="Sync billing quota now"
              aria-label="Sync billing quota"
              className="rounded p-1 text-zinc-400 transition-colors hover:text-emerald-300 disabled:opacity-50"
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
            className={`rounded p-1 transition-colors ${
              isPaused ? 'text-amber-300 hover:text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            {isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={() => setProxyOpen((v) => !v)}
            title={connection.proxyMasked ? `Proxy: ${connection.proxyMasked}` : 'Configure outbound proxy (HTTP/HTTPS/SOCKS5)'}
            aria-label="Configure outbound proxy"
            className={`rounded p-1 transition-colors ${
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
            className={`omni-press inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] transition-colors duration-200 disabled:cursor-wait disabled:opacity-75 ${
              isGreenTone
                ? 'border-emerald-400/50 bg-emerald-400/15 text-emerald-200 hover:border-emerald-300/75'
                : isOrangeTone
                  ? 'border-orange-400/50 bg-orange-400/15 text-orange-200 hover:border-orange-300/75'
                  : 'border-zinc-700/80 bg-zinc-900/60 text-zinc-200 hover:border-zinc-600'
            }`}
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
              className="rounded p-1 text-zinc-400 transition-colors hover:text-red-400"
              title="Remove account"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {proxyOpen && (
        <div className="relative z-10 mt-2.5 space-y-2 border-t border-zinc-800/80 pt-2.5">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span>Outbound proxy pool (AES-256-GCM encrypted)</span>
            {connection.proxyMasked && (
              <span className="truncate font-mono text-[10.5px] text-sky-300">{connection.proxyMasked}</span>
            )}
          </div>
          <textarea
            rows={2}
            value={proxyInput}
            onChange={(e) => setProxyInput(e.target.value)}
            placeholder="socks5://user:pass@proxy.example.com:1080 (one per line for round-robin pool)"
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
                Test Proxy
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
                Save Proxy
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
