import { useState } from 'react';
import { Check, ChevronRight, ExternalLink, Loader2, Plus, Trash2 } from 'lucide-react';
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
  compact = false,
  bulkMode = false,
  bulkChecked = false,
  canQuickRemove = false,
  onToggleBulk,
  onQuickRemove,
  onManage,
  onOpenModels,
  onQuickAdd,
}: {
  provider: ProviderItem;
  index: number;
  connections: ConnectionItem[];
  isSelected?: boolean;
  isTesting?: boolean;
  compact?: boolean;
  bulkMode?: boolean;
  bulkChecked?: boolean;
  canQuickRemove?: boolean;
  onToggleBulk?: () => void;
  onQuickRemove?: () => Promise<void> | void;
  onManage: () => void;
  onOpenModels: () => void;
  onQuickAdd: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  const accent = resolveVibrantColor(provider, index);
  const cleanDescription = getCleanDescription(provider);
  const website = resolveProviderWebsite(provider);
  const modelCount = provider.discoveredModelsCount ?? provider.staticModels.length;
  const modelIssuesCount = provider.modelIssuesCount ?? 0;

  const accountCount = connections.length || provider.accountsCount;
  const isConnected = accountCount > 0;
  const isCustom = provider.source !== 'builtin';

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
  const hasModelIssues = isConnected && modelIssuesCount > 0;

  const cardSurfaceClass = isTesting
    ? 'provider-card-testing'
    : !isConnected
      ? 'border-zinc-800 bg-zinc-900/50 hover:border-zinc-700'
      : hasDegraded
        ? 'provider-card-connected-degraded hover:border-orange-400/70'
        : hasModelIssues
          ? 'provider-card-connected-warning hover:border-amber-400/70'
          : allPaused
            ? 'provider-card-connected-paused hover:border-zinc-600'
            : 'provider-card-connected hover:border-emerald-500/55';

  const handleCardClick = () => {
    if (bulkMode) {
      if (!isConnected) onToggleBulk?.();
      return;
    }
    if (isConnected) onManage();
    else onQuickAdd();
  };

  const handleConfirmRemove = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!onQuickRemove || removing) return;
    setRemoving(true);
    try {
      await onQuickRemove();
    } finally {
      setRemoving(false);
      setConfirmRemove(false);
    }
  };

  const renderQuickRemoveButton = () => {
    if (!canQuickRemove || isConnected || bulkMode || !onQuickRemove) return null;
    if (confirmRemove) {
      return (
        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            disabled={removing}
            onClick={handleConfirmRemove}
            className="rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-medium text-white hover:bg-red-500 disabled:opacity-60"
          >
            {removing ? '...' : isCustom ? 'Delete' : 'Remove'}
          </button>
          <button
            type="button"
            disabled={removing}
            onClick={(e) => {
              e.stopPropagation();
              setConfirmRemove(false);
            }}
            className="rounded-md px-1.5 py-0.5 text-[11px] text-zinc-400 hover:text-zinc-200"
          >
            Cancel
          </button>
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setConfirmRemove(true);
        }}
        title={isCustom ? `Delete custom provider ${provider.manifest.name}` : `Remove ${provider.manifest.name} from catalog`}
        aria-label={isCustom ? `Delete ${provider.manifest.name}` : `Remove ${provider.manifest.name}`}
        className="rounded-md p-1 text-zinc-500 opacity-70 transition-colors hover:bg-red-500/15 hover:text-red-300 group-hover:opacity-100"
      >
        <Trash2 className="h-3.5 w-3.5" />
      </button>
    );
  };

  if (compact) {
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={handleCardClick}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleCardClick();
          }
        }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => {
          setHovered(false);
          if (!removing) setConfirmRemove(false);
        }}
        className={`group flex cursor-pointer items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500/60 ${cardSurfaceClass} ${
          isSelected ? 'ring-2 ring-red-500/60' : ''
        } ${bulkMode && isConnected ? 'cursor-not-allowed opacity-60' : ''} ${
          bulkChecked ? 'border-red-500/60 bg-red-500/[0.06]' : ''
        }`}
      >
        <div className="flex min-w-0 items-center gap-3">
          {bulkMode && (
            <span
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                isConnected
                  ? 'border-zinc-700 bg-zinc-900/60'
                  : bulkChecked
                    ? 'border-red-500 bg-red-600 text-white'
                    : 'border-zinc-600 bg-zinc-900'
              }`}
              title={isConnected ? 'Disconnect accounts in Manage first' : undefined}
            >
              {bulkChecked && <Check className="h-3 w-3" />}
            </span>
          )}
          <ProviderEmblem providerId={provider.manifest.id} accent={accent} hovered={hovered} />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-zinc-100">{provider.manifest.name}</span>
              <span className="hidden font-mono text-[11px] text-zinc-500 sm:inline">{provider.manifest.id}</span>
              {isCustom && (
                <span className="shrink-0 rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                  Custom
                </span>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-zinc-400">
              <span className="capitalize text-zinc-500">{provider.manifest.tier}</span>
              {modelCount > 0 && (
                <span>
                  {modelCount} {modelCount === 1 ? 'model' : 'models'}
                </span>
              )}
              {website && <span className="hidden truncate text-zinc-500 md:inline">{website.host}</span>}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {renderQuickRemoveButton()}
          {isConnected ? (
            <span className="rounded-md bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-300 tabular-nums">
              {accountCount} {accountCount === 1 ? 'account' : 'accounts'}
            </span>
          ) : !bulkMode ? (
            <span className="inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/80 px-2.5 py-1 text-xs font-medium text-zinc-200 group-hover:border-zinc-600">
              <Plus className="h-3 w-3" />
              <span>Connect</span>
            </span>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleCardClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleCardClick();
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        if (!removing) setConfirmRemove(false);
      }}
      className={`group flex cursor-pointer flex-col justify-between rounded-xl border p-4 transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500/60 ${cardSurfaceClass} ${
        isSelected ? 'ring-2 ring-red-500/60' : ''
      } ${bulkMode && isConnected ? 'cursor-not-allowed opacity-60' : ''} ${
        bulkChecked ? 'border-red-500/60 bg-red-500/[0.06]' : ''
      }`}
    >
      <div>
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-3">
            {bulkMode && (
              <span
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                  isConnected
                    ? 'border-zinc-700 bg-zinc-900/60'
                    : bulkChecked
                      ? 'border-red-500 bg-red-600 text-white'
                      : 'border-zinc-600 bg-zinc-900'
                }`}
                title={isConnected ? 'Disconnect accounts in Manage first' : undefined}
              >
                {bulkChecked && <Check className="h-3 w-3" />}
              </span>
            )}
            <ProviderEmblem providerId={provider.manifest.id} accent={accent} hovered={hovered} />
            <div className="min-w-0">
              <div className="truncate text-sm font-semibold tracking-tight text-zinc-100">
                {provider.manifest.name}
              </div>
              <div className="font-mono text-[11px] text-zinc-500">{provider.manifest.id}</div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isCustom && (
              <span className="shrink-0 rounded-md border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-300">
                Custom
              </span>
            )}
            {renderQuickRemoveButton()}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-400">
          <span className="capitalize text-zinc-500">{provider.manifest.tier}</span>
          {modelCount > 0 && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenModels();
              }}
              className="text-zinc-300 transition-colors hover:text-zinc-100 hover:underline"
            >
              {modelCount} {modelCount === 1 ? 'model' : 'models'}
            </button>
          )}
          {website && (
            <a
              href={website.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              title={`Open ${website.url}`}
              className="inline-flex max-w-[160px] items-center gap-1 text-zinc-400 transition-colors hover:text-red-400"
            >
              <span className="truncate">{website.host}</span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0" />
            </a>
          )}
        </div>

        {cleanDescription && (
          <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-zinc-400">{cleanDescription}</p>
        )}
      </div>

      {/* Footer */}
      <div className="mt-4 flex items-center justify-between gap-2 border-t border-zinc-800/70 pt-3">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {isTesting ? (
            <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-zinc-300">
              <Loader2 className="h-3 w-3 animate-spin" />
              Testing...
            </span>
          ) : isConnected ? (
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span
                className={`truncate font-medium tabular-nums ${
                  hasDegraded ? 'text-orange-300' : allPaused ? 'text-zinc-400' : 'text-emerald-300'
                }`}
              >
                {hasDegraded
                  ? `${healthyCount}/${accountCount} healthy`
                  : allPaused
                    ? `${accountCount} paused`
                    : `${accountCount} ${accountCount === 1 ? 'account' : 'accounts'}`}
              </span>
              {hasModelIssues && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenModels();
                  }}
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 tabular-nums hover:bg-amber-500/20"
                >
                  {modelIssuesCount} model {modelIssuesCount === 1 ? 'issue' : 'issues'}
                </button>
              )}
            </div>
          ) : (
            <span className="text-zinc-500">Connect</span>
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
              className="omni-press inline-flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-700/80 bg-zinc-900/80 text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onManage();
              }}
              className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/80 px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:text-zinc-100"
            >
              <span>Manage</span>
              <ChevronRight className="h-3.5 w-3.5 text-zinc-400 transition-transform duration-150 group-hover:translate-x-0.5" />
            </button>
          </div>
        ) : (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-zinc-300 group-hover:text-zinc-100">
            <Plus className="h-3.5 w-3.5" />
            <span>Add</span>
            <ChevronRight className="h-3.5 w-3.5 text-zinc-500 transition-transform duration-150 group-hover:translate-x-0.5" />
          </span>
        )}
      </div>
    </div>
  );
}
