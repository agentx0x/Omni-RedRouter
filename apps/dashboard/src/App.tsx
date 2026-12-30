import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { Command } from 'cmdk';
import { toast } from 'sonner';
import {
  Activity,
  Code2,
  Cpu,
  Download,
  Gauge,
  GitBranch,
  KeyRound,
  Layers,
  LayoutDashboard,
  Loader2,
  LogOut,
  Menu,
  Monitor,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import {
  apiFetch,
  formatCompact,
  useLiveEvents,
  type AuthStatusResponse,
  type OverviewData,
  type ProviderItem,
} from './lib/api';
import { AuthGate } from './components/AuthGate';
import { QuotaRing, SpotlightKpiCard } from './components/MotionWidgets';
import { TrafficRiver } from './components/TrafficRiver';
import { RouteFlowBuilder } from './components/RouteFlowBuilder';
import { TranslatorWorkbench, type PlaygroundHandoff, type TranslatorHandoff } from './components/TranslatorWorkbench';
import { PlaygroundView } from './components/PlaygroundView';
import { SettingsView } from './components/SettingsView';
import { ProviderCard, classifyConnection } from './components/ProviderCard';
import { ProviderAccountDrawer, type ProviderDrawerTab } from './components/ProviderAccountDrawer';
import { EndpointsView, type ApiKeyItem, type EndpointItem } from './components/EndpointsView';
import { getProviderMergedModels, ModelCombobox, type ComboboxOption } from './components/ModelCombobox';
import { BudgetsView } from './components/BudgetsView';
import { ThemeToggle, useTheme } from './components/ThemeToggle';
import { UpdateBeacon } from './components/UpdateBeacon';
import { PortabilityPanel } from './components/PortabilityPanel';
import { OmniBrandMark } from './components/OmniBrandMark';

type NavTab = 'overview' | 'providers' | 'combos' | 'endpoints' | 'budgets' | 'translator' | 'playground' | 'settings';

const NAV_GROUPS: Array<{
  section: string;
  items: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }>;
}> = [
  {
    section: 'Routing',
    items: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard },
      { id: 'providers', label: 'Providers & Plugins', icon: Cpu },
      { id: 'combos', label: 'Routes & Combos', icon: GitBranch },
    ],
  },
  {
    section: 'APIs & Limits',
    items: [
      { id: 'endpoints', label: 'Endpoints & Keys', icon: KeyRound },
      { id: 'budgets', label: 'Token Limits', icon: Gauge },
    ],
  },
  {
    section: 'Workbench',
    items: [
      { id: 'translator', label: 'Translator IR', icon: Layers },
      { id: 'playground', label: 'Playground', icon: Terminal },
      { id: 'settings', label: 'Settings & Ops', icon: Settings },
    ],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);
const VALID_TABS = new Set<NavTab>(NAV_ITEMS.map((i) => i.id));

function readInitialTab(): NavTab {
  if (typeof window === 'undefined') return 'overview';
  const param = new URLSearchParams(window.location.search).get('tab') as NavTab | null;
  return param && VALID_TABS.has(param) ? param : 'overview';
}

