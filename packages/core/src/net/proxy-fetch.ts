import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { Readable } from 'node:stream';

export type SupportedProxyProtocol = 'http:' | 'https:' | 'socks5:' | 'socks5h:';

export interface ParsedProxyUrl {
  raw: string;
  protocol: SupportedProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

const VALID_PROTOCOLS = new Set<string>(['http:', 'https:', 'socks5:', 'socks5h:']);

export function parseProxyUrl(raw: string): ParsedProxyUrl {
  const trimmed = raw.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid proxy URL: "${trimmed}"`);
  }
  if (!VALID_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Unsupported proxy protocol "${parsed.protocol}". Use http://, https://, socks5://, or socks5h://`);
  }
  const host = parsed.hostname;
  if (!host) throw new Error('Proxy URL must include a hostname');
  const defaultPort = parsed.protocol === 'https:' ? 443 : parsed.protocol === 'http:' ? 8080 : 1080;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid proxy port "${parsed.port}"`);
  }
  return {
    raw: trimmed,
    protocol: parsed.protocol as SupportedProxyProtocol,
    host,
    port,
    username: parsed.username ? decodeURIComponent(parsed.username) : undefined,
    password: parsed.password ? decodeURIComponent(parsed.password) : undefined,
  };
}

export function maskProxyUrl(raw: string): string {
  try {
    const p = parseProxyUrl(raw);
    const auth = p.username || p.password ? '••••@' : '';
    return `${p.protocol}//${auth}${p.host}:${p.port}`;
  } catch {
    return 'invalid-proxy';
  }
}

export function extractProxyListFromCredential(credential: Record<string, unknown>): string[] {
  const out: string[] = [];
  if (typeof credential.proxyUrl === 'string' && credential.proxyUrl.trim()) {
    for (const part of credential.proxyUrl.split(/[\r\n,]+/)) {
      const clean = part.trim();
      if (clean) out.push(clean);
    }
  }
  if (Array.isArray(credential.proxyPool)) {
    for (const item of credential.proxyPool) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim());
    }
  }
  return Array.from(new Set(out));
}

function readExact(socket: net.Socket, len: number, timeoutMs = 15_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    const tryRead = () => {
      while (total < len) {
        const needed = len - total;
        const piece = socket.read(needed) as Buffer | null;
        if (!piece) {
          // Try reading whatever is currently buffered if less than `needed`
          const avail = socket.read() as Buffer | null;
          if (!avail) return;
          if (avail.length > needed) {
            chunks.push(avail.subarray(0, needed));
            socket.unshift(avail.subarray(needed));
            total += needed;
          } else {
            chunks.push(avail);
            total += avail.length;
          }
        } else {
          chunks.push(piece);
          total += piece.length;
        }
      }
      cleanup();
      resolve(Buffer.concat(chunks, len));
    };

    const onErr = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Proxy socket closed unexpectedly during handshake'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Proxy handshake timed out'));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('readable', tryRead);
      socket.off('error', onErr);
      socket.off('close', onClose);
    };

    socket.on('readable', tryRead);
    socket.once('error', onErr);
    socket.once('close', onClose);
    tryRead();
  });
}

/**
 * Pure-Node RFC 1928 + RFC 1929 SOCKS5 TCP tunnel connector (zero native dependencies).
 * Always sends ATYP=0x03 (domain) for hostnames so DNS resolves remotely on the proxy.
 */
async function openSocks5Tunnel(
  proxy: ParsedProxyUrl,
  targetHost: string,
  targetPort: number,
  timeoutMs = 15_000
): Promise<net.Socket> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect({ host: proxy.host, port: proxy.port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error(`SOCKS5 connect to ${proxy.host}:${proxy.port} timed out`));
    }, timeoutMs);
    s.once('connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  try {
    const hasAuth = Boolean(proxy.username || proxy.password);
    // Greeting: VER=5, NMETHODS, METHODS (0x00 no-auth, optionally 0x02 user/pass)
    const methods = hasAuth ? [0x00, 0x02] : [0x00];
    socket.write(Buffer.from([0x05, methods.length, ...methods]));
    const greetResp = await readExact(socket, 2, timeoutMs);
    if (greetResp[0] !== 0x05) throw new Error('Invalid SOCKS5 server version');
    const selectedMethod = greetResp[1];
    if (selectedMethod === 0xff) throw new Error('SOCKS5 proxy rejected authentication methods');

    if (selectedMethod === 0x02) {
      const userBuf = Buffer.from(proxy.username ?? '', 'utf8');
      const passBuf = Buffer.from(proxy.password ?? '', 'utf8');
      if (userBuf.length > 255 || passBuf.length > 255) {
        throw new Error('SOCKS5 credentials exceed 255 bytes');
      }
      socket.write(Buffer.concat([Buffer.from([0x01, userBuf.length]), userBuf, Buffer.from([passBuf.length]), passBuf]));
      const authResp = await readExact(socket, 2, timeoutMs);
      if (authResp[1] !== 0x00) throw new Error('SOCKS5 username/password authentication failed');
    }

    // CONNECT request: VER=5, CMD=1 (CONNECT), RSV=0, ATYP, DST.ADDR, DST.PORT
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    let addrPart: Buffer;
    if (net.isIPv4(targetHost)) {
      const octets = targetHost.split('.').map(Number);
      addrPart = Buffer.from([0x01, ...octets]);
    } else {
      const hostBuf = Buffer.from(targetHost, 'utf8');
      if (hostBuf.length > 255) throw new Error('Target hostname too long for SOCKS5');
      addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
    }
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrPart, portBuf]));

    const head = await readExact(socket, 4, timeoutMs);
    if (head[0] !== 0x05 || head[1] !== 0x00) {
      throw new Error(`SOCKS5 CONNECT failed with reply code 0x${(head[1] ?? 0).toString(16)}`);
    }
    const atyp = head[3];
    if (atyp === 0x01) {
      await readExact(socket, 4 + 2, timeoutMs);
    } else if (atyp === 0x03) {
      const lenBuf = await readExact(socket, 1, timeoutMs);
      await readExact(socket, (lenBuf[0] ?? 0) + 2, timeoutMs);
    } else if (atyp === 0x04) {
      await readExact(socket, 16 + 2, timeoutMs);
    }
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

