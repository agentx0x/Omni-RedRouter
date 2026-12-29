import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Image as ImageIcon,
  Layers,
  Play,
  RotateCcw,
  Send,
  Square,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, formatCompact, type OverviewData, type ProviderItem } from '../lib/api';
import { MultimodalStudioPanel } from './MultimodalStudioPanel';
import { ProviderEmblem } from './ProviderEmblem';
import type { EndpointItem } from './EndpointsView';
import type { PlaygroundHandoff, TranslatorHandoff, WireFormat } from './TranslatorWorkbench';

type TargetMode = 'combos' | 'providers' | 'auto' | 'custom';
type ConsoleTab = 'chat' | 'images' | 'embeddings' | 'audio' | 'raw' | 'curl';

interface VisionImageAttachment {
  id: string;
  name: string;
  mediaType: string;
  base64: string;
  dataUrl: string;
}

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: VisionImageAttachment[];
  error?: string;
  statusCode?: number;
  model?: string;
  surface?: WireFormat;
  ttftMs?: number | null;
  totalMs?: number | null;
  estTokens?: number;
  cacheHeader?: string | null;
  streaming?: boolean;
}

interface DryRunSummary {
  candidates: Array<{ connectionId: string; label: string; providerId: string; model: string; stepIndex: number }>;
  skipped: Array<{ connectionId: string; providerId: string; model: string; reason: string }>;
}

const SURFACE_META: Record<WireFormat, { id: WireFormat; label: string; short: string; pathSuffix: string }> = {
  openai: { id: 'openai', label: 'OpenAI Chat', short: 'OpenAI', pathSuffix: '/v1/chat/completions' },
  anthropic: { id: 'anthropic', label: 'Anthropic Messages', short: 'Anthropic', pathSuffix: '/v1/messages' },
  responses: { id: 'responses', label: 'OpenAI Responses', short: 'Responses', pathSuffix: '/v1/responses' },
  gemini: { id: 'gemini', label: 'Google Gemini', short: 'Gemini', pathSuffix: '/v1beta/models/*' },
};

const STARTER_PROMPTS = [
  {
    title: 'TypeScript debounce',
    prompt: 'Write a 5-line strictly typed TypeScript debounce helper with cancel support.',
  },
  {
    title: 'SQLite WAL mode',
    prompt: 'Explain how SQLite WAL mode improves concurrent reads and writes in 3 crisp bullet points.',
  },
  {
    title: 'JSON schema check',
    prompt: 'Return a compact JSON object describing 3 HTTP status codes used by AI gateways (429, 502, 503).',
  },
  {
    title: 'Failover sanity test',
    prompt: 'Count from 1 to 10 in a single line and finish with the word READY.',
  },
];

const MAX_TOKEN_PRESETS = [256, 512, 1024, 2048, 4096];

function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.round(text.length / 4));
}

function buildSurfaceRequest(opts: {
  surface: WireFormat;
  endpointSlug: string;
  model: string;
  system: string;
  history: Array<{ role: 'user' | 'assistant'; content: string; images?: VisionImageAttachment[] }>;
  stream: boolean;
  temperature: number;
  maxTokens: number;
}) {
  const { surface, endpointSlug, model, system, history, stream, temperature, maxTokens } = opts;
  const epPrefix = endpointSlug === 'default' ? '' : `/e/${encodeURIComponent(endpointSlug)}`;
  const sysTrim = system.trim();

  if (surface === 'anthropic') {
    return {
      url: `${epPrefix}/v1/messages`,
      body: {
        model,
        ...(sysTrim ? { system: sysTrim } : {}),
        messages: history.map((m) =>
          m.role === 'user' && m.images && m.images.length > 0
            ? {
                role: m.role,
                content: [
                  ...m.images.map((img) => ({
                    type: 'image',
                    source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
                  })),
                  { type: 'text', text: m.content },
                ],
              }
            : { role: m.role, content: m.content }
        ),
        max_tokens: maxTokens,
        temperature,
        stream,
      },
    };
  }

  if (surface === 'responses') {
    return {
      url: `${epPrefix}/v1/responses`,
      body: {
        model,
        ...(sysTrim ? { instructions: sysTrim } : {}),
        input: history.map((m) =>
          m.role === 'user' && m.images && m.images.length > 0
            ? {
                role: m.role,
                content: [
                  { type: 'input_text', text: m.content },
                  ...m.images.map((img) => ({ type: 'input_image', image_url: img.dataUrl })),
                ],
              }
            : { role: m.role, content: m.content }
        ),
        max_output_tokens: maxTokens,
        temperature,
        stream,
      },
    };
  }

  if (surface === 'gemini') {
    const action = stream ? 'streamGenerateContent' : 'generateContent';
    return {
      url: `${epPrefix}/v1beta/models/${encodeURIComponent(model)}:${action}`,
      body: {
        ...(sysTrim ? { systemInstruction: { parts: [{ text: sysTrim }] } } : {}),
        contents: history.map((m) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          parts: [
            ...(m.role === 'user' && m.images
              ? m.images.map((img) => ({ inlineData: { mimeType: img.mediaType, data: img.base64 } }))
              : []),
            { text: m.content },
          ],
        })),
        generationConfig: {
          maxOutputTokens: maxTokens,
          temperature,
        },
      },
    };
  }

  const messages: Array<{ role: string; content: unknown }> = [];
  if (sysTrim) messages.push({ role: 'system', content: sysTrim });
  for (const m of history) {
    if (m.role === 'user' && m.images && m.images.length > 0) {
      messages.push({
        role: m.role,
        content: [
          { type: 'text', text: m.content },
          ...m.images.map((img) => ({ type: 'image_url', image_url: { url: img.dataUrl } })),
        ],
      });
    } else {
      messages.push({ role: m.role, content: m.content });
    }
  }
  return {
    url: `${epPrefix}/v1/chat/completions`,
    body: {
      model,
      messages,
      max_tokens: maxTokens,
      temperature,
      stream,
    },
  };
}

