import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { generateTotpCode } from '@omni/db';
import { createGatewayApp } from '../src/app.ts';
import { OmniRuntime } from '../src/runtime.ts';
import type { TunnelExecFn, TunnelSpawnFn } from '../src/tunnel.ts';

async function setupAdminAndCookie(
  app: ReturnType<typeof createGatewayApp>,
  username = 'admin',
  password = 'StrongAdminPassword!1'
): Promise<string> {
  const res = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  expect(res.status).toBe(201);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/omni_session=[^;]+/);
  expect(match?.[0]).toBeTruthy();
  return match![0];
}

describe('@omni/gateway Zero-Bypass Security & Tunnel Manager', () => {
  it('enforces default-deny auth on all admin, Gemini, models, count_tokens, MCP, and metrics routes', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    const app = createGatewayApp(runtime, { requireApiKey: true });

    // Every sensitive route must reject unauthenticated requests
    const endpoints: Array<[string, string, string?]> = [
      ['GET', '/api/admin/overview'],
      ['GET', '/api/admin/users'],
      ['POST', '/api/admin/keys', JSON.stringify({ label: 'stolen' })],
      ['POST', '/api/admin/backup/export', JSON.stringify({ scope: 'accounts', unencrypted: true })],
      ['GET', '/api/admin/security/audit'],
      ['GET', '/api/admin/tunnel/status'],
      ['GET', '/v1/models'],
      ['POST', '/v1/messages/count_tokens', JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'hi' }] })],
      ['POST', '/v1beta/models/gemini-2.5-flash:generateContent', JSON.stringify({ contents: [] })],
      ['POST', '/mcp', JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })],
      ['GET', '/metrics'],
    ];

    for (const [method, url, body] of endpoints) {
      const res = await app.request(url, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body,
      });
      expect(res.status, `${method} ${url} should require auth`).toBe(401);
    }

    // Remote setup without one-time setupToken must be blocked
    const hijackRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'api.example.com',
        'X-Forwarded-For': '203.0.113.9',
      },
      body: JSON.stringify({ username: 'hacker', password: 'hackerpassword123' }),
    });
    // Blocked either by Host guard (421) or split-plane (403)
    expect([403, 421]).toContain(hijackRes.status);

    runtime.close();
  });

  it('enforces RBAC roles, revocable sessions, brute-force lockout, and TOTP 2FA', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    const app = createGatewayApp(runtime, { requireApiKey: true });

    const adminCookie = await setupAdminAndCookie(app);

    // Create viewer & operator accounts
    const vRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'alice', password: 'ViewerPassword123', role: 'viewer' }),
    });
    expect(vRes.status).toBe(201);

    const oRes = await app.request('/api/admin/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ username: 'bob', password: 'OperatorPassword123', role: 'operator' }),
    });
    expect(oRes.status).toBe(201);

    // Login as viewer
    const vLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'alice', password: 'ViewerPassword123' }),
    });
    expect(vLogin.status).toBe(200);
    const viewerCookie = (vLogin.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)![0];

    // Viewer can read overview, but cannot create keys or view users or export backups
    expect((await app.request('/api/admin/overview', { headers: { Cookie: viewerCookie } })).status).toBe(200);
    expect(
      (
        await app.request('/api/admin/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: viewerCookie },
          body: JSON.stringify({ label: 'nope' }),
        })
      ).status
    ).toBe(403);
    expect((await app.request('/api/admin/users', { headers: { Cookie: viewerCookie } })).status).toBe(403);
    expect(
      (
        await app.request('/api/admin/backup/export', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: viewerCookie },
          body: JSON.stringify({ scope: 'accounts', passphrase: 'pass' }),
        })
      ).status
    ).toBe(403);

    // Login as operator
    const oLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'OperatorPassword123' }),
    });
    const opCookie = (oLogin.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)![0];

    // Operator can create API key, but cannot export backup or manage users
    expect(
      (
        await app.request('/api/admin/keys', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: opCookie },
          body: JSON.stringify({ label: 'op-key' }),
        })
      ).status
    ).toBe(201);
    expect((await app.request('/api/admin/users', { headers: { Cookie: opCookie } })).status).toBe(403);

    // Cannot delete the last remaining admin
    const usersList = (await (await app.request('/api/admin/users', { headers: { Cookie: adminCookie } })).json()) as {
      users: Array<{ id: string; role: string }>;
    };
    const adminUser = usersList.users.find((u) => u.role === 'admin')!;
    const delLastAdmin = await app.request(`/api/admin/users/${adminUser.id}`, {
      method: 'DELETE',
      headers: { Cookie: adminCookie },
    });
    expect(delLastAdmin.status).toBe(400);

    // Revocable session: logout invalidates cookie immediately
    await app.request('/api/auth/logout', { method: 'POST', headers: { Cookie: viewerCookie } });
    expect((await app.request('/api/admin/overview', { headers: { Cookie: viewerCookie } })).status).toBe(401);

    // Pure-Node TOTP 2FA enrollment, enforcement & verification
    const enrollRes = await app.request('/api/auth/2fa/enroll', {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(enrollRes.status).toBe(200);
    const { secret } = (await enrollRes.json()) as { secret: string; uri: string };
    const code = generateTotpCode(secret);
    const verifyRes = await app.request('/api/auth/2fa/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ code }),
    });
    expect(verifyRes.status).toBe(200);

    // Login without 2FA code must fail with totpRequired: true
    const noCodeLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'StrongAdminPassword!1' }),
    });
    expect(noCodeLogin.status).toBe(401);
    const noCodeJson = (await noCodeLogin.json()) as { totpRequired: boolean };
    expect(noCodeJson.totpRequired).toBe(true);

    // Login with valid 2FA code succeeds
    const good2faLogin = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        password: 'StrongAdminPassword!1',
        totpCode: generateTotpCode(secret),
      }),
    });
    expect(good2faLogin.status).toBe(200);

    // Brute-force lockout after 5 wrong login attempts
    for (let i = 0; i < 5; i++) {
      const bad = await app.request('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'bob', password: 'WrongPassword!' }),
      });
      expect(bad.status).toBe(401);
    }
    const locked = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'bob', password: 'OperatorPassword123' }),
    });
    expect(locked.status).toBe(429);

    // Verify audit log recorded these security events
    const auditRes = await app.request('/api/admin/security/audit', { headers: { Cookie: adminCookie } });
    expect(auditRes.status).toBe(200);
    const auditJson = (await auditRes.json()) as { logs: Array<{ action: string }> };
    const actions = auditJson.logs.map((l) => l.action);
    expect(actions).toContain('auth.setup');
    expect(actions).toContain('auth.2fa.enable');
    expect(actions).toContain('auth.login.fail');
    expect(actions).toContain('access.denied');

    runtime.close();
  });

  it('blocks DNS rebinding, CSRF, SSRF private URLs, and enforces split-plane tunnel isolation + API key scopes', async () => {
    const mockFetch: typeof globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          id: 'chat_ok',
          model: 'inferway/mimo-v2.6-flash',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Tunnel OK!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 3 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    // Even if local requireApiKey is false, public tunnels MUST still require an API key!
    const app = createGatewayApp(runtime, { requireApiKey: false });
    const adminCookie = await setupAdminAndCookie(app);

    // Add a provider connection
    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ providerId: 'inferway', label: 'IW', credential: { apiKey: 'inferway_live_test' } }),
    });

    // Configure allowed custom tunnel host
    await app.request('/api/admin/security/config', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ allowedHosts: ['api.my-tunnel.example'] }),
    });

    // Create a chat-only API key restricted to CIDR 203.0.113.0/24
    const keyRes = await app.request('/api/admin/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ label: 'Tunnel Client', scopes: ['chat'], allowedIps: ['203.0.113.0/24'] }),
    });
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // 1. DNS Rebinding: unknown Host rejected with 421
    const rebind = await app.request('/v1/models', { headers: { Host: 'evil-rebind.attacker' } });
    expect(rebind.status).toBe(421);

    // 2. CSRF cross-site mutation rejected with 403
    const csrf = await app.request('/api/admin/budgets/freeze', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'Sec-Fetch-Site': 'cross-site',
      },
      body: JSON.stringify({ frozen: true }),
    });
    expect(csrf.status).toBe(403);

    // 3. SSRF protection on alert webhooks & YAML plugins
    const ssrfHook = await app.request('/api/admin/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        channels: [{ id: 'a1', type: 'webhook', url: 'http://169.254.169.254/latest/meta-data/', enabled: true }],
      }),
    });
    expect(ssrfHook.status).toBe(400);

    const ssrfYaml = await app.request('/api/admin/plugins/yaml', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({
        yaml: `id: evil-meta\nname: Evil\nextends: openai-compatible\nbaseUrl: http://127.0.0.1:9999/v1\nmodels:\n  - id: m1\n`,
      }),
    });
    expect(ssrfYaml.status).toBe(400);

    // 4. Split-Plane Tunnel Guard: Public Cloudflare request cannot access Admin, MCP, or Metrics
    const tunnelAdmin = await app.request('/api/admin/overview', {
      headers: {
        Host: 'api.my-tunnel.example',
        'CF-Connecting-IP': '203.0.113.42',
        Cookie: adminCookie,
      },
    });
    expect(tunnelAdmin.status).toBe(403);

    const tunnelMcp = await app.request('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'api.my-tunnel.example',
        'CF-Connecting-IP': '203.0.113.42',
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(tunnelMcp.status).toBe(403);

    // Minimal /api/health over public tunnel must not leak version/RAM
    const tunnelHealth = await app.request('/api/health', {
      headers: { Host: 'api.my-tunnel.example', 'CF-Connecting-IP': '203.0.113.42' },
    });
    expect(tunnelHealth.status).toBe(200);
    const healthJson = (await tunnelHealth.json()) as Record<string, unknown>;
    expect(healthJson).toEqual({ status: 'ok' });

    // 5. Public tunnel API without API key is blocked (401) — eliminates localhost tunnel bypass!
    const tunnelNoKey = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'api.my-tunnel.example',
        'CF-Connecting-IP': '203.0.113.42',
      },
      body: JSON.stringify({ model: 'inferway/mimo-v2.6-flash', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(tunnelNoKey.status).toBe(401);

    // 6. Public tunnel API with valid key from DISALLOWED IP is blocked (403)
    const tunnelWrongIp = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'api.my-tunnel.example',
        'CF-Connecting-IP': '198.51.100.7',
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({ model: 'inferway/mimo-v2.6-flash', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(tunnelWrongIp.status).toBe(403);

    // 7. Public tunnel API with valid key from ALLOWED IP succeeds (200)
    const tunnelGood = await app.request('/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Host: 'api.my-tunnel.example',
        'CF-Connecting-IP': '203.0.113.42',
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({ model: 'inferway/mimo-v2.6-flash', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    });
    expect(tunnelGood.status).toBe(200);

    // 8. Private Tailscale Serve CAN reach Admin when authenticated
    const tsAdmin = await app.request('/api/admin/overview', {
      headers: {
        Host: 'my-pc.tail1234.ts.net',
        'Tailscale-User-Login': 'owner@example.com',
        Cookie: adminCookie,
      },
    });
    expect(tsAdmin.status).toBe(200);

    runtime.close();
  });

  it('manages Cloudflare Quick Tunnel and Tailscale Serve/Funnel lifecycle and injects tunnel URL into snippets', async () => {
    const execCalls: string[] = [];
    const mockExec: TunnelExecFn = async (cmd, args) => {
      execCalls.push(`${cmd} ${args.join(' ')}`);
      if (cmd === 'cloudflared' && args[0] === '--version') {
        return { stdout: 'cloudflared version 2026.1.0\n', stderr: '' };
      }
      if (cmd === 'tailscale' && args[0] === 'version') {
        return { stdout: '1.82.0\n', stderr: '' };
      }
      if (cmd === 'tailscale' && args[0] === 'status') {
        return {
          stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'devbox.tail999.ts.net.', Online: true } }),
          stderr: '',
        };
      }
      return { stdout: 'ok\n', stderr: '' };
    };

    const mockSpawn: TunnelSpawnFn = () => {
      const proc = new EventEmitter() as ChildProcess;
      const stdout = new EventEmitter();
      const stderr = new EventEmitter();
      (proc as unknown as { stdout: EventEmitter; stderr: EventEmitter; pid: number }).stdout = stdout;
      (proc as unknown as { stdout: EventEmitter; stderr: EventEmitter; pid: number }).stderr = stderr;
      (proc as unknown as { pid: number }).pid = 42424;
      proc.kill = (() => {
        proc.emit('exit', 0);
        return true;
      }) as ChildProcess['kill'];
      setTimeout(() => {
        stderr.emit('data', Buffer.from('INF | https://omni-safe-test.trycloudflare.com |\n'));
      }, 15);
      return proc;
    };

    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      tunnelExecImpl: mockExec,
      tunnelSpawnImpl: mockSpawn,
    });
    const app = createGatewayApp(runtime);
    const adminCookie = await setupAdminAndCookie(app);

    // 1. Detect capabilities
    const detectRes = await app.request('/api/admin/tunnel/detect', {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(detectRes.status).toBe(200);
    const det = (await detectRes.json()) as {
      capabilities: { cloudflared: { installed: boolean }; tailscale: { installed: boolean; dnsName: string } };
    };
    expect(det.capabilities.cloudflared.installed).toBe(true);
    expect(det.capabilities.tailscale.installed).toBe(true);
    expect(det.capabilities.tailscale.dnsName).toBe('devbox.tail999.ts.net');

    // 2. Start Cloudflare Quick Tunnel
    const cfRes = await app.request('/api/admin/tunnel/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'cloudflare-quick' }),
    });
    expect(cfRes.status).toBe(200);
    const cfJson = (await cfRes.json()) as { status: { state: string; isPublic: boolean; publicUrl: string } };
    expect(cfJson.status.state).toBe('running');
    expect(cfJson.status.isPublic).toBe(true);
    expect(cfJson.status.publicUrl).toBe('https://omni-safe-test.trycloudflare.com');

    // 3. Snippets endpoint exposes live tunnel HTTPS URL
    const snipRes = await app.request('/api/admin/endpoints/default/snippets?target=tunnel', {
      headers: { Cookie: adminCookie },
    });
    expect(snipRes.status).toBe(200);
    const snipJson = (await snipRes.json()) as { baseUrl: string; tunnelBaseUrl: string; snippets: { cursor: string } };
    expect(snipJson.baseUrl).toBe('https://omni-safe-test.trycloudflare.com/v1');
    expect(snipJson.tunnelBaseUrl).toBe('https://omni-safe-test.trycloudflare.com/v1');
    expect(snipJson.snippets.cursor).toContain('https://omni-safe-test.trycloudflare.com/v1');

    // 4. Switch to Tailscale Serve (private Tailnet)
    const tsRes = await app.request('/api/admin/tunnel/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ mode: 'tailscale-serve' }),
    });
    expect(tsRes.status).toBe(200);
    const tsJson = (await tsRes.json()) as { status: { state: string; isPublic: boolean; publicUrl: string } };
    expect(tsJson.status.state).toBe('running');
    expect(tsJson.status.isPublic).toBe(false);
    expect(tsJson.status.publicUrl).toBe('https://devbox.tail999.ts.net');

    // 5. Stop tunnel cleanly
    const stopRes = await app.request('/api/admin/tunnel/stop', {
      method: 'POST',
      headers: { Cookie: adminCookie },
    });
    expect(stopRes.status).toBe(200);
    expect(execCalls.some((c) => c.includes('tailscale serve --bg off'))).toBe(true);

    runtime.close();
  });
});