/**
 * Opens an HTTP CONNECT tunnel through an HTTP or HTTPS proxy.
 */
async function openHttpConnectTunnel(
  proxy: ParsedProxyUrl,
  targetHost: string,
  targetPort: number,
  timeoutMs = 15_000
): Promise<net.Socket> {
  const headers: Record<string, string> = {
    Host: `${targetHost}:${targetPort}`,
  };
  if (proxy.username || proxy.password) {
    const token = Buffer.from(`${proxy.username ?? ''}:${proxy.password ?? ''}`, 'utf8').toString('base64');
    headers['Proxy-Authorization'] = `Basic ${token}`;
  }

  return new Promise<net.Socket>((resolve, reject) => {
    const reqModule = proxy.protocol === 'https:' ? https : http;
    const req = reqModule.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers,
      timeout: timeoutMs,
    });
    req.once('connect', (res, socket, head) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`HTTP proxy CONNECT failed with status ${res.statusCode ?? 'unknown'}`));
        return;
      }
      if (head && head.length > 0) socket.unshift(head);
      resolve(socket);
    });
    req.once('timeout', () => {
      req.destroy(new Error(`HTTP proxy CONNECT to ${proxy.host}:${proxy.port} timed out`));
    });
    req.once('error', reject);
    req.end();
  });
}

async function serializeFetchBody(body: RequestInit['body'], headers: Headers): Promise<Buffer | null> {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) {
    if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    return Buffer.from(body.toString(), 'utf8');
  }
  // Blob / FormData / ReadableStream — use standard Web Request serialization (zero deps!)
  const tempReq = new Request('http://omni.local', { method: 'POST', body });
  if (!headers.has('content-type') && tempReq.headers.has('content-type')) {
    headers.set('content-type', tempReq.headers.get('content-type')!);
  }
  const ab = await tempReq.arrayBuffer();
  return Buffer.from(ab);
}

/**
 * Creates a Web-standard `fetch` implementation that routes all requests through the given
 * HTTP, HTTPS, or SOCKS5 proxy URL (supporting streaming SSE responses & AbortSignal).
 */
