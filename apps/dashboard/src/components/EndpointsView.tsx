import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  Code2,
  Copy,
  Cpu,
  KeyRound,
  Layers,
  Pencil,
  Plus,
  Shield,
  Sparkles,
  Terminal,
  Trash2,
  Zap,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '../lib/api';

export interface EndpointSurfaces {
  openai: boolean;
  anthropic: boolean;
  responses: boolean;
  gemini: boolean;
}

export interface EndpointItem {
  id: string;
  slug: string;
  name: string;
  defaultModel: string;
  surfaces?: EndpointSurfaces;
  middleware: {
    rtk: boolean;
    caveman: 'off' | 'lite' | 'full' | string;
    ponytail: 'off' | 'lite' | 'full' | 'ultra' | string;
    systemPrefix?: string;
  };
  continuationMode?: 'off' | 'text-only' | 'full';
  enabled?: boolean;
}

export interface ApiKeyItem {
  id: string;
  label: string;
  keyPrefix: string;
  endpointId: string | null;
}

interface SnippetsResponse {
  baseUrl: string;
  openaiBaseUrl?: string;
  anthropicBaseUrl?: string;
  surfaces?: EndpointSurfaces;
  snippets: {
    claudeCode: string;
    codex: string;
    cursor: string;
    workbuddy: { filePath: string; content: string } | string;
    curl: string;
    anthropicCurl?: string;
  };
}

type ProtocolPreset = 'openai' | 'anthropic' | 'dual';
type SnippetTab = 'claudeCode' | 'codex' | 'cursor' | 'curl' | 'anthropicCurl' | 'workbuddy';

const DEFAULT_SURFACES: EndpointSurfaces = {
  openai: true,
  anthropic: true,
  responses: false,
  gemini: false,
};

function normalizeSurfaces(s?: Partial<EndpointSurfaces>): EndpointSurfaces {
  return {
    openai: s?.openai ?? true,
    anthropic: s?.anthropic ?? true,
    responses: s?.responses ?? false,
    gemini: s?.gemini ?? false,
  };
}

function detectPreset(s: EndpointSurfaces): ProtocolPreset | 'custom' {
  if (s.openai && !s.anthropic) return 'openai';
  if (!s.openai && s.anthropic) return 'anthropic';
  if (s.openai && s.anthropic) return 'dual';
  return 'custom';
}

