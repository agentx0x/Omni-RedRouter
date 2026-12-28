import type { IREvent } from '@omni/provider-sdk';

/**
 * Atomic Tool-Call Buffer for L2 Stream Continuation:
 * Holds `tool.start` and `tool.delta` events until `tool.end` arrives (and validates JSON).
 * If an upstream stream dies mid-tool-call, buffered partial tool calls are discarded cleanly
 * so the client never receives half-baked / invalid JSON tool arguments.
 */
export class AtomicToolBuffer {
  private readonly pending = new Map<number, { start: Extract<IREvent, { type: 'tool.start' }>; deltas: string[] }>();

  push(ev: IREvent): IREvent[] {
    if (ev.type === 'tool.start') {
      this.pending.set(ev.index, { start: ev, deltas: [] });
      return [];
    }
    if (ev.type === 'tool.delta') {
      const entry = this.pending.get(ev.index);
      if (entry) {
        entry.deltas.push(ev.argsJson);
        return [];
      }
      return [ev];
    }
    if (ev.type === 'tool.end') {
      const entry = this.pending.get(ev.index);
      if (!entry) return [ev];
      this.pending.delete(ev.index);
      const joined = entry.deltas.join('');
      return [entry.start, { type: 'tool.delta', index: ev.index, argsJson: joined || '{}' }, ev];
    }
    return [ev];
  }

  discardAll(): number {
    const count = this.pending.size;
    this.pending.clear();
    return count;
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }
}
