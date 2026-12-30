import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  Clock,
  Cpu,
  Gauge,
  Globe,
  KeyRound,
  Layers,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Server,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  Snowflake,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  apiFetch,
  formatCompact,
  formatCountdown,
  type BudgetsResponse,
  type BudgetWindowSpec,
  type DefaultGuardItem,
  type EnrichedBudgetItem,
  type OverviewData,
  type ProviderItem,
  type RateOverflowAction,
  type RatePacingMode,
} from '../lib/api';
import { ProviderEmblem } from './ProviderEmblem';
import type { ApiKeyItem, EndpointItem } from './EndpointsView';

type TargetTab = 'provider' | 'apikey' | 'endpoint' | 'global';
type AccountMode = 'provider_each' | 'account' | 'provider';
type StatusFilter = 'all' | 'active' | 'draining' | 'capped' | 'paused';
type WindowPresetKey =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'rolling_5h'
  | 'rolling_1h'
  | 'rate_1m'
  | 'rate_10s'
  | 'rate_1s'
  | 'rate_custom'
  | 'concurrency';

interface DraftWindow {
  id: string;
  preset: WindowPresetKey;
  unit: 'tokens' | 'requests' | 'usd' | 'concurrent';
  limitInput: string;
  resetTimeUtc: string;
  customSeconds: string;
  pacing: RatePacingMode;
  overflow: RateOverflowAction;
  maxWaitSec: string;
}

const QUICK_PRESETS: Array<{
  label: string;
  unit: DraftWindow['unit'];
  preset: WindowPresetKey;
  value: string;
  mode: 'hard' | 'soft';
  pacing?: RatePacingMode;
  overflow?: RateOverflowAction;
  maxWaitSec?: string;
}> = [
  { label: '10 RPM · Smooth', unit: 'requests', preset: 'rate_1m', value: '10', mode: 'hard', pacing: 'smooth', overflow: 'failover_then_queue', maxWaitSec: '45' },
  { label: '25 RPM · Smooth', unit: 'requests', preset: 'rate_1m', value: '25', mode: 'hard', pacing: 'smooth', overflow: 'failover_then_queue', maxWaitSec: '45' },
  { label: '1 RPS · Smooth', unit: 'requests', preset: 'rate_1s', value: '1', mode: 'hard', pacing: 'smooth', overflow: 'failover_then_queue', maxWaitSec: '45' },
  { label: '2 Concurrent · Queue', unit: 'concurrent', preset: 'concurrency', value: '2', mode: 'hard', overflow: 'failover_then_queue', maxWaitSec: '45' },
  { label: '250K / day', unit: 'tokens', preset: 'daily', value: '250K', mode: 'hard' },
  { label: '1M / day', unit: 'tokens', preset: 'daily', value: '1M', mode: 'hard' },
  { label: '1.5M / day UTC', unit: 'tokens', preset: 'daily', value: '1.5M', mode: 'hard' },
  { label: '500K / 5h', unit: 'tokens', preset: 'rolling_5h', value: '500K', mode: 'hard' },
  { label: '$5 / day', unit: 'usd', preset: 'daily', value: '5', mode: 'hard' },
];

function parseCompactNumber(raw: string): number {
  const cleaned = raw.trim().replace(/,/g, '').replace(/^\$/, '').toUpperCase();
  if (!cleaned) return NaN;
  const match = cleaned.match(/^(\d+(?:\.\d+)?)\s*([KMB])?$/);
  if (!match) return Number(cleaned);
  const base = Number(match[1]);
  const suffix = match[2];
  if (suffix === 'K') return Math.round(base * 1_000);
  if (suffix === 'M') return Math.round(base * 1_000_000);
  if (suffix === 'B') return Math.round(base * 1_000_000_000);
  return base;
}

function formatUnitValue(val: number, unit: string): string {
  if (unit === 'usd') return `$${val >= 10 ? val.toFixed(2) : val.toFixed(3)}`;
  if (unit === 'concurrent') return `${Math.round(val)} active`;
  if (unit === 'requests') return `${formatCompact(val)} req`;
  return `${formatCompact(val)} tok`;
}

function isRatePreset(preset: WindowPresetKey): boolean {
  return preset === 'rate_1s' || preset === 'rate_10s' || preset === 'rate_1m' || preset === 'rate_custom';
}

function describeWindowSpec(w: BudgetWindowSpec): string {
  if (w.kind === 'concurrency') return 'Concurrency';
  if (w.kind === 'calendar') {
    const p = w.calendarPeriod === 'month' ? 'Monthly' : w.calendarPeriod === 'week' ? 'Weekly' : 'Daily';
    return `${p} UTC${w.resetTimeUtc && w.resetTimeUtc !== '00:00' ? ` (${w.resetTimeUtc})` : ''}`;
  }
  const secs = w.periodSeconds ?? 60;
  if (secs >= 3600) {
    const hrs = Math.round((secs / 3600) * 10) / 10;
    return `Rolling ${hrs}h`;
  }
  if (secs === 60) return 'Per Minute (RPM)';
  if (secs === 1) return 'Per Second (RPS)';
  if (secs > 60 && secs % 60 === 0) return `${Math.round(secs / 60)}m rate`;
  return `Every ${secs}s`;
}

function windowSpecToDraft(w: BudgetWindowSpec): DraftWindow {
  let preset: WindowPresetKey = 'daily';
  let customSeconds = '60';
  if (w.kind === 'concurrency') preset = 'concurrency';
  else if (w.kind === 'calendar') {
    preset = w.calendarPeriod === 'month' ? 'monthly' : w.calendarPeriod === 'week' ? 'weekly' : 'daily';
  } else {
    const secs = w.periodSeconds ?? 60;
    customSeconds = String(secs);
    if (secs >= 14400) preset = 'rolling_5h';
    else if (secs >= 1800) preset = 'rolling_1h';
    else if (secs === 60) preset = 'rate_1m';
    else if (secs === 10) preset = 'rate_10s';
    else if (secs === 1) preset = 'rate_1s';
    else preset = 'rate_custom';
  }
  return {
    id: w.id,
    preset,
    unit: w.kind === 'concurrency' ? 'concurrent' : w.unit,
    limitInput: String(w.limit),
    resetTimeUtc: w.resetTimeUtc ?? '00:00',
    customSeconds,
    pacing: w.pacing ?? 'smooth',
    overflow: w.overflow ?? (w.kind === 'rate' || w.kind === 'concurrency' ? 'failover_then_queue' : 'reject'),
    maxWaitSec: String(Math.round((w.maxQueueWaitMs ?? 45_000) / 1000)),
  };
}

