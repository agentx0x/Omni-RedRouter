import { useEffect, useId, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';

export type EmblemKind =
  | 'skull-drip'
  | 'plasma-core'
  | 'sentinel-eye'
  | 'glitch-prism'
  | 'blood-eclipse'
  | 'neural-chip'
  | 'viper-fang'
  | 'cross-blade'
  | 'signal-vortex'
  | 'dark-flame'
  | 'hex-shield'
  | 'pulse-crown';

const EMBLEM_ORDER: EmblemKind[] = [
  'skull-drip',
  'plasma-core',
  'sentinel-eye',
  'glitch-prism',
  'blood-eclipse',
  'neural-chip',
  'viper-fang',
  'cross-blade',
  'signal-vortex',
  'dark-flame',
  'hex-shield',
  'pulse-crown',
];

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h >>> 0);
}

function EmblemGraphic({
  kind,
  accent,
  crimson,
  uid,
}: {
  kind: EmblemKind;
  accent: string;
  crimson: string;
  uid: string;
}) {
  switch (kind) {
    case 'skull-drip':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id={`${uid}-sk`} x1="6" y1="4" x2="30" y2="30" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor={accent} stopOpacity="0.95" />
              <stop offset="100%" stopColor="#f4f4f5" stopOpacity="0.88" />
            </linearGradient>
          </defs>
          {/* Cyber Skull Dome */}
          <path
            d="M18 4.5C11.4 4.5 7 9.1 7 15.2c0 3.3 1.4 6 3.5 7.7v3.4c0 1 .8 1.8 1.8 1.8h11.4c1 0 1.8-.8 1.8-1.8v-3.4c2.1-1.7 3.5-4.4 3.5-7.7C29 9.1 24.6 4.5 18 4.5Z"
            stroke={`url(#${uid}-sk)`}
            strokeWidth="1.7"
            fill={`${accent}14`}
          />
          {/* Glowing Eyes */}
          <ellipse cx="13.8" cy="15.5" rx="2.3" ry="2.6" fill={crimson} className="emblem-pulse-soft" />
          <ellipse cx="22.2" cy="15.5" rx="2.3" ry="2.6" fill={crimson} className="emblem-pulse-soft" />
          <circle cx="13.8" cy="15.1" r="0.9" fill="#fecaca" />
          <circle cx="22.2" cy="15.1" r="0.9" fill="#fecaca" />
          {/* Nose & Teeth */}
          <path d="M18 19.2l-1.3 2.2h2.6L18 19.2Z" fill={accent} opacity="0.85" />
          <path d="M14.5 24.2v3.6M18 24.2v3.6M21.5 24.2v3.6" stroke={accent} strokeWidth="1.35" strokeLinecap="round" opacity="0.7" />
          {/* Animated Crimson Blood Drops */}
          <path
            d="M12.2 21.8c0 1.5-1.1 2.7-1.1 3.7a1.1 1.1 0 0 0 2.2 0c0-1-1.1-2.2-1.1-3.7Z"
            fill={crimson}
            className="emblem-blood-drip"
          />
          <path
            d="M23.8 20.5c0 1.3-.9 2.3-.9 3.1a.9.9 0 0 0 1.8 0c0-.8-.9-1.8-.9-3.1Z"
            fill={crimson}
            className="emblem-blood-drip-delay"
          />
        </svg>
      );

    case 'plasma-core':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <g className="emblem-spin-slow" style={{ transformOrigin: '18px 18px' }}>
            <circle cx="18" cy="18" r="12.5" stroke={accent} strokeWidth="1.5" strokeDasharray="10 6" opacity="0.85" />
          </g>
          <g className="emblem-spin-reverse" style={{ transformOrigin: '18px 18px' }}>
            <circle cx="18" cy="18" r="8.2" stroke={crimson} strokeWidth="1.6" strokeDasharray="7 5" />
          </g>
          <circle cx="18" cy="18" r="4" fill={crimson} className="emblem-pulse-soft" />
          <circle cx="18" cy="18" r="1.7" fill="#fff1f2" />
        </svg>
      );

    case 'sentinel-eye':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <path
            d="M4.5 18C7.5 11.8 12.4 8.5 18 8.5s10.5 3.3 13.5 9.5c-3 6.2-7.9 9.5-13.5 9.5S7.5 24.2 4.5 18Z"
            stroke={accent}
            strokeWidth="1.7"
            fill={`${accent}14`}
          />
          <circle cx="18" cy="18" r="5.3" stroke={crimson} strokeWidth="1.6" />
          <circle cx="18" cy="18" r="2.4" fill={crimson} className="emblem-pulse-soft" />
          {/* Laser Scan Beam */}
          <line
            x1="8"
            y1="18"
            x2="28"
            y2="18"
            stroke={crimson}
            strokeWidth="1.3"
            strokeLinecap="round"
            className="emblem-scan-y"
          />
        </svg>
      );

    case 'glitch-prism':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <g className="emblem-float">
            <polygon
              points="18,4 29.5,14 18,32 6.5,14"
              stroke={accent}
              strokeWidth="1.6"
              fill={`${accent}16`}
            />
            <polygon
              points="18,4 24,14 18,27 12,14"
              stroke={crimson}
              strokeWidth="1.3"
              fill={`${crimson}22`}
              className="emblem-glitch-jitter"
            />
            <path d="M6.5 14h23" stroke={accent} strokeWidth="1.2" opacity="0.65" />
            <circle cx="18" cy="14" r="2" fill="#fda4af" className="emblem-pulse-soft" />
          </g>
        </svg>
      );

    case 'blood-eclipse':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <circle cx="18" cy="18" r="10.5" stroke={crimson} strokeWidth="1.6" className="emblem-pulse-soft" />
          <circle cx="18" cy="18" r="8" fill="#09090b" stroke={accent} strokeWidth="1.2" opacity="0.9" />
          <path d="M12.5 11.5a9 9 0 0 1 12.2 12.2" stroke={crimson} strokeWidth="2.1" strokeLinecap="round" />
          <g className="emblem-spin-slow" style={{ transformOrigin: '18px 18px' }}>
            <circle cx="18" cy="5.2" r="2" fill={crimson} />
            <circle cx="18" cy="30.8" r="1.4" fill={accent} />
          </g>
        </svg>
      );

    case 'neural-chip':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <rect x="10" y="10" width="16" height="16" rx="3.2" stroke={accent} strokeWidth="1.6" fill={`${accent}16`} />
          <rect x="14" y="14" width="8" height="8" rx="1.5" fill={`${crimson}38`} stroke={crimson} strokeWidth="1.3" className="emblem-pulse-soft" />
          {/* Pins */}
          <path
            d="M14 5v5M22 5v5M14 26v5M22 26v5M5 14h5M5 22h5M26 14h5M26 22h5"
            stroke={accent}
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity="0.8"
          />
          <circle cx="18" cy="18" r="1.8" fill={crimson} className="emblem-pulse-soft" />
        </svg>
      );

    case 'viper-fang':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <path
            d="M6.5 12.5C9.5 8 13.5 6 18 6s8.5 2 11.5 6.5"
            stroke={accent}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          {/* Left & Right Fangs */}
          <path d="M10.5 11.5l3.2 12.8 2.4-9.8" stroke={accent} strokeWidth="1.6" fill={`${accent}20`} strokeLinejoin="round" />
          <path d="M25.5 11.5l-3.2 12.8-2.4-9.8" stroke={accent} strokeWidth="1.6" fill={`${accent}20`} strokeLinejoin="round" />
          {/* Crimson Venom Drop */}
          <path
            d="M13.7 24.5c0 1.5-1.1 2.6-1.1 3.5a1.1 1.1 0 0 0 2.2 0c0-.9-1.1-2-1.1-3.5Z"
            fill={crimson}
            className="emblem-blood-drip"
          />
          <path
            d="M22.3 24.5c0 1.5-1.1 2.6-1.1 3.5a1.1 1.1 0 0 0 2.2 0c0-.9-1.1-2-1.1-3.5Z"
            fill={crimson}
            className="emblem-blood-drip-delay"
          />
        </svg>
      );

    case 'cross-blade':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <g className="emblem-spin-slow" style={{ transformOrigin: '18px 18px' }}>
            <path d="M18 4l3 10-3 4-3-4 3-10Z" fill={`${accent}28`} stroke={accent} strokeWidth="1.35" />
            <path d="M18 32l3-10-3-4-3 4 3 10Z" fill={`${accent}28`} stroke={accent} strokeWidth="1.35" />
            <path d="M4 18l10-3 4 3-4 3-10-3Z" fill={`${crimson}32`} stroke={crimson} strokeWidth="1.35" />
            <path d="M32 18l-10-3-4 3 4 3 10-3Z" fill={`${crimson}32`} stroke={crimson} strokeWidth="1.35" />
          </g>
          <circle cx="18" cy="18" r="2.8" fill={crimson} className="emblem-pulse-soft" />
        </svg>
      );

    case 'signal-vortex':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <g className="emblem-spin-slow" style={{ transformOrigin: '18px 18px' }}>
            <path d="M8.5 12A11.5 11.5 0 0 1 27.5 12" stroke={accent} strokeWidth="1.6" strokeLinecap="round" />
            <path d="M27.5 24A11.5 11.5 0 0 1 8.5 24" stroke={accent} strokeWidth="1.6" strokeLinecap="round" />
          </g>
          <g className="emblem-spin-reverse" style={{ transformOrigin: '18px 18px' }}>
            <path d="M12.2 14.5A7 7 0 0 1 23.8 14.5" stroke={crimson} strokeWidth="1.7" strokeLinecap="round" />
            <path d="M23.8 21.5A7 7 0 0 1 12.2 21.5" stroke={crimson} strokeWidth="1.7" strokeLinecap="round" />
          </g>
          <circle cx="18" cy="18" r="2.6" fill={crimson} className="emblem-pulse-soft" />
        </svg>
      );

    case 'dark-flame':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <path
            d="M18.5 4.5C21 10 27.5 13 27.5 20.5a9.5 9.5 0 0 1-19 0c0-4.4 2.5-7.6 4.8-10.2.2 2.4 1.2 3.8 2.4 4.2-.8-3.8.5-7.4 2.8-10Z"
            stroke={accent}
            strokeWidth="1.6"
            fill={`${accent}18`}
            className="emblem-float"
          />
          <path
            d="M18.3 15.5c1.8 2.4 4.2 4.2 4.2 7.2a4.5 4.5 0 0 1-9 0c0-2.1 1.2-3.8 2.5-5.1.3 1 .9 1.6 1.6 1.8-.3-1.4.1-2.8.7-3.9Z"
            fill={crimson}
            className="emblem-pulse-soft"
          />
        </svg>
      );

    case 'hex-shield':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <polygon
            points="18,4.5 29.5,11 29.5,25 18,31.5 6.5,25 6.5,11"
            stroke={accent}
            strokeWidth="1.6"
            fill={`${accent}15`}
          />
          <polygon
            points="18,10 24.5,13.8 24.5,22.2 18,26 11.5,22.2 11.5,13.8"
            stroke={crimson}
            strokeWidth="1.5"
            fill={`${crimson}24`}
            className="emblem-pulse-soft"
          />
          <path d="M18 10v16M11.5 13.8l13 8.4M24.5 13.8l-13 8.4" stroke={accent} strokeWidth="1" opacity="0.45" />
        </svg>
      );

    case 'pulse-crown':
      return (
        <svg viewBox="0 0 36 36" className="h-6 w-6 overflow-visible" fill="none" aria-hidden="true">
          <path
            d="M6.5 25.5L9 12l6.2 6.2L18 9.5l2.8 8.7L27 12l2.5 13.5H6.5Z"
            stroke={accent}
            strokeWidth="1.6"
            fill={`${accent}18`}
            strokeLinejoin="round"
          />
          <line x1="8" y1="28.5" x2="28" y2="28.5" stroke={crimson} strokeWidth="1.7" strokeLinecap="round" />
          <circle cx="18" cy="21.2" r="2.2" fill={crimson} className="emblem-pulse-soft" />
          <circle cx="18" cy="7.5" r="1.3" fill={crimson} />
          <circle cx="8.8" cy="10.2" r="1.1" fill={accent} />
          <circle cx="27.2" cy="10.2" r="1.1" fill={accent} />
        </svg>
      );
  }
}

