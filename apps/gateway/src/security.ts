import dns from 'node:dns/promises';
import net from 'node:net';
import path from 'node:path';
import type { Context } from 'hono';

export type TrustProxyMode = 'auto' | 'cloudflare' | 'tailscale' | 'caddy' | 'none';
export type RequestPlane = 'loopback' | 'tailscale-private' | 'public-tunnel';
export type UserRole = 'admin' | 'operator' | 'viewer';

export interface SecurityConfig {
  /** Force API key authentication on all proxy surfaces even on localhost */
  requireApiKey: boolean;
  /** Allow Dashboard & /api/admin/* over public tunnels (default: false -> split-plane lock) */
  allowRemoteAdmin: boolean;
  /** Require TOTP 2FA on admin accounts when logging in or accessing admin over a public tunnel */
  require2faForRemoteAdmin: boolean;
  /** Reverse proxy header trust policy */
  trustProxy: TrustProxyMode;
  /** Additional permitted Host header values (for custom domains / VPS IP) */
  allowedHosts: string[];
  /** Additional permitted CORS origins */
  corsOrigins: string[];
  /** Allow YAML plugins / webhooks to target private/loopback IPs (default: false -> SSRF protection) */
  allowPrivateUrls: boolean;
  /** Max failed login attempts before lockout */
  maxLoginAttempts: number;
  /** Lockout duration in minutes */
  lockoutMinutes: number;
}

export const DEFAULT_SECURITY_CONFIG: SecurityConfig = {
  requireApiKey: true,
  allowRemoteAdmin: false,
  require2faForRemoteAdmin: true,
  trustProxy: 'auto',
  allowedHosts: [],
  corsOrigins: [],
  allowPrivateUrls: false,
  maxLoginAttempts: 5,
  lockoutMinutes: 15,
};

export interface ActiveTunnelInfo {
  running: boolean;
  mode: string | null;
  isPublic: boolean;
  publicUrl: string | null;
  hostname: string | null;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function normalizeHostname(rawHost: string | undefined | null): string {
  if (!rawHost) return '';
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const end = trimmed.indexOf(']');
    return end >= 0 ? trimmed.slice(0, end + 1) : trimmed;
  }
  const colon = trimmed.indexOf(':');
  return colon >= 0 ? trimmed.slice(0, colon) : trimmed;
}

export function isLoopbackHostname(host: string): boolean {
  const norm = normalizeHostname(host);
  return norm === '' || LOOPBACK_HOSTS.has(norm);
}

export function isHttpsRequest(c: Context): boolean {
  const proto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  if (c.req.header('cf-visitor')?.includes('"https"')) return true;
  if (c.req.header('tailscale-user-login') || c.req.header('tailscale-funnel-request')) return true;
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function resolveClientIp(c: Context, trustProxy: TrustProxyMode): string {
  if (trustProxy === 'cloudflare' || trustProxy === 'auto') {
    const cfIp = c.req.header('cf-connecting-ip')?.trim();
    if (cfIp) return cfIp;
  }
  if (trustProxy !== 'none') {
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first;
    }
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) return realIp;
  }
  // Hono node-server sets remote address on env.incoming.socket if available
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  const sockAddr = env?.incoming?.socket?.remoteAddress;
  if (sockAddr) return sockAddr.replace(/^::ffff:/, '');
  return '127.0.0.1';
}

export function classifyRequestPlane(
  c: Context,
  config: SecurityConfig,
  tunnel: ActiveTunnelInfo
): RequestPlane {
  const host = normalizeHostname(c.req.header('host'));
  const hasCf = Boolean(c.req.header('cf-connecting-ip') || c.req.header('cf-ray'));
  const hasTsFunnel = Boolean(c.req.header('tailscale-funnel-request'));
  const hasTsUser = Boolean(c.req.header('tailscale-user-login'));
  const hasForwarded = Boolean(c.req.header('x-forwarded-for') || c.req.header('x-forwarded-host'));

  // Tailscale Funnel is explicitly public internet traffic
  if (hasTsFunnel) return 'public-tunnel';

  // Tailscale Serve (private Tailnet) attaches Tailscale-User-Login without Funnel header
  if (hasTsUser && (config.trustProxy === 'auto' || config.trustProxy === 'tailscale')) {
    return 'tailscale-private';
  }

  // Cloudflare Tunnel or reverse proxy headers mark external traffic
  if (hasCf || hasForwarded) {
    // If tunnel is specifically private Tailscale Serve and host matches ts.net without CF/Funnel
    if (tunnel.running && !tunnel.isPublic && host.endsWith('.ts.net') && !hasCf) {
      return 'tailscale-private';
    }
    return 'public-tunnel';
  }

  // Non-loopback Host header directly (e.g. VPS IP or custom domain or active tunnel host)
  if (!isLoopbackHostname(host)) {
    if (tunnel.running && !tunnel.isPublic && host.endsWith('.ts.net')) {
      return 'tailscale-private';
    }
    return 'public-tunnel';
  }

  return 'loopback';
}