export function EndpointsView({
  endpoints,
  keys,
  combos,
  onRefresh,
}: {
  endpoints: EndpointItem[];
  keys: ApiKeyItem[];
  combos: Array<{ id: string; name: string }>;
  onRefresh: () => void;
}) {
  const [slug, setSlug] = useState('coding');
  const [defaultModel, setDefaultModel] = useState('combo/coding-max');
  const [surfaces, setSurfaces] = useState<EndpointSurfaces>({
    openai: true,
    anthropic: true,
    responses: true,
    gemini: false,
  });
  const [rtk, setRtk] = useState(true);
  const [caveman, setCaveman] = useState<'off' | 'lite' | 'full'>('off');
  const [continuationMode, setContinuationMode] = useState<'off' | 'text-only' | 'full'>('full');
  const [saving, setSaving] = useState(false);

  const [keyLabel, setKeyLabel] = useState('My Coding Tool');
  const [keyEndpointId, setKeyEndpointId] = useState<string>('');
  const [newRawKey, setNewRawKey] = useState<string | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);

  const [selectedSlug, setSelectedSlug] = useState<string>('default');
  const [snippetsData, setSnippetsData] = useState<SnippetsResponse | null>(null);
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('cursor');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:20128';

  const activePreset = detectPreset(surfaces);

  const applyPreset = (preset: ProtocolPreset) => {
    if (preset === 'openai') {
      setSurfaces({ openai: true, anthropic: false, responses: true, gemini: false });
      if (!slug || slug === 'anthropic' || slug === 'claude') setSlug('openai-api');
    } else if (preset === 'anthropic') {
      setSurfaces({ openai: false, anthropic: true, responses: false, gemini: false });
      if (!slug || slug === 'openai-api') setSlug('claude-api');
    } else {
      setSurfaces({ openai: true, anthropic: true, responses: true, gemini: false });
      if (!slug || slug === 'openai-api' || slug === 'claude-api') setSlug('coding');
    }
  };

  const toggleSurface = (key: keyof EndpointSurfaces) => {
    setSurfaces((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Ensure at least one surface remains enabled
      if (!next.openai && !next.anthropic && !next.responses && !next.gemini) {
        toast.error('At least one API surface must stay enabled');
        return prev;
      }
      return next;
    });
  };

  const loadSnippets = async (targetSlug: string, preferredSurfaces?: EndpointSurfaces) => {
    setSelectedSlug(targetSlug);
    try {
      const data = await apiFetch<SnippetsResponse>(`/api/admin/endpoints/${encodeURIComponent(targetSlug)}/snippets`);
      setSnippetsData(data);
      const s = normalizeSurfaces(preferredSurfaces ?? data.surfaces);
      if (s.anthropic && !s.openai) {
        setSnippetTab('claudeCode');
      } else if (s.openai && !s.anthropic) {
        setSnippetTab('cursor');
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load snippets');
    }
  };

  // Auto-load snippets for the first available endpoint so the right workbench is immediately alive
  useEffect(() => {
    if (!snippetsData && endpoints.length > 0) {
      const initial = endpoints.find((e) => e.slug === selectedSlug) ?? endpoints[0]!;
      void loadSnippets(initial.slug, normalizeSurfaces(initial.surfaces));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endpoints.length]);

  const copyText = async (id: string, text: string, label = 'Copied to clipboard') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      toast.success(label);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1800);
    } catch {
      toast.error('Clipboard permission denied');
    }
  };

  const handleSaveEndpoint = async () => {
    const cleanSlug = slug
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]/g, '-');
    if (!cleanSlug) {
      toast.error('Enter a valid endpoint slug');
      return;
    }
    setSaving(true);
    try {
      await apiFetch('/api/admin/endpoints', {
        method: 'POST',
        body: JSON.stringify({
          slug: cleanSlug,
          name:
            activePreset === 'openai'
              ? `OpenAI · ${cleanSlug}`
              : activePreset === 'anthropic'
                ? `Anthropic · ${cleanSlug}`
                : `Endpoint ${cleanSlug}`,
          defaultModel: defaultModel.trim(),
          surfaces,
          middleware: { rtk, caveman, ponytail: 'off', systemPrefix: '' },
          continuationMode,
        }),
      });
      setSlug(cleanSlug);
      toast.success(
        surfaces.anthropic && !surfaces.openai
          ? `Anthropic endpoint /e/${cleanSlug}/v1/messages ready`
          : surfaces.openai && !surfaces.anthropic
            ? `OpenAI endpoint /e/${cleanSlug}/v1 ready`
            : `Universal endpoint /e/${cleanSlug}/v1 ready`
      );
      onRefresh();
      await loadSnippets(cleanSlug, surfaces);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to save endpoint');
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateKey = async () => {
    if (!keyLabel.trim()) {
      toast.error('Enter a key label');
      return;
    }
    setGeneratingKey(true);
    try {
      const res = await apiFetch<{ rawKey: string }>('/api/admin/keys', {
        method: 'POST',
        body: JSON.stringify({
          label: keyLabel.trim(),
          endpointId: keyEndpointId || null,
        }),
      });
      setNewRawKey(res.rawKey);
      toast.success('API key generated — copy now (shown once)');
      onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to generate key');
    } finally {
      setGeneratingKey(false);
    }
  };

  const stats = useMemo(() => {
    let openaiCount = 0;
    let anthropicCount = 0;
    for (const ep of endpoints) {
      const s = normalizeSurfaces(ep.surfaces ?? DEFAULT_SURFACES);
      if (s.openai) openaiCount += 1;
      if (s.anthropic) anthropicCount += 1;
    }
    return { openaiCount, anthropicCount };
  }, [endpoints]);

  const endpointById = useMemo(() => {
    const m = new Map<string, EndpointItem>();
    for (const ep of endpoints) m.set(ep.id, ep);
    return m;
  }, [endpoints]);

  const previewCleanSlug = slug.trim().toLowerCase().replace(/[^a-z0-9-_]/g, '-') || 'coding';
  const previewBase = previewCleanSlug === 'default' ? origin : `${origin}/e/${previewCleanSlug}`;

  const renderedSnippet = useMemo(() => {
    if (!snippetsData) return '';
    const replaceKey = (str: string) => (newRawKey ? str.replaceAll('<YOUR_OMNI_API_KEY>', newRawKey) : str);
    const sn = snippetsData.snippets;
    if (snippetTab === 'workbuddy') {
      const wb = sn.workbuddy;
      const text = typeof wb === 'string' ? wb : `// ${wb.filePath}\n${wb.content}`;
      return replaceKey(text);
    }
    if (snippetTab === 'anthropicCurl') {
      const fallback = `curl ${snippetsData.anthropicBaseUrl ?? snippetsData.baseUrl.replace(/\/v1$/, '')}/v1/messages \\\n  -H "x-api-key: <YOUR_OMNI_API_KEY>" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"combo/coding-max","max_tokens":1024,"messages":[{"role":"user","content":"Hello"}],"stream":true}'`;
      return replaceKey(sn.anthropicCurl ?? fallback);
    }
    return replaceKey(sn[snippetTab] ?? '');
  }, [snippetsData, snippetTab, newRawKey]);

  const selectedEndpointObj = endpoints.find((e) => e.slug === selectedSlug);
  const selectedSurfaces = normalizeSurfaces(selectedEndpointObj?.surfaces ?? snippetsData?.surfaces);

  return (
    <div className="space-y-5">
      {/* Row 1: Glass KPI Summary Strip (matches Overview aesthetic) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {[
          {
            title: 'Active Endpoints',
            value: String(endpoints.length),
            sub: `${Math.max(0, endpoints.length - 1)} custom · 1 default gateway`,
            accent: '#ef4444',
            icon: Cpu,
            valueClass: 'text-zinc-100',
          },
          {
            title: 'Protocol Surfaces',
            value: `${stats.openaiCount} OAI · ${stats.anthropicCount} Claude`,
            sub: 'OpenAI Chat, Responses & Anthropic Messages',
            accent: '#10b981',
            icon: Layers,
            valueClass: 'text-emerald-400',
          },
          {
            title: 'Virtual API Keys',
            value: String(keys.length),
            sub: 'Scoped bearer tokens · AES-256-GCM secured',
            accent: '#f59e0b',
            icon: KeyRound,
            valueClass: 'text-amber-300',
          },
        ].map((card, i) => {
          const Icon = card.icon;
          return (
            <motion.div
              key={card.title}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.28, delay: i * 0.05, ease: [0.23, 1, 0.32, 1] }}
              whileHover={{ y: -2 }}
              className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/80 to-zinc-950/95 p-4 shadow-[0_12px_36px_-16px_rgba(0,0,0,0.75)]"
            >
              <div
                className="pointer-events-none absolute inset-x-0 top-0 h-[2px]"
                style={{ background: `linear-gradient(90deg, transparent, ${card.accent}, transparent)` }}
              />
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">{card.title}</div>
                  <div className={`mt-1.5 text-xl font-bold tracking-tight tabular-nums ${card.valueClass}`}>
                    {card.value}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-500">{card.sub}</div>
                </div>
                <div
                  className="flex h-9 w-9 items-center justify-center rounded-xl border"
                  style={{
                    backgroundColor: `${card.accent}18`,
                    borderColor: `${card.accent}40`,
                    color: card.accent,
                  }}
                >
                  <Icon className="h-4 w-4" />
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Row 2: Main 12-Col Command Layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* LEFT COLUMN (7 cols): Endpoint Studio + Active Endpoints */}
        <div className="space-y-5 lg:col-span-7">
          {/* Create / Configure Custom Endpoint Card */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, ease: [0.23, 1, 0.32, 1] }}
            className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/80 to-zinc-950/95 p-5 shadow-[0_14px_40px_-14px_rgba(0,0,0,0.8)]"
          >
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-red-500/80 to-transparent" />

            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  <Sparkles className="h-3.5 w-3.5 text-red-400" />
                  Create Custom Endpoint
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Choose an <strong className="text-emerald-300">OpenAI</strong>,{' '}
                  <strong className="text-amber-300">Anthropic</strong>, or{' '}
                  <strong className="text-red-300">Dual</strong> API endpoint with custom routing & token savers.
                </p>
              </div>
            </div>

            {/* Protocol Base Selector Cards (OpenAI / Anthropic / Dual) */}
            <div className="mt-4">
              <div className="mb-2 text-[11px] font-medium text-zinc-400">Endpoint API Base</div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                {(
                  [
                    {
                      id: 'openai' as const,
                      title: 'OpenAI',
                      path: '/v1/chat/completions',
                      hint: 'Cursor · Codex · OpenAI SDK',
                      color: '#10b981',
                      badge: 'OAI',
                    },
                    {
                      id: 'anthropic' as const,
                      title: 'Anthropic',
                      path: '/v1/messages',
                      hint: 'Claude Code · Anthropic SDK',
                      color: '#f59e0b',
                      badge: 'CLAUDE',
                    },
                    {
                      id: 'dual' as const,
                      title: 'Dual (Both)',
                      path: '/v1/* (OAI + Claude)',
                      hint: 'Universal for any AI client',
                      color: '#ef4444',
                      badge: 'DUAL',
                    },
                  ] as const
                ).map((p) => {
                  const selected = activePreset === p.id;
                  return (
                    <motion.button
                      key={p.id}
                      type="button"
                      whileHover={{ y: -2 }}
                      whileTap={{ scale: 0.97 }}
                      onClick={() => applyPreset(p.id)}
                      style={
                        selected
                          ? {
                              borderColor: `${p.color}88`,
                              background: `linear-gradient(135deg, ${p.color}22, ${p.color}0a)`,
                              boxShadow: `0 8px 24px -10px ${p.color}70, inset 0 1px 0 ${p.color}40`,
                            }
                          : undefined
                      }
                      className={`group relative overflow-hidden rounded-xl border p-3 text-left transition-all duration-200 ${
                        selected
                          ? 'text-zinc-50'
                          : 'border-zinc-800/90 bg-zinc-950/70 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="min-w-0 truncate text-xs font-semibold">{p.title}</span>
                        <span
                          className="shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-[9px] font-bold"
                          style={{
                            borderColor: selected ? p.color : 'rgba(63,63,70,0.7)',
                            backgroundColor: selected ? p.color : 'rgba(39,39,42,0.7)',
                            color: selected ? '#ffffff' : '#a1a1aa',
                          }}
                        >
                          {p.badge}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[10px] text-zinc-400">{p.path}</div>
                      <div className="mt-0.5 truncate text-[10px] text-zinc-500">{p.hint}</div>
                    </motion.button>
                  );
                })}
              </div>

              {/* Fine-Grained Surface Toggle Pills */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[10px] font-medium uppercase tracking-wider text-zinc-500">Surfaces:</span>
                {(
                  [
                    { key: 'openai' as const, label: 'OpenAI Chat', activeCls: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300' },
                    { key: 'anthropic' as const, label: 'Anthropic Messages', activeCls: 'border-amber-500/50 bg-amber-500/15 text-amber-300' },
                    { key: 'responses' as const, label: 'OpenAI Responses', activeCls: 'border-sky-500/50 bg-sky-500/15 text-sky-300' },
                    { key: 'gemini' as const, label: 'Gemini v1beta', activeCls: 'border-indigo-500/50 bg-indigo-500/15 text-indigo-300' },
                  ] as const
                ).map((item) => {
                  const on = surfaces[item.key];
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => toggleSurface(item.key)}
                      className={`omni-press inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium transition-all duration-200 ${
                        on
                          ? item.activeCls
                          : 'border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:border-zinc-700 hover:text-zinc-300'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full transition-colors ${
                          on ? 'bg-current' : 'bg-zinc-600'
                        }`}
                      />
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Slug + Default Route Inputs */}
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="text-[11px] font-medium text-zinc-400">Endpoint Slug</label>
                <div className="mt-1 flex items-center overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950/90 focus-within:border-red-500/60">
                  <span className="border-r border-zinc-800 bg-zinc-900/70 px-2.5 py-2 font-mono text-[11px] text-zinc-500">
                    /e/
                  </span>
                  <input
                    value={slug}
                    onChange={(e) => setSlug(e.target.value)}
                    placeholder="coding"
                    className="w-full bg-transparent px-2.5 py-2 font-mono text-xs text-zinc-100 outline-none"
                  />
                </div>
              </div>
              <div>
                <label className="text-[11px] font-medium text-zinc-400">Default Model / Combo</label>
                <input
                  list="omni-endpoint-combos"
                  value={defaultModel}
                  onChange={(e) => setDefaultModel(e.target.value)}
                  placeholder="combo/coding-max"
                  className="mt-1 w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-3 py-2 font-mono text-xs text-zinc-100 outline-none transition-colors focus:border-red-500/60"
                />
                <datalist id="omni-endpoint-combos">
                  {combos.map((c) => (
                    <option key={c.id} value={`combo/${c.name}`} />
                  ))}
                </datalist>
              </div>
            </div>

            {/* Live Generated Endpoint URL Preview */}
            <div className="mt-3 rounded-xl border border-zinc-800/80 bg-zinc-950/80 px-3 py-2.5 font-mono text-[11px]">
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Live Endpoint URLs
              </div>
              <div className="space-y-1">
                <AnimatePresence initial={false}>
                  {surfaces.openai && (
                    <motion.div
                      key="prev-oai"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="flex items-center gap-2 overflow-hidden"
                    >
                      <span className="w-16 shrink-0 text-[10px] font-semibold text-emerald-400">OpenAI</span>
                      <span className="truncate text-zinc-300">{previewBase}/v1/chat/completions</span>
                    </motion.div>
                  )}
                  {surfaces.anthropic && (
                    <motion.div
                      key="prev-ant"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="flex items-center gap-2 overflow-hidden"
                    >
                      <span className="w-16 shrink-0 text-[10px] font-semibold text-amber-400">Anthropic</span>
                      <span className="truncate text-zinc-300">{previewBase}/v1/messages</span>
                    </motion.div>
                  )}
                  {surfaces.responses && (
                    <motion.div
                      key="prev-resp"
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="flex items-center gap-2 overflow-hidden"
                    >
                      <span className="w-16 shrink-0 text-[10px] font-semibold text-sky-400">Responses</span>
                      <span className="truncate text-zinc-300">{previewBase}/v1/responses</span>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>

            {/* Token Savers & Resilience Controls + Save Button */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800/70 pt-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRtk((v) => !v)}
                  className={`omni-press inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition-colors ${
                    rtk
                      ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-300'
                      : 'border-zinc-800 bg-zinc-950 text-zinc-500'
                  }`}
                >
                  <Zap className="h-3 w-3" />
                  RTK: {rtk ? 'ON' : 'OFF'}
                </button>
                <select
                  value={caveman}
                  onChange={(e) => setCaveman(e.target.value as 'off' | 'lite' | 'full')}
                  title="Caveman terse-output saver"
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 outline-none"
                >
                  <option value="off">Caveman: Off</option>
                  <option value="lite">Caveman: Lite</option>
                  <option value="full">Caveman: Full</option>
                </select>
                <select
                  value={continuationMode}
                  onChange={(e) => setContinuationMode(e.target.value as 'off' | 'text-only' | 'full')}
                  title="Mid-stream L2 continuation mode"
                  className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 outline-none"
                >
                  <option value="full">L2 Failover: Full</option>
                  <option value="text-only">L2 Failover: Text Only</option>
                  <option value="off">L2 Failover: Off</option>
                </select>
              </div>

              <motion.button
                type="button"
                disabled={saving}
                whileHover={{ y: -1, scale: 1.02 }}
                whileTap={{ scale: 0.96 }}
                onClick={handleSaveEndpoint}
                className="group/btn relative inline-flex items-center gap-1.5 overflow-hidden rounded-xl bg-gradient-to-r from-red-600 to-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-[0_8px_24px_-8px_rgba(239,68,68,0.75)] transition-all hover:brightness-110 disabled:opacity-60"
              >
                <span className="connect-btn-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2" />
                <Plus className="relative z-10 h-3.5 w-3.5 transition-transform duration-300 group-hover/btn:rotate-90" />
                <span className="relative z-10">{saving ? 'Saving...' : 'Save Endpoint'}</span>
              </motion.button>
            </div>
          </motion.div>

          {/* Configured Endpoints Deck */}
          <div className="rounded-2xl border border-zinc-800/90 bg-zinc-900/50 p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-1.5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                Active Endpoints ({endpoints.length})
              </h3>
              <span className="font-mono text-[11px] text-zinc-500">Click an endpoint to inspect client snippets</span>
            </div>

            <div className="space-y-2.5">
              <AnimatePresence initial={false}>
                {endpoints.map((ep, idx) => {
                  const s = normalizeSurfaces(ep.surfaces ?? DEFAULT_SURFACES);
                  const isSelected = selectedSlug === ep.slug;
                  const baseUrl = ep.slug === 'default' ? `${origin}/v1` : `${origin}/e/${ep.slug}/v1`;
                  const anthropicBase = ep.slug === 'default' ? origin : `${origin}/e/${ep.slug}`;
                  const primaryCopyUrl = s.anthropic && !s.openai ? anthropicBase : baseUrl;

                  return (
                    <motion.div
                      layout
                      key={ep.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, scale: 0.97 }}
                      transition={{ duration: 0.22, delay: idx * 0.03 }}
                      onClick={() => void loadSnippets(ep.slug, s)}
                      className={`group relative cursor-pointer overflow-hidden rounded-xl border p-3.5 text-xs transition-all duration-200 ${
                        isSelected
                          ? 'border-red-500/55 bg-gradient-to-r from-red-500/12 via-zinc-950/90 to-zinc-950/90 shadow-[0_0_24px_-10px_rgba(239,68,68,0.5)]'
                          : 'border-zinc-800/90 bg-zinc-950/75 hover:border-zinc-700 hover:bg-zinc-950'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                isSelected
                                  ? 'bg-red-400 shadow-[0_0_10px_rgba(248,113,113,0.9)]'
                                  : 'bg-emerald-400/80'
                              }`}
                            />
                            <span className="font-mono text-[13px] font-semibold text-zinc-100">
                              {ep.slug === 'default' ? '/v1 (default)' : `/e/${ep.slug}/v1`}
                            </span>
                            <div className="flex flex-wrap items-center gap-1">
                              {s.openai && (
                                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.2 font-mono text-[9.5px] font-semibold text-emerald-300">
                                  OpenAI
                                </span>
                              )}
                              {s.anthropic && (
                                <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.2 font-mono text-[9.5px] font-semibold text-amber-300">
                                  Anthropic
                                </span>
                              )}
                              {s.responses && (
                                <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2 py-0.2 font-mono text-[9.5px] font-semibold text-sky-300">
                                  Responses
                                </span>
                              )}
                              {s.gemini && (
                                <span className="rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.2 font-mono text-[9.5px] font-semibold text-indigo-300">
                                  Gemini
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-zinc-500">
                            <span>
                              default: <span className="text-zinc-300">{ep.defaultModel || 'none'}</span>
                            </span>
                            <span>·</span>
                            <span>
                              RTK:{' '}
                              <span className={ep.middleware.rtk ? 'text-emerald-400' : 'text-zinc-500'}>
                                {ep.middleware.rtk ? 'ON' : 'OFF'}
                              </span>
                            </span>
                            {ep.middleware.caveman && ep.middleware.caveman !== 'off' && (
                              <>
                                <span>·</span>
                                <span className="text-amber-300">Caveman: {ep.middleware.caveman}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div
                          className="flex shrink-0 items-center gap-1.5"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() => void copyText(`ep-${ep.id}`, primaryCopyUrl, `Copied ${primaryCopyUrl}`)}
                            title={`Copy ${primaryCopyUrl}`}
                            className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/80 px-2 py-1 text-[11px] text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                          >
                            {copiedId === `ep-${ep.id}` ? (
                              <Check className="h-3 w-3 text-emerald-400" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            URL
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSlug(ep.slug);
                              setDefaultModel(ep.defaultModel || '');
                              setSurfaces(s);
                              setRtk(Boolean(ep.middleware.rtk));
                              setCaveman((ep.middleware.caveman as 'off' | 'lite' | 'full') || 'off');
                              setContinuationMode(ep.continuationMode ?? 'full');
                              toast.success(`Loaded "${ep.slug}" into editor`);
                            }}
                            title="Edit endpoint in builder"
                            className="omni-press rounded-lg border border-zinc-800 bg-zinc-900/80 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void loadSnippets(ep.slug, s)}
                            className={`omni-press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                              isSelected
                                ? 'border-red-500/50 bg-red-500/20 text-red-200'
                                : 'border-zinc-700/80 bg-zinc-800/80 text-zinc-200 hover:border-zinc-600'
                            }`}
                          >
                            <Code2 className="h-3 w-3" />
                            Snippets
                          </button>
                          {ep.slug !== 'default' && (
                            <button
                              type="button"
                              onClick={async () => {
                                await apiFetch(`/api/admin/endpoints/${ep.id}`, { method: 'DELETE' });
                                toast.success(`Removed /e/${ep.slug}`);
                                onRefresh();
                              }}
                              title="Delete custom endpoint"
                              className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:text-red-400"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </motion.div>
                  );
                })}
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols): Virtual API Keys + Tabbed Setup Snippets */}
        <div className="space-y-5 lg:col-span-5">
          {/* Virtual API Keys Card */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.06, ease: [0.23, 1, 0.32, 1] }}
            className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/80 to-zinc-950/95 p-5 shadow-[0_14px_40px_-14px_rgba(0,0,0,0.8)]"
          >
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-amber-400/75 to-transparent" />

            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                  Virtual API Keys
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  Issue keys for Cursor, Claude Code, Codex, or scoped to one endpoint.
                </p>
              </div>
            </div>

            <div className="mt-3.5 space-y-2">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  value={keyLabel}
                  onChange={(e) => setKeyLabel(e.target.value)}
                  placeholder="Key label (e.g. Claude Code)"
                  className="min-w-0 flex-1 rounded-xl border border-zinc-800 bg-zinc-950/90 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                />
                <motion.button
                  type="button"
                  disabled={generatingKey}
                  whileHover={{ y: -1, scale: 1.02 }}
                  whileTap={{ scale: 0.96 }}
                  onClick={handleGenerateKey}
                  className="group/btn relative inline-flex shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-xl bg-gradient-to-r from-red-600 to-rose-600 px-3.5 py-2 text-xs font-semibold text-white shadow-[0_8px_22px_-8px_rgba(239,68,68,0.7)] hover:brightness-110 disabled:opacity-60"
                >
                  <span className="connect-btn-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2" />
                  <KeyRound className="relative z-10 h-3.5 w-3.5" />
                  <span className="relative z-10">{generatingKey ? 'Creating...' : 'Generate Key'}</span>
                </motion.button>
              </div>

              <div className="flex items-center gap-2">
                <Shield className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                <select
                  value={keyEndpointId}
                  onChange={(e) => setKeyEndpointId(e.target.value)}
                  className="w-full rounded-xl border border-zinc-800 bg-zinc-950/90 px-2.5 py-1.5 font-mono text-[11px] text-zinc-300 outline-none"
                >
                  <option value="">Scope: All Endpoints (Global)</option>
                  {endpoints.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      Scope: {ep.slug === 'default' ? '/v1 (default)' : `/e/${ep.slug}/v1`}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Newly Generated Key Reveal */}
            <AnimatePresence>
              {newRawKey && (
                <motion.div
                  initial={{ opacity: 0, y: -6, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -6 }}
                  className="mt-3 rounded-xl border border-emerald-400/50 bg-emerald-500/12 p-3 shadow-[0_0_24px_-8px_rgba(52,211,153,0.45)]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-emerald-300">
                      New Key Ready (shown once · auto-filled in snippets)
                    </span>
                    <button
                      type="button"
                      onClick={() => void copyText('new-key', newRawKey, 'Copied API key')}
                      className="omni-press inline-flex items-center gap-1 rounded-lg border border-emerald-400/45 bg-emerald-500/20 px-2 py-0.5 text-[11px] font-medium text-emerald-100 hover:bg-emerald-500/30"
                    >
                      {copiedId === 'new-key' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                      {copiedId === 'new-key' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <div className="mt-1.5 break-all rounded-lg bg-zinc-950/75 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-emerald-200 select-all">
                    {newRawKey}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Issued Keys List */}
            <div className="mt-3.5 space-y-1.5">
              {keys.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 py-5 text-center text-xs text-zinc-500">
                  No API keys issued yet. Generate one above to authenticate your tools.
                </div>
              ) : (
                <AnimatePresence initial={false}>
                  {keys.map((k) => {
                    const scopedEp = k.endpointId ? endpointById.get(k.endpointId) : null;
                    return (
                      <motion.div
                        layout
                        key={k.id}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, x: 12 }}
                        className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800/90 bg-zinc-950/75 px-3 py-2 text-xs transition-colors hover:border-zinc-700"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-medium text-zinc-100">{k.label}</span>
                            <span className="shrink-0 rounded-full border border-zinc-800 bg-zinc-900 px-2 py-0.2 font-mono text-[9.5px] text-zinc-400">
                              {scopedEp ? `/e/${scopedEp.slug}` : 'global'}
                            </span>
                          </div>
                          <code className="font-mono text-[11px] text-zinc-500">{k.keyPrefix}••••••••</code>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/admin/keys/${k.id}`, { method: 'DELETE' });
                            toast.success(`Revoked "${k.label}"`);
                            onRefresh();
                          }}
                          title="Revoke API key"
                          className="rounded-lg p-1.5 text-zinc-500 transition-colors hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              )}
            </div>
          </motion.div>

          {/* Interactive Tool Setup Snippets Workbench */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.3, delay: 0.1, ease: [0.23, 1, 0.32, 1] }}
            className="relative overflow-hidden rounded-2xl border border-zinc-800/90 bg-gradient-to-b from-zinc-900/80 to-zinc-950/95 p-5 shadow-[0_14px_40px_-14px_rgba(0,0,0,0.8)]"
          >
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[2px] bg-gradient-to-r from-transparent via-emerald-400/75 to-transparent" />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                  Client Setup Snippets
                </h3>
                <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                  Target:{' '}
                  <span className="text-zinc-200">
                    {selectedSlug === 'default' ? '/v1 (default)' : `/e/${selectedSlug}/v1`}
                  </span>
                </p>
              </div>
              {snippetsData && (
                <button
                  type="button"
                  onClick={() => void copyText('snippet-code', renderedSnippet, 'Copied setup snippet')}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700/80 bg-zinc-800/90 px-2.5 py-1 text-[11px] font-medium text-zinc-100 hover:border-emerald-400/50 hover:text-emerald-200"
                >
                  {copiedId === 'snippet-code' ? (
                    <>
                      <Check className="h-3 w-3 text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" />
                      Copy Snippet
                    </>
                  )}
                </button>
              )}
            </div>

            {/* Quick Base URL Copy Chips (OpenAI & Anthropic) */}
            {snippetsData && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {selectedSurfaces.openai && (
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'oai-base',
                        snippetsData.openaiBaseUrl ?? snippetsData.baseUrl,
                        'Copied OpenAI Base URL'
                      )
                    }
                    className="omni-press inline-flex max-w-full items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[10.5px] text-emerald-300 hover:border-emerald-400/60"
                  >
                    {copiedId === 'oai-base' ? <Check className="h-3 w-3 shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
                    <span className="truncate">OpenAI Base: {snippetsData.openaiBaseUrl ?? snippetsData.baseUrl}</span>
                  </button>
                )}
                {selectedSurfaces.anthropic && (
                  <button
                    type="button"
                    onClick={() =>
                      void copyText(
                        'ant-base',
                        snippetsData.anthropicBaseUrl ?? snippetsData.baseUrl.replace(/\/v1$/, ''),
                        'Copied Anthropic Base URL'
                      )
                    }
                    className="omni-press inline-flex max-w-full items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 font-mono text-[10.5px] text-amber-300 hover:border-amber-400/60"
                  >
                    {copiedId === 'ant-base' ? <Check className="h-3 w-3 shrink-0" /> : <Copy className="h-3 w-3 shrink-0" />}
                    <span className="truncate">
                      Anthropic Base: {snippetsData.anthropicBaseUrl ?? snippetsData.baseUrl.replace(/\/v1$/, '')}
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* Animated Snippet Tabs */}
            <div className="mt-3 flex flex-wrap gap-1 rounded-xl border border-zinc-800/90 bg-zinc-950/80 p-1">
              {(
                [
                  { id: 'cursor' as const, label: 'Cursor (OAI)', show: selectedSurfaces.openai },
                  { id: 'codex' as const, label: 'Codex', show: selectedSurfaces.openai },
                  { id: 'claudeCode' as const, label: 'Claude Code', show: selectedSurfaces.anthropic },
                  { id: 'curl' as const, label: 'cURL OAI', show: selectedSurfaces.openai },
                  { id: 'anthropicCurl' as const, label: 'cURL Claude', show: selectedSurfaces.anthropic },
                  { id: 'workbuddy' as const, label: 'WorkBuddy', show: selectedSurfaces.openai },
                ] as const
              )
                .filter((t) => t.show)
                .map((t) => {
                  const active = snippetTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSnippetTab(t.id)}
                      className={`relative rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        active ? 'text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {active && (
                        <motion.span
                          layoutId="omni-snippet-tab-pill"
                          transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                          className="absolute inset-0 rounded-lg border border-red-500/45 bg-red-500/20"
                        />
                      )}
                      <span className="relative z-10">{t.label}</span>
                    </button>
                  );
                })}
            </div>

            {/* Code Preview Block */}
            <div className="mt-3">
              <AnimatePresence mode="wait">
                <motion.pre
                  key={`${selectedSlug}-${snippetTab}`}
                  initial={{ opacity: 0, y: 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16 }}
                  className="max-h-64 overflow-auto rounded-xl border border-zinc-800/90 bg-zinc-950/95 p-3.5 font-mono text-[11px] leading-relaxed text-zinc-200"
                >
                  {renderedSnippet || 'Select an endpoint on the left to view copy-ready client setup snippets.'}
                </motion.pre>
              </AnimatePresence>
            </div>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
