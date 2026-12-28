import type { IRRequest } from '@omni/provider-sdk';

/**
 * Fast, zero-dependency token estimator (~3.6 chars/token + message framing + 5% safety buffer).
 * Used for pre-dispatch hard-limit reservations; actual usage from upstream commits afterward.
 */
export function estimateInputTokens(req: IRRequest): number {
  let chars = 0;
  if (req.system) {
    for (const s of req.system) chars += s.length + 12;
  }
  for (const m of req.messages) {
    chars += 16;
    for (const p of m.content) {
      if (p.type === 'text') chars += p.text.length;
      else if (p.type === 'thinking') chars += p.text.length;
      else if (p.type === 'tool_use') chars += p.name.length + JSON.stringify(p.input ?? {}).length + 20;
      else if (p.type === 'tool_result') chars += p.content.length + 16;
      else if (p.type === 'image') chars += 3000; // ~800 tokens typical vision tile
    }
  }
  if (req.tools) {
    for (const t of req.tools) {
      chars += t.name.length + (t.description?.length ?? 0) + JSON.stringify(t.inputSchema).length + 24;
    }
  }
  const rawTokens = Math.ceil(chars / 3.6);
  return Math.max(1, Math.ceil(rawTokens * 1.05));
}

export function estimateTextTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 3.6));
}
