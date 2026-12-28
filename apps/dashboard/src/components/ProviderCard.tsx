import { useState } from 'react';
import { ExternalLink, Globe, KeyRound, Layers, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import type { ProviderItem } from '../lib/api';
import { ProviderEmblem } from './ProviderEmblem';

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

function resolveVibrantColor(provider: ProviderItem, index: number): string {
  const c = provider.manifest.color?.trim().toLowerCase();
  if (!c || c === '#000000' || c === '#18181b' || c === '#71717a' || c === '#a1a1aa' || c === '#6e7681' || c === '#e4e4e7') {
    return VIBRANT_PALETTE[index % VIBRANT_PALETTE.length]!;
  }
  return provider.manifest.color!;
}

function getTierBadgeClasses(tier: string): string {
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

function resolveProviderWebsite(provider: ProviderItem): { url: string; host: string } | null {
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

export function ProviderCard({
  provider,
  index,
  onConnect,
}: {
  provider: ProviderItem;
  index: number;
  onConnect: () => void;
}) {
  const [hovered, setHovered] = useState(false);

  const accent = resolveVibrantColor(provider, index);
  const authLabel = getAuthLabel(provider);
  const cleanDescription = getCleanDescription(provider);
  const website = resolveProviderWebsite(provider);
  const modelCount = provider.staticModels.length;
  const isConnected = provider.accountsCount > 0;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className={`flex flex-col justify-between rounded-xl border p-4 transition-colors ${
        isConnected
          ? 'border-emerald-500/35 bg-zinc-900/75 hover:border-emerald-500/55'
          : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700'
      }`}
    >
      <div>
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

      <div className="mt-4 flex items-center justify-between border-t border-zinc-800/80 pt-3">
        <div className="text-xs">
          {isConnected ? (
            <span className="font-medium text-emerald-400">
              {provider.accountsCount} connected
            </span>
          ) : (
            <span className="text-zinc-500">Not connected</span>
          )}
        </div>

        <button
          type="button"
          onClick={onConnect}
          className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors ${
            isConnected
              ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300 hover:bg-emerald-500/20'
              : 'border-zinc-700 bg-zinc-800 text-zinc-100 hover:border-zinc-600 hover:bg-zinc-700'
          }`}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{isConnected ? 'Add account' : 'Connect'}</span>
        </button>
      </div>
    </div>
  );
}
