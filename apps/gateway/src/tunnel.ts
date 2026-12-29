import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { OmniEventBus } from '@omni/core';
import { decryptJson, encryptJson, type OmniRepositories } from '@omni/db';
import type { ActiveTunnelInfo } from './security.ts';

function resolveTunnelBinary(bin: 'cloudflared' | 'tailscale'): string {
  const envOverride =
    bin === 'cloudflared' ? process.env.CLOUDFLARED_PATH?.trim() : process.env.TAILSCALE_PATH?.trim();
  if (envOverride && fs.existsSync(envOverride)) return envOverride;

  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = process.env.LOCALAPPDATA || '';
    if (bin === 'cloudflared') {
      candidates.push(
        path.join(pfx86, 'cloudflared', 'cloudflared.exe'),
        path.join(pf, 'cloudflared', 'cloudflared.exe'),
        ...(localAppData
          ? [
              path.join(localAppData, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
              path.join(localAppData, 'cloudflared', 'cloudflared.exe'),
            ]
          : [])
      );
    } else {
      candidates.push(
        path.join(pf, 'Tailscale', 'tailscale.exe'),
        path.join(pfx86, 'Tailscale', 'tailscale.exe'),
        ...(localAppData ? [path.join(localAppData, 'Tailscale', 'tailscale.exe')] : [])
      );
    }
  } else if (process.platform === 'darwin') {
    if (bin === 'cloudflared') {
      candidates.push('/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared');
    } else {
      candidates.push(
        '/opt/homebrew/bin/tailscale',
        '/usr/local/bin/tailscale',
        '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
      );
    }
  } else {
    candidates.push(`/usr/local/bin/${bin}`, `/usr/bin/${bin}`);
  }

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate;
  }
  return bin;
}

const execFileAsync = promisify(execFile);

export type TunnelMode =
  | 'cloudflare-quick'
  | 'cloudflare-named'
  | 'tailscale-serve'
  | 'tailscale-funnel';

export type TunnelState = 'stopped' | 'starting' | 'running' | 'error';

export interface TunnelCapabilities {
  cloudflared: {
    installed: boolean;
    version: string | null;
  };
  tailscale: {
    installed: boolean;
    version: string | null;
    loggedIn: boolean;
    dnsName: string | null;
    backendState: string | null;
  };
}

export interface TunnelStatusSnapshot {
  state: TunnelState;
  mode: TunnelMode | null;
  isPublic: boolean;
  publicUrl: string | null;
  hostname: string | null;
  targetPort: number;
  startedAt: number | null;
  pid: number | null;
  error: string | null;
  logs: string[];
  capabilities: TunnelCapabilities | null;
  hasSavedCloudflareToken: boolean;
  savedCloudflareHostname: string | null;
}

export interface StartTunnelOptions {
  mode: TunnelMode;
  port?: number;
  cloudflareToken?: string;
  cloudflareHostname?: string;
  saveToken?: boolean;
}

export type TunnelExecFn = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number }
) => Promise<{ stdout: string; stderr: string }>;

export type TunnelSpawnFn = (
  cmd: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv }
) => ChildProcess;

interface SavedTunnelConfig {
  cloudflareTokenEnc?: string;
  cloudflareHostname?: string;
}

const DEFAULT_EXEC: TunnelExecFn = async (cmd, args, opts) => {
  const res = await execFileAsync(cmd, args, {
    timeout: opts?.timeoutMs ?? 10_000,
    windowsHide: true,
    maxBuffer: 2 * 1024 * 1024,
  });
  return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
};

