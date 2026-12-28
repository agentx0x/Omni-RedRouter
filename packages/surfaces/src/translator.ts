import { irMessagesToOpenAI, irToAnthropicBody } from '@omni/provider-sdk';
import { decodeAnthropicMessagesRequest } from './anthropic-messages.ts';
import { decodeGeminiRequest } from './gemini-v1beta.ts';
import { decodeOpenAIChatRequest } from './openai-chat.ts';
import { decodeOpenAIResponsesRequest } from './openai-responses.ts';

export type WireFormat = 'openai' | 'anthropic' | 'responses' | 'gemini';

/**
 * Interactive Translator Workbench helper:
 * Decodes any supported client format into canonical IR, then encodes into the requested target wire format.
 */
export function translatePayload(
  from: WireFormat,
  to: WireFormat,
  body: Record<string, unknown>
): { ir: unknown; translated: Record<string, unknown> } {
  const ir =
    from === 'anthropic'
      ? decodeAnthropicMessagesRequest(body)
      : from === 'responses'
        ? decodeOpenAIResponsesRequest(body)
        : from === 'gemini'
          ? decodeGeminiRequest(String(body.model ?? 'gemini-2.5-flash'), body, Boolean(body.stream))
          : decodeOpenAIChatRequest(body);

  let translated: Record<string, unknown>;
  if (to === 'anthropic') {
    translated = irToAnthropicBody(ir);
  } else if (to === 'gemini') {
    translated = {
      ...(ir.system?.length ? { systemInstruction: { parts: [{ text: ir.system.join('\n\n') }] } } : {}),
      contents: ir.messages.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: m.content.filter((p) => p.type === 'text').map((p) => ({ text: (p as { text: string }).text })),
      })),
      generationConfig: {
        ...(ir.maxOutputTokens != null ? { maxOutputTokens: ir.maxOutputTokens } : {}),
        ...(ir.temperature != null ? { temperature: ir.temperature } : {}),
      },
    };
  } else if (to === 'responses') {
    translated = {
      model: ir.model,
      ...(ir.system?.length ? { instructions: ir.system.join('\n\n') } : {}),
      input: ir.messages.map((m) => ({
        role: m.role === 'tool' ? 'user' : m.role,
        content: m.content.filter((p) => p.type === 'text').map((p) => (p as { text: string }).text).join(''),
      })),
      stream: ir.stream,
    };
  } else {
    translated = {
      model: ir.model,
      messages: irMessagesToOpenAI(ir),
      stream: ir.stream,
      ...(ir.maxOutputTokens != null ? { max_tokens: ir.maxOutputTokens } : {}),
      ...(ir.temperature != null ? { temperature: ir.temperature } : {}),
    };
  }

  return { ir, translated };
}