function draftToWindowSpec(d: DraftWindow, index: number): BudgetWindowSpec | null {
  const parsed = parseCompactNumber(d.limitInput);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const waitSec = Number(d.maxWaitSec);
  const maxQueueWaitMs =
    Number.isFinite(waitSec) && waitSec >= 1 ? Math.min(300_000, Math.round(waitSec * 1000)) : 45_000;

  if (d.preset === 'concurrency' || d.unit === 'concurrent') {
    return {
      id: d.id || `conc-${index + 1}`,
      kind: 'concurrency',
      unit: 'concurrent',
      limit: Math.max(1, Math.round(parsed)),
      overflow: d.overflow,
      maxQueueWaitMs: d.overflow === 'reject' ? undefined : maxQueueWaitMs,
    };
  }
  if (d.preset === 'daily' || d.preset === 'weekly' || d.preset === 'monthly') {
    const calendarPeriod = d.preset === 'monthly' ? 'month' : d.preset === 'weekly' ? 'week' : 'day';
    return {
      id: d.id || `${calendarPeriod}-${d.unit}-${index + 1}`,
      kind: 'calendar',
      unit: d.unit,
      limit: parsed,
      calendarPeriod,
      resetTimeUtc: /^\d{2}:\d{2}$/.test(d.resetTimeUtc) ? d.resetTimeUtc : '00:00',
    };
  }
  if (isRatePreset(d.preset)) {
    const customSecs = Number(d.customSeconds);
    const periodSeconds =
      d.preset === 'rate_1s'
        ? 1
        : d.preset === 'rate_10s'
          ? 10
          : d.preset === 'rate_1m'
            ? 60
            : Number.isFinite(customSecs) && customSecs > 0
              ? customSecs
              : 60;
    return {
      id: d.id || `${d.preset}-${d.unit}-${index + 1}`,
      kind: 'rate',
      unit: d.unit,
      limit: parsed,
      periodSeconds,
      pacing: d.unit === 'requests' ? d.pacing : undefined,
      overflow: d.overflow,
      maxQueueWaitMs: d.overflow === 'reject' ? undefined : maxQueueWaitMs,
    };
  }
  const periodSeconds = d.preset === 'rolling_5h' ? 18_000 : 3_600;
  return {
    id: d.id || `${d.preset}-${d.unit}-${index + 1}`,
    kind: 'rolling',
    unit: d.unit,
    limit: parsed,
    periodSeconds,
  };
}

function defaultDraftWindow(): DraftWindow {
  return {
    id: 'daily-hard',
    preset: 'daily',
    unit: 'tokens',
    limitInput: '1M',
    resetTimeUtc: '00:00',
    customSeconds: '60',
    pacing: 'smooth',
    overflow: 'failover_then_queue',
    maxWaitSec: '45',
  };
}

