import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  KeyRound,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, type OverviewData, type ProviderItem } from '../lib/api';
import { getProviderMergedModels, ModelCombobox, type ComboboxOption } from './ModelCombobox';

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
  localBaseUrl?: string;
  tunnelBaseUrl?: string | null;
  tunnelPublicUrl?: string | null;
  tunnelMode?: string | null;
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
  providers,
  connections,
  onRefresh,
}: {
  endpoints: EndpointItem[];
  keys: ApiKeyItem[];
  combos: Array<{ id: string; name: string }>;
  providers: ProviderItem[];
  connections: OverviewData['connections'];
  onRefresh: () => void;
}) {
  const [slug, setSlug] = useState('coding');
  const [defaultModel, setDefaultModel] = useState(() =>
    combos[0] ? `combo/${combos[0].name}` : ''
  );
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
  const [snippetTarget, setSnippetTarget] = useState<'local' | 'tunnel'>('local');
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
      if (!next.openai && !next.anthropic && !next.responses && !next.gemini) {
        toast.error('At least one API surface must stay enabled');
        return prev;
      }
      return next;
    });
  };

  const loadSnippets = async (
    targetSlug: string,
    preferredSurfaces?: EndpointSurfaces,
    targetMode: 'local' | 'tunnel' = snippetTarget
  ) => {
    setSelectedSlug(targetSlug);
    setSnippetTarget(targetMode);
    try {
      const qs = targetMode === 'tunnel' ? '?target=tunnel' : '';
      const data = await apiFetch<SnippetsResponse>(
        `/api/admin/endpoints/${encodeURIComponent(targetSlug)}/snippets${qs}`
      );
      setSnippetsData(data);
      const s = normalizeSurfaces(preferredSurfaces ?? data.surfaces);
      if (s.anthropic && !s.openai) setSnippetTab('claudeCode');
      else if (s.openai && !s.anthropic) setSnippetTab('cursor');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load snippets');
    }
  };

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
      window.setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1800);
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
              ? `OpenAI ${cleanSlug}`
              : activePreset === 'anthropic'
                ? `Anthropic ${cleanSlug}`
                : `Endpoint ${cleanSlug}`,
          defaultModel: defaultModel.trim(),
          surfaces,
          middleware: { rtk, caveman, ponytail: 'off', systemPrefix: '' },
          continuationMode,
        }),
      });
      setSlug(cleanSlug);
      toast.success(`Saved endpoint /e/${cleanSlug}`);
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
      toast.success('API key generated (shown once)');
      onRefresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to generate key');
    } finally {
      setGeneratingKey(false);
    }
  };

  const endpointById = useMemo(() => {
    const m = new Map<string, EndpointItem>();
    for (const ep of endpoints) m.set(ep.id, ep);
    return m;
  }, [endpoints]);

  const modelOptions = useMemo<ComboboxOption[]>(() => {
    const opts: ComboboxOption[] = [];
    for (const c of combos) {
      opts.push({
        value: `combo/${c.name}`,
        label: 'Failover combo',
        group: 'Saved Combos',
        badge: 'combo',
      });
    }
    const connectedProviderIds = new Set(
      connections.filter((c) => c.enabled).map((c) => c.providerId)
    );
    const connectedProviders = providers.filter((p) => connectedProviderIds.has(p.manifest.id));
    const otherProviders = providers.filter((p) => !connectedProviderIds.has(p.manifest.id));

    for (const p of connectedProviders) {
      const merged = getProviderMergedModels(p);
      for (const m of merged) {
        opts.push({
          value: `${p.manifest.id}/${m.id}`,
          label: m.name ? `${p.manifest.name} · ${m.name}` : p.manifest.name,
          group: 'Connected Providers',
          badge: m.discovered ? 'live' : undefined,
        });
      }
    }
    for (const p of otherProviders) {
      const merged = getProviderMergedModels(p);
      for (const m of merged) {
        opts.push({
          value: `${p.manifest.id}/${m.id}`,
          label: m.name ? `${p.manifest.name} · ${m.name}` : p.manifest.name,
          group: 'Other Built-in Models',
        });
      }
    }
    return opts;
  }, [combos, providers, connections]);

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
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Column: Endpoint Builder + Active Endpoints */}
      <div className="space-y-4 lg:col-span-7">
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <h2 className="text-sm font-semibold text-zinc-100">Create custom endpoint</h2>

          {/* Protocol Presets */}
          <div className="mt-4">
            <div className="mb-1.5 text-xs font-medium text-zinc-400">API protocol</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {(
                [
                  { id: 'openai' as const, title: 'OpenAI', path: '/v1/chat/completions' },
                  { id: 'anthropic' as const, title: 'Anthropic', path: '/v1/messages' },
                  { id: 'dual' as const, title: 'Dual', path: '/v1/* (OpenAI + Claude)' },
                ] as const
              ).map((p) => {
                const selected = activePreset === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => applyPreset(p.id)}
                    className={`omni-press rounded-lg border p-3 text-left transition-colors ${
                      selected
                        ? 'border-red-500/50 bg-red-500/10 text-zinc-50'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                    }`}
                  >
                    <div className="text-xs font-semibold">{p.title}</div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">{p.path}</div>
                  </button>
                );
              })}
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs text-zinc-300">
              {(
                [
                  { key: 'openai' as const, label: 'OpenAI Chat' },
                  { key: 'anthropic' as const, label: 'Anthropic Messages' },
                  { key: 'responses' as const, label: 'OpenAI Responses' },
                  { key: 'gemini' as const, label: 'Gemini v1beta' },
                ] as const
              ).map((item) => (
                <label key={item.key} className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={surfaces[item.key]}
                    onChange={() => toggleSurface(item.key)}
                    className="accent-red-600"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Slug & Default Model */}
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="ep-slug" className="block text-xs font-medium text-zinc-400">
                Endpoint slug
              </label>
              <div className="mt-1.5 flex items-center overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 focus-within:border-red-500/60">
                <span className="border-r border-zinc-800 px-2.5 py-2 font-mono text-xs text-zinc-500">/e/</span>
                <input
                  id="ep-slug"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="coding"
                  className="w-full bg-transparent px-2.5 py-2 font-mono text-xs text-zinc-100 outline-none"
                />
              </div>
            </div>
            <div>
              <label htmlFor="ep-model" className="block text-xs font-medium text-zinc-400">
                Default model or combo
              </label>
              <ModelCombobox
                id="ep-model"
                value={defaultModel}
                onChange={setDefaultModel}
                options={modelOptions}
                placeholder="Select a combo or provider/model"
                clearable
                className="mt-1.5"
              />
            </div>
          </div>

          {/* Preview URLs */}
          <div className="mt-3 space-y-1 rounded-lg bg-zinc-950 px-3 py-2.5 font-mono text-[11px]">
            {surfaces.openai && (
              <div className="flex items-center gap-3">
                <span className="w-16 shrink-0 text-emerald-400">OpenAI</span>
                <span className="truncate text-zinc-300">{previewBase}/v1/chat/completions</span>
              </div>
            )}
            {surfaces.anthropic && (
              <div className="flex items-center gap-3">
                <span className="w-16 shrink-0 text-amber-400">Anthropic</span>
                <span className="truncate text-zinc-300">{previewBase}/v1/messages</span>
              </div>
            )}
            {surfaces.responses && (
              <div className="flex items-center gap-3">
                <span className="w-16 shrink-0 text-sky-400">Responses</span>
                <span className="truncate text-zinc-300">{previewBase}/v1/responses</span>
              </div>
            )}
          </div>

          {/* Middleware & Primary Action */}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300">
                <input type="checkbox" checked={rtk} onChange={(e) => setRtk(e.target.checked)} className="accent-red-600" />
                RTK compression
              </label>
              <select
                aria-label="Caveman mode"
                value={caveman}
                onChange={(e) => setCaveman(e.target.value as 'off' | 'lite' | 'full')}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 outline-none"
              >
                <option value="off">Caveman: Off</option>
                <option value="lite">Caveman: Lite</option>
                <option value="full">Caveman: Full</option>
              </select>
              <select
                aria-label="Failover continuation mode"
                value={continuationMode}
                onChange={(e) => setContinuationMode(e.target.value as 'off' | 'text-only' | 'full')}
                className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 outline-none"
              >
                <option value="full">L2 failover: Full</option>
                <option value="text-only">L2 failover: Text only</option>
                <option value="off">L2 failover: Off</option>
              </select>
            </div>

            <button
              type="button"
              disabled={saving}
              onClick={handleSaveEndpoint}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-4 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-60"
            >
              <Plus className="h-3.5 w-3.5" />
              {saving ? 'Saving...' : 'Save endpoint'}
            </button>
          </div>
        </section>

        {/* Active Endpoints */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">Active endpoints</h2>
            <span className="text-xs text-zinc-500">{endpoints.length} total</span>
          </div>

          <div className="divide-y divide-zinc-800">
            {endpoints.map((ep) => {
              const s = normalizeSurfaces(ep.surfaces ?? DEFAULT_SURFACES);
              const isSelected = selectedSlug === ep.slug;
              const baseUrl = ep.slug === 'default' ? `${origin}/v1` : `${origin}/e/${ep.slug}/v1`;
              const anthropicBase = ep.slug === 'default' ? origin : `${origin}/e/${ep.slug}`;
              const primaryCopyUrl = s.anthropic && !s.openai ? anthropicBase : baseUrl;

              return (
                <div
                  key={ep.id}
                  onClick={() => void loadSnippets(ep.slug, s)}
                  className={`flex cursor-pointer flex-wrap items-center justify-between gap-3 px-2 py-3 text-xs transition-colors ${
                    isSelected ? 'rounded-lg bg-red-500/8' : 'hover:bg-zinc-950/60'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-semibold text-zinc-100">
                        {ep.slug === 'default' ? '/v1' : `/e/${ep.slug}/v1`}
                      </span>
                      {ep.slug === 'default' && <span className="text-[11px] text-zinc-500">Default</span>}
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        {s.openai && <span className="rounded bg-emerald-500/12 px-1.5 py-0.5 text-emerald-300">OpenAI</span>}
                        {s.anthropic && <span className="rounded bg-amber-500/12 px-1.5 py-0.5 text-amber-300">Anthropic</span>}
                        {s.responses && <span className="rounded bg-sky-500/12 px-1.5 py-0.5 text-sky-300">Responses</span>}
                        {s.gemini && <span className="rounded bg-indigo-500/12 px-1.5 py-0.5 text-indigo-300">Gemini</span>}
                      </div>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[11px] text-zinc-500">
                      <span>
                        Model <code className="font-mono text-zinc-300">{ep.defaultModel || 'none'}</code>
                      </span>
                      <span>RTK {ep.middleware.rtk ? 'on' : 'off'}</span>
                      {ep.middleware.caveman && ep.middleware.caveman !== 'off' && (
                        <span>Caveman {ep.middleware.caveman}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      onClick={() => void copyText(`ep-${ep.id}`, primaryCopyUrl, `Copied ${primaryCopyUrl}`)}
                      className="omni-press inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
                    >
                      {copiedId === `ep-${ep.id}` ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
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
                      aria-label={`Edit ${ep.slug}`}
                      className="omni-press rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-zinc-400 hover:border-zinc-700 hover:text-zinc-100"
                    >
                      <Pencil className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadSnippets(ep.slug, s)}
                      className={`omni-press inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                        isSelected
                          ? 'border-red-500/45 bg-red-500/15 text-red-200'
                          : 'border-zinc-800 bg-zinc-950 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <Code2 className="h-3 w-3" /> Snippets
                    </button>
                    {ep.slug !== 'default' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/api/admin/endpoints/${ep.id}`, { method: 'DELETE' });
                          toast.success(`Removed /e/${ep.slug}`);
                          onRefresh();
                        }}
                        aria-label={`Delete ${ep.slug}`}
                        className="rounded-lg p-1.5 text-zinc-500 hover:text-red-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Right Column: Virtual API Keys + Setup Snippets */}
      <div className="space-y-4 lg:col-span-5">
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">Virtual API keys</h2>
            <span className="text-xs text-zinc-500">{keys.length} issued</span>
          </div>

          <div className="mt-3 space-y-2">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                aria-label="API key label"
                value={keyLabel}
                onChange={(e) => setKeyLabel(e.target.value)}
                placeholder="Key label (e.g. Claude Code)"
                className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
              <button
                type="button"
                disabled={generatingKey}
                onClick={handleGenerateKey}
                className="omni-press inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-60"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {generatingKey ? 'Creating...' : 'Generate key'}
              </button>
            </div>

            <select
              aria-label="Key endpoint scope"
              value={keyEndpointId}
              onChange={(e) => setKeyEndpointId(e.target.value)}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-300 outline-none"
            >
              <option value="">All endpoints</option>
              {endpoints.map((ep) => (
                <option key={ep.id} value={ep.id}>
                  Scoped to {ep.slug === 'default' ? '/v1' : `/e/${ep.slug}/v1`}
                </option>
              ))}
            </select>
          </div>

          {newRawKey && (
            <div className="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-emerald-300">Copy this key now (shown once)</span>
                <button
                  type="button"
                  onClick={() => void copyText('new-key', newRawKey, 'Copied API key')}
                  className="omni-press inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-xs text-emerald-200 hover:bg-emerald-500/25"
                >
                  {copiedId === 'new-key' ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  {copiedId === 'new-key' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="mt-1.5 break-all rounded bg-zinc-950 px-2.5 py-1.5 font-mono text-xs text-emerald-200 select-all">
                {newRawKey}
              </div>
            </div>
          )}

          <div className="mt-4 divide-y divide-zinc-800 border-t border-zinc-800">
            {keys.length === 0 ? (
              <p className="pt-4 text-xs text-zinc-500">
                Issue virtual keys to authenticate tools like Cursor, Codex, and Claude Code.
              </p>
            ) : (
              keys.map((k) => {
                const scopedEp = k.endpointId ? endpointById.get(k.endpointId) : null;
                return (
                  <div key={k.id} className="flex items-center justify-between gap-2 py-2.5 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-medium text-zinc-100">{k.label}</span>
                        {scopedEp && (
                          <span className="shrink-0 font-mono text-[11px] text-zinc-500">/e/{scopedEp.slug}</span>
                        )}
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
                      aria-label={`Revoke ${k.label}`}
                      className="rounded-lg p-1.5 text-zinc-500 hover:text-red-400"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* Client Setup Snippets */}
        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-zinc-100">Client setup snippets</h2>
              <div className="mt-0.5 font-mono text-xs text-zinc-500">
                {selectedSlug === 'default' ? '/v1' : `/e/${selectedSlug}/v1`}
              </div>
            </div>
            {snippetsData && (
              <div className="flex items-center gap-1.5">
                {snippetsData.tunnelBaseUrl && (
                  <div className="inline-flex rounded-lg bg-zinc-950 p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => void loadSnippets(selectedSlug, undefined, 'local')}
                      className={`rounded-md px-2 py-0.5 font-medium ${
                        snippetTarget === 'local' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      Local
                    </button>
                    <button
                      type="button"
                      onClick={() => void loadSnippets(selectedSlug, undefined, 'tunnel')}
                      className={`rounded-md px-2 py-0.5 font-medium ${
                        snippetTarget === 'tunnel' ? 'bg-emerald-500/20 text-emerald-300' : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      Tunnel HTTPS
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void copyText('snippet-code', renderedSnippet, 'Copied setup snippet')}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
                >
                  {copiedId === 'snippet-code' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  {copiedId === 'snippet-code' ? 'Copied' : 'Copy snippet'}
                </button>
              </div>
            )}
          </div>

          {snippetsData && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {selectedSurfaces.openai && (
                <button
                  type="button"
                  onClick={() =>
                    void copyText('oai-base', snippetsData.openaiBaseUrl ?? snippetsData.baseUrl, 'Copied OpenAI base URL')
                  }
                  className="omni-press inline-flex max-w-full items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-700"
                >
                  {copiedId === 'oai-base' ? <Check className="h-3 w-3 shrink-0 text-emerald-400" /> : <Copy className="h-3 w-3 shrink-0 text-zinc-500" />}
                  <span className="truncate">{snippetsData.openaiBaseUrl ?? snippetsData.baseUrl}</span>
                </button>
              )}
              {selectedSurfaces.anthropic && (
                <button
                  type="button"
                  onClick={() =>
                    void copyText(
                      'ant-base',
                      snippetsData.anthropicBaseUrl ?? snippetsData.baseUrl.replace(/\/v1$/, ''),
                      'Copied Anthropic base URL'
                    )
                  }
                  className="omni-press inline-flex max-w-full items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:border-zinc-700"
                >
                  {copiedId === 'ant-base' ? <Check className="h-3 w-3 shrink-0 text-emerald-400" /> : <Copy className="h-3 w-3 shrink-0 text-zinc-500" />}
                  <span className="truncate">
                    {snippetsData.anthropicBaseUrl ?? snippetsData.baseUrl.replace(/\/v1$/, '')}
                  </span>
                </button>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-1 rounded-lg bg-zinc-950 p-1">
            {(
              [
                { id: 'cursor' as const, label: 'Cursor', show: selectedSurfaces.openai },
                { id: 'codex' as const, label: 'Codex', show: selectedSurfaces.openai },
                { id: 'claudeCode' as const, label: 'Claude Code', show: selectedSurfaces.anthropic },
                { id: 'curl' as const, label: 'cURL OpenAI', show: selectedSurfaces.openai },
                { id: 'anthropicCurl' as const, label: 'cURL Claude', show: selectedSurfaces.anthropic },
                { id: 'workbuddy' as const, label: 'WorkBuddy', show: selectedSurfaces.openai },
              ] as const
            )
              .filter((t) => t.show)
              .map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSnippetTab(t.id)}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    snippetTab === t.id ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {t.label}
                </button>
              ))}
          </div>

          <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-zinc-950 p-3.5 font-mono text-xs leading-relaxed text-zinc-200">
            {renderedSnippet || 'Select an endpoint to view setup snippets.'}
          </pre>
        </section>
      </div>
    </div>
  );
}
