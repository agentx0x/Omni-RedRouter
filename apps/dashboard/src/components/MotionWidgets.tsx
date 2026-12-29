import { motion } from 'motion/react';
import { Clock } from 'lucide-react';
import { formatCountdown } from '../lib/api';

export function QuotaRing({
  label,
  providerId,
  utilization,
  isDraining,
  resetAt,
  projectedExhaustionAt,
  inferred,
  status,
}: {
  label: string;
  providerId: string;
  utilization: number;
  isDraining: boolean;
  resetAt: number | null;
  projectedExhaustionAt?: number | null;
  inferred?: boolean;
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

  const exhaustEta =
    projectedExhaustionAt && projectedExhaustionAt > Date.now()
      ? formatCountdown(projectedExhaustionAt)
      : null;

  return (
    <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 px-3 py-2.5 transition-colors hover:border-zinc-700">
      <div className="relative h-11 w-11 shrink-0">
        <svg viewBox="0 0 44 44" className="h-11 w-11 -rotate-90">
          <circle
            cx="22"
            cy="22"
            r={r}
            fill="none"
            stroke="currentColor"
            className="text-zinc-800"
            strokeWidth="3.5"
          />
          <motion.circle
            cx="22"
            cy="22"
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth="3.5"
            strokeLinecap="round"
            strokeDasharray={c}
            initial={{ strokeDashoffset: c }}
            animate={{ strokeDashoffset: offset }}
            transition={{ type: 'spring', duration: 0.6, bounce: 0 }}
          />
        </svg>
        <span className="tabular-nums absolute inset-0 flex items-center justify-center font-mono text-[10px] font-semibold text-zinc-100">
          {pct}%
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <span className="truncate text-xs font-medium text-zinc-100">{label}</span>
          {isDraining && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
              Draining
            </span>
          )}
          {inferred && (
            <span
              title="Learned from upstream 429 rate-limit response"
              className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
            >
              Inferred
            </span>
          )}
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
          <span className="min-w-0 truncate font-mono text-zinc-500">{providerId}</span>
          <span
            title={exhaustEta ? `Projected exhaustion in ~${exhaustEta}` : 'Window reset countdown'}
            className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap tabular-nums font-mono text-[10.5px] ${
              exhaustEta && (isDraining || pct >= 70) ? 'text-amber-300' : 'text-zinc-400'
            }`}
          >
            <Clock className="h-3 w-3 text-zinc-500" />
            {exhaustEta ? `~${exhaustEta} left` : formatCountdown(resetAt)}
          </span>
        </div>
      </div>
    </div>
  );
}

/**
 * Clean, flat KPI metric card with strong type hierarchy and no fake sparklines or glows.
 */
export function SpotlightKpiCard({
  title,
  value,
  sub,
  accent,
}: {
  title: string;
  value: string;
  sub: string;
  accent: string;
  sparkColor?: string;
  sparkPoints?: number[];
}) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
      <div className="text-xs font-medium text-zinc-400">{title}</div>
      <div className={`tabular-nums mt-1.5 text-2xl font-semibold tracking-tight ${accent}`}>
        {value}
      </div>
      <div className="mt-1 truncate text-xs text-zinc-500">{sub}</div>
    </div>
  );
}
