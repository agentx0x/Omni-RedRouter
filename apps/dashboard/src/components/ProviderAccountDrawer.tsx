import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ExternalLink, Plus, Search, Trash2, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, apiFetch, type OverviewData, type ProviderDeleteImpact, type ProviderItem } from '../lib/api';
import { ConnectedAccountCard } from './ConnectedAccountCard';
import { ProviderEmblem } from './ProviderEmblem';
import { classifyConnection, resolveProviderWebsite, resolveVibrantColor } from './ProviderCard';
import { ProviderModelsPanel } from './ProviderModelsPanel';
import { ProviderRateLimitsPanel } from './ProviderRateLimitsPanel';

type ConnectionItem = OverviewData['connections'][number];

export type ProviderDrawerTab = 'accounts' | 'models' | 'limits';

export function ProviderAccountDrawer({
  provider,
  providerIndex,
  connections,
  initialShowAdd = false,
  activeTab,
  onTabChange,
  onClose,
  onRefresh,
  onAccountEvent,
}: {
  provider: ProviderItem;
  providerIndex: number;
  connections: ConnectionItem[];
  initialShowAdd?: boolean;
  activeTab: ProviderDrawerTab;
  onTabChange: (tab: ProviderDrawerTab) => void;
  onClose: () => void;
  onRefresh: () => void;
  onAccountEvent?: (providerId: string, tone: 'emerald' | 'orange') => void;
}) {
  const [showAddForm, setShowAddForm] = useState(initialShowAdd || connections.length === 0);
  const [label, setLabel] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [drawerSearch, setDrawerSearch] = useState('');
  const [testAllTick, setTestAllTick] = useState(0);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removeImpact, setRemoveImpact] = useState<ProviderDeleteImpact | null>(null);
  const [removingProvider, setRemovingProvider] = useState(false);

  const isCustomProvider = provider.source !== 'builtin';

  useEffect(() => {
    const defaults: Record<string, string> = {};
    for (const f of provider.manifest.authFields) {
      if (f.default != null) defaults[f.name] = String(f.default);
    }
    setFields(defaults);
    setLabel(`${provider.manifest.name} #${connections.length + 1}`);
  }, [provider.manifest.id, provider.manifest.name, provider.manifest.authFields, connections.length]);

  useEffect(() => {
    setShowAddForm(initialShowAdd || connections.length === 0);
    setConfirmRemove(false);
    setRemoveImpact(null);
  }, [provider.manifest.id, initialShowAdd, connections.length]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    const handleRemoveProvider = async (cascade = false) => {
    if (removingProvider) return;
    setRemovingProvider(true);
    try {
      const qs = cascade ? '?cascade=1' : '';
      const res = await apiFetch<{ ok: boolean; action: 'deleted' | 'hidden'; deletedConnections: number }>(
        `/api/admin/providers/${encodeURIComponent(provider.manifest.id)}${qs}`,
        { method: 'DELETE' }
      );
      if (res.action === 'deleted') {
        toast.success(`Deleted ${provider.manifest.name}`);
      } else {
        toast.success(`Removed ${provider.manifest.name} from catalog`);
      }
      onRefresh();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.impact) {
        setRemoveImpact(err.impact);
        setConfirmRemove(true);
      } else {
        toast.error(err instanceof Error ? err.message : 'Failed to remove provider');
      }
    } finally {
      setRemovingProvider(false);
    }
  };

  return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const sortedConnections = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase();
    return [...connections]
      .filter((c) => !q || c.label.toLowerCase().includes(q) || c.status.toLowerCase().includes(q))
      .sort((a, b) => a.priority - b.priority || a.label.localeCompare(b.label));
  }, [connections, drawerSearch]);

  const degradedCount = useMemo(
    () => connections.filter((c) => classifyConnection(c) === 'degraded').length,
    [connections]
  );

  const accountsSignature = useMemo(
    () => connections.map((c) => `${c.id}:${c.enabled ? 1 : 0}:${c.priority}`).join(','),
    [connections]
  );

  const accent = resolveVibrantColor(provider, providerIndex);
  const website = resolveProviderWebsite(provider);
  const modelCount = provider.discoveredModelsCount ?? provider.staticModels.length;
  const modelIssuesCount = provider.modelIssuesCount ?? 0;
  const queuedOnProvider = useMemo(
    () => connections.reduce((sum, c) => sum + (c.queuedCount ?? 0), 0),
    [connections]
  );

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      await apiFetch('/api/admin/connections', {
        method: 'POST',
        body: JSON.stringify({
          providerId: provider.manifest.id,
          label: label.trim() || `${provider.manifest.name} #${connections.length + 1}`,
          credential: fields,
        }),
      });
      toast.success(`Added ${provider.manifest.name} account`);
      onAccountEvent?.(provider.manifest.id, 'emerald');
      setShowAddForm(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save account');
    } finally {
      setSaving(false);
    }
  };

  const handleRemoveProvider = async (cascade = false) => {
    if (removingProvider) return;
    setRemovingProvider(true);
    try {
      const qs = cascade ? '?cascade=1' : '';
      const res = await apiFetch<{ ok: boolean; action: 'deleted' | 'hidden'; deletedConnections: number }>(
        `/api/admin/providers/${encodeURIComponent(provider.manifest.id)}${qs}`,
        { method: 'DELETE' }
      );
      if (res.action === 'deleted') {
        toast.success(`Deleted ${provider.manifest.name}`);
      } else {
        toast.success(`Removed ${provider.manifest.name} from catalog`);
      }
      onRefresh();
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.impact) {
        setRemoveImpact(err.impact);
        setConfirmRemove(true);
      } else {
        toast.error(err instanceof Error ? err.message : 'Failed to remove provider');
      }
    } finally {
      setRemovingProvider(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.18 }}
        onClick={onClose}
        className="fixed inset-0 bg-black/60"
      />

      <motion.aside
        role="dialog"
        aria-modal="true"
        aria-label={`Manage ${provider.manifest.name}`}
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ duration: 0.24, ease: [0.23, 1, 0.32, 1] }}
        className="relative z-10 flex h-full w-full max-w-lg flex-col border-l border-zinc-800 bg-zinc-950"
      >
        {/* Header */}
        <div className="border-b border-zinc-800 px-5 pt-4 pb-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <ProviderEmblem providerId={provider.manifest.id} accent={accent} hovered />
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-base font-semibold tracking-tight text-zinc-100">
                    {provider.manifest.name}
                  </h2>
                  {degradedCount > 0 && (
                    <span className="shrink-0 rounded-md border border-orange-500/40 bg-orange-500/10 px-1.5 py-0.5 font-mono text-[11px] text-orange-300 tabular-nums">
                      {degradedCount} degraded
                    </span>
                  )}
                  {modelIssuesCount > 0 && (
                    <span className="shrink-0 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[11px] text-amber-300 tabular-nums">
                      {modelIssuesCount} model {modelIssuesCount === 1 ? 'issue' : 'issues'}
                    </span>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                  <span className="font-mono text-[11px] text-zinc-500">{provider.manifest.id}</span>
                  <span className="capitalize text-zinc-500">{provider.manifest.tier}</span>
                  {website && (
                    <a
                      href={website.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-zinc-300 transition-colors hover:text-red-400"
                    >
                      <span>{website.host}</span>
                      <ExternalLink className="h-3 w-3 text-zinc-500" />
                    </a>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close drawer"
              className="rounded-lg p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Drawer Tabs */}
          <div role="tablist" aria-label="Provider sections" className="mt-4 flex items-center gap-5">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'accounts'}
              onClick={() => onTabChange('accounts')}
              className={`relative pb-2.5 text-xs transition-colors ${
                activeTab === 'accounts' ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <span>Accounts</span>
                <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{connections.length}</span>
              </span>
              {activeTab === 'accounts' && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-red-500" />}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'models'}
              onClick={() => onTabChange('models')}
              className={`relative pb-2.5 text-xs transition-colors ${
                activeTab === 'models' ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <span>Models</span>
                <span className="font-mono text-[11px] text-zinc-500 tabular-nums">{modelCount}</span>
                {modelIssuesCount > 0 && (
                  <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[10px] text-amber-300 tabular-nums">
                    {modelIssuesCount}
                  </span>
                )}
              </span>
              {activeTab === 'models' && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-red-500" />}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'limits'}
              onClick={() => onTabChange('limits')}
              className={`relative pb-2.5 text-xs transition-colors ${
                activeTab === 'limits' ? 'text-zinc-100' : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <span>Rate limits</span>
                {queuedOnProvider > 0 && (
                  <span className="rounded bg-amber-500/20 px-1 py-0.5 font-mono text-[10px] text-amber-300 tabular-nums">
                    {queuedOnProvider}q
                  </span>
                )}
              </span>
              {activeTab === 'limits' && <span className="absolute inset-x-0 bottom-0 h-0.5 bg-red-500" />}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {activeTab === 'models' ? (
            <ProviderModelsPanel
              provider={provider}
              accountsSignature={accountsSignature}
              onMatrixChanged={onRefresh}
              onAddAccount={() => {
                onTabChange('accounts');
                setShowAddForm(true);
              }}
            />
          ) : activeTab === 'limits' ? (
            <ProviderRateLimitsPanel
              provider={provider}
              connections={connections}
              onRefresh={onRefresh}
            />
          ) : (
            <div className="space-y-4">
              {/* Accounts Toolbar */}
              <div className="flex items-center justify-between gap-2">
                {connections.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setTestAllTick((t) => t + 1)}
                    className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:border-zinc-600 hover:bg-zinc-800"
                  >
                    <Zap className="h-3.5 w-3.5 text-emerald-400" />
                    Test all
                  </button>
                ) : (
                  <span />
                )}

                <button
                  type="button"
                  onClick={() => setShowAddForm((v) => !v)}
                  className={`omni-press inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                    showAddForm
                      ? 'border border-zinc-700 bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
                      : 'bg-red-600 text-white hover:bg-red-500'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {showAddForm ? 'Hide form' : 'Add account'}
                </button>
              </div>

              {/* Inline Collapsible Add Account Form */}
              <AnimatePresence initial={false}>
                {showAddForm && (
                  <motion.form
                    key="add-account-form"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
                    onSubmit={handleSaveAccount}
                    className="overflow-hidden rounded-xl bg-zinc-900/80"
                  >
                    <div className="space-y-3 p-4">
                      <div className="text-xs font-semibold text-zinc-100">
                        Add {provider.manifest.name} account
                      </div>

                      <div>
                        <label className="text-xs text-zinc-400">Account label</label>
                        <input
                          value={label}
                          onChange={(e) => setLabel(e.target.value)}
                          placeholder={`${provider.manifest.name} #${connections.length + 1}`}
                          className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none transition-colors focus:border-red-500/70"
                        />
                      </div>

                      {provider.manifest.authFields.map((f) => (
                        <div key={f.name}>
                          <label className="text-xs text-zinc-400">{f.label}</label>
                          {f.type === 'select' && f.options ? (
                            <select
                              value={fields[f.name] ?? String(f.default ?? '')}
                              onChange={(e) => setFields((prev) => ({ ...prev, [f.name]: e.target.value }))}
                              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/70"
                            >
                              {f.options.map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              type={f.type === 'secret' ? 'password' : 'text'}
                              placeholder={f.placeholder}
                              value={fields[f.name] ?? ''}
                              onChange={(e) => setFields((prev) => ({ ...prev, [f.name]: e.target.value }))}
                              className="mt-1 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none transition-colors focus:border-red-500/70"
                            />
                          )}
                        </div>
                      ))}

                      <div className="flex justify-end gap-2 pt-1">
                        {connections.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowAddForm(false)}
                            className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="submit"
                          disabled={saving}
                          className="omni-press rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-60"
                        >
                          {saving ? 'Saving...' : 'Save account'}
                        </button>
                      </div>
                    </div>
                  </motion.form>
                )}
              </AnimatePresence>

              {/* Drawer Account Search */}
              {connections.length >= 6 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                  <input
                    value={drawerSearch}
                    onChange={(e) => setDrawerSearch(e.target.value)}
                    placeholder="Filter accounts"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-8 pl-9 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                  />
                  {drawerSearch && (
                    <button
                      type="button"
                      onClick={() => setDrawerSearch('')}
                      aria-label="Clear account filter"
                      className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-zinc-500 hover:text-zinc-200"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              )}

              {/* Account List */}
              {connections.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-4 py-8 text-center">
                  <p className="text-xs font-medium text-zinc-200">No accounts connected</p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Add an account to route requests, pool rate limits, and check available models.
                  </p>
                </div>
              ) : sortedConnections.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 px-4 py-6 text-center text-xs text-zinc-400">
                  No accounts match "{drawerSearch}".
                </div>
              ) : (
                <div className="space-y-2.5">
                  {sortedConnections.map((c, idx) => (
                    <ConnectedAccountCard
                      key={c.id}
                      connection={c}
                      onRefresh={onRefresh}
                      testTrigger={testAllTick}
                      testDelayMs={idx * 120}
                      hasQuotaSync={provider.hasQuotaSync}
                      onTestFinished={(ok) => onAccountEvent?.(provider.manifest.id, ok ? 'emerald' : 'orange')}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer: Remove / Delete Provider */}
        <div className="border-t border-zinc-800 px-5 py-3">
          {!confirmRemove ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-zinc-500">
                {isCustomProvider ? 'Custom YAML plugin' : 'Built-in provider'}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (connections.length > 0) {
                    setRemoveImpact({
                      accountsCount: connections.length,
                      affectedCombos: [],
                      affectedEndpoints: [],
                    });
                  }
                  setConfirmRemove(true);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 transition-colors hover:bg-red-500/10 hover:text-red-300"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {isCustomProvider ? 'Delete provider' : 'Remove from catalog'}
              </button>
            </div>
          ) : (
            <div className="space-y-2.5 rounded-lg border border-red-500/35 bg-red-500/[0.06] p-3">
              <div className="text-xs font-medium text-red-200">
                {isCustomProvider
                  ? `Delete ${provider.manifest.name}?`
                  : `Remove ${provider.manifest.name} from your catalog?`}
              </div>
              <p className="text-xs text-zinc-400">
                {removeImpact && removeImpact.accountsCount > 0 ? (
                  <>
                    This will remove{' '}
                    <span className="font-medium text-zinc-200">
                      {removeImpact.accountsCount}{' '}
                      {removeImpact.accountsCount === 1 ? 'connected account' : 'connected accounts'}
                    </span>
                    {removeImpact.affectedCombos.length > 0
                      ? ` and affects combos: ${removeImpact.affectedCombos.join(', ')}`
                      : ''}
                    {removeImpact.affectedEndpoints.length > 0
                      ? ` (endpoints: ${removeImpact.affectedEndpoints.join(', ')})`
                      : ''}
                    .
                  </>
                ) : isCustomProvider ? (
                  'Permanently deletes this plugin file and unregisters it.'
                ) : (
                  'Hides this provider from your workspace, catalog, and model pickers. You can restore it anytime from Removed providers.'
                )}
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={removingProvider}
                  onClick={() => {
                    setConfirmRemove(false);
                    setRemoveImpact(null);
                  }}
                  className="rounded-lg px-2.5 py-1 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={removingProvider}
                  onClick={() => void handleRemoveProvider(Boolean(removeImpact && removeImpact.accountsCount > 0))}
                  className="omni-press rounded-lg bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-60"
                >
                  {removingProvider
                    ? 'Removing...'
                    : removeImpact && removeImpact.accountsCount > 0
                      ? `${isCustomProvider ? 'Delete' : 'Remove'} & disconnect ${removeImpact.accountsCount}`
                      : isCustomProvider
                        ? 'Confirm delete'
                        : 'Confirm remove'}
                </button>
              </div>
            </div>
          )}
        </div>
      </motion.aside>
    </div>
  );
}