function extractTextFromJsonResponse(surface: WireFormat, data: unknown): { text: string; error?: string; tokens?: number } {
  if (!data || typeof data !== 'object') return { text: '' };
  const obj = data as Record<string, unknown>;
  if (obj.error && typeof obj.error === 'object') {
    const msg = (obj.error as { message?: string }).message;
    if (msg) return { text: '', error: msg };
  }
  if (surface === 'anthropic') {
    const content = Array.isArray(obj.content) ? obj.content : [];
    const text = content
      .map((b) => (b && typeof b === 'object' && typeof (b as { text?: string }).text === 'string' ? (b as { text: string }).text : ''))
      .join('');
    const usage = obj.usage as { output_tokens?: number } | undefined;
    return { text, tokens: usage?.output_tokens };
  }
  if (surface === 'responses') {
    if (typeof obj.output_text === 'string') {
      const usage = obj.usage as { output_tokens?: number } | undefined;
      return { text: obj.output_text, tokens: usage?.output_tokens };
    }
    const output = Array.isArray(obj.output) ? obj.output : [];
    const text = output
      .flatMap((item) => (Array.isArray((item as { content?: unknown[] }).content) ? (item as { content: unknown[] }).content : []))
      .map((part) => (typeof (part as { text?: string }).text === 'string' ? (part as { text: string }).text : ''))
      .join('');
    return { text };
  }
  if (surface === 'gemini') {
    const cands = Array.isArray(obj.candidates) ? obj.candidates : [];
    const parts = (cands[0] as { content?: { parts?: Array<{ text?: string }> } } | undefined)?.content?.parts ?? [];
    const text = parts.map((p) => p.text ?? '').join('');
    const meta = obj.usageMetadata as { candidatesTokenCount?: number } | undefined;
    return { text, tokens: meta?.candidatesTokenCount };
  }
  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  const text = (choices[0] as { message?: { content?: string } } | undefined)?.message?.content ?? '';
  const usage = obj.usage as { completion_tokens?: number } | undefined;
  return { text, tokens: usage?.completion_tokens };
}

function extractDeltaFromSSELine(surface: WireFormat, rawJson: string): { delta?: string; error?: string } {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (parsed.error && typeof parsed.error === 'object') {
      const msg = (parsed.error as { message?: string }).message;
      if (msg) return { error: msg };
    }
    if (surface === 'anthropic') {
      if (parsed.type === 'content_block_delta') {
        const delta = parsed.delta as { text?: string } | undefined;
        if (typeof delta?.text === 'string') return { delta: delta.text };
      }
      if (parsed.type === 'error') {
        const err = parsed.error as { message?: string } | undefined;
        return { error: err?.message ?? 'Anthropic stream error' };
      }
      return {};
    }
    if (surface === 'responses') {
      if (parsed.type === 'response.output_text.delta' && typeof parsed.delta === 'string') {
        return { delta: parsed.delta };
      }
      return {};
    }
    if (surface === 'gemini') {
      const cands = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      const parts = (cands[0] as { content?: { parts?: Array<{ text?: string }> } } | undefined)?.content?.parts ?? [];
      const text = parts.map((p) => p.text ?? '').join('');
      return text ? { delta: text } : {};
    }
    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const content = (choices[0] as { delta?: { content?: string } } | undefined)?.delta?.content;
    return typeof content === 'string' ? { delta: content } : {};
  } catch {
    return {};
  }
}

