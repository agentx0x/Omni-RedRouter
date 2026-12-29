import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createGatewayApp } from './app.ts';
import { OmniRuntime } from './runtime.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 20128);
const hostname = process.env.HOSTNAME ?? '127.0.0.1';
const isLoopback = hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1';
// Default to requiring API keys for proxy routes; only allow opt-out via REQUIRE_API_KEY=false on strict loopback
const requireApiKey = process.env.REQUIRE_API_KEY === 'false' && isLoopback ? false : true;

const runtime = new OmniRuntime({ port, enableAutoUpdatePolling: true });
const dashboardDistDir = path.resolve(__dirname, '../../dashboard/dist');
const app = createGatewayApp(runtime, { dashboardDistDir, requireApiKey });

// Periodic pruner (logs 14d, audit logs 90d, expired sessions)
const pruneTimer = setInterval(() => {
  runtime.repos.pruneOldLogs(14 * 86400_000);
  runtime.repos.pruneOldAuditLogs(90 * 86400_000);
  runtime.repos.pruneExpiredSessions();
}, 6 * 3600_000);
pruneTimer.unref();

const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
  runtime.tunnel.setTargetPort(info.port);
  const memMb = Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
  const hostDisplay = hostname === '0.0.0.0' ? 'localhost' : hostname;
  console.log(`\n  ◉ Omni-RedRouter v${runtime.version}`);
  console.log(`  ├─ Dashboard : http://${hostDisplay}:${info.port}`);
  console.log(`  ├─ OpenAI API: http://${hostDisplay}:${info.port}/v1`);
  console.log(`  ├─ Claude API: http://${hostDisplay}:${info.port}/v1/messages`);
  console.log(`  ├─ Security  : Admin Auth ON · API Keys ${requireApiKey ? 'REQUIRED' : 'local-optional'} · Split-Plane Tunnel Guard ON`);
  console.log(`  ├─ Providers : ${runtime.registry.list().length} loaded (WorkBuddy + Inferway + 9Router pack)`);
  console.log(`  └─ Memory RSS: ${memMb} MB`);
  if (runtime.setupToken && runtime.repos.countUsers() === 0) {
    console.log(`\n  🔐 First-run Admin Setup required! Open the Dashboard to create your Admin account.`);
    console.log(`     One-time Remote Setup Token: ${runtime.setupToken}`);
  }
  console.log('');
});

function scheduleSelfRestart(): void {
  const isSupervised = Boolean(process.env.PM2_HOME || process.env.INVOCATION_ID || process.env.OMNI_SUPERVISED === 'true');
  const finishExit = () => {
    runtime.close();
    if (!isSupervised) {
      const args = [...process.execArgv, ...process.argv.slice(1)];
      const helperScript = `
        const { spawn } = require('node:child_process');
        setTimeout(() => {
          const child = spawn(process.argv[1], JSON.parse(process.argv[2]), {
            cwd: process.argv[3],
            env: process.env,
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          child.unref();
        }, 900);
      `;
      const handoff = spawn(process.execPath, ['-e', helperScript, process.execPath, JSON.stringify(args), process.cwd()], {
        cwd: process.cwd(),
        env: process.env,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      handoff.unref();
    }
    process.exit(0);
  };

  try {
    server.close(() => finishExit());
    setTimeout(finishExit, 2000).unref();
  } catch {
    finishExit();
  }
}

runtime.updater.setRestartHandler(() => {
  console.log('\n  ↻ Omni-RedRouter update applied — restarting gateway safely...\n');
  scheduleSelfRestart();
});

process.on('SIGINT', () => {
  runtime.close();
  process.exit(0);
});

process.on('SIGTERM', () => {
  runtime.close();
  process.exit(0);
});
