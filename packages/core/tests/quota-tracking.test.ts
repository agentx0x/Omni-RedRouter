import { describe, expect, it } from 'vitest';
import {
  BudgetEngine,
  isQuotaExhaustionSignal,
  parseRateLimitHeaders,
  parseResetHeaderToMs,
} from '../src/index.ts';

describe('Rate-Limit Header Sniffer', () => {
  it('parses OpenAI/Groq x-ratelimit headers with duration reset strings', () => {
    const now = Date.UTC(2026, 11, 30, 10, 0, 0);
    const headers = new Headers({
      'x-ratelimit-limit-tokens': '500000',
      'x-ratelimit-remaining-tokens': '125000',
      'x-ratelimit-reset-tokens': '2h30m',
      'x-ratelimit-limit-requests': '1000',
      'x-ratelimit-remaining-requests': '800',
      'x-ratelimit-reset-requests': '45s',
    });

    const snaps = parseRateLimitHeaders(headers, now);
    expect(snaps).toHaveLength(2);
    expect(snaps[0]).toMatchObject({
      windowKey: 'header-tokens',
      used: 375_000,
      limitVal: 500_000,
      unit: 'tokens',
      resetAt: now + 2.5 * 3600_000,
    });
    expect(snaps[1]).toMatchObject({
      windowKey: 'header-requests',
      used: 200,
      limitVal: 1000,
      unit: 'requests',
      resetAt: now + 45_000,
    });
  });

  it('parses Anthropic ratelimit headers with ISO-8601 reset timestamps', () => {
    const now = Date.UTC(2026, 11, 30, 10, 0, 0);
    const isoReset = '2026-12-30T11:00:00Z';
    const headers = new Headers({
      'anthropic-ratelimit-tokens-limit': '400000',
      'anthropic-ratelimit-tokens-remaining': '50000',
      'anthropic-ratelimit-tokens-reset': isoReset,
    });

    const snaps = parseRateLimitHeaders(headers, now);
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({
      windowKey: 'header-tokens',
      used: 350_000,
      limitVal: 400_000,
      resetAt: Date.parse(isoReset),
    });
  });

  it('parses numeric relative seconds and epoch timestamps', () => {
    const now = 1_700_000_000_000;
    expect(parseResetHeaderToMs('60', now)).toBe(now + 60_000);
    expect(parseResetHeaderToMs('1700003600', now)).toBe(1_700_003_600_000);
  });
});

describe('BudgetEngine manual usage sync & smart daily exhaustion', () => {
  it('applies manual usage offset within the current UTC day and expires automatically at 00:00 UTC', () => {
    const engine = new BudgetEngine();
    const day1 = Date.UTC(2026, 11, 30, 12, 0, 0);
    const day2 = Date.UTC(2026, 11, 31, 0, 5, 0);

    engine.addPolicy({
      id: 'inferway-daily',
      scopeKey: 'account:iw1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'daily-free-utc',
          kind: 'calendar',
          unit: 'tokens',
          limit: 1_500_000,
          calendarPeriod: 'day',
          resetTimeUtc: '00:00',
        },
      ],
    });

    // User sets 1.2M externally used tokens
    engine.setUsageOffset('account:iw1', { ts: day1, tokens: 1_200_000, requests: 0, usd: 0 });

    const s1 = engine.getScopeStatuses('account:iw1', day1)[0]!;
    expect(s1.used).toBe(1_200_000);
    expect(s1.remaining).toBe(300_000);
    expect(s1.manualOffset).toBe(true);
    expect(s1.utilization).toBeCloseTo(0.8, 3);

    // Next UTC day: offset automatically expires
    const s2 = engine.getScopeStatuses('account:iw1', day2)[0]!;
    expect(s2.used).toBe(0);
    expect(s2.remaining).toBe(1_500_000);
    expect(s2.manualOffset).toBeUndefined();
  });

  it('marks account exhausted until reset and unblocks automatically after resetAt', () => {
    const engine = new BudgetEngine();
    const day1 = Date.UTC(2026, 11, 30, 15, 0, 0);
    const day2 = Date.UTC(2026, 11, 31, 0, 1, 0);

    engine.addPolicy({
      id: 'inferway-daily',
      scopeKey: 'account:iw1',
      mode: 'hard',
      drainAt: 0.85,
      windows: [
        {
          id: 'daily-free-utc',
          kind: 'calendar',
          unit: 'tokens',
          limit: 1_500_000,
          calendarPeriod: 'day',
          resetTimeUtc: '00:00',
        },
      ],
    });

    const nextReset = engine.resolveNextResetAt('account:iw1', day1);
    expect(nextReset).toBe(Date.UTC(2026, 11, 31, 0, 0, 0));

    engine.markExhaustedUntil('account:iw1', nextReset!, 'Quota exhausted until reset', day1);

    expect(engine.isHardCapped(['account:iw1'], day1).capped).toBe(true);
    const res = engine.reserve({
      scopeKeys: ['account:iw1'],
      estInputTokens: 100,
      requestedMaxOutputTokens: 200,
      now: day1,
    });
    expect(res.granted).toBe(false);

    const status = engine.getScopeStatuses('account:iw1', day1)[0]!;
    expect(status.isCapped).toBe(true);
    expect(status.utilization).toBe(1);
    expect(status.exhaustedReason).toBe('Quota exhausted until reset');

    // After midnight UTC reset, account is unblocked
    expect(engine.isHardCapped(['account:iw1'], day2).capped).toBe(false);
  });

  it('distinguishes daily/quota exhaustion errors from transient RPM rate limits', () => {
    expect(isQuotaExhaustionSignal('quota_exhausted', 'anything')).toBe(true);
    expect(isQuotaExhaustionSignal('rate_limit', 'Daily free tier token limit reached')).toBe(true);
    expect(isQuotaExhaustionSignal('rate_limit', 'Insufficient credit balance')).toBe(true);
    expect(isQuotaExhaustionSignal('rate_limit', 'Too many requests per minute, slow down')).toBe(false);
    expect(isQuotaExhaustionSignal('server_error', 'Internal error')).toBe(false);
  });
});
