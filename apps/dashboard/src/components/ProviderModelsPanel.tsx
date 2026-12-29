import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Loader2, Play, RefreshCw, Search, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  apiFetch,
  type ProviderItem,
  type ProviderModelAccountStatus,
  type ProviderModelMatrixRow,
  type ProviderModelsMatrixResponse,
} from '../lib/api';

type ModelFilter = 'all' | 'alive' | 'partial' | 'dead' | 'untested';

const INITIAL_VISIBLE_LIMIT = 25;

const SORT_RANK: Record<ProviderModelMatrixRow['aggregate'], number> = {
  partial: 0,
  alive: 1,
  untested: 2,
  dead: 3,
};

function getAccountStatusText(acc: ProviderModelAccountStatus): string {
  if (!acc.enabled) return 'Account paused';
  if (acc.disabled) {
    return acc.lastError ? `Disabled (${acc.lastError})` : 'Disabled on this account';
  }
  if (acc.status === 'alive') {
    return acc.latencyMs != null ? `Alive ${acc.latencyMs}ms` : 'Alive';
  }
  if (acc.status === 'dead') {
    return acc.lastError ? `Dead (${acc.lastError})` : 'Unavailable';
  }
  if (acc.status === 'degraded') {
    return acc.lastError ? `Issue (${acc.lastError})` : 'Temporary error';
  }
  return 'Untested';
}

function getAccountMarkClass(acc: ProviderModelAccountStatus): string {
  if (!acc.enabled) return 'bg-zinc-700';
  if (acc.disabled || acc.status === 'dead') return 'bg-zinc-600 ring-1 ring-inset ring-zinc-400/50';
  if (acc.status === 'alive') return 'bg-emerald-400';
  if (acc.status === 'degraded') return 'bg-amber-400';
  return 'bg-zinc-800 ring-1 ring-inset ring-zinc-700';
}

