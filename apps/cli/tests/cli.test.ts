import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { configureClient } from '../src/client-config.ts';

describe('@omni/cli safe .bak-backed client config writers', () => {
  it('merges Claude Code settings.json while creating a .bak backup of existing settings', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cli-claude-'));
    try {
      const claudeDir = path.join(tmpHome, '.claude');
      fs.mkdirSync(claudeDir, { recursive: true });
      const settingsPath = path.join(claudeDir, 'settings.json');
      fs.writeFileSync(
        settingsPath,
        JSON.stringify({ theme: 'dark', env: { EXISTING_VAR: 'keep-me' } }, null, 2),
        'utf8'
      );

      const res = configureClient('claude-code', {
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'omni_sk_test123',
        model: 'combo/coding-max',
        homeDir: tmpHome,
      });

      expect(res.written).toBe(true);
      expect(res.backupPath).toBe(`${settingsPath}.bak`);
      expect(fs.existsSync(res.backupPath!)).toBe(true);

      const written = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as {
        theme: string;
        env: Record<string, string>;
      };
      expect(written.theme).toBe('dark');
      expect(written.env.EXISTING_VAR).toBe('keep-me');
      expect(written.env.ANTHROPIC_BASE_URL).toBe('https://api.example.com');
      expect(written.env.ANTHROPIC_AUTH_TOKEN).toBe('omni_sk_test123');
      expect(written.env.ANTHROPIC_MODEL).toBe('combo/coding-max');
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  it('writes Codex config.toml with [model_providers.omni] and supports dry-run without touching disk', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cli-codex-'));
    try {
      const dry = configureClient('codex', {
        baseUrl: 'http://127.0.0.1:20128',
        apiKey: 'omni_sk_abc',
        model: 'workbuddy/glm-5',
        homeDir: tmpHome,
        dryRun: true,
      });
      expect(dry.written).toBe(false);
      expect(fs.existsSync(dry.filePath)).toBe(false);
      expect(dry.preview).toContain('[model_providers.omni]');
      expect(dry.preview).toContain('base_url = "http://127.0.0.1:20128/v1"');

      const real = configureClient('codex', {
        baseUrl: 'http://127.0.0.1:20128',
        apiKey: 'omni_sk_abc',
        model: 'workbuddy/glm-5',
        homeDir: tmpHome,
      });
      expect(real.written).toBe(true);
      expect(fs.existsSync(real.filePath)).toBe(true);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });
});
