import { describe, expect, it } from 'vitest';
import { applyMiddlewarePipeline } from '../src/index.ts';

describe('@omni/middleware', () => {
  it('compresses noisy repeated tool logs and respects bypass header', () => {
    const noisy = Array.from({ length: 40 }, () => '\u001b[32mPASS\u001b[0m src/app.test.ts').join('\n');
    const res = applyMiddlewarePipeline(
      {
        model: 'glm-5',
        stream: true,
        messages: [{ role: 'tool', content: [{ type: 'tool_result', toolUseId: 't1', content: noisy }] }],
        metadata: { requestId: 'r1' },
      },
      { rtk: true, caveman: 'lite', ponytail: 'off' }
    );
    expect(res.savedTokens).toBeGreaterThan(100);
    expect(res.applied).toContain('rtk');
    expect(res.applied).toContain('caveman:lite');

    const bypassed = applyMiddlewarePipeline(
      {
        model: 'glm-5',
        stream: true,
        messages: [{ role: 'tool', content: [{ type: 'tool_result', toolUseId: 't1', content: noisy }] }],
        metadata: { requestId: 'r2', bypassSavers: true },
      },
      { rtk: true, caveman: 'full', ponytail: 'ultra' }
    );
    expect(bypassed.savedTokens).toBe(0);
    expect(bypassed.applied).toHaveLength(0);
  });
});
