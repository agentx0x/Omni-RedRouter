import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Flame,
  Radio,
  ShieldCheck,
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
  workbuddy: '#38bdf8',
  wb: '#38bdf8',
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

const FALLBACK_COLORS = ['#38bdf8', '#10b981', '#a855f7', '#f97316', '#ec4899', '#06b6d4'];

const NORMAL_TOKENS = ['{fn}', 'tok', '0xA4', 'SSE', 'Δ12', 'json', 'ast', '200'];
const BLOCKED_TOKENS = ['429', 'HOLD', 'LIM', 'WAIT', '429', 'SYNC', 'HOLD', 'TRIP'];
const L2_TOKENS = ['L2', 'CONT', '0DRP', 'SSE', 'Δ11', 'SYNC', '200', 'LIVE'];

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
type DeckState = 'idle' | 'receiving' | 'winner' | 'blocked' | 'skipped';

/**
 * Tracks whether the dashboard is currently in Light Mode (`html[data-theme="light"]`)
 * and whether the user prefers reduced motion.
 */
function useStudioEnvironment() {
  const [isLight, setIsLight] = useState(() =>
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light'
  );
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  useEffect(() => {
    const html = document.documentElement;
    const syncTheme = () => setIsLight(html.getAttribute('data-theme') === 'light');
    syncTheme();
    const observer = new MutationObserver(syncTheme);
    observer.observe(html, { attributes: true, attributeFilter: ['data-theme'] });

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncMotion = () => setReducedMotion(mq.matches);
    mq.addEventListener('change', syncMotion);

    return () => {
      observer.disconnect();
      mq.removeEventListener('change', syncMotion);
    };
  }, []);

  return { isLight, reducedMotion };
}

/**
 * Studio-grade Canvas 2D Vertical Equalizer with floating peak-hold caps.
 * Renders crisp retina bars synchronized to deck state (active, clipping, standby).
 */
function SpectrumEqualizerCanvas({
  color,
  mode,
  burst,
  isLight,
  reducedMotion,
  seed = 0,
}: {
  color: string;
  mode: 'active' | 'clip' | 'standby';
  burst: boolean;
  isLight: boolean;
  reducedMotion: boolean;
  seed?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = 204;
    const height = 34;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const bars = 24;
    const peaks = new Float32Array(bars);
    let rafId = 0;

    const drawFrame = (sec: number) => {
      ctx.clearRect(0, 0, width, height);

      // Subtle studio trough grid line
      ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height * 0.5);
      ctx.lineTo(width, height * 0.5);
      ctx.stroke();

      const padX = 4;
      const bw = (width - padX * 2) / bars;

      for (let i = 0; i < bars; i++) {
        let level = 0.1;
        if (mode === 'active') {
          const speed = burst ? 8.8 : 4.8;
          const wave = Math.abs(
            Math.sin(sec * speed + i * 0.58 + seed) * 0.65 +
              Math.cos(sec * (speed * 0.62) - i * 0.34 + seed) * 0.35
          );
          level = reducedMotion ? 0.32 + ((i * 7) % 5) * 0.1 : 0.18 + 0.78 * wave;
        } else if (mode === 'clip') {
          const jitter = reducedMotion ? 0.85 : 0.72 + 0.28 * Math.abs(Math.sin(sec * 16 + i * 1.1));
          level = i % 3 === 0 ? jitter : jitter * 0.55;
        } else {
          level = reducedMotion ? 0.08 : 0.06 + 0.05 * Math.abs(Math.sin(sec * 1.8 + i * 0.4 + seed));
        }

        const bh = Math.max(2, level * (height - 7));
        const prevPeak = peaks[i] ?? 0;
        peaks[i] = bh >= prevPeak ? bh : Math.max(bh, prevPeak - 0.35);

        const x = padX + i * bw;
        const barW = Math.max(2, bw - 2);
        const y = height - 3 - bh;

        ctx.fillStyle = mode === 'standby'
          ? isLight
            ? 'rgba(100, 116, 139, 0.28)'
            : 'rgba(113, 113, 122, 0.35)'
          : color;
        ctx.fillRect(x, y, barW, bh);

        // Floating peak-hold cap when active or clipping
        if (mode !== 'standby') {
          const peakY = Math.max(2, height - 4 - (peaks[i] ?? bh));
          ctx.fillStyle = mode === 'clip'
            ? '#fca5a5'
            : isLight
              ? color
              : 'rgba(255, 255, 255, 0.75)';
          ctx.fillRect(x, peakY, barW, 1.5);
        }
      }
    };

    if (reducedMotion) {
      drawFrame(1.2);
      return;
    }

    const loop = (now: number) => {
      drawFrame(now / 1000);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [color, mode, burst, isLight, reducedMotion, seed]);

  return (
    <canvas
      ref={canvasRef}
      className="h-[34px] w-full block rounded-md border border-zinc-800/80 bg-zinc-950/85"
      aria-hidden="true"
    />
  );
}

