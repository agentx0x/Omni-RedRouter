import { describe, expect, it } from 'vitest';
import { createGatewayApp } from '../src/app.ts';
import { OmniRuntime } from '../src/runtime.ts';

describe('Milestone 3 — RBAC, Auto-Router, Cache, MCP & Backup', () => {
  it('handles first-run admin setup, login, response cache HIT, MCP JSON-RPC, and encrypted backup', async () => {
    let upstreamCalls = 0;
    const mockFetch: typeof globalThis.fetch = async () => {
      upstreamCalls++;
      return new Response(
        JSON.stringify({
          id: 'iw_cached',
          model: 'inferway/mimo-v2.6-flash',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Cached answer!' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 4 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: false });

    // 1. First-run admin setup & login
    const st1 = (await (await app.request('/api/auth/status')).json()) as { needsSetup: boolean };
    expect(st1.needsSetup).toBe(true);
    const setupRes = await app.request('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'strongpassword123' }),
    });
    expect(setupRes.status).toBe(201);
    const loginRes = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'strongpassword123' }),
    });
    expect(loginRes.status).toBe(200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)?.[0] ?? '';

    // 2. Auto-router + Response Cache HIT on second identical prompt
    await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ providerId: 'inferway', label: 'IW', credential: { apiKey: 'inferway_live_1' } }),
    });
    const reqBody = JSON.stringify({ model: 'auto', stream: false, messages: [{ role: 'user', content: 'Hi' }] });
    const r1 = await app.request('/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: reqBody });
    expect(r1.status).toBe(200);
    expect(r1.headers.get('X-Omni-Cache')).toBe('MISS');

    const r2 = await app.request('/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: reqBody });
    expect(r2.status).toBe(200);
    expect(r2.headers.get('X-Omni-Cache')).toBe('HIT');
    expect(upstreamCalls).toBe(1);

    // 3. Built-in MCP Server Bridge (authenticated via session cookie)
    const mcpRes = await app.request('/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'omni_route_status', arguments: {} } }),
    });
    const mcpJson = (await mcpRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpJson.result.content[0]!.text).toContain('memoryRssMb');

    // 4. Encrypted backup export (authenticated)
    const bak = (await (await app.request('/api/admin/backup/export', { headers: { Cookie: cookie } })).json()) as { encryptedBundle: string };
    expect(bak.encryptedBundle.startsWith('v1:')).toBe(true);

    runtime.close();
  });
});