export function isHostAllowed(
  rawHost: string | undefined,
  config: SecurityConfig,
  tunnel: ActiveTunnelInfo
): boolean {
  const host = normalizeHostname(rawHost);
  if (!host || LOOPBACK_HOSTS.has(host)) return true;

  if (tunnel.hostname && normalizeHostname(tunnel.hostname) === host) return true;
  if (tunnel.running && tunnel.mode === 'cloudflare-quick' && host.endsWith('.trycloudflare.com')) {
    return true;
  }
  if (
    tunnel.running &&
    (tunnel.mode === 'tailscale-serve' || tunnel.mode === 'tailscale-funnel') &&
    host.endsWith('.ts.net')
  ) {
    return true;
  }

  for (const allowed of config.allowedHosts) {
    const pattern = normalizeHostname(allowed);
    if (!pattern) continue;
    if (pattern === '*') return true;
    if (pattern.startsWith('*.') && host.endsWith(pattern.slice(1))) return true;
    if (pattern === host) return true;
  }

  // Allow direct Tailscale private network headers when trusted
  if (host.endsWith('.ts.net') && (config.trustProxy === 'tailscale' || config.trustProxy === 'auto')) {
    return true;
  }

  // Allow when explicitly bound to a non-loopback hostname / VPS IP via HOSTNAME env or allowedHosts
  const envHost = normalizeHostname(process.env.HOSTNAME);
  if (envHost && envHost !== '0.0.0.0' && envHost === host) return true;

  return false;
}

export function isOriginAllowed(
  origin: string | undefined,
  requestHost: string | undefined,
  config: SecurityConfig,
  tunnel: ActiveTunnelInfo
): boolean {
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  const originHost = normalizeHostname(parsed.host);
  const reqHost = normalizeHostname(requestHost);
  if (originHost && reqHost && originHost === reqHost) return true;
  if (isLoopbackHostname(originHost) && isLoopbackHostname(reqHost)) return true;
  if (tunnel.publicUrl) {
    try {
      if (new URL(tunnel.publicUrl).origin === parsed.origin) return true;
    } catch {
      // ignore
    }
  }
  for (const allowed of config.corsOrigins) {
    const clean = allowed.trim();
    if (!clean) continue;
    if (clean === parsed.origin) return true;
  }
  return false;
}

// --- IP & CIDR Allowlist Matching ---
function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

export function isIpAllowed(clientIp: string, allowlist: string[]): boolean {
  if (!allowlist || allowlist.length === 0) return true;
  const cleanClient = clientIp.replace(/^::ffff:/, '').trim();
  const clientV4 = ipv4ToInt(cleanClient);
  for (const entry of allowlist) {
    const clean = entry.trim();
    if (!clean) continue;
    if (clean === '*' || clean === cleanClient) return true;
    if (clean.includes('/') && clientV4 !== null) {
      const [base, bitsStr] = clean.split('/');
      const bits = Number(bitsStr);
      const baseV4 = base ? ipv4ToInt(base) : null;
      if (baseV4 !== null && Number.isInteger(bits) && bits >= 0 && bits <= 32) {
        const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
        if ((clientV4 & mask) === (baseV4 & mask)) return true;
      }
    }
  }
  return false;
}

// --- SSRF Protection ---
export function isPrivateIpAddress(ip: string): boolean {
  const clean = ip.replace(/^::ffff:/, '').trim().toLowerCase();
  if (clean === '::1' || clean === '::') return true;
  if (clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80:')) return true;
  const v4 = ipv4ToInt(clean);
  if (v4 === null) return false;
  const a = (v4 >>> 24) & 0xff;
  const b = (v4 >>> 16) & 0xff;
  if (a === 127 || a === 10 || a === 0) return true;
  if (a === 169 && b === 254) return true; // Cloud metadata / link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT / Tailscale
  return false;
}

export async function validateExternalUrl(
  rawUrl: string,
  opts: { allowPrivate?: boolean; skipDnsLookup?: boolean } = {}
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: 'Invalid URL format' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// URLs are permitted' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Credentials embedded in URL are not permitted' };
  }
  const host = parsed.hostname.toLowerCase();
  if (!opts.allowPrivate) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === 'metadata.google.internal'
    ) {
      return { ok: false, error: `Private/local host "${host}" is blocked by SSRF guard` };
    }
    const bare = host.replace(/^\[|\]$/g, '');
    if (net.isIP(bare) !== 0 && isPrivateIpAddress(bare)) {
      return { ok: false, error: `Private IP address "${bare}" is blocked by SSRF guard` };
    }
    if (!opts.skipDnsLookup && net.isIP(bare) === 0) {
      try {
        const records = await dns.lookup(bare, { all: true });
        for (const rec of records) {
          if (isPrivateIpAddress(rec.address)) {
            return {
              ok: false,
              error: `Host "${host}" resolves to private IP ${rec.address} (blocked by SSRF guard)`,
            };
          }
        }
      } catch {
        // If DNS cannot be resolved right now (e.g. offline test), still reject obvious private literals above
      }
    }
  }
  return { ok: true, url: parsed };
}

// --- Plugin Path Safety ---
const SAFE_PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,48}$/;