/**
 * Glass SSE Token-Stream Ribbon connecting two studio decks.
 * Streams live monospace token chunks across two staggered lanes.
 */
function TokenStreamRibbon({
  label,
  color,
  mode,
  burst,
  isLight,
  reducedMotion,
  variant,
}: {
  label: string;
  color: string;
  mode: 'active' | 'blocked' | 'standby';
  burst: boolean;
  isLight: boolean;
  reducedMotion: boolean;
  variant: 'primary' | 'l2';
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = 148;
    const height = 48;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const tokens =
      mode === 'blocked' ? BLOCKED_TOKENS : variant === 'l2' ? L2_TOKENS : NORMAL_TOKENS;

    let rafId = 0;

    const drawFrame = (sec: number) => {
      ctx.clearRect(0, 0, width, height);

      // Subtle guide rail between the 2 lanes
      ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, height / 2);
      ctx.lineTo(width, height / 2);
      ctx.stroke();

      const speed =
        mode === 'standby'
          ? 12
          : mode === 'blocked'
            ? 18
            : burst
              ? 96
              : 54;

      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
      ctx.textBaseline = 'middle';

      for (let row = 0; row < 2; row++) {
        const cy = row === 0 ? 14 : 34;
        for (let i = 0; i < 4; i++) {
          const span = width + 52;
          const offset = reducedMotion ? i * 40 + row * 18 : i * 44 + sec * speed + row * 22;
          const x = (offset % span) - 42;
          const text = tokens[(i + row * 3) % tokens.length] ?? 'tok';

          const pillW = 36;
          const pillH = 15;
          const py = cy - pillH / 2;

          // Token pill background
          ctx.fillStyle =
            mode === 'standby'
              ? isLight
                ? 'rgba(100, 116, 139, 0.10)'
                : 'rgba(113, 113, 122, 0.14)'
              : `${color}${isLight ? '24' : '28'}`;
          ctx.beginPath();
          ctx.roundRect(x, py, pillW, pillH, 3);
          ctx.fill();

          // Crisp pill border when active
          if (mode !== 'standby') {
            ctx.strokeStyle = `${color}${isLight ? '66' : '55'}`;
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }

          // Monospace chunk label
          ctx.fillStyle =
            mode === 'standby'
              ? isLight
                ? '#64748b'
                : '#71717a'
              : color;
          ctx.fillText(text, x + 5, cy + 0.5);
        }
      }
    };

    if (reducedMotion) {
      drawFrame(0);
      return;
    }

    const loop = (now: number) => {
      drawFrame(now / 1000);
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [color, mode, burst, isLight, reducedMotion, variant]);

  return (
    <div className="flex w-32 shrink-0 flex-col items-center justify-center px-1.5 select-none sm:w-36">
      <span
        className={`mb-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wide transition-colors ${
          mode === 'active'
            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
            : mode === 'blocked'
              ? 'border-red-500/45 bg-red-500/10 text-red-300'
              : 'border-zinc-800 bg-zinc-950/80 text-zinc-400'
        }`}
        style={mode === 'active' ? { borderColor: `${color}66`, color } : undefined}
      >
        {label}
      </span>
      <canvas
        ref={canvasRef}
        className="h-[48px] w-full block rounded-lg border border-zinc-800/90 bg-zinc-950/90"
        aria-hidden="true"
      />
    </div>
  );
}

/**
 * Studio Deck Card for each fallback tier with live equalizer & state telemetry.
 */