export function ProviderEmblem({
  providerId,
  accent,
  hovered,
}: {
  providerId: string;
  accent: string;
  hovered: boolean;
}) {
  const uid = useId();
  const seed = hashString(providerId);
  const baseIdx = seed % EMBLEM_ORDER.length;
  const [step, setStep] = useState(0);
  const [morphing, setMorphing] = useState(false);

  // Staggered periodic morph so emblems subtly evolve over time without chaotic synchronized flipping
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }

    const cycleMs = 18000 + (seed % 11) * 2300; // 18s – 41s staggered per provider
    const initialDelayMs = 6000 + (seed % 17) * 1400;

    let intervalId: number | null = null;
    let glitchTimeoutId: number | null = null;

    const triggerMorph = () => {
      setMorphing(true);
      setStep((s) => (s + 1) % EMBLEM_ORDER.length);
      glitchTimeoutId = window.setTimeout(() => setMorphing(false), 480);
    };

    const startTimeoutId = window.setTimeout(() => {
      triggerMorph();
      intervalId = window.setInterval(triggerMorph, cycleMs);
    }, initialDelayMs);

    return () => {
      window.clearTimeout(startTimeoutId);
      if (intervalId !== null) window.clearInterval(intervalId);
      if (glitchTimeoutId !== null) window.clearTimeout(glitchTimeoutId);
    };
  }, [seed]);

  const currentKind = EMBLEM_ORDER[(baseIdx + step) % EMBLEM_ORDER.length]!;
  const crimson = '#f43f5e';

  return (
    <div
      className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border transition-all duration-300"
      style={{
        background: hovered
          ? `radial-gradient(circle at 35% 25%, ${crimson}30, ${accent}24 58%, rgba(9,9,11,0.92))`
          : `radial-gradient(circle at 35% 25%, ${crimson}18, ${accent}14 60%, rgba(9,9,11,0.85))`,
        borderColor: hovered ? `${accent}95` : `${accent}42`,
        boxShadow: hovered
          ? `0 0 20px -2px ${accent}55, 0 0 12px -4px ${crimson}66, inset 0 0 12px ${crimson}26`
          : `inset 0 0 10px ${accent}14`,
      }}
    >
      {/* Subtle scanline flash when morphing between emblems */}
      {morphing && (
        <div
          className="pointer-events-none absolute inset-0 z-20"
          style={{
            background:
              'repeating-linear-gradient(0deg, rgba(244,63,94,0.22) 0px, rgba(244,63,94,0.22) 1px, transparent 1px, transparent 3px)',
          }}
        />
      )}

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={currentKind}
          initial={{ opacity: 0, scale: 0.72, filter: 'blur(3px)' }}
          animate={{ opacity: 1, scale: hovered ? 1.08 : 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, scale: 1.16, filter: 'blur(3px)' }}
          transition={{ duration: 0.34, ease: [0.23, 1, 0.32, 1] }}
          className="relative z-10 flex items-center justify-center"
        >
          <EmblemGraphic kind={currentKind} accent={accent} crimson={crimson} uid={uid} />
        </motion.div>
      </AnimatePresence>
    </div>
  );
}
