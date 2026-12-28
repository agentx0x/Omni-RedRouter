import type { IRRequest } from '@omni/provider-sdk';

export type ComplexityTier = 'fast' | 'balanced' | 'reasoning';

export interface AutoRouteDecision {
  tier: ComplexityTier;
  selectedModel: string;
  reason: string;
}

/**
 * Smart Auto-Router (`model: "auto"`):
 * Inspects request length, tool count, code presence, and reasoning hints to route
 * simple prompts to fast/free models and complex coding/debugging tasks to strong models.
 */
export function classifyAutoModel(
  req: IRRequest,
  targets: { fast: string; balanced: string; reasoning: string }
): AutoRouteDecision {
  const fullText = req.messages
    .flatMap((m) => m.content)
    .map((p) => (p.type === 'text' ? p.text : p.type === 'tool_result' ? p.content : ''))
    .join('\n');

  const toolCount = req.tools?.length ?? 0;
  const hasCodeFence = fullText.includes('```') || /function |class |import |def |SELECT /i.test(fullText);
  const asksReasoning =
    Boolean(req.reasoning?.effort === 'high') ||
    /\b(architect|debug|refactor|prove|root cause|security audit|optimize)\b/i.test(fullText);

  if (asksReasoning || fullText.length > 12_000 || toolCount >= 6) {
    return {
      tier: 'reasoning',
      selectedModel: targets.reasoning,
      reason: asksReasoning ? 'complex reasoning keywords' : `large context/tools (${fullText.length} chars, ${toolCount} tools)`,
    };
  }
  if (hasCodeFence || toolCount > 0 || fullText.length > 1500) {
    return {
      tier: 'balanced',
      selectedModel: targets.balanced,
      reason: hasCodeFence ? 'code context detected' : 'standard multi-turn task',
    };
  }
  return {
    tier: 'fast',
    selectedModel: targets.fast,
    reason: 'short lightweight prompt',
  };
}