export function PlaygroundView({
  combos,
  providers,
  connections,
  endpoints,
  initialHandoff,
  onConsumeHandoff,
  onOpenInTranslator,
}: {
  combos: Array<{ id: string; name: string; strategy: string; steps: Array<{ id: string; target: string }> }>;
  providers: ProviderItem[];
  connections: OverviewData['connections'];
  endpoints: EndpointItem[];
  initialHandoff?: PlaygroundHandoff | null;
  onConsumeHandoff?: () => void;
  onOpenInTranslator?: (handoff: TranslatorHandoff) => void;
}) {
  const sortedProviders = useMemo(() => {
    const connectedIds = new Set(connections.map((c) => c.providerId));
    return [...providers].sort((a, b) => {
      const ac = connectedIds.has(a.manifest.id);
      const bc = connectedIds.has(b.manifest.id);
      if (ac !== bc) return ac ? -1 : 1;
      return a.manifest.name.localeCompare(b.manifest.name);
    });
  }, [providers, connections]);

  const connectedCountByProvider = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of connections) {
      map.set(c.providerId, (map.get(c.providerId) ?? 0) + 1);
    }
    return map;
  }, [connections]);

  const initialDefaultTarget = useMemo(() => {
    if (combos[0]) return { mode: 'combos' as TargetMode, model: `combo/${combos[0].name}` };
    const firstConnected = sortedProviders.find((p) => (connectedCountByProvider.get(p.manifest.id) ?? 0) > 0);
    if (firstConnected) {
      const m = firstConnected.staticModels[0]?.id ?? 'gpt-4.1';
      const clean = m.startsWith(`${firstConnected.manifest.id}/`) ? m : `${firstConnected.manifest.id}/${m}`;
      return { mode: 'providers' as TargetMode, model: clean };
    }
    return { mode: 'auto' as TargetMode, model: 'auto' };
  }, [combos, sortedProviders, connectedCountByProvider]);

  const [targetMode, setTargetMode] = useState<TargetMode>(initialDefaultTarget.mode);
  const [model, setModel] = useState<string>(initialDefaultTarget.model);
  const [selectedProviderId, setSelectedProviderId] = useState<string>(sortedProviders[0]?.manifest.id ?? 'workbuddy');
  const [endpointSlug, setEndpointSlug] = useState<string>('default');
  const [surface, setSurface] = useState<WireFormat>('openai');
  const [apiKey, setApiKey] = useState<string>('');

  const [systemPrompt, setSystemPrompt] = useState<string>('');
  const [prompt, setPrompt] = useState<string>('');
  const [attachedImages, setAttachedImages] = useState<VisionImageAttachment[]>([]);
  const [stream, setStream] = useState<boolean>(true);
  const [temperature, setTemperature] = useState<number>(0.4);
  const [maxTokens, setMaxTokens] = useState<number>(1024);
  const [bypassSavers, setBypassSavers] = useState<boolean>(false);
  const [bypassCache, setBypassCache] = useState<boolean>(false);
  const [showParams, setShowParams] = useState<boolean>(false);

  const [consoleTab, setConsoleTab] = useState<ConsoleTab>('chat');
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [lastRequestJson, setLastRequestJson] = useState<string>('');
  const [lastRequestUrl, setLastRequestUrl] = useState<string>('');
  const [lastRawResponse, setLastRawResponse] = useState<string>('');
  const [lastResponseMeta, setLastResponseMeta] = useState<{ status: number; cache: string | null } | null>(null);

  const [dryRun, setDryRun] = useState<DryRunSummary | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!initialHandoff) return;
    if (initialHandoff.model) {
      setModel(initialHandoff.model);
      if (initialHandoff.model === 'auto') setTargetMode('auto');
      else if (initialHandoff.model.startsWith('combo/')) setTargetMode('combos');
      else setTargetMode('custom');
    }
    if (initialHandoff.system !== undefined) {
      setSystemPrompt(initialHandoff.system);
      if (initialHandoff.system) setShowParams(true);
    }
    if (initialHandoff.prompt !== undefined) {
      setPrompt(initialHandoff.prompt);
    }
    if (initialHandoff.surface) {
      setSurface(initialHandoff.surface);
    }
    onConsumeHandoff?.();
  }, [initialHandoff, onConsumeHandoff]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.manifest.id === selectedProviderId) ?? sortedProviders[0],
    [providers, selectedProviderId, sortedProviders]
  );

  const selectedEndpoint = useMemo(
    () => endpoints.find((e) => e.slug === endpointSlug) ?? endpoints[0],
    [endpoints, endpointSlug]
  );

  const surfaceMeta = SURFACE_META[surface];

  const lastAssistant = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i--) {
      if (turns[i]!.role === 'assistant') return turns[i]!;
    }
    return null;
  }, [turns]);

  const lastTps = useMemo(() => {
    if (!lastAssistant?.estTokens || !lastAssistant.totalMs || lastAssistant.totalMs <= 0) return null;
    return Math.round((lastAssistant.estTokens / (lastAssistant.totalMs / 1000)) * 10) / 10;
  }, [lastAssistant]);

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

  const runDryCheck = async (targetModel = model) => {
    if (!targetModel.trim()) return;
    setDryRunLoading(true);
    try {
      const res = await apiFetch<DryRunSummary>('/api/admin/routes/dry-run', {
        method: 'POST',
        body: JSON.stringify({ model: targetModel.trim() }),
      });
      setDryRun(res);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Dry-run failed');
    } finally {
      setDryRunLoading(false);
    }
  };

  const curlCommand = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:20128';
    const history = [
      ...turns
        .filter((t) => !t.error && t.content.trim().length > 0)
        .map((t) => ({ role: t.role, content: t.content })),
      { role: 'user' as const, content: prompt.trim() || 'Hello from Omni-RedRouter Playground!' },
    ];
    const req = buildSurfaceRequest({
      surface,
      endpointSlug,
      model: model.trim() || 'auto',
      system: systemPrompt,
      history,
      stream,
      temperature,
      maxTokens,
    });
    const headers: string[] = ['-H "Content-Type: application/json"'];
    if (surface === 'anthropic') {
      headers.push(`-H "x-api-key: ${apiKey.trim() || '<YOUR_OMNI_API_KEY>'}"`);
      headers.push('-H "anthropic-version: 2023-06-01"');
    } else if (apiKey.trim()) {
      headers.push(`-H "Authorization: Bearer ${apiKey.trim()}"`);
    }
    if (bypassSavers) headers.push('-H "X-Omni-Savers: off"');
    if (bypassCache) headers.push('-H "X-Omni-Cache: off"');
    const jsonBody = JSON.stringify(req.body, null, 2).replaceAll("'", "'\\''");
    return `curl ${origin}${req.url} \\\n  ${headers.join(' \\\n  ')} \\\n  -d '${jsonBody}'`;
  }, [turns, prompt, surface, endpointSlug, model, systemPrompt, stream, temperature, maxTokens, apiKey, bypassSavers, bypassCache]);

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setTurns((prev) => prev.map((t) => (t.streaming ? { ...t, streaming: false } : t)));
    toast.info('Stream stopped');
  };

  const handleAttachImages = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const next: VisionImageAttachment[] = [];
    for (const file of Array.from(files).slice(0, 4)) {
      if (!file.type.startsWith('image/')) continue;
      if (file.size > 8 * 1024 * 1024) {
        toast.error(`${file.name} exceeds 8 MB limit`);
        continue;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('Failed to read image'));
        reader.readAsDataURL(file);
      });
      const comma = dataUrl.indexOf(',');
      const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : '';
      if (base64) {
        next.push({
          id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          mediaType: file.type,
          base64,
          dataUrl,
        });
      }
    }
    if (next.length > 0) {
      setAttachedImages((prev) => [...prev, ...next].slice(0, 4));
    }
  };

  const handleSend = async (overridePrompt?: string) => {
    const userText = (overridePrompt ?? prompt).trim();
    if ((!userText && attachedImages.length === 0) || loading) return;

    const targetModel = model.trim() || 'auto';
    const currentImages = overridePrompt ? [] : [...attachedImages];
    const userTurn: ChatTurn = {
      id: `u_${Date.now()}`,
      role: 'user',
      content: userText || '(image attached)',
      images: currentImages.length > 0 ? currentImages : undefined,
    };
    const assistantId = `a_${Date.now() + 1}`;
    const assistantTurn: ChatTurn = {
      id: assistantId,
      role: 'assistant',
      content: '',
      model: targetModel,
      surface,
      streaming: true,
    };

    const history = [
      ...turns
        .filter((t) => !t.error && t.content.trim().length > 0)
        .map((t) => ({ role: t.role, content: t.content, images: t.images })),
      { role: 'user' as const, content: userText || 'Describe this image.', images: currentImages },
    ];

    setTurns((prev) => [...prev, userTurn, assistantTurn]);
    if (!overridePrompt) {
      setPrompt('');
      setAttachedImages([]);
    }
    setLoading(true);
    setLastRawResponse('');

    const req = buildSurfaceRequest({
      surface,
      endpointSlug,
      model: targetModel,
      system: systemPrompt,
      history,
      stream,
      temperature,
      maxTokens,
    });
    setLastRequestJson(JSON.stringify(req.body, null, 2));
    setLastRequestUrl(req.url);

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (surface === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01';
      if (apiKey.trim()) headers['x-api-key'] = apiKey.trim();
    } else if (apiKey.trim()) {
      headers['Authorization'] = `Bearer ${apiKey.trim()}`;
    }
    if (bypassSavers) headers['X-Omni-Savers'] = 'off';
    if (bypassCache) headers['X-Omni-Cache'] = 'off';

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const t0 = performance.now();
    let ttftMs: number | null = null;
    let accumulated = '';
    let rawCapture = '';

    try {
      const res = await fetch(req.url, {
        method: 'POST',
        credentials: 'same-origin',
        headers,
        body: JSON.stringify(req.body),
        signal: ctrl.signal,
      });

      const cacheHeader = res.headers.get('x-omni-cache');
      const contentType = res.headers.get('content-type');
      setLastResponseMeta({ status: res.status, cache: cacheHeader });

      if (!res.ok) {
        const errText = await res.text();
        setLastRawResponse(errText);
        let parsedErr = errText;
        try {
          const j = JSON.parse(errText) as { error?: { message?: string } };
          if (j.error?.message) parsedErr = j.error.message;
        } catch {
          // keep raw
        }
        const totalMs = Math.round(performance.now() - t0);
        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantId
              ? { ...t, streaming: false, statusCode: res.status, error: parsedErr, totalMs, cacheHeader }
              : t
          )
        );
        return;
      }

      if (!stream || !res.body || (contentType && contentType.includes('application/json'))) {
        const textBody = await res.text();
        setLastRawResponse(textBody);
        const totalMs = Math.round(performance.now() - t0);
        ttftMs = totalMs;
        try {
          const parsed = JSON.parse(textBody) as unknown;
          const extracted = extractTextFromJsonResponse(surface, parsed);
          setTurns((prev) =>
            prev.map((t) =>
              t.id === assistantId
                ? {
                    ...t,
                    content: extracted.text,
                    error: extracted.error,
                    statusCode: res.status,
                    ttftMs,
                    totalMs,
                    estTokens: extracted.tokens ?? estimateTokens(extracted.text),
                    cacheHeader,
                    streaming: false,
                  }
                : t
            )
          );
        } catch {
          setTurns((prev) =>
            prev.map((t) =>
              t.id === assistantId
                ? { ...t, content: textBody, statusCode: res.status, ttftMs, totalMs, streaming: false, cacheHeader }
                : t
            )
          );
        }
        return;
      }

      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let streamError: string | undefined;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunkText = dec.decode(value, { stream: true });
        rawCapture += chunkText;
        buf += chunkText;
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';

        let dirty = false;
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          const { delta, error } = extractDeltaFromSSELine(surface, payload);
          if (error) {
            streamError = error;
            dirty = true;
          }
          if (delta) {
            if (ttftMs == null) ttftMs = Math.max(1, Math.round(performance.now() - t0));
            accumulated += delta;
            dirty = true;
          }
        }

        if (dirty) {
          const elapsed = Math.round(performance.now() - t0);
          setLastRawResponse(rawCapture);
          setTurns((prev) =>
            prev.map((t) =>
              t.id === assistantId
                ? {
                    ...t,
                    content: accumulated,
                    error: streamError,
                    statusCode: res.status,
                    ttftMs,
                    totalMs: elapsed,
                    estTokens: estimateTokens(accumulated),
                    cacheHeader,
                  }
                : t
            )
          );
        }
      }

      const finalMs = Math.round(performance.now() - t0);
      setLastRawResponse(rawCapture);
      setTurns((prev) =>
        prev.map((t) =>
          t.id === assistantId
            ? {
                ...t,
                content: accumulated,
                error: streamError,
                statusCode: res.status,
                ttftMs,
                totalMs: finalMs,
                estTokens: estimateTokens(accumulated),
                cacheHeader,
                streaming: false,
              }
            : t
        )
      );
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return;
      const msg = e instanceof Error ? e.message : 'Request failed';
      setTurns((prev) =>
        prev.map((t) =>
          t.id === assistantId
            ? { ...t, streaming: false, error: msg, totalMs: Math.round(performance.now() - t0) }
            : t
        )
      );
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  };

  const handleOpenInTranslator = () => {
    if (!onOpenInTranslator) return;
    const payloadStr =
      lastRequestJson ||
      JSON.stringify(
        buildSurfaceRequest({
          surface,
          endpointSlug,
          model: model.trim() || 'auto',
          system: systemPrompt,
          history: [{ role: 'user', content: prompt.trim() || 'Explain SQLite WAL mode in 2 sentences.' }],
          stream,
          temperature,
          maxTokens,
        }).body,
        null,
        2
      );
    onOpenInTranslator({
      from: surface,
      to: surface === 'anthropic' ? 'openai' : 'anthropic',
      payload: payloadStr,
    });
    toast.success(`Opened ${surfaceMeta.short} payload in Translator IR`);
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Configuration Column */}
      <div className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-900/60 lg:col-span-4">
        {/* Route Target */}
        <div className="space-y-3 p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">Target</h2>
            <code className="max-w-[190px] truncate font-mono text-xs text-zinc-400">{model || 'auto'}</code>
          </div>

          <div className="flex gap-1 rounded-lg bg-zinc-950 p-1">
            {(
              [
                { id: 'combos' as const, label: 'Combos' },
                { id: 'providers' as const, label: 'Providers' },
                { id: 'auto' as const, label: 'Auto' },
                { id: 'custom' as const, label: 'Custom' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setTargetMode(m.id);
                  if (m.id === 'auto') setModel('auto');
                  else if (m.id === 'combos' && combos[0]) setModel(`combo/${combos[0].name}`);
                  else if (m.id === 'providers' && activeProvider) {
                    const first = activeProvider.staticModels[0]?.id ?? '';
                    if (first) {
                      setModel(first.startsWith(`${activeProvider.manifest.id}/`) ? first : `${activeProvider.manifest.id}/${first}`);
                    }
                  }
                }}
                className={`flex-1 whitespace-nowrap rounded-md px-1.5 py-1 text-center text-[11px] font-medium transition-colors ${
                  targetMode === m.id ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {targetMode === 'combos' && (
            <div className="space-y-1.5">
              {combos.length === 0 ? (
                <p className="text-xs text-zinc-500">
                  No combos yet. Create a fallback playlist in Routes &amp; Combos or switch to Providers.
                </p>
              ) : (
                combos.map((c) => {
                  const val = `combo/${c.name}`;
                  const selected = model === val;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => setModel(val)}
                      className={`omni-press w-full rounded-lg border px-3 py-2 text-left transition-colors ${
                        selected
                          ? 'border-red-500/50 bg-red-500/10 text-zinc-50'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-medium text-red-300">{val}</span>
                        <span className="shrink-0 text-[11px] text-zinc-500">{c.strategy}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                        {c.steps.map((s) => s.target).join(' → ')}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {targetMode === 'providers' && (
            <div className="space-y-2.5">
              <div className="flex items-center gap-2.5">
                {activeProvider && (
                  <ProviderEmblem
                    providerId={activeProvider.manifest.id}
                    accent={activeProvider.manifest.color ?? '#ef4444'}
                    hovered={false}
                  />
                )}
                <select
                  aria-label="Provider"
                  value={selectedProviderId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setSelectedProviderId(pid);
                    const found = providers.find((p) => p.manifest.id === pid);
                    const first = found?.staticModels[0]?.id ?? '';
                    if (first) {
                      setModel(first.startsWith(`${pid}/`) ? first : `${pid}/${first}`);
                    } else {
                      setModel(`${pid}/`);
                    }
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                >
                  {sortedProviders.map((p) => {
                    const cnt = connectedCountByProvider.get(p.manifest.id) ?? 0;
                    return (
                      <option key={p.manifest.id} value={p.manifest.id}>
                        {p.manifest.name} {cnt > 0 ? `(${cnt} connected)` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              {activeProvider && activeProvider.staticModels.length > 0 && (
                <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
                  {activeProvider.staticModels.map((m) => {
                    const fullId = m.id.startsWith(`${activeProvider.manifest.id}/`)
                      ? m.id
                      : `${activeProvider.manifest.id}/${m.id}`;
                    const shortLabel = m.id.startsWith(`${activeProvider.manifest.id}/`)
                      ? m.id.slice(activeProvider.manifest.id.length + 1)
                      : m.id;
                    const active = model === fullId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setModel(fullId)}
                        className={`rounded-md border px-2 py-1 font-mono text-[11px] transition-colors ${
                          active
                            ? 'border-red-500/50 bg-red-500/15 text-red-200'
                            : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                        }`}
                      >
                        {shortLabel}
                      </button>
                    );
                  })}
                </div>
              )}

              <input
                aria-label="Model identifier"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="provider/model-id"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}

          {targetMode === 'auto' && (
            <p className="text-xs leading-relaxed text-zinc-400">
              Routes <code className="font-mono text-zinc-200">model: &quot;auto&quot;</code> to fast, balanced, or reasoning models based on prompt complexity.
            </p>
          )}

          {targetMode === 'custom' && (
            <div>
              <label htmlFor="pg-custom-model" className="block text-xs font-medium text-zinc-400">
                Model or alias
              </label>
              <input
                id="pg-custom-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="combo/coding-max or workbuddy/glm-5"
                className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}
        </div>

        {/* Endpoint & Surface */}
        <div className="space-y-3 p-4">
          <div>
            <label htmlFor="pg-endpoint" className="block text-xs font-medium text-zinc-400">
              Endpoint
            </label>
            <select
              id="pg-endpoint"
              value={endpointSlug}
              onChange={(e) => setEndpointSlug(e.target.value)}
              className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60"
            >
              {endpoints.length === 0 && <option value="default">Default (/v1)</option>}
              {endpoints.map((ep) => (
                <option key={ep.id} value={ep.slug}>
                  {ep.slug === 'default' ? 'Default (/v1)' : `${ep.name} (/e/${ep.slug})`}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium text-zinc-400">API surface</div>
            <div className="grid grid-cols-2 gap-1.5">
              {(['openai', 'anthropic', 'responses', 'gemini'] as const).map((sKey) => {
                const meta = SURFACE_META[sKey];
                const selected = surface === sKey;
                const disabledOnEp =
                  selectedEndpoint?.surfaces &&
                  selectedEndpoint.slug !== 'default' &&
                  selectedEndpoint.surfaces[sKey] === false;
                return (
                  <button
                    key={sKey}
                    type="button"
                    onClick={() => setSurface(sKey)}
                    className={`omni-press flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      selected
                        ? 'border-red-500/50 bg-red-500/12 text-zinc-50'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                    }`}
                  >
                    <span>{meta.short}</span>
                    {disabledOnEp && (
                      <span title="Disabled on this endpoint (will return 403)" className="text-[10px] text-amber-400">
                        Off
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Parameters */}
        <div className="p-4">
          <button
            type="button"
            onClick={() => setShowParams((v) => !v)}
            className="flex w-full items-center justify-between text-xs font-medium text-zinc-300 hover:text-zinc-100"
          >
            <span>Parameters and headers</span>
            <ChevronDown className={`h-4 w-4 text-zinc-500 transition-transform ${showParams ? 'rotate-180' : ''}`} />
          </button>

          {showParams && (
            <div className="mt-3 space-y-3">
              <div>
                <label htmlFor="pg-sys" className="block text-xs font-medium text-zinc-400">
                  System prompt
                </label>
                <textarea
                  id="pg-sys"
                  rows={2}
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                  placeholder="Optional system instruction"
                  className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                />
              </div>

              <div>
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor="pg-temp" className="font-medium text-zinc-400">
                    Temperature
                  </label>
                  <span className="font-mono text-zinc-200 tabular-nums">{temperature.toFixed(1)}</span>
                </div>
                <input
                  id="pg-temp"
                  type="range"
                  min={0}
                  max={2}
                  step={0.1}
                  value={temperature}
                  onChange={(e) => setTemperature(Number(e.target.value))}
                  className="mt-1.5 w-full accent-red-600"
                />
              </div>

              <div>
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-400">Max tokens</span>
                  <span className="font-mono text-zinc-200 tabular-nums">{maxTokens}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {MAX_TOKEN_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setMaxTokens(n)}
                      className={`rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        maxTokens === n
                          ? 'border-red-500/50 bg-red-500/15 text-red-200'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-2 pt-1 text-xs text-zinc-300">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} className="accent-red-600" />
                  Stream SSE
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={bypassSavers} onChange={(e) => setBypassSavers(e.target.checked)} className="accent-red-600" />
                  Bypass savers
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input type="checkbox" checked={bypassCache} onChange={(e) => setBypassCache(e.target.checked)} className="accent-red-600" />
                  Bypass cache
                </label>
              </div>

              <div>
                <label htmlFor="pg-apikey" className="block text-xs font-medium text-zinc-400">
                  API key
                </label>
                <input
                  id="pg-apikey"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="Optional scoped key"
                  className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
                />
              </div>
            </div>
          )}
        </div>

        {/* Route Dry-Run */}
        <div className="p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-zinc-300">Pre-flight route check</span>
            <button
              type="button"
              disabled={dryRunLoading}
              onClick={() => void runDryCheck()}
              className="omni-press inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
            >
              <Play className="h-3 w-3 text-emerald-400" />
              {dryRunLoading ? 'Checking...' : 'Dry-run'}
            </button>
          </div>

          {dryRun && (
            <div className="mt-3 space-y-1.5 text-xs">
              {dryRun.candidates.length > 0 ? (
                <div className="rounded-lg bg-emerald-500/10 p-2.5">
                  <div className="flex items-center gap-1.5 font-medium text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">{dryRun.candidates[0]!.label}</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-300">
                    {dryRun.candidates[0]!.providerId}/{dryRun.candidates[0]!.model}
                  </div>
                  {dryRun.candidates.length > 1 && (
                    <div className="mt-1 text-[11px] text-zinc-400">
                      {dryRun.candidates.length - 1} backup account(s) standing by
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg bg-amber-500/10 p-2.5 text-amber-300">
                  No connected account matches <code className="font-mono">{model}</code>.
                </div>
              )}

              {dryRun.skipped.slice(0, 3).map((s, i) => (
                <div key={i} className="truncate font-mono text-[11px] text-amber-300">
                  Skipped {s.providerId}/{s.model}: {s.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Right Dominant Live Console */}
      <div className="flex min-h-[600px] flex-col rounded-xl border border-zinc-800 bg-zinc-900/60 lg:col-span-8">
        {/* Console Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex flex-wrap rounded-lg bg-zinc-950 p-0.5">
              {(
                [
                  { id: 'chat' as const, label: 'Chat & Vision' },
                  { id: 'images' as const, label: 'Images' },
                  { id: 'embeddings' as const, label: 'Embeddings' },
                  { id: 'audio' as const, label: 'Audio' },
                  { id: 'raw' as const, label: 'Raw wire' },
                  { id: 'curl' as const, label: 'cURL' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setConsoleTab(t.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    consoleTab === t.id ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {lastAssistant && (
              <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-zinc-400 tabular-nums">
                {lastAssistant.ttftMs != null && <span>TTFT {lastAssistant.ttftMs}ms</span>}
                {lastAssistant.totalMs != null && <span>{lastAssistant.totalMs}ms</span>}
                {lastAssistant.estTokens != null && <span>{formatCompact(lastAssistant.estTokens)} tok</span>}
                {lastTps != null && <span>{lastTps} tok/s</span>}
                {lastAssistant.cacheHeader && <span className="text-sky-400">Cache {lastAssistant.cacheHeader}</span>}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {onOpenInTranslator && (
              <button
                type="button"
                onClick={handleOpenInTranslator}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
              >
                <Layers className="h-3 w-3" /> Translator IR
              </button>
            )}
            {lastAssistant?.content && (
              <button
                type="button"
                onClick={() => void copyText('last-reply', lastAssistant.content, 'Copied reply')}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
              >
                {copiedId === 'last-reply' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                Copy
              </button>
            )}
            {turns.length > 0 && (
              <button
                type="button"
                disabled={loading}
                onClick={() => {
                  setTurns([]);
                  setLastRawResponse('');
                  setLastResponseMeta(null);
                }}
                aria-label="Clear chat session"
                title="Clear session"
                className="omni-press rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 hover:text-red-400 disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Viewport */}
        <div className="flex-1 overflow-y-auto p-4">
          {consoleTab === 'chat' && (
            <div className="flex h-full flex-col">
              {turns.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center py-8 text-center">
                  <h3 className="text-sm font-semibold text-zinc-100">Test live routing and streaming</h3>
                  <p className="mt-1 max-w-md text-xs text-zinc-400">
                    Send a prompt through your gateway to inspect streaming output, token limits, and failover behavior.
                  </p>

                  <div className="mt-5 grid w-full max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
                    {STARTER_PROMPTS.map((sp) => (
                      <button
                        key={sp.title}
                        type="button"
                        onClick={() => setPrompt(sp.prompt)}
                        className="omni-press rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-left transition-colors hover:border-zinc-700"
                      >
                        <div className="text-xs font-medium text-zinc-100">{sp.title}</div>
                        <div className="mt-1 line-clamp-2 text-xs text-zinc-500">{sp.prompt}</div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  {turns.map((turn) => (
                    <div
                      key={turn.id}
                      className={`flex gap-3 ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}
                    >
                      {turn.role === 'assistant' && (
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-zinc-300">
                          <Bot className="h-3.5 w-3.5" />
                        </div>
                      )}

                      <div
                        className={`max-w-[86%] rounded-xl px-4 py-3 text-xs ${
                          turn.role === 'user'
                            ? 'bg-zinc-800 text-zinc-100'
                            : 'border border-zinc-800 bg-zinc-950 text-zinc-200'
                        }`}
                      >
                        {turn.role === 'assistant' && (
                          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-zinc-500">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-zinc-300">{turn.model}</span>
                              {turn.statusCode && turn.statusCode >= 300 && (
                                <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-[10px] font-medium text-red-300">
                                  HTTP {turn.statusCode}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-2 tabular-nums">
                              {turn.ttftMs != null && <span>{turn.ttftMs}ms</span>}
                              {turn.content && !turn.streaming && (
                                <button
                                  type="button"
                                  onClick={() => void copyText(turn.id, turn.content, 'Copied message')}
                                  className="text-zinc-400 hover:text-zinc-100"
                                  title="Copy reply"
                                >
                                  {copiedId === turn.id ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {turn.images && turn.images.length > 0 && (
                          <div className="mb-2 flex flex-wrap gap-2">
                            {turn.images.map((img) => (
                              <img
                                key={img.id}
                                src={img.dataUrl}
                                alt={img.name}
                                className="h-20 w-20 rounded-lg border border-zinc-700 object-cover"
                              />
                            ))}
                          </div>
                        )}

                        {turn.content && (
                          <div className="whitespace-pre-wrap break-words text-[13px] leading-relaxed">
                            {turn.content}
                          </div>
                        )}

                        {turn.streaming && !turn.content && (
                          <div className="font-mono text-xs text-zinc-400">Waiting for first token...</div>
                        )}

                        {turn.error && (
                          <div className="mt-2 flex items-start gap-2 rounded-lg bg-red-500/12 p-2.5 font-mono text-xs text-red-300">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span className="break-words">{turn.error}</span>
                          </div>
                        )}
                      </div>

                      {turn.role === 'user' && (
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-zinc-300">
                          <User className="h-3.5 w-3.5" />
                        </div>
                      )}
                    </div>
                  ))}
                  <div ref={threadEndRef} />
                </div>
              )}
            </div>
          )}

          {(consoleTab === 'images' || consoleTab === 'embeddings' || consoleTab === 'audio') && (
            <MultimodalStudioPanel
              mode={consoleTab}
              model={model.trim() || 'auto'}
              endpointSlug={endpointSlug}
              apiKey={apiKey}
            />
          )}

          {consoleTab === 'raw' && (
            <div className="space-y-4">
              <div>
                <div className="mb-1.5 flex items-center justify-between font-mono text-xs text-zinc-400">
                  <span>POST {lastRequestUrl || surfaceMeta.pathSuffix}</span>
                  {lastRequestJson && (
                    <button
                      type="button"
                      onClick={() => void copyText('raw-req', lastRequestJson, 'Copied request JSON')}
                      className="inline-flex items-center gap-1 text-zinc-300 hover:text-zinc-100"
                    >
                      <Copy className="h-3 w-3" /> Copy request
                    </button>
                  )}
                </div>
                <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-3.5 font-mono text-xs text-sky-300">
                  {lastRequestJson || '// Send a prompt to inspect the outgoing request JSON.'}
                </pre>
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between font-mono text-xs text-zinc-400">
                  <div className="flex items-center gap-2">
                    <span>Response</span>
                    {lastResponseMeta && (
                      <span className={lastResponseMeta.status < 300 ? 'text-emerald-400' : 'text-red-400'}>
                        HTTP {lastResponseMeta.status}
                      </span>
                    )}
                    {lastResponseMeta?.cache && <span className="text-sky-400">Cache {lastResponseMeta.cache}</span>}
                  </div>
                  {lastRawResponse && (
                    <button
                      type="button"
                      onClick={() => void copyText('raw-res', lastRawResponse, 'Copied raw response')}
                      className="inline-flex items-center gap-1 text-zinc-300 hover:text-zinc-100"
                    >
                      <Copy className="h-3 w-3" /> Copy response
                    </button>
                  )}
                </div>
                <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-3.5 font-mono text-xs text-emerald-300">
                  {lastRawResponse || '// Raw SSE chunks or JSON response will appear here.'}
                </pre>
              </div>
            </div>
          )}

          {consoleTab === 'curl' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs text-zinc-400">Equivalent command for this request</span>
                <button
                  type="button"
                  onClick={() => void copyText('pg-curl', curlCommand, 'Copied cURL command')}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  {copiedId === 'pg-curl' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  {copiedId === 'pg-curl' ? 'Copied' : 'Copy cURL'}
                </button>
              </div>
              <pre className="max-h-[440px] overflow-auto whitespace-pre-wrap break-words rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-200">
                {curlCommand}
              </pre>
            </div>
          )}
        </div>

        {/* Composer (Chat / Raw / cURL modes) */}
        {(consoleTab === 'chat' || consoleTab === 'raw' || consoleTab === 'curl') && (
        <div className="border-t border-zinc-800 p-4">
          {attachedImages.length > 0 && (
            <div className="mb-2.5 flex flex-wrap gap-2">
              {attachedImages.map((img) => (
                <div key={img.id} className="relative h-14 w-14 overflow-hidden rounded-lg border border-zinc-700">
                  <img src={img.dataUrl} alt={img.name} className="h-full w-full object-cover" />
                  <button
                    type="button"
                    onClick={() => setAttachedImages((prev) => prev.filter((x) => x.id !== img.id))}
                    aria-label={`Remove ${img.name}`}
                    className="absolute top-0.5 right-0.5 rounded-full bg-black/75 p-0.5 text-zinc-200 hover:text-red-400"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <textarea
            rows={3}
            aria-label="Prompt message"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={`Message ${model || 'auto'} via ${surfaceMeta.label} (Ctrl+Enter to send)`}
            className="w-full resize-none rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs leading-relaxed text-zinc-100 outline-none placeholder:text-zinc-500 focus:border-red-500/60"
          />

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3 text-xs text-zinc-500">
              <label className="omni-press inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100">
                <ImageIcon className="h-3.5 w-3.5 text-zinc-400" />
                <span>Attach image</span>
                <input
                  type="file"
                  accept="image/*"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    void handleAttachImages(e.target.files);
                    e.target.value = '';
                  }}
                />
              </label>
              <span className="font-mono tabular-nums">~{estimateTokens(prompt)} tokens</span>
              {turns.length > 0 && !loading && (
                <button
                  type="button"
                  onClick={() => {
                    const lastUser = [...turns].reverse().find((t) => t.role === 'user');
                    if (lastUser) void handleSend(lastUser.content);
                  }}
                  className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-200"
                >
                  <RotateCcw className="h-3 w-3" /> Retry last
                </button>
              )}
            </div>

            {loading ? (
              <button
                type="button"
                onClick={handleStop}
                className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-red-500/50 bg-red-500/15 px-3.5 py-2 text-xs font-medium text-red-200 hover:bg-red-500/25"
              >
                <Square className="h-3.5 w-3.5 fill-current" /> Stop stream
              </button>
            ) : (
              <button
                type="button"
                disabled={!prompt.trim() && attachedImages.length === 0}
                onClick={() => void handleSend()}
                className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-45"
              >
                <Send className="h-3.5 w-3.5" /> Send request
              </button>
            )}
          </div>
        </div>
        )}
      </div>
    </div>
  );
}
