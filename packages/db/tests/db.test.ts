import { describe, expect, it } from 'vitest';
import {
  OmniDatabase,
  OmniRepositories,
  decryptJson,
  encryptJson,
  hashPassword,
  loadOrCreateMasterKey,
  verifyPassword,
} from '../src/index.ts';

describe('@omni/db', () => {
  it('encrypts and decrypts credentials with AES-256-GCM and rejects tampering', () => {
    const key = loadOrCreateMasterKey();
    const enc = encryptJson({ apiKey: 'inferway_live_secret_123' }, key);
    expect(enc).not.toContain('inferway_live_secret_123');
    expect(decryptJson<{ apiKey: string }>(enc, key).apiKey).toBe('inferway_live_secret_123');

    const tampered = enc.slice(0, -2) + (enc.endsWith('aa') ? 'bb' : 'aa');
    expect(() => decryptJson(tampered, key)).toThrow();
  });

  it('hashes and verifies passwords with scrypt', () => {
    const h = hashPassword('super-secret-pass');
    expect(verifyPassword('super-secret-pass', h)).toBe(true);
    expect(verifyPassword('wrong-pass', h)).toBe(false);
  });

  it('persists connections, combos, endpoints, keys, budgets, and usage rollups', () => {
    const db = new OmniDatabase({ dbPath: ':memory:' });
    const repos = new OmniRepositories(db, loadOrCreateMasterKey());

    const conn = repos.createConnection({
      providerId: 'inferway',
      label: 'Inferway Free #1',
      credential: { apiKey: 'inferway_live_abc' },
    });
    expect(conn.credential.apiKey).toBe('inferway_live_abc');

    const combo = repos.upsertCombo({
      name: 'coding-max',
      steps: [{ id: 's1', target: 'workbuddy/glm-5' }, { id: 's2', target: 'inferway/qwen4' }],
    });
    expect(combo.steps).toHaveLength(2);

    const ep = repos.upsertEndpoint({ slug: 'coding', name: 'Coding API', defaultModel: 'combo/coding-max' });
    const { record: keyRec, rawKey } = repos.createApiKey({ label: 'Cursor Laptop', endpointId: ep.id });
    expect(rawKey.startsWith('omni_sk_')).toBe(true);
    expect(repos.verifyApiKey(rawKey)?.id).toBe(keyRec.id);
    expect(repos.verifyApiKey('omni_sk_invalid')).toBeNull();

    const now = Date.now();
    repos.recordRequest({
      id: 'req_1',
      ts: now,
      endpointId: ep.id,
      apiKeyId: keyRec.id,
      requestedModel: 'combo/coding-max',
      servedProvider: 'inferway',
      servedConnectionId: conn.id,
      servedModel: 'inferway/qwen4',
      inputTokens: 1200,
      outputTokens: 400,
      savedTokens: 350,
      costUsd: 0,
      estimatedListUsd: 0.012,
      ttftMs: 210,
      totalMs: 1400,
      status: 'failover_ok',
      errorClass: null,
      attempts: [{ ord: 1, connectionId: conn.id, providerId: 'inferway', model: 'qwen4', status: 'ok', durationMs: 1400 }],
      metadata: {},
    });

    const stats = repos.getOverviewStats(now - 60000);
    expect(stats.requests).toBe(1);
    expect(stats.failovers).toBe(1);
    expect(stats.inputTokens).toBe(1200);
    expect(stats.savedTokens).toBe(350);
    expect(stats.avgTtftMs).toBe(210);

    db.close();
  });
});
