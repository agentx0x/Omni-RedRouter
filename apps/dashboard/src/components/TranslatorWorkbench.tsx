import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  Copy,
  Play,
  RefreshCw,
  Terminal,
  Wand2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '../lib/api';

export type WireFormat = 'openai' | 'anthropic' | 'responses' | 'gemini';

export interface TranslatorHandoff {
  from: WireFormat;
  to?: WireFormat;
  payload: string;
}

export interface PlaygroundHandoff {
  model?: string;
  system?: string;
  prompt?: string;
  surface?: WireFormat;
}

interface FormatMeta {
  id: WireFormat;
  label: string;
  short: string;
  endpoint: string;
}

const FORMATS: FormatMeta[] = [
  { id: 'openai', label: 'OpenAI Chat', short: 'OpenAI', endpoint: '/v1/chat/completions' },
  { id: 'anthropic', label: 'Anthropic Messages', short: 'Anthropic', endpoint: '/v1/messages' },
  { id: 'responses', label: 'OpenAI Responses', short: 'Responses', endpoint: '/v1/responses' },
  { id: 'gemini', label: 'Google Gemini', short: 'Gemini', endpoint: '/v1beta/models/*' },
];

const FORMAT_MAP: Record<WireFormat, FormatMeta> = {
  openai: FORMATS[0]!,
  anthropic: FORMATS[1]!,
  responses: FORMATS[2]!,
  gemini: FORMATS[3]!,
};

type SampleKind = 'chat' | 'tools' | 'multiturn';

const SAMPLE_PAYLOADS: Record<WireFormat, Record<SampleKind, Record<string, unknown>>> = {
  openai: {
    chat: {
      model: 'claude-sonnet-4-6',
      messages: [
        { role: 'system', content: 'You are a concise senior engineer.' },
        { role: 'user', content: 'Explain SQLite WAL mode in 2 sentences.' },
      ],
      max_tokens: 512,
      temperature: 0.3,
      stream: true,
    },
    tools: {
      model: 'gpt-4.1',
      messages: [
        { role: 'system', content: 'Use tools when querying live routing state.' },
        { role: 'user', content: 'Check the active quota headroom on workbuddy.' },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_quota_status',
            description: 'Inspect remaining daily tokens for a connected provider',
            parameters: {
              type: 'object',
              properties: {
                providerId: { type: 'string', description: 'Provider identifier' },
              },
              required: ['providerId'],
            },
          },
        },
      ],
      max_tokens: 1024,
      stream: true,
    },
    multiturn: {
      model: 'combo/coding-max',
      messages: [
        { role: 'system', content: 'Return clean TypeScript snippets.' },
        { role: 'user', content: 'Write an exponential backoff helper.' },
        {
          role: 'assistant',
          content: 'const backoff = (attempt: number) => Math.min(30_000, 250 * 2 ** attempt);',
        },
        { role: 'user', content: 'Add ±20% jitter so retries do not synchronize.' },
      ],
      max_tokens: 768,
      temperature: 0.2,
      stream: false,
    },
  },
  anthropic: {
    chat: {
      model: 'claude-sonnet-4-6',
      system: 'You are a concise senior engineer.',
      messages: [{ role: 'user', content: 'Explain SQLite WAL mode in 2 sentences.' }],
      max_tokens: 512,
      temperature: 0.3,
      stream: true,
    },
    tools: {
      model: 'claude-sonnet-4-6',
      system: 'Use tools when querying live routing state.',
      messages: [{ role: 'user', content: 'Check the active quota headroom on inferway.' }],
      tools: [
        {
          name: 'get_quota_status',
          description: 'Inspect remaining daily tokens for a connected provider',
          input_schema: {
            type: 'object',
            properties: {
              providerId: { type: 'string' },
            },
            required: ['providerId'],
          },
        },
      ],
      max_tokens: 1024,
      stream: true,
    },
    multiturn: {
      model: 'claude-opus-4-6',
      system: 'Answer with strict architectural precision.',
      messages: [
        { role: 'user', content: 'Why does Omni use hub-and-spoke IR?' },
        { role: 'assistant', content: 'It avoids N×M translators by normalizing every surface into one canonical schema.' },
        { role: 'user', content: 'How does that help mid-stream L2 failover?' },
      ],
      max_tokens: 800,
      stream: true,
    },
  },
  responses: {
    chat: {
      model: 'gpt-5-codex',
      instructions: 'You are a concise senior engineer.',
      input: 'Explain SQLite WAL mode in 2 sentences.',
      max_output_tokens: 512,
      temperature: 0.3,
      stream: true,
    },
    tools: {
      model: 'gpt-5-codex',
      instructions: 'Call tools to inspect routing health.',
      input: [{ role: 'user', content: 'Simulate a dry-run for combo/coding-max.' }],
      tools: [
        {
          type: 'function',
          name: 'omni_dry_run',
          description: 'Simulate which account answers a model request',
          parameters: {
            type: 'object',
            properties: { model: { type: 'string' } },
            required: ['model'],
          },
        },
      ],
      stream: true,
    },
    multiturn: {
      model: 'o4-mini',
      instructions: 'Be direct and pragmatic.',
      input: [
        { role: 'user', content: 'Compare AES-256-GCM and ChaCha20-Poly1305.' },
        { role: 'assistant', content: 'Both are AEAD ciphers; AES-GCM shines with AES-NI hardware acceleration.' },
        { role: 'user', content: 'Which should Node.js 22 use for local SQLite credential encryption?' },
      ],
      stream: false,
    },
  },
  gemini: {
    chat: {
      model: 'gemini-2.5-pro',
      systemInstruction: {
        parts: [{ text: 'You are a concise senior engineer.' }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Explain SQLite WAL mode in 2 sentences.' }],
        },
      ],
      generationConfig: {
        maxOutputTokens: 512,
        temperature: 0.3,
      },
      stream: true,
    },
    tools: {
      model: 'gemini-2.5-flash',
      systemInstruction: {
        parts: [{ text: 'Inspect routing pools accurately.' }],
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: 'List the remaining budget window for workbuddy.' }],
        },
      ],
      generationConfig: {
        maxOutputTokens: 1024,
      },
      stream: true,
    },
    multiturn: {
      model: 'gemini-2.5-pro',
      contents: [
        { role: 'user', parts: [{ text: 'What is atomic tool-call buffering?' }] },
        { role: 'model', parts: [{ text: 'Holding partial tool argument deltas until valid JSON completes before emitting.' }] },
        { role: 'user', parts: [{ text: 'Why is it critical during stream continuation?' }] },
      ],
      generationConfig: {
        maxOutputTokens: 600,
        temperature: 0.2,
      },
      stream: false,
    },
  },
};

