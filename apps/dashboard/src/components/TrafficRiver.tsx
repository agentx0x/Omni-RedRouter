import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Bot, Code2, Terminal, Zap } from 'lucide-react';
import { OmniBrandMark } from './OmniBrandMark.tsx';

export interface RiverTarget {
  id: string;
  label: string;
  sublabel?: string;
  tier?: string;
  color: string;
  utilization?: number;
  status?: string;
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
  const [failoverActive, setFailoverActive] = useState(false);
  const [lastLog, setLastLog] = useState<string | null>(null);
  const failoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const targets: RiverTarget[] = useMemo(() => {
    if (activeProviders.length > 0) return activeProviders.slice(0, 3);
    return [
      { id: 'workbuddy', label: 'WorkBuddy', sublabel: 'glm-5 · OAuth', tier: 'SUB', color: '#3b82f6', utilization: 0.42 },
      { id: 'inferway', label: 'Inferway Free', sublabel: 'qwen4 · 1.5M/d', tier: 'FREE', color: '#10b981', utilization: 0.18 },
      { id: 'glm', label: 'GLM-5.1', sublabel: 'coding · $0.6/M', tier: 'CHEAP', color: '#8b5cf6', utilization: 0.64 },
    ];
  }, [activeProviders]);

  const triggerFailoverDemo = () => {
    if (failoverTimerRef.current) clearTimeout(failoverTimerRef.current);
    setCoreShock((s) => s + 1);
    setFailoverActive(true);
    const primary = targets[0]?.label ?? 'Primary #1';
    const backup = targets[1]?.label ?? primary;
    setLastLog(`Failover: ${primary} hit 429 → Deflected mid-stream to ${backup} · 0 drops`);
    failoverTimerRef.current = setTimeout(() => {
      setFailoverActive(false);
      setLastLog(null);
    }, 3400);
  };

  useEffect(() => {
    return () => {
      if (failoverTimerRef.current) clearTimeout(failoverTimerRef.current);
    };
  }, []);