export function ProviderModelsPanel({
  provider,
  accountsSignature,
  onMatrixChanged,
  onAddAccount,
}: {
  provider: ProviderItem;
  accountsSignature: string;
  onMatrixChanged?: () => void;
  onAddAccount: () => void;
}) {
  const [matrix, setMatrix] = useState<ProviderModelsMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [fetching, setFetching] = useState(false);
  const [filter, setFilter] = useState<ModelFilter>('all');
  const [search, setSearch] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_LIMIT);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [checkingModels, setCheckingModels] = useState<Set<string>>(() => new Set());
  const [checkingAll, setCheckingAll] = useState<{ done: number; total: number } | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const abortAllRef = useRef<AbortController | null>(null);

  const loadMatrix = useCallback(async () => {
    try {
      const data = await apiFetch<ProviderModelsMatrixResponse>(
        `/api/admin/providers/${encodeURIComponent(provider.manifest.id)}/models`
      );
      setMatrix(data);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load models');
    } finally {
      setLoading(false);
    }
  }, [provider.manifest.id]);

  useEffect(() => {
    setLoading(true);
    setExpandedId(null);
    setFilter('all');
    setSearch('');
    setVisibleLimit(INITIAL_VISIBLE_LIMIT);
    void loadMatrix();
    return () => {
      abortAllRef.current?.abort();
    };
  }, [loadMatrix, accountsSignature]);

  const activeAccountCount = useMemo(
    () => (matrix?.accounts.filter((a) => a.enabled).length ?? 0),
    [matrix]
  );

  const counts = useMemo(() => {
    const out = { all: 0, alive: 0, partial: 0, dead: 0, untested: 0 };
    if (!matrix) return out;
    out.all = matrix.models.length;
    for (const m of matrix.models) {
      out[m.aggregate] += 1;
    }
    return out;
  }, [matrix]);

  // Reset filter to All if the selected bucket becomes empty
  useEffect(() => {
    if (filter !== 'all' && counts[filter] === 0) {
      setFilter('all');
    }
  }, [filter, counts]);

  const filteredModels = useMemo(() => {
    if (!matrix) return [];
    const q = search.trim().toLowerCase();
    return [...matrix.models]
      .filter((m) => {
        if (filter !== 'all' && m.aggregate !== filter) return false;
        if (q && !m.id.toLowerCase().includes(q) && !m.name.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        const ra = SORT_RANK[a.aggregate];
        const rb = SORT_RANK[b.aggregate];
        if (ra !== rb) return ra - rb;
        return a.id.localeCompare(b.id);
      });
  }, [matrix, filter, search]);

  const visibleModels = filteredModels.slice(0, visibleLimit);
  const remainingCount = Math.max(0, filteredModels.length - visibleModels.length);

  const handleFetchModels = async () => {
    if (fetching) return;
    setFetching(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        fetchedCount: number;
        totalCount: number;
        accountErrors: Array<{ label: string; error: string }>;
        matrix: ProviderModelsMatrixResponse;
      }>(`/api/admin/providers/${encodeURIComponent(provider.manifest.id)}/models/fetch`, {
        method: 'POST',
      });
      setMatrix(res.matrix);
      onMatrixChanged?.();
      if (res.fetchedCount > 0) {
        toast.success(`Fetched ${res.fetchedCount} models (${res.totalCount} total)`);
      } else if (res.accountErrors.length > 0) {
        toast.error(res.accountErrors[0]?.error || 'Model fetch failed');
      } else {
        toast.message('No additional models returned by provider');
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to fetch models');
    } finally {
      setFetching(false);
    }
  };

  const probeModel = async (modelId: string, connectionId?: string, signal?: AbortSignal) => {
    setCheckingModels((prev) => {
      const next = new Set(prev);
      next.add(modelId);
      return next;
    });
    try {
      const res = await apiFetch<{ ok: boolean; matrix: ProviderModelsMatrixResponse }>(
        `/api/admin/providers/${encodeURIComponent(provider.manifest.id)}/models/check`,
        {
          method: 'POST',
          body: JSON.stringify(connectionId ? { modelId, connectionId } : { modelId }),
          signal,
        }
      );
      setMatrix(res.matrix);
    } finally {
      setCheckingModels((prev) => {
        const next = new Set(prev);
        next.delete(modelId);
        return next;
      });
    }
  };

  const handleCheckSingle = async (modelId: string, connectionId?: string) => {
    try {
      await probeModel(modelId, connectionId);
      onMatrixChanged?.();
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        toast.error(err instanceof Error ? err.message : `Failed to check ${modelId}`);
      }
    }
  };

  const handleCheckAll = async () => {
    if (checkingAll) {
      abortAllRef.current?.abort();
      abortAllRef.current = null;
      setCheckingAll(null);
      toast.message('Stopped model check');
      return;
    }
    const targets = filteredModels.map((m) => m.id);
    if (targets.length === 0) return;

    const controller = new AbortController();
    abortAllRef.current = controller;
    let done = 0;
    setCheckingAll({ done: 0, total: targets.length });

    let cursor = 0;
    const concurrency = 3;
    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
          while (cursor < targets.length && !controller.signal.aborted) {
            const idx = cursor++;
            const modelId = targets[idx];
            if (!modelId) continue;
            try {
              await probeModel(modelId, undefined, controller.signal);
            } catch {
              // individual model error is recorded or aborted
            } finally {
              done += 1;
              if (!controller.signal.aborted) {
                setCheckingAll({ done, total: targets.length });
              }
            }
          }
        })
      );
      if (!controller.signal.aborted) {
        onMatrixChanged?.();
        toast.success(`Checked ${targets.length} ${targets.length === 1 ? 'model' : 'models'}`);
      }
    } finally {
      abortAllRef.current = null;
      setCheckingAll(null);
    }
  };

  const handleToggleAccountModel = async (connectionId: string, modelId: string, nextDisabled: boolean) => {
    const key = `${connectionId}::${modelId}`;
    if (togglingKey === key) return;
    setTogglingKey(key);
    try {
      const res = await apiFetch<{ ok: boolean; matrix: ProviderModelsMatrixResponse | null }>(
        `/api/admin/connections/${encodeURIComponent(connectionId)}/models`,
        {
          method: 'PATCH',
          body: JSON.stringify({ modelId, disabled: nextDisabled }),
        }
      );
      if (res.matrix) setMatrix(res.matrix);
      onMatrixChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to update model status');
    } finally {
      setTogglingKey(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true">
        <div className="flex items-center justify-between gap-2">
          <div className="h-8 w-28 animate-pulse rounded-lg bg-zinc-900" />
          <div className="h-8 w-24 animate-pulse rounded-lg bg-zinc-900" />
        </div>
        <div className="divide-y divide-zinc-800/70 overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="flex items-center justify-between px-3.5 py-3">
              <div className="h-4 w-40 animate-pulse rounded bg-zinc-800/80" />
              <div className="h-4 w-16 animate-pulse rounded bg-zinc-800/80" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  const canCheck = Boolean(matrix?.canProbeChat && activeAccountCount > 0 && filteredModels.length > 0);
  const allowsNoAuthFetch = provider.manifest.authModes.includes('none');
  const canFetch = Boolean(matrix?.canFetchModels && (activeAccountCount > 0 || allowsNoAuthFetch));

  return (
    <div className="space-y-3.5">
      {/* Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={fetching || !canFetch}
            onClick={() => void handleFetchModels()}
            title={
              !matrix?.canFetchModels
                ? 'This provider uses a static model list'
                : !canFetch
                  ? 'Connect an account first to fetch models'
                  : 'Fetch live available models from provider API'
            }
            className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-45"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${fetching ? 'animate-spin' : ''}`} />
            {fetching ? 'Fetching...' : 'Fetch models'}
          </button>

          {checkingAll && (
            <span className="font-mono text-xs text-zinc-400 tabular-nums">
              {checkingAll.done}/{checkingAll.total}
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={!checkingAll && !canCheck}
          onClick={() => void handleCheckAll()}
          title={
            activeAccountCount === 0
              ? 'Connect and enable at least one account to check models'
              : 'Probe every listed model across active accounts'
          }
          className={`omni-press inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
            checkingAll
              ? 'border border-zinc-700 bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
              : 'bg-red-600 text-white hover:bg-red-500'
          }`}
        >
          {checkingAll ? (
            <>
              <Square className="h-3 w-3" />
              Stop
            </>
          ) : (
            <>
              <Play className="h-3 w-3" />
              Check all
            </>
          )}
        </button>
      </div>

      {/* Filters & search */}
      {matrix && matrix.models.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all' as const, label: 'All', count: counts.all },
                ...(counts.alive > 0 ? [{ id: 'alive' as const, label: 'Alive', count: counts.alive }] : []),
                ...(counts.partial > 0 ? [{ id: 'partial' as const, label: 'Account issue', count: counts.partial }] : []),
                ...(counts.dead > 0 ? [{ id: 'dead' as const, label: 'Dead', count: counts.dead }] : []),
                ...(counts.untested > 0 ? [{ id: 'untested' as const, label: 'Untested', count: counts.untested }] : []),
              ]
            ).map((chip) => {
              const active = filter === chip.id;
              const isPartial = chip.id === 'partial';
              return (
                <button
                  key={chip.id}
                  type="button"
                  onClick={() => setFilter(chip.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? isPartial
                        ? 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                        : 'border-zinc-600 bg-zinc-800 text-zinc-100'
                      : isPartial
                        ? 'border-amber-500/35 bg-amber-500/[0.08] text-amber-300 hover:border-amber-400/55'
                        : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <span>{chip.label}</span>
                  <span className="font-mono text-[11px] opacity-75 tabular-nums">{chip.count}</span>
                </button>
              );
            })}
          </div>

          {matrix.models.length >= 8 && (
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter models"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-1.5 pr-8 pl-9 text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear model filter"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-zinc-500 hover:text-zinc-200"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Empty states */}
      {!matrix || matrix.models.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-4 py-8 text-center">
          <p className="text-xs font-medium text-zinc-200">No models listed yet</p>
          <p className="mt-1 text-xs text-zinc-500">
            {activeAccountCount > 0
              ? 'Fetch the live catalog from this provider to inspect and verify available models.'
              : 'Connect an account to fetch and check available models.'}
          </p>
          <div className="mt-3 flex justify-center gap-2">
            {activeAccountCount === 0 ? (
              <button
                type="button"
                onClick={onAddAccount}
                className="omni-press rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
              >
                Add account
              </button>
            ) : canFetch ? (
              <button
                type="button"
                disabled={fetching}
                onClick={() => void handleFetchModels()}
                className="omni-press rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                {fetching ? 'Fetching...' : 'Fetch models'}
              </button>
            ) : null}
          </div>
        </div>
      ) : filteredModels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-4 py-6 text-center text-xs text-zinc-400">
          No models match the current filter.
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/40">
          <div className="divide-y divide-zinc-800/75">
            {visibleModels.map((m) => {
              const isExpanded = expandedId === m.id;
              const isChecking = checkingModels.has(m.id);
              const isDead = m.aggregate === 'dead';
              const isAlive = m.aggregate === 'alive';
              const isPartial = m.aggregate === 'partial';

              const rowBg = isPartial
                ? 'bg-amber-500/[0.09] hover:bg-amber-500/[0.13]'
                : isAlive
                  ? 'bg-emerald-500/[0.06] hover:bg-emerald-500/[0.10]'
                  : isDead
                    ? 'bg-zinc-950/40 hover:bg-zinc-900/60'
                    : 'hover:bg-zinc-900/70';

              const statusLabel =
                activeAccountCount === 0
                  ? 'No account'
                  : isAlive
                    ? activeAccountCount > 1
                      ? `${m.aliveCount}/${activeAccountCount}`
                      : 'Alive'
                    : isPartial
                      ? `${m.aliveCount}/${activeAccountCount} issue`
                      : isDead
                        ? activeAccountCount > 1
                          ? `0/${activeAccountCount} dead`
                          : 'Dead'
                        : 'Untested';

              const statusColor = isPartial
                ? 'text-amber-300'
                : isAlive
                  ? 'text-emerald-300'
                  : isDead
                    ? 'text-zinc-500'
                    : 'text-zinc-400';

              return (
                <div key={m.id}>
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={isExpanded}
                    onClick={() => setExpandedId(isExpanded ? null : m.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setExpandedId(isExpanded ? null : m.id);
                      }
                    }}
                    className={`flex cursor-pointer items-center justify-between gap-2 px-3 py-2.5 transition-colors focus:outline-none focus-visible:bg-zinc-800/70 ${rowBg}`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      {isExpanded ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div
                          className={`truncate font-mono text-xs ${
                            isDead
                              ? 'text-zinc-500 line-through'
                              : isPartial
                                ? 'text-amber-100'
                                : isAlive
                                  ? 'text-zinc-100'
                                  : 'text-zinc-300'
                          }`}
                          title={m.id}
                        >
                          {m.id}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      {m.accounts.length > 1 && (
                        <div className="flex items-center gap-1" aria-label="Per-account status">
                          {m.accounts.map((acc) => (
                            <span
                              key={acc.connectionId}
                              title={`${acc.label}: ${getAccountStatusText(acc)}`}
                              className={`h-2 w-2 rounded-[2px] ${getAccountMarkClass(acc)}`}
                            />
                          ))}
                        </div>
                      )}

                      <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                        <span className={statusColor}>{statusLabel}</span>
                        {m.fastestLatencyMs != null && !isDead && (
                          <span className="text-zinc-500">{m.fastestLatencyMs}ms</span>
                        )}
                      </div>

                      {activeAccountCount > 0 && matrix.canProbeChat && (
                        <button
                          type="button"
                          disabled={isChecking}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCheckSingle(m.id);
                          }}
                          className="rounded border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100 disabled:opacity-50"
                        >
                          {isChecking ? <Loader2 className="h-3 w-3 animate-spin" /> : 'Check'}
                        </button>
                      )}
                    </div>
                  </div>

                  {isExpanded && (
                    <div className="border-t border-zinc-800/70 bg-zinc-950/75 px-3 py-2.5">
                      {m.accounts.length === 0 ? (
                        <p className="text-xs text-zinc-500">Connect an account to test or configure this model.</p>
                      ) : (
                        <div className="divide-y divide-zinc-800/60">
                          {m.accounts.map((acc) => {
                            const toggleKey = `${acc.connectionId}::${m.id}`;
                            const isToggling = togglingKey === toggleKey;
                            const isAccDead = acc.disabled || acc.status === 'dead';
                            const isAccIssue = !acc.disabled && acc.status === 'degraded';
                            const isAccAlive = !acc.disabled && acc.status === 'alive';

                            return (
                              <div
                                key={acc.connectionId}
                                className="flex items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
                              >
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center gap-2 text-xs">
                                    <span className="truncate font-medium text-zinc-200">{acc.label}</span>
                                    <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                                      pri {acc.priority}
                                    </span>
                                  </div>
                                  <div
                                    title={acc.lastError ?? undefined}
                                    className={`mt-0.5 truncate text-[11px] ${
                                      !acc.enabled
                                        ? 'text-zinc-500'
                                        : isAccDead
                                          ? 'text-zinc-500 line-through'
                                          : isAccIssue
                                            ? 'text-amber-300'
                                            : isAccAlive
                                              ? 'text-emerald-300'
                                              : 'text-zinc-400'
                                    }`}
                                  >
                                    {getAccountStatusText(acc)}
                                  </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-2">
                                  {acc.enabled && matrix.canProbeChat && (
                                    <button
                                      type="button"
                                      disabled={isChecking}
                                      onClick={() => void handleCheckSingle(m.id, acc.connectionId)}
                                      className="rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                                    >
                                      Check
                                    </button>
                                  )}

                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={!acc.disabled}
                                    aria-label={`${acc.disabled ? 'Enable' : 'Disable'} ${m.id} on ${acc.label}`}
                                    disabled={isToggling}
                                    title={
                                      acc.disabled
                                        ? 'Skipped on this account only. Click to re-enable in chains.'
                                        : 'Active on this account. Click to disable on this account without affecting other accounts or chains.'
                                    }
                                    onClick={() => void handleToggleAccountModel(acc.connectionId, m.id, !acc.disabled)}
                                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:opacity-50 ${
                                      acc.disabled
                                        ? 'border-zinc-700 bg-zinc-800'
                                        : 'border-emerald-500/50 bg-emerald-500/25'
                                    }`}
                                  >
                                    <span
                                      className={`inline-block h-3.5 w-3.5 rounded-full transition-transform ${
                                        acc.disabled
                                          ? 'translate-x-0.5 bg-zinc-400'
                                          : 'translate-x-4 bg-emerald-300'
                                      }`}
                                    />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {remainingCount > 0 && (
            <div className="border-t border-zinc-800/80 p-2 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 50)}
                className="w-full rounded-lg py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
              >
                Show more ({remainingCount} remaining)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
