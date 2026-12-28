import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileDown,
  FileUp,
  Lock,
  ShieldAlert,
  Unlock,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  apiFetch,
  type ImportApplyResponse,
  type ImportPreviewData,
  type ImportPreviewResponse,
} from '../lib/api';

type PortabilityTab = 'export' | 'import';
type ExportScope = 'accounts' | 'full';
type ConflictMode = 'skip' | 'overwrite' | 'replace';

export interface PortabilityPanelProps {
  initialTab?: PortabilityTab;
  initialScope?: ExportScope;
  allowFullScope?: boolean;
  onImported?: () => void;
}

function formatBytes(str: string): string {
  const bytes = new Blob([str]).size;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatSourceFormat(fmt?: string): string {
  if (fmt === 'portable-encrypted') return 'Encrypted portable';
  if (fmt === 'portable-json') return 'Plain JSON';
  if (fmt === 'legacy-master-key') return 'Legacy local backup';
  return 'Backup';
}

export function PortabilityPanel({
  initialTab = 'export',
  initialScope = 'accounts',
  allowFullScope = true,
  onImported,
}: PortabilityPanelProps) {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [tab, setTab] = useState<PortabilityTab>(initialTab);

  // Export state
  const [scope, setScope] = useState<ExportScope>(initialScope);
  const [unencrypted, setUnencrypted] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportedText, setExportedText] = useState('');
  const [exportedFilename, setExportedFilename] = useState('');
  const [exportedSummary, setExportedSummary] = useState<{
    accounts: number;
    combos: number;
    endpoints: number;
    budgets: number;
  } | null>(null);
  const [copiedExport, setCopiedExport] = useState(false);

  // Import state
  const [bundleText, setBundleText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [showPasteBox, setShowPasteBox] = useState(false);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [showImportPass, setShowImportPass] = useState(false);
  const [needsPassphrase, setNeedsPassphrase] = useState(false);
  const [detectedFormat, setDetectedFormat] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreviewData | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [conflictMode, setConflictMode] = useState<ConflictMode>('skip');
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [importing, setImporting] = useState(false);
  const [lastResult, setLastResult] = useState<ImportApplyResponse['result'] | null>(null);

  const triggerDownload = (content: string, filename: string) => {
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExport = async () => {
    if (!unencrypted) {
      if (passphrase.trim().length < 4) {
        toast.error('Enter a passphrase with at least 4 characters');
        return;
      }
      if (passphrase !== confirmPassphrase) {
        toast.error('Passphrases do not match');
        return;
      }
    }

    setExporting(true);
    try {
      const res = await apiFetch<{
        envelope: Record<string, unknown>;
        filename: string;
        exportedAt: number;
        encrypted: boolean;
        counts: { accounts: number; combos: number; endpoints: number; budgets: number };
      }>('/api/admin/backup/export', {
        method: 'POST',
        body: JSON.stringify({
          scope,
          passphrase: unencrypted ? undefined : passphrase.trim(),
          unencrypted,
        }),
      });
      const text = JSON.stringify(res.envelope, null, 2);
      setExportedText(text);
      setExportedFilename(res.filename);
      setExportedSummary(res.counts);
      triggerDownload(text, res.filename);
      toast.success(
        `Exported ${res.counts.accounts} ${res.counts.accounts === 1 ? 'account' : 'accounts'}${
          scope === 'full' ? ' and full configuration' : ''
        }`
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const handleCopyExport = async () => {
    if (!exportedText) return;
    try {
      await navigator.clipboard.writeText(exportedText);
      setCopiedExport(true);
      toast.success('Copied export bundle');
      window.setTimeout(() => setCopiedExport(false), 1800);
    } catch {
      toast.error('Clipboard permission denied');
    }
  };

  const runPreview = async (rawBundle: string, pass?: string) => {
    const clean = rawBundle.trim();
    if (!clean) {
      setPreview(null);
      setNeedsPassphrase(false);
      setPreviewError(null);
      return;
    }
    setPreviewing(true);
    setPreviewError(null);
    setLastResult(null);
    try {
      const res = await apiFetch<ImportPreviewResponse>('/api/admin/backup/preview', {
        method: 'POST',
        body: JSON.stringify({
          bundle: clean,
          passphrase: pass?.trim() || undefined,
        }),
      });
      if (res.needsPassphrase) {
        setNeedsPassphrase(true);
        setDetectedFormat(res.sourceFormat ?? 'portable-encrypted');
        setPreview(null);
      } else if (res.preview) {
        setNeedsPassphrase(false);
        setDetectedFormat(res.preview.sourceFormat);
        setPreview(res.preview);
      }
    } catch (e) {
      setPreview(null);
      setPreviewError(e instanceof Error ? e.message : 'Could not read backup file');
    } finally {
      setPreviewing(false);
    }
  };

  const handleFileChange = async (file: File | null) => {
    if (!file) return;
    setFileName(file.name);
    setImportPassphrase('');
    const text = await file.text();
    setBundleText(text);
    await runPreview(text);
  };

  const handleApplyImport = async () => {
    if (!bundleText.trim() || !preview) return;
    if (conflictMode === 'replace' && !confirmReplace) {
      toast.error('Confirm replace mode before overwriting existing data');
      return;
    }
    setImporting(true);
    try {
      const res = await apiFetch<ImportApplyResponse>('/api/admin/backup/import', {
        method: 'POST',
        body: JSON.stringify({
          bundle: bundleText.trim(),
          passphrase: importPassphrase.trim() || undefined,
          mode: conflictMode,
        }),
      });
      setLastResult(res.result);
      void qc.invalidateQueries({ queryKey: ['overview'] });
      void qc.invalidateQueries({ queryKey: ['providers'] });
      void qc.invalidateQueries({ queryKey: ['combos'] });
      void qc.invalidateQueries({ queryKey: ['endpoints'] });
      void qc.invalidateQueries({ queryKey: ['budgets'] });
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      void qc.invalidateQueries({ queryKey: ['health'] });

      const acc = res.result.accounts;
      toast.success(
        `Imported ${acc.imported} new, updated ${acc.updated}, skipped ${acc.skipped} account${
          acc.imported + acc.updated + acc.skipped === 1 ? '' : 's'
        }`
      );
      onImported?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const totalPreviewConflicts = useMemo(() => {
    if (!preview) return 0;
    return (
      preview.accounts.conflictCount +
      preview.combos.conflictCount +
      preview.endpoints.conflictCount +
      preview.budgets.conflictCount
    );
  }, [preview]);

  return (
    <div className="space-y-4">
      {/* Mode Switcher */}
      <div className="inline-flex rounded-lg bg-zinc-950 p-1">
        <button
          type="button"
          onClick={() => setTab('export')}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === 'export' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Download className="h-3.5 w-3.5" /> Export
        </button>
        <button
          type="button"
          onClick={() => setTab('import')}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            tab === 'import' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Upload className="h-3.5 w-3.5" /> Import
        </button>
      </div>

      {tab === 'export' ? (
        <div className="space-y-3.5">
          {allowFullScope && (
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setScope('accounts')}
                className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  scope === 'accounts'
                    ? 'border-red-500/50 bg-red-500/10 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                <div className="font-medium">Accounts only</div>
                <div className="mt-0.5 text-[11px] opacity-75">Credentials, labels & priorities</div>
              </button>
              <button
                type="button"
                onClick={() => setScope('full')}
                className={`rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  scope === 'full'
                    ? 'border-red-500/50 bg-red-500/10 text-zinc-100'
                    : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200'
                }`}
              >
                <div className="font-medium">Full system</div>
                <div className="mt-0.5 text-[11px] opacity-75">Accounts, combos, endpoints & limits</div>
              </button>
            </div>
          )}

          {/* Protection Mode */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-950 px-3 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              {unencrypted ? (
                <Unlock className="h-3.5 w-3.5 text-amber-400" />
              ) : (
                <Lock className="h-3.5 w-3.5 text-emerald-400" />
              )}
              <span className="font-medium text-zinc-200">
                {unencrypted ? 'Unencrypted JSON file' : 'Passphrase encrypted (AES-256-GCM)'}
              </span>
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-zinc-400 hover:text-zinc-200">
              <input
                type="checkbox"
                checked={unencrypted}
                onChange={(e) => setUnencrypted(e.target.checked)}
                className="rounded border-zinc-700 accent-amber-500"
              />
              Export plain JSON
            </label>
          </div>

          {unencrypted ? (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>
                Plain JSON contains raw API keys and OAuth tokens. Store it in a private vault and never commit it to Git.
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="relative">
                <input
                  type={showPass ? 'text' : 'password'}
                  aria-label="Export passphrase"
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="Passphrase (4+ chars)"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-8 pl-3 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                />
                <button
                  type="button"
                  onClick={() => setShowPass((v) => !v)}
                  aria-label={showPass ? 'Hide passphrase' : 'Show passphrase'}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                >
                  {showPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
              <input
                type={showPass ? 'text' : 'password'}
                aria-label="Confirm export passphrase"
                value={confirmPassphrase}
                onChange={(e) => setConfirmPassphrase(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleExport();
                }}
                placeholder="Confirm passphrase"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}

          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] text-zinc-500">
              Works across reinstalls and different machines.
            </span>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExport()}
              className="omni-press inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
            >
              <FileDown className="h-3.5 w-3.5" />
              {exporting ? 'Exporting...' : 'Export & download'}
            </button>
          </div>

          {exportedText && exportedSummary && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-emerald-300">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Saved {exportedFilename} ({formatBytes(exportedText)})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyExport()}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
                >
                  {copiedExport ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                  Copy
                </button>
                <button
                  type="button"
                  onClick={() => triggerDownload(exportedText, exportedFilename)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 hover:bg-zinc-800"
                >
                  <FileDown className="h-3 w-3" /> Download
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* File Dropzone */}
          <div
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0] ?? null;
              void handleFileChange(f);
            }}
            className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 bg-zinc-950/70 px-4 py-5 text-center"
          >
            <FileUp className="h-5 w-5 text-zinc-400" />
            <div className="text-xs text-zinc-200">
              {fileName ? (
                <span className="font-mono font-medium text-emerald-300">{fileName}</span>
              ) : (
                'Drop an Omni-RedRouter .enc or .json export file here'
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".enc,.json,.txt"
                className="hidden"
                onChange={(e) => void handleFileChange(e.target.files?.[0] ?? null)}
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="omni-press rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
              >
                Choose file
              </button>
              <button
                type="button"
                onClick={() => setShowPasteBox((v) => !v)}
                className="rounded-lg px-2.5 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
              >
                {showPasteBox ? 'Hide paste' : 'Paste bundle'}
              </button>
            </div>
          </div>

          {showPasteBox && (
            <div className="space-y-2">
              <textarea
                rows={4}
                aria-label="Paste export bundle"
                value={bundleText}
                onChange={(e) => setBundleText(e.target.value)}
                placeholder="Paste exported JSON or encrypted bundle text..."
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] text-zinc-200 outline-none focus:border-red-500/60"
              />
              <button
                type="button"
                disabled={previewing || !bundleText.trim()}
                onClick={() => void runPreview(bundleText, importPassphrase)}
                className="omni-press rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
              >
                {previewing ? 'Inspecting...' : 'Inspect bundle'}
              </button>
            </div>
          )}

          {/* Passphrase Prompt if Encrypted */}
          {needsPassphrase && (
            <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                <Lock className="h-3.5 w-3.5 text-red-400" />
                Enter export passphrase to unlock ({formatSourceFormat(detectedFormat ?? undefined)})
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <input
                    type={showImportPass ? 'text' : 'password'}
                    aria-label="Import passphrase"
                    value={importPassphrase}
                    onChange={(e) => setImportPassphrase(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void runPreview(bundleText, importPassphrase);
                    }}
                    placeholder="Passphrase"
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pr-8 pl-3 text-xs text-zinc-100 outline-none focus:border-red-500/60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowImportPass((v) => !v)}
                    aria-label={showImportPass ? 'Hide passphrase' : 'Show passphrase'}
                    className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                  >
                    {showImportPass ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                </div>
                <button
                  type="button"
                  disabled={previewing || !importPassphrase.trim()}
                  onClick={() => void runPreview(bundleText, importPassphrase)}
                  className="omni-press rounded-lg bg-zinc-100 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-white disabled:opacity-50"
                >
                  {previewing ? 'Unlocking...' : 'Unlock'}
                </button>
              </div>
            </div>
          )}

          {previewError && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{previewError}</span>
            </div>
          )}

          {/* Dry-Run Preview Card */}
          {preview && (
            <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-zinc-100">
                  Ready to import {preview.scope === 'full' ? 'full backup' : 'accounts'}
                </span>
                <span className="text-[11px] text-zinc-400">
                  {formatSourceFormat(preview.sourceFormat)}
                  {preview.appVersion ? ` v${preview.appVersion}` : ''}
                </span>
              </div>

              <div className="flex flex-wrap gap-3 text-xs text-zinc-300">
                <span>
                  Accounts <strong className="font-mono text-zinc-100">{preview.accounts.total}</strong>
                </span>
                {preview.scope === 'full' && (
                  <>
                    <span>
                      Combos <strong className="font-mono text-zinc-100">{preview.combos.total}</strong>
                    </span>
                    <span>
                      Endpoints <strong className="font-mono text-zinc-100">{preview.endpoints.total}</strong>
                    </span>
                    <span>
                      Limits <strong className="font-mono text-zinc-100">{preview.budgets.total}</strong>
                    </span>
                  </>
                )}
              </div>

              {preview.accounts.byProvider.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {preview.accounts.byProvider.map((p) => (
                    <span
                      key={p.providerId}
                      className="rounded-md bg-zinc-900 px-2 py-0.5 font-mono text-[11px] text-zinc-300"
                    >
                      {p.providerId}: {p.count}
                      {p.conflictCount > 0 ? ` (${p.conflictCount} existing)` : ''}
                    </span>
                  ))}
                </div>
              )}

              {/* Conflict Strategy */}
              <div className="space-y-1.5 border-t border-zinc-800 pt-2.5">
                <div className="text-[11px] font-medium text-zinc-400">
                  Duplicate handling {totalPreviewConflicts > 0 ? `(${totalPreviewConflicts} matching locally)` : ''}
                </div>
                <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-zinc-900 p-1">
                  {(
                    [
                      { id: 'skip', label: 'Skip existing' },
                      { id: 'overwrite', label: 'Update existing' },
                      { id: 'replace', label: 'Replace all' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setConflictMode(opt.id);
                        setConfirmReplace(false);
                      }}
                      className={`rounded-md px-2 py-1.5 text-center text-xs font-medium transition-colors ${
                        conflictMode === opt.id
                          ? opt.id === 'replace'
                            ? 'bg-red-600/20 text-red-300'
                            : 'bg-zinc-800 text-zinc-50'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {conflictMode === 'replace' && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-red-300">
                  <input
                    type="checkbox"
                    checked={confirmReplace}
                    onChange={(e) => setConfirmReplace(e.target.checked)}
                    className="rounded border-red-500/50 accent-red-600"
                  />
                  Remove existing {preview.scope === 'full' ? 'configuration & accounts' : 'accounts'} before importing
                </label>
              )}

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={importing || (conflictMode === 'replace' && !confirmReplace)}
                  onClick={() => void handleApplyImport()}
                  className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {importing
                    ? 'Importing...'
                    : preview.scope === 'full'
                    ? 'Restore full backup'
                    : `Import ${preview.accounts.total} ${preview.accounts.total === 1 ? 'account' : 'accounts'}`}
                </button>
              </div>
            </div>
          )}

          {lastResult && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
              <div className="flex items-center gap-1.5 font-medium">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Import complete
              </div>
              <div className="mt-1 text-[11px] text-emerald-200/90">
                Accounts: {lastResult.accounts.imported} added, {lastResult.accounts.updated} updated, {lastResult.accounts.skipped} skipped
                {lastResult.scope === 'full' && (
                  <>
                    {' · '}Combos: {lastResult.combos.imported + lastResult.combos.updated}
                    {' · '}Endpoints: {lastResult.endpoints.imported + lastResult.endpoints.updated}
                    {' · '}Limits: {lastResult.budgets.imported + lastResult.budgets.updated}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