export function createProxiedFetch(proxyUrl: string): typeof globalThis.fetch {
  const proxy = parseProxyUrl(proxyUrl);

  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const reqUrl = typeof input === 'string' ? new URL(input) : input instanceof URL ? input : new URL(input.url);
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    }

    const bodyInit = init?.body ?? (input instanceof Request && method !== 'GET' && method !== 'HEAD' ? input.body : null);
    const bodyBuf = await serializeFetchBody(bodyInit, headers);
    if (bodyBuf && !headers.has('content-length')) {
      headers.set('content-length', String(bodyBuf.byteLength));
    }

    const isHttpsTarget = reqUrl.protocol === 'https:';
    const targetPort = reqUrl.port ? Number(reqUrl.port) : isHttpsTarget ? 443 : 80;
    const targetHost = reqUrl.hostname;
    const headerRecord: Record<string, string> = {};
    headers.forEach((v, k) => {
      headerRecord[k] = v;
    });

    const isSocks = proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:';

    // Direct HTTP proxy for plain http:// targets
    if (!isSocks && !isHttpsTarget) {
      if (proxy.username || proxy.password) {
        const token = Buffer.from(`${proxy.username ?? ''}:${proxy.password ?? ''}`, 'utf8').toString('base64');
        headerRecord['proxy-authorization'] = `Basic ${token}`;
      }
      headerRecord.host = reqUrl.host;
      return performNodeHttpRequest({
        module: proxy.protocol === 'https:' ? https : http,
        options: {
          host: proxy.host,
          port: proxy.port,
          method,
          path: reqUrl.toString(),
          headers: headerRecord,
        },
        bodyBuf,
        signal: init?.signal ?? undefined,
      });
    }

    // Tunnelled request (SOCKS5 for http/https, or HTTP CONNECT for https)
    const tunnelSocket = isSocks
      ? await openSocks5Tunnel(proxy, targetHost, targetPort)
      : await openHttpConnectTunnel(proxy, targetHost, targetPort);

    const transportSocket: net.Socket = isHttpsTarget
      ? tls.connect({
          socket: tunnelSocket,
          servername: net.isIP(targetHost) ? undefined : targetHost,
        })
      : tunnelSocket;

    const agent = new (isHttpsTarget ? https.Agent : http.Agent)({ keepAlive: false });
    (agent as unknown as { createConnection: () => net.Socket }).createConnection = () => transportSocket;

    headerRecord.host = reqUrl.host;
    return performNodeHttpRequest({
      module: isHttpsTarget ? https : http,
      options: {
        host: targetHost,
        port: targetPort,
        method,
        path: `${reqUrl.pathname}${reqUrl.search}`,
        headers: headerRecord,
        agent,
      },
      bodyBuf,
      signal: init?.signal ?? undefined,
    });
  };
}

function performNodeHttpRequest(params: {
  module: typeof http | typeof https;
  options: http.RequestOptions;
  bodyBuf: Buffer | null;
  signal?: AbortSignal;
}): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const req = params.module.request(params.options, (res) => {
      const status = res.statusCode ?? 502;
      const respHeaders = new Headers();
      for (const [k, v] of Object.entries(res.headers)) {
        if (v === undefined) continue;
        if (Array.isArray(v)) {
          for (const item of v) respHeaders.append(k, item);
        } else {
          respHeaders.set(k, v);
        }
      }
      const webStream =
        status === 204 || status === 304 ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>);
      resolve(new Response(webStream, { status, statusText: res.statusMessage, headers: respHeaders }));
    });

    if (params.signal) {
      if (params.signal.aborted) {
        req.destroy(new Error('Request aborted'));
        reject(new Error('Request aborted'));
        return;
      }
      const onAbort = () => req.destroy(new Error('Request aborted'));
      params.signal.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => params.signal?.removeEventListener('abort', onAbort));
    }

    req.once('error', reject);
    if (params.bodyBuf) req.write(params.bodyBuf);
    req.end();
  });
}

/**
 * Tests reachability of an HTTP/HTTPS/SOCKS5 proxy via TCP connect (+ SOCKS5 greeting if SOCKS5).
 */
export async function testProxyConnectivity(
  proxyUrl: string,
  timeoutMs = 8_000
): Promise<{ ok: boolean; latencyMs: number; maskedProxy: string; error?: string }> {
  const maskedProxy = maskProxyUrl(proxyUrl);
  const t0 = Date.now();
  try {
    const proxy = parseProxyUrl(proxyUrl);
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ host: proxy.host, port: proxy.port });
      const timer = setTimeout(() => {
        s.destroy();
        reject(new Error('Connection timed out'));
      }, timeoutMs);
      s.once('connect', () => {
        clearTimeout(timer);
        resolve(s);
      });
      s.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    if (proxy.protocol === 'socks5:' || proxy.protocol === 'socks5h:') {
      try {
        const hasAuth = Boolean(proxy.username || proxy.password);
        const methods = hasAuth ? [0x00, 0x02] : [0x00];
        socket.write(Buffer.from([0x05, methods.length, ...methods]));
        const resp = await readExact(socket, 2, timeoutMs);
        if (resp[0] !== 0x05 || resp[1] === 0xff) {
          throw new Error('SOCKS5 handshake rejected');
        }
      } finally {
        socket.destroy();
      }
    } else {
      socket.destroy();
    }
    return { ok: true, latencyMs: Date.now() - t0, maskedProxy };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      maskedProxy,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Round-robin per-connection outbound proxy pool manager.
 */
export class OutboundProxyPool {
  private readonly cursors = new Map<string, number>();

  pickProxy(connectionId: string, proxyUrls: string[]): string | null {
    if (proxyUrls.length === 0) return null;
    if (proxyUrls.length === 1) return proxyUrls[0]!;
    const idx = this.cursors.get(connectionId) ?? 0;
    this.cursors.set(connectionId, (idx + 1) % proxyUrls.length);
    return proxyUrls[idx % proxyUrls.length]!;
  }

  getFetch(connectionId: string, proxyUrls: string[]): typeof globalThis.fetch | null {
    const picked = this.pickProxy(connectionId, proxyUrls);
    if (!picked) return null;
    return createProxiedFetch(picked);
  }
}
