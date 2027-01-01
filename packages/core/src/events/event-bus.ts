export type LiveEvent =
  | {
      type: 'request.start';
      requestId: string;
      ts: number;
      endpointId?: string;
      requestedModel: string;
    }
  | {
      type: 'request.queued';
      requestId: string;
      ts: number;
      connectionId: string;
      providerId: string;
      model: string;
      waitMs: number;
      queueDepth: number;
      reason: string;
    }
  | {
      type: 'request.failover';
      requestId: string;
      ts: number;
      fromConnectionId: string;
      fromProviderId: string;
      toConnectionId: string;
      toProviderId: string;
      reason: string;
      midStream?: boolean;
    }
  | {
      type: 'request.finish';
      requestId: string;
      ts: number;
      endpointId?: string;
      requestedModel: string;
      servedProvider: string | null;
      servedConnectionId: string | null;
      servedModel: string | null;
      inputTokens: number;
      outputTokens: number;
      savedTokens: number;
      ttftMs: number | null;
      totalMs: number;
      status: 'ok' | 'failover_ok' | 'error';
      errorClass?: string;
    }
  | {
      type: 'quota.update';
      ts: number;
      connectionId: string;
      providerId: string;
      utilization: number;
      isDraining: boolean;
    }
  | {
      type: 'plugin.reloaded';
      ts: number;
      providerId: string;
      status: 'loaded' | 'unloaded' | 'error';
      message?: string;
    }
  | {
      type: 'update.available';
      ts: number;
      latestRef: string;
      latestVersion: string;
      channel: 'release' | 'commits';
      aheadBy: number;
    }
  | {
      type: 'update.progress';
      ts: number;
      phase: string;
      error?: string | null;
    }
  | {
      type: 'tunnel.status';
      ts: number;
      state: 'stopped' | 'starting' | 'running' | 'error';
      mode: string | null;
      isPublic: boolean;
      publicUrl: string | null;
      error?: string | null;
    }
  | {
      type: 'security.alert';
      ts: number;
      action: string;
      ip: string | null;
      detail: string;
    };

export type EventListener = (event: LiveEvent) => void;

export class OmniEventBus {
  private readonly listeners = new Set<EventListener>();
  private readonly recent: LiveEvent[] = [];
  private readonly maxRecent: number;

  constructor(maxRecent = 100) {
    this.maxRecent = maxRecent;
  }

  emit(event: LiveEvent): void {
    this.recent.push(event);
    if (this.recent.length > this.maxRecent) {
      this.recent.shift();
    }
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // never let a subscriber crash the hot path
      }
    }
  }

  subscribe(fn: EventListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  getRecent(): LiveEvent[] {
    return [...this.recent];
  }
}
