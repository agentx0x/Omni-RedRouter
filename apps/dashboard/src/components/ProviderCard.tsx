import { useRef, useState, type MouseEvent } from 'react';
import { motion } from 'motion/react';
import { ExternalLink, Globe, KeyRound, Layers, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import type { ProviderItem } from '../lib/api';
import { ProviderEmblem } from './ProviderEmblem';

const VIBRANT_PALETTE = [
  '#3b82f6', // electric blue
  '#10b981', // emerald
  '#f97316', // coral orange
  '#a855f7', // vivid violet
  '#ec4899', // hot pink
  '#06b6d4', // neon cyan
  '#f43f5e', // crimson rose
  '#eab308', // amber gold
  '#6366f1', // royal indigo
  '#14b8a6', // bright teal
  '#84cc16', // electric lime
  '#0ea5e9', // sky blue
];

function resolveVibrantColor(provider: ProviderItem, index: number): string {
  const c = provider.manifest.color?.trim().toLowerCase();
  if (!c || c === '#000000' || c === '#18181b' || c === '#71717a' || c === '#a1a1aa' || c === '#6e7681' || c === '#e4e4e7') {
    return VIBRANT_PALETTE[index % VIBRANT_PALETTE.length]!;
  }
  return provider.manifest.color!;
}

function getTierBadgeStyle(tier: string, hovered: boolean, accent: string) {
  const t = tier.toLowerCase();
  if (hovered) {
    return {
      backgroundColor: `${accent}24`,
      borderColor: `${accent}66`,
      color: '#f4f4f5',
    };
  }
  if (t === 'free') {
    return {
      backgroundColor: 'rgba(16, 185, 129, 0.12)',
      borderColor: 'rgba(52, 211, 153, 0.35)',
      color: '#6ee7b7',
    };
  }
  if (t === 'cheap') {
    return {
      backgroundColor: 'rgba(14, 165, 233, 0.12)',
      borderColor: 'rgba(56, 189, 248, 0.35)',
      color: '#7dd3fc',
    };
  }
  if (t === 'subscription') {
    return {
      backgroundColor: 'rgba(168, 85, 247, 0.14)',
      borderColor: 'rgba(192, 132, 252, 0.38)',
      color: '#d8b4fe',
    };
  }
  if (t === 'local') {
    return {
      backgroundColor: 'rgba(20, 184, 166, 0.12)',
      borderColor: 'rgba(45, 212, 191, 0.35)',
      color: '#5eead4',
    };
  }
  return {
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderColor: 'rgba(251, 191, 36, 0.28)',
    color: '#fcd34d',
  };
}

function getAuthLabel(provider: ProviderItem): string {
  if (provider.hasOAuth || provider.manifest.authModes.includes('oauth')) return 'OAuth';
  if (provider.manifest.authModes.includes('none') || provider.manifest.authFields.length === 0) return 'No-Auth';
  return 'API Key';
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

  // Fallback: derive clean website root from baseUrl authField default (skip local/placeholder hosts)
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
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [mouse, setMouse] = useState({ x: 140, y: 80 });
  const [ripples, setRipples] = useState<Array<{ id: number; x: number; y: number }>>([]);

  const accent = resolveVibrantColor(provider, index);
  const authLabel = getAuthLabel(provider);
  const cleanDescription = getCleanDescription(provider);
  const website = resolveProviderWebsite(provider);
  const modelCount = provider.staticModels.length;
  const isConnected = provider.accountsCount > 0;

  const handleConnectClick = (e: MouseEvent<HTMLButtonElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const id = Date.now() + Math.random();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setRipples((prev) => [...prev, { id, x, y }]);
    window.setTimeout(() => {
      setRipples((prev) => prev.filter((r) => r.id !== id));
    }, 580);
    onConnect();
  };

  return (
    <motion.div
      ref={cardRef}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseMove={(e) => {
        const rect = cardRef.current?.getBoundingClientRect();
        if (!rect) return;
        setMouse({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      }}
      whileHover={{ y: -3 }}
      transition={{ type: 'spring', duration: 0.28, bounce: 0 }}
      style={{
        borderColor: hovered
          ? `${accent}88`
          : isConnected
            ? 'rgba(52, 211, 153, 0.28)'
            : undefined,
        boxShadow: hovered
          ? `0 16px 38px -12px ${accent}52, inset 0 1px 0 ${accent}48`
          : isConnected
            ? '0 8px 24px -14px rgba(16, 185, 129, 0.28), inset 0 1px 0 rgba(110, 231, 183, 0.14)'
            : undefined,
      }}
      className="group relative flex flex-col justify-between overflow-hidden rounded-2xl border border-zinc-800/85 bg-gradient-to-b from-zinc-900/75 to-zinc-950/95 p-4.5 transition-[border-color,box-shadow] duration-200"
    >
      {/* Unique per-provider cursor-tracking color glow */}
      <div
        className="pointer-events-none absolute -inset-px transition-opacity duration-200"
        style={{
          opacity: hovered ? 1 : 0,
          background: `radial-gradient(280px circle at ${mouse.x}px ${mouse.y}px, ${accent}28, transparent 72%)`,
        }}
      />

      {/* Animated colored top accent bar */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-all duration-300"
        style={{
          opacity: hovered ? 1 : isConnected ? 0.55 : 0.22,
          background: `linear-gradient(90deg, transparent, ${isConnected && !hovered ? '#34d399' : accent}, transparent)`,
        }}
      />

      <div className="relative z-10">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-3">
            <ProviderEmblem providerId={provider.manifest.id} accent={accent} hovered={hovered} />
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold tracking-tight text-zinc-100">
                {provider.manifest.name}
              </div>
              <div className="font-mono text-[11px] text-zinc-500">{provider.manifest.id}</div>
            </div>
          </div>

          <span
            className="shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide transition-colors duration-200"
            style={getTierBadgeStyle(provider.manifest.tier, hovered, accent)}
          >
            {provider.manifest.tier}
          </span>
        </div>

        {/* Metadata chips */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800/90 bg-zinc-900/80 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
            <KeyRound className="h-2.5 w-2.5 text-zinc-500" />
            {authLabel}
          </span>
          {modelCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md border border-zinc-800/90 bg-zinc-900/80 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
              <Layers className="h-2.5 w-2.5 text-zinc-500" />
              {modelCount} {modelCount === 1 ? 'model' : 'models'}
            </span>
          )}
          {provider.hasQuotaSync && (
            <span className="inline-flex items-center gap-1 rounded-md border border-rose-500/25 bg-rose-500/10 px-2 py-0.5 font-mono text-[10px] text-rose-300">
              <Sparkles className="h-2.5 w-2.5" />
              Quota Sync
            </span>
          )}
          {provider.source !== 'builtin' && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
              <ShieldCheck className="h-2.5 w-2.5" />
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
              className="group/link inline-flex max-w-[180px] items-center gap-1 rounded-md border border-zinc-800/90 bg-zinc-900/80 px-2 py-0.5 font-mono text-[10px] text-zinc-300 transition-all duration-200 hover:border-red-500/50 hover:bg-red-500/10 hover:text-zinc-50"
            >
              <Globe className="h-2.5 w-2.5 shrink-0 text-zinc-500 transition-colors group-hover/link:text-red-400" />
              <span className="truncate">{website.host}</span>
              <ExternalLink className="h-2.5 w-2.5 shrink-0 text-zinc-500 transition-transform duration-200 group-hover/link:-translate-y-0.5 group-hover/link:translate-x-0.5 group-hover/link:text-red-300" />
            </a>
          )}
        </div>

        {cleanDescription && (
          <p className="mt-2.5 line-clamp-2 text-[12.5px] leading-relaxed text-zinc-400">
            {cleanDescription}
          </p>
        )}
      </div>

      <div className="relative z-10 mt-4 flex items-center justify-between border-t border-zinc-800/70 pt-3">
        <div className="flex items-center gap-2 font-mono text-xs text-zinc-500">
          {isConnected ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
              {provider.accountsCount} active
            </span>
          ) : (
            <span>0 acct · {provider.source}</span>
          )}
        </div>

        <motion.button
          type="button"
          onClick={handleConnectClick}
          whileHover={{ y: -1, scale: 1.03 }}
          whileTap={{ scale: 0.94 }}
          transition={{ type: 'spring', stiffness: 460, damping: 24 }}
          style={
            hovered
              ? {
                  background: `linear-gradient(135deg, ${accent}38, rgba(244, 63, 94, 0.28))`,
                  borderColor: `${accent}99`,
                  color: '#ffffff',
                  boxShadow: `0 6px 20px -6px ${accent}85, inset 0 1px 0 rgba(255,255,255,0.22)`,
                }
              : isConnected
                ? {
                    backgroundColor: 'rgba(16, 185, 129, 0.14)',
                    borderColor: 'rgba(52, 211, 153, 0.42)',
                    color: '#a7f3d0',
                  }
                : undefined
          }
          className="group/btn relative inline-flex items-center gap-1.5 overflow-hidden rounded-lg border border-zinc-700/80 bg-zinc-800/90 px-3 py-1.5 text-xs font-semibold text-zinc-100 transition-colors duration-200"
        >
          {/* Hover diagonal glossy sheen */}
          <span className="connect-btn-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2" />

          {/* Click radial light ripple */}
          {ripples.map((r) => (
            <span
              key={r.id}
              className="connect-btn-ripple pointer-events-none absolute h-8 w-8 rounded-full"
              style={{
                left: r.x,
                top: r.y,
                background: `radial-gradient(circle, rgba(255,255,255,0.75) 0%, ${accent}66 55%, transparent 75%)`,
              }}
            />
          ))}

          <Plus className="relative z-10 h-3.5 w-3.5 transition-transform duration-300 ease-out group-hover/btn:rotate-90" />
          <span className="relative z-10">{isConnected ? 'Add Acct' : 'Connect'}</span>
        </motion.button>
      </div>
    </motion.div>
  );
}
