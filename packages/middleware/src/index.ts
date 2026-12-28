import type { IRRequest } from '@omni/provider-sdk';

export { applyHeadroomCompression, type HeadroomOptions } from './headroom.ts';

export interface MiddlewareConfig {
  rtk: boolean;
  caveman: 'off' | 'lite' | 'full';
  ponytail: 'off' | 'lite' | 'full' | 'ultra';
  systemPrefix?: string;
}

export interface MiddlewareResult {
  request: IRRequest;
  savedTokens: number;
  applied: string[];
}

const CAVEMAN_PROMPTS: Record<'lite' | 'full', string> = {
  lite: 'Be concise. Skip pleasantries and filler. Preserve all technical accuracy, code, and exact identifiers.',
  full: 'Respond in ultra-terse caveman-technical style: drop articles/filler, keep every technical fact, command, and code block intact.',
};

const PONYTAIL_PROMPTS: Record<'lite' | 'full' | 'ultra', string> = {
  lite: 'Prefer the simplest working solution and mention any simpler alternative before adding abstractions.',
  full: 'Follow strict YAGNI: prefer stdlib/native features and minimal diffs over new dependencies or speculative abstractions. Never cut validation or security.',
  ultra: 'Extreme YAGNI: prefer deletion over addition, ship the shortest working diff, avoid extra abstractions while preserving correctness and security.',
};

/**
 * Lossless RTK-style tool_result compressor:
 * strips ANSI color codes, collapses consecutive duplicate log lines, trims trailing whitespace & excess blank lines.
 * Fail-open: only replaces content when strictly shorter.
 */
export function compressToolOutput(raw: string): string {
  if (raw.length < 256) return raw;
  try {
    // 1. Strip ANSI escape sequences
    let text = raw.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');
    // 2. Collapse consecutive identical lines (common in build/test/grep logs)
    const lines = text.split(/\r?\n/);
    const out: string[] = [];
    let prev = '';
    let repeat = 0;
    const flushRepeat = () => {
      if (repeat > 1) out.push(`  ... (repeated ${repeat}x)`);
      else if (repeat === 1) out.push(prev);
      repeat = 0;
    };
    for (const line of lines) {
      const trimmedRight = line.replace(/[ \t]+$/, '');
      if (trimmedRight === prev && trimmedRight.length > 0) {
        repeat++;
      } else {
        flushRepeat();
        prev = trimmedRight;
        out.push(trimmedRight);
      }
    }
    flushRepeat();
    // 3. Collapse 3+ consecutive blank lines into 1
    text = out.join('\n').replace(/\n{3,}/g, '\n\n');
    return text.length < raw.length ? text : raw;
  } catch {
    return raw;
  }
}

export function applyMiddlewarePipeline(req: IRRequest, config: MiddlewareConfig): MiddlewareResult {
  if (req.metadata.bypassSavers) {
    return { request: req, savedTokens: 0, applied: [] };
  }

  let savedChars = 0;
  const applied: string[] = [];
  let messages = req.messages;

  if (config.rtk) {
    let rtkHit = false;
    messages = req.messages.map((m) => ({
      ...m,
      content: m.content.map((p) => {
        if (p.type === 'tool_result') {
          const compressed = compressToolOutput(p.content);
          if (compressed.length < p.content.length) {
            savedChars += p.content.length - compressed.length;
            rtkHit = true;
            return { ...p, content: compressed };
          }
        }
        return p;
      }),
    }));
    if (rtkHit) applied.push('rtk');
  }

  const extraSystem: string[] = [];
  if (config.systemPrefix?.trim()) {
    extraSystem.push(config.systemPrefix.trim());
    applied.push('systemPrefix');
  }
  if (config.caveman !== 'off') {
    extraSystem.push(CAVEMAN_PROMPTS[config.caveman]);
    applied.push(`caveman:${config.caveman}`);
  }
  if (config.ponytail !== 'off') {
    extraSystem.push(PONYTAIL_PROMPTS[config.ponytail]);
    applied.push(`ponytail:${config.ponytail}`);
  }

  const system = extraSystem.length > 0 ? [...(req.system ?? []), ...extraSystem] : req.system;
  return {
    request: { ...req, system, messages },
    savedTokens: Math.floor(savedChars / 3.6),
    applied,
  };
}