export function validatePluginId(id: string): boolean {
  return SAFE_PLUGIN_ID.test(id);
}

export function ensurePathInsideDir(baseDir: string, targetFile: string): boolean {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(targetFile);
  return resolvedTarget.startsWith(resolvedBase + path.sep);
}

// --- RBAC Policy for /api/admin/* ---
const ROLE_RANK: Record<UserRole, number> = {
  viewer: 1,
  operator: 2,
  admin: 3,
};

export function hasRequiredRole(actual: UserRole, required: UserRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export function getRequiredRoleForAdminRoute(method: string, routePath: string): UserRole {
  const m = method.toUpperCase();
  const p = routePath.replace(/\/+$/, '');

  // Strictly Admin-only routes (even GET for sensitive user/audit/security/backup management)
  if (
    p.startsWith('/api/admin/users') ||
    p.startsWith('/api/admin/backup') ||
    p.startsWith('/api/admin/plugins/yaml') ||
    p.startsWith('/api/admin/update/apply') ||
    p.startsWith('/api/admin/update/settings') ||
    p.startsWith('/api/admin/security') ||
    p.startsWith('/api/admin/tunnel') ||
    p.startsWith('/api/admin/alerts') ||
    (m === 'DELETE' && p.startsWith('/api/admin/providers/')) ||
    (m === 'POST' &&
      (p === '/api/admin/providers/bulk-hide' ||
        p === '/api/admin/providers/restore-all' ||
        /^\/api\/admin\/providers\/[^/]+\/restore$/.test(p)))
  ) {
    // Allow viewers/operators to read non-secret status cards
    if (
      m === 'GET' &&
      (p === '/api/admin/tunnel/status' || p === '/api/admin/security/status')
    ) {
      return 'viewer';
    }
    return 'admin';
  }

  // Read-only GET endpoints are accessible to viewers
  if (m === 'GET') {
    return 'viewer';
  }

  // Operational mutations (connections, combos, endpoints, keys, budgets, dry-run, translate, oauth)
  return 'operator';
}

// --- Brute-Force & Flood Protection ---
interface AttemptWindow {
  timestamps: number[];
  lockedUntil: number;
}

export class BruteForceGuard {
  private readonly loginBuckets = new Map<string, AttemptWindow>();
  private readonly apiKeyFloodBuckets = new Map<string, AttemptWindow>();

  checkLogin(ip: string, username: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const key = `${ip}::${username.trim().toLowerCase()}`;
    const bucket = this.loginBuckets.get(key);
    if (bucket && bucket.lockedUntil > now) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordLoginFailure(
    ip: string,
    username: string,
    opts: { maxAttempts: number; lockoutMinutes: number },
    now = Date.now()
  ): { locked: boolean; attempts: number; retryAfterSec: number } {
    const key = `${ip}::${username.trim().toLowerCase()}`;
    const windowMs = Math.max(5, opts.lockoutMinutes) * 60_000;
    const bucket = this.loginBuckets.get(key) ?? { timestamps: [], lockedUntil: 0 };
    bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
    bucket.timestamps.push(now);
    let locked = false;
    let retryAfterSec = 0;
    if (bucket.timestamps.length >= opts.maxAttempts) {
      bucket.lockedUntil = now + opts.lockoutMinutes * 60_000;
      locked = true;
      retryAfterSec = opts.lockoutMinutes * 60;
    }
    this.loginBuckets.set(key, bucket);
    this.pruneMap(this.loginBuckets, now, windowMs);
    return { locked, attempts: bucket.timestamps.length, retryAfterSec };
  }

  clearLoginFailures(ip: string, username: string): void {
    this.loginBuckets.delete(`${ip}::${username.trim().toLowerCase()}`);
  }

  checkApiKeyFlood(ip: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
    const bucket = this.apiKeyFloodBuckets.get(ip);
    if (bucket && bucket.lockedUntil > now) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)) };
    }
    return { allowed: true, retryAfterSec: 0 };
  }

  recordInvalidApiKey(ip: string, now = Date.now()): { locked: boolean; retryAfterSec: number } {
    const windowMs = 5 * 60_000;
    const bucket = this.apiKeyFloodBuckets.get(ip) ?? { timestamps: [], lockedUntil: 0 };
    bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
    bucket.timestamps.push(now);
    let locked = false;
    let retryAfterSec = 0;
    if (bucket.timestamps.length >= 20) {
      bucket.lockedUntil = now + 10 * 60_000;
      locked = true;
      retryAfterSec = 600;
    }
    this.apiKeyFloodBuckets.set(ip, bucket);
    this.pruneMap(this.apiKeyFloodBuckets, now, windowMs);
    return { locked, retryAfterSec };
  }

  reset(): void {
    this.loginBuckets.clear();
    this.apiKeyFloodBuckets.clear();
  }

  private pruneMap(map: Map<string, AttemptWindow>, now: number, windowMs: number): void {
    if (map.size < 500) return;
    for (const [k, v] of map.entries()) {
      if (v.lockedUntil <= now && v.timestamps.every((t) => now - t > windowMs)) {
        map.delete(k);
      }
    }
  }
}
