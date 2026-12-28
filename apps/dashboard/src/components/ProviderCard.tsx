import { useRef, useState } from 'react';
import { motion } from 'motion/react';
import type { ProviderItem } from '../lib/api';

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
  // Replace overly dark/grey colors with a vibrant color from the palette so every card glows distinctively
  if (!c || c === '#000000' || c === '#18181b' || c === '#71717a' || c === '#a1a1aa' || c === '#6e7681' || c === '#e4e4e7') {
    return VIBRANT_PALETTE[index % VIBRANT_PALETTE.length]!;
  }
  return provider.manifest.color!;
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
  const accent = resolveVibrantColor(provider, index);
  const initials = provider.manifest.name
    .split(/[\s/()-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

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
        borderColor: hovered ? `${accent}88` : undefined,
        boxShadow: hovered ? `0 14px 36px -12px ${accent}55, inset 0 1px 0 ${accent}44` : undefined,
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
          opacity: hovered ? 1 : 0.25,
          background: `linear-gradient(90deg, transparent, ${accent}, transparent)`,
        }}
      />

      <div className="relative z-10">
        <div className="flex items-start justify-between gap-2.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border font-mono text-xs font-bold transition-all duration-200"
              style={{
                backgroundColor: hovered ? `${accent}2b` : `${accent}16`,
                borderColor: hovered ? `${accent}80` : `${accent}35`,
                color: accent,
                boxShadow: hovered ? `0 0 16px ${accent}44` : 'none',
              }}
            >
              {initials}
            </div>
            <div className="min-w-0">
              <div className="truncate text-[15px] font-semibold tracking-tight text-zinc-100">
                {provider.manifest.name}
              </div>
              <div className="font-mono text-[11px] text-zinc-500">{provider.manifest.id}</div>
            </div>
          </div>

          <span
            className="shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide transition-colors duration-200"
            style={{
              backgroundColor: hovered ? `${accent}20` : 'rgba(39,39,42,0.8)',
              borderColor: hovered ? `${accent}55` : 'rgba(63,63,70,0.6)',
              color: hovered ? '#f4f4f5' : '#a1a1aa',
            }}
          >
            {provider.manifest.tier}
          </span>
        </div>

        <p className="mt-2.5 line-clamp-2 text-[13px] leading-relaxed text-zinc-400">
          {provider.manifest.description ?? `Modular ${provider.manifest.category} provider (${provider.manifest.id})`}
        </p>
      </div>

      <div className="relative z-10 mt-4 flex items-center justify-between border-t border-zinc-800/70 pt-3">
        <span className="font-mono text-xs text-zinc-500">
          <span className={provider.accountsCount > 0 ? 'font-semibold text-emerald-400' : ''}>
            {provider.accountsCount} acct
          </span>{' '}
          · {provider.source}
        </span>

        <button
          type="button"
          onClick={onConnect}
          style={
            hovered
              ? {
                  backgroundColor: `${accent}26`,
                  borderColor: `${accent}80`,
                  color: '#ffffff',
                }
              : undefined
          }
          className="omni-press rounded-lg border border-zinc-700/80 bg-zinc-800/90 px-3 py-1.5 text-xs font-semibold text-zinc-100 transition-colors duration-200 hover:brightness-110"
        >
          + Connect
        </button>
      </div>
    </motion.div>
  );
}
