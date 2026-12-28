#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { compileYamlProvider } from '@omni/core';
import { runProviderConformanceSuite } from '@omni/provider-sdk';

const [, , cmd, sub, arg] = process.argv;

async function main() {
  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(`
Omni-RedRouter CLI (omni)

Commands:
  omni create provider <id>     Scaffold a new Level 1 YAML provider plugin in ./plugins/
  omni test provider <file>     Run the SDK conformance test suite on a YAML provider plugin
  omni health [url]             Check running gateway health & memory usage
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

  console.error(`Unknown command: ${process.argv.slice(2).join(' ')}`);
  process.exit(1);
}

void main();
