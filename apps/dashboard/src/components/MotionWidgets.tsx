import { useRef, useState } from 'react';
import { motion } from 'motion/react';
import { formatCountdown } from '../lib/api';

export function QuotaRing({
  label,
  providerId,
  utilization,
  isDraining,
  resetAt,
  status,
}: {
  label: string;
  providerId: string;
  utilization: number;
  isDraining: boolean;
  resetAt: number | null;
  status: string;
}) {
  const pct = Math.min(100, Math.max(0, Math.round(utilization * 100)));
  const r = 18;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - pct / 100);
  const stroke =
    status === 'restricted' || status === 'needs_reauth' || pct >= 95
      ? '#ef4444'
      : isDraining || pct >= 80
        ? '#f59e0b'
        : '#10b981';

  return (
    <motion.div
      whileHover={{ y: -1 }}
      transition={{ type: 'spring', duration: 0.25, bounce: 0 }}
      className="group flex items-center gap-3 rounded-xl border border-zinc-800/80 bg-zinc-950/75 px-3 py-2.5 shadow-inner transition-colors hover:border-zinc-700/90 hover:bg-zinc-900/70"
    >
      <div className="relative h-11 w-11 shrink-0">
        <svg viewBox="0 0 44 44" className="h-11 w-11 -rotate-90 overflow-visible">
          <circle
            cx="22"
            cy="22"
            r={r}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="3.5"
            strokeDasharray="2 3"
          />
          <motion.circle
            cx="22"
            cy="22"
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth="3.8"
            strokeLinecap="round"
            strokeDasharray={c}
            style={{ filter: `drop-shadow(0 0 5px ${stroke}88)` }}
            initial={{ strokeDashoffset: c }}
            animate={{ strokeDashoffset: offset }}
            transition={{ type: 'spring', duration: 0.7, bounce: 0 }}
          />
        </svg>
        <span className="tabular-nums absolute inset-0 flex items-center justify-center font-mono text-[10px] font-bold text-zinc-100">
          {pct}%
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-semibold text-zinc-100">{label}</span>
          {isDraining && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wide text-amber-300 ring-1 ring-amber-500/30">
              Drain
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span className="min-w-0 truncate font-mono text-zinc-500">{providerId}</span>
          <span className="shrink-0 whitespace-nowrap tabular-nums font-mono text-[10px] text-zinc-400">
            ⏱ {formatCountdown(resetAt)}
          </span>
        </div>
      </div>
    </motion.div>
  );
}

/**
 * Polished Spotlight KPI Card with cursor-following radial sheen and smooth sparkline.
 */
export function SpotlightKpiCard({
  title,
  value,
  sub,
  accent,
  sparkColor = '#ef4444',
  sparkPoints = [18, 26, 22, 35, 31, 44, 41, 56],
}: {
  title: string;
  value: string;
  sub: string;
  accent: string;
  sparkColor?: string;
  sparkPoints?: number[];
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ x: 0, y: 0, visible: false });

  const max = Math.max(...sparkPoints, 1);
  const pathD = sparkPoints
    .map((p, idx) => {
      const x = (idx / Math.max(1, sparkPoints.length - 1)) * 84;
      const y = 24 - (p / max) * 20;
      return `${idx === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(' ');

  return (
    <motion.div
      ref={ref}
      onMouseMove={(e) => {
        const rect = ref.current?.getBoundingClientRect();
        if (!rect) return;
        setPos({ x: e.clientX - rect.left, y: e.clientY - rect.top, visible: true });
      }}
      onMouseLeave={() => setPos((p) => ({ ...p, visible: false }))}
      whileHover={{ y: -2 }}
      transition={{ type: 'spring', duration: 0.28, bounce: 0 }}
      className="relative overflow-hidden rounded-2xl border border-zinc-800/85 bg-gradient-to-b from-zinc-900/80 to-zinc-950/90 p-4 shadow-[0_8px_28px_-12px_rgba(0,0,0,0.7)]"
    >
      {/* Interactive cursor spotlight */}
      <div
        className="pointer-events-none absolute -inset-px transition-opacity duration-200"
        style={{
          opacity: pos.visible ? 1 : 0,
          background: `radial-gradient(220px circle at ${pos.x}px ${pos.y}px, rgba(239, 68, 68, 0.14), transparent 70%)`,
        }}
      />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/10 to-transparent" />

      <div className="relative flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[11px] font-medium uppercase tracking-[0.12em] text-zinc-400">{title}</div>
          <motion.div
            key={value}
            initial={{ opacity: 0.7, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
            className={`tabular-nums mt-1.5 text-2xl font-bold tracking-tight ${accent}`}
          >
            {value}
          </motion.div>
        </div>

        {/* Mini luminous sparkline */}
        <svg viewBox="0 0 84 26" className="mt-1 h-7 w-20 shrink-0 overflow-visible">
          <motion.path
            d={pathD}
            fill="none"
            stroke={sparkColor}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ filter: `drop-shadow(0 0 4px ${sparkColor}80)` }}
            initial={{ pathLength: 0, opacity: 0.4 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.9, ease: [0.23, 1, 0.32, 1] }}
          />
        </svg>
      </div>
      <div className="relative mt-1.5 truncate text-[11px] text-zinc-500">{sub}</div>
    </motion.div>
  );
}
