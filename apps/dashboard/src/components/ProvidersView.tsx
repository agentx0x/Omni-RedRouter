import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import {
  CheckSquare,
  Code2,
  Download,
  LayoutGrid,
  List,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { apiFetch, type OverviewData, type ProviderItem } from '../lib/api';
import { ProviderCard, classifyConnection, resolveVibrantColor } from './ProviderCard';
import { ProviderAccountDrawer, type ProviderDrawerTab } from './ProviderAccountDrawer';
import { ProviderEmblem } from './ProviderEmblem';
import { PortabilityPanel } from './PortabilityPanel';

type WorkspaceView = 'my' | 'catalog';
type CatalogFilter = 'all' | 'free' | 'cheap' | 'subscription' | 'cloud' | 'selfhosted' | 'media' | 'custom';

const PAGE_SIZE = 18;
const PRIORITY_IDS = ['workbuddy', 'inferway', 'anthropic', 'openai', 'gemini', 'glm', 'minimax', 'kimi', 'kiro', 'opencode'];
const QUICK_START_IDS = ['openai', 'anthropic', 'gemini', 'workbuddy', 'inferway', 'opencode'];
const MEDIA_CAPS = new Set(['images', 'video', 'tts', 'stt', 'embeddings', 'web_search']);

function isMediaOrSearch(p: ProviderItem): boolean {
  return (p.manifest.capabilities ?? []).some((cap) => MEDIA_CAPS.has(cap));
}

function readInitialView(): WorkspaceView {
  if (typeof window === 'undefined') return 'my';
  return new URLSearchParams(window.location.search).get('view') === 'catalog' ? 'catalog' : 'my';
}

function readInitialCatalogFilter(): CatalogFilter {
  if (typeof window === 'undefined') return 'all';
  const f = new URLSearchParams(window.location.search).get('filter');
  if (
    f === 'free' ||
    f === 'cheap' ||
    f === 'subscription' ||
    f === 'cloud' ||
    f === 'selfhosted' ||
    f === 'media' ||
    f === 'custom'
  ) {
    return f;
  }
  return 'all';
}

export function ProvidersView({
  providers,
  hiddenCount,
  connections,
  onRefresh,
}: {
  providers: ProviderItem[];
  hiddenCount: number;
  connections: OverviewData['connections'];
  onRefresh: () => void;
}) {
  const [view, setView] = useState<WorkspaceView>(readInitialView);
  const [search, setSearch] = useState('');
  const [myFilter, setMyFilter] = useState<'all' | 'attention'>(() => {
    if (typeof window === 'undefined') return 'all';
    return new URLSearchParams(window.location.search).get('filter') === 'attention' ? 'attention' : 'all';
  });
  const [catalogFilter, setCatalogFilter] = useState<CatalogFilter>(readInitialCatalogFilter);
  const [catalogLayout, setCatalogLayout] = useState<'grid' | 'list'>('grid');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_SIZE);
  const [bulkMode, setBulkMode] = useState(false);
  const [bulkSelected, setBulkSelected] = useState<Set<string>>(() => new Set());
  const [bulkRemoving, setBulkRemoving] = useState(false);

  const [drawerState, setDrawerState] = useState<{
    providerId: string;
    showAdd: boolean;
    tab: ProviderDrawerTab;
  } | null>(() => {
    if (typeof window === 'undefined') return null;
    const params = new URLSearchParams(window.location.search);
    const pid = params.get('provider');
    if (!pid) return null;
    const rawTab = params.get('drawerTab');
    const dtab: ProviderDrawerTab = rawTab === 'models' ? 'models' : rawTab === 'limits' ? 'limits' : 'accounts';
    return { providerId: pid, showAdd: false, tab: dtab };
  });

  const [testingProviders, setTestingProviders] = useState<Set<string>>(() => new Set());
  const [globalTesting, setGlobalTesting] = useState(false);
  const [portabilityModal, setPortabilityModal] = useState<'export' | 'import' | null>(null);
  const [yamlModal, setYamlModal] = useState(false);
  const [yamlText, setYamlText] = useState(
    `id: my-custom-ai\nname: My Custom AI\nextends: openai-compatible\nbaseUrl: https://api.example.com/v1\nwebsite: https://example.com\ntier: cheap\nmodels:\n  - id: my-model-1\n    contextWindow: 128000`
  );

  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [hiddenList, setHiddenList] = useState<ProviderItem[]>([]);
  const [loadingHidden, setLoadingHidden] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  // Persist active view, filter, and drawer state in URL
  useEffect(() => {
    const url = new URL(window.location.href);
    if (view === 'catalog') {
      url.searchParams.set('view', 'catalog');
      if (catalogFilter === 'all') url.searchParams.delete('filter');
      else url.searchParams.set('filter', catalogFilter);
    } else {
      url.searchParams.delete('view');
      if (myFilter === 'attention') url.searchParams.set('filter', 'attention');
      else url.searchParams.delete('filter');
    }

    if (drawerState) {
      url.searchParams.set('provider', drawerState.providerId);
      if (drawerState.tab === 'models' || drawerState.tab === 'limits') {
        url.searchParams.set('drawerTab', drawerState.tab);
      } else {
        url.searchParams.delete('drawerTab');
      }
    } else {
      url.searchParams.delete('provider');
      url.searchParams.delete('drawerTab');
    }
    window.history.replaceState({}, '', url.toString());
  }, [view, catalogFilter, myFilter, drawerState]);

  // Reset pagination when catalog filter or search changes
  useEffect(() => {
    setVisibleLimit(PAGE_SIZE);
  }, [catalogFilter, search, view]);

  // Exit bulk mode when switching back to My Providers
  useEffect(() => {
    if (view !== 'catalog') {
      setBulkMode(false);
      setBulkSelected(new Set());
    }
  }, [view]);

  const connectionsByProvider = useMemo(() => {
    const map = new Map<string, OverviewData['connections']>();
    for (const c of connections) {
      const list = map.get(c.providerId) ?? [];
      list.push(c);
      map.set(c.providerId, list);
    }
    return map;
  }, [connections]);

  const degradedProviderIds = useMemo(() => {
    const set = new Set<string>();
    for (const c of connections) {
      if (classifyConnection(c) === 'degraded') set.add(c.providerId);
    }
    for (const p of providers) {
      if ((p.modelIssuesCount ?? 0) > 0 && (connectionsByProvider.get(p.manifest.id)?.length ?? p.accountsCount) > 0) {
        set.add(p.manifest.id);
      }
    }
    return set;
  }, [connections, providers, connectionsByProvider]);

  const myProviders = useMemo(() => {
    return providers
      .filter((p) => {
        const count = connectionsByProvider.get(p.manifest.id)?.length ?? p.accountsCount;
        return count > 0 || p.source !== 'builtin';
      })
      .sort((a, b) => {
        const aDeg = degradedProviderIds.has(a.manifest.id);
        const bDeg = degradedProviderIds.has(b.manifest.id);
        if (aDeg !== bDeg) return aDeg ? -1 : 1;
        const aCount = connectionsByProvider.get(a.manifest.id)?.length ?? a.accountsCount;
        const bCount = connectionsByProvider.get(b.manifest.id)?.length ?? b.accountsCount;
        if (aCount !== bCount) return bCount - aCount;
        return a.manifest.name.localeCompare(b.manifest.name);
      });
  }, [providers, connectionsByProvider, degradedProviderIds]);

  const myProviderIdSet = useMemo(() => new Set(myProviders.map((p) => p.manifest.id)), [myProviders]);

  const attentionCount = useMemo(
    () => myProviders.filter((p) => degradedProviderIds.has(p.manifest.id)).length,
    [myProviders, degradedProviderIds]
  );

  useEffect(() => {
    if (myFilter === 'attention' && attentionCount === 0) {
      setMyFilter('all');
    }
  }, [myFilter, attentionCount]);

  const filteredMyProviders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return myProviders.filter((p) => {
      if (myFilter === 'attention' && !degradedProviderIds.has(p.manifest.id)) return false;
      if (q && !p.manifest.name.toLowerCase().includes(q) && !p.manifest.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [myProviders, myFilter, degradedProviderIds, search]);

  const crossCatalogMatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || view !== 'my') return [];
    return providers
      .filter(
        (p) =>
          !myProviderIdSet.has(p.manifest.id) &&
          (p.manifest.name.toLowerCase().includes(q) || p.manifest.id.toLowerCase().includes(q))
      )
      .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
  }, [providers, myProviderIdSet, search, view]);

  const quickStartProviders = useMemo(() => {
    const byId = new Map(providers.map((p) => [p.manifest.id, p]));
    const picked: ProviderItem[] = [];
    for (const id of QUICK_START_IDS) {
      const found = byId.get(id);
      if (found) picked.push(found);
    }
    if (picked.length < 6) {
      for (const p of providers) {
        if (picked.length >= 6) break;
        if (!picked.some((x) => x.manifest.id === p.manifest.id)) picked.push(p);
      }
    }
    return picked;
  }, [providers]);

  const catalogCounts = useMemo(() => {
    const counts: Record<CatalogFilter, number> = {
      all: providers.length,
      free: 0,
      cheap: 0,
      subscription: 0,
      cloud: 0,
      selfhosted: 0,
      media: 0,
      custom: 0,
    };
    for (const p of providers) {
      const t = p.manifest.tier.toLowerCase();
      if (t === 'free') counts.free += 1;
      else if (t === 'cheap') counts.cheap += 1;
      else if (t === 'subscription') counts.subscription += 1;
      else if (t === 'cloud') counts.cloud += 1;
      else if (t === 'selfhosted') counts.selfhosted += 1;
      if (isMediaOrSearch(p)) counts.media += 1;
      if (p.source !== 'builtin') counts.custom += 1;
    }
    return counts;
  }, [providers]);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return providers
      .filter((p) => {
        if (q && !p.manifest.name.toLowerCase().includes(q) && !p.manifest.id.toLowerCase().includes(q)) {
          return false;
        }
        const t = p.manifest.tier.toLowerCase();
        if (catalogFilter === 'free') return t === 'free';
        if (catalogFilter === 'cheap') return t === 'cheap';
        if (catalogFilter === 'subscription') return t === 'subscription';
        if (catalogFilter === 'cloud') return t === 'cloud';
        if (catalogFilter === 'selfhosted') return t === 'selfhosted';
        if (catalogFilter === 'media') return isMediaOrSearch(p);
        if (catalogFilter === 'custom') return p.source !== 'builtin';
        return true;
      })
      .sort((a, b) => {
        const ia = PRIORITY_IDS.indexOf(a.manifest.id);
        const ib = PRIORITY_IDS.indexOf(b.manifest.id);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        return a.manifest.name.localeCompare(b.manifest.name);
      });
  }, [providers, search, catalogFilter]);

  const visibleCatalog = useMemo(
    () => filteredCatalog.slice(0, visibleLimit),
    [filteredCatalog, visibleLimit]
  );

  const openRestoreModal = async () => {
    setRestoreModalOpen(true);
    setLoadingHidden(true);
    try {
      const res = await apiFetch<{ providers: ProviderItem[] }>('/api/admin/providers?includeHidden=1');
      setHiddenList(res.providers.filter((p) => p.hidden));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load removed providers');
    } finally {
      setLoadingHidden(false);
    }
  };

  const handleQuickRemove = async (provider: ProviderItem) => {
    try {
      const res = await apiFetch<{ ok: boolean; action: 'deleted' | 'hidden' }>(
        `/api/admin/providers/${encodeURIComponent(provider.manifest.id)}`,
        { method: 'DELETE' }
      );
      toast.success(
        res.action === 'deleted'
          ? `Deleted ${provider.manifest.name}`
          : `Removed ${provider.manifest.name} from catalog`
      );
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to remove provider');
    }
  };

  const handleBulkRemove = async () => {
    if (bulkRemoving || bulkSelected.size === 0) return;
    setBulkRemoving(true);
    try {
      const ids = Array.from(bulkSelected);
      const res = await apiFetch<{ ok: boolean; removed: string[]; skippedWithAccounts: string[] }>(
        '/api/admin/providers/bulk-hide',
        { method: 'POST', body: JSON.stringify({ ids }) }
      );
      if (res.removed.length > 0) {
        toast.success(`Removed ${res.removed.length} ${res.removed.length === 1 ? 'provider' : 'providers'}`);
      }
      if (res.skippedWithAccounts.length > 0) {
        toast.warning(`Skipped ${res.skippedWithAccounts.length} with connected accounts`);
      }
      setBulkSelected(new Set());
      setBulkMode(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bulk remove failed');
    } finally {
      setBulkRemoving(false);
    }
  };

  const handleRestoreOne = async (provider: ProviderItem) => {
    setRestoringId(provider.manifest.id);
    try {
      await apiFetch(`/api/admin/providers/${encodeURIComponent(provider.manifest.id)}/restore`, { method: 'POST' });
      setHiddenList((prev) => prev.filter((p) => p.manifest.id !== provider.manifest.id));
      toast.success(`Restored ${provider.manifest.name}`);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Restore failed');
    } finally {
      setRestoringId(null);
    }
  };

  const handleRestoreAll = async () => {
    setRestoringId('__all__');
    try {
      await apiFetch('/api/admin/providers/restore-all', { method: 'POST' });
      setHiddenList([]);
      setRestoreModalOpen(false);
      toast.success('Restored all removed providers');
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Restore all failed');
    } finally {
      setRestoringId(null);
    }
  };

  const handleGlobalTestAll = async () => {
    if (globalTesting || connections.length === 0) return;
    setGlobalTesting(true);

    const providerGroups = Array.from(connectionsByProvider.entries());
    let okCount = 0;
    let failCount = 0;

    try {
      for (const [providerId, list] of providerGroups) {
        setTestingProviders((prev) => {
          const next = new Set(prev);
          next.add(providerId);
          return next;
        });

        const results = await Promise.allSettled(
          list.map((c) => apiFetch<{ ok: boolean }>(`/api/admin/connections/${c.id}/test`, { method: 'POST' }))
        );
        for (const res of results) {
          if (res.status === 'fulfilled' && res.value.ok) okCount += 1;
          else failCount += 1;
        }

        setTestingProviders((prev) => {
          const next = new Set(prev);
          next.delete(providerId);
          return next;
        });
      }

      onRefresh();
      if (failCount === 0) {
        toast.success(`Tested ${okCount} ${okCount === 1 ? 'account' : 'accounts'}, all healthy`);
      } else {
        toast.warning(`Tested ${okCount + failCount} accounts: ${okCount} healthy, ${failCount} degraded`);
      }
    } finally {
      setTestingProviders(new Set());
      setGlobalTesting(false);
    }
  };

  const handleInstallYaml = async () => {
    try {
      const res = await apiFetch<{ ok: boolean; name: string }>('/api/admin/plugins/yaml', {
        method: 'POST',
        body: JSON.stringify({ yaml: yamlText }),
      });
      toast.success(`Loaded provider: ${res.name}`);
      setYamlModal(false);
      onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Invalid YAML');
    }
  };

  const toggleBulkItem = (providerId: string) => {
    setBulkSelected((prev) => {
      const next = new Set(prev);
      if (next.has(providerId)) next.delete(providerId);
      else next.add(providerId);
      return next;
    });
  };

  const activeDrawerProvider = drawerState
    ? providers.find((p) => p.manifest.id === drawerState.providerId) ?? null
    : null;
  const activeDrawerIndex = activeDrawerProvider
    ? Math.max(0, providers.findIndex((p) => p.manifest.id === activeDrawerProvider.manifest.id))
    : 0;

  return (
    <div className="space-y-5">
      {/* Top Workspace Switcher + Action Bar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Segmented Workspace Tabs */}
          <div className="inline-flex rounded-xl border border-zinc-800 bg-zinc-900/70 p-1">
            <button
              type="button"
              onClick={() => setView('my')}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                view === 'my' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span>My Providers</span>
              <span className="font-mono text-[11px] opacity-75 tabular-nums">{myProviders.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setView('catalog')}
              className={`inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                view === 'catalog' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span>Catalog</span>
              <span className="font-mono text-[11px] opacity-75 tabular-nums">{providers.length}</span>
            </button>
          </div>

          {/* Search + Utility Buttons */}
          <div className="flex flex-1 flex-wrap items-center justify-end gap-2">
            <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={view === 'my' ? 'Search active or catalog' : 'Search catalog'}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900/90 py-1.5 pr-8 pl-8.5 text-xs outline-none transition-colors focus:border-red-500/60"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-zinc-500 hover:text-zinc-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {view === 'my' ? (
              <>
                <button
                  type="button"
                  onClick={() => setPortabilityModal('import')}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                >
                  <Upload className="h-3.5 w-3.5" /> Import
                </button>
                {connections.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPortabilityModal('export')}
                    className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                  >
                    <Download className="h-3.5 w-3.5" /> Export
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setYamlModal(true)}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                >
                  <Code2 className="h-3.5 w-3.5" /> Custom YAML
                </button>
                <button
                  type="button"
                  onClick={() => setView('catalog')}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                >
                  <Plus className="h-3.5 w-3.5" /> Add provider
                </button>
              </>
            ) : (
              <>
                {hiddenCount > 0 && (
                  <button
                    type="button"
                    onClick={() => void openRestoreModal()}
                    className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-zinc-400" />
                    Removed ({hiddenCount})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setBulkMode((v) => !v);
                    setBulkSelected(new Set());
                  }}
                  className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                    bulkMode
                      ? 'border-red-500/60 bg-red-500/15 text-red-200'
                      : 'border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700'
                  }`}
                >
                  <CheckSquare className="h-3.5 w-3.5" />
                  {bulkMode ? 'Done' : 'Bulk remove'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await apiFetch('/api/admin/plugins/reload', { method: 'POST' });
                    toast.success('Reloaded plugins');
                    onRefresh();
                  }}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:border-zinc-700"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Reload
                </button>
                <button
                  type="button"
                  onClick={() => setYamlModal(true)}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
                >
                  <Plus className="h-3.5 w-3.5" /> Custom YAML
                </button>
              </>
            )}
          </div>
        </div>

        {/* Sub-toolbar per view */}
        {view === 'my' && myProviders.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setMyFilter('all')}
                className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                  myFilter === 'all'
                    ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                <span>All active</span>
                <span className="font-mono text-[11px] opacity-70 tabular-nums">{myProviders.length}</span>
              </button>
              {attentionCount > 0 && (
                <button
                  type="button"
                  onClick={() => setMyFilter('attention')}
                  className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                    myFilter === 'attention'
                      ? 'border-orange-500/60 bg-orange-500/15 text-orange-200'
                      : 'border-orange-500/35 bg-orange-500/[0.08] text-orange-300 hover:border-orange-400/55'
                  }`}
                >
                  <span>Needs attention</span>
                  <span className="font-mono text-[11px] opacity-70 tabular-nums">{attentionCount}</span>
                </button>
              )}
            </div>

            {connections.length > 0 && (
              <button
                type="button"
                disabled={globalTesting}
                onClick={() => void handleGlobalTestAll()}
                className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800 disabled:cursor-wait disabled:opacity-60"
              >
                {globalTesting ? (
                  <>
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Testing ({connections.length})...
                  </>
                ) : (
                  <>
                    <Zap className="h-3 w-3 text-emerald-400" />
                    Test all accounts ({connections.length})
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {view === 'catalog' && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'free', label: 'Free' },
                  { id: 'cheap', label: 'Cheap' },
                  { id: 'subscription', label: 'Subscription' },
                  { id: 'cloud', label: 'Cloud' },
                  { id: 'selfhosted', label: 'Self-Hosted' },
                  { id: 'media', label: 'Media & Search' },
                  { id: 'custom', label: 'Custom' },
                ] as const
              )
                .filter((f) => f.id === 'all' || catalogCounts[f.id] > 0)
                .map((f) => {
                  const active = catalogFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setCatalogFilter(f.id)}
                      className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                        active
                          ? 'border-zinc-600 bg-zinc-800 text-zinc-100'
                          : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                      }`}
                    >
                      <span>{f.label}</span>
                      <span className="font-mono text-[11px] opacity-70 tabular-nums">{catalogCounts[f.id]}</span>
                    </button>
                  );
                })}
            </div>

            <div className="inline-flex items-center rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5">
              <button
                type="button"
                onClick={() => setCatalogLayout('grid')}
                title="Card grid"
                aria-label="Card grid view"
                className={`rounded-md p-1.5 transition-colors ${
                  catalogLayout === 'grid' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setCatalogLayout('list')}
                title="Compact list"
                aria-label="Compact list view"
                className={`rounded-md p-1.5 transition-colors ${
                  catalogLayout === 'list' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-500 hover:text-zinc-200'
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Bulk Remove Selection Bar */}
        {view === 'catalog' && bulkMode && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-500/35 bg-red-500/[0.06] px-3.5 py-2.5 text-xs">
            <span className="text-zinc-200">
              {bulkSelected.size === 0
                ? 'Select unused providers to remove from your catalog.'
                : `${bulkSelected.size} ${bulkSelected.size === 1 ? 'provider' : 'providers'} selected`}
            </span>
            <div className="flex items-center gap-2">
              {bulkSelected.size > 0 && (
                <button
                  type="button"
                  onClick={() => setBulkSelected(new Set())}
                  className="rounded-lg px-2.5 py-1 text-zinc-400 hover:text-zinc-200"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                disabled={bulkSelected.size === 0 || bulkRemoving}
                onClick={() => void handleBulkRemove()}
                className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1 font-medium text-white hover:bg-red-500 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {bulkRemoving ? 'Removing...' : `Remove selected (${bulkSelected.size})`}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Main Content Area */}
      {view === 'my' ? (
        myProviders.length === 0 && !search.trim() ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-5">
              <div>
                <p className="text-sm font-medium text-zinc-100">No providers connected yet</p>
                <p className="mt-1 text-xs text-zinc-400">
                  Connect an account below or browse the catalog to add providers to your workspace.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setView('catalog')}
                className="omni-press rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-100 hover:border-zinc-600"
              >
                Browse all {providers.length} providers
              </button>
            </div>

            <div>
              <div className="mb-2.5 text-xs font-medium text-zinc-400">Quick start</div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {quickStartProviders.map((p, idx) => (
                  <ProviderCard
                    key={p.manifest.id}
                    provider={p}
                    index={idx}
                    connections={connectionsByProvider.get(p.manifest.id) ?? []}
                    isSelected={drawerState?.providerId === p.manifest.id}
                    onManage={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'accounts' })}
                    onOpenModels={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'models' })}
                    onQuickAdd={() => setDrawerState({ providerId: p.manifest.id, showAdd: true, tab: 'accounts' })}
                  />
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {filteredMyProviders.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 py-10 text-center">
                <p className="text-sm font-medium text-zinc-300">No active providers match "{search}"</p>
                {crossCatalogMatches.length === 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearch('');
                      setMyFilter('all');
                    }}
                    className="omni-press mt-3 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-600"
                  >
                    Clear search
                  </button>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {filteredMyProviders.map((p, idx) => (
                  <ProviderCard
                    key={p.manifest.id}
                    provider={p}
                    index={idx}
                    connections={connectionsByProvider.get(p.manifest.id) ?? []}
                    isSelected={drawerState?.providerId === p.manifest.id}
                    isTesting={testingProviders.has(p.manifest.id)}
                    onManage={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'accounts' })}
                    onOpenModels={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'models' })}
                    onQuickAdd={() => setDrawerState({ providerId: p.manifest.id, showAdd: true, tab: 'accounts' })}
                  />
                ))}
              </div>
            )}

            {/* Cross-view search matches from Catalog */}
            {crossCatalogMatches.length > 0 && (
              <div className="space-y-3 border-t border-zinc-800/80 pt-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-zinc-400">
                    Available in catalog ({crossCatalogMatches.length})
                  </span>
                  {crossCatalogMatches.length > 6 && (
                    <button
                      type="button"
                      onClick={() => setView('catalog')}
                      className="text-xs font-medium text-red-400 hover:text-red-300"
                    >
                      View all in catalog
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {crossCatalogMatches.slice(0, 6).map((p, idx) => (
                    <ProviderCard
                      key={p.manifest.id}
                      provider={p}
                      index={idx}
                      connections={[]}
                      canQuickRemove
                      onQuickRemove={() => handleQuickRemove(p)}
                      isSelected={drawerState?.providerId === p.manifest.id}
                      onManage={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'accounts' })}
                      onOpenModels={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'models' })}
                      onQuickAdd={() => setDrawerState({ providerId: p.manifest.id, showAdd: true, tab: 'accounts' })}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>
        )
      ) : filteredCatalog.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 py-12 text-center">
          <p className="text-sm font-medium text-zinc-300">No providers match this filter</p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setCatalogFilter('all');
            }}
            className="omni-press mt-3 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-600"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <div
            className={
              catalogLayout === 'list'
                ? 'space-y-2'
                : 'grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'
            }
          >
            {visibleCatalog.map((p, idx) => {
              const pConns = connectionsByProvider.get(p.manifest.id) ?? [];
              return (
                <ProviderCard
                  key={p.manifest.id}
                  provider={p}
                  index={idx}
                  connections={pConns}
                  compact={catalogLayout === 'list'}
                  bulkMode={bulkMode}
                  bulkChecked={bulkSelected.has(p.manifest.id)}
                  canQuickRemove
                  onToggleBulk={() => toggleBulkItem(p.manifest.id)}
                  onQuickRemove={() => handleQuickRemove(p)}
                  isSelected={drawerState?.providerId === p.manifest.id}
                  isTesting={testingProviders.has(p.manifest.id)}
                  onManage={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'accounts' })}
                  onOpenModels={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'models' })}
                  onQuickAdd={() => setDrawerState({ providerId: p.manifest.id, showAdd: true, tab: 'accounts' })}
                />
              );
            })}
          </div>

          {filteredCatalog.length > visibleLimit && (
            <div className="flex justify-center pt-1">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + PAGE_SIZE)}
                className="omni-press rounded-lg border border-zinc-800 bg-zinc-900 px-4 py-2 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-700 hover:bg-zinc-800"
              >
                Show more ({filteredCatalog.length - visibleLimit} remaining)
              </button>
            </div>
          )}
        </div>
      )}

      {/* Slide-Over Provider Drawer (Accounts + Models + Rate Limits + Delete) */}
      <AnimatePresence>
        {activeDrawerProvider && drawerState && (
          <ProviderAccountDrawer
            key={activeDrawerProvider.manifest.id}
            provider={activeDrawerProvider}
            providerIndex={activeDrawerIndex}
            connections={connectionsByProvider.get(activeDrawerProvider.manifest.id) ?? []}
            initialShowAdd={drawerState.showAdd}
            activeTab={drawerState.tab}
            onTabChange={(tab) => setDrawerState((prev) => (prev ? { ...prev, tab, showAdd: false } : prev))}
            onClose={() => setDrawerState(null)}
            onRefresh={onRefresh}
          />
        )}
      </AnimatePresence>

      {/* Restore Removed Providers Modal */}
      {restoreModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setRestoreModalOpen(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-lg flex-col rounded-xl border border-zinc-800 bg-zinc-950 p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 border-b border-zinc-800 pb-3">
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">Removed providers</h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Restore any built-in provider back into your catalog.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {hiddenList.length > 1 && (
                  <button
                    type="button"
                    disabled={restoringId !== null}
                    onClick={() => void handleRestoreAll()}
                    className="omni-press rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-60"
                  >
                    Restore all
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setRestoreModalOpen(false)}
                  aria-label="Close modal"
                  className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="mt-3 flex-1 overflow-y-auto">
              {loadingHidden ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-400">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Loading removed providers...
                </div>
              ) : hiddenList.length === 0 ? (
                <div className="py-8 text-center text-xs text-zinc-500">No removed providers.</div>
              ) : (
                <div className="divide-y divide-zinc-800/70">
                  {hiddenList.map((p, idx) => (
                    <div key={p.manifest.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-3">
                        <ProviderEmblem providerId={p.manifest.id} accent={resolveVibrantColor(p, idx)} hovered={false} />
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-zinc-100">{p.manifest.name}</div>
                          <div className="font-mono text-[11px] text-zinc-500">{p.manifest.id}</div>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={restoringId !== null}
                        onClick={() => void handleRestoreOne(p)}
                        className="omni-press inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-200 hover:border-zinc-600 hover:bg-zinc-800 disabled:opacity-60"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {restoringId === p.manifest.id ? 'Restoring...' : 'Restore'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Add Custom YAML Plugin Modal */}
      {yamlModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950 p-5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-zinc-100">
              <Code2 className="h-4 w-4 text-red-400" /> Add YAML provider
            </h3>
            <textarea
              rows={11}
              value={yamlText}
              onChange={(e) => setYamlText(e.target.value)}
              className="mt-3 w-full rounded-lg border border-zinc-800 bg-zinc-900 p-3 font-mono text-xs text-zinc-200 outline-none focus:border-red-500"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setYamlModal(false)} className="rounded-lg px-3 py-1.5 text-xs text-zinc-400">
                Cancel
              </button>
              <button
                onClick={handleInstallYaml}
                className="omni-press rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500"
              >
                Validate & Hot-Load
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Portable Account Export / Import Modal */}
      {portabilityModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPortabilityModal(null)}
        >
          <div
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-900 p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-zinc-100">Export and import accounts</h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Save connected accounts into a portable file and restore them anytime without retyping credentials.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPortabilityModal(null)}
                aria-label="Close modal"
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <PortabilityPanel
              key={portabilityModal}
              initialTab={portabilityModal}
              initialScope="accounts"
              allowFullScope={false}
              onImported={() => onRefresh()}
            />
          </div>
        </div>
      )}
    </div>
  );
}
