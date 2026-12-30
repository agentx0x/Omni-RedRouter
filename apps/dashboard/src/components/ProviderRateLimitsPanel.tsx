import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Gauge, Pause, Play, RotateCcw, Shield, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  apiFetch,
  type BudgetsResponse,
  type BudgetWindowSpec,
  type EnrichedBudgetItem,
  type OverviewData,
  type ProviderItem,
  type RateOverflowAction,
} from '../lib/api';

type ConnectionItem = OverviewData['connections'][number];
type DrawerLimitScope = 'provider_each' | 'provider' | 'account';

interface QuickRatePreset {
  label: string;
  rpm?: string;
  rps?: string;
  minGapSec?: string;
  concurrent?: string;
  smooth: boolean;
}

const RATE_PRESETS: QuickRatePreset[] = [
  { label: '10 RPM', rpm: '10', smooth: true },
  { label: '20 RPM', rpm: '20', smooth: true },
  { label: '25 RPM', rpm: '25', smooth: true },
  { label: '60 RPM', rpm: '60', smooth: true },
  { label: '1 RPS', rps: '1', smooth: true },
  { label: '1 req / 3s', minGapSec: '3', smooth: true },
  { label: '2 Concurrent', concurrent: '2', smooth: true },
];

function formatWindowSummary(w: BudgetWindowSpec): string {
  if (w.kind === 'concurrency') return `${w.limit} concurrent`;
  if (w.kind === 'rate' && w.unit === 'requests') {
    const secs = w.periodSeconds ?? 60;
    if (secs === 60) return `${w.limit} req/min`;
    if (secs === 1) return `${w.limit} req/s`;
    return `${w.limit} req / ${secs}s`;
  }
  if (w.kind === 'calendar') {
    return `${w.limit.toLocaleString()} ${w.unit}/${w.calendarPeriod ?? 'day'}`;
  }
  const secs = w.periodSeconds ?? 60;
  return `${w.limit.toLocaleString()} ${w.unit} / ${secs >= 3600 ? `${Math.round(secs / 3600)}h` : `${secs}s`}`;
}

function formatOverflowLabel(overflow?: RateOverflowAction, waitMs?: number): string {
  const sec = Math.round((waitMs ?? 45_000) / 1000);
  if (overflow === 'queue') return `Queue (${sec}s)`;
  if (overflow === 'failover_then_queue') return `Failover → Queue (${sec}s)`;
  return 'Reject 429';
}

