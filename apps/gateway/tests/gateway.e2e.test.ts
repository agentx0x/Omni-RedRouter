import { describe, expect, it } from 'vitest';
import { createGatewayApp } from '../src/app.ts';
import { OmniRuntime } from '../src/runtime.ts';

describe('@omni/gateway E2E', () => {
  it('routes through custom endpoint, fails over from WorkBuddy 11140 to Inferway, and updates one-glance overview', async () => {
    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('codebuddy.ai')) {
        // WorkBuddy account 1 hits Tencent 11140 restriction
        return new Response(JSON.stringify({ code: 11140, message: 'Account restricted' }), { status: 400 });
      }
      if (url.includes('inferway.ai')) {
        const reqBody = init?.body ? JSON.parse(String(init.body)) : {};
        if (!reqBody.stream) {
          return new Response(
            JSON.stringify({
              id: 'iw_1',
              model: 'inferway/qwen4-35b-a3b-uncensored',
              choices: [{ index: 0, message: { role: 'assistant', content: 'Seamless failover to Inferway!' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 42, completion_tokens: 12 },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        const sse =
          `data: ${JSON.stringify({ id: 'iw_1', model: 'inferway/qwen4-35b-a3b-uncensored', choices: [{ index: 0, delta: { content: 'Seamless failover to Inferway!' } }] })}\n\n` +
          `data: ${JSON.stringify({ id: 'iw_1', model: 'inferway/qwen4-35b-a3b-uncensored', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 42, completion_tokens: 12 } })}\n\n` +
          'data: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false, fetchImpl: mockFetch });
    const app = createGatewayApp(runtime, { requireApiKey: true });

    // 1. Add WorkBuddy + Inferway accounts via Admin API
    const r1 = await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'workbuddy', label: 'WB Main', priority: 1, credential: { region: 'intl', apiKey: 'wb_tok' } }),
    });
    expect(r1.status).toBe(201);

    const r2 = await app.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ providerId: 'inferway', label: 'Inferway Free #1', priority: 2, credential: { apiKey: 'inferway_live_abc' } }),
    });
    expect(r2.status).toBe(201);

    // 2. Create Combo: WorkBuddy -> Inferway
    await app.request('/api/admin/combos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'coding-max',
        steps: [
          { id: 's1', target: 'workbuddy/glm-5' },
          { id: 's2', target: 'inferway/inferway/qwen4-35b-a3b-uncensored' },
        ],
      }),
    });

    // 3. Create custom endpoint + API key
    const epRes = await app.request('/api/admin/endpoints', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'coding', name: 'My Coding API', defaultModel: 'combo/coding-max' }),
    });
    const epJson = (await epRes.json()) as { endpoint: { id: string } };
    const keyRes = await app.request('/api/admin/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Cursor', endpointId: epJson.endpoint.id }),
    });
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // 4. Call custom endpoint without key -> 401
    const unauth = await app.request('/e/coding/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'combo/coding-max', messages: [{ role: 'user', content: 'Hi' }] }),
    });
    expect(unauth.status).toBe(401);

    // 5. Call custom endpoint with key -> fails over seamlessly from WorkBuddy to Inferway!
    const chatRes = await app.request('/e/coding/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rawKey}` },
      body: JSON.stringify({ model: 'combo/coding-max', stream: false, messages: [{ role: 'user', content: 'Hi' }] }),
    });
    expect(chatRes.status).toBe(200);
    const chatJson = (await chatRes.json()) as { choices: Array<{ message: { content: string } }> };
    expect(chatJson.choices[0]!.message.content).toBe('Seamless failover to Inferway!');

    // 6. Verify One-Glance Overview reflects the request & failover
    const ovRes = await app.request('/api/admin/overview');
    const ov = (await ovRes.json()) as { stats: { requests: number; failovers: number } };
    expect(ov.stats.requests).toBe(1);
    expect(ov.stats.failovers).toBe(1);

    runtime.close();
  });
});
