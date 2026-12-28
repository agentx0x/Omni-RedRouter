import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Radio,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';

export interface FlowStep {
  id: string;
  target: string;
}

export interface DryRunData {
  candidates: Array<{ connectionId: string; label: string; providerId: string; model: string; stepIndex: number }>;
  skipped: Array<{ connectionId: string; providerId: string; model: string; reason: string }>;
}

const PROVIDER_COLORS: Record<string, string> = {
  workbuddy: '#3b82f6',
  wb: '#3b82f6',
  inferway: '#10b981',
  iw: '#10b981',
  anthropic: '#f97316',
  'claude-code': '#f97316',
  openai: '#10a37f',
  codex: '#10a37f',
  glm: '#6366f1',
  minimax: '#f43f5e',
  kimi: '#8b5cf6',
  kiro: '#a855f7',
  opencode: '#14b8a6',
  gemini: '#38bdf8',
  deepseek: '#0ea5e9',
  openrouter: '#6366f1',
  groq: '#f97316',
  cerebras: '#ec4899',
};

const FALLBACK_COLORS = ['#3b82f6', '#10b981', '#a855f7', '#f97316', '#ec4899', '#06b6d4'];

function parseStepTarget(target: string, idx: number) {
  const slash = target.indexOf('/');
  if (slash <= 0) {
    return { provider: 'auto', model: target, color: FALLBACK_COLORS[idx % FALLBACK_COLORS.length]! };
  }
  const provider = target.slice(0, slash);
  const rawModel = target.slice(slash + 1);
  const model = rawModel.startsWith(`${provider}/`) ? rawModel.slice(provider.length + 1) : rawModel;
  const color = PROVIDER_COLORS[provider.toLowerCase()] ?? FALLBACK_COLORS[idx % FALLBACK_COLORS.length]!;
  return { provider, model, color };
}

type SimPhase = 'idle' | 'sending_t1' | 't1_blocked' | 't2_active';

/**
 * Silky Fiber-Optic Conduit connecting two nodes with GPU-composited light packets
 * and an above-beam label so nothing ever overlaps the animated energy stream.
 */
