import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { Command } from 'cmdk';
import { toast } from 'sonner';
import {
  Activity,
  ChevronDown,
  Cpu,
  Gauge,
  GitBranch,
  KeyRound,
  Layers,
  LayoutDashboard,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import {
  apiFetch,
  formatCompact,
  useLiveEvents,
  type OverviewData,
  type ProviderItem,
} from './lib/api';
import { QuotaRing, SpotlightKpiCard } from './components/MotionWidgets';
import { TrafficRiver } from './components/TrafficRiver';
import { RouteFlowBuilder } from './components/RouteFlowBuilder';
import { TranslatorWorkbench } from './components/TranslatorWorkbench';
import { SettingsView } from './components/SettingsView';
import { ProviderCard } from './components/ProviderCard';
import { ConnectedAccountCard } from './components/ConnectedAccountCard';
import { ThemeToggle, useTheme } from './components/ThemeToggle';

type NavTab = 'overview' | 'providers' | 'combos' | 'endpoints' | 'budgets' | 'translator' | 'playground' | 'settings';

const NAV_GROUPS: Array<{
  section: string;
  items: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard; desc: string }>;
}> = [
  {
    section: 'Command',
    items: [
      { id: 'overview', label: 'Overview', icon: LayoutDashboard, desc: 'Live traffic & quotas' },
      { id: 'providers', label: 'Providers & Plugins', icon: Cpu, desc: '100+ modules & accounts' },
      { id: 'combos', label: 'Routes & Combos', icon: GitBranch, desc: 'Fallback playlists' },
    ],
  },
  {
    section: 'APIs & Guards',
    items: [
      { id: 'endpoints', label: 'Endpoints & Keys', icon: KeyRound, desc: 'Custom APIs & snippets' },
      { id: 'budgets', label: 'Token Limits', icon: Gauge, desc: 'Hard & soft budgets' },
    ],
  },
  {
    section: 'Workbench',
    items: [
      { id: 'translator', label: 'Translator IR', icon: Layers, desc: 'Format debugger' },
      { id: 'playground', label: 'Playground', icon: Terminal, desc: 'Test live streams' },
      { id: 'settings', label: 'Settings & Ops', icon: Settings, desc: 'RBAC, alerts & MCP' },
    ],
  },
];

const NAV_ITEMS = NAV_GROUPS.flatMap((g) => g.items);

