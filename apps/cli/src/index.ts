#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { compileYamlProvider } from '@omni/core';
import { runProviderConformanceSuite } from '@omni/provider-sdk';
import { configureClient, type ClientTarget } from './client-config.ts';

const args = process.argv.slice(2);
const [cmd, sub, arg] = args;

function getFlag(name: string): string | undefined {
  const idx = args.indexOf(name);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1]!.startsWith('--')) {
    return args[idx + 1];
  }
  return undefined;
}

function hasFlag(name: string): boolean {
  return args.includes(name);
}

async function adminRequest(gatewayUrl: string, apiKey: string | undefined, endpoint: string, init?: RequestInit) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetch(`${gatewayUrl.replace(/\/+$/, '')}${endpoint}`, { ...init, headers });
  const text = await res.text();
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    // plain text
  }
  if (!res.ok) {
    const msg =
      typeof json === 'object' && json !== null && 'error' in json ? String((json as { error: unknown }).error) : text;
    throw new Error(`HTTP ${res.status}: ${msg}`);
  }
  return json;
}

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(`
Omni-RedRouter CLI (omni)

Commands:
  omni create provider <id>        Scaffold a new Level 1 YAML provider plugin in ./plugins/
  omni test provider <file>        Run the SDK conformance test suite on a YAML provider plugin
  omni health [url]                Check running gateway health & memory usage

  omni configure <client>          Safely write .bak-backed client config:
                                   claude-code | codex | workbuddy | cursor | cline
                                   Options: --url <base> --tunnel --key <omni_sk_...> --model <id> --dry-run

  omni tunnel status               Inspect Cloudflare / Tailscale tunnel status
  omni tunnel start <mode>         Start: cloudflare-quick | cloudflare-named | tailscale-serve | tailscale-funnel
                                   Options: --token <cf-token> --hostname <api.domain.com> --url <gw> --key <admin-key>
  omni tunnel stop                 Stop active gateway tunnel

  omni export --out <file>         Export portable accounts/full backup (--scope accounts|full --passphrase <p> | --unencrypted)
  omni import <file>               Import portable backup (--mode skip|overwrite|replace --passphrase <p>)
  omni update [--check | --apply]  Check for GitHub updates or trigger 1-click safe update (--auto-stash)
`);
    return;
  }

  const gatewayUrl = getFlag('--url') ?? process.env.OMNI_URL ?? 'http://127.0.0.1:20128';
  const adminKey = getFlag('--key') ?? process.env.OMNI_ADMIN_KEY;

  if (cmd === 'create' && sub === 'provider' && arg) {
    const id = arg.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    const dir = path.resolve(process.cwd(), 'plugins');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.provider.yaml`);
    const template = `id: ${id}
name: ${id.toUpperCase()} AI
aliases: [${id.slice(0, 3)}]
version: "1.0.0"
extends: openai-compatible
baseUrl: https://api.${id}.example/v1
tier: cheap
category: apikey
color: "#EF4444"
capabilities: [chat, stream, tools]
auth:
  kind: apiKey
  header: Authorization
  prefix: "Bearer "
models:
  - id: ${id}-large
    contextWindow: 128000
    pricing:
      inputPerM: 0.5
      outputPerM: 1.5
`;
    fs.writeFileSync(file, template, 'utf8');
    console.log(`Created provider plugin: ${file}`);
    console.log('Drop your API key in the dashboard Provider Store — it hot-loads automatically!');
    return;
  }

  if (cmd === 'test' && sub === 'provider' && arg) {
    const text = fs.readFileSync(path.resolve(arg), 'utf8');
    const mod = compileYamlProvider(text);
    const res = await runProviderConformanceSuite(mod);
    for (const c of res.checks) {
      console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? ` (${c.detail})` : ''}`);
    }
    process.exit(res.passed ? 0 : 1);
  }

  if (cmd === 'health') {
    const url = (sub ?? gatewayUrl).replace(/\/+$/, '');
    const res = await fetch(`${url}/api/health`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'configure') {
    const validTargets: ClientTarget[] = ['claude-code', 'codex', 'cursor', 'cline', 'workbuddy'];
    const target = sub as ClientTarget | undefined;
    if (!target || !validTargets.includes(target)) {
      console.error(`Choose a client: ${validTargets.join(' | ')}`);
      process.exit(1);
    }
    let effectiveUrl = gatewayUrl;
    if (hasFlag('--tunnel')) {
      const tunnel = (await adminRequest(gatewayUrl, adminKey, '/api/admin/tunnel/status')) as {
        publicUrl?: string | null;
      };
      if (!tunnel.publicUrl) {
        throw new Error('No active tunnel URL found. Start a tunnel first with `omni tunnel start`.');
      }
      effectiveUrl = tunnel.publicUrl;
    }
    const apiKey = getFlag('--key') ?? process.env.OMNI_API_KEY ?? '<YOUR_OMNI_API_KEY>';
    const model = getFlag('--model') ?? 'combo/coding-max';
    const dryRun = hasFlag('--dry-run');
    const result = configureClient(target, { baseUrl: effectiveUrl, apiKey, model, dryRun });
    console.log(`\n  ◉ Configured ${result.client}${result.written ? '' : ' (dry-run)'}`);
    console.log(`  ├─ File   : ${result.filePath}`);
    if (result.backupPath) console.log(`  ├─ Backup : ${result.backupPath}`);
    for (const n of result.notes) console.log(`  └─ Note   : ${n}`);
    if (dryRun) {
      console.log('\n--- Preview ---\n' + result.preview);
    }
    return;
  }

  if (cmd === 'tunnel') {
    if (!adminKey) {
      console.error('Tip: Pass --key <admin-scoped omni_sk_...> or set OMNI_ADMIN_KEY for authenticated tunnel control.');
    }

    if (sub === 'status') {
      const data = await adminRequest(gatewayUrl, adminKey, '/api/admin/tunnel/status?detect=1');
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    if (sub === 'start') {
      let mode = arg ?? 'cloudflare-quick';
      if (mode === 'cloudflare') mode = getFlag('--token') ? 'cloudflare-named' : 'cloudflare-quick';
      if (mode === 'tailscale') mode = hasFlag('--funnel') ? 'tailscale-funnel' : 'tailscale-serve';
      const body: Record<string, unknown> = { mode };
      const token = getFlag('--token');
      const hostname = getFlag('--hostname');
      if (token) body.cloudflareToken = token;
      if (hostname) body.cloudflareHostname = hostname;
      const data = await adminRequest(gatewayUrl, adminKey, '/api/admin/tunnel/start', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    if (sub === 'stop') {
      const data = await adminRequest(gatewayUrl, adminKey, '/api/admin/tunnel/stop', { method: 'POST' });
      console.log(JSON.stringify(data, null, 2));
      return;
    }
  }

  if (cmd === 'export') {
    const scope = (getFlag('--scope') === 'full' ? 'full' : 'accounts') as 'accounts' | 'full';
    const passphrase = getFlag('--passphrase');
    const unencrypted = hasFlag('--unencrypted');
    const outFlag = getFlag('--out');
    const res = (await adminRequest(gatewayUrl, adminKey, '/api/admin/backup/export', {
      method: 'POST',
      body: JSON.stringify({ scope, passphrase, unencrypted }),
    })) as { envelope: unknown; filename: string; counts: Record<string, number> };
    const dest = path.resolve(outFlag ?? res.filename);
    fs.writeFileSync(dest, JSON.stringify(res.envelope, null, 2) + '\n', 'utf8');
    console.log(`Exported ${scope} backup to ${dest} (${JSON.stringify(res.counts)})`);
    return;
  }

  if (cmd === 'import' && sub) {
    const filePath = path.resolve(sub);
    const raw = fs.readFileSync(filePath, 'utf8');
    let bundle: unknown = raw;
    try {
      bundle = JSON.parse(raw);
    } catch {
      // pass raw text
    }
    const mode = getFlag('--mode') ?? 'skip';
    const passphrase = getFlag('--passphrase');
    const res = await adminRequest(gatewayUrl, adminKey, '/api/admin/backup/import', {
      method: 'POST',
      body: JSON.stringify({ bundle, passphrase, mode }),
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'update') {
    if (hasFlag('--apply')) {
      const res = await adminRequest(gatewayUrl, adminKey, '/api/admin/update/apply', {
        method: 'POST',
        body: JSON.stringify({ autoStash: hasFlag('--auto-stash') }),
      });
      console.log(JSON.stringify(res, null, 2));
      return;
    }
    const res = await adminRequest(gatewayUrl, adminKey, '/api/admin/update/check', { method: 'POST' });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  console.error(`Unknown command: ${args.join(' ')}`);
  process.exit(1);
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
