interface OmniBrandMarkProps {
  className?: string;
}

/**
 * Apex Bypass — Signature Omni-RedRouter brand mark.
 * Theme-aware via CSS custom properties and remapped Tailwind zinc/red tokens.
 */
export function OmniBrandMark({ className = 'h-8 w-8' }: OmniBrandMarkProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="15"
        fill="var(--omni-surface)"
        stroke="var(--omni-border)"
        strokeWidth="2.5"
      />
      {/* Standby straight continuation */}
      <path
        d="M30 40H50"
        className="stroke-zinc-600"
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray="1 8"
      />
      {/* Ingress to breaker hub */}
      <path
        d="M13 40H29"
        className="stroke-zinc-100"
        strokeWidth="6"
        strokeLinecap="round"
      />
      {/* Crimson sharp reroute deflection */}
      <path
        d="M29 40L47 18"
        className="stroke-red-500"
        strokeWidth="6.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M36 17H48V29"
        className="stroke-red-500"
        strokeWidth="5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Breaker junction hub */}
      <circle cx="29" cy="40" r="6" className="fill-zinc-100" />
      <circle cx="29" cy="40" r="2.5" className="fill-red-500" />
    </svg>
  );
}
