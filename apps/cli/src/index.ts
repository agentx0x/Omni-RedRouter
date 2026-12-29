#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { compileYamlProvider } from '@omni/core';
import { runProviderConformanceSuite } from '@omni/provider-sdk';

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
  omni create provider <id>     Scaffold a new Level 1 YAML provider plugin in ./plugins/
  omni test provider <file>     Run the SDK conformance test suite on a YAML provider plugin
  omni health [url]             Check running gateway health & memory usage
  omni tunnel status            Inspect Cloudflare / Tailscale tunnel status (--url, --key or OMNI_ADMIN_KEY)
  omni tunnel start <mode>      Start a safe tunnel: cloudflare-quick | cloudflare-named | tailscale-serve | tailscale-funnel
                                Options: --token <cf-token> --hostname <api.domain.com> --url <gateway> --key <admin-key>
  omni tunnel stop              Stop active gateway tunnel
`);
    return;
  }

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
    const url = (sub ?? 'http://127.0.0.1:20128').replace(/\/+$/, '');
    const res = await fetch(`${url}/api/health`);
    console.log(JSON.stringify(await res.json(), null, 2));
    return;
  }

  if (cmd === 'tunnel') {
    const gatewayUrl = getFlag('--url') ?? process.env.OMNI_URL ?? 'http://127.0.0.1:20128';
    const apiKey = getFlag('--key') ?? process.env.OMNI_ADMIN_KEY;
    if (!apiKey) {
      console.error('Tip: Pass --key <admin-scoped omni_sk_...> or set OMNI_ADMIN_KEY for authenticated tunnel control.');
    }

    if (sub === 'status') {
      const data = await adminRequest(gatewayUrl, apiKey, '/api/admin/tunnel/status?detect=1');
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
      const data = await adminRequest(gatewayUrl, apiKey, '/api/admin/tunnel/start', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    if (sub === 'stop') {
      const data = await adminRequest(gatewayUrl, apiKey, '/api/admin/tunnel/stop', { method: 'POST' });
      console.log(JSON.stringify(data, null, 2));
      return;
    }
  }

  console.error(`Unknown command: ${args.join(' ')}`);
  process.exit(1);
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
