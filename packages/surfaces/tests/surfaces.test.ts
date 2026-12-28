import { describe, expect, it } from 'vitest';
import { translatePayload } from '../src/index.ts';

describe('@omni/surfaces translator', () => {
  it('translates OpenAI -> Anthropic -> Gemini -> Responses cleanly through canonical IR', () => {
    const oai = {
      model: 'claude-sonnet-4-6',
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'Explain WAL mode.' },
      ],
      max_tokens: 512,
      stream: true,
    };

    const toAnthropic = translatePayload('openai', 'anthropic', oai);
    expect(toAnthropic.translated.system).toBe('Be terse.');
    expect(toAnthropic.translated.max_tokens).toBe(512);

    const toGemini = translatePayload('anthropic', 'gemini', toAnthropic.translated);
    expect((toGemini.translated.contents as Array<{ role: string }>)[0]!.role).toBe('user');

    const toResp = translatePayload('gemini', 'responses', toGemini.translated);
    expect(toResp.translated.instructions).toBe('Be terse.');
  });
});
