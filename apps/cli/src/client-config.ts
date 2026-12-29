import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type ClientTarget = 'claude-code' | 'codex' | 'cursor' | 'cline' | 'workbuddy';

export interface ConfigureClientOptions {
  baseUrl: string;
  apiKey: string;
  model?: string;
  homeDir?: string;
  cwd?: string;
  dryRun?: boolean;
}

export interface ConfigureClientResult {
  client: ClientTarget;
  filePath: string;
  backupPath: string | null;
  written: boolean;
  preview: string;
  notes: string[];
}

export function writeFileWithBackup(filePath: string, content: string): { backupPath: string | null } {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let backupPath: string | null = null;
  if (fs.existsSync(filePath)) {
    backupPath = `${filePath}.bak`;
    fs.copyFileSync(filePath, backupPath);
  }
  const tmpPath = `${filePath}.omni.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
  return { backupPath };
}

function normalizeBase(raw: string): string {
  return raw.trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
}

function upsertTomlSection(existing: string, sectionHeader: string, body: string): string {
  const escaped = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const sectionRe = new RegExp(`^\\[${escaped}\\][\\s\\S]*?(?=^\\[|\\Z)`, 'm');
  const block = `[${sectionHeader}]\n${body.trim()}\n`;
  if (sectionRe.test(existing)) {
    return existing.replace(sectionRe, block);
  }
  const sep = existing.trim().length > 0 ? '\n\n' : '';
  return `${existing.trimEnd()}${sep}${block}`;
}

export function configureClient(
  client: ClientTarget,
  opts: ConfigureClientOptions
): ConfigureClientResult {
  const home = opts.homeDir ?? os.homedir();
  const cwd = opts.cwd ?? process.cwd();
  const base = normalizeBase(opts.baseUrl);
  const openAiBase = `${base}/v1`;
  const model = opts.model?.trim() || 'combo/coding-max';
  const apiKey = opts.apiKey.trim();

  if (client === 'claude-code') {
    const filePath = path.join(home, '.claude', 'settings.json');
    let current: Record<string, unknown> = {};
    if (fs.existsSync(filePath)) {
      try {
        current = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      } catch {
        current = {};
      }
    }
    const existingEnv =
      current.env && typeof current.env === 'object' && !Array.isArray(current.env)
        ? (current.env as Record<string, unknown>)
        : {};
    const merged = {
      ...current,
      env: {
        ...existingEnv,
        ANTHROPIC_BASE_URL: base,
        ANTHROPIC_AUTH_TOKEN: apiKey,
        ANTHROPIC_MODEL: model,
      },
    };
    const content = JSON.stringify(merged, null, 2) + '\n';
    const backupPath = opts.dryRun ? null : writeFileWithBackup(filePath, content).backupPath;
    return {
      client,
      filePath,
      backupPath,
      written: !opts.dryRun,
      preview: content,
      notes: ['Restart Claude Code (`claude`) to route through Omni-RedRouter.'],
    };
  }

  if (client === 'codex') {
    const filePath = path.join(home, '.codex', 'config.toml');
    const existing = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
    let updated = existing;
    if (/^model_provider\s*=/m.test(updated)) {
      updated = updated.replace(/^model_provider\s*=.*$/m, 'model_provider = "omni"');
    } else {
      updated = `model_provider = "omni"\n${updated}`;
    }
    if (/^model\s*=/m.test(updated)) {
      updated = updated.replace(/^model\s*=.*$/m, `model = "${model}"`);
    } else {
      updated = `model = "${model}"\n${updated}`;
    }
    updated = upsertTomlSection(
      updated,
      'model_providers.omni',
      `name = "Omni-RedRouter"\nbase_url = "${openAiBase}"\nenv_key = "OMNI_API_KEY"\nwire_api = "responses"`
    );
    const backupPath = opts.dryRun ? null : writeFileWithBackup(filePath, updated).backupPath;
    return {
      client,
      filePath,
      backupPath,
      written: !opts.dryRun,
      preview: updated,
      notes: [
        `Export your key in your shell before running Codex: export OMNI_API_KEY="${apiKey}"`,
        'PowerShell: $env:OMNI_API_KEY = "<YOUR_KEY>"',
      ],
    };
  }

  if (client === 'workbuddy') {
    const filePath = path.join(home, '.workbuddy', 'config.json');
    let current: Record<string, unknown> = {};
    if (fs.existsSync(filePath)) {
      try {
        current = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown>;
      } catch {
        current = {};
      }
    }
    const merged = {
      ...current,
      apiBaseUrl: openAiBase,
      anthropicBaseUrl: base,
      apiKey,
      defaultModel: model,
    };
    const content = JSON.stringify(merged, null, 2) + '\n';
    const backupPath = opts.dryRun ? null : writeFileWithBackup(filePath, content).backupPath;
    return {
      client,
      filePath,
      backupPath,
      written: !opts.dryRun,
      preview: content,
      notes: ['Restart WorkBuddy to pick up the new Omni-RedRouter gateway settings.'],
    };
  }

  if (client === 'cursor') {
    const filePath = path.join(cwd, '.omni-cursor-config.json');
    const content =
      JSON.stringify(
        {
          provider: 'OpenAI Compatible (Omni-RedRouter)',
          overrideOpenAIBaseUrl: openAiBase,
          apiKey,
          model,
          instructions: 'Cursor Settings -> Models -> Override OpenAI Base URL -> paste overrideOpenAIBaseUrl and apiKey.',
        },
        null,
        2
      ) + '\n';
    const backupPath = opts.dryRun ? null : writeFileWithBackup(filePath, content).backupPath;
    return {
      client,
      filePath,
      backupPath,
      written: !opts.dryRun,
      preview: content,
      notes: ['Cursor stores model overrides in its encrypted app state; copy values from the generated file into Cursor Settings -> Models.'],
    };
  }

  // cline
  const filePath = path.join(cwd, '.omni-cline-config.json');
  const content =
    JSON.stringify(
      {
        apiProvider: 'openai',
        openAiBaseUrl: openAiBase,
        openAiApiKey: apiKey,
        openAiModelId: model,
        anthropicBaseUrl: base,
      },
      null,
      2
    ) + '\n';
  const backupPath = opts.dryRun ? null : writeFileWithBackup(filePath, content).backupPath;
  return {
    client,
    filePath,
    backupPath,
    written: !opts.dryRun,
    preview: content,
    notes: ['In Cline Settings -> API Provider -> choose OpenAI Compatible and paste openAiBaseUrl, openAiApiKey, and openAiModelId.'],
  };
}
