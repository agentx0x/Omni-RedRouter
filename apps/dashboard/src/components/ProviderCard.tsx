import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ChevronRight, ExternalLink, Globe, KeyRound, Layers, Loader2, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import type { OverviewData, ProviderItem } from '../lib/api';
import { ProviderEmblem } from './ProviderEmblem';

type ConnectionItem = OverviewData['connections'][number];

const VIBRANT_PALETTE = [
  '#3b82f6',
  '#10b981',
  '#f97316',
  '#a855f7',
  '#ec4899',
  '#06b6d4',
  '#f43f5e',
  '#eab308',
  '#6366f1',
  '#14b8a6',
  '#84cc16',
  '#0ea5e9',
];

export function resolveVibrantColor(provider: ProviderItem, index: number): string {
  const c = provider.manifest.color?.trim().toLowerCase();
  if (!c || c === '#000000' || c === '#18181b' || c === '#71717a' || c === '#a1a1aa' || c === '#6e7681' || c === '#e4e4e7') {
    return VIBRANT_PALETTE[index % VIBRANT_PALETTE.length]!;
  }
  return provider.manifest.color!;
}

export function getTierBadgeClasses(tier: string): string {
  const t = tier.toLowerCase();
  if (t === 'free') return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
  if (t === 'cheap') return 'border-sky-500/35 bg-sky-500/10 text-sky-300';
  if (t === 'subscription') return 'border-indigo-500/35 bg-indigo-500/10 text-indigo-300';
  if (t === 'local') return 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300';
  return 'border-zinc-700 bg-zinc-800/70 text-zinc-300';
}

function getAuthLabel(provider: ProviderItem): string {
  if (provider.hasOAuth || provider.manifest.authModes.includes('oauth')) return 'OAuth';
  if (provider.manifest.authModes.includes('none') || provider.manifest.authFields.length === 0) return 'No auth';
  return 'API key';
}

function getCleanDescription(provider: ProviderItem): string | null {
  const desc = provider.manifest.description?.trim();
  if (!desc) return null;
  if (/^modular\s+\w+\s+provider\s*\([^)]+\)$/i.test(desc)) return null;
  return desc;
}

export function resolveProviderWebsite(provider: ProviderItem): { url: string; host: string } | null {
  const explicit = provider.manifest.website?.trim() || provider.manifest.signupUrl?.trim();
  if (explicit) {
    try {
      const parsed = new URL(explicit);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { url: parsed.toString(), host: parsed.hostname.replace(/^www\./, '') };
      }
    } catch {
      // fall through
    }
  }

  const baseUrlField = provider.manifest.authFields.find((f) => f.name === 'baseUrl');
  const rawBase = typeof baseUrlField?.default === 'string' ? baseUrlField.default.trim() : '';
  if (!rawBase || rawBase.includes('YOUR_') || rawBase.includes('ACCOUNT_ID') || rawBase.includes('PROJECT')) {
    return null;
  }
  try {
    const parsed = new URL(rawBase);
    const host = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local')
    ) {
      return null;
    }
    const cleanHost = host.replace(
      /^(api2|api|llm|router|gateway|server|inference-api|integrate\.api|dashscope-intl|dashscope)\./,
      ''
    );
    return { url: `https://${cleanHost}`, host: cleanHost.replace(/^www\./, '') };
  } catch {
    return null;
  }
}

export function classifyConnection(c: ConnectionItem): 'healthy' | 'degraded' | 'paused' {
  if (!c.enabled) return 'paused';
  if (c.lastError || c.status.toLowerCase() !== 'healthy') return 'degraded';
  return 'healthy';
}

