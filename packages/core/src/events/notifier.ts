export type AlertEvent =
  | { kind: 'quota_exhausted'; connectionId: string; providerId: string; label: string; detail: string }
  | { kind: 'account_restricted'; connectionId: string; providerId: string; label: string; detail: string }
  | { kind: 'auth_invalid'; connectionId: string; providerId: string; label: string; detail: string }
  | { kind: 'budget_threshold'; scopeKey: string; pct: number; detail: string }
  | { kind: 'security_alert'; action: string; ip: string | null; detail: string };

export interface NotifierChannel {
  id: string;
  type: 'webhook' | 'discord' | 'telegram';
  url: string; // or telegram bot token + chatId encoded in config
  chatId?: string;
  enabled: boolean;
}

export class AlertNotifier {
  private channels: NotifierChannel[] = [];
  private readonly lastSent = new Map<string, number>();
  private readonly cooldownMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(opts: { cooldownMs?: number; fetchImpl?: typeof globalThis.fetch } = {}) {
    this.cooldownMs = opts.cooldownMs ?? 5 * 60_000;
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  }

  setChannels(channels: NotifierChannel[]): void {
    this.channels = channels.filter((c) => c.enabled);
  }

  async notify(ev: AlertEvent): Promise<number> {
    if (this.channels.length === 0) return 0;
    const dedupKey =
      ev.kind === 'budget_threshold'
        ? `${ev.kind}:${ev.scopeKey}`
        : ev.kind === 'security_alert'
          ? `${ev.kind}:${ev.action}:${ev.ip ?? 'unknown'}`
          : `${ev.kind}:${ev.connectionId}`;
    const now = Date.now();
    const prev = this.lastSent.get(dedupKey) ?? 0;
    if (now - prev < this.cooldownMs) return 0;
    this.lastSent.set(dedupKey, now);

    const text =
      ev.kind === 'budget_threshold'
        ? `⚠️ [Omni-RedRouter] Budget ${ev.scopeKey} reached ${ev.pct}% — ${ev.detail}`
        : ev.kind === 'security_alert'
          ? `🛡️ [Omni-RedRouter] SECURITY ALERT (${ev.action}) from ${ev.ip ?? 'unknown'}: ${ev.detail}`
          : `🚨 [Omni-RedRouter] ${ev.kind.toUpperCase()} on ${ev.label} (${ev.providerId}): ${ev.detail}`;

    let sent = 0;
    await Promise.allSettled(
      this.channels.map(async (ch) => {
        if (ch.type === 'discord') {
          await this.fetchImpl(ch.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: text }),
          });
          sent++;
        } else if (ch.type === 'telegram' && ch.chatId) {
          await this.fetchImpl(ch.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: ch.chatId, text }),
          });
          sent++;
        } else {
          await this.fetchImpl(ch.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, event: ev, ts: now }),
          });
          sent++;
        }
      })
    );
    return sent;
  }
}
