import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGatewayApp } from '../src/app.ts';
import { OmniRuntime } from '../src/runtime.ts';
import { buildPnpmCandidates, compareSemver, isSpawnExecutionError, parseGitLsRemote, type ExecCommandFn } from '../src/updater.ts';

async function authCookie(app: ReturnType<typeof createGatewayApp>): Promise<string> {
  const res = await app.request('/api/auth/setup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'testadminpassword' }),
  });
  return (res.headers.get('set-cookie') ?? '').match(/omni_session=[^;]+/)?.[0] ?? '';
}

describe('@omni/gateway self-update & account portability', () => {
  it('compares semver strings accurately', () => {
    expect(compareSemver('0.2.0', '0.1.0')).toBe(1);
    expect(compareSemver('v1.0.0', '0.9.9')).toBe(1);
    expect(compareSemver('0.1.0', '0.1.0')).toBe(0);
    expect(compareSemver('0.1.0-beta.1', '0.1.0')).toBe(-1);
    expect(compareSemver('0.1.0', '0.1.0-beta.1')).toBe(1);
    expect(compareSemver('0.1.0', '0.2.0')).toBe(-1);
  });

  it('builds ENOEXEC-safe pnpm candidates preferring node(pnpm.cjs), POSIX shell, corepack, and npx', () => {
    const linuxCandidates = buildPnpmCandidates(['install', '--frozen-lockfile'], {
      platform: 'linux',
      execPath: '/usr/local/bin/node',
      env: { npm_execpath: '/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs' },
      existsSync: (p) => p.endsWith('pnpm.cjs') || p.endsWith('corepack.js'),
    });
    expect(linuxCandidates[0]?.cmd).toBe('/usr/local/bin/node');
    expect(linuxCandidates[0]?.args).toEqual([
      '/usr/local/lib/node_modules/pnpm/bin/pnpm.cjs',
      'install',
      '--frozen-lockfile',
    ]);
    expect(linuxCandidates.some((c) => c.cmd === '/bin/sh' && c.args[0] === '-lc')).toBe(true);
    expect(linuxCandidates.some((c) => c.cmd === 'corepack')).toBe(true);
    expect(linuxCandidates.some((c) => c.cmd === 'npx')).toBe(true);

    const winCandidates = buildPnpmCandidates(['install'], {
      platform: 'win32',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      env: { ComSpec: 'C:\\WINDOWS\\system32\\cmd.exe', APPDATA: 'C:\\Users\\dev\\AppData\\Roaming' },
      existsSync: () => false,
    });
    expect(winCandidates[0]?.cmd).toBe('pnpm.exe');
    expect(winCandidates[1]?.cmd).toBe('C:\\WINDOWS\\system32\\cmd.exe');
    expect(winCandidates[1]?.args).toEqual(['/d', '/c', 'pnpm', 'install']);

    expect(isSpawnExecutionError(Object.assign(new Error('spawn ENOEXEC'), { code: 'ENOEXEC' }))).toBe(true);
    expect(isSpawnExecutionError(Object.assign(new Error('Command failed'), { code: 1 }))).toBe(false);
  });

  it('detects newer GitHub Release first with release notes, and supports dismiss/snooze', async () => {
    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(
          JSON.stringify({
            tag_name: 'v9.9.0',
            name: 'Omni-RedRouter v9.9.0',
            html_url: 'https://github.com/agentx0x/Omni-RedRouter/releases/tag/v9.9.0',
            published_at: '2026-12-29T00:00:00Z',
            body: '## Highlights\n- 1-Click safe updater\n- Portable encrypted account export/import',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', etag: '"rel-990"' } }
        );
      }
      if (url.includes('/compare/')) {
        return new Response(
          JSON.stringify({
            status: 'ahead',
            ahead_by: 2,
            commits: [
              { sha: 'aaaa1112222333', html_url: 'https://github.com/c/1', commit: { message: 'feat: add self-updater', author: { name: 'dev', date: '2026-12-29T00:00:00Z' } } },
              { sha: 'bbbb4445555666', html_url: 'https://github.com/c/2', commit: { message: 'feat: add account export/import', author: { name: 'dev', date: '2026-12-29T01:00:00Z' } } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const mockExec: ExecCommandFn = async (_cmd, args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { stdout: '11111112222222\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'main\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      fetchImpl: mockFetch,
      updateExecImpl: mockExec,
      installModeOverride: 'git',
    });
    const app = createGatewayApp(runtime);
    const cookie = await authCookie(app);

    const checkRes = await app.request('/api/admin/update/check', { method: 'POST', headers: { Cookie: cookie } });
    expect(checkRes.status).toBe(200);
    const body = (await checkRes.json()) as {
      check: {
        updateAvailable: boolean;
        channel: string;
        latestRef: string;
        releaseNotes: string;
        commits: Array<{ sha: string; message: string }>;
        dismissed: boolean;
      };
    };
    expect(body.check.updateAvailable).toBe(true);
    expect(body.check.channel).toBe('release');
    expect(body.check.latestRef).toBe('v9.9.0');
    expect(body.check.releaseNotes).toContain('1-Click safe updater');
    expect(body.check.commits).toHaveLength(2);
    expect(body.check.dismissed).toBe(false);

    // Dismiss v9.9.0
    const disRes = await app.request('/api/admin/update/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ ref: 'v9.9.0' }),
    });
    expect(disRes.status).toBe(200);

    const statusRes = await app.request('/api/admin/update/status', { headers: { Cookie: cookie } });
    const stBody = (await statusRes.json()) as { check: { dismissed: boolean } };
    expect(stBody.check.dismissed).toBe(true);

    runtime.close();
  });

  it('falls back to main branch commits when no GitHub Release exists yet', async () => {
    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('/releases/latest')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      if (url.includes('/compare/')) {
        return new Response(
          JSON.stringify({
            status: 'ahead',
            ahead_by: 2,
            html_url: 'https://github.com/agentx0x/Omni-RedRouter/compare/1111111...main',
            commits: [
              { sha: 'ccc111199999', html_url: 'https://github.com/c/1', commit: { message: 'fix(core): harden failover', author: { name: 'dev', date: '2026-12-29T00:00:00Z' } } },
              { sha: 'ddd222299999', html_url: 'https://github.com/c/2', commit: { message: 'feat(dashboard): add update beacon', author: { name: 'dev', date: '2026-12-29T01:00:00Z' } } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const mockExec: ExecCommandFn = async (_cmd, args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { stdout: '11111112222222\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'main\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      fetchImpl: mockFetch,
      updateExecImpl: mockExec,
      installModeOverride: 'git',
    });

    const check = await runtime.updater.checkForUpdates({ force: true });
    expect(check.updateAvailable).toBe(true);
    expect(check.channel).toBe('commits');
    expect(check.aheadBy).toBe(2);
    expect(check.latestRef).toBe('ddd2222');
    expect(check.commits[0]?.message).toBe('feat(dashboard): add update beacon');

    runtime.close();
  });

  it('caches compare ETag (304 Not Modified) and triggers stale-while-revalidate refresh on status reads', async () => {
    let compareCalls = 0;
    let sawIfNoneMatch: string | null = null;
    const emitted: string[] = [];

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (url.endsWith('/releases/latest')) {
        return new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 });
      }
      if (url.includes('/compare/')) {
        compareCalls += 1;
        sawIfNoneMatch = headers['If-None-Match'] ?? null;
        if (compareCalls === 1) {
          return new Response(
            JSON.stringify({ status: 'identical', ahead_by: 0, commits: [] }),
            { status: 200, headers: { 'Content-Type': 'application/json', etag: '"cmp-v1"' } }
          );
        }
        if (compareCalls === 2) {
          // 304 Not Modified reuses cached payload with zero rate-limit cost
          return new Response(null, { status: 304 });
        }
        // 3rd call: new commit pushed on main
        return new Response(
          JSON.stringify({
            status: 'ahead',
            ahead_by: 1,
            html_url: 'https://github.com/agentx0x/Omni-RedRouter/compare/1111111...main',
            commits: [
              { sha: 'eee333399999', html_url: 'https://github.com/c/3', commit: { message: 'feat: live auto push', author: { name: 'dev', date: '2026-12-29T02:00:00Z' } } },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json', etag: '"cmp-v2"' } }
        );
      }
      return new Response('not found', { status: 404 });
    };

    const mockExec: ExecCommandFn = async (_cmd, args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') return { stdout: '11111112222222\n', stderr: '' };
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'main\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };

    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      fetchImpl: mockFetch,
      updateExecImpl: mockExec,
      installModeOverride: 'git',
    });
    runtime.eventBus.subscribe((ev) => {
      if (ev.type === 'update.available') emitted.push(ev.latestRef);
    });

    // 1st check: up to date, captures ETag
    const c1 = await runtime.updater.checkForUpdates();
    expect(c1.updateAvailable).toBe(false);
    expect(compareCalls).toBe(1);

    // 2nd check: sends If-None-Match and handles 304 Not Modified cleanly
    const c2 = await runtime.updater.checkForUpdates();
    expect(c2.updateAvailable).toBe(false);
    expect(sawIfNoneMatch).toBe('"cmp-v1"');
    expect(compareCalls).toBe(2);

    // Stale refresh (maxAgeMs=0) triggers background check and emits update.available SSE event
    const triggered = runtime.updater.triggerBackgroundRefreshIfStale(0, { allowWhenPollingInactive: true });
    expect(triggered).toBe(true);
    await new Promise((r) => setTimeout(r, 30));

    const st = runtime.updater.getStatus();
    expect(st.check?.updateAvailable).toBe(true);
    expect(st.check?.latestRef).toBe('eee3333');
    expect(emitted).toContain('eee3333');

    runtime.close();
  });

  it('uses git ls-remote with zero GitHub REST API calls when up-to-date and survives API 403 rate limits cleanly', async () => {
    const parsed = parseGitLsRemote(
      [
        '7e4747c111111111111111111111111111111111\trefs/heads/main',
        '1111111111111111111111111111111111111111\trefs/tags/v0.1.0',
        '2222222222222222222222222222222222222222\trefs/tags/v0.2.0',
        '3333333333333333333333333333333333333333\trefs/tags/v0.2.0^{}',
        '4444444444444444444444444444444444444444\trefs/tags/not-a-semver-tag',
      ].join('\n'),
      'main'
    );
    expect(parsed.branchSha).toBe('7e4747c111111111111111111111111111111111');
    expect(parsed.latestTag).toBe('v0.2.0');

    let fetchCalls = 0;
    let remoteMainSha = '1111111222222222222222222222222222222222';
    const rateLimitedFetch: typeof globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
        status: 403,
        headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1800) },
      });
    };

    const mockExec: ExecCommandFn = async (_cmd, args) => {
      if (args[0] === 'rev-parse' && args[1] === 'HEAD') {
        return { stdout: '1111111222222222222222222222222222222222\n', stderr: '' };
      }
      if (args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { stdout: 'main\n', stderr: '' };
      if (args[0] === 'ls-remote') {
        return { stdout: `${remoteMainSha}\trefs/heads/main\n`, stderr: '' };
      }
      return { stdout: '', stderr: '' };
    };

    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      fetchImpl: rateLimitedFetch,
      updateExecImpl: mockExec,
      installModeOverride: 'git',
    });

    // 1. Up-to-date: zero calls to api.github.com and no error
    const upToDate = await runtime.updater.checkForUpdates({ force: true });
    expect(upToDate.updateAvailable).toBe(false);
    expect(upToDate.error).toBeNull();
    expect(fetchCalls).toBe(0);

    // 2. New commit pushed on origin/main while api.github.com is 403 rate-limited: still detects update cleanly with error=null
    remoteMainSha = '9999999888888888888888888888888888888888';
    const hasUpdate = await runtime.updater.checkForUpdates({ force: true });
    expect(hasUpdate.updateAvailable).toBe(true);
    expect(hasUpdate.channel).toBe('commits');
    expect(hasUpdate.latestRef).toBe('9999999');
    expect(hasUpdate.error).toBeNull();

    // 3. Subsequent check during rate-limit cooldown skips api.github.com completely
    const callsBefore = fetchCalls;
    const secondCheck = await runtime.updater.checkForUpdates({ force: true });
    expect(secondCheck.updateAvailable).toBe(true);
    expect(secondCheck.error).toBeNull();
    expect(fetchCalls).toBe(callsBefore);

    runtime.close();
  });

  it('falls back to token-free GitHub web redirect in Docker mode when REST API is rate-limited', async () => {
    const mockFetch: typeof globalThis.fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.github.com/')) {
        return new Response(JSON.stringify({ message: 'API rate limit exceeded' }), {
          status: 403,
          headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1800) },
        });
      }
      if (url === 'https://github.com/agentx0x/Omni-RedRouter/releases/latest') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://github.com/agentx0x/Omni-RedRouter/releases/tag/v9.8.0' },
        });
      }
      return new Response('not found', { status: 404 });
    };

    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      fetchImpl: mockFetch,
      installModeOverride: 'docker',
    });

    const res = await runtime.updater.checkForUpdates({ force: true });
    expect(res.updateAvailable).toBe(true);
    expect(res.channel).toBe('release');
    expect(res.latestRef).toBe('v9.8.0');
    expect(res.error).toBeNull();

    runtime.close();
  });

  it('snapshots SQLite DB, runs safe update pipeline, and rolls back automatically on build failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-updater-test-'));
    try {
      const commands: string[] = [];
      let failBuild = false;

      const mockExec: ExecCommandFn = async (cmd, args) => {
        commands.push(`${cmd} ${args.join(' ')}`);
        if (cmd === 'git' && args[0] === 'rev-parse') return { stdout: 'abc1234567890\n', stderr: '' };
        if (cmd === 'git' && args[0] === 'status') return { stdout: '', stderr: '' };
        if (cmd === 'pnpm' && args.includes('build') && failBuild) {
          throw new Error('Simulated dashboard build error');
        }
        return { stdout: 'ok\n', stderr: '' };
      };

      const runtime = new OmniRuntime({
        dataDir: tmpDir,
        watchPlugins: false,
        updateExecImpl: mockExec,
        installModeOverride: 'git',
      });
      runtime.repos.createConnection({
        providerId: 'inferway',
        label: 'Must Survive Update',
        credential: { apiKey: 'keep_me_safe' },
      });

      let restartCalled = false;
      runtime.updater.setRestartHandler(() => {
        restartCalled = true;
      });

      // 1. Successful pipeline
      const jobOk = await runtime.updater.runApplyPipeline(false);
      expect(jobOk.phase).toBe('restarting');
      expect(restartCalled).toBe(true);
      expect(jobOk.backupPath && fs.existsSync(jobOk.backupPath)).toBe(true);
      expect(commands.some((c) => c.startsWith('git fetch'))).toBe(true);
      expect(commands.some((c) => c.startsWith('git pull --ff-only'))).toBe(true);
      expect(commands.some((c) => c.includes('dashboard build'))).toBe(true);
      expect(runtime.repos.listConnections()[0]?.credential.apiKey).toBe('keep_me_safe');

      // 2. Failing build triggers automatic git reset --hard rollback
      commands.length = 0;
      failBuild = true;
      const jobFail = await runtime.updater.runApplyPipeline(false);
      expect(jobFail.phase).toBe('failed');
      expect(jobFail.rolledBack).toBe(true);
      expect(commands).toContain('git reset --hard abc1234567890');
      expect(runtime.repos.listConnections()[0]?.credential.apiKey).toBe('keep_me_safe');

      runtime.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('blocks live apply in Docker mode with host pull instructions', async () => {
    const runtime = new OmniRuntime({
      dataDir: ':memory:',
      watchPlugins: false,
      installModeOverride: 'docker',
    });
    const app = createGatewayApp(runtime);
    const cookie = await authCookie(app);
    const res = await app.request('/api/admin/update/apply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string };
    expect(json.error).toContain('docker compose pull');
    runtime.close();
  });

  it('supports end-to-end portable account export -> preview -> import across two gateway instances', async () => {
    const rtA = new OmniRuntime({ dataDir: ':memory:', masterKeyEnv: 'instance-a-key', watchPlugins: false });
    const appA = createGatewayApp(rtA);
    const cookieA = await authCookie(appA);

    await appA.request('/api/admin/connections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ providerId: 'workbuddy', label: 'WorkBuddy Pro', credential: { region: 'intl', apiKey: 'wb_key_secret' } }),
    });

    // Rejects missing passphrase unless unencrypted=true
    const badExp = await appA.request('/api/admin/backup/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ scope: 'accounts' }),
    });
    expect(badExp.status).toBe(400);

    // Export passphrase-encrypted accounts
    const expRes = await appA.request('/api/admin/backup/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieA },
      body: JSON.stringify({ scope: 'accounts', passphrase: 'strong-export-pass' }),
    });
    expect(expRes.status).toBe(200);
    const expJson = (await expRes.json()) as { envelope: Record<string, unknown>; filename: string; encrypted: boolean; counts: { accounts: number } };
    expect(expJson.encrypted).toBe(true);
    expect(expJson.filename.endsWith('.enc')).toBe(true);
    expect(expJson.counts.accounts).toBe(1);

    // Import on brand-new gateway instance B with a completely different master key
    const rtB = new OmniRuntime({ dataDir: ':memory:', masterKeyEnv: 'instance-b-key', watchPlugins: false });
    const appB = createGatewayApp(rtB);
    const cookieB = await authCookie(appB);

    // Preview without passphrase asks for passphrase cleanly
    const prevLocked = await appB.request('/api/admin/backup/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ bundle: expJson.envelope }),
    });
    expect(prevLocked.status).toBe(200);
    const prevLockedJson = (await prevLocked.json()) as { needsPassphrase: boolean };
    expect(prevLockedJson.needsPassphrase).toBe(true);

    // Preview with passphrase unlocks summary
    const prevOpen = await appB.request('/api/admin/backup/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ bundle: expJson.envelope, passphrase: 'strong-export-pass' }),
    });
    expect(prevOpen.status).toBe(200);
    const prevOpenJson = (await prevOpen.json()) as { needsPassphrase: boolean; preview: { accounts: { total: number } } };
    expect(prevOpenJson.needsPassphrase).toBe(false);
    expect(prevOpenJson.preview.accounts.total).toBe(1);

    // Import into instance B
    const impRes = await appB.request('/api/admin/backup/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookieB },
      body: JSON.stringify({ bundle: expJson.envelope, passphrase: 'strong-export-pass', mode: 'skip' }),
    });
    expect(impRes.status).toBe(200);
    const impJson = (await impRes.json()) as { ok: boolean; result: { accounts: { imported: number } } };
    expect(impJson.ok).toBe(true);
    expect(impJson.result.accounts.imported).toBe(1);
    expect(rtB.repos.listConnections()[0]?.credential.apiKey).toBe('wb_key_secret');

    rtA.close();
    rtB.close();
  });
});