export function BudgetsView({
  providers,
  connections,
  endpoints,
  keys,
  onRefresh,
}: {
  providers: ProviderItem[];
  connections: OverviewData['connections'];
  endpoints: EndpointItem[];
  keys: ApiKeyItem[];
  onRefresh: () => void;
}) {
  const qc = useQueryClient();
  const budgetsQ = useQuery({
    queryKey: ['budgets-detail'],
    queryFn: () => apiFetch<BudgetsResponse>('/api/admin/budgets'),
    refetchInterval: 4000,
  });

  const sortedProviders = useMemo(() => {
    const connectedIds = new Set(connections.map((c) => c.providerId));
    return [...providers].sort((a, b) => {
      const aConn = connectedIds.has(a.manifest.id);
      const bConn = connectedIds.has(b.manifest.id);
      if (aConn !== bConn) return aConn ? -1 : 1;
      return a.manifest.name.localeCompare(b.manifest.name);
    });
  }, [providers, connections]);

  const defaultProviderId = sortedProviders[0]?.manifest.id ?? 'workbuddy';

  // Builder state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [targetTab, setTargetTab] = useState<TargetTab>('provider');
  const [selectedProviderId, setSelectedProviderId] = useState<string>(defaultProviderId);
  const [accountMode, setAccountMode] = useState<AccountMode>('provider_each');
  const [selectedConnectionId, setSelectedConnectionId] = useState<string>(connections[0]?.id ?? '');
  const [modelScope, setModelScope] = useState<'all' | 'specific'>('all');
  const [selectedModels, setSelectedModels] = useState<string[]>([]);
  const [modelSearch, setModelSearch] = useState('');
  const [selectedApiKeyId, setSelectedApiKeyId] = useState<string>(keys[0]?.id ?? '');
  const [selectedEndpointId, setSelectedEndpointId] = useState<string>(endpoints[0]?.id ?? '');
  const [mode, setMode] = useState<'hard' | 'soft'>('hard');
  const [drainPct, setDrainPct] = useState<number>(85);
  const [windows, setWindows] = useState<DraftWindow[]>([defaultDraftWindow()]);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);

  // Filter & UI interaction state
  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [confirmFreeze, setConfirmFreeze] = useState(false);
  const [confirmResetId, setConfirmResetId] = useState<string | null>(null);
  const [defaultsOpen, setDefaultsOpen] = useState(false);

  const budgets = budgetsQ.data?.budgets ?? [];
  const defaultGuards = budgetsQ.data?.defaultGuards ?? [];
  const globalFreeze = budgetsQ.data?.globalFreeze ?? false;
  const totalQueued = budgetsQ.data?.totalQueued ?? 0;

  const activeProviderId = useMemo(() => {
    if (sortedProviders.some((p) => p.manifest.id === selectedProviderId)) return selectedProviderId;
    return sortedProviders[0]?.manifest.id ?? selectedProviderId;
  }, [sortedProviders, selectedProviderId]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.manifest.id === activeProviderId),
    [providers, activeProviderId]
  );

  const providerConnections = useMemo(
    () =>
      connections
        .filter((c) => c.providerId === activeProviderId)
        .sort((a, b) => a.priority - b.priority),
    [connections, activeProviderId]
  );

  const effectiveConnectionId = useMemo(() => {
    if (providerConnections.some((c) => c.id === selectedConnectionId)) return selectedConnectionId;
    return providerConnections[0]?.id ?? '';
  }, [providerConnections, selectedConnectionId]);

  const catalogModels = useMemo(() => {
    const list = activeProvider?.staticModels ?? [];
    const q = modelSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (m) => m.id.toLowerCase().includes(q) || (m.name?.toLowerCase().includes(q) ?? false)
    );
  }, [activeProvider, modelSearch]);

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ['budgets-detail'] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
    onRefresh();
  };

  const resetBuilder = () => {
    setEditingId(null);
    setTargetTab('provider');
    setAccountMode('provider_each');
    setModelScope('all');
    setSelectedModels([]);
    setModelSearch('');
    setMode('hard');
    setDrainPct(85);
    setWindows([defaultDraftWindow()]);
    setShowAdvanced(false);
  };

  const toggleModelSelection = (modelId: string) => {
    const clean = modelId.trim();
    if (!clean) return;
    setSelectedModels((prev) => {
      if (prev.includes(clean)) return prev.filter((m) => m !== clean);
      // When editing a single existing rule, replace with the newly chosen model
      if (editingId) return [clean];
      return [...prev, clean];
    });
  };

  const addCustomModel = () => {
    const clean = modelSearch.trim();
    if (!clean) return;
    if (!selectedModels.includes(clean)) {
      setSelectedModels((prev) => (editingId ? [clean] : [...prev, clean]));
    }
    setModelSearch('');
  };

  const applyQuickPreset = (p: (typeof QUICK_PRESETS)[number]) => {
    setMode(p.mode);
    setWindows((prev) => {
      const first = prev[0] ?? defaultDraftWindow();
      const updated: DraftWindow = {
        ...first,
        id: `${p.preset}-${p.unit}`,
        preset: p.preset,
        unit: p.unit,
        limitInput: p.value,
        pacing: p.pacing ?? first.pacing,
        overflow: p.overflow ?? first.overflow,
        maxWaitSec: p.maxWaitSec ?? first.maxWaitSec,
      };
      return [updated, ...prev.slice(1)];
    });
  };

  const handleEditBudget = (b: EnrichedBudgetItem) => {
    setEditingId(b.id);
    setMode(b.mode);
    setDrainPct(Math.round((b.drainAt ?? 0.85) * 100));
    setWindows(b.windows.length > 0 ? b.windows.map(windowSpecToDraft) : [defaultDraftWindow()]);
    setShowAdvanced(b.windows.length > 1 || b.mode === 'soft' || Math.round((b.drainAt ?? 0.85) * 100) !== 85);

    if (b.scopeKind === 'global') {
      setTargetTab('global');
      setModelScope('all');
      setSelectedModels([]);
    } else if (b.scopeKind === 'apikey') {
      setTargetTab('apikey');
      setSelectedApiKeyId(b.scopeId);
      setModelScope('all');
      setSelectedModels([]);
    } else if (b.scopeKind === 'endpoint') {
      setTargetTab('endpoint');
      setSelectedEndpointId(b.scopeId);
      setModelScope('all');
      setSelectedModels([]);
    } else {
      setTargetTab('provider');
      if (b.display?.providerId) setSelectedProviderId(b.display.providerId);
      if (b.scopeKind === 'provider_each') {
        setAccountMode('provider_each');
      } else if (b.scopeKind === 'account' || b.scopeKind === 'account_model') {
        setAccountMode('account');
        if (b.display?.connectionId) setSelectedConnectionId(b.display.connectionId);
      } else {
        setAccountMode('provider');
      }
      if (b.display?.modelId) {
        setModelScope('specific');
        setSelectedModels([b.display.modelId]);
      } else {
        setModelScope('all');
        setSelectedModels([]);
      }
    }
    toast.info(`Editing ${b.display?.title ?? b.scopeId}`);
  };

  const handleOverrideDefault = (g: DefaultGuardItem) => {
    setEditingId(null);
    setTargetTab('provider');
    setSelectedProviderId(g.providerId);
    setAccountMode('account');
    setSelectedConnectionId(g.connectionId);
    setModelScope('all');
    setSelectedModels([]);
    setMode('hard');
    setDrainPct(85);
    setWindows(g.windows.length > 0 ? g.windows.map(windowSpecToDraft) : [defaultDraftWindow()]);
    setShowAdvanced(g.windows.length > 1);
    toast.info(`Loaded ${g.providerName} · ${g.accountLabel} default guard into builder`);
  };

  const handleSave = async () => {
    const compiledWindows: BudgetWindowSpec[] = [];
    for (let i = 0; i < windows.length; i++) {
      const spec = draftToWindowSpec(windows[i]!, i);
      if (!spec) {
        toast.error(`Window #${i + 1} needs a valid positive limit`);
        return;
      }
      compiledWindows.push(spec);
    }

    let scopeKind: string;
    let scopeId: string;
    let modelsPayload: string[] | undefined;

    if (targetTab === 'global') {
      scopeKind = 'global';
      scopeId = '*';
    } else if (targetTab === 'apikey') {
      const kId = selectedApiKeyId || keys[0]?.id;
      if (!kId) {
        toast.error('Create a Virtual API Key in Endpoints & Keys first');
        return;
      }
      scopeKind = 'apikey';
      scopeId = kId;
    } else if (targetTab === 'endpoint') {
      const epId = selectedEndpointId || endpoints[0]?.id;
      if (!epId) {
        toast.error('No endpoint available');
        return;
      }
      scopeKind = 'endpoint';
      scopeId = epId;
    } else {
      if (!activeProviderId) {
        toast.error('Select a provider');
        return;
      }
      if (modelScope === 'specific' && selectedModels.length === 0) {
        toast.error('Select at least one specific model, or switch to All Models');
        return;
      }
      if (accountMode === 'account') {
        if (!effectiveConnectionId) {
          toast.error(`Connect an account for ${activeProvider?.manifest.name ?? activeProviderId} first, or use "Each Account"`);
          return;
        }
        scopeKind = modelScope === 'specific' ? 'account_model' : 'account';
        scopeId = effectiveConnectionId;
        modelsPayload = modelScope === 'specific' ? selectedModels : undefined;
      } else if (accountMode === 'provider_each') {
        scopeKind = 'provider_each';
        scopeId = activeProviderId;
        modelsPayload = modelScope === 'specific' ? selectedModels : undefined;
      } else {
        scopeKind = modelScope === 'specific' ? 'model' : 'provider';
        scopeId = activeProviderId;
        modelsPayload = modelScope === 'specific' ? selectedModels : undefined;
      }
    }

    setSaving(true);
    try {
      await apiFetch('/api/admin/budgets', {
        method: 'POST',
        body: JSON.stringify({
          id: editingId ?? undefined,
          scopeKind,
          scopeId,
          models: modelsPayload,
          mode,
          drainAt: drainPct / 100,
          windows: compiledWindows,
          enabled: true,
        }),
      });
      const count = !editingId && modelsPayload && modelsPayload.length > 1 ? modelsPayload.length : 1;
      toast.success(
        editingId
          ? 'Token limit updated'
          : count > 1
            ? `Saved ${count} model hard limits`
            : `${mode === 'hard' ? 'Hard' : 'Soft'} token limit saved`
      );
      resetBuilder();
      refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save limit');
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
      toast.success(b.enabled ? 'Limit paused' : 'Limit resumed');
      refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to update');
    }
  };

  const handleResetUsage = async (b: EnrichedBudgetItem) => {
    try {
      await apiFetch(`/api/admin/budgets/${b.id}/reset`, { method: 'POST' });
      setConfirmResetId(null);
      toast.success(`Reset active usage counter for ${b.display?.title ?? b.scopeId}`);
      refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to reset counter');
    }
  };

  const handleDelete = async (b: EnrichedBudgetItem) => {
    try {
      await apiFetch(`/api/admin/budgets/${b.id}`, { method: 'DELETE' });
      if (editingId === b.id) resetBuilder();
      toast.success('Limit deleted');
      refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to delete');
    }
  };

  const handleToggleFreeze = async (nextFrozen: boolean) => {
    try {
      await apiFetch('/api/admin/budgets/freeze', {
        method: 'POST',
        body: JSON.stringify({ frozen: nextFrozen }),
      });
      setConfirmFreeze(false);
      toast.success(nextFrozen ? 'Global Emergency Freeze activated — all proxy traffic paused' : 'Traffic resumed');
      refreshAll();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to toggle freeze');
    }
  };

  // KPI metrics
  const summary = useMemo(() => {
    let activeHard = 0;
    let softCount = 0;
    let draining = 0;
    let capped = 0;
    for (const b of budgets) {
      if (!b.enabled) continue;
      if (b.mode === 'hard') activeHard += 1;
      else softCount += 1;
      if (b.allCapped) capped += 1;
      else if (b.statuses.some((s) => s.isDraining)) draining += 1;
    }
    return { activeHard, softCount, draining, capped };
  }, [budgets]);

  // Distinct providers present in existing budgets for quick filter
  const budgetProviders = useMemo(() => {
    const seen = new Map<string, string>();
    for (const b of budgets) {
      if (b.display?.providerId) {
        seen.set(b.display.providerId, b.display.providerName ?? b.display.providerId);
      }
    }
    return Array.from(seen.entries());
  }, [budgets]);

  const filteredBudgets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return budgets.filter((b) => {
      if (providerFilter !== 'all' && b.display?.providerId !== providerFilter) return false;
      if (statusFilter === 'paused' && b.enabled) return false;
      if (statusFilter === 'capped' && !b.allCapped) return false;
      if (statusFilter === 'draining' && (!b.enabled || b.allCapped || !b.statuses.some((s) => s.isDraining))) return false;
      if (statusFilter === 'active' && (!b.enabled || b.allCapped)) return false;
      if (q) {
        const hay = [
          b.display?.title,
          b.display?.subtitle,
          b.display?.providerName,
          b.display?.accountLabel,
          b.display?.modelId,
          b.scopeId,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [budgets, search, providerFilter, statusFilter]);

  const primaryLimitParsed = parseCompactNumber(windows[0]?.limitInput ?? '');

  return (
    <div className="space-y-5">
      {/* Emergency Freeze Active Banner */}
      <AnimatePresence>
        {globalFreeze && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-red-500/60 bg-gradient-to-r from-red-600/25 via-red-500/15 to-zinc-950/90 px-4 py-3 shadow-[0_8px_28px_-10px_rgba(239,68,68,0.55)]"
          >
            <div className="flex items-center gap-2.5 text-xs">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-red-500/25 text-red-300 ring-1 ring-red-500/50">
                <Snowflake className="h-4 w-4" />
              </span>
              <div>
                <div className="font-semibold text-red-200">Global Emergency Freeze is Active</div>
                <div className="text-[11px] text-red-200/80">
                  All incoming proxy requests are stopped with HTTP 503 until you resume routing.
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleToggleFreeze(false)}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
            >
              <Play className="h-3.5 w-3.5" /> Resume All Traffic
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Row 1: Summary & Kill-Switch Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[
          {
            title: 'Active hard caps',
            value: String(summary.activeHard),
            sub: `${summary.softCount} soft, ${defaultGuards.length} built-in defaults`,
            valueClass: 'text-zinc-100',
          },
          {
            title: 'Near drain / queued',
            value: totalQueued > 0 ? `${summary.draining} · ${totalQueued}q` : String(summary.draining),
            sub: totalQueued > 0 ? `${totalQueued} request(s) paced smoothly in queue` : 'Shifting traffic to fresher accounts',
            valueClass: totalQueued > 0 || summary.draining > 0 ? 'text-amber-300' : 'text-zinc-100',
          },
          {
            title: 'Exhausted pools',
            value: String(summary.capped),
            sub: summary.capped > 0 ? 'Stopped cleanly with HTTP 429' : 'All pools have headroom',
            valueClass: summary.capped > 0 ? 'text-red-400' : 'text-emerald-400',
          },
        ].map((card) => (
          <div key={card.title} className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="text-xs font-medium text-zinc-400">{card.title}</div>
            <div className={`mt-1.5 text-xl font-semibold tracking-tight tabular-nums ${card.valueClass}`}>
              {card.value}
            </div>
            <div className="mt-1 text-xs text-zinc-500">{card.sub}</div>
          </div>
        ))}

        {/* Card 4: Global Kill-Switch Control */}
        <div
          className={`rounded-xl border p-4 ${
            globalFreeze
              ? 'border-red-500/60 bg-red-950/30'
              : 'border-zinc-800 bg-zinc-900/60'
          }`}
        >
          <div className="flex h-full flex-col justify-between gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-zinc-400">Gateway kill-switch</div>
                <div className={`mt-0.5 text-sm font-semibold ${globalFreeze ? 'text-red-300' : 'text-emerald-400'}`}>
                  {globalFreeze ? 'Frozen (503)' : 'Routing active'}
                </div>
              </div>
              <Snowflake className={`h-4 w-4 ${globalFreeze ? 'text-red-400' : 'text-zinc-500'}`} />
            </div>

            {globalFreeze ? (
              <button
                type="button"
                onClick={() => void handleToggleFreeze(false)}
                className="omni-press w-full rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-500/25"
              >
                Unfreeze traffic
              </button>
            ) : confirmFreeze ? (
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleToggleFreeze(true)}
                  className="omni-press flex-1 rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                >
                  Confirm freeze
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmFreeze(false)}
                  className="rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmFreeze(true)}
                className="omni-press w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:border-red-500/50 hover:text-red-300"
              >
                Emergency freeze
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Row 2: 12-Column Workspace */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* LEFT COLUMN (5 cols): Token Limit Builder */}
        <div className="lg:col-span-5">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Gauge className="h-4 w-4 text-zinc-400" />
                <h2 className="text-sm font-semibold text-zinc-100">
                  {editingId ? 'Edit token limit' : 'Add token limit'}
                </h2>
              </div>
              {editingId && (
                <button
                  type="button"
                  onClick={resetBuilder}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800"
                >
                  <X className="h-3.5 w-3.5" /> Cancel
                </button>
              )}
            </div>

            {/* Scope Tabs */}
            <div className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-zinc-800/90 bg-zinc-950/80 p-1 sm:grid-cols-4">
              {(
                [
                  { id: 'provider' as const, label: 'Provider', icon: Cpu },
                  { id: 'apikey' as const, label: 'API Key', icon: KeyRound },
                  { id: 'endpoint' as const, label: 'Endpoint', icon: Server },
                  { id: 'global' as const, label: 'Global', icon: Globe },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                const active = targetTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTargetTab(t.id)}
                    className={`omni-press flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-medium whitespace-nowrap transition-colors ${
                      active
                        ? 'bg-red-500/20 text-red-200 ring-1 ring-red-500/40'
                        : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Icon className="h-3 w-3 shrink-0" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Target Selection Area */}
            <div className="mt-4 space-y-3.5">
              {targetTab === 'provider' && (
                <>
                  {/* Provider Picker with Emblem */}
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">Provider</label>
                    <div className="flex items-center gap-2.5">
                      <ProviderEmblem
                        providerId={activeProviderId}
                        accent={activeProvider?.manifest.color ?? '#ef4444'}
                        hovered={false}
                      />
                      <select
                        value={activeProviderId}
                        onChange={(e) => {
                          setSelectedProviderId(e.target.value);
                          setSelectedModels([]);
                          setModelSearch('');
                        }}
                        className="h-10 min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                      >
                        {sortedProviders.map((p) => {
                          const acctCount = connections.filter((c) => c.providerId === p.manifest.id).length;
                          return (
                            <option key={p.manifest.id} value={p.manifest.id}>
                              {p.manifest.name} {acctCount > 0 ? `(${acctCount} connected)` : ''}
                            </option>
                          );
                        })}
                      </select>
                    </div>
                  </div>

                  {/* Account Scope Mode Selector */}
                  <div>
                    <label className="mb-1.5 block text-xs font-medium text-zinc-300">Account Scope</label>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {(
                        [
                          {
                            id: 'provider_each' as const,
                            title: 'Each Account',
                            hint: 'Auto-failover pool',
                          },
                          {
                            id: 'account' as const,
                            title: 'One Account',
                            hint: 'Single account',
                          },
                          {
                            id: 'provider' as const,
                            title: 'Shared Pool',
                            hint: 'Combined total',
                          },
                        ] as const
                      ).map((opt) => {
                        const active = accountMode === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setAccountMode(opt.id)}
                            className={`omni-press rounded-xl border p-2.5 text-left transition-all ${
                              active
                                ? 'border-red-500/60 bg-red-500/12 text-zinc-50 shadow-[0_6px_18px_-10px_rgba(239,68,68,0.65)]'
                                : 'border-zinc-800/90 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700'
                            }`}
                          >
                            <div className="text-xs font-semibold leading-tight">{opt.title}</div>
                            <div className="mt-0.5 text-[10.5px] text-zinc-400">{opt.hint}</div>
                          </button>
                        );
                      })}
                    </div>

                    {accountMode === 'account' && (
                      <div className="mt-2.5">
                        {providerConnections.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                            No accounts connected for {activeProvider?.manifest.name ?? activeProviderId} yet. Switch to{' '}
                            <strong>Each Account</strong> to pre-configure it automatically.
                          </div>
                        ) : (
                          <select
                            value={effectiveConnectionId}
                            onChange={(e) => setSelectedConnectionId(e.target.value)}
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                          >
                            {providerConnections.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.label} · P{c.priority} · {c.status}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Model Picker */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <label className="text-xs font-medium text-zinc-300">Models</label>
                      <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => {
                            setModelScope('all');
                            setSelectedModels([]);
                          }}
                          className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                            modelScope === 'all' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          All Models
                        </button>
                        <button
                          type="button"
                          onClick={() => setModelScope('specific')}
                          className={`rounded-md px-2.5 py-0.5 font-medium transition-colors ${
                            modelScope === 'specific'
                              ? 'bg-red-500/20 text-red-200'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          Specific Model(s)
                        </button>
                      </div>
                    </div>

                    {modelScope === 'specific' && (
                      <div className="space-y-2 rounded-xl border border-zinc-800/90 bg-zinc-950/70 p-3">
                        {/* Selected Model Chips */}
                        {selectedModels.length > 0 && (
                          <div className="flex flex-wrap gap-1.5">
                            {selectedModels.map((m) => (
                              <span
                                key={m}
                                className="inline-flex items-center gap-1 rounded-lg border border-red-500/45 bg-red-500/15 px-2 py-0.5 font-mono text-[11px] text-red-200"
                              >
                                {m}
                                <button
                                  type="button"
                                  onClick={() => toggleModelSelection(m)}
                                  className="rounded hover:text-white"
                                  aria-label={`Remove ${m}`}
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}

                        {/* Search / Custom Model Input */}
                        <div className="flex gap-1.5">
                          <div className="relative flex-1">
                            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                            <input
                              value={modelSearch}
                              onChange={(e) => setModelSearch(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  addCustomModel();
                                }
                              }}
                              placeholder="Search catalog or type custom model ID..."
                              className="w-full rounded-lg border border-zinc-800 bg-zinc-900/90 py-1.5 pr-2.5 pl-8 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={addCustomModel}
                            disabled={!modelSearch.trim()}
                            className="omni-press rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-40"
                          >
                            Add
                          </button>
                        </div>

                        {/* Provider Catalog Quick Picker */}
                        {catalogModels.length > 0 && (
                          <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pt-1">
                            {catalogModels.slice(0, 24).map((m) => {
                              const picked = selectedModels.includes(m.id);
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => toggleModelSelection(m.id)}
                                  className={`rounded-lg border px-2 py-1 font-mono text-[11px] transition-colors ${
                                    picked
                                      ? 'border-red-500/60 bg-red-500/20 text-red-200'
                                      : 'border-zinc-800 bg-zinc-900/70 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100'
                                  }`}
                                >
                                  {m.id}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </>
              )}

              {targetTab === 'apikey' && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">Virtual API Key</label>
                  {keys.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-zinc-800 p-3 text-xs text-zinc-500">
                      No API keys created yet. Generate one in Endpoints & Keys.
                    </div>
                  ) : (
                    <select
                      value={selectedApiKeyId || keys[0]?.id || ''}
                      onChange={(e) => setSelectedApiKeyId(e.target.value)}
                      className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                    >
                      {keys.map((k) => (
                        <option key={k.id} value={k.id}>
                          {k.label} ({k.keyPrefix}...)
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              )}

              {targetTab === 'endpoint' && (
                <div>
                  <label className="mb-1.5 block text-xs font-medium text-zinc-300">Custom Endpoint</label>
                  <select
                    value={selectedEndpointId || endpoints[0]?.id || ''}
                    onChange={(e) => setSelectedEndpointId(e.target.value)}
                    className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                  >
                    {endpoints.map((ep) => (
                      <option key={ep.id} value={ep.id}>
                        {ep.name} (/e/{ep.slug})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {targetTab === 'global' && (
                <div className="rounded-xl border border-zinc-800/90 bg-zinc-950/70 p-3 text-xs text-zinc-300">
                  Applies a master ceiling across every provider, account, and model in Omni-RedRouter.
                </div>
              )}

              {/* Quick Presets */}
              <div>
                <div className="mb-1.5 text-xs font-medium text-zinc-300">Quick Presets</div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => applyQuickPreset(p)}
                      className="omni-press rounded-lg border border-zinc-800 bg-zinc-950/80 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:border-red-500/50 hover:text-red-200"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Primary Cap Inputs */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-medium text-zinc-300">Limit Ceiling</label>
                  {Number.isFinite(primaryLimitParsed) && primaryLimitParsed > 0 && (
                    <span className="font-mono text-[11px] text-zinc-400 tabular-nums">
                      = {formatUnitValue(primaryLimitParsed, windows[0]?.unit ?? 'tokens')}
                    </span>
                  )}
                </div>

                {windows.map((win, idx) => {
                  const showPacingControls = isRatePreset(win.preset) || win.preset === 'concurrency';
                  const parsedLim = parseCompactNumber(win.limitInput);
                  const secsForSpacing =
                    win.preset === 'rate_1s'
                      ? 1
                      : win.preset === 'rate_10s'
                        ? 10
                        : win.preset === 'rate_1m'
                          ? 60
                          : Number(win.customSeconds) || 60;
                  const smoothGapSec =
                    Number.isFinite(parsedLim) && parsedLim > 0 && secsForSpacing > 0
                      ? secsForSpacing / parsedLim
                      : null;

                  return (
                  <div
                    key={idx}
                    className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-950/60 p-2.5"
                  >
                    <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-12">
                      <input
                        value={win.limitInput}
                        onChange={(e) =>
                          setWindows((prev) =>
                            prev.map((w, i) => (i === idx ? { ...w, limitInput: e.target.value } : w))
                          )
                        }
                        placeholder="10 or 1M"
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60 sm:col-span-4"
                      />
                      <select
                        value={win.unit}
                        onChange={(e) => {
                          const nextUnit = e.target.value as DraftWindow['unit'];
                          setWindows((prev) =>
                            prev.map((w, i) =>
                              i === idx
                                ? {
                                    ...w,
                                    unit: nextUnit,
                                    preset:
                                      nextUnit === 'concurrent'
                                        ? 'concurrency'
                                        : nextUnit === 'requests' && w.preset === 'daily'
                                          ? 'rate_1m'
                                          : w.preset === 'concurrency'
                                            ? 'daily'
                                            : w.preset,
                                    pacing: nextUnit === 'requests' ? 'smooth' : w.pacing,
                                    overflow:
                                      nextUnit === 'requests' || nextUnit === 'concurrent'
                                        ? 'failover_then_queue'
                                        : w.overflow,
                                  }
                                : w
                            )
                          );
                        }}
                        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none sm:col-span-3"
                      >
                        <option value="tokens">Tokens</option>
                        <option value="requests">Requests</option>
                        <option value="usd">USD ($)</option>
                        <option value="concurrent">Concurrent</option>
                      </select>
                      <select
                        value={win.preset}
                        onChange={(e) => {
                          const nextPreset = e.target.value as WindowPresetKey;
                          setWindows((prev) =>
                            prev.map((w, i) =>
                              i === idx
                                ? {
                                    ...w,
                                    preset: nextPreset,
                                    unit:
                                      nextPreset === 'concurrency'
                                        ? 'concurrent'
                                        : isRatePreset(nextPreset)
                                          ? 'requests'
                                          : w.unit === 'concurrent'
                                            ? 'tokens'
                                            : w.unit,
                                    pacing: isRatePreset(nextPreset) ? 'smooth' : w.pacing,
                                    overflow:
                                      isRatePreset(nextPreset) || nextPreset === 'concurrency'
                                        ? 'failover_then_queue'
                                        : w.overflow,
                                  }
                                : w
                            )
                          );
                        }}
                        className={`${windows.length > 1 ? 'sm:col-span-4' : 'sm:col-span-5'} w-full rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-200 outline-none`}
                      >
                        <option value="rate_1m">Per Minute (RPM)</option>
                        <option value="rate_1s">Per Second (RPS)</option>
                        <option value="rate_10s">Every 10s</option>
                        <option value="rate_custom">Custom Interval</option>
                        <option value="rolling_1h">Rolling 1h</option>
                        <option value="rolling_5h">Rolling 5h</option>
                        <option value="daily">Daily (UTC)</option>
                        <option value="weekly">Weekly (UTC)</option>
                        <option value="monthly">Monthly (UTC)</option>
                        <option value="concurrency">Concurrency</option>
                      </select>
                      {windows.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setWindows((prev) => prev.filter((_, i) => i !== idx))}
                          className="flex items-center justify-center rounded-lg p-1 text-zinc-500 hover:text-red-400 sm:col-span-1"
                          title="Remove window"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    {showPacingControls && (
                      <div className="space-y-2 border-t border-zinc-800/70 pt-2 text-[11px]">
                        {win.preset === 'rate_custom' && (
                          <div className="flex items-center gap-2">
                            <span className="text-zinc-400">Window interval:</span>
                            <input
                              type="number"
                              min={0.5}
                              step={0.5}
                              value={win.customSeconds}
                              onChange={(e) =>
                                setWindows((prev) =>
                                  prev.map((w, i) => (i === idx ? { ...w, customSeconds: e.target.value } : w))
                                )
                              }
                              className="w-20 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
                            />
                            <span className="text-zinc-500">seconds</span>
                          </div>
                        )}

                        {isRatePreset(win.preset) && win.unit === 'requests' && (
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5">
                              {(
                                [
                                  { id: 'smooth' as const, label: 'Smooth pacing' },
                                  { id: 'burst' as const, label: 'Allow burst' },
                                ] as const
                              ).map((opt) => (
                                <button
                                  key={opt.id}
                                  type="button"
                                  onClick={() =>
                                    setWindows((prev) =>
                                      prev.map((w, i) => (i === idx ? { ...w, pacing: opt.id } : w))
                                    )
                                  }
                                  className={`rounded px-2 py-0.5 text-[10.5px] font-medium transition-colors ${
                                    win.pacing === opt.id
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : 'text-zinc-400 hover:text-zinc-200'
                                  }`}
                                >
                                  {opt.label}
                                </button>
                              ))}
                            </div>
                            {win.pacing === 'smooth' && smoothGapSec != null && (
                              <span className="font-mono text-[10.5px] text-emerald-400 tabular-nums">
                                ~{smoothGapSec >= 10 ? smoothGapSec.toFixed(0) : smoothGapSec.toFixed(1)}s spacing
                              </span>
                            )}
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={win.overflow}
                            onChange={(e) =>
                              setWindows((prev) =>
                                prev.map((w, i) =>
                                  i === idx ? { ...w, overflow: e.target.value as RateOverflowAction } : w
                                )
                              )
                            }
                            className="min-w-0 flex-1 rounded-md border border-zinc-800 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 outline-none focus:border-red-500/60"
                          >
                            <option value="failover_then_queue">Failover → Queue & wait</option>
                            <option value="queue">Queue & wait first</option>
                            <option value="reject">Reject immediately (429)</option>
                          </select>
                          {win.overflow !== 'reject' && (
                            <label className="inline-flex shrink-0 items-center gap-1 text-zinc-400">
                              <span>Max</span>
                              <input
                                type="number"
                                min={1}
                                max={300}
                                value={win.maxWaitSec}
                                onChange={(e) =>
                                  setWindows((prev) =>
                                    prev.map((w, i) => (i === idx ? { ...w, maxWaitSec: e.target.value } : w))
                                  )
                                }
                                className="w-14 rounded-md border border-zinc-800 bg-zinc-900 px-1.5 py-1 font-mono text-[11px] text-zinc-100 outline-none focus:border-red-500/60"
                              />
                              <span>s</span>
                            </label>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  );
                })}
              </div>

              {/* Expandable Advanced Controls */}
              <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/50">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 px-3 py-2.5 text-xs font-medium text-zinc-300 hover:text-zinc-100"
                >
                  <span className="inline-flex min-w-0 items-center gap-1.5">
                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <span className="whitespace-nowrap">Advanced Controls</span>
                    <span className="truncate font-mono text-[10.5px] text-zinc-500">
                      ({mode === 'hard' ? 'Hard' : 'Soft'} · {drainPct}%)
                    </span>
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 text-zinc-500 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
                  />
                </button>

                <AnimatePresence initial={false}>
                  {showAdvanced && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.2 }}
                      className="overflow-hidden border-t border-zinc-800/80"
                    >
                      <div className="space-y-3.5 p-3 text-xs">
                        {/* Hard vs Soft Mode */}
                        <div>
                          <div className="mb-1.5 text-[11px] font-medium text-zinc-400">Enforcement Mode</div>
                          <div className="grid grid-cols-2 gap-2">
                            <button
                              type="button"
                              onClick={() => setMode('hard')}
                              className={`rounded-lg border px-3 py-2 text-left ${
                                mode === 'hard'
                                  ? 'border-red-500/60 bg-red-500/15 text-red-200'
                                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              <div className="font-semibold">Hard Cap</div>
                              <div className="mt-0.5 text-[10.5px] opacity-80">Never crosses; auto-failover then 429</div>
                            </button>
                            <button
                              type="button"
                              onClick={() => setMode('soft')}
                              className={`rounded-lg border px-3 py-2 text-left ${
                                mode === 'soft'
                                  ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                                  : 'border-zinc-800 bg-zinc-900/70 text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              <div className="font-semibold">Soft Warn</div>
                              <div className="mt-0.5 text-[10.5px] opacity-80">Marks draining without blocking</div>
                            </button>
                          </div>
                        </div>

                        {/* Drain Threshold */}
                        <div>
                          <div className="mb-1 flex items-center justify-between">
                            <span
                              className="text-[11px] font-medium text-zinc-400"
                              title="When utilization passes this threshold, quota-aware routing prefers fresher accounts before hitting 100%."
                            >
                              Pre-Drain Threshold
                            </span>
                            <span className="font-mono text-xs font-semibold text-amber-300 tabular-nums">
                              {drainPct}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={50}
                            max={98}
                            value={drainPct}
                            onChange={(e) => setDrainPct(Number(e.target.value))}
                            className="w-full accent-red-500"
                          />
                        </div>

                        {/* UTC Reset Time + Stack Window */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 text-[11px] text-zinc-400">
                            UTC Reset Time
                            <input
                              type="text"
                              value={windows[0]?.resetTimeUtc ?? '00:00'}
                              onChange={(e) =>
                                setWindows((prev) =>
                                  prev.map((w, i) => (i === 0 ? { ...w, resetTimeUtc: e.target.value } : w))
                                )
                              }
                              placeholder="00:00"
                              className="w-18 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1 font-mono text-xs text-zinc-100 outline-none"
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() =>
                              setWindows((prev) => [
                                ...prev,
                                {
                                  id: `win-${prev.length + 1}`,
                                  preset: 'rate_1m',
                                  unit: 'requests',
                                  limitInput: '10',
                                  resetTimeUtc: '00:00',
                                  customSeconds: '60',
                                  pacing: 'smooth',
                                  overflow: 'failover_then_queue',
                                  maxWaitSec: '45',
                                },
                              ])
                            }
                            className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 hover:bg-zinc-800"
                          >
                            <Plus className="h-3.5 w-3.5" /> Add Window
                          </button>
                        </div>
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* Primary Action CTA */}
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="omni-press flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                <Shield className="h-4 w-4" />
                {saving
                  ? 'Saving...'
                  : editingId
                    ? 'Update limit'
                    : targetTab === 'provider' && modelScope === 'specific' && selectedModels.length > 1
                      ? `Save ${selectedModels.length} model limits`
                      : mode === 'hard'
                        ? 'Save hard limit'
                        : 'Save soft limit'}
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (7 cols): Active Guards & Live Failover Pools */}
        <div className="space-y-4 lg:col-span-7">
          {/* Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-zinc-800/90 bg-zinc-900/55 p-3">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter by provider, account, or model..."
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-1.5 pr-3 pl-8.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>

            {budgetProviders.length > 0 && (
              <select
                value={providerFilter}
                onChange={(e) => setProviderFilter(e.target.value)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200 outline-none"
              >
                <option value="all">All Providers</option>
                {budgetProviders.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            )}

            <div className="flex flex-wrap gap-1">
              {(['all', 'active', 'draining', 'capped', 'paused'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-medium capitalize transition-colors ${
                    statusFilter === st
                      ? 'bg-red-500/20 text-red-200 ring-1 ring-red-500/40'
                      : 'text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-200'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>

          {/* Active Guards List */}
          {filteredBudgets.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/35 p-8 text-center">
              <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl border border-red-500/35 bg-red-500/12 text-red-400">
                <Gauge className="h-5 w-5" />
              </div>
              <h3 className="mt-3 text-sm font-semibold text-zinc-100">
                {budgets.length === 0 ? 'No custom token limits yet' : 'No limits match your filter'}
              </h3>
              <p className="mx-auto mt-1 max-w-md text-xs text-zinc-400">
                {budgets.length === 0
                  ? 'Pick a provider and model on the left to set a hard cap. When Account #1 hits its limit, Omni-RedRouter automatically switches to Account #2 and stops cleanly once all accounts finish.'
                  : 'Try clearing the search query or switching back to All status.'}
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredBudgets.map((b) => {
                const accent = b.display?.providerColor ?? '#ef4444';
                const isDraining = b.enabled && !b.allCapped && b.statuses.some((s) => s.isDraining);
                const borderClass = !b.enabled
                  ? 'border-zinc-800/70 opacity-75'
                  : b.allCapped
                    ? 'border-red-500/55'
                    : isDraining
                      ? 'border-amber-500/45'
                      : 'border-zinc-800';

                return (
                  <motion.div
                    layout
                    key={b.id}
                    className={`rounded-xl border bg-zinc-900/60 p-4 transition-colors ${borderClass}`}
                  >
                    {/* Card Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        {b.display?.providerId ? (
                          <ProviderEmblem providerId={b.display.providerId} accent={accent} hovered={false} />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900 text-red-400">
                            {b.scopeKind === 'apikey' ? (
                              <KeyRound className="h-4.5 w-4.5" />
                            ) : b.scopeKind === 'endpoint' ? (
                              <Server className="h-4.5 w-4.5" />
                            ) : (
                              <Globe className="h-4.5 w-4.5" />
                            )}
                          </div>
                        )}

                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-semibold text-zinc-100">
                              {b.display?.title ?? `${b.scopeKind}:${b.scopeId}`}
                            </span>
                            {b.display?.modelId && (
                              <span className="rounded-md border border-red-500/35 bg-red-500/12 px-2 py-0.5 font-mono text-[11px] font-medium text-red-200">
                                {b.display.modelId}
                              </span>
                            )}
                            <span
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                b.mode === 'hard'
                                  ? 'bg-red-500/18 text-red-300'
                                  : 'bg-sky-500/18 text-sky-300'
                              }`}
                            >
                              {b.mode}
                            </span>
                            {!b.enabled && (
                              <span className="rounded-md bg-zinc-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-zinc-400">
                                Paused
                              </span>
                            )}
                            {b.allCapped && (
                              <span className="rounded-md bg-red-600/25 px-1.5 py-0.5 text-[10px] font-semibold text-red-200 ring-1 ring-red-500/45">
                                Capped · 429
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                            <span>{b.display?.subtitle}</span>
                            <span className="text-zinc-600">•</span>
                            <span>Drain {Math.round(b.drainAt * 100)}%</span>
                          </div>
                        </div>
                      </div>

                      {/* Inline Controls */}
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleEditBudget(b)}
                          title="Edit limit"
                          className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTogglePause(b)}
                          title={b.enabled ? 'Pause limit' : 'Resume limit'}
                          className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                        >
                          {b.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5 text-emerald-400" />}
                        </button>

                        {confirmResetId === b.id ? (
                          <button
                            type="button"
                            onClick={() => void handleResetUsage(b)}
                            onMouseLeave={() => setConfirmResetId(null)}
                            className="rounded-lg bg-amber-500/20 px-2 py-1 text-[11px] font-semibold text-amber-200 ring-1 ring-amber-500/45 hover:bg-amber-500/30"
                          >
                            Confirm Reset
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmResetId(b.id)}
                            title="Reset current window counter"
                            className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-1.5 text-zinc-400 hover:border-amber-500/50 hover:text-amber-300"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => void handleDelete(b)}
                          title="Delete limit"
                          className="rounded-lg border border-zinc-800 bg-zinc-900/80 p-1.5 text-zinc-400 hover:border-red-500/50 hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Live Window Bars */}
                    <div className="mt-3.5 space-y-2.5">
                      {b.windows.map((w) => {
                        const st = b.statuses.find((s) => s.windowId === w.id);
                        const pct = st ? Math.min(100, Math.round(st.utilization * 100)) : 0;
                        const barColor = st?.isCapped
                          ? 'bg-red-500'
                          : st?.isDraining
                            ? 'bg-amber-400'
                            : 'bg-emerald-500';
                        const isPool = b.scopeKind === 'provider_each';
                        const perAccountLabel = isPool ? ` (${formatUnitValue(w.limit, w.unit)} / acct)` : '';

                        return (
                          <div key={w.id} className="space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-medium text-zinc-300">
                                  {describeWindowSpec(w)}
                                  {perAccountLabel && <span className="text-zinc-500">{perAccountLabel}</span>}
                                </span>
                                {w.pacing === 'smooth' && (
                                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                    Smooth{st?.minIntervalMs ? ` · ${(st.minIntervalMs / 1000).toFixed(1)}s` : ''}
                                  </span>
                                )}
                                {(w.kind === 'rate' || w.kind === 'concurrency') && w.overflow && w.overflow !== 'reject' && (
                                  <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                                    {w.overflow === 'queue' ? 'Queue' : 'Failover → Queue'} {Math.round((w.maxQueueWaitMs ?? 45_000) / 1000)}s
                                  </span>
                                )}
                                {(st?.queuedCount ?? 0) > 0 && (
                                  <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 tabular-nums">
                                    <Clock className="h-3 w-3" />
                                    {st!.queuedCount} queued
                                    {st?.nextSlotInMs ? ` · ~${Math.ceil(st.nextSlotInMs / 1000)}s` : ''}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums">
                                <span className="text-zinc-200">
                                  {formatUnitValue(st?.used ?? 0, w.unit)} / {formatUnitValue(st?.limit ?? w.limit, w.unit)}
                                </span>
                                {(st?.reserved ?? 0) > 0 && (
                                  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300">
                                    +{formatCompact(st!.reserved)} in-flight
                                  </span>
                                )}
                                <span className="text-zinc-400">{pct}%</span>
                              </div>
                            </div>
                            <div className="h-2 overflow-hidden rounded-full bg-zinc-800/90">
                              <div
                                className={`h-full rounded-full transition-all duration-500 ${barColor}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-zinc-500 tabular-nums">
                              <span>
                                Remaining: <strong className="text-zinc-300">{formatUnitValue(st?.remaining ?? w.limit, w.unit)}</strong>
                              </span>
                              <div className="flex items-center gap-3">
                                {st?.projectedExhaustionAt && !st.isCapped && (
                                  <span className="text-amber-300/90">
                                    Est. cap in {formatCountdown(st.projectedExhaustionAt)}
                                  </span>
                                )}
                                {st?.resetAt && <span>Resets in {formatCountdown(st.resetAt)}</span>}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Failover Chain Strip for `provider_each` Rules */}
                    {b.scopeKind === 'provider_each' && b.accountBreakdown && b.accountBreakdown.length > 0 && (
                      <div className="mt-3.5 border-t border-zinc-800/80 pt-3">
                        <div className="mb-2 flex items-center justify-between text-[11px] text-zinc-400">
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <Layers className="h-3.5 w-3.5 text-red-400" />
                            Auto-Failover Pool Order
                          </span>
                          <span className="text-[10.5px] text-zinc-500">
                            {b.accountBreakdown.filter((a) => a.state !== 'capped' && a.state !== 'disabled').length}/
                            {b.accountBreakdown.length} ready
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {b.accountBreakdown.map((acct, idx) => {
                            const pct = Math.min(100, Math.round(acct.maxUtilization * 100));
                            const chipTone =
                              acct.state === 'capped'
                                ? 'border-red-500/45 bg-red-500/15 text-red-200'
                                : acct.state === 'active'
                                  ? 'border-emerald-500/45 bg-emerald-500/15 text-emerald-200'
                                  : acct.state === 'draining'
                                    ? 'border-amber-500/45 bg-amber-500/15 text-amber-200'
                                    : 'border-zinc-800 bg-zinc-900/80 text-zinc-400';

                            return (
                              <div key={acct.connectionId} className="inline-flex items-center gap-1.5">
                                <div className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] ${chipTone}`}>
                                  <span className="font-medium">{acct.label}</span>
                                  <span className="font-mono text-[10px] font-semibold tabular-nums">{pct}%</span>
                                  <span className="text-[9.5px] font-semibold uppercase tracking-wide">
                                    {acct.state}
                                  </span>
                                </div>
                                {idx < b.accountBreakdown!.length - 1 && (
                                  <ArrowRight className="h-3 w-3 text-zinc-600" />
                                )}
                              </div>
                            );
                          })}
                        </div>

                        {b.allCapped && (
                          <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-red-500/45 bg-red-500/12 px-3 py-2 text-[11px] text-red-200">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400" />
                            <span>
                              All connected accounts finished this hard cap. Requests stop cleanly with HTTP 429 until
                              reset or another account is added.
                            </span>
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </div>
          )}

          {/* Built-in Provider Default Guards Collapsible Section */}
          {defaultGuards.length > 0 && (
            <div className="rounded-2xl border border-zinc-800/85 bg-zinc-900/45">
              <button
                type="button"
                onClick={() => setDefaultsOpen((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-zinc-300 hover:text-zinc-100"
              >
                <span className="inline-flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  Built-in Provider Default Guards ({defaultGuards.length})
                </span>
                <ChevronDown
                  className={`h-4 w-4 text-zinc-500 transition-transform ${defaultsOpen ? 'rotate-180' : ''}`}
                />
              </button>

              <AnimatePresence initial={false}>
                {defaultsOpen && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden border-t border-zinc-800/80"
                  >
                    <div className="divide-y divide-zinc-800/70 p-3">
                      {defaultGuards.map((g) => (
                        <div key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-1 last:pb-1">
                          <div className="flex items-center gap-2.5">
                            <ProviderEmblem
                              providerId={g.providerId}
                              accent={g.providerColor ?? '#10b981'}
                              hovered={false}
                            />
                            <div className="text-xs">
                              <div className="font-semibold text-zinc-200">
                                {g.providerName} · {g.accountLabel}
                              </div>
                              <div className="mt-0.5 flex flex-wrap gap-2 font-mono text-[11px] text-zinc-400">
                                {g.windows.map((w) => (
                                  <span key={w.id}>
                                    {formatUnitValue(w.limit, w.unit)} ({describeWindowSpec(w)})
                                  </span>
                                ))}
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleOverrideDefault(g)}
                            className="omni-press rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-red-500/50 hover:text-red-200"
                          >
                            Override
                          </button>
                        </div>
                      ))}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