function StudioTierDeck({
  tier,
  provider,
  model,
  color,
  accountsReady,
  state,
  subtitle,
  burst,
  isLight,
  reducedMotion,
}: {
  tier: number;
  provider: string;
  model: string;
  color: string;
  accountsReady: number;
  state: DeckState;
  subtitle: string;
  burst: boolean;
  isLight: boolean;
  reducedMotion: boolean;
}) {
  const activeColor =
    state === 'winner'
      ? '#10b981'
      : state === 'blocked'
        ? '#ef4444'
        : state === 'skipped'
          ? '#f59e0b'
          : color;

  const eqMode: 'active' | 'clip' | 'standby' =
    state === 'winner' || state === 'receiving'
      ? 'active'
      : state === 'blocked'
        ? 'clip'
        : tier === 1 && state === 'idle' && accountsReady > 0
          ? 'active'
          : 'standby';

  const initials = provider.slice(0, 2).toUpperCase();

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{
        opacity: state === 'skipped' ? 0.72 : 1,
        y: 0,
        scale: state === 'winner' || state === 'receiving' ? 1.015 : 1,
      }}
      transition={{ type: 'spring', duration: 0.34, bounce: 0 }}
      style={{
        borderColor:
          state === 'winner'
            ? 'rgba(16, 185, 129, 0.55)'
            : state === 'blocked'
              ? 'rgba(239, 68, 68, 0.55)'
              : state === 'receiving'
                ? `${color}77`
                : undefined,
      }}
      className="relative w-[240px] shrink-0 overflow-hidden rounded-xl border border-zinc-800/90 bg-zinc-900/85 p-3.5 transition-colors duration-200"
    >
      {/* Top hairline status bar */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-opacity duration-200"
        style={{
          backgroundColor: activeColor,
          opacity: state === 'idle' && eqMode === 'standby' ? 0.35 : 0.95,
        }}
      />

      {/* Deck Header: Tier + Status Tag */}
      <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
        <span className="font-semibold uppercase tracking-wider text-zinc-400">
          {tier === 1 ? 'Deck 1 · Primary' : `Deck ${tier} · Backup`}
        </span>

        {state === 'winner' ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 font-bold text-emerald-300 ring-1 ring-emerald-500/40">
            <CheckCircle2 className="h-3 w-3" /> ON AIR
          </span>
        ) : state === 'blocked' ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 font-bold text-red-300 ring-1 ring-red-500/40">
            <AlertTriangle className="h-3 w-3" /> CLIP 429
          </span>
        ) : state === 'receiving' ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 font-bold text-sky-300 ring-1 ring-sky-500/35">
            <Radio className="h-3 w-3" /> TRYING
          </span>
        ) : state === 'skipped' ? (
          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-bold text-amber-300 ring-1 ring-amber-500/35">
            MUTED
          </span>
        ) : (
          <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2 py-0.5 text-zinc-400">
            {accountsReady} acct
          </span>
        )}
      </div>

      {/* Provider Identity */}
      <div className="mt-2.5 flex items-center gap-2.5">
        <div
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-bold"
          style={{
            backgroundColor: `${activeColor}18`,
            borderColor: `${activeColor}50`,
            color: activeColor,
          }}
        >
          {initials}
        </div>
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold capitalize text-zinc-100">{provider}</div>
          <div className="truncate font-mono text-xs text-zinc-400" title={model}>
            {model}
          </div>
        </div>
      </div>

      {/* Live Studio Equalizer */}
      <div className="mt-3">
        <SpectrumEqualizerCanvas
          color={activeColor}
          mode={eqMode}
          burst={burst}
          isLight={isLight}
          reducedMotion={reducedMotion}
          seed={tier * 1.7}
        />
      </div>

      {/* Status Footer */}
      <div className="mt-2.5 flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[11px]">
        <span
          className={`truncate ${
            state === 'winner'
              ? 'font-medium text-emerald-300'
              : state === 'blocked'
                ? 'font-medium text-red-300'
                : state === 'skipped'
                  ? 'text-amber-300'
                  : 'text-zinc-400'
          }`}
          title={subtitle}
        >
          {subtitle}
        </span>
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
  const [burstMode, setBurstMode] = useState(false);
  const { isLight, reducedMotion } = useStudioEnvironment();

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
      const t = setTimeout(() => setSimPhase('t2_active'), 1150);
      return () => clearTimeout(t);
    }
    if (simPhase === 't2_active') {
      const t = setTimeout(() => setSimPhase('idle'), 3200);
      return () => clearTimeout(t);
    }
  }, [simPhase]);

  const phaseNarrative =
    simPhase === 'sending_t1'
      ? '1 / 3 · Streaming live SSE tokens to Deck 1 (Primary)...'
      : simPhase === 't1_blocked'
        ? '2 / 3 · Deck 1 clipped (429) — L2 crossfader holding buffer & splicing stream...'
        : simPhase === 't2_active'
          ? '3 / 3 · Deck 2 ON AIR — L2 stream continuation locked · 0 dropped tokens'
          : 'Live SSE token stream routes left-to-right with zero-drop L2 crossfade failover';

  const activeWinner = dryRunResult?.candidates[0];
  const effectiveBurst = burstMode || simPhase === 'sending_t1' || simPhase === 't2_active';

  // Compute crossfader position (0% = Tier 1, 50% = Splicing, 100% = Last / Winner Tier)
  const stepCount = Math.max(steps.length, 1);
  let faderPercent = 6;
  let faderTone: 'sky' | 'amber' | 'emerald' = 'sky';
  let faderStatus = 'HANDOFF: 0 DROPPED TOKENS';

  if (simPhase === 't1_blocked') {
    faderPercent = 50;
    faderTone = 'amber';
    faderStatus = 'L2 SPLICING STREAM...';
  } else if (simPhase === 't2_active') {
    faderPercent = stepCount > 1 ? Math.round((1 / (stepCount - 1)) * 100) : 92;
    faderTone = 'emerald';
    faderStatus = 'HANDOFF COMPLETE · 0 DROPS';
  } else if (activeWinner && stepCount > 1) {
    faderPercent = Math.max(6, Math.min(94, Math.round((activeWinner.stepIndex / (stepCount - 1)) * 100)));
    faderTone = activeWinner.stepIndex > 0 ? 'emerald' : 'sky';
    faderStatus = `LOCKED ON TIER ${activeWinner.stepIndex + 1} · ${activeWinner.label.toUpperCase()}`;
  }

  return (
    <div className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-zinc-950/95">
      {/* Top hairline crimson accent */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-red-500/45" />

      {/* Stage Header */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800/80 bg-zinc-900/50 px-5 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-red-400" />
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
              transition={{ duration: 0.16 }}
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

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setBurstMode((v) => !v)}
            className={`omni-press inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${
              burstMode
                ? 'border-amber-500/45 bg-amber-500/15 text-amber-300'
                : 'border-zinc-800 bg-zinc-900/80 text-zinc-400 hover:text-zinc-200'
            }`}
            title="Toggle high-throughput burst cadence"
          >
            <Flame className="h-3.5 w-3.5" />
            {burstMode ? 'Burst On' : 'Burst'}
          </button>

          <button
            type="button"
            onClick={runCinematicFailover}
            disabled={steps.length < 2 || simPhase !== 'idle'}
            className="omni-press inline-flex items-center gap-1.5 rounded-full border border-red-500/45 bg-red-500/15 px-3.5 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-500/25 disabled:opacity-50"
          >
            <Zap className={`h-3.5 w-3.5 ${simPhase !== 'idle' ? 'animate-pulse' : ''}`} />
            {simPhase === 'idle' ? 'Preview Failover' : 'Simulating...'}
          </button>
        </div>
      </div>

      {/* Horizontal Studio Deck & Token-Stream Stage */}
      <div className="relative z-10 overflow-x-auto px-5 py-6">
        <div className="mx-auto flex min-w-max items-center justify-center">
          {/* Entry Deck */}
          <div className="relative w-[228px] shrink-0 overflow-hidden rounded-xl border border-red-500/40 bg-zinc-900/90 p-3.5">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-red-500" />
            <div className="flex items-center justify-between font-mono text-[10px]">
              <span className="font-semibold uppercase tracking-wider text-red-400">SSE Stream In</span>
              <span className="text-zinc-500">HTTP/2</span>
            </div>

            <div className="mt-2.5 flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-red-500/40 bg-red-500/15 text-red-400">
                <Cpu className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <div className="truncate font-mono text-[13px] font-bold text-zinc-100">
                  combo/{comboName || 'coding-max'}
                </div>
                <div className="text-[11px] text-zinc-400">Ingress router</div>
              </div>
            </div>

            <div className="mt-3">
              <SpectrumEqualizerCanvas
                color="#ef4444"
                mode="active"
                burst={effectiveBurst}
                isLight={isLight}
                reducedMotion={reducedMotion}
                seed={0.4}
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between border-t border-zinc-800/80 pt-2 text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span className="capitalize">{strategy}</span>
              </span>
              <span className="rounded bg-zinc-950 px-1.5 py-0.5 font-mono text-[10px] text-zinc-400">
                sticky
              </span>
            </div>
          </div>

          {/* Token Stream Ribbons + Tier Decks */}
          {steps.map((step, idx) => {
            const parsed = parseStepTarget(step.target, idx);
            const accountsReady = connections.filter(
              (c) =>
                c.enabled &&
                (c.providerId === parsed.provider ||
                  (parsed.provider === 'wb' && c.providerId === 'workbuddy') ||
                  (parsed.provider === 'iw' && c.providerId === 'inferway'))
            ).length;

            let state: DeckState = 'idle';
            let subtitle = accountsReady > 0 ? 'Connected · ready for traffic' : 'Add account in Providers tab';

            if (simPhase !== 'idle') {
              if (idx === 0) {
                if (simPhase === 'sending_t1') {
                  state = 'receiving';
                  subtitle = 'Streaming live tokens...';
                } else if (simPhase === 't1_blocked') {
                  state = 'blocked';
                  subtitle = '429 limit hit · holding buffer';
                } else {
                  state = 'skipped';
                  subtitle = 'Muted · handed off via L2';
                }
              } else if (idx === 1 && simPhase === 't2_active') {
                state = 'winner';
                subtitle = 'L2 stream locked · 0 drops';
              } else if (idx === 1 && simPhase === 't1_blocked') {
                state = 'receiving';
                subtitle = 'Syncing L2 continuation...';
              }
            } else if (activeWinner && activeWinner.stepIndex === idx) {
              state = 'winner';
              subtitle = `${activeWinner.label} serving`;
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

            const ribbonMode: 'active' | 'blocked' | 'standby' =
              idx === 0
                ? simPhase === 't1_blocked'
                  ? 'blocked'
                  : simPhase === 't2_active'
                    ? 'standby'
                    : 'active'
                : idx === 1 && (simPhase === 't1_blocked' || simPhase === 't2_active')
                  ? 'active'
                  : state === 'winner'
                    ? 'active'
                    : 'standby';

            const ribbonColor =
              ribbonMode === 'blocked'
                ? '#ef4444'
                : idx > 0 && ribbonMode === 'active'
                  ? '#10b981'
                  : parsed.color;

            return (
              <div key={step.id} className="flex items-center">
                <TokenStreamRibbon
                  label={idx === 0 ? 'TOKEN STREAM' : 'L2 CONTINUATION'}
                  color={ribbonColor}
                  mode={ribbonMode}
                  burst={effectiveBurst}
                  isLight={isLight}
                  reducedMotion={reducedMotion}
                  variant={idx === 0 ? 'primary' : 'l2'}
                />
                <StudioTierDeck
                  tier={idx + 1}
                  provider={parsed.provider}
                  model={parsed.model}
                  color={parsed.color}
                  accountsReady={accountsReady}
                  state={state}
                  subtitle={subtitle}
                  burst={effectiveBurst}
                  isLight={isLight}
                  reducedMotion={reducedMotion}
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* Studio L2 Crossfader Footer (shown when failover chain has 2+ tiers) */}
      {steps.length >= 2 && (
        <div className="relative z-10 flex flex-wrap items-center gap-3 border-t border-zinc-800/80 bg-zinc-900/40 px-5 py-2.5 font-mono text-[10px]">
          <span className="shrink-0 font-semibold text-sky-400">
            DECK 1 ({parseStepTarget(steps[0]!.target, 0).provider.toUpperCase()})
          </span>

          <div className="relative h-2 min-w-[140px] flex-1 rounded-full border border-zinc-800 bg-zinc-950">
            <motion.div
              animate={{ width: `${Math.min(100, Math.max(8, faderPercent + 4))}%` }}
              transition={{ type: 'spring', stiffness: 220, damping: 26 }}
              className={`absolute inset-y-0 left-0 rounded-full ${
                faderTone === 'emerald'
                  ? 'bg-emerald-500/45'
                  : faderTone === 'amber'
                    ? 'bg-amber-500/50'
                    : 'bg-sky-500/40'
              }`}
            />
            <motion.div
              animate={{ left: `calc(${faderPercent}% - 10px)` }}
              transition={{ type: 'spring', stiffness: 220, damping: 26 }}
              className="absolute top-1/2 h-3.5 w-5 -translate-y-1/2 rounded border border-zinc-400 bg-zinc-100 shadow-sm"
            />
          </div>

          <span className="shrink-0 font-semibold text-emerald-400">
            DECK {steps.length} ({parseStepTarget(steps[steps.length - 1]!.target, steps.length - 1).provider.toUpperCase()})
          </span>

          <span
            className={`shrink-0 text-right font-semibold ${
              faderTone === 'emerald'
                ? 'text-emerald-400'
                : faderTone === 'amber'
                  ? 'text-amber-400'
                  : 'text-zinc-400'
            }`}
          >
            {faderStatus}
          </span>
        </div>
      )}
    </div>
  );
}