interface CanonicalIRSummary {
  model: string;
  systemCount: number;
  messageCount: number;
  toolCount: number;
  stream: boolean;
  maxOutputTokens?: number;
  firstSystem?: string;
  lastUserPrompt?: string;
}

function summarizeIR(ir: unknown): CanonicalIRSummary | null {
  if (!ir || typeof ir !== 'object') return null;
  const obj = ir as Record<string, unknown>;
  const system = Array.isArray(obj.system) ? obj.system.filter((s): s is string => typeof s === 'string') : [];
  const messages = Array.isArray(obj.messages) ? obj.messages : [];
  const tools = Array.isArray(obj.tools) ? obj.tools : [];

  let lastUserPrompt: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i] as { role?: string; content?: Array<{ type?: string; text?: string }> } | undefined;
    if (msg?.role === 'user' && Array.isArray(msg.content)) {
      const txt = msg.content
        .filter((p) => p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n')
        .trim();
      if (txt) {
        lastUserPrompt = txt;
        break;
      }
    }
  }

  return {
    model: typeof obj.model === 'string' && obj.model ? obj.model : '—',
    systemCount: system.length,
    messageCount: messages.length,
    toolCount: tools.length,
    stream: Boolean(obj.stream),
    maxOutputTokens: typeof obj.maxOutputTokens === 'number' ? obj.maxOutputTokens : undefined,
    firstSystem: system[0],
    lastUserPrompt,
  };
}