export default function App() {
  const qc = useQueryClient();
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const [tab, setTab] = useState<NavTab>('overview');
  const [paused, setPaused] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);

  const { pulseCount, lastFailover } = useLiveEvents(paused);

  // ⌘K / Ctrl+K shortcut (instant, zero animation)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      } else if (e.key === 'Escape') {
        setCmdOpen(false);
        setSelectedLogId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const overviewQ = useQuery({
    queryKey: ['overview'],
    queryFn: () => apiFetch<OverviewData>('/api/admin/overview'),
    refetchInterval: paused ? false : 4000,
  });

  const providersQ = useQuery({
    queryKey: ['providers'],
    queryFn: () => apiFetch<{ providers: ProviderItem[]; errors: Array<{ file: string; error: string }> }>('/api/admin/providers'),
  });

  const combosQ = useQuery({
    queryKey: ['combos'],
    queryFn: () => apiFetch<{ combos: Array<{ id: string; name: string; strategy: string; continuationMode: string; steps: Array<{ id: string; target: string }> }> }>('/api/admin/combos'),
  });

  const endpointsQ = useQuery({
    queryKey: ['endpoints'],
    queryFn: () => apiFetch<{ endpoints: Array<{ id: string; slug: string; name: string; defaultModel: string; middleware: { rtk: boolean; caveman: string; ponytail: string } }> }>('/api/admin/endpoints'),
  });

  const keysQ = useQuery({
    queryKey: ['keys'],
    queryFn: () => apiFetch<{ keys: Array<{ id: string; label: string; keyPrefix: string; endpointId: string | null }> }>('/api/admin/keys'),
  });

  const ov = overviewQ.data;
  const selectedLog = useMemo(
    () => ov?.recentLogs.find((l) => l.id === selectedLogId) ?? null,
    [ov, selectedLogId]
  );

  const totalTokens = (ov?.stats.inputTokens ?? 0) + (ov?.stats.outputTokens ?? 0);
  const successRate =
    ov && ov.stats.requests > 0
      ? (((ov.stats.requests - ov.stats.errors) / ov.stats.requests) * 100).toFixed(1)
      : '100.0';
  const savedUsd = ov ? Math.max(0, ov.stats.estimatedListUsd - ov.stats.costUsd) : 0;

  return (
    <div className="flex min-h-screen text-zinc-100">
      {/* Redesigned Obsidian Glass Main Menu Sidebar */}
      <aside className="relative sticky top-0 flex h-screen w-68 shrink-0 flex-col overflow-hidden border-r border-zinc-800/80 bg-gradient-to-b from-zinc-950 via-[#0b0b0f] to-zinc-950 px-3.5 py-4">
        {/* Subtle top crimson atmospheric glow */}
        <div className="pointer-events-none absolute -left-10 -top-12 h-40 w-44 rounded-full bg-red-500/15 blur-3xl" />

        {/* Brand Header */}
        <div className="relative z-10 mb-5 flex items-center justify-between rounded-2xl border border-zinc-800/80 bg-zinc-900/55 px-3 py-2.5 shadow-inner">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-red-500/25 to-red-600/10 text-red-400 ring-1 ring-red-500/45 shadow-[0_0_18px_rgba(239,68,68,0.28)]">
              <Zap className="h-4.5 w-4.5" />
            </div>
            <div>
              <div className="text-[15px] font-bold tracking-tight text-zinc-50">Omni-RedRouter</div>
              <div className="flex items-center gap-1.5 font-mono text-[10px] text-zinc-400">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_#10b981]" />
                <span>v0.1 · online</span>
              </div>
            </div>
          </div>
        </div>

        {/* Grouped Animated Navigation */}
        <nav className="relative z-10 flex flex-1 flex-col gap-4 overflow-y-auto pr-0.5">
          {NAV_GROUPS.map((group) => (
            <div key={group.section} className="space-y-1">
              <div className="px-2.5 pb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-zinc-500">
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
                    onClick={() => setTab(item.id)}
                    className={`omni-press group relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors ${
                      active ? 'text-white' : 'text-zinc-400 hover:bg-zinc-900/70 hover:text-zinc-100'
                    }`}
                  >
                    {active && (
                      <motion.div
                        layoutId="sidebar-active-pill"
                        transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
                        className="absolute inset-0 rounded-xl border border-red-500/40 bg-gradient-to-r from-red-500/20 via-red-500/10 to-transparent shadow-[0_6px_20px_-8px_rgba(239,68,68,0.45)]"
                      />
                    )}

                    <span
                      className={`relative z-10 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                        active
                          ? 'border-red-500/40 bg-red-500/20 text-red-300'
                          : 'border-zinc-800/80 bg-zinc-900/80 text-zinc-400 group-hover:border-zinc-700 group-hover:text-zinc-200'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </span>

                    <div className="relative z-10 min-w-0 flex-1">
                      <div className="truncate text-[13.5px] font-medium leading-tight">{item.label}</div>
                      <div className={`truncate text-[10.5px] leading-tight ${active ? 'text-red-200/70' : 'text-zinc-500'}`}>
                        {item.desc}
                      </div>
                    </div>

                    {badge && (
                      <span
                        className={`relative z-10 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                          active ? 'bg-red-500/30 text-red-100' : 'bg-zinc-800/90 text-zinc-400'
                        }`}
                      >
                        {badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {/* System Telemetry Footer */}
        <div className="relative z-10 mt-3 rounded-2xl border border-zinc-800/85 bg-zinc-900/60 p-3 text-xs text-zinc-400">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-medium text-zinc-300">
              <Server className="h-3.5 w-3.5 text-emerald-400" /> Server RAM
            </span>
            <span className="tabular-nums font-mono font-semibold text-zinc-100">{ov?.system.memoryRssMb ?? '—'} MB</span>
          </div>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-500 to-red-500 transition-all duration-500"
              style={{ width: `${Math.min(100, Math.round(((ov?.system.memoryRssMb ?? 64) / 256) * 100))}%` }}
            />
          </div>
          <div className="mt-2 flex items-center justify-between text-[11px] text-zinc-500">
            <span>{ov?.system.providersCount ?? 0} providers loaded</span>
            <span className="font-mono text-zinc-400">⌘K</span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Translucent Top Bar */}
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-zinc-800/70 bg-zinc-950/75 px-6 py-3.5 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <h1 className="text-base font-semibold tracking-tight text-zinc-100">
              {NAV_ITEMS.find((n) => n.id === tab)?.label}
            </h1>
            {lastFailover && (
              <motion.div
                layoutId="failover-pill"
                className="flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/10 px-2.5 py-0.5 text-[11px] text-red-300"
              >
                <ShieldAlert className="h-3 w-3" />
                <span>
                  Failover: {lastFailover.fromProviderId} → {lastFailover.toProviderId} ({lastFailover.reason})
                </span>
              </motion.div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <ThemeToggle mode={themeMode} onChange={setThemeMode} />
            <button
              onClick={() => setPaused((p) => !p)}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700"
            >
              {paused ? <Play className="h-3.5 w-3.5 text-emerald-400" /> : <Pause className="h-3.5 w-3.5 text-amber-400" />}
              {paused ? 'Resume' : 'Live'}
            </button>
            <button
              onClick={() => setCmdOpen(true)}
              className="omni-press inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
            >
              <Search className="h-3.5 w-3.5" />
              <span>Jump...</span>
              <kbd className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">⌘K</kbd>
            </button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-6">
          {tab === 'overview' && (
            <div className="space-y-4">
              {/* Row 1: One-Glance Spotlight KPI Strip */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <SpotlightKpiCard
                  title="Tokens (24h)"
                  value={formatCompact(totalTokens)}
                  sub={`${ov?.stats.requests ?? 0} reqs · RTK saved ${formatCompact(ov?.stats.savedTokens ?? 0)}`}
                  accent="text-zinc-100"
                  sparkColor="#ef4444"
                  sparkPoints={[14, 22, 19, 32, 29, 44, 38, 55]}
                />
                <SpotlightKpiCard
                  title="Est. Saved"
                  value={`$${savedUsd.toFixed(2)}`}
                  sub={`Actual: $${(ov?.stats.costUsd ?? 0).toFixed(2)} · Free/Sub routing`}
                  accent="text-emerald-400"
                  sparkColor="#10b981"
                  sparkPoints={[10, 15, 20, 24, 32, 36, 48, 60]}
                />
                <SpotlightKpiCard
                  title="Avg TTFT · Success"
                  value={`${ov?.stats.avgTtftMs ?? 0}ms`}
                  sub={`${successRate}% success · ${ov?.openBreakers.length ?? 0} open breakers`}
                  accent="text-sky-400"
                  sparkColor="#38bdf8"
                  sparkPoints={[42, 38, 35, 33, 30, 28, 29, 25]}
                />
                <SpotlightKpiCard
                  title="Seamless Failovers"
                  value={String(ov?.stats.failovers ?? 0)}
                  sub="Zero dropped tasks · L0/L1/L2 active"
                  accent="text-red-400"
                  sparkColor="#f59e0b"
                  sparkPoints={[4, 8, 5, 12, 9, 14, 11, 18]}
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

                <div className="rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/80 to-zinc-950/90 p-4 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.75)] lg:col-span-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Account Quota Rings</h3>
                    <button
                      onClick={() => setTab('providers')}
                      className="text-xs font-medium text-red-400 hover:text-red-300"
                    >
                      + Add Account
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
                    {(ov?.connections ?? []).length === 0 ? (
                      <div className="rounded-lg border border-dashed border-zinc-800 p-4 text-center text-xs text-zinc-500">
                        No accounts yet. Add <strong>WorkBuddy</strong> or <strong>Inferway</strong> in Providers to start routing.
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
                          status={c.status}
                        />
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Row 3: Live Request Stream + Budgets */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
                <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4 lg:col-span-7">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      <Activity className="h-3.5 w-3.5 text-red-400" /> Live Request Feed
                    </h3>
                    <span className="text-[11px] text-zinc-500">Click any row for Attempt Waterfall</span>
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

                <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4 lg:col-span-5">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Hard Token Limits & Health</h3>
                    <button onClick={() => setTab('budgets')} className="text-xs text-red-400 hover:text-red-300">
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
                        return (
                          <div key={b.id} className="space-y-1">
                            <div className="flex justify-between text-xs">
                              <span className="font-mono text-zinc-200">
                                {b.scopeKind}:{b.scopeId}
                              </span>
                              <span className="tabular-nums text-zinc-400">
                                {pct}% ({b.mode})
                              </span>
                            </div>
                            <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                              <div
                                className={`h-full rounded-full ${pct >= 85 ? 'bg-amber-400' : 'bg-red-500'}`}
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
              onRefresh={() => void qc.invalidateQueries({ queryKey: ['combos'] })}
            />
          )}

          {tab === 'endpoints' && (
            <EndpointsView
              endpoints={endpointsQ.data?.endpoints ?? []}
              keys={keysQ.data?.keys ?? []}
              onRefresh={() => {
                void qc.invalidateQueries({ queryKey: ['endpoints'] });
                void qc.invalidateQueries({ queryKey: ['keys'] });
              }}
            />
          )}

          {tab === 'budgets' && (
            <BudgetsView
              budgets={ov?.budgets ?? []}
              connections={ov?.connections ?? []}
              onRefresh={() => void qc.invalidateQueries({ queryKey: ['overview'] })}
            />
          )}

          {tab === 'translator' && <TranslatorWorkbench />}

          {tab === 'playground' && <PlaygroundView combos={combosQ.data?.combos ?? []} />}

          {tab === 'settings' && <SettingsView />}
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
                <button
                  onClick={() => setSelectedLogId(null)}
                  className="rounded-lg border border-zinc-800 px-2 py-1 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  Close
                </button>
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
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 pt-24"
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
                    <Sparkles className="h-4 w-4 text-red-400" />
                    Theme: Switch to {m}
                  </Command.Item>
                ))}
              </Command.List>
            </Command>
          </div>
        </div>
      )}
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
  const [tierFilter, setTierFilter] = useState<'all' | 'connected' | 'free' | 'cheap' | 'subscription' | 'cloud' | 'custom'>('all');
  const [accountsCollapsed, setAccountsCollapsed] = useState(false);
  const [groupAccounts, setGroupAccounts] = useState(false);
  const [testAllTick, setTestAllTick] = useState(0);
  const [addingProvider, setAddingProvider] = useState<ProviderItem | null>(null);
  const [yamlModal, setYamlModal] = useState(false);
  const [yamlText, setYamlText] = useState(
    `id: my-custom-ai\nname: My Custom AI\nextends: openai-compatible\nbaseUrl: https://api.example.com/v1\ntier: cheap\nmodels:\n  - id: my-model-1\n    contextWindow: 128000`
  );
  const [label, setLabel] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});

  const filterCounts = useMemo(() => {
    const counts = {
      all: providers.length,
      connected: 0,
      free: 0,
      cheap: 0,
      subscription: 0,
      cloud: 0,
      custom: 0,
    };
    for (const p of providers) {
      if (p.accountsCount > 0) counts.connected += 1;
      const t = p.manifest.tier.toLowerCase();
      if (t === 'free') counts.free += 1;
      else if (t === 'cheap') counts.cheap += 1;
      else if (t === 'subscription') counts.subscription += 1;
      else if (t === 'cloud') counts.cloud += 1;
      if (p.source !== 'builtin') counts.custom += 1;
    }
    return counts;
  }, [providers]);

  const sorted = useMemo(() => {
    const q = search.trim().toLowerCase();
    const priorityIds = ['workbuddy', 'inferway', 'anthropic', 'openai', 'glm', 'minimax', 'kimi', 'kiro', 'opencode'];
    return providers
      .filter((p) => {
        if (q && !p.manifest.name.toLowerCase().includes(q) && !p.manifest.id.toLowerCase().includes(q)) {
          return false;
        }
        const t = p.manifest.tier.toLowerCase();
        if (tierFilter === 'connected') return p.accountsCount > 0;
        if (tierFilter === 'free') return t === 'free';
        if (tierFilter === 'cheap') return t === 'cheap';
        if (tierFilter === 'subscription') return t === 'subscription';
        if (tierFilter === 'cloud') return t === 'cloud';
        if (tierFilter === 'custom') return p.source !== 'builtin';
        return true;
      })
      .sort((a, b) => {
        // Keep connected providers slightly elevated when browsing all without search
        if (tierFilter === 'all' && !q && (a.accountsCount > 0) !== (b.accountsCount > 0)) {
          return a.accountsCount > 0 ? -1 : 1;
        }
        const ia = priorityIds.indexOf(a.manifest.id);
        const ib = priorityIds.indexOf(b.manifest.id);
        if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        return a.manifest.name.localeCompare(b.manifest.name);
      });
  }, [providers, search, tierFilter]);

  const connectionHealthSummary = useMemo(() => {
    let healthy = 0;
    let degraded = 0;
    const providerIds = new Set<string>();
    for (const c of connections) {
      providerIds.add(c.providerId);
      if (c.lastError || !c.enabled || c.status.toLowerCase() !== 'healthy') degraded += 1;
      else healthy += 1;
    }
    return { healthy, degraded, providerCount: providerIds.size };
  }, [connections]);

  const groupedConnections = useMemo(() => {
    const map = new Map<string, OverviewData['connections']>();
    for (const c of connections) {
      const list = map.get(c.providerId) ?? [];
      list.push(c);
      map.set(c.providerId, list);
    }
    return Array.from(map.entries());
  }, [connections]);

  const providerNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of providers) m.set(p.manifest.id, p.manifest.name);
    return m;
  }, [providers]);

  const handleSaveAccount = async () => {
    if (!addingProvider) return;
    try {
      await apiFetch('/api/admin/connections', {
        method: 'POST',
        body: JSON.stringify({
          providerId: addingProvider.manifest.id,
          label: label || `${addingProvider.manifest.name} #${addingProvider.accountsCount + 1}`,
          credential: fields,
        }),
      });
      toast.success(`Added ${addingProvider.manifest.name} account`);
      setAddingProvider(null);
      setLabel('');
      setFields({});
      onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save');
    }
  };

  const handleInstallYaml = async () => {
    try {
      const res = await apiFetch<{ ok: boolean; name: string }>('/api/admin/plugins/yaml', {
        method: 'POST',
        body: JSON.stringify({ yaml: yamlText }),
      });
      toast.success(`Hot-loaded plugin: ${res.name}`);
      setYamlModal(false);
      onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Invalid YAML');
    }
  };

  return (
    <div className="space-y-5">
      {/* Command Bar + Tier Filters */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-md">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search 100+ built-in & plugin providers (WorkBuddy, Inferway, GLM...)"
              className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 py-2.5 pr-9 pl-10 text-sm outline-none transition-colors focus:border-red-500/60"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 rounded-md p-1 text-zinc-500 hover:text-zinc-200"
                title="Clear search"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={async () => {
                await apiFetch('/api/admin/plugins/reload', { method: 'POST' });
                toast.success('Reloaded plugins/ directory');
                onRefresh();
              }}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-200 hover:border-zinc-700"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Reload Plugins
            </button>
            <button
              type="button"
              onClick={() => setYamlModal(true)}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white shadow-[0_6px_20px_-6px_rgba(220,38,38,0.7)] hover:bg-red-500"
            >
              <Plus className="h-3.5 w-3.5" /> Add Custom YAML Provider
            </button>
          </div>
        </div>

        {/* Tier & Status Filter Pills */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: 'All' },
                { id: 'connected', label: 'Connected' },
                { id: 'free', label: 'Free' },
                { id: 'cheap', label: 'Cheap' },
                { id: 'subscription', label: 'Subscription' },
                { id: 'cloud', label: 'Cloud' },
                { id: 'custom', label: 'Custom' },
              ] as const
            ).map((f) => {
              const count = filterCounts[f.id];
              const active = tierFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setTierFilter(f.id)}
                  className={`omni-press inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-all duration-200 ${
                    active
                      ? 'border-red-500/60 bg-red-500/15 text-red-200 shadow-[0_0_16px_-4px_rgba(239,68,68,0.45)]'
                      : 'border-zinc-800/90 bg-zinc-900/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <span>{f.label}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.2 font-mono text-[10px] ${
                      active ? 'bg-red-500/25 text-red-100' : 'bg-zinc-800/90 text-zinc-500'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
          <span className="font-mono text-[11px] text-zinc-500">
            Showing {sorted.length} of {providers.length} providers
          </span>
        </div>
      </div>

      {/* Connected Accounts Deck */}
      {connections.length > 0 && (
        <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => setAccountsCollapsed((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-300 hover:text-zinc-100"
              >
                <ChevronDown
                  className={`h-3.5 w-3.5 text-zinc-400 transition-transform duration-200 ${
                    accountsCollapsed ? '-rotate-90' : ''
                  }`}
                />
                Connected Accounts ({connections.length})
              </button>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                {connectionHealthSummary.healthy > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    {connectionHealthSummary.healthy} healthy
                  </span>
                )}
                {connectionHealthSummary.degraded > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-orange-400/40 bg-orange-500/15 px-2 py-0.5 text-orange-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-orange-400" />
                    {connectionHealthSummary.degraded} degraded
                  </span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {connectionHealthSummary.providerCount > 1 && !accountsCollapsed && (
                <button
                  type="button"
                  onClick={() => setGroupAccounts((v) => !v)}
                  className={`omni-press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    groupAccounts
                      ? 'border-red-500/45 bg-red-500/15 text-red-200'
                      : 'border-zinc-800 bg-zinc-950/70 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                  }`}
                >
                  <Layers className="h-3 w-3" />
                  {groupAccounts ? 'Grouped' : 'Group'}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (accountsCollapsed) setAccountsCollapsed(false);
                  setTestAllTick((t) => t + 1);
                }}
                className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 transition-colors hover:border-emerald-400/60 hover:bg-emerald-500/20"
              >
                <Zap className="h-3 w-3 text-emerald-300" />
                Test All
              </button>
            </div>
          </div>

          <AnimatePresence initial={false}>
            {!accountsCollapsed && (
              <motion.div
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: 'auto', opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
                className="overflow-hidden"
              >
                {groupAccounts && connectionHealthSummary.providerCount > 1 ? (
                  <div className="mt-3.5 space-y-3.5">
                    {groupedConnections.map(([pid, list], gIdx) => (
                      <div key={pid} className="space-y-2">
                        <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400">
                          <span className="font-semibold text-zinc-200">{providerNameById.get(pid) ?? pid}</span>
                          <span className="text-zinc-600">·</span>
                          <span>{list.length} {list.length === 1 ? 'account' : 'accounts'}</span>
                        </div>
                        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                          {list.map((c, idx) => (
                            <ConnectedAccountCard
                              key={c.id}
                              connection={c}
                              onRefresh={onRefresh}
                              testTrigger={testAllTick}
                              testDelayMs={(gIdx * 3 + idx) * 140}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
                    {connections.map((c, idx) => (
                      <ConnectedAccountCard
                        key={c.id}
                        connection={c}
                        onRefresh={onRefresh}
                        testTrigger={testAllTick}
                        testDelayMs={idx * 140}
                      />
                    ))}
                  </div>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      )}

      {/* Provider Store Grid with Signature Animated Emblems & Unique Per-Provider Glow */}
      {sorted.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-zinc-800 bg-zinc-900/35 py-12 text-center">
          <p className="text-sm font-medium text-zinc-300">No providers match your current filter</p>
          <p className="mt-1 text-xs text-zinc-500">Try clearing the search query or switching back to All providers.</p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setTierFilter('all');
            }}
            className="omni-press mt-4 rounded-lg border border-zinc-700 bg-zinc-800/90 px-3.5 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-600"
          >
            Reset Filters
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sorted.map((p, idx) => (
            <ProviderCard
              key={p.manifest.id}
              provider={p}
              index={idx}
              onConnect={() => {
                const defaults: Record<string, string> = {};
                for (const f of p.manifest.authFields) {
                  if (f.default != null) defaults[f.name] = String(f.default);
                }
                setFields(defaults);
                setLabel(`${p.manifest.name} #${p.accountsCount + 1}`);
                setAddingProvider(p);
              }}
            />
          ))}
        </div>
      )}

      {/* Add Account Modal (Auto-Generated from Provider Schema) */}
      {addingProvider && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-950 p-5">
            <h3 className="text-sm font-semibold text-zinc-100">Connect {addingProvider.manifest.name}</h3>
            <p className="mt-0.5 text-xs text-zinc-400">Credentials are encrypted with AES-256-GCM at rest.</p>
            <div className="mt-4 space-y-3">
              <div>
                <label className="text-[11px] text-zinc-400">Account Label</label>
                <input
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs outline-none focus:border-red-500"
                />
              </div>
              {addingProvider.manifest.authFields.map((f) => (
                <div key={f.name}>
                  <label className="text-[11px] text-zinc-400">{f.label}</label>
                  {f.type === 'select' && f.options ? (
                    <select
                      value={fields[f.name] ?? String(f.default ?? '')}
                      onChange={(e) => setFields((prev) => ({ ...prev, [f.name]: e.target.value }))}
                      className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs outline-none"
                    >
                      {f.options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type={f.type === 'secret' ? 'password' : 'text'}
                      placeholder={f.placeholder}
                      value={fields[f.name] ?? ''}
                      onChange={(e) => setFields((prev) => ({ ...prev, [f.name]: e.target.value }))}
                      className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs outline-none focus:border-red-500"
                    />
                  )}
                </div>
              ))}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setAddingProvider(null)} className="rounded-lg px-3 py-1.5 text-xs text-zinc-400">
                Cancel
              </button>
              <button
                onClick={handleSaveAccount}
                className="omni-press rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500"
              >
                Save Account
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Custom YAML Plugin Modal */}
      {yamlModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-lg rounded-xl border border-zinc-800 bg-zinc-950 p-5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-zinc-100">
              <Sparkles className="h-4 w-4 text-red-400" /> Add Modular YAML Provider (Hot-Loaded)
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
  const quickModels = selectedProviderObj?.staticModels ?? [];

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
                  const first = found?.staticModels[0]?.id ?? '';
                  setPickModel(first.startsWith(`${id}/`) ? first.slice(id.length + 1) : first);
                }}
                className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs outline-none"
              >
                {providers.map((p) => (
                  <option key={p.manifest.id} value={p.manifest.id}>
                    {p.manifest.name}
                  </option>
                ))}
              </select>
              <input
                list="omni-model-suggestions"
                value={pickModel}
                onChange={(e) => setPickModel(e.target.value)}
                placeholder="model id (e.g. glm-5)"
                className="min-w-[160px] flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs outline-none"
              />
              <datalist id="omni-model-suggestions">
                {quickModels.map((m) => (
                  <option key={m.id} value={m.id.startsWith(`${pickProvider}/`) ? m.id.slice(pickProvider.length + 1) : m.id} />
                ))}
              </datalist>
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
              await apiFetch('/api/admin/combos', {
                method: 'POST',
                body: JSON.stringify({ name, strategy, continuationMode: 'full', steps }),
              });
              toast.success(`Saved combo/${name}`);
              onRefresh();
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
            <input
              value={dryModel}
              onChange={(e) => setDryModel(e.target.value)}
              className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none"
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

function EndpointsView({
  endpoints,
  keys,
  onRefresh,
}: {
  endpoints: Array<{ id: string; slug: string; name: string; defaultModel: string; middleware: { rtk: boolean; caveman: string; ponytail: string } }>;
  keys: Array<{ id: string; label: string; keyPrefix: string; endpointId: string | null }>;
  onRefresh: () => void;
}) {
  const [slug, setSlug] = useState('coding');
  const [defaultModel, setDefaultModel] = useState('combo/coding-max');
  const [keyLabel, setKeyLabel] = useState('My Coding Tool');
  const [newRawKey, setNewRawKey] = useState<string | null>(null);
  const [snippets, setSnippets] = useState<Record<string, unknown> | null>(null);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Create Custom Endpoint</h3>
        <div className="grid grid-cols-2 gap-2">
          <input
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="slug (e.g. coding)"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none"
          />
          <input
            value={defaultModel}
            onChange={(e) => setDefaultModel(e.target.value)}
            placeholder="default model/combo"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none"
          />
        </div>
        <button
          onClick={async () => {
            await apiFetch('/api/admin/endpoints', {
              method: 'POST',
              body: JSON.stringify({ slug, name: `Endpoint ${slug}`, defaultModel }),
            });
            toast.success(`Endpoint /e/${slug}/v1 ready`);
            onRefresh();
          }}
          className="omni-press rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
        >
          Save Endpoint
        </button>

        <div className="space-y-2 pt-2">
          {endpoints.map((ep) => (
            <div key={ep.id} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 p-2.5 text-xs">
              <div>
                <div className="font-mono font-semibold text-zinc-100">/e/{ep.slug}/v1</div>
                <div className="text-[11px] text-zinc-500">
                  default: {ep.defaultModel || 'none'} · RTK: {ep.middleware.rtk ? 'ON' : 'OFF'}
                </div>
              </div>
              <button
                onClick={async () => {
                  const s = await apiFetch<Record<string, unknown>>(`/api/admin/endpoints/${ep.slug}/snippets`);
                  setSnippets(s);
                }}
                className="rounded border border-zinc-700 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
              >
                Snippets
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">API Keys & Tool Setup Snippets</h3>
        <div className="flex gap-2">
          <input
            value={keyLabel}
            onChange={(e) => setKeyLabel(e.target.value)}
            className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs outline-none"
          />
          <button
            onClick={async () => {
              const res = await apiFetch<{ rawKey: string }>('/api/admin/keys', {
                method: 'POST',
                body: JSON.stringify({ label: keyLabel }),
              });
              setNewRawKey(res.rawKey);
              toast.success('API key generated (copy now — shown once)');
              onRefresh();
            }}
            className="omni-press rounded-lg bg-red-600 px-3 py-2 text-xs font-medium text-white hover:bg-red-500"
          >
            Generate Key
          </button>
        </div>

        {newRawKey && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 font-mono text-xs text-emerald-200">
            New Key (shown once): <span className="select-all font-bold">{newRawKey}</span>
          </div>
        )}

        <div className="space-y-1.5">
          {keys.map((k) => (
            <div key={k.id} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
              <span>
                {k.label} <code className="ml-2 font-mono text-zinc-500">{k.keyPrefix}•••</code>
              </span>
              <button
                onClick={async () => {
                  await apiFetch(`/api/admin/keys/${k.id}`, { method: 'DELETE' });
                  onRefresh();
                }}
                className="text-zinc-500 hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>

        {snippets && (
          <pre className="max-h-72 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
            {JSON.stringify(snippets, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}

function BudgetsView({
  budgets,
  connections,
  onRefresh,
}: {
  budgets: OverviewData['budgets'];
  connections: OverviewData['connections'];
  onRefresh: () => void;
}) {
  const [scopeKind, setScopeKind] = useState<'account' | 'global'>('account');
  const [scopeId, setScopeId] = useState(connections[0]?.id ?? '*');
  const [limit, setLimit] = useState('1000000');

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">Add Hard Token Limit</h3>
        <div className="flex flex-wrap gap-2">
          <select
            value={scopeKind}
            onChange={(e) => setScopeKind(e.target.value as 'account' | 'global')}
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
          >
            <option value="account">Account</option>
            <option value="global">Global</option>
          </select>
          <input
            value={scopeKind === 'global' ? '*' : scopeId}
            onChange={(e) => setScopeId(e.target.value)}
            placeholder="Connection ID or *"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs"
          />
          <input
            type="number"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            placeholder="Daily token limit"
            className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs"
          />
          <button
            onClick={async () => {
              await apiFetch('/api/admin/budgets', {
                method: 'POST',
                body: JSON.stringify({
                  scopeKind,
                  scopeId: scopeKind === 'global' ? '*' : scopeId,
                  mode: 'hard',
                  drainAt: 0.85,
                  windows: [
                    { id: 'daily-hard', kind: 'calendar', unit: 'tokens', limit: Number(limit), calendarPeriod: 'day', resetTimeUtc: '00:00' },
                  ],
                }),
              });
              toast.success('Hard token limit saved');
              onRefresh();
            }}
            className="omni-press rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500"
          >
            Save Hard Limit
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {budgets.map((b) => (
          <div key={b.id} className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-mono font-semibold text-zinc-100">
                {b.scopeKind}:{b.scopeId}
              </span>
              <button
                onClick={async () => {
                  await apiFetch(`/api/admin/budgets/${b.id}`, { method: 'DELETE' });
                  onRefresh();
                }}
                className="text-zinc-500 hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="mt-2 space-y-1 text-zinc-400">
              {b.windows.map((w) => (
                <div key={w.id} className="flex justify-between font-mono text-[11px]">
                  <span>
                    {w.id} ({w.kind})
                  </span>
                  <span>
                    {formatCompact(w.limit)} {w.unit}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function PlaygroundView({ combos }: { combos: Array<{ name: string }> }) {
  const [model, setModel] = useState(combos[0] ? `combo/${combos[0].name}` : 'inferway/inferway/qwen4-35b-a3b-uncensored');
  const [prompt, setPrompt] = useState('Write a 3-line TypeScript function to debounce a callback.');
  const [output, setOutput] = useState('');
  const [loading, setLoading] = useState(false);

  const send = async () => {
    setLoading(true);
    setOutput('');
    try {
      const res = await fetch('/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: prompt }] }),
      });
      if (!res.ok || !res.body) {
        setOutput(await res.text());
        return;
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const l of lines) {
          if (!l.startsWith('data:')) continue;
          const d = l.slice(5).trim();
          if (d === '[DONE]') continue;
          try {
            const j = JSON.parse(d) as { choices?: Array<{ delta?: { content?: string } }>; error?: { message?: string } };
            if (j.error?.message) setOutput((o) => o + `\n[Error: ${j.error!.message}]`);
            const c = j.choices?.[0]?.delta?.content;
            if (c) setOutput((o) => o + c);
          } catch {
            // ignore
          }
        }
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
      <div className="flex gap-2">
        <input
          value={model}
          onChange={(e) => setModel(e.target.value)}
          className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs outline-none"
        />
        <button
          disabled={loading}
          onClick={send}
          className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" /> {loading ? 'Streaming...' : 'Send'}
        </button>
      </div>
      <textarea
        rows={3}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs outline-none"
      />
      <pre className="min-h-48 whitespace-pre-wrap rounded-lg border border-zinc-800 bg-zinc-950 p-4 font-mono text-xs text-zinc-200">
        {output || '// Streamed response will appear here...'}
      </pre>
    </div>
  );
}