const DEFAULT_SPAWN: TunnelSpawnFn = (cmd, args, opts) =>
  spawn(cmd, args, {
    env: opts.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

const TRYCLOUDFLARE_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

export class TunnelService {
  private readonly repos: OmniRepositories;
  private readonly eventBus: OmniEventBus;
  private readonly masterKey: Buffer;
  private readonly execImpl: TunnelExecFn;
  private readonly spawnImpl: TunnelSpawnFn;
  private readonly useResolvedPaths: boolean;
  private targetPort: number;

  private state: TunnelState = 'stopped';
  private mode: TunnelMode | null = null;
  private isPublic = false;
  private publicUrl: string | null = null;
  private hostname: string | null = null;
  private startedAt: number | null = null;
  private child: ChildProcess | null = null;
  private error: string | null = null;
  private logs: string[] = [];
  private capabilities: TunnelCapabilities | null = null;

  constructor(opts: {
    repos: OmniRepositories;
    eventBus: OmniEventBus;
    masterKey: Buffer;
    port?: number;
    execImpl?: TunnelExecFn;
    spawnImpl?: TunnelSpawnFn;
  }) {
    this.repos = opts.repos;
    this.eventBus = opts.eventBus;
    this.masterKey = opts.masterKey;
    this.targetPort = opts.port ?? Number(process.env.PORT ?? 20128);
    this.execImpl = opts.execImpl ?? DEFAULT_EXEC;
    this.spawnImpl = opts.spawnImpl ?? DEFAULT_SPAWN;
    this.useResolvedPaths = !opts.execImpl && !opts.spawnImpl;
  }

  private bin(name: 'cloudflared' | 'tailscale'): string {
    return this.useResolvedPaths ? resolveTunnelBinary(name) : name;
  }

  setTargetPort(port: number): void {
    if (Number.isFinite(port) && port > 0) this.targetPort = port;
  }

  getActiveInfo(): ActiveTunnelInfo {
    return {
      running: this.state === 'running' || this.state === 'starting',
      mode: this.mode,
      isPublic: this.isPublic,
      publicUrl: this.publicUrl,
      hostname: this.hostname,
    };
  }

  isPublicTunnelActive(): boolean {
    return (this.state === 'running' || this.state === 'starting') && this.isPublic;
  }

  getStatus(): TunnelStatusSnapshot {
    const saved = this.getSavedConfig();
    return {
      state: this.state,
      mode: this.mode,
      isPublic: this.isPublic,
      publicUrl: this.publicUrl,
      hostname: this.hostname,
      targetPort: this.targetPort,
      startedAt: this.startedAt,
      pid: this.child?.pid ?? null,
      error: this.error,
      logs: [...this.logs],
      capabilities: this.capabilities,
      hasSavedCloudflareToken: Boolean(saved.cloudflareTokenEnc),
      savedCloudflareHostname: saved.cloudflareHostname ?? null,
    };
  }

  async detectCapabilities(): Promise<TunnelCapabilities> {
    const caps: TunnelCapabilities = {
      cloudflared: { installed: false, version: null },
      tailscale: { installed: false, version: null, loggedIn: false, dnsName: null, backendState: null },
    };

    try {
      const cf = await this.execImpl(this.bin('cloudflared'), ['--version'], { timeoutMs: 4000 });
      const line = `${cf.stdout} ${cf.stderr}`.trim().split(/\r?\n/)[0] ?? '';
      caps.cloudflared.installed = true;
      caps.cloudflared.version = line.slice(0, 80) || 'installed';
    } catch {
      caps.cloudflared.installed = false;
    }

    try {
      const tsVer = await this.execImpl(this.bin('tailscale'), ['version'], { timeoutMs: 4000 });
      caps.tailscale.installed = true;
      caps.tailscale.version = tsVer.stdout.trim().split(/\r?\n/)[0]?.slice(0, 60) ?? 'installed';
      try {
        const tsStat = await this.execImpl(this.bin('tailscale'), ['status', '--json'], { timeoutMs: 5000 });
        const parsed = JSON.parse(tsStat.stdout) as {
          BackendState?: string;
          Self?: { DNSName?: string; Online?: boolean };
        };
        caps.tailscale.backendState = parsed.BackendState ?? null;
        caps.tailscale.loggedIn = parsed.BackendState === 'Running';
        const rawDns = parsed.Self?.DNSName?.replace(/\.$/, '') ?? null;
        caps.tailscale.dnsName = rawDns || null;
      } catch {
        caps.tailscale.loggedIn = false;
      }
    } catch {
      caps.tailscale.installed = false;
    }

    this.capabilities = caps;
    return caps;
  }

  async start(opts: StartTunnelOptions): Promise<TunnelStatusSnapshot> {
    if (this.state === 'running' || this.state === 'starting') {
      await this.stop();
    }

    const port = opts.port ?? this.targetPort;
    this.targetPort = port;
    this.mode = opts.mode;
    this.isPublic = opts.mode !== 'tailscale-serve';
    this.error = null;
    this.publicUrl = null;
    this.hostname = null;
    this.logs = [];
    this.state = 'starting';
    this.startedAt = Date.now();
    this.emitStatus();

    try {
      if (opts.mode === 'cloudflare-quick') {
        await this.startCloudflareQuick(port);
      } else if (opts.mode === 'cloudflare-named') {
        await this.startCloudflareNamed(opts);
      } else if (opts.mode === 'tailscale-serve') {
        await this.startTailscale('serve', port);
      } else if (opts.mode === 'tailscale-funnel') {
        await this.startTailscale('funnel', port);
      }
      return this.getStatus();
    } catch (err) {
      this.state = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      this.pushLog(`Error: ${this.error}`);
      this.killChild();
      this.emitStatus();
      throw err;
    }
  }

  async stop(): Promise<TunnelStatusSnapshot> {
    const prevMode = this.mode;
    this.killChild();

    if (prevMode === 'tailscale-serve') {
      try {
        await this.execImpl(this.bin('tailscale'), ['serve', '--bg', 'off'], { timeoutMs: 6000 });
        this.pushLog('Stopped Tailscale Serve');
      } catch {
        try {
          await this.execImpl(this.bin('tailscale'), ['serve', 'reset'], { timeoutMs: 6000 });
        } catch {
          // ignore
        }
      }
    } else if (prevMode === 'tailscale-funnel') {
      try {
        await this.execImpl(this.bin('tailscale'), ['funnel', '--bg', 'off'], { timeoutMs: 6000 });
        this.pushLog('Stopped Tailscale Funnel');
      } catch {
        try {
          await this.execImpl(this.bin('tailscale'), ['funnel', 'reset'], { timeoutMs: 6000 });
        } catch {
          // ignore
        }
      }
    }

    this.state = 'stopped';
    this.mode = null;
    this.isPublic = false;
    this.publicUrl = null;
    this.hostname = null;
    this.startedAt = null;
    this.error = null;
    this.emitStatus();
    return this.getStatus();
  }

  clearSavedCloudflareToken(): void {
    this.repos.setSetting('tunnel_config', {});
  }

  close(): void {
    this.killChild();
  }

  private async startCloudflareQuick(port: number): Promise<void> {
    const url = `http://127.0.0.1:${port}`;
    this.pushLog(`Starting Cloudflare Quick Tunnel -> ${url}`);

    const child = this.spawnImpl(
      this.bin('cloudflared'),
      ['tunnel', '--no-autoupdate', '--url', url],
      { env: { ...process.env } }
    );
    this.child = child;

    const detectedUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('Timed out waiting for trycloudflare.com URL (is cloudflared installed and online?)'));
        }
      }, 20_000);

      const handleChunk = (buf: Buffer) => {
        const text = buf.toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          const clean = line.trim();
          if (clean) this.pushLog(clean);
          const m = clean.match(TRYCLOUDFLARE_RE);
          if (m && !settled) {
            settled = true;
            clearTimeout(timer);
            resolve(m[0]);
          }
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Failed to launch cloudflared: ${err.message}`));
        }
      });
      child.once('exit', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited prematurely (code ${code ?? 'unknown'})`));
        } else if (this.child === child) {
          this.child = null;
          if (this.state === 'running') {
            this.state = 'stopped';
            this.publicUrl = null;
            this.hostname = null;
            this.pushLog(`cloudflared exited (code ${code ?? 0})`);
            this.emitStatus();
          }
        }
      });
    });

    this.publicUrl = detectedUrl;
    this.hostname = new URL(detectedUrl).hostname;
    this.state = 'running';
    this.pushLog(`Cloudflare Quick Tunnel active: ${detectedUrl}`);
    this.emitStatus();
  }

  private async startCloudflareNamed(opts: StartTunnelOptions): Promise<void> {
    const saved = this.getSavedConfig();
    let token = opts.cloudflareToken?.trim() ?? '';
    if (!token && saved.cloudflareTokenEnc) {
      try {
        const dec = decryptJson<{ token?: string }>(saved.cloudflareTokenEnc, this.masterKey);
        token = dec.token ?? '';
      } catch {
        token = '';
      }
    }
    if (!token) {
      throw new Error('Cloudflare Tunnel token is required for Named Tunnel mode');
    }

    const rawHost = (opts.cloudflareHostname?.trim() || saved.cloudflareHostname || '').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (opts.saveToken !== false) {
      const nextSaved: SavedTunnelConfig = {
        cloudflareTokenEnc: encryptJson({ token }, this.masterKey),
        cloudflareHostname: rawHost || undefined,
      };
      this.repos.setSetting('tunnel_config', nextSaved);
    }

    this.pushLog(`Starting Cloudflare Named Tunnel${rawHost ? ` (${rawHost})` : ''}...`);
    // Pass token via TUNNEL_TOKEN env var so it never leaks in OS process command-line arguments
    const child = this.spawnImpl(this.bin('cloudflared'), ['tunnel', '--no-autoupdate', 'run'], {
      env: { ...process.env, TUNNEL_TOKEN: token },
    });
    this.child = child;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve();
        }
      }, 3000);

      const handleChunk = (buf: Buffer) => {
        for (const line of buf.toString('utf8').split(/\r?\n/)) {
          const clean = line.trim();
          if (!clean) continue;
          // Scrub token defensively if cloudflared ever echoes it
          this.pushLog(clean.replaceAll(token, '[REDACTED]'));
          if (/Registered tunnel connection/i.test(clean) && !settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);
      child.once('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Failed to launch cloudflared: ${err.message}`));
        }
      });
      child.once('exit', (code) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited with code ${code ?? 'unknown'}`));
        } else if (this.child === child) {
          this.child = null;
          if (this.state === 'running') {
            this.state = 'stopped';
            this.publicUrl = null;
            this.hostname = null;
            this.pushLog(`cloudflared exited (code ${code ?? 0})`);
            this.emitStatus();
          }
        }
      });
    });

    this.hostname = rawHost || null;
    this.publicUrl = rawHost ? `https://${rawHost}` : null;
    this.state = 'running';
    this.pushLog(`Cloudflare Named Tunnel running${this.publicUrl ? `: ${this.publicUrl}` : ''}`);
    this.emitStatus();
  }

  private async startTailscale(sub: 'serve' | 'funnel', port: number): Promise<void> {
    const caps = await this.detectCapabilities();
    if (!caps.tailscale.installed) {
      throw new Error('Tailscale CLI is not installed on this machine');
    }
    if (!caps.tailscale.loggedIn || !caps.tailscale.dnsName) {
      throw new Error('Tailscale is not logged in or MagicDNS is disabled. Run `tailscale up` first.');
    }

    const args =
      sub === 'serve'
        ? ['serve', '--bg', `http://127.0.0.1:${port}`]
        : ['funnel', '--bg', String(port)];
    this.pushLog(`Running: tailscale ${args.join(' ')}`);
    const res = await this.execImpl(this.bin('tailscale'), args, { timeoutMs: 12_000 });
    for (const line of `${res.stdout}\n${res.stderr}`.split(/\r?\n/)) {
      const clean = line.trim();
      if (clean) this.pushLog(clean);
    }

    this.hostname = caps.tailscale.dnsName;
    this.publicUrl = `https://${caps.tailscale.dnsName}`;
    this.state = 'running';
    this.pushLog(
      sub === 'serve'
        ? `Tailscale Serve (Private Tailnet) active: ${this.publicUrl}`
        : `Tailscale Funnel (Public HTTPS) active: ${this.publicUrl}`
    );
    this.emitStatus();
  }

  private getSavedConfig(): SavedTunnelConfig {
    return this.repos.getSetting<SavedTunnelConfig>('tunnel_config') ?? {};
  }

  private killChild(): void {
    if (!this.child) return;
    const proc = this.child;
    this.child = null;
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }

  private pushLog(line: string): void {
    this.logs.push(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
    if (this.logs.length > 60) this.logs.shift();
  }

  private emitStatus(): void {
    this.eventBus.emit({
      type: 'tunnel.status',
      ts: Date.now(),
      state: this.state,
      mode: this.mode,
      isPublic: this.isPublic,
      publicUrl: this.publicUrl,
      error: this.error,
    });
  }
}
