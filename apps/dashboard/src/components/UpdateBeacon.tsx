import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  GitCommitHorizontal,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, type ChangelogEntry, type UpdateCheckResult, type UpdateJobState, type UpdateStatusResponse } from '../lib/api';

const ACTIVE_PHASES = new Set<UpdateJobState['phase']>([
  'backing_up',
  'fetching',
  'pulling',
  'installing',
  'building',
  'restarting',
]);

function parseCommitBadge(message: string): { kind: string | null; text: string; cls: string } {
  const m = message.match(/^(feat|fix|perf|refactor|docs|chore|test|style|ci|build)(?:\(([^)]+)\))?:\s*(.+)$/i);
  if (!m) return { kind: null, text: message, cls: '' };
  const rawKind = (m[1] ?? '').toLowerCase();
  const rest = m[3] ?? message;
  const clsMap: Record<string, string> = {
    feat: 'bg-emerald-500/15 text-emerald-300',
    fix: 'bg-amber-500/15 text-amber-300',
    perf: 'bg-sky-500/15 text-sky-300',
    refactor: 'bg-zinc-700/60 text-zinc-300',
    docs: 'bg-zinc-700/60 text-zinc-300',
    chore: 'bg-zinc-700/60 text-zinc-400',
  };
  return { kind: rawKind, text: rest, cls: clsMap[rawKind] ?? 'bg-zinc-700/60 text-zinc-300' };
}