export default function App() {
  const qc = useQueryClient();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const [tab, setTab] = useState<NavTab>(readInitialTab);
  const [paused, setPaused] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [translatorHandoff, setTranslatorHandoff] = useState<TranslatorHandoff | null>(null);
  const [playgroundHandoff, setPlaygroundHandoff] = useState<PlaygroundHandoff | null>(null);

  const authQ = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => apiFetch<AuthStatusResponse>('/api/auth/status'),
    retry: false,
  });

  const isAuthenticated = authQ.data?.authenticated === true;
  const currentUser = authQ.data?.user ?? null;

  const { pulseCount, lastFailover } = useLiveEvents(paused || !isAuthenticated);

  // Sync active tab with URL query param so views are shareable and survive refresh
  useEffect(() => {
    const url = new URL(window.location.href);
    if (tab === 'overview') url.searchParams.delete('tab');
    else url.searchParams.set('tab', tab);
    if (tab !== 'providers') {
      url.searchParams.delete('filter');
      url.searchParams.delete('provider');
      url.searchParams.delete('drawerTab');
    }
    window.history.replaceState(null, '', url.toString());
  }, [tab]);

  // ⌘K / Ctrl+K shortcut (instant, zero animation)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if (e.key === 'Escape') {
        setCmdOpen(false);
        setMobileNavOpen(false);
        setSelectedLogId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const overviewQ = useQuery({
    queryKey: ['overview'],
    queryFn: () => apiFetch<OverviewData>('/api/admin/overview'),
    enabled: isAuthenticated,
    refetchInterval: paused || !isAuthenticated ? false : 4000,
  });

  const providersQ = useQuery({
    queryKey: ['providers'],
    queryFn: () => apiFetch<{ providers: ProviderItem[]; errors: Array<{ file: string; error: string }> }>('/api/admin/providers'),
    enabled: isAuthenticated,
  });

  const combosQ = useQuery({
    queryKey: ['combos'],
    queryFn: () => apiFetch<{ combos: Array<{ id: string; name: string; strategy: string; continuationMode: string; steps: Array<{ id: string; target: string }> }> }>('/api/admin/combos'),
    enabled: isAuthenticated,
  });

  const endpointsQ = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => apiFetch<{ endpoints: EndpointItem[] }>('/api/admin/endpoints'),
    enabled: isAuthenticated,
  });

  const keysQ = useQuery({
    queryKey: ['keys'],
    queryFn: () => apiFetch<{ keys: ApiKeyItem[] }>('/api/admin/keys'),
    enabled: isAuthenticated,
  });

  const ov = overviewQ.data;
  const selectedLog = useMemo(
    () => ov?.recentLogs.find((l) => l.id === selectedLogId) ?? null,
    [ov, selectedLogId]
  );

  const handleSignOut = async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    qc.clear();
    void authQ.refetch();
  };

  if (authQ.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--omni-bg)] text-xs text-zinc-400">
        Checking gateway security...
      </div>
    );
  }

  if (authQ.isError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[var(--omni-bg)] px-4 text-center text-xs text-zinc-300">
        <div className="text-sm font-medium text-red-400">Could not reach gateway auth status</div>
        <div className="max-w-md text-zinc-400">
          {authQ.error instanceof Error ? authQ.error.message : 'Check that Omni-RedRouter is running.'}
        </div>
        <button
          type="button"
          onClick={() => void authQ.refetch()}
          className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
        >
          Retry
        </button>
      </div>
    );
  }

  if (authQ.data && !authQ.data.authenticated) {
    return (
      <AuthGate
        status={authQ.data}
        onAuthenticated={() => {
          void qc.invalidateQueries();
          void authQ.refetch();
        }}
      />
    );
  }

  const totalTokens = (ov?.stats.inputTokens ?? 0) + (ov?.stats.outputTokens ?? 0);
  const successRate =
    ov && ov.stats.requests > 0
      ? (((ov.stats.requests - ov.stats.errors) / ov.stats.requests) * 100).toFixed(1)
      : '100.0';
  const savedUsd = ov ? Math.max(0, ov.stats.estimatedListUsd - ov.stats.costUsd) : 0;

  const renderSidebarContent = (isDrawer: boolean) => (
    <>
      {/* Brand Header */}
      <div className="mb-5 flex items-center justify-between px-2 py-1">
        <div className="flex items-center gap-2.5">
          <OmniBrandMark className="h-8 w-8 shrink-0" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold tracking-tight text-zinc-50">Omni-RedRouter</div>
            <div className="font-mono text-[11px] text-zinc-500">v{ov?.system.version ?? '0.2.0'}</div>
          </div>
        </div>
        {isDrawer && (
          <button
            type="button"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation menu"
            className="rounded-lg border border-zinc-800 p-1.5 text-zinc-400 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Grouped Navigation */}
      <nav className="flex flex-1 flex-col gap-5 overflow-y-auto pr-0.5">
        {NAV_GROUPS.map((group) => (
          <div key={group.section} className="space-y-0.5">
            <div className="px-2.5 pb-1 text-xs font-medium text-zinc-500">
              {group.section}
            </div>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              const badge =
                item.id === 'providers' && ov?.system.providersCount
                  ? String(ov.system.providersCount)
                  : item.id === 'combos' && ov?.system.combosCount
                    ? String(ov.system.combosCount)
                    : null;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    if (isDrawer) setMobileNavOpen(false);
                  }}
                  className={`omni-press relative flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-colors ${
                    active
                      ? 'bg-red-500/12 text-zinc-50'
                      : 'text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-100'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-red-400' : 'text-zinc-500'}`} />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {badge && (
                    <span className="font-mono text-[11px] text-zinc-500 tabular-nums">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Compact Runtime & User Footer */}
      <div className="mt-3 space-y-2.5 border-t border-zinc-800 pt-3 text-xs text-zinc-400">
        <div>
          <div className="flex items-center justify-between px-1">
            <span className="inline-flex items-center gap-1.5 text-zinc-400">
              <Server className="h-3.5 w-3.5 text-zinc-500" /> RAM
            </span>
            <span className="tabular-nums font-mono text-zinc-200">{ov?.system.memoryRssMb ?? '—'} MB</span>
          </div>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-500"
              style={{ width: `${Math.min(100, Math.round(((ov?.system.memoryRssMb ?? 64) / 256) * 100))}%` }}
            />
          </div>
        </div>
        {currentUser && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-zinc-900/70 px-2 py-1.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 truncate text-xs font-medium text-zinc-200">
                <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span className="truncate">{currentUser.username}</span>
              </div>
              <div className="font-mono text-[10px] text-zinc-500 uppercase">
                {currentUser.role}
                {currentUser.totpEnabled ? ' · 2FA' : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              title="Sign out"
              aria-label="Sign out"
              className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="flex min-h-screen overflow-x-clip text-zinc-100">
      {/* Desktop Sidebar (lg and up) */}
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-zinc-800 bg-zinc-950 px-3 py-4 lg:flex">
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile & Tablet Slide-Over Navigation Drawer (< lg) */}
      <AnimatePresence>
        {mobileNavOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={() => setMobileNavOpen(false)}
            className="fixed inset-0 z-50 flex bg-black/65 backdrop-blur-xs lg:hidden"
          >
            <motion.aside
              initial={{ x: -280 }}
              animate={{ x: 0 }}
              exit={{ x: -280 }}
              transition={{ type: 'spring', duration: 0.32, bounce: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="relative flex h-full w-64 max-w-[84vw] flex-col border-r border-zinc-800 bg-zinc-950 px-3 py-4 shadow-xl"
            >
              {renderSidebarContent(true)}
            </motion.aside>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Translucent Top Bar */}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-zinc-800/70 bg-zinc-950/80 px-3.5 py-3 backdrop-blur-md sm:px-6">
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              className="omni-press inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-900 text-zinc-200 hover:border-zinc-700 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="truncate text-sm font-semibold tracking-tight text-zinc-100 sm:text-base">
              {NAV_ITEMS.find((n) => n.id === tab)?.label}
            </h1>
            {ov?.globalFreeze && (
              <button
                type="button"
                onClick={() => setTab('budgets')}
                className="flex shrink-0 items-center gap-1 rounded-full border border-red-500/60 bg-red-600/20 px-2 py-0.5 text-[10.5px] font-semibold text-red-200 hover:bg-red-600/30"
              >
                <ShieldAlert className="h-3 w-3 text-red-400" />
                <span>FROZEN</span>
              </button>
            )}
            {lastFailover && (
              <motion.div
                layoutId="failover-pill"
                className="hidden items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-2.5 py-0.5 text-[11px] text-red-300 xl:flex"
              >
                <ShieldAlert className="h-3 w-3" />
                <span className="max-w-xs truncate">
                  Failover: {lastFailover.fromProviderId} → {lastFailover.toProviderId} ({lastFailover.reason})
                </span>
              </motion.div>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <ThemeToggle mode={themeMode} onChange={setThemeMode} />
            <button
              type="button"
              onClick={() => setPaused((p) => !p)}
              title={paused ? 'Resume live updates' : 'Pause live updates'}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 sm:px-2.5"
            >
              {paused ? <Play className="h-3.5 w-3.5 text-emerald-400" /> : <Pause className="h-3.5 w-3.5 text-amber-400" />}
              <span className="hidden sm:inline">{paused ? 'Resume' : 'Live'}</span>
            </button>
            <button
              type="button"
              onClick={() => setCmdOpen(true)}
              title="Command palette (Ctrl+K)"
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 sm:gap-2 sm:px-2.5"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Jump</span>
              <kbd className="hidden rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300 sm:inline">⌘K</kbd>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-3.5 sm:p-5 lg:p-6">
          {tab === 'overview' && (
            <div className="space-y-4">
              {/* Row 1: Key Metrics (24h) */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <SpotlightKpiCard
                  title="Tokens (24h)"
                  value={formatCompact(totalTokens)}
                  sub={`${ov?.stats.requests ?? 0} requests, ${formatCompact(ov?.stats.savedTokens ?? 0)} saved by RTK`}
                  accent="text-zinc-100"
                />
                <SpotlightKpiCard
                  title="Estimated saved"
                  value={`$${savedUsd.toFixed(2)}`}
                  sub={`Actual spend $${(ov?.stats.costUsd ?? 0).toFixed(2)}`}
                  accent="text-emerald-400"
                />
                <SpotlightKpiCard
                  title="Average TTFT"
                  value={`${ov?.stats.avgTtftMs ?? 0}ms`}
                  sub={`${successRate}% success, ${ov?.openBreakers.length ?? 0} open breakers`}
                  accent="text-sky-400"
                />
                <SpotlightKpiCard
                  title="Failovers"
                  value={String(ov?.stats.failovers ?? 0)}
                  sub="L0/L1/L2 stream failover"
                  accent="text-red-400"
                />
              </div>

              {/* Row 2: Traffic River + Account Quota Rings */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="lg:col-span-8">
                  <TrafficRiver
                    activeProviders={(ov?.connections ?? []).map((c) => ({
                      id: c.id,
                      label: c.label,
                      sublabel: c.providerId,
                      tier: c.isDraining ? 'DRAIN' : c.status.toUpperCase(),
                      utilization: c.utilization,
                      color: c.providerId === 'workbuddy' ? '#3b82f6' : c.providerId === 'inferway' ? '#10b981' : '#ef4444',
                    }))}
                    pulseCount={pulseCount}
                    hasRecentFailover={Boolean(lastFailover)}
                    paused={paused}
                  />
                </div>

                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:col-span-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-zinc-100">Account quotas</h3>
                    <button
                      onClick={() => setTab('providers')}
                      className="text-xs font-medium text-red-400 hover:text-red-300"
                    >
                      Add account
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                    {(ov?.connections ?? []).length === 0 ? (
                      <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs text-zinc-500">
                        Connect an account in Providers to monitor live quota usage.
                      </div>
                    ) : (
                      ov!.connections.slice(0, 4).map((c) => (
                        <QuotaRing
                          key={c.id}
                          label={c.label}
                          providerId={c.providerId}
                          utilization={c.utilization}
                          isDraining={c.isDraining}
                          resetAt={c.windows[0]?.resetAt ?? null}
                          projectedExhaustionAt={c.projectedExhaustionAt ?? null}
                          inferred={c.inferred}
                          status={c.status}
                        />
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Row 3: Live Request Stream + Budgets */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:col-span-7">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-sm font-semibold text-zinc-100">
                      <Activity className="h-4 w-4 text-zinc-400" /> Recent requests
                    </h3>
                    <span className="text-xs text-zinc-500">Select a row for attempt details</span>
                  </div>
                  <div className="divide-y divide-zinc-800/70">
                    {(ov?.recentLogs ?? []).length === 0 ? (
                      <div className="py-6 text-center text-xs text-zinc-500">
                        Waiting for requests on <code className="font-mono text-zinc-300">/v1/chat/completions</code> or{' '}
                        <code className="font-mono text-zinc-300">/v1/messages</code>
                      </div>
                    ) : (
                      ov!.recentLogs.slice(0, 8).map((log) => (
                        <button
                          key={log.id}
                          onClick={() => setSelectedLogId(log.id)}
                          className="flex w-full items-center justify-between gap-3 py-2 text-left text-xs transition-colors hover:bg-zinc-800/40"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                log.status === 'ok'
                                  ? 'bg-emerald-500/15 text-emerald-300'
                                  : log.status === 'failover_ok'
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-red-500/15 text-red-300'
                              }`}
                            >
                              {log.status === 'failover_ok' ? '⇄ FAILOVER' : log.status.toUpperCase()}
                            </span>
                            <span className="truncate font-mono text-zinc-200">{log.servedModel ?? log.requestedModel}</span>
                            <span className="truncate text-[11px] text-zinc-500">{log.servedProvider ?? '—'}</span>
                          </div>
                          <div className="tabular-nums flex shrink-0 items-center gap-3 font-mono text-[11px] text-zinc-400">
                            <span>{formatCompact(log.inputTokens + log.outputTokens)} tok</span>
                            <span>{log.totalMs}ms</span>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:col-span-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-zinc-100">Token limits</h3>
                    <button onClick={() => setTab('budgets')} className="text-xs font-medium text-red-400 hover:text-red-300">
                      Manage
                    </button>
                  </div>
                  <div className="space-y-2.5">
                    {(ov?.budgets ?? []).length === 0 ? (
                      <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-xs text-zinc-500">
                        Provider default hard limits are active automatically (e.g. Inferway 1.5M/day UTC + 15 concurrency). Add custom account/key caps in <strong>Token Limits</strong>.
                      </div>
                    ) : (
                      ov!.budgets.slice(0, 5).map((b) => {
                        const st = b.statuses[0];
                        const pct = st ? Math.min(100, Math.round(st.utilization * 100)) : 0;
                        const label = b.display?.title ?? `${b.scopeKind}:${b.scopeId}`;
                        const barColor = b.allCapped ? 'bg-red-500' : pct >= Math.round(b.drainAt * 100) ? 'bg-amber-400' : 'bg-emerald-500';
                        return (
                          <div key={b.id} className="space-y-1">
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <div className="flex min-w-0 items-center gap-1.5">
                                <span className="truncate font-medium text-zinc-200">{label}</span>
                                {b.display?.modelId && (
                                  <span className="shrink-0 rounded bg-red-500/15 px-1.5 py-0.5 font-mono text-[10px] text-red-300">
                                    {b.display.modelId}
                                  </span>
                                )}
                              </div>
                              <span className="shrink-0 tabular-nums text-zinc-400">
                                {!b.enabled ? 'paused' : b.allCapped ? 'CAPPED' : `${pct}% (${b.mode})`}
                              </span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                              <div
                                className={`h-full rounded-full ${barColor}`}
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'providers' && (
            <ProvidersView
              providers={providersQ.data?.providers ?? []}
              connections={ov?.connections ?? []}
              onRefresh={() => {
                void qc.invalidateQueries({ queryKey: ['overview'] });
                void qc.invalidateQueries({ queryKey: ['providers'] });
              }}
            />
          )}

          {tab === 'combos' && (
            <CombosView
              combos={combosQ.data?.combos ?? []}
              providers={providersQ.data?.providers ?? []}
              connections={ov?.connections ?? []}
              onRefresh={() => {
                void qc.invalidateQueries({ queryKey: ['combos'] });
                void qc.invalidateQueries({ queryKey: ['overview'] });
              }}
            />
          )}

          {tab === 'endpoints' && (
            <EndpointsView
              endpoints={endpointsQ.data?.endpoints ?? []}
              keys={keysQ.data?.keys ?? []}
              combos={combosQ.data?.combos ?? []}
              providers={providersQ.data?.providers ?? []}
              connections={ov?.connections ?? []}
              onRefresh={() => {
                void qc.invalidateQueries({ queryKey: ['endpoints'] });
                void qc.invalidateQueries({ queryKey: ['keys'] });
              }}
            />
          )}

          {tab === 'budgets' && (
            <BudgetsView
              providers={providersQ.data?.providers ?? []}
              connections={ov?.connections ?? []}
              endpoints={endpointsQ.data?.endpoints ?? []}
              keys={keysQ.data?.keys ?? []}
              onRefresh={() => {
                void qc.invalidateQueries({ queryKey: ['overview'] });
                void qc.invalidateQueries({ queryKey: ['budgets-detail'] });
              }}
            />
          )}

          {tab === 'translator' && (
            <TranslatorWorkbench
              initialHandoff={translatorHandoff}
              onConsumeHandoff={() => setTranslatorHandoff(null)}
              onOpenInPlayground={(handoff) => {
                setPlaygroundHandoff(handoff);
                setTab('playground');
              }}
            />
          )}

          {tab === 'playground' && (
            <PlaygroundView
              combos={combosQ.data?.combos ?? []}
              providers={providersQ.data?.providers ?? []}
              connections={ov?.connections ?? []}
              endpoints={endpointsQ.data?.endpoints ?? []}
              initialHandoff={playgroundHandoff}
              onConsumeHandoff={() => setPlaygroundHandoff(null)}
              onOpenInTranslator={(handoff) => {
                setTranslatorHandoff(handoff);
                setTab('translator');
              }}
            />
          )}

          {tab === 'settings' && (
            <SettingsView
              onSessionInvalidated={() => {
                qc.clear();
                void authQ.refetch();
              }}
            />
          )}
        </main>
      </div>

      {/* Request Attempt Waterfall Drawer */}
      <AnimatePresence>
        {selectedLog && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-40 flex justify-end bg-black/60 backdrop-blur-xs"
            onClick={() => setSelectedLogId(null)}
          >
            <motion.div
              initial={{ x: 380 }}
              animate={{ x: 0 }}
              exit={{ x: 380 }}
              transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
              className="h-full w-full max-w-md overflow-y-auto border-l border-zinc-800 bg-zinc-950 p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-4 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Request Attempt Waterfall</h3>
                  <p className="font-mono text-[11px] text-zinc-500">{selectedLog.id}</p>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPlaygroundHandoff({ model: selectedLog.requestedModel });
                      setSelectedLogId(null);
                      setTab('playground');
                      toast.success(`Loaded ${selectedLog.requestedModel} into Playground`);
                    }}
                    className="omni-press inline-flex items-center gap-1 rounded-lg border border-red-500/45 bg-red-500/15 px-2.5 py-1 text-xs font-medium text-red-200 hover:bg-red-500/25"
                  >
                    <Terminal className="h-3 w-3" /> Replay
                  </button>
                  <button
                    onClick={() => setSelectedLogId(null)}
                    className="rounded-lg border border-zinc-800 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200"
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="space-y-3">
                {selectedLog.attempts.map((a) => (
                  <div key={a.ord} className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-zinc-200">
                        #{a.ord} · {a.providerId}/{a.model}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                          a.status === 'ok' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'
                        }`}
                      >
                        {a.status === 'ok' ? 'OK' : a.errorClass ?? 'ERROR'}
                      </span>
                    </div>
                    <div className="mt-1 flex justify-between font-mono text-[11px] text-zinc-400">
                      <span>{a.continuation ? 'Mid-stream continuation' : 'Primary attempt'}</span>
                      <span>{a.durationMs}ms</span>
                    </div>
                    {a.errorMessage && <p className="mt-1.5 text-[11px] text-red-300/90">{a.errorMessage}</p>}
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Instant ⌘K Command Palette (No Animation per Design Rules) */}
      {cmdOpen && (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 px-3 pt-16 sm:pt-24"
          onClick={() => setCmdOpen(false)}
        >
          <div
            className="w-full max-w-lg overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <Command className="text-zinc-100">
              <Command.Input
                autoFocus
                placeholder="Jump to view or run action..."
                className="w-full border-b border-zinc-800 bg-transparent px-4 py-3 text-sm outline-none placeholder:text-zinc-500"
              />
              <Command.List className="max-h-72 overflow-y-auto p-2">
                <Command.Empty className="py-6 text-center text-xs text-zinc-500">No matches.</Command.Empty>
                {NAV_ITEMS.map((item) => (
                  <Command.Item
                    key={item.id}
                    onSelect={() => {
                      setTab(item.id);
                      setCmdOpen(false);
                    }}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs text-zinc-300 aria-selected:bg-red-500/15 aria-selected:text-red-200"
                  >
                    <item.icon className="h-4 w-4" />
                    Go to {item.label}
                  </Command.Item>
                ))}
                {(['light', 'dark', 'system'] as const).map((m) => (
                  <Command.Item
                    key={`theme-${m}`}
                    onSelect={() => {
                      setThemeMode(m);
                      setCmdOpen(false);
                    }}
                    className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-xs text-zinc-300 aria-selected:bg-red-500/15 aria-selected:text-red-200"
                  >
                    <Monitor className="h-4 w-4 text-zinc-400" />
                    Theme: Switch to {m}
                  </Command.Item>
                ))}
              </Command.List>
            </Command>
          </div>
        </div>
      )}
      {/* Global Bottom-Right Animated Update Notification Widget */}
      <UpdateBeacon />
    </div>
  );
}

function ProvidersView({
  providers,
  connections,
  onRefresh,
}: {
  providers: ProviderItem[];
  connections: OverviewData['connections'];
  onRefresh: () => void;
}) {
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<
    'all' | 'connected' | 'attention' | 'free' | 'cheap' | 'subscription' | 'cloud' | 'custom'
  >(() => {
    const f = new URLSearchParams(window.location.search).get('filter');
    if (
      f === 'connected' ||
      f === 'attention' ||
      f === 'free' ||
      f === 'cheap' ||
      f === 'subscription' ||
      f === 'cloud' ||
      f === 'custom'
    ) {
      return f;
    }
    return 'all';
  });
  const [drawerState, setDrawerState] = useState<{
    providerId: string;
    showAdd: boolean;
    tab: ProviderDrawerTab;
  } | null>(() => {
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

  // Persist active filter and drawer state in URL so views survive refresh
  useEffect(() => {
    const url = new URL(window.location.href);
    if (tierFilter === 'all') url.searchParams.delete('filter');
    else url.searchParams.set('filter', tierFilter);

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
  }, [tierFilter, drawerState]);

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

  const filterCounts = useMemo(() => {
    const counts = {
      all: providers.length,
      connected: 0,
      attention: 0,
      free: 0,
      cheap: 0,
      subscription: 0,
      cloud: 0,
      custom: 0,
    };
    for (const p of providers) {
      const pConns = connectionsByProvider.get(p.manifest.id);
      if (p.accountsCount > 0 || (pConns && pConns.length > 0)) counts.connected += 1;
      if (degradedProviderIds.has(p.manifest.id)) counts.attention += 1;
      const t = p.manifest.tier.toLowerCase();
      if (t === 'free') counts.free += 1;
      else if (t === 'cheap') counts.cheap += 1;
      else if (t === 'subscription') counts.subscription += 1;
      else if (t === 'cloud') counts.cloud += 1;
      if (p.source !== 'builtin') counts.custom += 1;
    }
    return counts;
  }, [providers, connectionsByProvider, degradedProviderIds]);

  // If the user was on 'attention' and all issues are resolved, fall back to 'all'
  useEffect(() => {
    if (tierFilter === 'attention' && filterCounts.attention === 0) {
      setTierFilter('all');
    }
  }, [tierFilter, filterCounts.attention]);

  const sorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const priorityIds = ['workbuddy', 'inferway', 'anthropic', 'openai', 'glm', 'minimax', 'kimi', 'kiro', 'opencode'];
    return providers
      .filter((p) => {
        if (q && !p.manifest.name.toLowerCase().includes(q) && !p.manifest.id.toLowerCase().includes(q)) {
          return false;
        }
        const t = p.manifest.tier.toLowerCase();
        const count = connectionsByProvider.get(p.manifest.id)?.length ?? p.accountsCount;
        if (tierFilter === 'connected') return count > 0;
        if (tierFilter === 'attention') return degradedProviderIds.has(p.manifest.id);
        if (tierFilter === 'free') return t === 'free';
        if (tierFilter === 'cheap') return t === 'cheap';
        if (tierFilter === 'subscription') return t === 'subscription';
        if (tierFilter === 'cloud') return t === 'cloud';
        if (tierFilter === 'custom') return p.source !== 'builtin';
        return true;
      })
      .sort((a, b) => {
        if (!q && (tierFilter === 'all' || tierFilter === 'connected')) {
          const aDegraded = degradedProviderIds.has(a.manifest.id);
          const bDegraded = degradedProviderIds.has(b.manifest.id);
          if (aDegraded !== bDegraded) return aDegraded ? -1 : 1;

          const aCount = connectionsByProvider.get(a.manifest.id)?.length ?? a.accountsCount;
          const bCount = connectionsByProvider.get(b.manifest.id)?.length ?? b.accountsCount;
          if ((aCount > 0) !== (bCount > 0)) return aCount > 0 ? -1 : 1;
          if (aCount !== bCount) return bCount - aCount;
        }
        const ia = priorityIds.indexOf(a.manifest.id);
        const ib = priorityIds.indexOf(b.manifest.id);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        return a.manifest.name.localeCompare(b.manifest.name);
      });
  }, [providers, search, tierFilter, connectionsByProvider, degradedProviderIds]);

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
          list.map((c) =>
            apiFetch<{ ok: boolean }>(`/api/admin/connections/${c.id}/test`, { method: 'POST' })
          )
        );
        for (const res of results) {
          if (res.status === 'fulfilled' && res.value.ok) {
            okCount += 1;
          } else {
            failCount += 1;
          }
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

  const activeDrawerProvider = drawerState
    ? providers.find((p) => p.manifest.id === drawerState.providerId) ?? null
    : null;
  const activeDrawerIndex = activeDrawerProvider
    ? Math.max(0, providers.findIndex((p) => p.manifest.id === activeDrawerProvider.manifest.id))
    : 0;

  return (
    <div className="space-y-5">
      {/* Command Bar + Filter Toolbar */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search providers"
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 py-2.5 pr-9 pl-10 text-sm outline-none transition-colors focus:border-red-500/60"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-zinc-500 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPortabilityModal('import')}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 hover:border-zinc-700"
            >
              <Upload className="h-3.5 w-3.5" /> Import
            </button>
            {connections.length > 0 && (
              <button
                type="button"
                onClick={() => setPortabilityModal('export')}
                className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 hover:border-zinc-700"
              >
                <Download className="h-3.5 w-3.5" /> Export
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                await apiFetch('/api/admin/plugins/reload', { method: 'POST' });
                toast.success('Reloaded plugins');
                onRefresh();
              }}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 hover:border-zinc-700"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Reload
            </button>
            <button
              type="button"
              onClick={() => setYamlModal(true)}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-500"
            >
              <Plus className="h-3.5 w-3.5" /> Add provider
            </button>
          </div>
        </div>

        {/* Tier & Status Filters + Global Test All */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'connected', label: 'Connected' },
                ...(filterCounts.attention > 0 ? [{ id: 'attention' as const, label: 'Needs attention' }] : []),
                { id: 'free', label: 'Free' },
                { id: 'cheap', label: 'Cheap' },
                { id: 'subscription', label: 'Subscription' },
                { id: 'cloud', label: 'Cloud' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((f) => {
              const count = filterCounts[f.id];
              const active = tierFilter === f.id;
              const isAttention = f.id === 'attention';
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setTierFilter(f.id)}
                  className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs transition-colors ${
                    active
                      ? isAttention
                        ? 'border-orange-500/60 bg-orange-500/15 text-orange-200'
                        : 'border-zinc-600 bg-zinc-800 text-zinc-100'
                      : isAttention
                        ? 'border-orange-500/35 bg-orange-500/[0.08] text-orange-300 hover:border-orange-400/55'
                        : 'border-zinc-800 bg-zinc-900/50 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <span>{f.label}</span>
                  <span className="font-mono text-[11px] opacity-70 tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3">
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
        </div>
      </div>

      {/* Provider Grid */}
      {sorted.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 py-12 text-center">
          <p className="text-sm font-medium text-zinc-300">No providers match this filter</p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setTierFilter('all');
            }}
            className="omni-press mt-3 rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-600"
          >
            Reset filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sorted.map((p, idx) => {
            const pConns = connectionsByProvider.get(p.manifest.id) ?? [];
            return (
              <ProviderCard
                key={p.manifest.id}
                provider={p}
                index={idx}
                connections={pConns}
                isSelected={drawerState?.providerId === p.manifest.id}
                isTesting={testingProviders.has(p.manifest.id)}
                onManage={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'accounts' })}
                onOpenModels={() => setDrawerState({ providerId: p.manifest.id, showAdd: false, tab: 'models' })}
                onQuickAdd={() => setDrawerState({ providerId: p.manifest.id, showAdd: true, tab: 'accounts' })}
              />
            );
          })}
        </div>
      )}

      {/* Slide-Over Provider Drawer (Accounts + Models) */}
      <AnimatePresence>
        {activeDrawerProvider && drawerState && (
          <ProviderAccountDrawer
            key={activeDrawerProvider.manifest.id}
            provider={activeDrawerProvider}
            providerIndex={activeDrawerIndex}
            connections={connectionsByProvider.get(activeDrawerProvider.manifest.id) ?? []}
            initialShowAdd={drawerState.showAdd}
            activeTab={drawerState.tab}
            onTabChange={(tab) =>
              setDrawerState((prev) => (prev ? { ...prev, tab, showAdd: false } : prev))
            }
            onClose={() => setDrawerState(null)}
            onRefresh={onRefresh}
          />
        )}
      </AnimatePresence>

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

function CombosView({
  combos,
  providers,
  connections,
  onRefresh,
}: {
  combos: Array<{ id: string; name: string; strategy: string; continuationMode: string; steps: Array<{ id: string; target: string }> }>;
  providers: ProviderItem[];
  connections: OverviewData['connections'];
  onRefresh: () => void;
}) {
  const [name, setName] = useState('coding-max');
  const [strategy, setStrategy] = useState('priority');
  const [steps, setSteps] = useState<Array<{ id: string; target: string }>>([
    { id: 's1', target: 'workbuddy/glm-5' },
    { id: 's2', target: 'inferway/qwen4-35b-a3b-uncensored' },
  ]);
  const [pickProvider, setPickProvider] = useState('inferway');
  const [pickModel, setPickModel] = useState('qwen4-35b-a3b-uncensored');
  const [dryModel, setDryModel] = useState('combo/coding-max');
  const [dryData, setDryData] = useState<{
    candidates: Array<{ connectionId: string; label: string; providerId: string; model: string; stepIndex: number }>;
    skipped: Array<{ connectionId: string; providerId: string; model: string; reason: string }>;
  } | null>(null);
  const [showRawDry, setShowRawDry] = useState(false);

  const selectedProviderObj = providers.find((p) => p.manifest.id === pickProvider);
  const quickModels = useMemo(() => getProviderMergedModels(selectedProviderObj), [selectedProviderObj]);
  const tierModelOptions = useMemo<ComboboxOption[]>(
    () =>
      quickModels.map((m) => ({
        value: m.id,
        label: m.name,
        group: selectedProviderObj
          ? `${selectedProviderObj.manifest.name} Models (${quickModels.length})`
          : 'Available Models',
        badge: m.discovered ? 'live' : undefined,
      })),
    [quickModels, selectedProviderObj]
  );
  const sortedProviders = useMemo(() => {
    const connectedIds = new Set(connections.filter((c) => c.enabled).map((c) => c.providerId));
    return [...providers].sort((a, b) => {
      const ac = connectedIds.has(a.manifest.id) ? 1 : 0;
      const bc = connectedIds.has(b.manifest.id) ? 1 : 0;
      if (ac !== bc) return bc - ac;
      return a.manifest.name.localeCompare(b.manifest.name);
    });
  }, [providers, connections]);
  const dryRunOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = combos.map((c) => ({
      value: `combo/${c.name}`,
      label: `${c.steps.length} tier${c.steps.length === 1 ? '' : 's'}`,
      group: 'Saved Combos',
      badge: 'combo',
    }));
    for (const p of sortedProviders) {
      if (p.accountsCount <= 0) continue;
      for (const m of getProviderMergedModels(p)) {
        opts.push({
          value: `${p.manifest.id}/${m.id}`,
          label: m.name ? `${p.manifest.name} · ${m.name}` : p.manifest.name,
          group: 'Connected Models',
        });
      }
    }
    return opts;
  }, [combos, sortedProviders]);

  const moveStep = (idx: number, dir: -1 | 1) => {
    const next = [...steps];
    const targetIdx = idx + dir;
    if (targetIdx < 0 || targetIdx >= next.length) return;
    [next[idx], next[targetIdx]] = [next[targetIdx]!, next[idx]!];
    setSteps(next);
  };

  return (
    <div className="space-y-4">
      <RouteFlowBuilder
        comboName={name}
        strategy={strategy}
        steps={steps}
        connections={connections}
        dryRunResult={dryData}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left: Visual Combo Builder */}
        <div className="space-y-4 rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-4 lg:col-span-7">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">Build Backup Playlist (Combo)</h3>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              Your coding tools call <code className="font-mono text-red-300">combo/{name || 'coding-max'}</code> — Omni tries Tier 1 first and automatically switches down the list if a limit hits.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="text-[11px] text-zinc-400">Combo Name</label>
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setDryModel(`combo/${e.target.value}`);
                }}
                placeholder="coding-max"
                className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none focus:border-red-500/60"
              />
            </div>
            <div>
              <label className="text-[11px] text-zinc-400">Multi-Account Strategy</label>
              <select
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
                className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs outline-none"
              >
                <option value="priority">Priority (Account 1 first, then backup)</option>
                <option value="quota-aware">Quota-Aware (Pick account with most tokens left)</option>
                <option value="fill-first">Fill-First (Finish subscription before reset)</option>
                <option value="round-robin">Round-Robin (Take turns evenly)</option>
                <option value="latency-aware">Fastest First (Lowest latency)</option>
              </select>
            </div>
          </div>

          {/* Click-to-Add Tier Picker */}
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-950/70 p-3">
            <div className="mb-2 text-[11px] font-medium text-zinc-400">Add a Backup Tier</div>
            <div className="flex flex-wrap gap-2">
              <select
                value={pickProvider}
                onChange={(e) => {
                  const id = e.target.value;
                  setPickProvider(id);
                  const found = providers.find((p) => p.manifest.id === id);
                  const merged = getProviderMergedModels(found);
                  setPickModel(merged[0]?.id ?? '');
                }}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs outline-none"
              >
                {sortedProviders.map((p) => {
                  const count = getProviderMergedModels(p).length;
                  return (
                    <option key={p.manifest.id} value={p.manifest.id}>
                      {p.manifest.name}
                      {count > 0 ? ` (${count})` : ''}
                    </option>
                  );
                })}
              </select>
              <ModelCombobox
                value={pickModel}
                onChange={setPickModel}
                options={tierModelOptions}
                placeholder={
                  quickModels.length > 0
                    ? `Pick from ${quickModels.length} models or type ID`
                    : 'No models yet — fetch models or type ID'
                }
                emptyMessage="No matching models — type any custom model ID"
                className="min-w-[200px] flex-1"
                inputClassName="bg-zinc-900 py-1.5"
              />
              <button
                type="button"
                onClick={() => {
                  if (!pickModel.trim()) return;
                  const cleanModel = pickModel.trim().replace(new RegExp(`^${pickProvider}/`), '');
                  setSteps((prev) => [...prev, { id: `s_${Date.now()}`, target: `${pickProvider}/${cleanModel}` }]);
                }}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
              >
                <Plus className="h-3.5 w-3.5" /> Add Tier
              </button>
            </div>
          </div>

          {/* Interactive Reorderable Steps List */}
          <div className="space-y-2">
            {steps.map((s, idx) => (
              <motion.div
                layout
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950/80 px-3 py-2 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span className="rounded-md bg-red-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-red-300">
                    Tier {idx + 1}
                  </span>
                  <span className="truncate font-mono text-zinc-200">{s.target}</span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveStep(idx, -1)}
                    className="rounded border border-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-zinc-100 disabled:opacity-30"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === steps.length - 1}
                    onClick={() => moveStep(idx, 1)}
                    className="rounded border border-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-zinc-100 disabled:opacity-30"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => setSteps((prev) => prev.filter((x) => x.id !== s.id))}
                    className="rounded p-1 text-zinc-500 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </motion.div>
            ))}
          </div>

          <button
            onClick={async () => {
              const cleanName = name.trim();
              if (!cleanName) {
                toast.error('Enter a combo name');
                return;
              }
              if (steps.length === 0) {
                toast.error('Add at least one backup tier before saving');
                return;
              }
              try {
                await apiFetch('/api/admin/combos', {
                  method: 'POST',
                  body: JSON.stringify({ name: cleanName, strategy, continuationMode: 'full', steps }),
                });
                toast.success(`Saved combo/${cleanName}`);
                onRefresh();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : 'Failed to save combo');
              }
            }}
            className="omni-press rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-500"
          >
            Save Combo
          </button>

          {combos.length > 0 && (
            <div className="space-y-2 border-t border-zinc-800 pt-3">
              <h4 className="text-xs font-semibold text-zinc-400">Saved Combos ({combos.length})</h4>
              {combos.map((c) => (
                <div key={c.id} className="flex items-center justify-between rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setName(c.name);
                      setStrategy(c.strategy);
                      setSteps(c.steps);
                      setDryModel(`combo/${c.name}`);
                    }}
                    className="min-w-0 flex-1 text-left"
                  >
                    <div className="font-mono font-semibold text-red-300">combo/{c.name}</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-400">
                      {c.steps.map((s) => s.target).join('  →  ')}
                    </div>
                  </button>
                  <button
                    onClick={async () => {
                      await apiFetch(`/api/admin/combos/${c.id}`, { method: 'DELETE' });
                      onRefresh();
                    }}
                    className="ml-2 text-zinc-500 hover:text-red-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Friendly Route Dry-Run Simulator */}
        <div className="space-y-3 rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-4 lg:col-span-5">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">Test Route (Free Dry-Run)</h3>
            <p className="mt-0.5 text-[11px] text-zinc-500">
              Check which connected account would answer right now — spends zero tokens.
            </p>
          </div>
          <div className="flex gap-2">
            <ModelCombobox
              value={dryModel}
              onChange={setDryModel}
              options={dryRunOptions}
              placeholder="combo/coding-max or provider/model"
              className="flex-1"
            />
            <button
              onClick={async () => {
                const r = await apiFetch<{
                  candidates: Array<{ connectionId: string; label: string; providerId: string; model: string; stepIndex: number }>;
                  skipped: Array<{ connectionId: string; providerId: string; model: string; reason: string }>;
                }>('/api/admin/routes/dry-run', {
                  method: 'POST',
                  body: JSON.stringify({ model: dryModel }),
                });
                setDryData(r);
              }}
              className="omni-press rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-white"
            >
              Simulate
            </button>
          </div>

          {!dryData ? (
            <div className="rounded-xl border border-dashed border-zinc-800 p-5 text-center text-xs text-zinc-500">
              Click <strong>Simulate</strong> to test your saved combo and highlight the winning Tier green in the live pipeline above.
            </div>
          ) : (
            <div className="space-y-2.5 text-xs">
              {dryData.candidates.length > 0 ? (
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3">
                  <div className="font-semibold text-emerald-300">✓ Will Serve Right Now</div>
                  <div className="mt-1 font-mono text-[11px] text-emerald-100">
                    {dryData.candidates[0]!.label} ({dryData.candidates[0]!.providerId}/{dryData.candidates[0]!.model})
                  </div>
                  {dryData.candidates.length > 1 && (
                    <div className="mt-1 text-[11px] text-emerald-200/70">
                      + {dryData.candidates.length - 1} backup account(s) standing by
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-amber-200">
                  No connected accounts match this combo yet. Connect <strong>WorkBuddy</strong> or <strong>Inferway</strong> in the Providers tab first, then click Save Combo & Simulate again.
                </div>
              )}

              {dryData.skipped.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[11px] font-medium text-zinc-400">Skipped Accounts</div>
                  {dryData.skipped.map((s, i) => (
                    <div key={i} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-amber-300">
                      {s.providerId}/{s.model} — {s.reason}
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => setShowRawDry((v) => !v)}
                className="text-[11px] text-zinc-500 underline hover:text-zinc-300"
              >
                {showRawDry ? 'Hide raw JSON' : 'Show raw JSON'}
              </button>
              {showRawDry && (
                <pre className="max-h-48 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[10px] text-zinc-400">
                  {JSON.stringify(dryData, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