  // Pulse shockwave when live SSE traffic arrives
  useEffect(() => {
    if (pulseCount > 0 && !paused) {
      setCoreShock((s) => s + 1);
      if (hasRecentFailover) {
        triggerFailoverDemo();
      } else {
        const target = targets[pulseCount % targets.length];
        const client = CLIENTS[pulseCount % CLIENTS.length];
        if (target && client) {
          setLastLog(`${client.label} → ${target.label} · 200 OK · 0 drops`);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulseCount]);

  // SVG normalized coordinate system (0..920 x 0..276)
  const rowY = (idx: number, count: number) => {
    if (count <= 1) return 138;
    if (count === 2) return idx === 0 ? 84 : 192;
    return [46, 138, 230][idx] ?? 138;
  };

  const leftAnchorX = 224;
  const coreLeftX = 408;
  const coreRightX = 512;
  const centerY = 138;
  const rightAnchorX = 696;

  const leftPath = (idx: number) => {
    const y = rowY(idx, CLIENTS.length);
    if (y === centerY) return `M ${leftAnchorX} ${y} L ${coreLeftX} ${centerY}`;
    return `M ${leftAnchorX} ${y} C 330 ${y}, 344 ${centerY}, ${coreLeftX} ${centerY}`;
  };

  const rightPath = (idx: number) => {
    const y = rowY(idx, targets.length);
    if (y === centerY) return `M ${coreRightX} ${centerY} L ${rightAnchorX} ${y}`;
    return `M ${coreRightX} ${centerY} C 576 ${centerY}, 590 ${y}, ${rightAnchorX} ${y}`;
  };

  const deflectionPath =
    targets.length >= 2
      ? `M ${rightAnchorX - 4} ${rowY(0, targets.length) + 4} C ${rightAnchorX - 64} ${(rowY(0, targets.length) + rowY(1, targets.length)) / 2 - 14}, ${rightAnchorX - 64} ${(rowY(0, targets.length) + rowY(1, targets.length)) / 2 + 14}, ${rightAnchorX - 4} ${rowY(1, targets.length) - 4}`
      : '';

  const defaultLog = `${CLIENTS[0].label} → ${targets[0]?.label ?? 'Primary'} · 200 OK · 0 drops`;
  const activeLog = lastLog ?? defaultLog;

  return (
    <div className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-zinc-950/95 p-5">
      {/* Subtle crimson specular hairline */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-500/45 to-transparent" />

      {/* Header */}
      <div className="relative z-10 mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-zinc-100">Traffic River</h3>
            <span className="rounded-full border border-red-500/25 bg-red-500/10 px-2 py-0.5 font-mono text-[10px] font-medium text-red-400">
              IR · L0/L1/L2
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-zinc-500">
            Hover any node to isolate its optical path · Click Simulate Failover to watch live deflection
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={triggerFailoverDemo}
            disabled={targets.length < 2}
            className="omni-press inline-flex items-center gap-1.5 rounded-full border border-red-500/35 bg-red-500/10 px-3 py-1 text-[11px] font-medium text-red-300 hover:border-red-500/55 hover:bg-red-500/20 disabled:opacity-45"
          >
            <Zap className="h-3 w-3" />
            Simulate Failover
          </button>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-[11px] text-zinc-300">
            <span className="relative flex h-2 w-2">
              {!paused && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-65" />
              )}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${paused ? 'bg-zinc-500' : 'bg-emerald-400'}`} />
            </span>
            {paused ? 'Paused' : 'Live'}
          </span>
        </div>
      </div>

      {/* Optical SVG + Crisp Specular Cards Stage */}
      <div className="relative z-10 overflow-x-auto">
        <div className="relative mx-auto flex h-[276px] min-w-[780px] items-center justify-between">
          {/* Pure Retina Vector Waveguides */}
          <svg
            className="pointer-events-none absolute inset-0 h-full w-full"
            viewBox="0 0 920 276"
            preserveAspectRatio="none"
            fill="none"
            aria-hidden="true"
          >
            <defs>
              {CLIENTS.map((c, idx) => (
                <linearGradient key={c.id} id={`${uid}-in-${idx}`} x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor={c.color} stopOpacity="0.82" />
                  <stop offset="100%" stopColor="#ef4444" stopOpacity="0.95" />
                </linearGradient>
              ))}
              <linearGradient id={`${uid}-out-ok`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#ef4444" stopOpacity="0.85" />
                <stop offset="42%" stopColor="#10b981" stopOpacity="0.95" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="1" />
              </linearGradient>
              <linearGradient id={`${uid}-out-err`} x1="0" y1="0" x2="1" y2="0">
                <stop offset="0%" stopColor="#ef4444" stopOpacity="0.7" />
                <stop offset="100%" stopColor="#ef4444" stopOpacity="0.18" />
              </linearGradient>
              <filter id={`${uid}-glow`} x="-30%" y="-30%" width="160%" height="160%">
                <feGaussianBlur stdDeviation="2.1" result="b" />
                <feMerge>
                  <feMergeNode in="b" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Quiet Base Guide Rails */}
            {CLIENTS.map((c, idx) => (
              <path
                key={`base-l-${c.id}`}
                d={leftPath(idx)}
                stroke="currentColor"
                className="text-zinc-800"
                strokeWidth="1.5"
              />
            ))}
            {targets.map((t, idx) => (
              <path
                key={`base-r-${t.id}`}
                d={rightPath(idx)}
                stroke="currentColor"
                className="text-zinc-800"
                strokeWidth="1.5"
              />
            ))}

            {/* Animated Inbound Optical Streams */}
            {CLIENTS.map((c, idx) => {
              const dimmed = hoveredClient !== null && hoveredClient !== idx;
              return (
                <g key={`stream-l-${c.id}`} style={{ opacity: dimmed ? 0.16 : 1, transition: 'opacity 180ms ease' }}>
                  <path
                    d={leftPath(idx)}
                    stroke={`url(#${uid}-in-${idx})`}
                    strokeWidth={hoveredClient === idx ? 2.4 : 1.8}
                    className={`omni-flow-dash ${paused ? 'omni-flow-paused' : ''}`}
                    style={{ animationDelay: `${-idx * 0.48}s` }}
                  />
                  {!paused && (
                    <circle r={idx === 0 ? 3 : 2.5} fill={idx === 0 ? '#ffffff' : c.color} filter={`url(#${uid}-glow)`}>
                      <animateMotion
                        dur={`${2.0 + idx * 0.4}s`}
                        begin={`${idx * 0.55}s`}
                        repeatCount="indefinite"
                        path={leftPath(idx)}
                      />
                    </circle>
                  )}
                </g>
              );
            })}

            {/* Animated Outbound Optical Streams */}
            {targets.map((t, idx) => {
              const isPrimary = idx === 0;
              const isFailoverTarget = failoverActive && idx === 1;
              const isTripped = failoverActive && idx === 0;
              const isFocused = hoveredTarget === idx;
              const dimmed = hoveredTarget !== null && hoveredTarget !== idx;

              const baseOpacity = dimmed
                ? 0.14
                : isFocused || isFailoverTarget || (isPrimary && !failoverActive)
                  ? 1
                  : isTripped
                    ? 0.45
                    : idx === 1
                      ? 0.34
                      : 0.22;

              return (
                <g key={`stream-r-${t.id}`} style={{ opacity: baseOpacity, transition: 'opacity 200ms ease' }}>
                  <path
                    d={rightPath(idx)}
                    stroke={isTripped ? `url(#${uid}-out-err)` : `url(#${uid}-out-ok)`}
                    strokeWidth={isFocused || isFailoverTarget || (isPrimary && !failoverActive) ? 2.1 : 1.5}
                    className={`omni-flow-dash ${paused ? 'omni-flow-paused' : ''}`}
                  />
                  {!paused && ((isPrimary && !failoverActive) || isFailoverTarget) && (
                    <circle r={isFailoverTarget ? 3.5 : 3.2} fill="#34d399" filter={`url(#${uid}-glow)`}>
                      <animateMotion
                        dur={isFailoverTarget ? '1.05s' : '1.75s'}
                        repeatCount="indefinite"
                        path={rightPath(idx)}
                      />
                    </circle>
                  )}
                </g>
              );
            })}

            {/* Amber Deflection Arc (#1 -> #2) during Failover */}
            {deflectionPath && (
              <path
                d={deflectionPath}
                stroke="#f59e0b"
                strokeWidth="2.4"
                strokeLinecap="round"
                opacity={failoverActive ? 1 : 0}
                className={`omni-flow-dash-fast ${paused ? 'omni-flow-paused' : ''}`}
                filter={`url(#${uid}-glow)`}
                style={{ transition: 'opacity 200ms ease' }}
              />
            )}
          </svg>

          {/* Left Column: Client Ingress Cards */}
          <div className="z-10 w-[220px] space-y-3">
            {CLIENTS.map((client, idx) => {
              const Icon = client.icon;
              const active = hoveredClient === idx;
              return (
                <div
                  key={client.id}
                  onMouseEnter={() => setHoveredClient(idx)}
                  onMouseLeave={() => setHoveredClient(null)}
                  className={`cursor-pointer rounded-xl border bg-zinc-900/90 px-3.5 py-2.5 transition-[transform,border-color,opacity] duration-200 ${
                    active
                      ? '-translate-y-0.5 border-red-500/45'
                      : hoveredClient !== null
                        ? 'border-zinc-800/80 opacity-65'
                        : 'border-zinc-800/90 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
                      style={{
                        backgroundColor: `${client.color}18`,
                        borderColor: `${client.color}40`,
                        color: client.color,
                      }}
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium leading-tight text-zinc-100">
                        {client.label}
                      </div>
                      <div className="truncate font-mono text-[11px] text-zinc-500">{client.sub}</div>
                    </div>
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: client.color }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Center: Brushed-Metal Conic Core with Apex Bypass Brand Mark */}
          <div className="relative z-10 flex flex-col items-center">
            <AnimatePresence>
              {coreShock > 0 && (
                <motion.div
                  key={coreShock}
                  initial={{ scale: 0.94, opacity: 0.68 }}
                  animate={{ scale: 1.44, opacity: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.85, ease: [0.23, 1, 0.32, 1] }}
                  className="pointer-events-none absolute -inset-2 rounded-[30px] border border-red-500/60"
                />
              )}
            </AnimatePresence>

            <div
              className={`omni-core-ring flex h-[104px] w-[104px] flex-col items-center justify-center rounded-[26px] bg-zinc-950 shadow-[0_20px_48px_-18px_rgba(239,68,68,0.42)] ${
                paused ? 'omni-core-ring-paused' : ''
              }`}
            >
              <OmniBrandMark className="mb-1 h-11 w-11" />
              <span className="font-mono text-[10px] font-semibold tracking-[0.2em] text-zinc-100">
                OMNI
              </span>
            </div>

            <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-950 px-2.5 py-0.5 font-mono text-[10px]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  failoverActive ? 'bg-amber-400' : 'bg-emerald-400'
                }`}
              />
              <span className={failoverActive ? 'font-semibold text-amber-400' : 'text-emerald-400'}>
                {failoverActive ? 'L2 DEFLECTED' : 'HARD GUARD'}
              </span>
            </div>
          </div>

          {/* Right Column: Upstream Account Cards */}
          <div className="z-10 w-[220px] space-y-3">
            {targets.map((target, idx) => {
              const isTripped = failoverActive && idx === 0;
              const isServingL2 = failoverActive && idx === 1;
              const active = hoveredTarget === idx;
              const utilPct = Math.round(
                Math.min(100, Math.max(0, (target.utilization ?? (idx === 0 ? 0.03 : 0)) * 100))
              );
              const barPct = isServingL2 ? Math.max(utilPct, 64) : Math.max(utilPct, idx === 0 ? 28 : 6);

              const badgeText = isTripped
                ? '429 LIMIT'
                : isServingL2
                  ? 'SERVING L2'
                  : (target.status ?? (idx === 0 ? 'HEALTHY' : 'READY')).toUpperCase();

              return (
                <div
                  key={target.id}
                  onMouseEnter={() => setHoveredTarget(idx)}
                  onMouseLeave={() => setHoveredTarget(null)}
                  className={`cursor-pointer rounded-xl border bg-zinc-900/90 px-3.5 py-2.5 transition-[transform,border-color,opacity] duration-200 ${
                    isTripped
                      ? 'border-red-500/55'
                      : isServingL2
                        ? 'border-emerald-500/65'
                        : active
                          ? '-translate-y-0.5 border-emerald-500/45'
                          : hoveredTarget !== null
                            ? 'border-zinc-800/80 opacity-65'
                            : 'border-zinc-800/90 hover:border-zinc-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-zinc-100">{target.label}</span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                        isTripped
                          ? 'bg-red-500/15 text-red-400'
                          : isServingL2 || idx === 0
                            ? 'bg-emerald-500/12 text-emerald-400'
                            : 'bg-zinc-800 text-zinc-400'
                      }`}
                    >
                      {badgeText}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-zinc-800">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          isTripped ? 'bg-red-500' : 'bg-emerald-400'
                        }`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                    <span className="font-mono text-[10px] tabular-nums text-zinc-500">{utilPct}%</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Compact Live Routing Log Strip */}
      <div className="relative z-10 mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800/80 pt-3 font-mono text-[11px]">
        <span className="flex min-w-0 items-center gap-2 truncate">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              failoverActive ? 'bg-amber-400' : 'bg-emerald-400'
            }`}
          />
          <span className={`truncate ${failoverActive ? 'font-medium text-amber-400' : 'text-zinc-400'}`}>
            {activeLog}
          </span>
        </span>
        <span className="shrink-0 text-zinc-500">
          {targets.length} active lane{targets.length === 1 ? '' : 's'}
        </span>
      </div>
    </div>
  );
}