export function UpdateChangelogView({ check }: { check: UpdateCheckResult }) {
  const noteLines = useMemo(() => {
    if (!check.releaseNotes) return [];
    return check.releaseNotes
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }, [check.releaseNotes]);

  return (
    <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg bg-zinc-950 p-3 text-xs">
      {noteLines.length > 0 && (
        <div className="space-y-1.5">
          {noteLines.map((line, i) => {
            if (line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')) {
              const heading = line.replace(/^#{1,3}\s+/, '');
              return (
                <div key={i} className="pt-1 font-semibold text-zinc-100 first:pt-0">
                  {heading}
                </div>
              );
            }
            if (line.startsWith('- ') || line.startsWith('* ')) {
              return (
                <div key={i} className="flex items-start gap-2 text-zinc-300">
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-red-400" />
                  <span className="leading-relaxed">{line.slice(2)}</span>
                </div>
              );
            }
            return (
              <p key={i} className="leading-relaxed text-zinc-300">
                {line}
              </p>
            );
          })}
        </div>
      )}

      {check.commits.length > 0 && (
        <div className={noteLines.length > 0 ? 'space-y-1.5 border-t border-zinc-800 pt-2' : 'space-y-1.5'}>
          {noteLines.length > 0 && <div className="text-[11px] font-medium text-zinc-400">Included commits</div>}
          {check.commits.map((c: ChangelogEntry, idx: number) => {
            const parsed = parseCommitBadge(c.message);
            return (
              <div key={`${c.sha ?? idx}-${idx}`} className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-1.5">
                  {parsed.kind ? (
                    <span className={`mt-0.5 shrink-0 rounded px-1.5 py-0.2 text-[10px] font-medium ${parsed.cls}`}>
                      {parsed.kind}
                    </span>
                  ) : (
                    <GitCommitHorizontal className="mt-0.5 h-3.5 w-3.5 shrink-0 text-zinc-500" />
                  )}
                  <span className="leading-snug text-zinc-200">{parsed.text}</span>
                </div>
                {c.sha && (
                  c.url ? (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 font-mono text-[10px] text-zinc-500 hover:text-zinc-200"
                    >
                      {c.sha}
                    </a>
                  ) : (
                    <span className="shrink-0 font-mono text-[10px] text-zinc-500">{c.sha}</span>
                  )
                )}
              </div>
            );
          })}
        </div>
      )}

      {noteLines.length === 0 && check.commits.length === 0 && (
        <p className="text-zinc-400">New update available on GitHub.</p>
      )}
    </div>
  );
}

export function UpdateProgressView({
  job,
  reconnecting,
  showLogs,
  onToggleLogs,
}: {
  job: UpdateJobState;
  reconnecting: boolean;
  showLogs: boolean;
  onToggleLogs: () => void;
}) {
  return (
    <div className="space-y-2.5">
      <div className="space-y-1.5 rounded-lg bg-zinc-950 p-3">
        {job.steps.map((s) => (
          <div key={s.id} className="flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              {s.status === 'done' && <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />}
              {s.status === 'running' && <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-red-400" />}
              {s.status === 'failed' && <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />}
              {s.status === 'pending' && <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-zinc-700" />}
              <span
                className={
                  s.status === 'done'
                    ? 'text-zinc-300'
                    : s.status === 'running'
                    ? 'font-medium text-zinc-100'
                    : s.status === 'failed'
                    ? 'font-medium text-amber-300'
                    : 'text-zinc-500'
                }
              >
                {s.label}
              </span>
            </div>
          </div>
        ))}
      </div>

      {reconnecting && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>Waiting for updated gateway to come back online...</span>
        </div>
      )}

      {job.error && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <div className="font-medium">{job.error}</div>
          {job.rolledBack && (
            <div className="mt-1 text-[11px] text-emerald-300">
              Automatic rollback succeeded. Your previous version and data are untouched.
            </div>
          )}
        </div>
      )}

      {job.logs.length > 0 && (
        <div>
          <button
            type="button"
            onClick={onToggleLogs}
            className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
          >
            <Terminal className="h-3 w-3" />
            {showLogs ? 'Hide update log' : `Show update log (${job.logs.length})`}
          </button>
          {showLogs && (
            <pre className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-2.5 font-mono text-[10px] text-zinc-300">
              {job.logs.join('\n')}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}

export function UpdateBeacon() {
  const qc = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [autoStash, setAutoStash] = useState(false);
  const [starting, setStarting] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [copiedDocker, setCopiedDocker] = useState(false);
  const prevStartedAtRef = useRef<number | null>(null);

  const statusQ = useQuery({
    queryKey: ['update-status'],
    queryFn: () => apiFetch<UpdateStatusResponse>('/api/admin/update/status'),
    refetchInterval: (query) => {
      const phase = query.state.data?.job.phase;
      if (phase && ACTIVE_PHASES.has(phase)) return 1200;
      return 60_000;
    },
  });

  // Listen to live SSE events so beacon pops in instantly when background check finds an update
  useEffect(() => {
    const es = new EventSource('/api/admin/events');
    const refresh = () => {
      void qc.invalidateQueries({ queryKey: ['update-status'] });
    };
    es.addEventListener('update.available', refresh);
    es.addEventListener('update.progress', refresh);
    return () => es.close();
  }, [qc]);

  const data = statusQ.data;
  const check = data?.check ?? null;
  const job = data?.job;
  const isUpdating = Boolean(job && ACTIVE_PHASES.has(job.phase));
  const isFailed = job?.phase === 'failed';

  // Auto-reconnect polling once gateway enters restarting phase
  useEffect(() => {
    if (job?.phase !== 'restarting' && !reconnecting) return;
    setReconnecting(true);
    setExpanded(true);

    let active = true;
    let sawOffline = false;
    const poll = async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (!res.ok) {
          sawOffline = true;
          return;
        }
        const h = (await res.json()) as { startedAt?: number; version?: string };
        if (!active) return;
        const restarted =
          (typeof h.startedAt === 'number' &&
            prevStartedAtRef.current !== null &&
            h.startedAt !== prevStartedAtRef.current) ||
          sawOffline;
        if (restarted) {
          toast.success(`Updated to Omni-RedRouter v${h.version ?? ''}`.trim());
          window.setTimeout(() => window.location.reload(), 650);
        }
      } catch {
        sawOffline = true;
      }
    };

    const timer = window.setInterval(() => void poll(), 1200);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [job?.phase, reconnecting]);

  const shouldShow = Boolean(
    reconnecting || isUpdating || isFailed || (check?.updateAvailable && !check.dismissed)
  );

  const handleApplyUpdate = async (stashOverride?: boolean) => {
    setStarting(true);
    setExpanded(true);
    try {
      const h = await apiFetch<{ startedAt?: number }>('/api/health').catch(() => ({ startedAt: undefined }));
      prevStartedAtRef.current = typeof h.startedAt === 'number' ? h.startedAt : null;

      await apiFetch('/api/admin/update/apply', {
        method: 'POST',
        body: JSON.stringify({ autoStash: stashOverride ?? autoStash }),
      });
      toast.info('Update started. Creating database snapshot...');
      void qc.invalidateQueries({ queryKey: ['update-status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not start update');
    } finally {
      setStarting(false);
    }
  };

  const handleDismiss = async () => {
    if (!check?.latestRef) {
      setExpanded(false);
      return;
    }
    try {
      await apiFetch('/api/admin/update/dismiss', {
        method: 'POST',
        body: JSON.stringify({ ref: check.latestRef }),
      });
      setExpanded(false);
      void qc.invalidateQueries({ queryKey: ['update-status'] });
      toast.info('Update reminder snoozed until next release');
    } catch {
      setExpanded(false);
    }
  };

  const dockerCmd = 'docker compose pull && docker compose up -d';

  const handleCopyDocker = async () => {
    try {
      await navigator.clipboard.writeText(dockerCmd);
      setCopiedDocker(true);
      toast.success('Copied Docker update command');
      window.setTimeout(() => setCopiedDocker(false), 1800);
    } catch {
      toast.error('Clipboard permission denied');
    }
  };

  const badgeLabel = useMemo(() => {
    if (reconnecting) return 'Reconnecting...';
    if (isUpdating) return 'Updating system...';
    if (isFailed) return 'Update paused';
    if (!check) return 'Update available';
    if (check.channel === 'release' && check.latestRef) return `Update ${check.latestRef}`;
    return `${check.aheadBy} new ${check.aheadBy === 1 ? 'update' : 'updates'}`;
  }, [check, isFailed, isUpdating, reconnecting]);

  return (
    <AnimatePresence>
      {shouldShow && (
        <motion.div
          key="omni-update-beacon"
          initial={{ opacity: 0, y: 24, scale: 0.92 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 18, scale: 0.94 }}
          transition={{ type: 'spring', stiffness: 420, damping: 30 }}
          className="fixed right-5 bottom-5 z-50 flex flex-col items-end"
        >
          <AnimatePresence mode="wait">
            {expanded ? (
              <motion.div
                key="update-card"
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 10, scale: 0.96 }}
                transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
                className="w-[min(420px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-red-500/35 bg-zinc-900 shadow-[0_14px_40px_-14px_rgba(0,0,0,0.8)]"
              >
                {/* Header */}
                <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-red-500/15 text-red-400">
                      <ArrowUpCircle className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-zinc-100">
                        {check?.title ?? 'System update available'}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] text-zinc-400">
                        <span>v{check?.currentVersion ?? data?.currentVersion ?? '0.1.0'}</span>
                        <span>→</span>
                        <span className="text-red-300">{check?.latestRef ?? job?.targetRef ?? 'latest'}</span>
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {check?.releaseUrl && (
                      <a
                        href={check.releaseUrl}
                        target="_blank"
                        rel="noreferrer"
                        title="Open on GitHub"
                        aria-label="Open changelog on GitHub"
                        className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => setExpanded(false)}
                      aria-label="Collapse update panel"
                      className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </button>
                  </div>
                </div>

                {/* Body */}
                <div className="space-y-3 p-4">
                  {(isUpdating || isFailed || reconnecting) && job ? (
                    <UpdateProgressView
                      job={job}
                      reconnecting={reconnecting}
                      showLogs={showLogs}
                      onToggleLogs={() => setShowLogs((v) => !v)}
                    />
                  ) : (
                    check && <UpdateChangelogView check={check} />
                  )}

                  {/* Data safety guarantee */}
                  <div className="flex items-start gap-2 rounded-lg bg-zinc-950/80 px-3 py-2 text-[11px] text-zinc-400">
                    <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    <span>
                      Your accounts, SQLite database, limits, and custom plugins are automatically backed up and preserved.
                    </span>
                  </div>

                  {/* Dirty-tree retry helper */}
                  {isFailed && job && job.dirtyFiles.length > 0 && (
                    <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-300">
                      <input
                        type="checkbox"
                        checked={autoStash}
                        onChange={(e) => setAutoStash(e.target.checked)}
                        className="rounded border-zinc-700 accent-red-600"
                      />
                      Auto-stash local tracked edits before updating
                    </label>
                  )}

                  {/* Actions */}
                  {data?.installMode === 'docker' ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-[11px] text-zinc-200">
                        <span className="truncate">{dockerCmd}</span>
                        <button
                          type="button"
                          onClick={() => void handleCopyDocker()}
                          className="shrink-0 text-zinc-400 hover:text-zinc-100"
                          aria-label="Copy Docker command"
                        >
                          {copiedDocker ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                        </button>
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="button"
                          onClick={() => void handleDismiss()}
                          className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={isUpdating || reconnecting}
                        onClick={() => void handleDismiss()}
                        className="rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-200 disabled:opacity-40"
                      >
                        Later
                      </button>
                      <button
                        type="button"
                        disabled={starting || isUpdating || reconnecting || !data?.canSelfUpdate}
                        onClick={() => void handleApplyUpdate()}
                        className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                      >
                        {isUpdating || starting || reconnecting ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            Updating...
                          </>
                        ) : isFailed ? (
                          <>
                            <RefreshCw className="h-3.5 w-3.5" />
                            Retry update
                          </>
                        ) : (
                          <>
                            <ArrowUpCircle className="h-3.5 w-3.5" />
                            Update now
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="update-pill"
                initial={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.9 }}
                whileHover={{ y: -2 }}
                className="flex items-center gap-1 rounded-full border border-red-500/45 bg-zinc-900 py-1.5 pr-2 pl-2.5 shadow-[0_12px_36px_-16px_rgba(0,0,0,0.75)]"
              >
                <button
                  type="button"
                  onClick={() => setExpanded(true)}
                  className="omni-press flex items-center gap-2.5 text-left"
                >
                  {/* Animated procedural crimson radar beacon */}
                  <span className="relative flex h-7 w-7 shrink-0 items-center justify-center">
                    <svg viewBox="0 0 28 28" className="h-7 w-7" aria-hidden="true">
                      <circle
                        cx="14"
                        cy="14"
                        r="12"
                        fill="none"
                        stroke="rgba(239, 68, 68, 0.35)"
                        strokeWidth="1.5"
                        strokeDasharray="6 4"
                        className="emblem-spin-slow"
                        style={{ transformOrigin: '14px 14px' }}
                      />
                      <circle
                        cx="14"
                        cy="14"
                        r="9"
                        fill="rgba(239, 68, 68, 0.16)"
                        className="emblem-pulse-soft"
                      />
                      <path
                        d="M14 9.5v9M10.5 13l3.5-3.5L17.5 13"
                        fill="none"
                        stroke="#f87171"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        className="emblem-float"
                      />
                    </svg>
                  </span>
                  <div className="pr-1">
                    <div className="text-xs font-semibold text-zinc-100">{badgeLabel}</div>
                    <div className="text-[11px] text-zinc-400">
                      {isUpdating ? 'View live progress' : 'View changelog & update'}
                    </div>
                  </div>
                  <ChevronUp className="h-3.5 w-3.5 text-zinc-400" />
                </button>
                {!isUpdating && !reconnecting && (
                  <button
                    type="button"
                    onClick={() => void handleDismiss()}
                    aria-label="Snooze update notification"
                    className="ml-0.5 rounded-full p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
