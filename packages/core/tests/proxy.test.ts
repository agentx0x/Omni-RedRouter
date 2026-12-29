import http from 'node:http';
import net from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  OutboundProxyPool,
  createProxiedFetch,
  maskProxyUrl,
  parseProxyUrl,
  testProxyConnectivity,
} from '../src/net/proxy-fetch.ts';

describe('@omni/core Outbound Proxy Pools (HTTP / HTTPS / SOCKS5)', () => {
  it('parses, validates, masks credentials, and round-robins proxy pools', () => {
    const parsed = parseProxyUrl('socks5h://alice:s3cr3t@proxy.example.com:1080');
    expect(parsed.protocol).toBe('socks5h:');
    expect(parsed.host).toBe('proxy.example.com');
    expect(parsed.port).toBe(1080);
    expect(parsed.username).toBe('alice');
    expect(parsed.password).toBe('s3cr3t');

    expect(maskProxyUrl('socks5://alice:s3cr3t@proxy.example.com:1080')).toBe('socks5://••••@proxy.example.com:1080');
    expect(maskProxyUrl('http://proxy.example.com:8080')).toBe('http://proxy.example.com:8080');
    expect(() => parseProxyUrl('ftp://bad.example.com:21')).toThrow();

    const pool = new OutboundProxyPool();
    const list = ['http://p1.local:8080', 'socks5://p2.local:1080'];
    expect(pool.pickProxy('conn_1', list)).toBe('http://p1.local:8080');
    expect(pool.pickProxy('conn_1', list)).toBe('socks5://p2.local:1080');
    expect(pool.pickProxy('conn_1', list)).toBe('http://p1.local:8080');
  });

  it('routes fetch requests end-to-end through a real local HTTP proxy with Proxy-Authorization', async () => {
    let seenProxyAuth = '';
    let seenTargetUrl = '';

    const proxyServer = http.createServer((req, res) => {
      seenProxyAuth = String(req.headers['proxy-authorization'] ?? '');
      seenTargetUrl = String(req.url ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxied: true, url: req.url }));
    });

    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const addr = proxyServer.address() as net.AddressInfo;

    try {
      const proxyUrl = `http://bob:hunter2@127.0.0.1:${addr.port}`;
      const pFetch = createProxiedFetch(proxyUrl);
      const res = await pFetch('http://upstream.example/v1/models', { method: 'GET' });
      expect(res.status).toBe(200);
      const json = (await res.json()) as { proxied: boolean; url: string };
      expect(json.proxied).toBe(true);
      expect(seenTargetUrl).toBe('http://upstream.example/v1/models');
      expect(seenProxyAuth).toBe(`Basic ${Buffer.from('bob:hunter2').toString('base64')}`);

      const check = await testProxyConnectivity(proxyUrl);
      expect(check.ok).toBe(true);
      expect(check.maskedProxy).toBe(`http://••••@127.0.0.1:${addr.port}`);
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }
  });

  it('routes fetch requests end-to-end through a real local RFC 1928/1929 SOCKS5 proxy with auth', async () => {
    // Target upstream HTTP server
    const targetServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ via: 'socks5-ok' }));
    });
    await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
    const targetAddr = targetServer.address() as net.AddressInfo;

    let sawAuth = false;
    // Minimal RFC 1928 + 1929 SOCKS5 server
    const socksServer = net.createServer((client) => {
      let stage = 0;
      client.on('data', (chunk) => {
        if (stage === 0) {
          // Greeting -> request username/password (0x02)
          stage = 1;
          client.write(Buffer.from([0x05, 0x02]));
        } else if (stage === 1) {
          // Subnegotiation: VER(1), ULEN, UNAME, PLEN, PASSWD
          const ulen = chunk[1] ?? 0;
          const uname = chunk.subarray(2, 2 + ulen).toString('utf8');
          const plen = chunk[2 + ulen] ?? 0;
          const passwd = chunk.subarray(3 + ulen, 3 + ulen + plen).toString('utf8');
          sawAuth = uname === 'u1' && passwd === 'p1';
          stage = 2;
          client.write(Buffer.from([0x01, sawAuth ? 0x00 : 0x01]));
        } else if (stage === 2) {
          // CONNECT request -> connect to local targetServer
          stage = 3;
          const upstream = net.connect({ host: '127.0.0.1', port: targetAddr.port }, () => {
            client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
            client.pipe(upstream);
            upstream.pipe(client);
          });
          upstream.on('error', () => client.destroy());
        }
      });
    });
    await new Promise<void>((resolve) => socksServer.listen(0, '127.0.0.1', resolve));
    const socksAddr = socksServer.address() as net.AddressInfo;

    try {
      const proxyUrl = `socks5://u1:p1@127.0.0.1:${socksAddr.port}`;
      const pFetch = createProxiedFetch(proxyUrl);
      const res = await pFetch(`http://127.0.0.1:${targetAddr.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'test' }),
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as { via: string };
      expect(json.via).toBe('socks5-ok');
      expect(sawAuth).toBe(true);

      const check = await testProxyConnectivity(proxyUrl);
      expect(check.ok).toBe(true);
    } finally {
      await new Promise<void>((resolve) => socksServer.close(() => resolve()));
      await new Promise<void>((resolve) => targetServer.close(() => resolve()));
    }
  });
});
