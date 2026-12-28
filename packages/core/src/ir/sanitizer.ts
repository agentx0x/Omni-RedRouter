import type { IRMessage, IRRequest, ProviderCapability } from '@omni/provider-sdk';

/**
 * Sanitizes an IRRequest when routing to a target provider:
 * - Strips signed thinking blocks originating from a different provider
 * - Normalizes tool_use / tool_result IDs to safe alphanumeric IDs
 * - Strips unsupported reasoning parameters if target lacks 'reasoning'
 */
export function sanitizeForProvider(
  req: IRRequest,
  targetProviderId: string,
  targetCaps: ProviderCapability[]
): IRRequest {
  const idMap = new Map<string, string>();
  let toolSeq = 0;
  const normalizeToolId = (raw: string): string => {
    if (/^[a-zA-Z0-9_-]{1,40}$/.test(raw)) return raw;
    const existing = idMap.get(raw);
    if (existing) return existing;
    const safe = `call_${++toolSeq}_${raw.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12) || 'x'}`;
    idMap.set(raw, safe);
    return safe;
  };

  const messages: IRMessage[] = req.messages.map((m) => ({
    role: m.role,
    content: m.content
      .map((part) => {
        if (part.type === 'thinking') {
          if (part.sourceProvider && part.sourceProvider !== targetProviderId) {
            // Never forward foreign thinking signatures across providers
            return null;
          }
          return { ...part, signature: part.sourceProvider === targetProviderId ? part.signature : undefined };
        }
        if (part.type === 'tool_use') {
          return { ...part, id: normalizeToolId(part.id) };
        }
        if (part.type === 'tool_result') {
          return { ...part, toolUseId: normalizeToolId(part.toolUseId) };
        }
        return part;
      })
      .filter((p): p is NonNullable<typeof p> => p !== null),
  }));

  const supportsReasoning = targetCaps.includes('reasoning');
  return {
    ...req,
    messages,
    reasoning: supportsReasoning ? req.reasoning : undefined,
  };
}
