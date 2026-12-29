import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OmniEventBus } from '@omni/core';
import type { OmniDatabase, OmniRepositories } from '@omni/db';
import { getAppVersion, REPO_ROOT } from './version.ts';

const execFileAsync = promisify(execFile);

export type UpdateChannel = 'release' | 'commits';
export type InstallMode = 'git' | 'docker' | 'unknown';
export type UpdatePhase =
  | 'idle'
  | 'backing_up'
  | 'fetching'
  | 'pulling'
  | 'installing'
  | 'building'
  | 'restarting'
  | 'completed'
  | 'failed';

export interface ChangelogEntry {
  sha?: string;
  message: string;
  author?: string;
  date?: string;
  url?: string;
}

export interface UpdateCheckResult {
  checkedAt: number;
  currentVersion: string;
  currentCommit: string | null;
  currentBranch: string | null;
  installMode: InstallMode;
  canSelfUpdate: boolean;
  repo: string;
  updateAvailable: boolean;
  channel: UpdateChannel | null;
  latestRef: string | null;
  latestVersion: string | null;
  title: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;
  commits: ChangelogEntry[];
  aheadBy: number;
  dismissed: boolean;
  autoCheckEnabled: boolean;
  error: string | null;
}

export interface UpdateStepState {
  id: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
}

export interface UpdateJobState {
  phase: UpdatePhase;
  startedAt: number | null;
  finishedAt: number | null;
  targetRef: string | null;
  backupPath: string | null;
  previousCommit: string | null;
  rolledBack: boolean;
  dirtyFiles: string[];
  steps: UpdateStepState[];
  logs: string[];
  error: string | null;
}

export interface ExecCommandResult {
  stdout: string;
  stderr: string;
}

export type ExecCommandFn = (
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs?: number }
) => Promise<ExecCommandResult>;

export interface UpdateServiceOptions {
  db: OmniDatabase;
  repos: OmniRepositories;
  eventBus: OmniEventBus;
  dataDir: string;
  repoRoot?: string;
  repoSlug?: string;
  githubToken?: string;
  fetchImpl?: typeof globalThis.fetch;
  execImpl?: ExecCommandFn;
  installModeOverride?: InstallMode;
  onBeforeRestart?: () => Promise<void> | void;
}

export function compareSemver(a: string, b: string): number {
  const parse = (v: string) => {
    const clean = v.trim().replace(/^v/i, '');
    const [corePart = '0.0.0', prePart = ''] = clean.split('-', 2);
    const nums = corePart.split('.').map((n) => Number.parseInt(n, 10) || 0);
    return {
      major: nums[0] ?? 0,
      minor: nums[1] ?? 0,
      patch: nums[2] ?? 0,
      pre: prePart,
    };
  };
  const pa = parse(a);
  const pb = parse(b);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre !== pb.pre) return pa.pre > pb.pre ? 1 : -1;
  return 0;
}

export interface ExecCandidate {
  label: string;
  cmd: string;
  args: string[];
}

function quotePosixArg(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function isSpawnExecutionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = e.code;
  if (
    code === 'ENOEXEC' ||
    code === 'ENOENT' ||
    code === 'EACCES' ||
    code === 'EINVAL' ||
    code === 'UNKNOWN' ||
    code === 126 ||
    code === 127
  ) {
    return true;
  }
  const msg = typeof e.message === 'string' ? e.message : '';
  return /\b(ENOEXEC|ENOENT|EACCES|EINVAL|not recognized as an internal or external command|command not found|Exec format error)\b/i.test(
    msg
  );
}