export function ProviderCard({
  provider,
  index,
  connections,
  isSelected = false,
  isTesting = false,
  flashSignal = 0,
  flashTone = 'emerald',
  onManage,
  onQuickAdd,
}: {
  provider: ProviderItem;
  index: number;
  connections: ConnectionItem[];
  isSelected?: boolean;
  isTesting?: boolean;
  flashSignal?: number;
  flashTone?: 'emerald' | 'orange';
  onManage: () => void;
  onQuickAdd: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [activeFlash, setActiveFlash] = useState<{ key: number; tone: 'emerald' | 'orange' } | null>(null);
  const prevCountRef = useRef(connections.length);
  const prevSignalRef = useRef(flashSignal);

  // Trigger a luminous light-sweep flash when an account is added or a test finishes
  useEffect(() => {
    const countIncreased = connections.length > prevCountRef.current;
    const signalChanged = flashSignal > 0 && flashSignal !== prevSignalRef.current;
    prevCountRef.current = connections.length;
    prevSignalRef.current = flashSignal;

    if (!countIncreased && !signalChanged) return;
    const tone: 'emerald' | 'orange' = signalChanged ? flashTone : 'emerald';
    setActiveFlash({ key: Date.now() + Math.random(), tone });
    const timer = window.setTimeout(() => setActiveFlash(null), 1150);
    return () => window.clearTimeout(timer);
  }, [connections.length, flashSignal, flashTone]);

  const accent = resolveVibrantColor(provider, index);
  const authLabel = getAuthLabel(provider);
  const cleanDescription = getCleanDescription(provider);
  const website = resolveProviderWebsite(provider);
  const modelCount = provider.staticModels.length;

  const accountCount = connections.length || provider.accountsCount;
  const isConnected = accountCount > 0;

  let healthyCount = 0;
  let degradedCount = 0;
  let pausedCount = 0;
  for (const c of connections) {
    const st = classifyConnection(c);
    if (st === 'healthy') healthyCount += 1;
    else if (st === 'degraded') degradedCount += 1;
    else pausedCount += 1;
  }

  const allPaused = isConnected && connections.length > 0 && pausedCount === connections.length;
  const hasDegraded = degradedCount > 0;

  const cardSurfaceClass = isTesting
    ? 'provider-card-testing'
    : !isConnected
      ? 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700'
      : hasDegraded
        ? 'provider-card-connected-degraded hover:border-orange-400/75'
        : allPaused
          ? 'provider-card-connected-paused hover:border-zinc-600'
          : accountCount >= 4
            ? 'provider-card-connected-3 hover:border-emerald-300/75'
            : accountCount >= 2
              ? 'provider-card-connected-2 hover:border-emerald-400/70'
              : 'provider-card-connected-1 hover:border-emerald-500/60';

  const visiblePips = connections.slice(0, 8);
  const extraPipCount = Math.max(0, connections.length - visiblePips.length);

  return (
    <div
      role={isConnected ? 'button' : undefined}
      tabIndex={isConnected ? 0 : undefined}
      onClick={isConnected ? onManage : undefined}
      onKeyDown={
        isConnected
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onManage();
              }
            }
          : undefined
      }
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`group relative flex flex-col justify-between overflow-hidden rounded-xl border p-4 transition-all duration-300 ${cardSurfaceClass} ${
        isConnected ? 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60' : ''
      } ${isSelected ? 'ring-2 ring-red-500/60' : ''}`}
    >
      {/* Top accent hairline for connected cards */}
      {isConnected && (
        <div
          className="pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-opacity duration-300"
          style={{
            background: isTesting
              ? 'linear-gradient(90deg, transparent, rgba(165,180,252,0.9), rgba(56,189,248,0.9), transparent)'
              : hasDegraded
                ? 'linear-gradient(90deg, transparent, rgba(251,146,60,0.85), rgba(253,186,116,0.7), transparent)'
                : allPaused
                  ? 'linear-gradient(90deg, transparent, rgba(161,161,170,0.5), transparent)'
                  : accountCount >= 3
                    ? 'linear-gradient(90deg, transparent, rgba(52,211,153,0.95), rgba(34,211,238,0.8), transparent)'
                    : 'linear-gradient(90deg, transparent, rgba(52,211,153,0.75), transparent)',
          }}
        />
      )}

      {/* Testing shimmer beam */}
      <AnimatePresence>
        {isTesting && (
          <motion.div
            key="provider-testing-shimmer"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <div className="account-card-shimmer-beam absolute inset-y-0 -left-1/2 w-2/3" />
          </motion.div>
        )}

        {/* One-shot luminous flash sweep when an account is added or test finishes */}
        {activeFlash && (
          <motion.div
            key={activeFlash.key}
            initial={{ opacity: 0 }}
            animate={{ opacity: [0, 1, 0] }}
            transition={{ duration: 1.05, ease: 'easeOut' }}
            className="pointer-events-none absolute inset-0 overflow-hidden"
          >
            <div
              className="absolute inset-0"
              style={{
                background:
                  activeFlash.tone === 'orange'
                    ? 'linear-gradient(125deg, rgba(249,115,22,0.22) 0%, rgba(253,186,116,0.18) 50%, transparent 100%)'
                    : 'linear-gradient(125deg, rgba(16,185,129,0.24) 0%, rgba(110,231,183,0.2) 50%, transparent 100%)',
              }}
            />
            <motion.div
              initial={{ x: '-120%', opacity: 0.95 }}
              animate={{ x: '240%', opacity: 0 }}
              transition={{ duration: 0.9, ease: 'easeOut' }}
              className="absolute inset-y-0 w-1/2 -skew-x-12"
              style={{
                background:
                  activeFlash.tone === 'orange'
                    ? 'linear-gradient(90deg, transparent, rgba(254,215,170,0.5), transparent)'
                    : 'linear-gradient(90deg, transparent, rgba(167,243,208,0.5), transparent)',
              }}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <div className="relative z-10">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <ProviderEmblem providerId={provider.manifest.id} accent={accent} hovered={hovered} />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-zinc-100">
                {provider.manifest.name}
              </div>
              <div className="font-mono text-[11px] text-zinc-500">{provider.manifest.id}</div>
            </div>
          </div>

          <span
            className={`shrink-0 rounded-md border px-2 py-0.5 text-[11px] font-medium capitalize ${getTierBadgeClasses(provider.manifest.tier)}`}
          >
            {provider.manifest.tier}
          </span>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-zinc-400">
          <span className="inline-flex items-center gap-1">
            <KeyRound className="h-3 w-3 text-zinc-500" />
            {authLabel}
          </span>
          {modelCount > 0 && (
            <span className="inline-flex items-center gap-1">
              <Layers className="h-3 w-3 text-zinc-500" />
              {modelCount} {modelCount === 1 ? 'model' : 'models'}
            </span>
          )}
          {provider.hasQuotaSync && (
            <span className="inline-flex items-center gap-1 text-emerald-300">
              <RefreshCw className="h-3 w-3" />
              Quota sync
            </span>
          )}
          {provider.source !== 'builtin' && (
            <span className="inline-flex items-center gap-1 text-amber-300">
              <ShieldCheck className="h-3 w-3" />
              {provider.source}
            </span>
          )}
          {website && (
            <a
              href={website.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`Open ${website.url}`}
              className="inline-flex max-w-[170px] items-center gap-1 text-zinc-300 transition-colors hover:text-red-400"
            >
              <Globe className="h-3 w-3 shrink-0 text-zinc-500" />
              <span className="truncate">{website.host}</span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0 text-zinc-500" />
            </a>
          )}
        </div>

        {cleanDescription && (
          <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-zinc-400">
            {cleanDescription}
          </p>
        )}
      </div>

      {/* Footer: Health pips & count + Manage / Quick Add */}
      <div className="relative z-10 mt-4 flex items-center justify-between gap-2 border-t border-zinc-800/80 pt-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {isTesting ? (
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-indigo-200">
              <Loader2 className="h-3 w-3 animate-spin text-indigo-300" />
              Testing pool...
            </span>
          ) : isConnected ? (
            <div className="flex min-w-0 items-center gap-2">
              {visiblePips.length > 0 && (
                <div className="flex shrink-0 items-center gap-1" aria-hidden="true">
                  {visiblePips.map((c) => {
                    const st = classifyConnection(c);
                    return (
                      <span
                        key={c.id}
                        title={`${c.label}: ${st}`}
                        className={`h-2 w-2 rounded-full transition-colors ${
                          st === 'healthy'
                            ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.75)]'
                            : st === 'degraded'
                              ? 'bg-orange-400 shadow-[0_0_6px_rgba(251,146,60,0.75)]'
                              : 'bg-zinc-500'
                        }`}
                      />
                    );
                  })}
                  {extraPipCount > 0 && (
                    <span className="font-mono text-[10px] text-zinc-400">+{extraPipCount}</span>
                  )}
                </div>
              )}
              <span
                className={`truncate font-medium tabular-nums ${
                  hasDegraded
                    ? 'text-orange-300'
                    : allPaused
                      ? 'text-zinc-400'
                      : 'text-emerald-300'
                }`}
              >
                {hasDegraded
                  ? `${healthyCount}/${accountCount} healthy`
                  : allPaused
                    ? `${accountCount} paused`
                    : `${accountCount} connected`}
              </span>
            </div>
          ) : (
            <span className="text-zinc-500">Not connected</span>
          )}
        </div>

        {isConnected ? (
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onQuickAdd();
              }}
              title={`Add another ${provider.manifest.name} account`}
              aria-label={`Add another ${provider.manifest.name} account`}
              className={`omni-press inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors ${
                hasDegraded
                  ? 'border-orange-500/40 bg-orange-500/10 text-orange-200 hover:bg-orange-500/20'
                  : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200 hover:bg-emerald-500/20'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onManage();
              }}
              className={`omni-press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                hasDegraded
                  ? 'border-orange-500/45 bg-orange-500/15 text-orange-200 hover:bg-orange-500/25'
                  : 'border-emerald-500/40 bg-emerald-500/14 text-emerald-200 hover:bg-emerald-500/24'
              }`}
            >
              <span>Manage</span>
              <ChevronRight className="h-3.5 w-3.5 transition-transform duration-200 group-hover:translate-x-0.5" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onQuickAdd();
            }}
            className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 transition-colors hover:border-zinc-600 hover:bg-zinc-700"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Connect</span>
          </button>
        )}
      </div>
    </div>
  );
}