function EnergyConduit({
  label,
  color,
  boosted,
  failover,
  delay = 0,
}: {
  label: string;
  color: string;
  boosted: boolean;
  failover: boolean;
  delay?: number;
}) {
  return (
    <div className="relative flex w-28 shrink-0 flex-col items-center justify-center px-1 select-none sm:w-36">
      {/* Clean floating label ABOVE the beam */}
      <motion.span
        animate={{
          scale: boosted ? 1.05 : 1,
          borderColor: boosted ? `${color}88` : undefined,
        }}
        transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
        className={`mb-2.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide transition-colors ${
          boosted
            ? 'bg-zinc-950/95 text-zinc-100 shadow-sm'
            : 'border-zinc-800 bg-zinc-950/80 text-zinc-400'
        }`}
        style={boosted ? { borderColor: `${color}77`, color } : undefined}
      >
        {label}
      </motion.span>

      {/* Fiber-optic conduit track */}
      <div className="relative flex h-6 w-full items-center">
        {/* Soft outer aura ribbon */}
        <div
          className="absolute inset-x-0 h-[8px] rounded-full blur-[5px] transition-opacity duration-300"
          style={{
            background: `linear-gradient(90deg, ${color}18, ${color}66, ${color}18)`,
            opacity: boosted ? 0.95 : 0.3,
          }}
        />

        {/* Core precision glass rail */}
        <div
          className="relative h-[2.5px] w-full overflow-hidden rounded-full"
          style={{
            background: failover
              ? `repeating-linear-gradient(90deg, ${color}55 0 6px, transparent 6px 11px)`
              : `linear-gradient(90deg, ${color}40, ${color}99, ${color}40)`,
          }}
        >
          {/* Continuous silky light sweep */}
          <motion.div
            className="absolute inset-y-0 w-16 rounded-full"
            style={{
              background: `linear-gradient(90deg, transparent, ${color}, #ffffff, transparent)`,
            }}
            animate={{ x: ['-70px', '170px'] }}
            transition={{
              duration: boosted ? 0.95 : 2.2,
              repeat: Infinity,
              ease: 'linear',
              delay,
            }}
          />
        </div>

        {/* Glowing traveling energy orb (GPU transform) */}
        <motion.div
          className="pointer-events-none absolute left-0 h-2.5 w-2.5 rounded-full"
          style={{
            backgroundColor: '#ffffff',
            boxShadow: `0 0 12px 3px ${color}, 0 0 22px 5px ${color}88`,
          }}
          animate={{ x: [0, 128], opacity: [0, 1, 1, 0], scale: boosted ? [0.8, 1.25, 0.8] : [0.7, 1, 0.7] }}
          transition={{
            duration: boosted ? 0.9 : 2.1,
            repeat: Infinity,
            ease: [0.23, 1, 0.32, 1],
            delay,
          }}
        />
      </div>

      {/* Subtle directional chevron dots */}
      <div className="mt-1.5 flex items-center gap-1 opacity-45">
        {[0, 1, 2].map((d) => (
          <motion.span
            key={d}
            className="h-1 w-1 rounded-full"
            style={{ backgroundColor: color }}
            animate={{ opacity: [0.25, 1, 0.25] }}
            transition={{ duration: 1.2, repeat: Infinity, delay: d * 0.2 }}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Interactive spotlight-lit Tier Card with rich hover aura and animated phase badges.
 */
function AnimatedTierCard({
  tier,
  provider,
  model,
  color,
  accountsReady,
  state,
  subtitle,
}: {
  tier: number;
  provider: string;
  model: string;
  color: string;
  accountsReady: number;
  state: 'idle' | 'receiving' | 'winner' | 'blocked' | 'skipped';
  subtitle: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState(false);
  const [pos, setPos] = useState({ x: 120, y: 60 });

  const activeColor =
    state === 'winner' ? '#10b981' : state === 'blocked' ? '#ef4444' : state === 'skipped' ? '#f59e0b' : color;

  const initials = provider.slice(0, 2).toUpperCase();

  return (
    <motion.div
      ref={ref}
      layout
      initial={{ opacity: 0, y: 10, scale: 0.96 }}
      animate={{
        opacity: state === 'skipped' ? 0.72 : 1,
        y: 0,
        scale: state === 'winner' || state === 'receiving' ? 1.02 : 1,
      }}
      whileHover={{ y: -4 }}
      transition={{ type: 'spring', duration: 0.38, bounce: 0 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseMove={(e) => {
        const rect = ref.current?.getBoundingClientRect();
        if (!rect) return;
        setPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
      }}
      style={{
        borderColor: hovered || state !== 'idle' ? `${activeColor}88` : undefined,
        boxShadow:
          state === 'winner'
            ? `0 16px 40px -12px rgba(16,185,129,0.5), inset 0 1px 0 rgba(16,185,129,0.45)`
            : state === 'blocked'
              ? `0 16px 40px -12px rgba(239,68,68,0.5), inset 0 1px 0 rgba(239,68,68,0.45)`
              : hovered
                ? `0 16px 38px -14px ${activeColor}55, inset 0 1px 0 ${activeColor}40`
                : undefined,
      }}
      className="relative w-[244px] shrink-0 overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/90 to-zinc-950/95 p-4 transition-[border-color,box-shadow] duration-200"
    >
      {/* Cursor-tracking brand spotlight */}
      <div
        className="pointer-events-none absolute -inset-px transition-opacity duration-200"
        style={{
          opacity: hovered || state === 'winner' || state === 'blocked' ? 1 : 0,
          background: `radial-gradient(240px circle at ${pos.x}px ${pos.y}px, ${activeColor}26, transparent 70%)`,
        }}
      />

      {/* Glowing top accent beam */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[2.5px]"
        style={{ background: `linear-gradient(90deg, transparent, ${activeColor}, transparent)` }}
      />

      {/* Shockwave ripple on activation or failover block */}
      <AnimatePresence>
        {(state === 'winner' || state === 'blocked') && (
          <motion.div
            key={state}
            initial={{ opacity: 0.45, scale: 0.92 }}
            animate={{ opacity: 0, scale: 1.08 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.75, ease: [0.23, 1, 0.32, 1] }}
            className="pointer-events-none absolute inset-0 rounded-2xl border-2"
            style={{ borderColor: activeColor }}
          />
        )}
      </AnimatePresence>

      {/* Left & Right glowing port sockets */}
      <span
        className="absolute -left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-zinc-950"
        style={{ backgroundColor: activeColor, boxShadow: `0 0 10px ${activeColor}` }}
      />
      <span
        className="absolute -right-1.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full border-2 border-zinc-950 bg-zinc-700"
      />

      <div className="relative z-10">
        {/* Top row: Tier label + live status pill */}
        <div className="flex items-center justify-between gap-2">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-widest text-zinc-400">
            {tier === 1 ? 'Tier 1 · Primary' : `Tier ${tier} · Backup`}
          </span>

          {state === 'winner' ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-300 ring-1 ring-emerald-500/40">
              <CheckCircle2 className="h-3 w-3" /> SERVING
            </span>
          ) : state === 'blocked' ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-red-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-red-300 ring-1 ring-red-500/40">
              <AlertTriangle className="h-3 w-3" /> LIMIT HIT
            </span>
          ) : state === 'receiving' ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-300">
              <Radio className="h-3 w-3 animate-pulse" /> TRYING
            </span>
          ) : state === 'skipped' ? (
            <span className="rounded-full bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-300">
              SKIPPED
            </span>
          ) : (
            <span className="rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
              {accountsReady} acct
            </span>
          )}
        </div>

        {/* Provider Icon + Title */}
        <div className="mt-3 flex items-center gap-2.5">
          <div
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border font-mono text-xs font-bold"
            style={{
              backgroundColor: `${activeColor}1c`,
              borderColor: `${activeColor}55`,
              color: activeColor,
              boxShadow: hovered || state !== 'idle' ? `0 0 18px ${activeColor}40` : 'none',
            }}
          >
            {initials}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[15px] font-semibold capitalize text-zinc-100">{provider}</div>
            <div className="truncate font-mono text-xs text-zinc-400" title={model}>
              {model}
            </div>
          </div>
        </div>

        {/* Animated activity/status strip */}
        <div className="mt-3.5 border-t border-zinc-800/80 pt-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span
              className={
                state === 'winner'
                  ? 'font-medium text-emerald-300'
                  : state === 'blocked'
                    ? 'font-medium text-red-300'
                    : state === 'skipped'
                      ? 'text-amber-300'
                      : 'text-zinc-400'
              }
            >
              {subtitle}
            </span>
          </div>
          {/* Live streaming shimmer bar when winner */}
          {state === 'winner' && (
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-emerald-950">
              <motion.div
                className="h-full w-1/2 rounded-full bg-gradient-to-r from-transparent via-emerald-400 to-transparent"
                animate={{ x: ['-100%', '220%'] }}
                transition={{ duration: 1.1, repeat: Infinity, ease: 'linear' }}
              />
            </div>
          )}
        </div>
      </div>
    </motion.div>
  );
}

export function RouteFlowBuilder({
  comboName,
  strategy,
  steps,
  connections,
  dryRunResult,
}: {
  comboName: string;
  strategy: string;
  steps: FlowStep[];
  connections: Array<{ providerId: string; enabled: boolean }>;
  dryRunResult?: DryRunData | null;
}) {
  const [simPhase, setSimPhase] = useState<SimPhase>('idle');

  const runCinematicFailover = () => {
    if (steps.length < 2) return;
    setSimPhase('sending_t1');
  };

  useEffect(() => {
    if (simPhase === 'idle') return;
    if (simPhase === 'sending_t1') {
      const t = setTimeout(() => setSimPhase('t1_blocked'), 900);
      return () => clearTimeout(t);
    }
    if (simPhase === 't1_blocked') {
      const t = setTimeout(() => setSimPhase('t2_active'), 1100);
      return () => clearTimeout(t);
    }
    if (simPhase === 't2_active') {
      const t = setTimeout(() => setSimPhase('idle'), 2600);
      return () => clearTimeout(t);
    }
  }, [simPhase]);

  const phaseNarrative =
    simPhase === 'sending_t1'
      ? '1 / 3 · Dispatching request to Tier 1...'
      : simPhase === 't1_blocked'
        ? '2 / 3 · Tier 1 hit token limit — holding stream & deflecting safely...'
        : simPhase === 't2_active'
          ? '3 / 3 · Tier 2 took over seamlessly · 0 dropped tasks'
          : 'Traffic enters on the left and flows automatically to the first healthy account';

  const activeWinner = dryRunResult?.candidates[0];

  return (
    <div className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/85 via-zinc-950/95 to-zinc-950 shadow-[0_14px_44px_-16px_rgba(0,0,0,0.8)]">
      {/* Top specular crimson accent line */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-red-500/50 to-transparent" />
      <div className="pointer-events-none absolute left-1/3 top-1/2 h-52 w-72 -translate-y-1/2 rounded-full bg-red-500/[0.06] blur-3xl" />

      {/* Stage Header */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-900/40 px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-red-400" />
            <h3 className="text-sm font-semibold tracking-tight text-zinc-100">Live Fallback Pipeline</h3>
            <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
              {steps.length} tier{steps.length === 1 ? '' : 's'}
            </span>
          </div>
          <AnimatePresence mode="wait">
            <motion.p
              key={simPhase}
              initial={{ opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: 0.18 }}
              className={`mt-0.5 text-xs ${
                simPhase === 't2_active'
                  ? 'font-medium text-emerald-400'
                  : simPhase === 't1_blocked'
                    ? 'font-medium text-red-400'
                    : 'text-zinc-500'
              }`}
            >
              {phaseNarrative}
            </motion.p>
          </AnimatePresence>
        </div>

        <button
          type="button"
          onClick={runCinematicFailover}
          disabled={steps.length < 2 || simPhase !== 'idle'}
          className="omni-press inline-flex items-center gap-1.5 rounded-full border border-red-500/40 bg-red-500/15 px-3.5 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-50"
        >
          <Zap className={`h-3.5 w-3.5 ${simPhase !== 'idle' ? 'animate-pulse' : ''}`} />
          {simPhase === 'idle' ? 'Preview Failover' : 'Simulating...'}
        </button>
      </div>

      {/* Airy, Spacious Horizontal Animated Stage (zero overlapping controls!) */}
      <div className="relative z-10 overflow-x-auto px-6 py-8">
        <div className="mx-auto flex min-w-max items-center justify-center">
          {/* Entry Hub Card */}
          <motion.div
            whileHover={{ y: -3 }}
            transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
            className="relative w-[228px] shrink-0 overflow-hidden rounded-2xl border border-red-500/45 bg-gradient-to-b from-zinc-900/95 to-zinc-950 p-4 shadow-[0_12px_36px_-12px_rgba(239,68,68,0.35)]"
          >
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2.5px] bg-gradient-to-r from-transparent via-red-500 to-transparent" />
            <span className="absolute -right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 rounded-full border-2 border-zinc-950 bg-red-500 shadow-[0_0_12px_#ef4444]" />

            <div className="flex items-center gap-3">
              {/* Precision Rotating Mini Orbital Core */}
              <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
                <motion.div
                  animate={{ rotate: 360 }}
                  transition={{ duration: 16, repeat: Infinity, ease: 'linear' }}
                  className="absolute inset-0 rounded-full border border-dashed border-red-500/45"
                />
                <div className="flex h-8 w-8 items-center justify-center rounded-full border border-red-500/50 bg-red-500/15 text-red-400">
                  <Cpu className="h-4 w-4" />
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] font-semibold uppercase tracking-widest text-red-400">Entry Endpoint</div>
                <div className="truncate font-mono text-[13.5px] font-bold text-zinc-100">
                  combo/{comboName || 'coding-max'}
                </div>
              </div>
            </div>

            <div className="mt-3.5 flex items-center justify-between border-t border-zinc-800/80 pt-2.5 text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span className="capitalize">{strategy}</span>
              </span>
              <span className="rounded-full bg-zinc-900 px-2 py-0.5 font-mono text-[10px] text-zinc-400">
                sticky
              </span>
            </div>
          </motion.div>

          {/* Conduits + Animated Tier Cards */}
          {steps.map((step, idx) => {
            const parsed = parseStepTarget(step.target, idx);
            const accountsReady = connections.filter(
              (c) =>
                c.enabled &&
                (c.providerId === parsed.provider ||
                  (parsed.provider === 'wb' && c.providerId === 'workbuddy') ||
                  (parsed.provider === 'iw' && c.providerId === 'inferway'))
            ).length;

            let state: 'idle' | 'receiving' | 'winner' | 'blocked' | 'skipped' = 'idle';
            let subtitle = accountsReady > 0 ? 'Connected · ready for traffic' : 'Add account in Providers tab';

            if (simPhase !== 'idle') {
              if (idx === 0) {
                if (simPhase === 'sending_t1') {
                  state = 'receiving';
                  subtitle = 'Receiving incoming request...';
                } else {
                  state = 'blocked';
                  subtitle = 'Hard limit reached → deflecting';
                }
              } else if (idx === 1 && simPhase === 't2_active') {
                state = 'winner';
                subtitle = 'Took over seamlessly · streaming';
              }
            } else if (activeWinner && activeWinner.stepIndex === idx) {
              state = 'winner';
              subtitle = `✓ ${activeWinner.label} will answer`;
            } else if (dryRunResult) {
              const skip = dryRunResult.skipped.find((s) => s.providerId === parsed.provider);
              if (skip) {
                state = 'skipped';
                subtitle = skip.reason;
              } else if (accountsReady === 0) {
                state = 'skipped';
                subtitle = 'No account connected yet';
              }
            }

            const conduitBoosted =
              (idx === 0 && (simPhase === 'sending_t1' || state === 'winner')) ||
              (idx === 1 && (simPhase === 't1_blocked' || simPhase === 't2_active' || state === 'winner'));

            const conduitColor =
              state === 'winner'
                ? '#10b981'
                : idx === 0
                  ? simPhase === 't1_blocked'
                    ? '#ef4444'
                    : parsed.color
                  : simPhase === 't1_blocked' || simPhase === 't2_active'
                    ? '#10b981'
                    : '#f59e0b';

            return (
              <div key={step.id} className="flex items-center">
                <EnergyConduit
                  label={idx === 0 ? 'PRIMARY' : 'AUTO FAILOVER'}
                  color={conduitColor}
                  boosted={conduitBoosted}
                  failover={idx > 0}
                  delay={idx * 0.45}
                />
                <AnimatedTierCard
                  tier={idx + 1}
                  provider={parsed.provider}
                  model={parsed.model}
                  color={parsed.color}
                  accountsReady={accountsReady}
                  state={state}
                  subtitle={subtitle}
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