function JsonCodeView({ value }: { value: string }) {
  const tokens = useMemo(() => {
    const out: ReactNode[] = [];
    const regex = /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g;
    let lastIndex = 0;
    let idx = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(value)) !== null) {
      if (match.index > lastIndex) {
        out.push(
          <span key={`p-${idx++}`} className="text-zinc-500">
            {value.slice(lastIndex, match.index)}
          </span>
        );
      }
      const token = match[0];
      let cls = 'text-amber-300';
      if (token.startsWith('"')) {
        cls = token.endsWith(':') ? 'text-sky-300' : 'text-emerald-300';
      } else if (token === 'true' || token === 'false' || token === 'null') {
        cls = 'text-rose-300';
      }
      out.push(
        <span key={`t-${idx++}`} className={cls}>
          {token}
        </span>
      );
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < value.length) {
      out.push(
        <span key={`p-${idx++}`} className="text-zinc-500">
          {value.slice(lastIndex)}
        </span>
      );
    }
    return out;
  }, [value]);

  return (
    <pre className="min-h-[420px] max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-relaxed">
      {tokens}
    </pre>
  );
}

function formatBytes(str: string): string {
  const bytes = new Blob([str]).size;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function TranslatorWorkbench({
  initialHandoff,
  onConsumeHandoff,
  onOpenInPlayground,
}: {
  initialHandoff?: TranslatorHandoff | null;
  onConsumeHandoff?: () => void;
  onOpenInPlayground?: (handoff: PlaygroundHandoff) => void;
}) {
  const [from, setFrom] = useState<WireFormat>('openai');
  const [to, setTo] = useState<WireFormat>('anthropic');
  const [activeSample, setActiveSample] = useState<SampleKind>('chat');
  const [input, setInput] = useState(() => JSON.stringify(SAMPLE_PAYLOADS.openai.chat, null, 2));
  const [autoTranslate, setAutoTranslate] = useState(true);
  const [outputTab, setOutputTab] = useState<'translated' | 'ir' | 'both'>('translated');

  const [result, setResult] = useState<{ ir: unknown; translated: Record<string, unknown> } | null>(null);
  const [loading, setLoading] = useState(false);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const reqCounterRef = useRef(0);

  const parseState = useMemo(() => {
    try {
      const parsed = JSON.parse(input) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false as const, error: 'Root payload must be a JSON object' };
      }
      return { ok: true as const, value: parsed as Record<string, unknown> };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : 'Invalid JSON' };
    }
  }, [input]);

  const runTranslate = useCallback(
    async (srcFmt: WireFormat, dstFmt: WireFormat, rawJson: string, silent = false) => {
      let parsed: Record<string, unknown>;
      try {
        const p = JSON.parse(rawJson) as unknown;
        if (!p || typeof p !== 'object' || Array.isArray(p)) {
          throw new Error('Root JSON must be an object');
        }
        parsed = p as Record<string, unknown>;
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Invalid JSON';
        setApiError(msg);
        if (!silent) toast.error(msg);
        return;
      }

      const seq = ++reqCounterRef.current;
      setLoading(true);
      setApiError(null);
      const t0 = performance.now();
      try {
        const res = await apiFetch<{ ir: unknown; translated: Record<string, unknown> }>('/api/admin/translate', {
          method: 'POST',
          body: JSON.stringify({ from: srcFmt, to: dstFmt, payload: parsed }),
        });
        if (seq !== reqCounterRef.current) return;
        setResult(res);
        setLatencyMs(Math.max(1, Math.round(performance.now() - t0)));
      } catch (e) {
        if (seq !== reqCounterRef.current) return;
        const msg = e instanceof Error ? e.message : 'Translation failed';
        setApiError(msg);
        if (!silent) toast.error(msg);
      } finally {
        if (seq === reqCounterRef.current) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!initialHandoff) return;
    const nextFrom = initialHandoff.from;
    const nextTo = initialHandoff.to ?? (nextFrom === 'anthropic' ? 'openai' : 'anthropic');
    setFrom(nextFrom);
    setTo(nextTo);
    setInput(initialHandoff.payload);
    onConsumeHandoff?.();
    void runTranslate(nextFrom, nextTo, initialHandoff.payload, true);
  }, [initialHandoff, onConsumeHandoff, runTranslate]);

  useEffect(() => {
    if (!autoTranslate || !parseState.ok) return;
    const timer = window.setTimeout(() => {
      void runTranslate(from, to, input, true);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [from, to, input, autoTranslate, parseState.ok, runTranslate]);

  const handleSelectSourceFormat = (nextFrom: WireFormat) => {
    setFrom(nextFrom);
    setInput(JSON.stringify(SAMPLE_PAYLOADS[nextFrom][activeSample], null, 2));
    if (nextFrom === to) {
      setTo(nextFrom === 'anthropic' ? 'openai' : 'anthropic');
    }
  };

  const handleLoadSample = (kind: SampleKind) => {
    setActiveSample(kind);
    setInput(JSON.stringify(SAMPLE_PAYLOADS[from][kind], null, 2));
  };

  const handleSwapDirection = () => {
    const nextFrom = to;
    const nextTo = from;
    setFrom(nextFrom);
    setTo(nextTo);
    if (result?.translated) {
      setInput(JSON.stringify(result.translated, null, 2));
      toast.success(`Swapped to ${FORMAT_MAP[nextFrom].short} to ${FORMAT_MAP[nextTo].short}`);
    } else {
      setInput(JSON.stringify(SAMPLE_PAYLOADS[nextFrom][activeSample], null, 2));
    }
  };

  const handleFormatInput = () => {
    if (!parseState.ok) {
      toast.error(parseState.error);
      return;
    }
    setInput(JSON.stringify(parseState.value, null, 2));
    toast.success('Formatted JSON');
  };

  const copyText = async (id: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success(label);
      window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1800);
    } catch {
      toast.error('Clipboard permission denied');
    }
  };

  const irSummary = useMemo(() => summarizeIR(result?.ir), [result]);

  const displayedOutput = useMemo(() => {
    if (!result) return '';
    if (outputTab === 'translated') return JSON.stringify(result.translated, null, 2);
    if (outputTab === 'ir') return JSON.stringify(result.ir, null, 2);
    return JSON.stringify(result, null, 2);
  }, [result, outputTab]);

  const fromMeta = FORMAT_MAP[from];
  const toMeta = FORMAT_MAP[to];

  const handleSendToPlayground = () => {
    if (!onOpenInPlayground) return;
    onOpenInPlayground({
      model: irSummary?.model && irSummary.model !== '—' ? irSummary.model : undefined,
      system: irSummary?.firstSystem,
      prompt: irSummary?.lastUserPrompt,
      surface: to,
    });
    toast.success(`Loaded ${toMeta.short} payload into Playground`);
  };

  return (
    <div className="space-y-4">
      {/* Direction Bar */}
      <div className="flex flex-col gap-3 rounded-xl border border-zinc-800 bg-zinc-900/60 p-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-zinc-950 p-1">
            {FORMATS.map((fmt) => (
              <button
                key={`from-${fmt.id}`}
                type="button"
                onClick={() => handleSelectSourceFormat(fmt.id)}
                title={fmt.endpoint}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  from === fmt.id ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {fmt.short}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleSwapDirection}
            title="Swap direction and promote output to input"
            aria-label="Swap translation direction"
            className="omni-press inline-flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
          </button>

          <div className="inline-flex rounded-lg bg-zinc-950 p-1">
            {FORMATS.map((fmt) => (
              <button
                key={`to-${fmt.id}`}
                type="button"
                onClick={() => setTo(fmt.id)}
                title={fmt.endpoint}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  to === fmt.id ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {fmt.short}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-zinc-400 select-none">
            <input
              type="checkbox"
              checked={autoTranslate}
              onChange={(e) => setAutoTranslate(e.target.checked)}
              className="h-3.5 w-3.5 rounded accent-red-600"
            />
            Auto-translate
          </label>

          <button
            type="button"
            disabled={loading || !parseState.ok}
            onClick={() => void runTranslate(from, to, input, false)}
            className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
          >
            {loading ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            {loading ? 'Translating...' : 'Translate'}
          </button>
        </div>
      </div>

      {/* Split Editor & Output */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Source Payload */}
        <div className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="shrink-0 text-sm font-semibold text-zinc-100">{fromMeta.short}</h2>
              <span className="truncate font-mono text-[11px] text-zinc-500">{fromMeta.endpoint}</span>
            </div>

            <div className="flex items-center gap-1.5">
              {!parseState.ok && (
                <span className="inline-flex items-center gap-1 rounded-md bg-red-500/15 px-2 py-0.5 text-[11px] font-medium text-red-300">
                  <AlertCircle className="h-3 w-3" /> Invalid JSON
                </span>
              )}
              <button
                type="button"
                onClick={handleFormatInput}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
              >
                <Wand2 className="h-3 w-3" /> Format
              </button>
              <button
                type="button"
                onClick={() => void copyText('src-json', input, 'Copied source JSON')}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
              >
                {copiedId === 'src-json' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg bg-zinc-950 p-0.5">
              {(
                [
                  { id: 'chat' as const, label: 'Simple chat' },
                  { id: 'tools' as const, label: 'Tool calling' },
                  { id: 'multiturn' as const, label: 'Multi-turn' },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => handleLoadSample(s.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    activeSample === s.id ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
            <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{formatBytes(input)}</span>
          </div>

          <textarea
            spellCheck={false}
            aria-label="Source JSON payload"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            className={`mt-3 min-h-[420px] w-full flex-1 resize-y rounded-lg border bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200 outline-none transition-colors ${
              parseState.ok ? 'border-transparent focus:border-red-500/60' : 'border-red-500/60'
            }`}
          />

          {(!parseState.ok || apiError) && (
            <div className="mt-2.5 rounded-lg bg-red-500/12 px-3 py-2 font-mono text-xs text-red-300">
              {!parseState.ok ? parseState.error : apiError}
            </div>
          )}
        </div>

        {/* Translated Output */}
        <div className="flex flex-col rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-baseline gap-2">
              <h2 className="shrink-0 text-sm font-semibold text-zinc-100">{toMeta.short}</h2>
              <span className="truncate font-mono text-[11px] text-zinc-500">{toMeta.endpoint}</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!result?.translated}
                onClick={handleSwapDirection}
                title="Promote translated output back into source and reverse direction"
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
              >
                <ArrowLeftRight className="h-3 w-3" /> Round-trip
              </button>
              <button
                type="button"
                disabled={!displayedOutput}
                onClick={() => void copyText('out-json', displayedOutput, 'Copied output JSON')}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-40"
              >
                {copiedId === 'out-json' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy
              </button>
              {onOpenInPlayground && (
                <button
                  type="button"
                  disabled={!result}
                  onClick={handleSendToPlayground}
                  className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-40"
                >
                  <Terminal className="h-3 w-3" /> Playground
                </button>
              )}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg bg-zinc-950 p-0.5">
              {(
                [
                  { id: 'translated' as const, label: `${toMeta.short} wire` },
                  { id: 'ir' as const, label: 'Canonical IR' },
                  { id: 'both' as const, label: 'Full JSON' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setOutputTab(t.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    outputTab === t.id ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3 font-mono text-[11px] text-zinc-500 tabular-nums">
              {latencyMs != null && <span>{latencyMs} ms</span>}
              {displayedOutput && <span>{formatBytes(displayedOutput)}</span>}
            </div>
          </div>

          <div className="mt-3 flex-1">
            {displayedOutput ? (
              <JsonCodeView value={displayedOutput} />
            ) : (
              <div className="flex min-h-[420px] items-center justify-center rounded-lg bg-zinc-950 p-6 text-center text-xs text-zinc-500">
                Translate a payload to inspect the normalized IR and outbound wire format.
              </div>
            )}
          </div>

          {irSummary && (
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
              <span>
                Model <code className="font-mono text-zinc-200">{irSummary.model}</code>
              </span>
              <span>{irSummary.messageCount} messages</span>
              {irSummary.toolCount > 0 && <span>{irSummary.toolCount} tools</span>}
              {irSummary.maxOutputTokens != null && <span>Max {irSummary.maxOutputTokens} tokens</span>}
              <span>{irSummary.stream ? 'Streaming' : 'Non-streaming'}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
