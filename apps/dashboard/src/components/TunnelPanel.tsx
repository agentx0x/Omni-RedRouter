import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Cloud,
  Copy,
  Globe,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Shield,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, type TunnelStatusData } from '../lib/api';

type ProviderTab = 'cloudflare' | 'tailscale';

export function TunnelPanel() {
  const qc = useQueryClient();
  const [providerTab, setProviderTab] = useState<ProviderTab>('cloudflare');
  const [cfMode, setCfMode] = useState<'cloudflare-quick' | 'cloudflare-named'>('cloudflare-quick');
  const [tsMode, setTsMode] = useState<'tailscale-serve' | 'tailscale-funnel'>('tailscale-serve');
  const [cfToken, setCfToken] = useState('');
  const [cfHostname, setCfHostname] = useState('');
  const [busy, setBusy] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [copied, setCopied] = useState(false);

  const tunnelQ = useQuery({
    queryKey: ['tunnel-status'],
    queryFn: () => apiFetch<TunnelStatusData>('/api/admin/tunnel/status'),
    refetchInterval: (q) => (q.state.data?.state === 'starting' ? 1500 : 12_000),
  });

  const st = tunnelQ.data;
  const isRunning = st?.state === 'running' || st?.state === 'starting';

  const handleDetect = async () => {
    setDetecting(true);
    try {
      const next = await apiFetch<TunnelStatusData>('/api/admin/tunnel/detect', { method: 'POST' });
      qc.setQueryData(['tunnel-status'], next);
      toast.success('Refreshed local tunnel CLI detection');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Detection failed');
    } finally {
      setDetecting(false);
    }
  };

  const handleStart = async () => {
    const mode = providerTab === 'cloudflare' ? cfMode : tsMode;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { mode };
      if (mode === 'cloudflare-named') {
        if (cfToken.trim()) payload.cloudflareToken = cfToken.trim();
        if (cfHostname.trim()) payload.cloudflareHostname = cfHostname.trim();
      }
      const res = await apiFetch<{ ok: boolean; status: TunnelStatusData }>('/api/admin/tunnel/start', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      qc.setQueryData(['tunnel-status'], res.status);
      void qc.invalidateQueries({ queryKey: ['security-status'] });
      setCfToken('');
      toast.success(
        res.status.publicUrl
          ? `Tunnel live at ${res.status.publicUrl}`
          : 'Tunnel started successfully'
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to start tunnel');
      void qc.invalidateQueries({ queryKey: ['tunnel-status'] });
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; status: TunnelStatusData }>('/api/admin/tunnel/stop', {
        method: 'POST',
      });
      qc.setQueryData(['tunnel-status'], res.status);
      void qc.invalidateQueries({ queryKey: ['security-status'] });
      toast.success('Tunnel stopped');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to stop tunnel');
    } finally {
      setBusy(false);
    }
  };

  const handleClearToken = async () => {
    try {
      await apiFetch('/api/admin/tunnel/token', { method: 'DELETE' });
      void qc.invalidateQueries({ queryKey: ['tunnel-status'] });
      toast.success('Cleared saved Cloudflare Tunnel token');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to clear token');
    }
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success('Copied tunnel URL');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error('Clipboard permission denied');
    }
  };

  return (
    <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-zinc-100">Remote access &amp; safe tunnels</h2>
            {st?.state === 'running' ? (
              <span
                className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                  st.isPublic ? 'bg-amber-500/15 text-amber-300' : 'bg-emerald-500/15 text-emerald-300'
                }`}
              >
                {st.isPublic ? 'Public API Tunnel' : 'Private Tailnet'}
              </span>
            ) : st?.state === 'starting' ? (
              <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                Starting...
              </span>
            ) : (
              <span className="rounded-md bg-zinc-800 px-2 py-0.5 text-[11px] text-zinc-400">Stopped</span>
            )}
          </div>
          <p className="mt-1 text-xs text-zinc-400">
            Access your gateway API from anywhere over HTTPS with zero open firewall ports.
          </p>
        </div>

        <button
          type="button"
          disabled={detecting}
          onClick={() => void handleDetect()}
          className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
        >
          {detecting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
          Detect CLIs
        </button>
      </div>

      {/* Live Active Banner */}
      {isRunning && (
        <div className="mt-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="font-medium text-emerald-200">
                {st?.mode} · {st?.isPublic ? 'API keys enforced · Admin blocked externally' : 'Private Tailnet only'}
              </div>
              {st?.publicUrl && (
                <div className="mt-1 truncate font-mono text-xs text-zinc-100">{st.publicUrl}</div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {st?.publicUrl && (
                <button
                  type="button"
                  onClick={() => void copyUrl(st.publicUrl!)}
                  className="omni-press inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-zinc-950/70 px-2.5 py-1.5 text-xs text-emerald-200 hover:bg-zinc-900"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  Copy URL
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleStop()}
                className="omni-press inline-flex items-center gap-1 rounded-lg border border-red-500/40 bg-red-600/20 px-2.5 py-1.5 text-xs font-medium text-red-200 hover:bg-red-600/30 disabled:opacity-50"
              >
                <Square className="h-3 w-3" /> Stop
              </button>
            </div>
          </div>
        </div>
      )}

      {st?.error && (
        <div className="mt-3 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {st.error}
        </div>
      )}

      {/* Provider Switcher */}
      <div className="mt-4 grid grid-cols-2 gap-1.5 rounded-lg bg-zinc-950 p-1">
        <button
          type="button"
          onClick={() => setProviderTab('cloudflare')}
          className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            providerTab === 'cloudflare' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Cloud className="h-3.5 w-3.5" />
          Cloudflare Tunnel
          {st?.capabilities?.cloudflared.installed && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
        </button>
        <button
          type="button"
          onClick={() => setProviderTab('tailscale')}
          className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            providerTab === 'tailscale' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Shield className="h-3.5 w-3.5" />
          Tailscale
          {st?.capabilities?.tailscale.installed && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
        </button>
      </div>

      {providerTab === 'cloudflare' ? (
        <div className="mt-3 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setCfMode('cloudflare-quick')}
              className={`rounded-lg border p-2.5 text-left transition-colors ${
                cfMode === 'cloudflare-quick'
                  ? 'border-red-500/50 bg-red-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Globe className="h-3.5 w-3.5 text-red-400" /> Quick Tunnel
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">Instant trycloudflare.com URL · No account</div>
            </button>
            <button
              type="button"
              onClick={() => setCfMode('cloudflare-named')}
              className={`rounded-lg border p-2.5 text-left transition-colors ${
                cfMode === 'cloudflare-named'
                  ? 'border-red-500/50 bg-red-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Lock className="h-3.5 w-3.5 text-emerald-400" /> Named Tunnel
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">Permanent custom domain + Cloudflare WAF</div>
            </button>
          </div>

          {cfMode === 'cloudflare-named' && (
            <div className="space-y-2 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-zinc-300">Cloudflare Tunnel Token (encrypted at rest)</span>
                {st?.hasSavedCloudflareToken && (
                  <button
                    type="button"
                    onClick={() => void handleClearToken()}
                    className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-red-400"
                  >
                    <Trash2 className="h-3 w-3" /> Clear saved
                  </button>
                )}
              </div>
              <input
                type="password"
                value={cfToken}
                onChange={(e) => setCfToken(e.target.value)}
                placeholder={st?.hasSavedCloudflareToken ? 'Saved encrypted token ready (leave blank to reuse)' : 'eyJhIjoi...'}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
              <input
                value={cfHostname}
                onChange={(e) => setCfHostname(e.target.value)}
                placeholder={st?.savedCloudflareHostname ?? 'api.yourdomain.com (optional display URL)'}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}

          {st?.capabilities && !st.capabilities.cloudflared.installed && (
            <div className="rounded-lg bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
              <strong className="text-zinc-200">cloudflared not found.</strong> Install via{' '}
              <code className="font-mono text-zinc-200">winget install Cloudflare.cloudflared</code> (Windows) or{' '}
              <code className="font-mono text-zinc-200">brew install cloudflared</code> (macOS).
            </div>
          )}
        </div>
      ) : (
        <div className="mt-3 space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setTsMode('tailscale-serve')}
              className={`rounded-lg border p-2.5 text-left transition-colors ${
                tsMode === 'tailscale-serve'
                  ? 'border-emerald-500/50 bg-emerald-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Lock className="h-3.5 w-3.5 text-emerald-400" /> Tailscale Serve
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">Private Tailnet only · Safest for Dashboard + API</div>
            </button>
            <button
              type="button"
              onClick={() => setTsMode('tailscale-funnel')}
              className={`rounded-lg border p-2.5 text-left transition-colors ${
                tsMode === 'tailscale-funnel'
                  ? 'border-amber-500/50 bg-amber-500/10 text-zinc-100'
                  : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <div className="flex items-center gap-1.5 font-medium">
                <Globe className="h-3.5 w-3.5 text-amber-400" /> Tailscale Funnel
              </div>
              <div className="mt-0.5 text-[11px] text-zinc-400">Public HTTPS API · Admin blocked externally</div>
            </button>
          </div>

          {st?.capabilities?.tailscale.installed ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
              <span>
                Node:{' '}
                <strong className="font-mono text-zinc-200">
                  {st.capabilities.tailscale.dnsName ?? 'Not connected'}
                </strong>
              </span>
              <span>State: {st.capabilities.tailscale.backendState ?? 'Unknown'}</span>
            </div>
          ) : (
            <div className="rounded-lg bg-zinc-950 px-3 py-2 text-[11px] text-zinc-400">
              <strong className="text-zinc-200">Tailscale CLI not found.</strong> Install Tailscale and sign in via{' '}
              <code className="font-mono text-zinc-200">tailscale up</code>.
            </div>
          )}
        </div>
      )}

      {/* Footer Actions */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-zinc-800 pt-3">
        <button
          type="button"
          onClick={() => setShowLogs((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200"
        >
          <Terminal className="h-3.5 w-3.5" />
          {showLogs ? 'Hide logs' : `Tunnel logs (${st?.logs.length ?? 0})`}
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleStart()}
          className="omni-press inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
        >
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
          {isRunning ? 'Switch / Restart Tunnel' : 'Start Tunnel'}
        </button>
      </div>

      {showLogs && (
        <pre className="mt-3 max-h-40 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 p-2.5 font-mono text-[11px] leading-relaxed text-zinc-300">
          {st?.logs && st.logs.length > 0 ? st.logs.join('\n') : 'No tunnel logs yet.'}
        </pre>
      )}
    </section>
  );
}
