import { useState } from 'react';
import { toast } from 'sonner';
import { apiFetch } from '../lib/api';

const SAMPLE_OPENAI = JSON.stringify(
  {
    model: 'claude-sonnet-4-6',
    messages: [
      { role: 'system', content: 'You are a concise senior engineer.' },
      { role: 'user', content: 'Explain SQLite WAL mode in 2 sentences.' },
    ],
    max_tokens: 512,
    stream: true,
  },
  null,
  2
);

export function TranslatorWorkbench() {
  const [from, setFrom] = useState<'openai' | 'anthropic' | 'responses' | 'gemini'>('openai');
  const [to, setTo] = useState<'openai' | 'anthropic' | 'responses' | 'gemini'>('anthropic');
  const [input, setInput] = useState(SAMPLE_OPENAI);
  const [output, setOutput] = useState('');

  const runTranslate = async () => {
    try {
      const payload = JSON.parse(input) as Record<string, unknown>;
      const res = await apiFetch<{ ir: unknown; translated: unknown }>('/api/admin/translate', {
        method: 'POST',
        body: JSON.stringify({ from, to, payload }),
      });
      setOutput(JSON.stringify(res, null, 2));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Invalid JSON');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/50 p-3 text-xs">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="text-zinc-400">From:</span>
          <select
            value={from}
            onChange={(e) => setFrom(e.target.value as typeof from)}
            className="max-w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none"
          >
            <option value="openai">OpenAI Chat (/v1/chat/completions)</option>
            <option value="anthropic">Anthropic Messages (/v1/messages)</option>
            <option value="responses">OpenAI Responses (/v1/responses)</option>
            <option value="gemini">Google Gemini (/v1beta)</option>
          </select>
          <span className="text-zinc-500">→</span>
          <span className="text-zinc-400">To:</span>
          <select
            value={to}
            onChange={(e) => setTo(e.target.value as typeof to)}
            className="max-w-full rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-100 outline-none"
          >
            <option value="anthropic">Anthropic Messages</option>
            <option value="openai">OpenAI Chat</option>
            <option value="responses">OpenAI Responses</option>
            <option value="gemini">Google Gemini</option>
          </select>
        </div>
        <button
          onClick={runTranslate}
          className="omni-press w-full rounded-lg bg-red-600 px-3.5 py-1.5 font-medium text-white hover:bg-red-500 sm:w-auto"
        >
          Translate via Canonical IR
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <textarea
          rows={18}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          className="w-full rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-zinc-200 outline-none focus:border-red-500"
        />
        <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs text-emerald-300">
          {output || '// Click "Translate via Canonical IR" to inspect both IR and translated target payload'}
        </pre>
      </div>
    </div>
  );
}
