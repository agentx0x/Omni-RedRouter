import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bot, Code2, Cpu, ShieldCheck, Sparkles, Terminal, Zap } from 'lucide-react';

export interface RiverTarget {
  id: string;
  label: string;
  sublabel?: string;
  tier?: string;
  color: string;
  utilization?: number;
  status?: string;
}

interface ActiveBurst {
  id: number;
  clientIdx: number;
  targetIdx: number;
  failoverToIdx?: number;
  color: string;
}

const CLIENTS = [
  { id: 'claude-code', label: 'Claude Code', sub: '/v1/messages', icon: Terminal, color: '#f97316' },
  { id: 'cursor-cline', label: 'Cursor / Cline', sub: '/v1/chat', icon: Code2, color: '#38bdf8' },
  { id: 'workbuddy-app', label: 'WorkBuddy App', sub: 'OpenAI compat', icon: Bot, color: '#a855f7' },
] as const;

export function TrafficRiver({
  activeProviders,
  pulseCount,
  hasRecentFailover,
  paused,
}: {
  activeProviders: RiverTarget[];
  pulseCount: number;
  hasRecentFailover: boolean;
  paused: boolean;
}) {
  const uid = useId().replace(/:/g, '');
  const [hoveredClient, setHoveredClient] = useState<number | null>(null);
  const [hoveredTarget, setHoveredTarget] = useState<number | null>(null);
  const [coreShock, setCoreShock] = useState(0);
  const [bursts, setBursts] = useState<ActiveBurst[]>([]);
  const [failoverFlashIdx, setFailoverFlashIdx] = useState<number | null>(null);
  const burstIdRef = useRef(1);

  const targets: RiverTarget[] = useMemo(() => {
    if (activeProviders.length > 0) return activeProviders.slice(0, 3);
    return [
      { id: 'workbuddy', label: 'WorkBuddy', sublabel: 'glm-5 · OAuth', tier: 'SUB', color: '#3b82f6', utilization: 0.42 },
      { id: 'inferway', label: 'Inferway Free', sublabel: 'qwen4 · 1.5M/d', tier: 'FREE', color: '#10b981', utilization: 0.18 },
      { id: 'glm', label: 'GLM-5.1', sublabel: 'coding · $0.6/M', tier: 'CHEAP', color: '#8b5cf6', utilization: 0.64 },
    ];
  }, [activeProviders]);

  const spawnBurst = (opts: { clientIdx?: number; targetIdx?: number; failover?: boolean } = {}) => {
    const id = burstIdRef.current++;
    const clientIdx = opts.clientIdx ?? id % CLIENTS.length;
    const targetIdx = opts.targetIdx ?? id % targets.length;
    const failoverToIdx = opts.failover && targets.length > 1 ? (targetIdx + 1) % targets.length : undefined;
    const color = opts.failover ? '#ef4444' : targets[targetIdx]?.color ?? '#ef4444';

    setCoreShock((s) => s + 1);
    setBursts((prev) => [...prev.slice(-6), { id, clientIdx, targetIdx, failoverToIdx, color }]);

    if (failoverToIdx !== undefined) {
      setTimeout(() => setFailoverFlashIdx(targetIdx), 620);
      setTimeout(() => setFailoverFlashIdx(null), 1500);
    }
    setTimeout(() => {
      setBursts((prev) => prev.filter((b) => b.id !== id));
    }, 2200);
  };

  // Trigger live burst whenever SSE pulseCount increments
  useEffect(() => {
    if (pulseCount > 0 && !paused) {
      spawnBurst({ failover: hasRecentFailover });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulseCount]);

  // Ambient calm traffic stream when live
  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      if (document.hidden) return;
      spawnBurst({});
    }, 2400);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, targets.length]);

  // SVG normalized coordinate system (0..1000 x 0..300) aligned precisely with 3-row left & right columns
  const rowY = (idx: number, count: number) => {
    if (count === 1) return 150;
    if (count === 2) return idx === 0 ? 92 : 208;
    return [56, 150, 244][idx] ?? 150;
  };

  const leftAnchorX = 212;
  const centerX = 500;
  const centerY = 150;
  const rightAnchorX = 788;

  const leftPath = (idx: number) => {
    const y = rowY(idx, CLIENTS.length);
    return `M ${leftAnchorX} ${y} C 350 ${y}, 370 ${centerY}, ${centerX} ${centerY}`;
  };

  const rightPath = (idx: number) => {
    const y = rowY(idx, targets.length);
    return `M ${centerX} ${centerY} C 630 ${centerY}, 650 ${y}, ${rightAnchorX} ${y}`;
  };

  const failoverArcPath = (fromIdx: number, toIdx: number) => {
    const y1 = rowY(fromIdx, targets.length);
    const y2 = rowY(toIdx, targets.length);
    const ctrlX = rightAnchorX - 95;
    return `M ${rightAnchorX - 6} ${y1} Q ${ctrlX} ${(y1 + y2) / 2}, ${rightAnchorX - 6} ${y2}`;
  };

  return (
    <div className="group/river relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/90 via-zinc-950/95 to-zinc-950 p-5 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.75)]">
      {/* Subtle top edge specular highlight & crimson ambient horizon */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-500/40 to-transparent" />
      <div className="pointer-events-none absolute left-1/2 top-1/2 h-56 w-56 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500/[0.08] blur-3xl" />

      {/* Header */}
      <div className="relative z-10 mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-zinc-200">Traffic River</h3>
            <span className="rounded-full border border-red-500/25 bg-red-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-red-300">
              IR · L0/L1/L2
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Hover any node to trace routes · Click Simulate Failover to watch live deflection
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => spawnBurst({ clientIdx: 0, targetIdx: 0, failover: true })}
            className="omni-press inline-flex items-center gap-1.5 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-1 text-[11px] font-medium text-red-300 hover:border-red-500/50 hover:bg-red-500/20"
          >
            <Zap className="h-3 w-3" />
            Simulate Failover
          </button>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-[11px] text-zinc-300">
            <span className="relative flex h-2 w-2">
              {!paused && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
              )}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${paused ? 'bg-zinc-500' : 'bg-emerald-400'}`} />
            </span>
            {paused ? 'Paused' : 'Live'}
          </span>
        </div>
      </div>

      {/* Main Interactive Flow Stage (horizontally scrollable on narrow screens so nodes never overlap) */}
      <div className="overflow-x-auto pb-1">
        <div className="relative h-[248px] min-w-[600px] w-full select-none">
        {/* Precision SVG Beams & Luminous Comet Trails */}
        <svg
          viewBox="0 0 1000 300"
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          <defs>
            {/* Glow filter for energy beams & comets */}
            <filter id={`${uid}-glow`} x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="3.5" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {CLIENTS.map((c, i) => (
              <linearGradient key={c.id} id={`${uid}-lg-${i}`} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor={c.color} stopOpacity="0.65" />
                <stop offset="65%" stopColor="#ef4444" stopOpacity="0.55" />
                <stop offset="100%" stopColor="#ef4444" stopOpacity="0.95" />
              </linearGradient>
            ))}

            {targets.map((t, i) => (
              <linearGradient key={t.id} id={`${uid}-rg-${i}`} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#ef4444" stopOpacity="0.9" />
                <stop offset="45%" stopColor={t.color} stopOpacity="0.55" />
                <stop offset="100%" stopColor={t.color} stopOpacity="0.95" />
              </linearGradient>
            ))}
          </defs>

          {/* Left Tracks (Clients -> Core) */}
          {CLIENTS.map((c, i) => {
            const d = leftPath(i);
            const active = hoveredClient === i || (hoveredClient === null && hoveredTarget === null);
            return (
              <g key={c.id}>
                {/* Soft atmospheric ribbon */}
                <path
                  d={d}
                  fill="none"
                  stroke={c.color}
                  strokeOpacity={hoveredClient === i ? 0.24 : active ? 0.08 : 0.02}
                  strokeWidth={hoveredClient === i ? 12 : 7}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-opacity 200ms ease, stroke-width 200ms ease' }}
                />
                {/* Precision hairline track */}
                <path
                  d={d}
                  fill="none"
                  stroke={`url(#${uid}-lg-${i})`}
                  strokeOpacity={hoveredClient === i ? 0.95 : active ? 0.45 : 0.14}
                  strokeWidth={hoveredClient === i ? 2.2 : 1.4}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-opacity 200ms ease' }}
                />
                {/* Ambient traveling energy pulse */}
                {!paused && (
                  <motion.path
                    d={d}
                    fill="none"
                    stroke={`url(#${uid}-lg-${i})`}
                    strokeWidth={hoveredClient === i ? 3 : 2.2}
                    strokeLinecap="round"
                    strokeDasharray="18 220"
                    filter={`url(#${uid}-glow)`}
                    animate={{ strokeDashoffset: [238, 0] }}
                    transition={{
                      duration: 2.6 + i * 0.55,
                      repeat: Infinity,
                      ease: 'linear',
                      delay: i * 0.4,
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* Right Tracks (Core -> Providers) */}
          {targets.map((t, i) => {
            const d = rightPath(i);
            const isFailFlash = failoverFlashIdx === i;
            const active = hoveredTarget === i || (hoveredClient === null && hoveredTarget === null);
            return (
              <g key={t.id}>
                <path
                  d={d}
                  fill="none"
                  stroke={isFailFlash ? '#ef4444' : t.color}
                  strokeOpacity={isFailFlash ? 0.35 : hoveredTarget === i ? 0.28 : active ? 0.1 : 0.025}
                  strokeWidth={hoveredTarget === i || isFailFlash ? 13 : 8}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-opacity 200ms ease, stroke-width 200ms ease' }}
                />
                <path
                  d={d}
                  fill="none"
                  stroke={isFailFlash ? '#ef4444' : `url(#${uid}-rg-${i})`}
                  strokeOpacity={hoveredTarget === i || isFailFlash ? 1 : active ? 0.55 : 0.15}
                  strokeWidth={hoveredTarget === i ? 2.4 : 1.6}
                  strokeLinecap="round"
                  style={{ transition: 'stroke-opacity 200ms ease' }}
                />
                {!paused && (
                  <motion.path
                    d={d}
                    fill="none"
                    stroke={t.color}
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeDasharray="24 240"
                    filter={`url(#${uid}-glow)`}
                    animate={{ strokeDashoffset: [264, 0] }}
                    transition={{
                      duration: 2.2 + i * 0.45,
                      repeat: Infinity,
                      ease: 'linear',
                      delay: 0.3 + i * 0.5,
                    }}
                  />
                )}
              </g>
            );
          })}

          {/* Dynamic Event Bursts & Failover Deflection Arcs */}
          {bursts.map((b) => (
            <g key={b.id}>
              {/* Inbound comet */}
              <motion.path
                d={leftPath(b.clientIdx)}
                fill="none"
                stroke="#ffffff"
                strokeWidth={3}
                strokeLinecap="round"
                filter={`url(#${uid}-glow)`}
                initial={{ pathLength: 0.12, pathOffset: 0, opacity: 0.95 }}
                animate={{ pathLength: 0.18, pathOffset: 1, opacity: [0, 1, 1, 0] }}
                transition={{ duration: 0.65, ease: [0.23, 1, 0.32, 1] }}
              />
              {/* Outbound comet */}
              <motion.path
                d={rightPath(b.targetIdx)}
                fill="none"
                stroke={b.color}
                strokeWidth={3.5}
                strokeLinecap="round"
                filter={`url(#${uid}-glow)`}
                initial={{ pathLength: 0.14, pathOffset: 0, opacity: 0 }}
                animate={{ pathLength: 0.22, pathOffset: 1, opacity: [0, 1, 1, 0] }}
                transition={{ duration: 0.72, delay: 0.42, ease: [0.23, 1, 0.32, 1] }}
              />
              {/* Failover crimson deflection jump from Tier N -> Tier N+1 */}
              {b.failoverToIdx !== undefined && (
                <motion.path
                  d={failoverArcPath(b.targetIdx, b.failoverToIdx)}
                  fill="none"
                  stroke="#ef4444"
                  strokeWidth={3.2}
                  strokeDasharray="6 4"
                  strokeLinecap="round"
                  filter={`url(#${uid}-glow)`}
                  initial={{ pathLength: 0, opacity: 0 }}
                  animate={{ pathLength: [0, 1, 1], opacity: [0, 1, 0] }}
                  transition={{ duration: 0.9, delay: 0.85, ease: 'easeOut' }}
                />
              )}
            </g>
          ))}
        </svg>

        {/* Left Column: Glass Client Pills */}
        <div className="absolute inset-y-0 left-0 z-10 flex w-[212px] flex-col justify-between py-3">
          {CLIENTS.map((client, i) => {
            const Icon = client.icon;
            const isHovered = hoveredClient === i;
            return (
              <motion.div
                key={client.id}
                onMouseEnter={() => setHoveredClient(i)}
                onMouseLeave={() => setHoveredClient(null)}
                whileHover={{ x: 2 }}
                transition={{ type: 'spring', duration: 0.28, bounce: 0 }}
                className={`relative flex items-center gap-2.5 rounded-xl border px-3 py-2 backdrop-blur-md transition-colors ${
                  isHovered
                    ? 'border-zinc-600/90 bg-zinc-900/95 shadow-[0_0_24px_-6px_rgba(255,255,255,0.16)]'
                    : 'border-zinc-800/90 bg-zinc-950/85'
                }`}
              >
                <div
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/10"
                  style={{ backgroundColor: `${client.color}18`, color: client.color }}
                >
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-zinc-100">{client.label}</div>
                  <div className="truncate font-mono text-[10px] text-zinc-500">{client.sub}</div>
                </div>
                {/* Right connector socket */}
                <span
                  className="absolute -right-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border border-zinc-950 shadow-sm"
                  style={{
                    backgroundColor: isHovered ? client.color : '#52525b',
                    boxShadow: isHovered ? `0 0 10px ${client.color}` : 'none',
                  }}
                />
              </motion.div>
            );
          })}
        </div>

        {/* Center Hero: Precision OMNI Reactor Hub */}
        <div className="pointer-events-none absolute left-1/2 top-1/2 z-20 -translate-x-1/2 -translate-y-1/2">
          <div className="relative flex flex-col items-center">
            {/* Shockwave ripple on each live burst */}
            <AnimatePresence>
              {!paused && coreShock > 0 && (
                <motion.span
                  key={coreShock}
                  initial={{ scale: 0.85, opacity: 0.65 }}
                  animate={{ scale: 1.75, opacity: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.85, ease: [0.23, 1, 0.32, 1] }}
                  className="absolute inset-0 m-auto h-24 w-24 rounded-full border border-red-500/70"
                />
              )}
            </AnimatePresence>

            {/* Outer precision rotating orbital ring */}
            <motion.div
              animate={paused ? undefined : { rotate: 360 }}
              transition={{ duration: 24, repeat: Infinity, ease: 'linear' }}
              className="relative flex h-24 w-24 items-center justify-center rounded-full border border-dashed border-red-500/35 p-1.5"
            >
              {/* Counter-rotating inner orbital arc */}
              <motion.div
                animate={paused ? undefined : { rotate: -360 }}
                transition={{ duration: 14, repeat: Infinity, ease: 'linear' }}
                className="flex h-full w-full items-center justify-center rounded-full border-2 border-transparent border-t-red-500/80 border-r-red-400/30"
              />
            </motion.div>

            {/* Solid Frosted Obsidian Core (sits cleanly above beams — lines never cross text!) */}
            <motion.div
              key={`core-${coreShock}`}
              initial={{ scale: 0.97 }}
              animate={{ scale: 1 }}
              transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
              className={`absolute left-1/2 top-1/2 flex h-[70px] w-[70px] -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center rounded-full border bg-zinc-950 shadow-[inset_0_1px_1px_rgba(255,255,255,0.16),0_0_32px_rgba(239,68,68,0.32)] ${
                hasRecentFailover || failoverFlashIdx !== null
                  ? 'border-red-400 shadow-[0_0_40px_rgba(239,68,68,0.6)]'
                  : 'border-red-500/60'
              }`}
            >
              <Cpu className="h-4 w-4 text-red-400" />
              <span className="mt-0.5 font-mono text-[10px] font-bold tracking-[0.2em] text-zinc-100">OMNI</span>
            </motion.div>

            {/* Precision status micro-pill */}
            <div className="mt-2 inline-flex items-center gap-1 rounded-full border border-zinc-800 bg-zinc-950/95 px-2 py-0.5 font-mono text-[9px] text-zinc-400 shadow">
              <ShieldCheck className="h-2.5 w-2.5 text-emerald-400" />
              <span>HARD GUARD</span>
            </div>
          </div>
        </div>

        {/* Right Column: Rich Provider Cards with Live Quota Bars & Failover Flash */}
        <div className="absolute inset-y-0 right-0 z-10 flex w-[212px] flex-col justify-between py-3">
          {targets.map((target, i) => {
            const isHovered = hoveredTarget === i;
            const isFailFlash = failoverFlashIdx === i;
            const pct = Math.round((target.utilization ?? 0) * 100);
            return (
              <motion.div
                key={target.id}
                onMouseEnter={() => setHoveredTarget(i)}
                onMouseLeave={() => setHoveredTarget(null)}
                whileHover={{ x: -2 }}
                animate={isFailFlash ? { x: [0, 4, -4, 2, 0] } : undefined}
                transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
                className={`relative rounded-xl border px-3 py-2 backdrop-blur-md transition-colors ${
                  isFailFlash
                    ? 'border-red-500 bg-red-950/60 shadow-[0_0_24px_rgba(239,68,68,0.4)]'
                    : isHovered
                      ? 'border-zinc-600/90 bg-zinc-900/95 shadow-[0_0_24px_-6px_rgba(255,255,255,0.16)]'
                      : 'border-zinc-800/90 bg-zinc-950/85'
                }`}
              >
                {/* Left connector socket */}
                <span
                  className="absolute -left-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border border-zinc-950"
                  style={{
                    backgroundColor: isFailFlash ? '#ef4444' : target.color,
                    boxShadow: `0 0 10px ${isFailFlash ? '#ef4444' : target.color}`,
                  }}
                />
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: target.color }} />
                    <span className="truncate text-xs font-semibold text-zinc-100">{target.label}</span>
                  </div>
                  <span
                    className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                      isFailFlash
                        ? 'bg-red-500/25 text-red-200'
                        : 'bg-zinc-800/90 text-zinc-300'
                    }`}
                  >
                    {isFailFlash ? 'FAILOVER ↘' : target.tier ?? 'LIVE'}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="h-1 flex-1 overflow-hidden rounded-full bg-zinc-800">
                    <motion.div
                      className="h-full rounded-full"
                      style={{ backgroundColor: pct >= 85 ? '#f59e0b' : target.color }}
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.max(6, Math.min(100, pct))}%` }}
                      transition={{ type: 'spring', duration: 0.7, bounce: 0 }}
                    />
                  </div>
                  <span className="tabular-nums font-mono text-[9px] text-zinc-400">
                    {target.sublabel ? target.sublabel : `${pct}%`}
                  </span>
                </div>
              </motion.div>
            );
          })}
        </div>
        </div>
      </div>

      {/* Subtle footer legend */}
      <div className="relative z-10 mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/70 pt-2.5 text-[10px] text-zinc-500">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3 w-3 text-red-400" />
          Zero-drop failover: same-model account → fallback combo → mid-stream continuation
        </span>
        <span className="font-mono text-zinc-400">{targets.length} active lanes</span>
      </div>
    </div>
  );
}
