import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OmniDatabase,
  OmniRepositories,
  decryptWithPassphrase,
  encryptWithPassphrase,
  loadOrCreateMasterKey,
} from '../src/index.ts';

describe('@omni/db portable export & import', () => {
  it('encrypts and decrypts payloads with scrypt passphrase and rejects wrong passphrase or tampering', () => {
    const enc = encryptWithPassphrase({ accounts: [{ label: 'WorkBuddy #1', apiKey: 'wb_secret_99' }] }, 'my-vault-pass');
    expect(enc.startsWith('omni-p1:')).toBe(true);
    expect(enc).not.toContain('wb_secret_99');

    const dec = decryptWithPassphrase<{ accounts: Array<{ label: string; apiKey: string }> }>(enc, 'my-vault-pass');
    expect(dec.accounts[0]?.apiKey).toBe('wb_secret_99');

    expect(() => decryptWithPassphrase(enc, 'wrong-pass')).toThrow(/Invalid passphrase/i);

    const tampered = enc.slice(0, -2) + (enc.endsWith('aa') ? 'bb' : 'aa');
    expect(() => decryptWithPassphrase(tampered, 'my-vault-pass')).toThrow(/Invalid passphrase/i);

    expect(() => encryptWithPassphrase({ ok: true }, 'abc')).toThrow(/at least 4 characters/i);
  });

  it('exports accounts with passphrase and imports into a fresh DB with a different master key', () => {
    const sourceDb = new OmniDatabase({ dbPath: ':memory:' });
    const sourceRepos = new OmniRepositories(sourceDb, loadOrCreateMasterKey('machine-a-secret'));

    sourceRepos.createConnection({
      providerId: 'workbuddy',
      label: 'WB Main',
      priority: 1,
      credential: { region: 'intl', apiKey: 'wb_live_token_1' },
      settings: { note: 'primary' },
    });
    sourceRepos.createConnection({
      providerId: 'inferway',
      label: 'Inferway Free',
      priority: 2,
      credential: { apiKey: 'inferway_key_2' },
    });

    const envelope = sourceRepos.exportPortableBundle({
      scope: 'accounts',
      passphrase: 'portable-password-123',
      appVersion: '0.1.0',
    });
    expect(envelope.format).toBe('omni-redrouter-export');
    expect(envelope.encrypted).toBe(true);
    expect(typeof envelope.payload).toBe('string');

    // Fresh machine B with completely different master key
    const targetDb = new OmniDatabase({ dbPath: ':memory:' });
    const targetRepos = new OmniRepositories(targetDb, loadOrCreateMasterKey('machine-b-totally-different'));

    const inspected = targetRepos.inspectBackupFormat(JSON.stringify(envelope));
    expect(inspected.needsPassphrase).toBe(true);
    expect(inspected.sourceFormat).toBe('portable-encrypted');

    const parsed = targetRepos.parseBackupBundle(JSON.stringify(envelope), 'portable-password-123');
    const preview = targetRepos.previewImportBundle(parsed);
    expect(preview.accounts.total).toBe(2);
    expect(preview.accounts.newCount).toBe(2);
    expect(preview.accounts.conflictCount).toBe(0);

    const res = targetRepos.importBackupData(parsed, 'skip');
    expect(res.accounts).toEqual({ imported: 2, updated: 0, skipped: 0 });

    const restored = targetRepos.listConnections();
    expect(restored).toHaveLength(2);
    expect(restored.find((c) => c.label === 'WB Main')?.credential.apiKey).toBe('wb_live_token_1');
    expect(restored.find((c) => c.label === 'Inferway Free')?.credential.apiKey).toBe('inferway_key_2');

    sourceDb.close();
    targetDb.close();
  });

  it('handles skip, overwrite, and replace conflict modes for full system backups (plain JSON)', () => {
    const dbA = new OmniDatabase({ dbPath: ':memory:' });
    const reposA = new OmniRepositories(dbA, loadOrCreateMasterKey('key-a'));
    reposA.createConnection({ providerId: 'inferway', label: 'Acct 1', credential: { apiKey: 'new_key_v2' } });
    reposA.createConnection({ providerId: 'workbuddy', label: 'Acct 2', credential: { apiKey: 'wb_key_2' } });
    reposA.upsertCombo({ name: 'fast-code', steps: [{ id: 's1', target: 'inferway/qwen4' }] });
    reposA.upsertEndpoint({ slug: 'team', name: 'Team Endpoint', defaultModel: 'combo/fast-code' });
    reposA.upsertBudget({
      scopeKind: 'provider',
      scopeId: 'inferway',
      mode: 'hard',
      windows: [{ id: 'w1', kind: 'calendar', unit: 'tokens', limit: 1_000_000, calendarPeriod: 'day' }],
    });
    reposA.setSetting('alert_channels', [{ id: 'al_1', type: 'discord', url: 'https://discord.com/hook/1', enabled: true }]);

    const envelope = reposA.exportPortableBundle({ scope: 'full', appVersion: '0.2.0' });
    expect(envelope.encrypted).toBe(false);

    const dbB = new OmniDatabase({ dbPath: ':memory:' });
    const reposB = new OmniRepositories(dbB, loadOrCreateMasterKey('key-b'));
    reposB.createConnection({ providerId: 'inferway', label: 'Acct 1', credential: { apiKey: 'old_key_v1' } });
    reposB.createConnection({ providerId: 'openai', label: 'Local Only', credential: { apiKey: 'oa_local' } });

    const parsed = reposB.parseBackupBundle(envelope as unknown as Record<string, unknown>);
    const preview = reposB.previewImportBundle(parsed);
    expect(preview.accounts.conflictCount).toBe(1);
    expect(preview.accounts.newCount).toBe(1);
    expect(preview.combos.total).toBe(1);
    expect(preview.endpoints.total).toBe(1);
    expect(preview.budgets.total).toBe(1);

    // 1. Skip duplicates: keeps old_key_v1, adds Acct 2
    const skipRes = reposB.importBackupData(parsed, 'skip');
    expect(skipRes.accounts).toEqual({ imported: 1, updated: 0, skipped: 1 });
    expect(reposB.listConnections().find((c) => c.label === 'Acct 1')?.credential.apiKey).toBe('old_key_v1');

    // 2. Overwrite existing: updates Acct 1 to new_key_v2, keeps Local Only
    const ovRes = reposB.importBackupData(parsed, 'overwrite');
    expect(ovRes.accounts).toEqual({ imported: 0, updated: 2, skipped: 0 });
    expect(reposB.listConnections().find((c) => c.label === 'Acct 1')?.credential.apiKey).toBe('new_key_v2');
    expect(reposB.listConnections().some((c) => c.label === 'Local Only')).toBe(true);

    // 3. Replace all: removes Local Only, keeps only the 2 imported accounts
    const repRes = reposB.importBackupData(parsed, 'replace');
    expect(repRes.accounts).toEqual({ imported: 2, updated: 0, skipped: 0 });
    expect(reposB.listConnections()).toHaveLength(2);
    expect(reposB.listConnections().some((c) => c.label === 'Local Only')).toBe(false);
    expect(reposB.listCombos()).toHaveLength(1);
    expect(reposB.listBudgets()).toHaveLength(1);
    expect(reposB.getSetting<Array<{ url: string }>>('alert_channels')?.[0]?.url).toBe('https://discord.com/hook/1');

    dbA.close();
    dbB.close();
  });

  it('auto-detects legacy master-key backup bundles and creates atomic SQLite file backups', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-db-portability-'));
    try {
      const dbPath = path.join(tmpDir, 'omni.sqlite');
      const key = loadOrCreateMasterKey('same-machine-key');
      const db = new OmniDatabase({ dbPath });
      const repos = new OmniRepositories(db, key);
      repos.createConnection({ providerId: 'inferway', label: 'Legacy Acct', credential: { apiKey: 'leg_123' } });

      // Legacy v1 bundle
      const legacyBundle = repos.exportBackupBundle();
      expect(legacyBundle.startsWith('v1:')).toBe(true);

      // Same-machine restore succeeds
      const db2 = new OmniDatabase({ dbPath: ':memory:' });
      const repos2 = new OmniRepositories(db2, key);
      const parsed = repos2.parseBackupBundle(legacyBundle);
      expect(parsed.sourceFormat).toBe('legacy-master-key');
      repos2.importBackupData(parsed, 'skip');
      expect(repos2.listConnections()[0]?.credential.apiKey).toBe('leg_123');
      db2.close();

      // Different-machine restore gives clear error
      const db3 = new OmniDatabase({ dbPath: ':memory:' });
      const repos3 = new OmniRepositories(db3, loadOrCreateMasterKey('other-machine-key'));
      expect(() => repos3.parseBackupBundle(legacyBundle)).toThrow(/original machine/i);
      db3.close();

      // Atomic SQLite VACUUM INTO snapshot
      const snapPath = path.join(tmpDir, 'backups', 'omni-pre-update-test.sqlite');
      db.backupToFile(snapPath);
      expect(fs.existsSync(snapPath)).toBe(true);

      const snapDb = new OmniDatabase({ dbPath: snapPath });
      const snapRepos = new OmniRepositories(snapDb, key);
      expect(snapRepos.listConnections()).toHaveLength(1);
      expect(snapRepos.listConnections()[0]?.label).toBe('Legacy Acct');
      snapDb.close();
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
