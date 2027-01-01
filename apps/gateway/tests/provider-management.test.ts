import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGatewayApp } from '../src/app.ts';
import { OmniRuntime } from '../src/runtime.ts';

async function setupAdminCookie(app: ReturnType<typeof createGatewayApp>): Promise<string> {
  const res = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'testadminpassword' }),
  });
  return (res.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)?.[0] ?? '';
}

async function loginCookie(app: ReturnType<typeof createGatewayApp>, username: string, password: string): Promise<string> {
  const res = await app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return (res.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)?.[0] ?? '';
}

describe('Provider management: builtin sources, hide/restore, custom delete, bulk hide, RBAC', () => {
  it('tags all built-in providers (including YAML presets) as source="builtin"', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    try {
      const app = createGatewayApp(runtime, { requireApiKey: false });
      const cookie = await setupAdminCookie(app);

      const res = await app.request('/api/admin/providers', { headers: { Cookie: cookie } });
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        providers: Array<{ manifest: { id: string }; source: string }>;
        hiddenCount: number;
      };
      expect(data.providers.length).toBeGreaterThan(50);
      expect(data.hiddenCount).toBe(0);
      const nonBuiltin = data.providers.filter((p) => p.source !== 'builtin');
      expect(nonBuiltin).toEqual([]);
    } finally {
      runtime.close();
    }
  });

  it('hides built-in providers from catalog, overview count, and /v1/models, and restores single or all', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    try {
      const app = createGatewayApp(runtime, { requireApiKey: false });
      const cookie = await setupAdminCookie(app);

      const initialRes = await app.request('/api/admin/providers', { headers: { Cookie: cookie } });
      const initialData = (await initialRes.json()) as { providers: Array<{ manifest: { id: string } }> };
      const initialCount = initialData.providers.length;
      expect(initialData.providers.some((p) => p.manifest.id === 'agnes')).toBe(true);

      // Hide built-in provider
      const delRes = await app.request('/api/admin/providers/agnes', {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { ok: boolean; action: string; hiddenCount: number };
      expect(delBody.ok).toBe(true);
      expect(delBody.action).toBe('hidden');
      expect(delBody.hiddenCount).toBe(1);

      // Excluded from default /api/admin/providers
      const afterRes = await app.request('/api/admin/providers', { headers: { Cookie: cookie } });
      const afterData = (await afterRes.json()) as {
        providers: Array<{ manifest: { id: string } }>;
        hiddenCount: number;
      };
      expect(afterData.providers.length).toBe(initialCount - 1);
      expect(afterData.hiddenCount).toBe(1);
      expect(afterData.providers.some((p) => p.manifest.id === 'agnes')).toBe(false);

      // Overview system.providersCount reflects visible count
      const ovRes = await app.request('/api/admin/overview', { headers: { Cookie: cookie } });
      const ovData = (await ovRes.json()) as { system: { providersCount: number } };
      expect(ovData.system.providersCount).toBe(initialCount - 1);

      // Included when ?includeHidden=1 is passed
      const incRes = await app.request('/api/admin/providers?includeHidden=1', { headers: { Cookie: cookie } });
      const incData = (await incRes.json()) as {
        providers: Array<{ manifest: { id: string }; hidden?: boolean }>;
      };
      const agnesItem = incData.providers.find((p) => p.manifest.id === 'agnes');
      expect(agnesItem?.hidden).toBe(true);

      // Excluded from /v1/models when hiding openai
      const hideOpenAi = await app.request('/api/admin/providers/openai', {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(hideOpenAi.status).toBe(200);
      const modelsRes = await app.request('/v1/models');
      const modelsData = (await modelsRes.json()) as { data: Array<{ id: string }> };
      expect(modelsData.data.some((m) => m.id.startsWith('openai/'))).toBe(false);

      // Restore single provider
      const restoreOne = await app.request('/api/admin/providers/agnes/restore', {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      expect(restoreOne.status).toBe(200);
      const restoreOneData = (await restoreOne.json()) as { hiddenCount: number };
      expect(restoreOneData.hiddenCount).toBe(1);

      // Restore all
      const restoreAll = await app.request('/api/admin/providers/restore-all', {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      expect(restoreAll.status).toBe(200);
      const restoreAllData = (await restoreAll.json()) as { hiddenCount: number };
      expect(restoreAllData.hiddenCount).toBe(0);

      const modelsAfter = await app.request('/v1/models');
      const modelsAfterData = (await modelsAfter.json()) as { data: Array<{ id: string }> };
      expect(modelsAfterData.data.some((m) => m.id.startsWith('openai/'))).toBe(true);
    } finally {
      runtime.close();
    }
  });

  it('permanently deletes custom YAML plugin files and unregisters aliases', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-plugins-del-'));
    const runtime = new OmniRuntime({ dataDir: ':memory:', pluginsDir: tmpDir, watchPlugins: false });
    try {
      const app = createGatewayApp(runtime, { requireApiKey: false });
      const cookie = await setupAdminCookie(app);

      const yaml = `id: my-temp-ai\nname: My Temp AI\naliases: [mta]\nextends: openai-compatible\nbaseUrl: https://api.example.com/v1\ntier: cheap\nmodels:\n  - id: temp-1\n    contextWindow: 64000\n`;
      const addRes = await app.request('/api/admin/plugins/yaml', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ yaml }),
      });
      expect(addRes.status).toBe(200);
      const yamlFile = path.join(tmpDir, 'my-temp-ai.provider.yaml');
      expect(fs.existsSync(yamlFile)).toBe(true);
      expect(runtime.registry.resolveId('mta')).toBe('my-temp-ai');

      const delRes = await app.request('/api/admin/providers/my-temp-ai', {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(delRes.status).toBe(200);
      const delData = (await delRes.json()) as { action: string };
      expect(delData.action).toBe('deleted');
      expect(fs.existsSync(yamlFile)).toBe(false);
      expect(runtime.registry.get('my-temp-ai')).toBeUndefined();
      expect(runtime.registry.resolveId('mta')).toBeUndefined();
    } finally {
      runtime.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns 409 impact guard when deleting a connected provider without cascade, and cleans up with cascade=1', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    try {
      const app = createGatewayApp(runtime, { requireApiKey: false });
      const cookie = await setupAdminCookie(app);

      // Connect an account and create a combo referencing openai
      const connRes = await app.request('/api/admin/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ providerId: 'openai', label: 'OAI #1', credential: { apiKey: 'sk-test' } }),
      });
      expect(connRes.status).toBe(201);

      const comboRes = await app.request('/api/admin/combos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({
          name: 'test-combo',
          strategy: 'priority',
          steps: [{ id: 's1', target: 'openai/gpt-4o' }],
        }),
      });
      expect(comboRes.status).toBe(201);

      // Delete without cascade -> 409 with impact
      const blocked = await app.request('/api/admin/providers/openai', {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(blocked.status).toBe(409);
      const blockedData = (await blocked.json()) as {
        code: string;
        impact: { accountsCount: number; affectedCombos: string[] };
      };
      expect(blockedData.code).toBe('PROVIDER_HAS_CONNECTIONS');
      expect(blockedData.impact.accountsCount).toBe(1);
      expect(blockedData.impact.affectedCombos).toContain('test-combo');

      // Delete with cascade=1 -> 200 and connections removed
      const cascaded = await app.request('/api/admin/providers/openai?cascade=1', {
        method: 'DELETE',
        headers: { Cookie: cookie },
      });
      expect(cascaded.status).toBe(200);
      const cascData = (await cascaded.json()) as { deletedConnections: number; action: string };
      expect(cascData.deletedConnections).toBe(1);
      expect(cascData.action).toBe('hidden');
      expect(runtime.repos.listConnections('openai').length).toBe(0);
    } finally {
      runtime.close();
    }
  });

  it('supports bulk-hide while safely skipping providers with connected accounts', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    try {
      const app = createGatewayApp(runtime, { requireApiKey: false });
      const cookie = await setupAdminCookie(app);

      await app.request('/api/admin/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ providerId: 'openai', label: 'OAI #1', credential: { apiKey: 'sk-test' } }),
      });

      const res = await app.request('/api/admin/providers/bulk-hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ ids: ['agnes', 'kimchi', 'openai'] }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { removed: string[]; skippedWithAccounts: string[]; hiddenCount: number };
      expect(data.removed.sort()).toEqual(['agnes', 'kimchi']);
      expect(data.skippedWithAccounts).toEqual(['openai']);
      expect(data.hiddenCount).toBe(2);
    } finally {
      runtime.close();
    }
  });

  it('enforces admin-only RBAC on provider delete, bulk-hide, and restore', async () => {
    const runtime = new OmniRuntime({ dataDir: ':memory:', watchPlugins: false });
    try {
      const app = createGatewayApp(runtime, { requireApiKey: false });
      const adminCookie = await setupAdminCookie(app);

      const createOp = await app.request('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ username: 'op1', password: 'operatorpassword', role: 'operator' }),
      });
      expect(createOp.status).toBe(201);

      const opCookie = await loginCookie(app, 'op1', 'operatorpassword');

      const delByOp = await app.request('/api/admin/providers/agnes', {
        method: 'DELETE',
        headers: { Cookie: opCookie },
      });
      expect(delByOp.status).toBe(403);

      const bulkByOp = await app.request('/api/admin/providers/bulk-hide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: opCookie },
        body: JSON.stringify({ ids: ['agnes'] }),
      });
      expect(bulkByOp.status).toBe(403);

      const restoreByOp = await app.request('/api/admin/providers/agnes/restore', {
        method: 'POST',
        headers: { Cookie: opCookie },
      });
      expect(restoreByOp.status).toBe(403);
    } finally {
      runtime.close();
    }
  });
});