export function ProviderRateLimitsPanel({
  provider,
  connections,
  onRefresh,
}: {
  provider: ProviderItem;
  connections: ConnectionItem[];
  onRefresh: () => void;
}) {
  const qc = useQueryClient();
  const budgetsQ = useQuery({
    queryKey: ['budgets-detail'],
    queryFn: () => apiFetch<BudgetsResponse>('/api/admin/budgets'),
    refetchInterval: 4000,
  });

  const [scope, setScope] = useState<DrawerLimitScope>('provider_each');
  const [connectionId, setConnectionId] = useState<string>(connections[0]?.id ?? '');
  const [modelFilter, setModelFilter] = useState<string>('');
  const [rpmInput, setRpmInput] = useState<string>('10');
  const [rpsInput, setRpsInput] = useState<string>('');
  const [minGapSecInput, setMinGapSecInput] = useState<string>('');
  const [concurrentInput, setConcurrentInput] = useState<string>('');
  const [smoothPacing, setSmoothPacing] = useState<boolean>(true);
  const [overflow, setOverflow] = useState<RateOverflowAction>('failover_then_queue');
  const [maxWaitSec, setMaxWaitSec] = useState<string>('45');
  const [saving, setSaving] = useState(false);

  const effectiveConnId = useMemo(() => {
    if (connections.some((c) => c.id === connectionId)) return connectionId;
    return connections[0]?.id ?? '';
  }, [connections, connectionId]);

  const modelOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const m of provider.discoveredModels ?? []) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m.id);
      }
    }
    for (const m of provider.staticModels) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        out.push(m.id);
      }
    }
    return out;
  }, [provider.discoveredModels, provider.staticModels]);

  const providerBudgets = useMemo(() => {
    const all = budgetsQ.data?.budgets ?? [];
    const pid = provider.manifest.id;
    const connIds = new Set(connections.map((c) => c.id));
    return all.filter((b) => {
      if (b.display?.providerId === pid) return true;
      if (b.scopeKind === 'provider' && b.scopeId === pid) return true;
      if (b.scopeKind === 'provider_each' && (b.scopeId === pid || b.scopeId.startsWith(`${pid}::`))) return true;
      if (b.scopeKind === 'model' && b.scopeId.startsWith(`${pid}/`)) return true;
      if (b.scopeKind === 'account' && connIds.has(b.scopeId)) return true;
      if (b.scopeKind === 'account_model' && connIds.has(b.scopeId.split('::')[0] ?? '')) return true;
      return false;
    });
  }, [budgetsQ.data?.budgets, provider.manifest.id, connections]);

  const activeAccountCount = useMemo(
    () => connections.filter((c) => c.enabled).length,
    [connections]
  );

  const effectivePreview = useMemo(() => {
    const rpm = Number(rpmInput);
    const rps = Number(rpsInput);
    const gapSec = Number(minGapSecInput);
    const parts: string[] = [];
    if (Number.isFinite(rpm) && rpm > 0) {
      if (smoothPacing) {
        const spacing = 60 / rpm;
        parts.push(`1 req every ${spacing >= 10 ? spacing.toFixed(0) : spacing.toFixed(1)}s`);
      } else {
        parts.push(`up to ${rpm} req/min burst`);
      }
      if (scope === 'provider_each' && activeAccountCount > 1) {
        parts.push(`${activeAccountCount} accounts → ~${Math.round(rpm * activeAccountCount)} RPM pooled`);
      }
    }
    if (Number.isFinite(rps) && rps > 0) {
      parts.push(`${rps} req/s`);
    }
    if (Number.isFinite(gapSec) && gapSec > 0) {
      parts.push(`min ${gapSec}s gap`);
    }
    return parts.join(' · ');
  }, [rpmInput, rpsInput, minGapSecInput, smoothPacing, scope, activeAccountCount]);

  const applyPreset = (p: QuickRatePreset) => {
    setRpmInput(p.rpm ?? '');
    setRpsInput(p.rps ?? '');
    setMinGapSecInput(p.minGapSec ?? '');
    setConcurrentInput(p.concurrent ?? '');
    setSmoothPacing(p.smooth);
    setOverflow('failover_then_queue');
    setMaxWaitSec('45');
  };

  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: ['budgets-detail'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
    onRefresh();
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    const rpm = Number(rpmInput.trim());
    const rps = Number(rpsInput.trim());
    const gapSec = Number(minGapSecInput.trim());
    const conc = Number(concurrentInput.trim());
    const waitSec = Number(maxWaitSec.trim());
    const maxQueueWaitMs =
      Number.isFinite(waitSec) && waitSec >= 1 ? Math.min(300_000, Math.round(waitSec * 1000)) : 45_000;

    const windows: BudgetWindowSpec[] = [];

    if (rpmInput.trim() !== '') {
      if (!Number.isFinite(rpm) || rpm <= 0) {
        toast.error('Requests / min must be a positive number');
        return;
      }
      windows.push({
        id: 'rate-rpm',
        kind: 'rate',
        unit: 'requests',
        limit: Math.round(rpm),
        periodSeconds: 60,
        pacing: smoothPacing ? 'smooth' : 'burst',
        minIntervalMs: Number.isFinite(gapSec) && gapSec > 0 ? Math.round(gapSec * 1000) : undefined,
        overflow,
        maxQueueWaitMs: overflow === 'reject' ? undefined : maxQueueWaitMs,
      });
    }

    if (rpsInput.trim() !== '') {
      if (!Number.isFinite(rps) || rps <= 0) {
        toast.error('Requests / sec must be a positive number');
        return;
      }
      windows.push({
        id: 'rate-rps',
        kind: 'rate',
        unit: 'requests',
        limit: Math.round(rps),
        periodSeconds: 1,
        pacing: smoothPacing ? 'smooth' : 'burst',
        overflow,
        maxQueueWaitMs: overflow === 'reject' ? undefined : maxQueueWaitMs,
      });
    }

    // If user specified only Min gap (e.g. 1 req every 3s) without RPM/RPS
    if (windows.length === 0 && minGapSecInput.trim() !== '') {
      if (!Number.isFinite(gapSec) || gapSec <= 0) {
        toast.error('Min gap must be a positive number of seconds');
        return;
      }
      windows.push({
        id: 'rate-interval',
        kind: 'rate',
        unit: 'requests',
        limit: 1,
        periodSeconds: gapSec,
        pacing: 'smooth',
        minIntervalMs: Math.round(gapSec * 1000),
        overflow,
        maxQueueWaitMs: overflow === 'reject' ? undefined : maxQueueWaitMs,
      });
    }

    if (concurrentInput.trim() !== '') {
      if (!Number.isFinite(conc) || conc < 1) {
        toast.error('Max concurrent must be at least 1');
        return;
      }
      windows.push({
        id: 'rate-concurrency',
        kind: 'concurrency',
        unit: 'concurrent',
        limit: Math.round(conc),
        overflow,
        maxQueueWaitMs: overflow === 'reject' ? undefined : maxQueueWaitMs,
      });
    }

    if (windows.length === 0) {
      toast.error('Set at least one limit (RPM, RPS, Min gap, or Max concurrent)');
      return;
    }

    if (scope === 'account' && !effectiveConnId) {
      toast.error('Connect an account first, or choose "Each account"');
      return;
    }

    const cleanModel = modelFilter.trim();
    const scopeKind =
      scope === 'account'
        ? cleanModel
          ? 'account_model'
          : 'account'
        : scope === 'provider_each'
          ? 'provider_each'
          : cleanModel
            ? 'model'
            : 'provider';
    const scopeId = scope === 'account' ? effectiveConnId : provider.manifest.id;

    setSaving(true);
    try {
      await apiFetch('/api/admin/budgets', {
        method: 'POST',
        body: JSON.stringify({
          scopeKind,
          scopeId,
          models: cleanModel ? [cleanModel] : undefined,
          mode: 'hard',
          drainAt: 0.85,
          windows,
          enabled: true,
        }),
      });
      toast.success(`Saved rate limit for ${provider.manifest.name}`);
      invalidateAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save rate limit');
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePause = async (b: EnrichedBudgetItem) => {
    try {
      await apiFetch(`/api/admin/budgets/${b.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !b.enabled }),
      });
      toast.success(b.enabled ? 'Rate limit paused' : 'Rate limit resumed');
      invalidateAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update');
    }
  };

  const handleReset = async (b: EnrichedBudgetItem) => {
    try {
      await apiFetch(`/api/admin/budgets/${b.id}/reset`, { method: 'POST' });
      toast.success('Cleared active rate counter');
      invalidateAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reset');
    }
  };

  const handleDelete = async (b: EnrichedBudgetItem) => {
    try {
      await apiFetch(`/api/admin/budgets/${b.id}`, { method: 'DELETE' });
      toast.success('Removed limit');
      invalidateAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete');
    }
  };

  return (
    <div className="space-y-4">
      {/* Quick Rate Limit & Pacing Form */}
      <form onSubmit={handleSave} className="space-y-3.5 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-100">
            <Gauge className="h-3.5 w-3.5 text-red-400" />
            <span>Request rate & smooth pacing</span>
          </div>
          <span className="font-mono text-[10.5px] text-zinc-500">Zero client 429s</span>
        </div>

        {/* One-click Free-Tier Presets */}
        <div className="flex flex-wrap gap-1.5">
          {RATE_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              onClick={() => applyPreset(p)}
              className="omni-press rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 font-mono text-[11px] text-zinc-300 transition-colors hover:border-red-500/50 hover:text-red-200"
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Scope & Optional Model */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Applies to</label>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as DrawerLimitScope)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
            >
              <option value="provider_each">Each account (auto-pool)</option>
              <option value="provider">Shared provider pool</option>
              <option value="account">Single account</option>
            </select>
          </div>

          {scope === 'account' ? (
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Account</label>
              <select
                value={effectiveConnId}
                onChange={(e) => setConnectionId(e.target.value)}
                disabled={connections.length === 0}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-red-500/60 disabled:opacity-50"
              >
                {connections.length === 0 ? (
                  <option value="">No accounts yet</option>
                ) : (
                  connections.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))
                )}
              </select>
            </div>
          ) : (
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Model (optional)</label>
              <input
                list={`rate-models-${provider.manifest.id}`}
                value={modelFilter}
                onChange={(e) => setModelFilter(e.target.value)}
                placeholder="All models"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
              <datalist id={`rate-models-${provider.manifest.id}`}>
                {modelOptions.slice(0, 60).map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
            </div>
          )}
        </div>

        {/* Numeric Rate Inputs */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Req / min</label>
            <input
              type="number"
              min={1}
              value={rpmInput}
              onChange={(e) => setRpmInput(e.target.value)}
              placeholder="e.g. 10"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Req / sec</label>
            <input
              type="number"
              min={1}
              value={rpsInput}
              onChange={(e) => setRpsInput(e.target.value)}
              placeholder="e.g. 1"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Min gap (s)</label>
            <input
              type="number"
              min={0.1}
              step={0.5}
              value={minGapSecInput}
              onChange={(e) => setMinGapSecInput(e.target.value)}
              placeholder="auto"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Concurrent</label>
            <input
              type="number"
              min={1}
              value={concurrentInput}
              onChange={(e) => setConcurrentInput(e.target.value)}
              placeholder="e.g. 2"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>
        </div>

        {/* Pacing & Overflow Controls */}
        <div className="space-y-2 rounded-lg border border-zinc-800/80 bg-zinc-950/70 p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-200">
              <input
                type="checkbox"
                checked={smoothPacing}
                onChange={(e) => setSmoothPacing(e.target.checked)}
                className="h-3.5 w-3.5 accent-red-500"
              />
              <span>Smooth pacing (prevent burst 429s)</span>
            </label>
            {effectivePreview && (
              <span className="font-mono text-[10.5px] text-emerald-400 tabular-nums">{effectivePreview}</span>
            )}
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
            <div className={overflow === 'reject' ? 'sm:col-span-12' : 'sm:col-span-8'}>
              <label className="mb-1 block text-[10.5px] text-zinc-500">When limit is reached</label>
              <select
                value={overflow}
                onChange={(e) => setOverflow(e.target.value as RateOverflowAction)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none focus:border-red-500/60"
              >
                <option value="failover_then_queue">Failover to free account, then queue & wait</option>
                <option value="queue">Queue & wait on this account first</option>
                <option value="reject">Reject immediately (HTTP 429)</option>
              </select>
            </div>
            {overflow !== 'reject' && (
              <div className="sm:col-span-4">
                <label className="mb-1 block text-[10.5px] text-zinc-500">Max wait (sec)</label>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={maxWaitSec}
                  onChange={(e) => setMaxWaitSec(e.target.value)}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
                />
              </div>
            )}
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="omni-press flex w-full items-center justify-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
        >
          <Shield className="h-3.5 w-3.5" />
          {saving ? 'Saving...' : 'Save rate limit'}
        </button>
      </form>

      {/* Active Rules for This Provider */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-zinc-300">Active limits ({providerBudgets.length})</span>
          <span className="text-[11px] text-zinc-500">Synced with Token Limits</span>
        </div>

        {providerBudgets.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-4 py-6 text-center text-xs text-zinc-500">
            No rate or token limits set for {provider.manifest.name} yet.
          </div>
        ) : (
          <div className="space-y-2">
            {providerBudgets.map((b) => {
              const queuedTotal = b.statuses.reduce((s, w) => Math.max(s, w.queuedCount ?? 0), 0);
              return (
                <div
                  key={b.id}
                  className={`rounded-lg border p-3 text-xs ${
                    !b.enabled
                      ? 'border-zinc-800/70 bg-zinc-900/40 opacity-70'
                      : queuedTotal > 0
                        ? 'border-amber-500/45 bg-amber-500/5'
                        : 'border-zinc-800 bg-zinc-900/60'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-zinc-100">{b.display?.scopeBadge ?? b.scopeKind}</span>
                        {b.display?.accountLabel && (
                          <span className="text-zinc-400">· {b.display.accountLabel}</span>
                        )}
                        {b.display?.modelId && (
                          <span className="rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10.5px] text-red-200">
                            {b.display.modelId}
                          </span>
                        )}
                        {queuedTotal > 0 && (
                          <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10.5px] text-amber-300 tabular-nums">
                            <Clock className="h-3 w-3" />
                            {queuedTotal} queued
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 space-y-1">
                        {b.windows.map((w) => {
                          const st = b.statuses.find((s) => s.windowId === w.id);
                          const isRateOrConc = w.kind === 'rate' || w.kind === 'concurrency';
                          return (
                            <div key={w.id} className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
                              <span className="text-zinc-200">{formatWindowSummary(w)}</span>
                              <span className="text-zinc-500">
                                ({Math.round(st?.used ?? 0)}/{Math.round(st?.limit ?? w.limit)})
                              </span>
                              {w.pacing === 'smooth' && (
                                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                                  Smooth{st?.minIntervalMs ? ` ${(st.minIntervalMs / 1000).toFixed(1)}s` : ''}
                                </span>
                              )}
                              {isRateOrConc && (
                                <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-300">
                                  {formatOverflowLabel(w.overflow, w.maxQueueWaitMs)}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleTogglePause(b)}
                        title={b.enabled ? 'Pause' : 'Resume'}
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        {b.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 text-emerald-400" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReset(b)}
                        title="Reset counter"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-amber-300"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(b)}
                        title="Delete limit"
                        className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