export function buildPnpmCandidates(
  args: string[],
  opts: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    execPath?: string;
    existsSync?: (p: string) => boolean;
  } = {}
): ExecCandidate[] {
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  const execPath = opts.execPath ?? process.execPath;
  const exists = opts.existsSync ?? fs.existsSync;
  const isWin = platform === 'win32';
  const comSpec = env.ComSpec || env.COMSPEC || 'cmd.exe';
  const candidates: ExecCandidate[] = [];
  const seen = new Set<string>();

  const pushUnique = (c: ExecCandidate) => {
    const key = `${c.cmd}\0${c.args.join('\0')}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(c);
    }
  };

  // 1. Prefer the exact pnpm entrypoint that launched this process (`npm_execpath`)
  const npmExec = env.npm_execpath?.trim();
  if (npmExec && /pnpm/i.test(path.basename(npmExec)) && exists(npmExec)) {
    if (/\.(c|m)?js$/i.test(npmExec)) {
      pushUnique({ label: 'node(npm_execpath)', cmd: execPath, args: [npmExec, ...args] });
    } else if (isWin && /\.(cmd|bat)$/i.test(npmExec)) {
      pushUnique({ label: 'cmd(npm_execpath)', cmd: comSpec, args: ['/d', '/c', npmExec, ...args] });
    } else {
      pushUnique({ label: 'npm_execpath', cmd: npmExec, args });
    }
  }

  // 2. Locate `pnpm.cjs` relative to Node's prefix or APPDATA/PNPM_HOME and run directly via Node (immune to ENOEXEC)
  const nodeDir = path.dirname(execPath);
  const jsCandidates = [
    path.resolve(nodeDir, '../lib/node_modules/pnpm/bin/pnpm.cjs'),
    path.resolve(nodeDir, 'node_modules/pnpm/bin/pnpm.cjs'),
    ...(env.APPDATA ? [path.join(env.APPDATA, 'npm', 'node_modules', 'pnpm', 'bin', 'pnpm.cjs')] : []),
    ...(env.PNPM_HOME ? [path.join(env.PNPM_HOME, 'pnpm.cjs')] : []),
  ];
  for (const cjs of jsCandidates) {
    if (exists(cjs)) {
      pushUnique({ label: `node(${path.basename(cjs)})`, cmd: execPath, args: [cjs, ...args] });
    }
  }

  // 3. Direct `pnpm` binary / OS shell fallback (handles standalone pnpm.exe, pnpm.cmd, and POSIX shims)
  if (isWin) {
    pushUnique({ label: 'pnpm.exe', cmd: 'pnpm.exe', args });
    pushUnique({ label: 'cmd(pnpm)', cmd: comSpec, args: ['/d', '/c', 'pnpm', ...args] });
  } else {
    pushUnique({ label: 'pnpm', cmd: 'pnpm', args });
    const shCmd = ['pnpm', ...args].map(quotePosixArg).join(' ');
    pushUnique({ label: 'sh(pnpm)', cmd: '/bin/sh', args: ['-lc', shCmd] });
  }

  // 4. Node-bundled corepack fallback (ships with Node.js 22+)
  const corepackJs = [
    path.resolve(nodeDir, '../lib/node_modules/corepack/dist/corepack.js'),
    path.resolve(nodeDir, 'node_modules/corepack/dist/corepack.js'),
  ];
  for (const cp of corepackJs) {
    if (exists(cp)) {
      pushUnique({ label: 'node(corepack)', cmd: execPath, args: [cp, 'pnpm', ...args] });
    }
  }
  if (isWin) {
    pushUnique({ label: 'cmd(corepack)', cmd: comSpec, args: ['/d', '/c', 'corepack', 'pnpm', ...args] });
    pushUnique({ label: 'cmd(npx)', cmd: comSpec, args: ['/d', '/c', 'npx', '--yes', 'pnpm', ...args] });
  } else {
    pushUnique({ label: 'corepack', cmd: 'corepack', args: ['pnpm', ...args] });
    pushUnique({ label: 'npx(pnpm)', cmd: 'npx', args: ['--yes', 'pnpm', ...args] });
  }

  return candidates;
}

async function execOne(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs?: number }
): Promise<ExecCommandResult> {
  const { stdout, stderr } = await execFileAsync(cmd, args, {
    cwd: opts.cwd,
    timeout: opts.timeoutMs ?? 180_000,
    maxBuffer: 10 * 1024 * 1024,
    windowsHide: true,
    shell: false,
  });
  return { stdout: String(stdout ?? ''), stderr: String(stderr ?? '') };
}

async function defaultExecImpl(
  cmd: string,
  args: string[],
  opts: { cwd: string; timeoutMs?: number }
): Promise<ExecCommandResult> {
  if (cmd === 'pnpm') {
    const candidates = buildPnpmCandidates(args);
    let lastErr: unknown = null;
    for (const candidate of candidates) {
      try {
        return await execOne(candidate.cmd, candidate.args, opts);
      } catch (err) {
        if (!isSpawnExecutionError(err)) {
          throw err;
        }
        lastErr = err;
      }
    }
    const detail = lastErr instanceof Error ? lastErr.message : String(lastErr ?? 'unknown error');
    const wrapped = new Error(
      `Could not execute pnpm (${detail}). Ensure pnpm is installed for this OS/architecture (e.g. "npm i -g pnpm" or "corepack enable pnpm").`
    ) as Error & { code?: string };
    wrapped.code = 'ENOEXEC';
    throw wrapped;
  }

  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd)) {
    const comSpec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
    return execOne(comSpec, ['/d', '/c', cmd, ...args], opts);
  }

  return execOne(cmd, args, opts);
}

function createInitialSteps(): UpdateStepState[] {
  return [
    { id: 'backing_up', label: 'Snapshot SQLite database', status: 'pending' },
    { id: 'fetching', label: 'Fetch updates from GitHub', status: 'pending' },
    { id: 'pulling', label: 'Apply new version cleanly', status: 'pending' },
    { id: 'installing', label: 'Install dependencies', status: 'pending' },
    { id: 'building', label: 'Build dashboard bundle', status: 'pending' },
    { id: 'restarting', label: 'Restart gateway safely', status: 'pending' },
  ];
}

function createIdleJob(): UpdateJobState {
  return {
    phase: 'idle',
    startedAt: null,
    finishedAt: null,
    targetRef: null,
    backupPath: null,
    previousCommit: null,
    rolledBack: false,
    dirtyFiles: [],
    steps: createInitialSteps(),
    logs: [],
    error: null,
  };
}

export interface GitLsRemoteSummary {
  branchSha: string | null;
  latestTag: string | null;
  hasAnyRef: boolean;
}

export function parseGitLsRemote(stdout: string, branch = 'main'): GitLsRemoteSummary {
  let branchSha: string | null = null;
  const tags = new Set<string>();
  let hasAnyRef = false;
  const headRef = `refs/heads/${branch}`;
  const semverTagRe = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const sha = parts[0];
    const ref = parts[1];
    if (!sha || !ref || !/^[0-9a-f]{7,40}$/i.test(sha)) continue;
    hasAnyRef = true;
    if (ref === headRef) {
      branchSha = sha;
    } else if (ref.startsWith('refs/tags/')) {
      const tag = ref.slice('refs/tags/'.length).replace(/\^\{\}$/, '');
      if (semverTagRe.test(tag)) {
        tags.add(tag);
      }
    }
  }

  let latestTag: string | null = null;
  for (const tag of tags) {
    if (!latestTag || compareSemver(tag, latestTag) > 0) {
      latestTag = tag;
    }
  }

  return { branchSha, latestTag, hasAnyRef };
}

interface GitHubComparePayload {
  status?: string;
  ahead_by?: number;
  html_url?: string;
  commits?: Array<{
    sha?: string;
    html_url?: string;
    commit?: { message?: string; author?: { name?: string; date?: string } };
  }>;
}

export class UpdateService {
  private readonly db: OmniDatabase;
  private readonly repos: OmniRepositories;
  private readonly eventBus: OmniEventBus;
  private readonly dataDir: string;
  private readonly repoRoot: string;
  private readonly repoSlug: string;
  private readonly githubToken?: string;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly execImpl: ExecCommandFn;
  private readonly installModeOverride?: InstallMode;
  private onBeforeRestart?: () => Promise<void> | void;

  private lastCheck: UpdateCheckResult | null = null;
  private releaseEtag: string | null = null;
  private cachedReleasePayload: Record<string, unknown> | null = null;
  private release404CheckedAt = 0;
  private apiRateLimitResetAt = 0;
  private compareEtag: string | null = null;
  private cachedCompareCommit: string | null = null;
  private cachedComparePayload: GitHubComparePayload | null = null;
  private job: UpdateJobState = createIdleJob();
  private checkInFlight: Promise<UpdateCheckResult> | null = null;
  private pollingActive = false;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private intervalTimer: ReturnType<typeof setInterval> | null = null;

  constructor(opts: UpdateServiceOptions) {
    this.db = opts.db;
    this.repos = opts.repos;
    this.eventBus = opts.eventBus;
    this.dataDir = opts.dataDir;
    this.repoRoot = opts.repoRoot ?? REPO_ROOT;
    this.repoSlug = (opts.repoSlug ?? process.env.OMNI_UPDATE_REPO ?? 'agentx0x/Omni-RedRouter').trim();
    this.githubToken = opts.githubToken ?? process.env.GITHUB_TOKEN;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.execImpl = opts.execImpl ?? defaultExecImpl;
    this.installModeOverride = opts.installModeOverride;
    this.onBeforeRestart = opts.onBeforeRestart;
  }

  setRestartHandler(fn: () => Promise<void> | void): void {
    this.onBeforeRestart = fn;
  }

  isAutoCheckEnabled(): boolean {
    const saved = this.repos.getSetting<boolean>('update_auto_check');
    return saved !== false;
  }

  setAutoCheckEnabled(enabled: boolean): void {
    this.repos.setSetting('update_auto_check', enabled);
    if (this.lastCheck) {
      this.lastCheck = { ...this.lastCheck, autoCheckEnabled: enabled };
    }
    if (enabled && this.pollingActive) {
      this.triggerBackgroundRefreshIfStale(5 * 60_000);
    }
  }

  getDismissedRef(): string | null {
    return this.repos.getSetting<string>('update_dismissed_ref');
  }

  dismissUpdate(ref: string): void {
    const clean = ref.trim();
    if (!clean) return;
    this.repos.setSetting('update_dismissed_ref', clean);
    if (this.lastCheck && this.lastCheck.latestRef === clean) {
      this.lastCheck = { ...this.lastCheck, dismissed: true };
    }
  }

  detectInstallMode(): InstallMode {
    if (this.installModeOverride) return this.installModeOverride;
    if (process.env.OMNI_INSTALL_MODE === 'docker' || fs.existsSync('/.dockerenv')) {
      return 'docker';
    }
    if (fs.existsSync(path.join(this.repoRoot, '.git'))) {
      return 'git';
    }
    return 'unknown';
  }

  getStatus(): {
    check: UpdateCheckResult | null;
    job: UpdateJobState;
    autoCheckEnabled: boolean;
    currentVersion: string;
    installMode: InstallMode;
    canSelfUpdate: boolean;
    repo: string;
  } {
    const installMode = this.detectInstallMode();
    return {
      check: this.lastCheck,
      job: { ...this.job, steps: this.job.steps.map((s) => ({ ...s })), logs: [...this.job.logs], dirtyFiles: [...this.job.dirtyFiles] },
      autoCheckEnabled: this.isAutoCheckEnabled(),
      currentVersion: getAppVersion(this.repoRoot),
      installMode,
      canSelfUpdate: installMode === 'git',
      repo: this.repoSlug,
    };
  }

  startBackgroundPolling(opts: { initialDelayMs?: number; intervalMs?: number } = {}): void {
    this.stopBackgroundPolling();
    this.pollingActive = true;
    const envInterval = Number(process.env.OMNI_UPDATE_INTERVAL_MS);
    const defaultIntervalMs =
      Number.isFinite(envInterval) && envInterval >= 60_000 ? envInterval : 60 * 60_000;
    const initialDelay = opts.initialDelayMs ?? 10_000;
    const intervalMs = opts.intervalMs ?? defaultIntervalMs;

    this.startupTimer = setTimeout(() => {
      if (this.isAutoCheckEnabled()) {
        void this.checkForUpdates().catch(() => {});
      }
    }, initialDelay);
    this.startupTimer.unref();

    this.intervalTimer = setInterval(() => {
      if (this.isAutoCheckEnabled()) {
        void this.checkForUpdates().catch(() => {});
      }
    }, intervalMs);
    this.intervalTimer.unref();
  }

  stopBackgroundPolling(): void {
    this.pollingActive = false;
    if (this.startupTimer) {
      clearTimeout(this.startupTimer);
      this.startupTimer = null;
    }
    if (this.intervalTimer) {
      clearInterval(this.intervalTimer);
      this.intervalTimer = null;
    }
  }

  /**
   * Non-blocking stale-while-revalidate refresh triggered when a client opens or focuses the dashboard.
   * Uses git ls-remote (zero REST API quota) for Git installs and ETag / redirect checks otherwise.
   */
  triggerBackgroundRefreshIfStale(maxAgeMs = 30 * 60_000, opts: { allowWhenPollingInactive?: boolean } = {}): boolean {
    if (!this.pollingActive && !opts.allowWhenPollingInactive) return false;
    if (!this.isAutoCheckEnabled()) return false;
    if (this.checkInFlight) return false;
    if (this.lastCheck && Date.now() - this.lastCheck.checkedAt < maxAgeMs) return false;
    void this.checkForUpdates().catch(() => {});
    return true;
  }

  private isApiRateLimited(): boolean {
    return this.apiRateLimitResetAt > Date.now();
  }

  private recordApiRateLimit(res: Response): boolean {
    if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const resetSec = Number.parseInt(res.headers.get('x-ratelimit-reset') ?? '', 10);
      const resetMs = Number.isFinite(resetSec) && resetSec > 0 ? resetSec * 1000 : Date.now() + 15 * 60_000;
      this.apiRateLimitResetAt = Math.max(resetMs, Date.now() + 60_000);
      return true;
    }
    return false;
  }

  private async hasLocalCommit(sha: string): Promise<boolean> {
    try {
      const res = await this.execImpl('git', ['cat-file', '-t', sha], { cwd: this.repoRoot, timeoutMs: 5_000 });
      return res.stdout.trim() === 'commit';
    } catch {
      return false;
    }
  }

  private async checkRemoteViaGit(branch: string): Promise<GitLsRemoteSummary | null> {
    try {
      const res = await this.execImpl('git', ['ls-remote', '--heads', '--tags', 'origin'], {
        cwd: this.repoRoot,
        timeoutMs: 15_000,
      });
      const parsed = parseGitLsRemote(res.stdout, branch);
      return parsed.hasAnyRef ? parsed : null;
    } catch {
      return null;
    }
  }

  /**
   * Token-free, zero-REST-API-quota release check using GitHub's web redirect on `/releases/latest`.
   */
  private async checkLatestReleaseViaWebRedirect(
    currentVersion: string
  ): Promise<{ resolved: boolean; latestTag: string | null }> {
    try {
      const webUrl = `https://github.com/${this.repoSlug}/releases/latest`;
      const res = await this.fetchImpl(webUrl, {
        method: 'HEAD',
        redirect: 'manual',
        headers: { 'User-Agent': `Omni-RedRouter/${currentVersion}` },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location') ?? '';
        const tagMatch = location.match(/\/releases\/tag\/([^/?#]+)/i);
        if (tagMatch?.[1]) {
          return { resolved: true, latestTag: decodeURIComponent(tagMatch[1]).trim() };
        }
        if (/\/releases\/?$/i.test(location)) {
          return { resolved: true, latestTag: null };
        }
      }
      if (res.status === 404) {
        return { resolved: true, latestTag: null };
      }
      return { resolved: false, latestTag: null };
    } catch {
      return { resolved: false, latestTag: null };
    }
  }

  private emitUpdateAvailable(result: UpdateCheckResult): void {
    if (!result.dismissed && result.latestRef && result.latestVersion && result.channel) {
      this.eventBus.emit({
        type: 'update.available',
        ts: Date.now(),
        latestRef: result.latestRef,
        latestVersion: result.latestVersion,
        channel: result.channel,
        aheadBy: result.aheadBy,
      });
    }
  }

  private async getLocalGitInfo(installMode: InstallMode): Promise<{ commit: string | null; fullCommit: string | null; branch: string | null }> {
    if (installMode !== 'git') return { commit: null, fullCommit: null, branch: null };
    try {
      const [revRes, branchRes] = await Promise.all([
        this.execImpl('git', ['rev-parse', 'HEAD'], { cwd: this.repoRoot, timeoutMs: 10_000 }),
        this.execImpl('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: this.repoRoot, timeoutMs: 10_000 }).catch(() => ({
          stdout: 'main',
          stderr: '',
        })),
      ]);
      const fullCommit = revRes.stdout.trim() || null;
      const commit = fullCommit ? fullCommit.slice(0, 7) : null;
      const rawBranch = branchRes.stdout.trim();
      const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : 'main';
      return { commit, fullCommit, branch };
    } catch {
      return { commit: null, fullCommit: null, branch: null };
    }
  }

  private githubHeaders(currentVersion: string, etag?: string | null): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': `Omni-RedRouter/${currentVersion}`,
    };
    if (this.githubToken) {
      headers.Authorization = `Bearer ${this.githubToken}`;
    }
    if (etag) {
      headers['If-None-Match'] = etag;
    }
    return headers;
  }

  async checkForUpdates(opts: { force?: boolean } = {}): Promise<UpdateCheckResult> {
    if (this.checkInFlight && !opts.force) {
      return this.checkInFlight;
    }
    const run = this.performCheck(opts.force === true).finally(() => {
      this.checkInFlight = null;
    });
    this.checkInFlight = run;
    return run;
  }

  private async performCheck(force: boolean): Promise<UpdateCheckResult> {
    const currentVersion = getAppVersion(this.repoRoot);
    const installMode = this.detectInstallMode();
    const canSelfUpdate = installMode === 'git';
    const gitInfo = await this.getLocalGitInfo(installMode);
    const autoCheckEnabled = this.isAutoCheckEnabled();
    const dismissedRef = this.getDismissedRef();

    const base: UpdateCheckResult = {
      checkedAt: Date.now(),
      currentVersion,
      currentCommit: gitInfo.commit,
      currentBranch: gitInfo.branch,
      installMode,
      canSelfUpdate,
      repo: this.repoSlug,
      updateAvailable: false,
      channel: null,
      latestRef: null,
      latestVersion: null,
      title: null,
      releaseUrl: `https://github.com/${this.repoSlug}`,
      publishedAt: null,
      releaseNotes: null,
      commits: [],
      aheadBy: 0,
      dismissed: false,
      autoCheckEnabled,
      error: null,
    };

    try {
      const targetBranch = 'main';

      // 0. Zero-API-quota fast path for Git installs: `git ls-remote` does not use GitHub's 60 req/hr REST API limit.
      if (installMode === 'git') {
        const gitRemote = await this.checkRemoteViaGit(targetBranch);
        if (gitRemote) {
          // 0a. Newer semver tag detected via git ls-remote
          if (gitRemote.latestTag && compareSemver(gitRemote.latestTag, currentVersion) > 0) {
            const tag = gitRemote.latestTag;
            const latestVer = tag.replace(/^v/i, '');
            const result: UpdateCheckResult = {
              ...base,
              updateAvailable: true,
              channel: 'release',
              latestRef: tag,
              latestVersion: latestVer,
              title: tag,
              releaseUrl: `https://github.com/${this.repoSlug}/releases/tag/${encodeURIComponent(tag)}`,
              publishedAt: null,
              releaseNotes: null,
              aheadBy: 1,
              dismissed: dismissedRef === tag,
              error: null,
            };

            // Best-effort enrichment from GitHub REST API (never fails the check if rate-limited)
            if (!this.isApiRateLimited()) {
              try {
                const relRes = await this.fetchImpl(
                  `https://api.github.com/repos/${this.repoSlug}/releases/tags/${encodeURIComponent(tag)}`,
                  { headers: this.githubHeaders(currentVersion) }
                );
                if (relRes.ok) {
                  const releaseData = (await relRes.json()) as Record<string, unknown>;
                  if (typeof releaseData.name === 'string' && releaseData.name.trim()) {
                    result.title = releaseData.name.trim();
                  }
                  if (typeof releaseData.html_url === 'string') result.releaseUrl = releaseData.html_url;
                  if (typeof releaseData.published_at === 'string') result.publishedAt = releaseData.published_at;
                  if (typeof releaseData.body === 'string') result.releaseNotes = releaseData.body.trim();
                } else {
                  this.recordApiRateLimit(relRes);
                }
              } catch {
                // Optional enrichment
              }
            }

            if (gitInfo.fullCommit && !this.isApiRateLimited()) {
              try {
                const cmpRes = await this.fetchImpl(
                  `https://api.github.com/repos/${this.repoSlug}/compare/${gitInfo.fullCommit}...${encodeURIComponent(tag)}`,
                  { headers: this.githubHeaders(currentVersion) }
                );
                if (cmpRes.ok) {
                  const cmp = (await cmpRes.json()) as GitHubComparePayload;
                  if (typeof cmp.ahead_by === 'number' && cmp.ahead_by > 0) result.aheadBy = cmp.ahead_by;
                  if (Array.isArray(cmp.commits)) {
                    result.commits = cmp.commits
                      .slice(-25)
                      .reverse()
                      .map((c) => ({
                        sha: c.sha?.slice(0, 7),
                        message: (c.commit?.message ?? '').split('\n')[0] ?? '',
                        author: c.commit?.author?.name,
                        date: c.commit?.author?.date,
                        url: c.html_url,
                      }))
                      .filter((c) => c.message.length > 0);
                  }
                } else {
                  this.recordApiRateLimit(cmpRes);
                }
              } catch {
                // Optional enrichment
              }
            }

            this.lastCheck = result;
            this.emitUpdateAvailable(result);
            return result;
          }

          // 0b. Compare remote main branch SHA against local HEAD with zero API calls
          if (gitRemote.branchSha && gitInfo.fullCommit) {
            if (gitRemote.branchSha === gitInfo.fullCommit || (await this.hasLocalCommit(gitRemote.branchSha))) {
              this.lastCheck = base;
              return base;
            }

            const fallbackSha = gitRemote.branchSha.slice(0, 7);
            const result: UpdateCheckResult = {
              ...base,
              updateAvailable: true,
              channel: 'commits',
              latestRef: fallbackSha,
              latestVersion: fallbackSha,
              title: `New updates available on ${targetBranch}`,
              releaseUrl: `https://github.com/${this.repoSlug}/commits/${targetBranch}`,
              publishedAt: null,
              releaseNotes: null,
              commits: [],
              aheadBy: 1,
              dismissed: dismissedRef === fallbackSha,
              error: null,
            };

            // Best-effort commit changelog enrichment (silently skipped if rate-limited)
            if (!this.isApiRateLimited()) {
              try {
                const sameCommit = this.cachedCompareCommit === gitInfo.fullCommit;
                const cmpRes = await this.fetchImpl(
                  `https://api.github.com/repos/${this.repoSlug}/compare/${gitInfo.fullCommit}...${targetBranch}`,
                  { headers: this.githubHeaders(currentVersion, !force && sameCommit ? this.compareEtag : null) }
                );
                let cmp: GitHubComparePayload | null = null;
                if (cmpRes.status === 304 && sameCommit && this.cachedComparePayload) {
                  cmp = this.cachedComparePayload;
                } else if (cmpRes.ok) {
                  cmp = (await cmpRes.json()) as GitHubComparePayload;
                  this.cachedCompareCommit = gitInfo.fullCommit;
                  this.cachedComparePayload = cmp;
                  this.compareEtag = cmpRes.headers.get('etag');
                } else {
                  this.recordApiRateLimit(cmpRes);
                }

                if (cmp) {
                  const aheadBy = Number(cmp.ahead_by ?? 0);
                  if (aheadBy > 0 && Array.isArray(cmp.commits) && cmp.commits.length > 0) {
                    const newest = cmp.commits[cmp.commits.length - 1]!;
                    const latestSha = (newest.sha ?? '').slice(0, 7) || fallbackSha;
                    result.latestRef = latestSha;
                    result.latestVersion = latestSha;
                    result.aheadBy = aheadBy;
                    result.title = `${aheadBy} new ${aheadBy === 1 ? 'update' : 'updates'} on ${targetBranch}`;
                    result.releaseUrl = cmp.html_url ?? result.releaseUrl;
                    result.publishedAt = newest.commit?.author?.date ?? null;
                    result.dismissed = dismissedRef === latestSha;
                    result.commits = cmp.commits
                      .slice(-25)
                      .reverse()
                      .map((c) => ({
                        sha: c.sha?.slice(0, 7),
                        message: (c.commit?.message ?? '').split('\n')[0] ?? '',
                        author: c.commit?.author?.name,
                        date: c.commit?.author?.date,
                        url: c.html_url,
                      }))
                      .filter((c) => c.message.length > 0);
                  }
                }
              } catch {
                // Optional enrichment
              }
            }

            this.lastCheck = result;
            this.emitUpdateAvailable(result);
            return result;
          }

          // Remote responded cleanly with refs and nothing is newer
          this.lastCheck = base;
          return base;
        }
      }

      // 1. Check latest GitHub Release (6-hour negative-cache on 404 to preserve REST API quota)
      let releaseData: Record<string, unknown> | null = null;
      let hitRateLimit = this.isApiRateLimited();
      const skipRelease404 =
        !force && this.release404CheckedAt > 0 && Date.now() - this.release404CheckedAt < 6 * 60 * 60_000;
      if (!skipRelease404 && !hitRateLimit) {
        const relUrl = `https://api.github.com/repos/${this.repoSlug}/releases/latest`;
        const relRes = await this.fetchImpl(relUrl, {
          headers: this.githubHeaders(currentVersion, force ? null : this.releaseEtag),
        });

        if (relRes.status === 304 && this.cachedReleasePayload) {
          releaseData = this.cachedReleasePayload;
        } else if (relRes.ok) {
          releaseData = (await relRes.json()) as Record<string, unknown>;
          this.cachedReleasePayload = releaseData;
          this.releaseEtag = relRes.headers.get('etag');
          this.release404CheckedAt = 0;
        } else if (relRes.status === 404) {
          this.release404CheckedAt = Date.now();
        } else if (this.recordApiRateLimit(relRes)) {
          hitRateLimit = true;
        }
      }

      // 1b. If REST API is rate-limited, fall back to token-free web redirect on `/releases/latest`
      if (hitRateLimit && !releaseData) {
        const webRelease = await this.checkLatestReleaseViaWebRedirect(currentVersion);
        if (webRelease.resolved) {
          if (webRelease.latestTag && compareSemver(webRelease.latestTag, currentVersion) > 0) {
            const tag = webRelease.latestTag;
            const latestVer = tag.replace(/^v/i, '');
            const result: UpdateCheckResult = {
              ...base,
              updateAvailable: true,
              channel: 'release',
              latestRef: tag,
              latestVersion: latestVer,
              title: tag,
              releaseUrl: `https://github.com/${this.repoSlug}/releases/tag/${encodeURIComponent(tag)}`,
              aheadBy: 1,
              dismissed: dismissedRef === tag,
              error: null,
            };
            this.lastCheck = result;
            this.emitUpdateAvailable(result);
            return result;
          }
          this.lastCheck = base;
          return base;
        }
        // If even the web redirect couldn't resolve, surface rate-limit only on explicit manual check
        if (!force && this.lastCheck && !this.lastCheck.error) {
          return this.lastCheck;
        }
        base.error = 'GitHub API rate limit reached. Try again shortly.';
        this.lastCheck = base;
        return base;
      }

      if (releaseData && typeof releaseData.tag_name === 'string') {
        const tag = releaseData.tag_name.trim();
        const latestVer = tag.replace(/^v/i, '');
        if (compareSemver(latestVer, currentVersion) > 0) {
          const result: UpdateCheckResult = {
            ...base,
            updateAvailable: true,
            channel: 'release',
            latestRef: tag,
            latestVersion: latestVer,
            title: typeof releaseData.name === 'string' && releaseData.name.trim() ? releaseData.name.trim() : tag,
            releaseUrl: typeof releaseData.html_url === 'string' ? releaseData.html_url : base.releaseUrl,
            publishedAt: typeof releaseData.published_at === 'string' ? releaseData.published_at : null,
            releaseNotes: typeof releaseData.body === 'string' ? releaseData.body.trim() : null,
            aheadBy: 1,
            dismissed: dismissedRef === tag,
          };

          // Best-effort: fetch commits between currentCommit and tag for extra context
          if (gitInfo.fullCommit && !this.isApiRateLimited()) {
            try {
              const cmpRes = await this.fetchImpl(
                `https://api.github.com/repos/${this.repoSlug}/compare/${gitInfo.fullCommit}...${encodeURIComponent(tag)}`,
                { headers: this.githubHeaders(currentVersion) }
              );
              if (cmpRes.ok) {
                const cmp = (await cmpRes.json()) as {
                  ahead_by?: number;
                  commits?: Array<{
                    sha?: string;
                    html_url?: string;
                    commit?: { message?: string; author?: { name?: string; date?: string } };
                  }>;
                };
                if (typeof cmp.ahead_by === 'number' && cmp.ahead_by > 0) {
                  result.aheadBy = cmp.ahead_by;
                }
                if (Array.isArray(cmp.commits)) {
                  result.commits = cmp.commits
                    .slice(-25)
                    .reverse()
                    .map((c) => ({
                      sha: c.sha?.slice(0, 7),
                      message: (c.commit?.message ?? '').split('\n')[0] ?? '',
                      author: c.commit?.author?.name,
                      date: c.commit?.author?.date,
                      url: c.html_url,
                    }))
                    .filter((c) => c.message.length > 0);
                }
              } else {
                this.recordApiRateLimit(cmpRes);
              }
            } catch {
              // Supplemental commits are optional
            }
          }

          this.lastCheck = result;
          this.emitUpdateAvailable(result);
          return result;
        }
      }

      // 2. Fallback: compare local commit against origin main branch (with ETag 304 caching)
      if (gitInfo.fullCommit && !this.isApiRateLimited()) {
        const sameCommit = this.cachedCompareCommit === gitInfo.fullCommit;
        const cmpRes = await this.fetchImpl(
          `https://api.github.com/repos/${this.repoSlug}/compare/${gitInfo.fullCommit}...${targetBranch}`,
          { headers: this.githubHeaders(currentVersion, !force && sameCommit ? this.compareEtag : null) }
        );
        let cmp: GitHubComparePayload | null = null;

        if (cmpRes.status === 304 && sameCommit && this.cachedComparePayload) {
          cmp = this.cachedComparePayload;
        } else if (cmpRes.ok) {
          cmp = (await cmpRes.json()) as GitHubComparePayload;
          this.cachedCompareCommit = gitInfo.fullCommit;
          this.cachedComparePayload = cmp;
          this.compareEtag = cmpRes.headers.get('etag');
        } else if (this.recordApiRateLimit(cmpRes)) {
          if (!force && this.lastCheck && !this.lastCheck.error) {
            return this.lastCheck;
          }
          base.error = 'GitHub API rate limit reached. Try again shortly.';
        }

        if (cmp) {
          const aheadBy = Number(cmp.ahead_by ?? 0);
          if ((cmp.status === 'ahead' || cmp.status === 'diverged') && aheadBy > 0 && Array.isArray(cmp.commits) && cmp.commits.length > 0) {
            const newest = cmp.commits[cmp.commits.length - 1]!;
            const latestSha = (newest.sha ?? '').slice(0, 7);
            const commits: ChangelogEntry[] = cmp.commits
              .slice(-25)
              .reverse()
              .map((c) => ({
                sha: c.sha?.slice(0, 7),
                message: (c.commit?.message ?? '').split('\n')[0] ?? '',
                author: c.commit?.author?.name,
                date: c.commit?.author?.date,
                url: c.html_url,
              }))
              .filter((c) => c.message.length > 0);

            const result: UpdateCheckResult = {
              ...base,
              updateAvailable: true,
              channel: 'commits',
              latestRef: latestSha,
              latestVersion: latestSha,
              title: `${aheadBy} new ${aheadBy === 1 ? 'update' : 'updates'} on ${targetBranch}`,
              releaseUrl: cmp.html_url ?? `https://github.com/${this.repoSlug}/commits/${targetBranch}`,
              publishedAt: newest.commit?.author?.date ?? null,
              releaseNotes: null,
              commits,
              aheadBy,
              dismissed: dismissedRef === latestSha,
            };
            this.lastCheck = result;
            this.emitUpdateAvailable(result);
            return result;
          }
        }
      }

      this.lastCheck = base;
      return base;
    } catch (err) {
      base.error = err instanceof Error ? err.message : 'Failed to reach GitHub';
      this.lastCheck = base;
      return base;
    }
  }

  private updateStep(id: string, status: UpdateStepState['status']): void {
    this.job.steps = this.job.steps.map((s) => (s.id === id ? { ...s, status } : s));
  }

  private setPhase(phase: UpdatePhase, logLine?: string): void {
    this.job.phase = phase;
    if (logLine) {
      this.job.logs.push(`[${new Date().toISOString().slice(11, 19)}] ${logLine}`);
      if (this.job.logs.length > 80) this.job.logs.shift();
    }
    this.eventBus.emit({
      type: 'update.progress',
      ts: Date.now(),
      phase,
      error: this.job.error,
    });
  }

  private pruneOldBackups(backupsDir: string, keep = 10): void {
    try {
      if (!fs.existsSync(backupsDir)) return;
      const files = fs
        .readdirSync(backupsDir)
        .filter((f) => f.startsWith('omni-pre-update-') && f.endsWith('.sqlite'))
        .sort()
        .reverse();
      for (const old of files.slice(keep)) {
        fs.unlinkSync(path.join(backupsDir, old));
      }
    } catch {
      // Best-effort cleanup
    }
  }

  startApplyUpdate(opts: { autoStash?: boolean } = {}): { started: boolean; error?: string; job: UpdateJobState } {
    const activePhases: UpdatePhase[] = ['backing_up', 'fetching', 'pulling', 'installing', 'building', 'restarting'];
    if (activePhases.includes(this.job.phase)) {
      return { started: false, error: 'An update is already in progress', job: this.getStatus().job };
    }
    const installMode = this.detectInstallMode();
    if (installMode !== 'git') {
      return {
        started: false,
        error:
          installMode === 'docker'
            ? 'Docker installation detected. Run `docker compose pull && docker compose up -d` on the host to update safely.'
            : 'Self-update requires a Git clone installation.',
        job: this.getStatus().job,
      };
    }

    this.job = {
      ...createIdleJob(),
      phase: 'backing_up',
      startedAt: Date.now(),
      targetRef: this.lastCheck?.latestRef ?? 'origin/main',
    };

    void this.runApplyPipeline(opts.autoStash === true);
    return { started: true, job: this.getStatus().job };
  }

  async runApplyPipeline(autoStash = false): Promise<UpdateJobState> {
    let previousCommit: string | null = null;
    let didStash = false;
    let didPull = false;

    try {
      // Pre-flight: record current commit & check dirty tracked files
      const revRes = await this.execImpl('git', ['rev-parse', 'HEAD'], { cwd: this.repoRoot, timeoutMs: 10_000 });
      previousCommit = revRes.stdout.trim() || null;
      this.job.previousCommit = previousCommit;

      const statusRes = await this.execImpl('git', ['status', '--porcelain'], { cwd: this.repoRoot, timeoutMs: 10_000 });
      const dirtyTracked = statusRes.stdout
        .split(/\r?\n/)
        .map((l) => l.trimEnd())
        .filter((l) => l.length > 0 && !l.startsWith('??'));

      if (dirtyTracked.length > 0 && !autoStash) {
        this.job.dirtyFiles = dirtyTracked.slice(0, 12);
        throw new Error(
          `Local uncommitted changes detected in ${dirtyTracked.length} tracked file(s). Enable "Auto-stash local edits" to safely stash them before updating.`
        );
      }

      // Step 1: Atomic SQLite database backup (data/omni.sqlite + master.key + plugins are gitignored & preserved)
      this.updateStep('backing_up', 'running');
      this.setPhase('backing_up', 'Creating atomic pre-update SQLite backup...');
      if (this.db.dbPath !== ':memory:') {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const backupsDir = path.join(this.dataDir, 'backups');
        const backupFile = path.join(backupsDir, `omni-pre-update-${stamp}.sqlite`);
        this.db.backupToFile(backupFile);
        this.pruneOldBackups(backupsDir, 10);
        this.job.backupPath = backupFile;
        this.setPhase('backing_up', `Saved DB snapshot: ${path.basename(backupFile)}`);
      } else {
        this.setPhase('backing_up', 'In-memory DB detected; skipped file snapshot.');
      }
      this.updateStep('backing_up', 'done');

      // Step 2: Fetch from origin
      this.updateStep('fetching', 'running');
      this.setPhase('fetching', 'Fetching latest tags and commits from GitHub...');
      if (dirtyTracked.length > 0 && autoStash) {
        await this.execImpl('git', ['stash', 'push', '-m', `omni-auto-update-${Date.now()}`], {
          cwd: this.repoRoot,
          timeoutMs: 30_000,
        });
        didStash = true;
        this.setPhase('fetching', 'Stashed local tracked changes safely.');
      }
      await this.execImpl('git', ['fetch', 'origin', '--tags'], { cwd: this.repoRoot, timeoutMs: 60_000 });
      this.updateStep('fetching', 'done');

      // Step 3: Fast-forward pull / merge
      this.updateStep('pulling', 'running');
      const branch = this.lastCheck?.currentBranch || 'main';
      if (this.lastCheck?.channel === 'release' && this.lastCheck.latestRef) {
        this.setPhase('pulling', `Applying release ${this.lastCheck.latestRef}...`);
        try {
          await this.execImpl('git', ['merge', '--ff-only', this.lastCheck.latestRef], {
            cwd: this.repoRoot,
            timeoutMs: 60_000,
          });
        } catch {
          await this.execImpl('git', ['pull', '--ff-only', 'origin', branch], {
            cwd: this.repoRoot,
            timeoutMs: 60_000,
          });
        }
      } else {
        this.setPhase('pulling', `Fast-forwarding ${branch} from origin/${branch}...`);
        await this.execImpl('git', ['pull', '--ff-only', 'origin', branch], {
          cwd: this.repoRoot,
          timeoutMs: 60_000,
        });
      }
      didPull = true;
      this.updateStep('pulling', 'done');

      // Step 4: Install dependencies (skip cleanly if no package manifest / lockfile changed and node_modules exists)
      this.updateStep('installing', 'running');
      let shouldInstallDeps = true;
      if (previousCommit && fs.existsSync(path.join(this.repoRoot, 'node_modules'))) {
        try {
          const diffRes = await this.execImpl('git', ['diff', '--name-only', previousCommit, 'HEAD'], {
            cwd: this.repoRoot,
            timeoutMs: 15_000,
          });
          const changedFiles = diffRes.stdout
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          const depManifestChanged = changedFiles.some((f) =>
            /(^|\/)(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/.test(f)
          );
          if (changedFiles.length > 0 && !depManifestChanged) {
            shouldInstallDeps = false;
            this.setPhase('installing', 'Dependencies unchanged; skipped pnpm install.');
          }
        } catch {
          // Fall back to running pnpm install if git diff check fails
        }
      }

      if (shouldInstallDeps) {
        this.setPhase('installing', 'Installing updated workspace dependencies (pnpm install)...');
        try {
          await this.execImpl('pnpm', ['install', '--frozen-lockfile'], { cwd: this.repoRoot, timeoutMs: 300_000 });
        } catch (err) {
          if (isSpawnExecutionError(err)) {
            throw err;
          }
          this.setPhase('installing', 'Lockfile changed; running pnpm install...');
          await this.execImpl('pnpm', ['install'], { cwd: this.repoRoot, timeoutMs: 300_000 });
        }
      }
      this.updateStep('installing', 'done');

      // Step 5: Build dashboard static assets (falls back to direct Node + vite.js if pnpm cannot spawn)
      this.updateStep('building', 'running');
      this.setPhase('building', 'Building updated dashboard bundle...');
      try {
        await this.execImpl('pnpm', ['--filter', '@omni/dashboard', 'build'], { cwd: this.repoRoot, timeoutMs: 300_000 });
      } catch (err) {
        const dashDir = path.join(this.repoRoot, 'apps', 'dashboard');
        const viteBins = [
          path.join(dashDir, 'node_modules', 'vite', 'bin', 'vite.js'),
          path.join(this.repoRoot, 'node_modules', 'vite', 'bin', 'vite.js'),
        ];
        const viteBin = viteBins.find((p) => fs.existsSync(p));
        if (isSpawnExecutionError(err) && viteBin) {
          this.setPhase('building', 'pnpm unavailable; building dashboard directly with Node + Vite...');
          await this.execImpl(process.execPath, [viteBin, 'build'], { cwd: dashDir, timeoutMs: 300_000 });
        } else {
          throw err;
        }
      }
      this.updateStep('building', 'done');

      // Step 6: Graceful restart
      this.updateStep('restarting', 'running');
      this.setPhase('restarting', 'Update built successfully. Restarting gateway...');
      this.job.finishedAt = Date.now();

      if (this.onBeforeRestart) {
        // Give SSE & polling clients a brief window to receive the restarting phase
        await new Promise((r) => setTimeout(r, 350));
        await this.onBeforeRestart();
      } else {
        this.updateStep('restarting', 'done');
        this.setPhase('completed', 'Update completed.');
      }

      return this.getStatus().job;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.job.error = msg;
      this.job.finishedAt = Date.now();

      for (const step of this.job.steps) {
        if (step.status === 'running') step.status = 'failed';
      }

      // Automatic rollback so the gateway is never left in a half-updated state
      if (didPull && previousCommit) {
        try {
          this.setPhase('failed', `Update failed (${msg}). Rolling back to ${previousCommit.slice(0, 7)}...`);
          await this.execImpl('git', ['reset', '--hard', previousCommit], { cwd: this.repoRoot, timeoutMs: 30_000 });
          if (didStash) {
            await this.execImpl('git', ['stash', 'pop'], { cwd: this.repoRoot, timeoutMs: 30_000 }).catch(() => {});
          }
          this.job.rolledBack = true;
          this.setPhase('failed', 'Rollback succeeded. Your previous version and data remain intact.');
        } catch (rbErr) {
          this.setPhase('failed', `Rollback warning: ${rbErr instanceof Error ? rbErr.message : String(rbErr)}`);
        }
      } else {
        if (didStash) {
          await this.execImpl('git', ['stash', 'pop'], { cwd: this.repoRoot, timeoutMs: 30_000 }).catch(() => {});
        }
        this.setPhase('failed', `Update aborted: ${msg}`);
      }

      return this.getStatus().job;
    }
  }
}
