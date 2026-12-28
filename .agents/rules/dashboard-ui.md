---
trigger: glob
globs: apps/dashboard/**
description: UI, styling, animation, and build rules for the Omni-RedRouter React dashboard.
---

# Dashboard UI & Motion Rules (`apps/dashboard`)

## Stack & Styling
- Stack: **React 19**, **Vite 6**, **Tailwind CSS v4**, **Motion** (`motion/react`), **Lucide React**, **Sonner**, **TanStack Query**, **React Flow**.
- Maintain the **Omni-RedRouter** dark-mode-first crimson/obsidian aesthetic (`--omni-red`, `--omni-bg`, `--omni-surface` in `apps/dashboard/src/index.css`).
- Every new surface, border, glow, or status color **must also be styled cleanly for Light Mode** (`html[data-theme="light"]`).

## Components & Interactions
- **Provider Icons**: Use `ProviderEmblem` (`apps/dashboard/src/components/ProviderEmblem.tsx`) for provider cards rather than hardcoding external brand SVGs/PNGs, so future built-in or YAML plugins work automatically with zero asset maintenance.
- **Account Health & Test Feedback**: Keep connection test feedback inline on `ConnectedAccountCard`—flowing gradient animation while testing, bright light-green (`OK`) or light-orange (`Failed`) gradient reveal with auto-dismissing result text, settling into adopted light-green (healthy) or light-orange (degraded/error) card colors.
- **Tactile Micro-Interactions**: Primary buttons (such as `+ Connect`) should provide responsive hover/press feedback (sheen, icon motion, spring press/ripple) without causing layout shift.
- **Accessibility**: Always respect `@media (prefers-reduced-motion: reduce)` for CSS keyframes and JS intervals/animations.

## Required Verification
- After editing any file in `apps/dashboard`, always run:
  1. `pnpm --filter @omni/dashboard typecheck`
  2. `pnpm --filter @omni/dashboard build`
  This ensures `apps/dashboard/dist` stays up to date when served directly by `@omni/gateway`.
