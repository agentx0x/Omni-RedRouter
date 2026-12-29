import { useState } from 'react';
import {
  Binary,
  Check,
  Copy,
  Download,
  Image as ImageIcon,
  Loader2,
  Mic,
  Play,
  Upload,
  Volume2,
} from 'lucide-react';
import { toast } from 'sonner';

type StudioMode = 'images' | 'embeddings' | 'audio';

function cosineSimilarity(a: number[], b: number[]): number | null {
  if (a.length === 0 || a.length !== b.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : null;
}

export function MultimodalStudioPanel({
  mode,
  model,
  endpointSlug,
  apiKey,
}: {
  mode: StudioMode;
  model: string;
  endpointSlug: string;
  apiKey: string;
}) {
  const epPrefix = endpointSlug === 'default' ? '' : `/e/${encodeURIComponent(endpointSlug)}`;
  const authHeaders = (): Record<string, string> => {
    const h: Record<string, string> = {};
    if (apiKey.trim()) h.Authorization = `Bearer ${apiKey.trim()}`;
    return h;
  };

  // --- Images state ---
  const [imgPrompt, setImgPrompt] = useState('Minimalist obsidian and crimson AI router command center, crisp geometric vector art');
  const [imgSize, setImgSize] = useState('1024x1024');
  const [imgCount, setImgCount] = useState(1);
  const [imgBusy, setImgBusy] = useState(false);
  const [imgResults, setImgResults] = useState<Array<{ src: string; revisedPrompt?: string }>>([]);

  // --- Embeddings state ---
  const [embInputA, setEmbInputA] = useState('Multi-account AI gateway with automatic failover and hard budgets');
  const [embInputB, setEmbInputB] = useState('LLM proxy router that switches accounts when rate limits trigger');
  const [embBusy, setEmbBusy] = useState(false);
  const [embResult, setEmbResult] = useState<{
    dimensions: number;
    tokens: number;
    similarity: number | null;
    preview: number[];
    latencyMs: number;
  } | null>(null);

  // --- Audio TTS & STT state ---
  const [ttsText, setTtsText] = useState('Omni RedRouter audio gateway is online and ready.');
  const [ttsVoice, setTtsVoice] = useState('alloy');
  const [ttsFormat, setTtsFormat] = useState<'mp3' | 'wav' | 'opus'>('mp3');
  const [ttsBusy, setTtsBusy] = useState(false);
  const [ttsAudioUrl, setTtsAudioUrl] = useState<string | null>(null);

  const [sttFile, setSttFile] = useState<File | null>(null);
  const [sttLang, setSttLang] = useState('');
  const [sttBusy, setSttBusy] = useState(false);
  const [sttText, setSttText] = useState<string | null>(null);
  const [copiedStt, setCopiedStt] = useState(false);

  const handleGenerateImage = async () => {
    if (!imgPrompt.trim()) return toast.error('Enter an image prompt');
    setImgBusy(true);
    try {
      const res = await fetch(`${epPrefix}/v1/images/generations`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ model, prompt: imgPrompt.trim(), size: imgSize, n: imgCount }),
      });
      const json = (await res.json()) as {
        data?: Array<{ url?: string; b64_json?: string; revised_prompt?: string }>;
        error?: { message?: string };
      };
      if (!res.ok) throw new Error(json.error?.message || `HTTP ${res.status}`);
      const mapped = (json.data ?? [])
        .map((item) => ({
          src: item.url || (item.b64_json ? `data:image/png;base64,${item.b64_json}` : ''),
          revisedPrompt: item.revised_prompt,
        }))
        .filter((x) => Boolean(x.src));
      setImgResults(mapped);
      toast.success(`Generated ${mapped.length} image(s)`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Image generation failed');
    } finally {
      setImgBusy(false);
    }
  };

  const handleRunEmbeddings = async () => {
    const inputs = [embInputA.trim(), embInputB.trim()].filter(Boolean);
    if (inputs.length === 0) return toast.error('Enter at least one text input');
    setEmbBusy(true);
    const t0 = performance.now();
    try {
      const res = await fetch(`${epPrefix}/v1/embeddings`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ model, input: inputs.length === 1 ? inputs[0] : inputs }),
      });
      const json = (await res.json()) as {
        data?: Array<{ embedding: number[] }>;
        usage?: { total_tokens?: number; prompt_tokens?: number };
        error?: { message?: string };
      };
      if (!res.ok) throw new Error(json.error?.message || `HTTP ${res.status}`);
      const vecA = json.data?.[0]?.embedding ?? [];
      const vecB = json.data?.[1]?.embedding;
      const sim = vecB ? cosineSimilarity(vecA, vecB) : null;
      setEmbResult({
        dimensions: vecA.length,
        tokens: json.usage?.total_tokens ?? json.usage?.prompt_tokens ?? 0,
        similarity: sim,
        preview: vecA.slice(0, 8),
        latencyMs: Math.round(performance.now() - t0),
      });
      toast.success(`Computed ${vecA.length}-dim embeddings`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Embeddings request failed');
    } finally {
      setEmbBusy(false);
    }
  };

  const handleRunTts = async () => {
    if (!ttsText.trim()) return toast.error('Enter text to synthesize');
    setTtsBusy(true);
    try {
      const res = await fetch(`${epPrefix}/v1/audio/speech`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ model, input: ttsText.trim(), voice: ttsVoice, response_format: ttsFormat }),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(err.error?.message || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      if (ttsAudioUrl) URL.revokeObjectURL(ttsAudioUrl);
      setTtsAudioUrl(URL.createObjectURL(blob));
      toast.success('Audio synthesized');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Speech synthesis failed');
    } finally {
      setTtsBusy(false);
    }
  };

  const handleRunStt = async () => {
    if (!sttFile) return toast.error('Select an audio file first');
    setSttBusy(true);
    try {
      const form = new FormData();
      form.append('file', sttFile, sttFile.name);
      form.append('model', model);
      if (sttLang.trim()) form.append('language', sttLang.trim());
      const res = await fetch(`${epPrefix}/v1/audio/transcriptions`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: authHeaders(),
        body: form,
      });
      const textBody = await res.text();
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          msg = (JSON.parse(textBody) as { error?: { message?: string } }).error?.message || msg;
        } catch {
          // ignore
        }
        throw new Error(msg);
      }
      try {
        const parsed = JSON.parse(textBody) as { text?: string };
        setSttText(parsed.text ?? textBody);
      } catch {
        setSttText(textBody);
      }
      toast.success('Audio transcribed');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Transcription failed');
    } finally {
      setSttBusy(false);
    }
  };

  if (mode === 'images') {
    return (
      <div className="space-y-4 p-4">
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
              <ImageIcon className="h-3.5 w-3.5 text-red-400" /> Image Generation
            </span>
            <span className="font-mono text-[11px]">POST {epPrefix}/v1/images/generations</span>
          </div>
          <textarea
            rows={3}
            value={imgPrompt}
            onChange={(e) => setImgPrompt(e.target.value)}
            placeholder="Describe the image to generate..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs text-zinc-100 outline-none focus:border-red-500/60"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs">
              <select
                aria-label="Image size"
                value={imgSize}
                onChange={(e) => setImgSize(e.target.value)}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-200 outline-none"
              >
                <option value="1024x1024">1024 × 1024</option>
                <option value="1792x1024">1792 × 1024</option>
                <option value="1024x1792">1024 × 1792</option>
                <option value="512x512">512 × 512</option>
              </select>
              <select
                aria-label="Image count"
                value={imgCount}
                onChange={(e) => setImgCount(Number(e.target.value))}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-zinc-200 outline-none"
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} image{n > 1 ? 's' : ''}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              disabled={imgBusy}
              onClick={() => void handleGenerateImage()}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
            >
              {imgBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              Generate
            </button>
          </div>
        </div>

        {imgResults.length > 0 && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {imgResults.map((img, i) => (
              <div key={i} className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950">
                <img src={img.src} alt={`Generated ${i + 1}`} className="w-full object-cover" />
                <div className="flex items-center justify-between gap-2 p-2.5 text-xs">
                  <span className="truncate text-zinc-400">{img.revisedPrompt || `Image #${i + 1}`}</span>
                  <a
                    href={img.src}
                    download={`omni-image-${i + 1}.png`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-800 px-2 py-1 text-[11px] text-zinc-200 hover:border-zinc-700"
                  >
                    <Download className="h-3 w-3" /> Save
                  </a>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  if (mode === 'embeddings') {
    return (
      <div className="space-y-4 p-4">
        <div className="flex items-center justify-between text-xs text-zinc-400">
          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
            <Binary className="h-3.5 w-3.5 text-sky-400" /> Embeddings &amp; Similarity Tester
          </span>
          <span className="font-mono text-[11px]">POST {epPrefix}/v1/embeddings</span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="block text-[11px] font-medium text-zinc-400">Text A</label>
            <textarea
              rows={3}
              value={embInputA}
              onChange={(e) => setEmbInputA(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-400">Text B (optional — computes cosine similarity)</label>
            <textarea
              rows={3}
              value={embInputB}
              onChange={(e) => setEmbInputB(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={embBusy}
            onClick={() => void handleRunEmbeddings()}
            className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
          >
            {embBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Compute Embeddings
          </button>
        </div>

        {embResult && (
          <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-zinc-400">
                Dimensions <strong className="font-mono text-zinc-100">{embResult.dimensions}</strong>
              </span>
              <span className="text-zinc-400">
                Tokens <strong className="font-mono text-zinc-100">{embResult.tokens}</strong>
              </span>
              <span className="text-zinc-400">
                Latency <strong className="font-mono text-zinc-100">{embResult.latencyMs}ms</strong>
              </span>
              {embResult.similarity !== null && (
                <span className="text-zinc-400">
                  Cosine Similarity{' '}
                  <strong className="font-mono text-emerald-400">{(embResult.similarity * 100).toFixed(2)}%</strong>
                </span>
              )}
            </div>
            <div className="font-mono text-[11px] text-zinc-500">
              [{embResult.preview.map((n) => n.toFixed(5)).join(', ')}, ...]
            </div>
          </div>
        )}
      </div>
    );
  }

  // Audio (TTS + STT)
  return (
    <div className="grid grid-cols-1 gap-4 p-4 lg:grid-cols-2">
      {/* Text-to-Speech */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
            <Volume2 className="h-3.5 w-3.5 text-emerald-400" /> Text-to-Speech (TTS)
          </span>
          <span className="font-mono text-[11px] text-zinc-500">/v1/audio/speech</span>
        </div>
        <textarea
          rows={3}
          value={ttsText}
          onChange={(e) => setTtsText(e.target.value)}
          className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <select
              aria-label="Voice"
              value={ttsVoice}
              onChange={(e) => setTtsVoice(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-200 outline-none"
            >
              {['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
            <select
              aria-label="Audio format"
              value={ttsFormat}
              onChange={(e) => setTtsFormat(e.target.value as 'mp3' | 'wav' | 'opus')}
              className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-zinc-200 outline-none"
            >
              <option value="mp3">mp3</option>
              <option value="wav">wav</option>
              <option value="opus">opus</option>
            </select>
          </div>
          <button
            type="button"
            disabled={ttsBusy}
            onClick={() => void handleRunTts()}
            className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
          >
            {ttsBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
            Synthesize
          </button>
        </div>
        {ttsAudioUrl && (
          <div className="space-y-2 border-t border-zinc-800 pt-3">
            <audio controls src={ttsAudioUrl} className="h-9 w-full" />
            <a
              href={ttsAudioUrl}
              download={`omni-speech.${ttsFormat}`}
              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200"
            >
              <Download className="h-3 w-3" /> Download .{ttsFormat}
            </a>
          </div>
        )}
      </div>

      {/* Speech-to-Text */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950/70 p-4">
        <div className="flex items-center justify-between text-xs">
          <span className="inline-flex items-center gap-1.5 font-medium text-zinc-200">
            <Mic className="h-3.5 w-3.5 text-amber-400" /> Speech-to-Text (STT)
          </span>
          <span className="font-mono text-[11px] text-zinc-500">/v1/audio/transcriptions</span>
        </div>

        <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-zinc-700 bg-zinc-900/60 px-3 py-5 text-center text-xs text-zinc-400 hover:border-zinc-500 hover:text-zinc-200">
          <Upload className="h-4 w-4 text-zinc-500" />
          <span>{sttFile ? `${sttFile.name} (${Math.round(sttFile.size / 1024)} KB)` : 'Choose audio file (.mp3, .wav, .m4a, .webm, .ogg)'}</span>
          <input
            type="file"
            accept="audio/*,.mp3,.wav,.m4a,.webm,.ogg,.flac"
            className="hidden"
            onChange={(e) => setSttFile(e.target.files?.[0] ?? null)}
          />
        </label>

        <div className="flex items-center justify-between gap-2 text-xs">
          <input
            value={sttLang}
            onChange={(e) => setSttLang(e.target.value)}
            placeholder="Language (optional, e.g. en, bn)"
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 outline-none"
          />
          <button
            type="button"
            disabled={sttBusy || !sttFile}
            onClick={() => void handleRunStt()}
            className="omni-press inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
          >
            {sttBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mic className="h-3.5 w-3.5" />}
            Transcribe
          </button>
        </div>

        {sttText !== null && (
          <div className="rounded-lg border border-zinc-800 bg-zinc-900 p-3 text-xs text-zinc-200">
            <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
              <span>Transcript</span>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(sttText);
                  setCopiedStt(true);
                  toast.success('Copied transcript');
                  window.setTimeout(() => setCopiedStt(false), 1800);
                }}
                className="inline-flex items-center gap-1 hover:text-zinc-100"
              >
                {copiedStt ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />} Copy
              </button>
            </div>
            <p className="whitespace-pre-wrap leading-relaxed">{sttText}</p>
          </div>
        )}
      </div>
    </div>
  );
}
