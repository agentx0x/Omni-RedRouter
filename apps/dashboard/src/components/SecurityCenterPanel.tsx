import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  Copy,
  KeyRound,
  Loader2,
  LogOut,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  apiFetch,
  type AuditLogItem,
  type SecurityConfigData,
  type SecurityStatusResponse,
} from '../lib/api';

function formatShortTime(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SecurityCenterPanel({ onSessionInvalidated }: { onSessionInvalidated?: () => void }) {
  const qc = useQueryClient();
  const [savingCfg, setSavingCfg] = useState(false);
  const [allowedHostInput, setAllowedHostInput] = useState('');

  // 2FA state
  const [totpSetup, setTotpSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [disablePass, setDisablePass] = useState('');
  const [disableOpen, setDisableOpen] = useState(false);
  const [totpBusy, setTotpBusy] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Audit toggle
  const [showAudit, setShowAudit] = useState(false);

  const secQ = useQuery({
    queryKey: ['security-status'],
    queryFn: () => apiFetch<SecurityStatusResponse>('/api/admin/security/status'),
  });

  const auditQ = useQuery({
    queryKey: ['security-audit'],
    queryFn: () => apiFetch<{ logs: AuditLogItem[] }>('/api/admin/security/audit?limit=40'),
    enabled: showAudit,
    refetchInterval: showAudit ? 10_000 : false,
  });

  const sec = secQ.data;
  const cfg = sec?.config;

  const patchConfig = async (patch: Partial<SecurityConfigData>, msg: string) => {
    setSavingCfg(true);
    try {
      await apiFetch('/api/admin/security/config', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      toast.success(msg);
      void qc.invalidateQueries({ queryKey: ['security-status'] });
      void qc.invalidateQueries({ queryKey: ['auth-status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to update security setting');
    } finally {
      setSavingCfg(false);
    }
  };

  const handleAddHost = async () => {
    const clean = allowedHostInput.trim().toLowerCase();
    if (!clean || !cfg) return;
    if (cfg.allowedHosts.includes(clean)) {
      setAllowedHostInput('');
      return;
    }
    await patchConfig({ allowedHosts: [...cfg.allowedHosts, clean] }, `Allowed host ${clean}`);
    setAllowedHostInput('');
  };

  const handleRemoveHost = async (host: string) => {
    if (!cfg) return;
    await patchConfig(
      { allowedHosts: cfg.allowedHosts.filter((h) => h !== host) },
      `Removed host ${host}`
    );
  };

  const handleStart2fa = async () => {
    setTotpBusy(true);
    try {
      const res = await apiFetch<{ secret: string; uri: string }>('/api/auth/2fa/enroll', {
        method: 'POST',
      });
      setTotpSetup(res);
      setTotpCode('');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to start 2FA enrollment');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleVerify2fa = async () => {
    if (totpCode.trim().length < 6) {
      toast.error('Enter the 6-digit code from your authenticator app');
      return;
    }
    setTotpBusy(true);
    try {
      await apiFetch('/api/auth/2fa/verify', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      toast.success('TOTP 2FA enabled on your account');
      setTotpSetup(null);
      setTotpCode('');
      void qc.invalidateQueries({ queryKey: ['security-status'] });
      void qc.invalidateQueries({ queryKey: ['auth-status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Invalid verification code');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleDisable2fa = async () => {
    if (!disablePass) {
      toast.error('Enter your password to disable 2FA');
      return;
    }
    setTotpBusy(true);
    try {
      await apiFetch('/api/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({ password: disablePass }),
      });
      toast.success('2FA disabled');
      setDisablePass('');
      setDisableOpen(false);
      void qc.invalidateQueries({ queryKey: ['security-status'] });
      void qc.invalidateQueries({ queryKey: ['auth-status'] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to disable 2FA');
    } finally {
      setTotpBusy(false);
    }
  };

  const handleRevokeSession = async (id: string) => {
    try {
      await apiFetch(`/api/admin/security/sessions/${id}`, { method: 'DELETE' });
      toast.success('Session revoked');
      if (id === sec?.currentSessionId) {
        onSessionInvalidated?.();
      } else {
        void qc.invalidateQueries({ queryKey: ['security-status'] });
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to revoke session');
    }
  };

  const handleLogoutAll = async () => {
    try {
      await apiFetch('/api/auth/logout-all', { method: 'POST' });
      toast.success('Signed out from all devices');
      onSessionInvalidated?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to sign out all devices');
    }
  };

  return (
    <section className="divide-y divide-zinc-800 rounded-xl border border-zinc-800 bg-zinc-900/60">
      {/* Hardening Toggles */}
      <div className="p-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Security &amp; zero-bypass policy</h2>
          </div>
          <span className="rounded-md bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-400">
            plane: {sec?.plane ?? 'loopback'}
          </span>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div>
              <div className="font-medium text-zinc-200">Require Virtual API Keys on proxy routes</div>
              <div className="text-[11px] text-zinc-400">
                Always enforced on tunnels and remote hosts. Toggle controls strict localhost enforcement.
              </div>
            </div>
            <input
              type="checkbox"
              disabled={savingCfg}
              checked={cfg?.requireApiKey !== false}
              onChange={(e) =>
                void patchConfig(
                  { requireApiKey: e.target.checked },
                  e.target.checked ? 'API keys required on all routes' : 'Local loopback API key optional'
                )
              }
              className="mt-0.5 h-4 w-4 rounded border-zinc-700 accent-red-600"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div>
              <div className="font-medium text-zinc-200">Split-Plane lock (block Admin on public tunnels)</div>
              <div className="text-[11px] text-zinc-400">
                Recommended: public Cloudflare/Funnel URLs serve only API routes; Dashboard stays local or Tailscale Serve.
              </div>
            </div>
            <input
              type="checkbox"
              disabled={savingCfg}
              checked={cfg?.allowRemoteAdmin !== true}
              onChange={(e) =>
                void patchConfig(
                  { allowRemoteAdmin: !e.target.checked },
                  e.target.checked
                    ? 'Admin plane locked off public tunnels'
                    : 'Remote Admin enabled over public tunnels (2FA recommended)'
                )
              }
              className="mt-0.5 h-4 w-4 rounded border-zinc-700 accent-red-600"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div>
              <div className="font-medium text-zinc-200">Require 2FA for public remote Admin</div>
              <div className="text-[11px] text-zinc-400">
                Blocks Admin login over public tunnels unless TOTP 2FA is active on the account.
              </div>
            </div>
            <input
              type="checkbox"
              disabled={savingCfg}
              checked={cfg?.require2faForRemoteAdmin !== false}
              onChange={(e) =>
                void patchConfig(
                  { require2faForRemoteAdmin: e.target.checked },
                  e.target.checked ? '2FA required for remote Admin' : 'Remote Admin 2FA requirement disabled'
                )
              }
              className="mt-0.5 h-4 w-4 rounded border-zinc-700 accent-red-600"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-3">
            <div>
              <div className="font-medium text-zinc-200">SSRF Guard (block private IPs in plugins &amp; webhooks)</div>
              <div className="text-[11px] text-zinc-400">
                Blocks localhost, RFC1918, and cloud metadata endpoints (self-hosted providers exempt).
              </div>
            </div>
            <input
              type="checkbox"
              disabled={savingCfg}
              checked={cfg?.allowPrivateUrls !== true}
              onChange={(e) =>
                void patchConfig(
                  { allowPrivateUrls: !e.target.checked },
                  e.target.checked ? 'SSRF private-URL blocklist enabled' : 'Private URLs allowed in plugins/webhooks'
                )
              }
              className="mt-0.5 h-4 w-4 rounded border-zinc-700 accent-red-600"
            />
          </label>

          {/* Allowed Custom Hosts (DNS Rebinding protection) */}
          <div className="border-t border-zinc-800 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-zinc-200">Allowed custom hosts (VPS / domain)</span>
              <select
                aria-label="Trust proxy mode"
                value={cfg?.trustProxy ?? 'auto'}
                onChange={(e) =>
                  void patchConfig(
                    { trustProxy: e.target.value as SecurityConfigData['trustProxy'] },
                    `Proxy header trust set to ${e.target.value}`
                  )
                }
                className="rounded-md border border-zinc-800 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-300 outline-none"
              >
                <option value="auto">Trust proxy: Auto</option>
                <option value="cloudflare">Cloudflare</option>
                <option value="tailscale">Tailscale</option>
                <option value="caddy">Caddy / Nginx</option>
                <option value="none">None (direct only)</option>
              </select>
            </div>
            <div className="mt-2 flex gap-2">
              <input
                value={allowedHostInput}
                onChange={(e) => setAllowedHostInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleAddHost();
                }}
                placeholder="api.yourdomain.com or 203.0.113.10"
                className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
              <button
                type="button"
                disabled={savingCfg}
                onClick={() => void handleAddHost()}
                className="omni-press rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
              >
                Add
              </button>
            </div>
            {cfg && cfg.allowedHosts.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {cfg.allowedHosts.map((h) => (
                  <span
                    key={h}
                    className="inline-flex items-center gap-1 rounded-md border border-zinc-800 bg-zinc-950 px-2 py-0.5 font-mono text-[11px] text-zinc-300"
                  >
                    {h}
                    <button
                      type="button"
                      onClick={() => void handleRemoveHost(h)}
                      className="text-zinc-500 hover:text-red-400"
                      aria-label={`Remove ${h}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 2FA (TOTP) & Active Sessions */}
      <div className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-zinc-400" />
            <h3 className="text-xs font-semibold text-zinc-100">Two-factor auth (TOTP) &amp; sessions</h3>
          </div>
          <span
            className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
              sec?.totpEnabled ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-800 text-zinc-400'
            }`}
          >
            {sec?.totpEnabled ? '2FA Active' : '2FA Off'}
          </span>
        </div>

        <div className="mt-3 text-xs">
          {!sec?.totpEnabled && !totpSetup && (
            <button
              type="button"
              disabled={totpBusy}
              onClick={() => void handleStart2fa()}
              className="omni-press inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
            >
              {totpBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              Set up Authenticator 2FA
            </button>
          )}

          {totpSetup && (
            <div className="space-y-2.5 rounded-lg border border-zinc-800 bg-zinc-950 p-3">
              <div className="text-zinc-300">
                Add this secret key in Google Authenticator, Authy, or 1Password, then enter the 6-digit code:
              </div>
              <div className="flex items-center justify-between gap-2 rounded-md border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100">
                <span className="truncate">{totpSetup.secret}</span>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(totpSetup.secret);
                    setCopiedSecret(true);
                    toast.success('Copied 2FA secret');
                    window.setTimeout(() => setCopiedSecret(false), 1800);
                  }}
                  className="shrink-0 text-zinc-400 hover:text-zinc-100"
                >
                  {copiedSecret ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                </button>
              </div>
              <div className="flex gap-2">
                <input
                  inputMode="numeric"
                  maxLength={6}
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value.replace(/[^0-9]/g, ''))}
                  placeholder="6-digit code"
                  className="w-36 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 font-mono text-xs tracking-widest text-zinc-100 outline-none focus:border-red-500/60"
                />
                <button
                  type="button"
                  disabled={totpBusy}
                  onClick={() => void handleVerify2fa()}
                  className="omni-press rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:opacity-50"
                >
                  Verify &amp; Enable
                </button>
                <button
                  type="button"
                  onClick={() => setTotpSetup(null)}
                  className="rounded-lg px-2 py-1.5 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {sec?.totpEnabled && (
            <div className="space-y-2">
              {!disableOpen ? (
                <button
                  type="button"
                  onClick={() => setDisableOpen(true)}
                  className="text-xs text-zinc-400 underline-offset-2 hover:text-red-300 hover:underline"
                >
                  Disable 2FA
                </button>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="password"
                    value={disablePass}
                    onChange={(e) => setDisablePass(e.target.value)}
                    placeholder="Confirm password"
                    className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 outline-none"
                  />
                  <button
                    type="button"
                    disabled={totpBusy}
                    onClick={() => void handleDisable2fa()}
                    className="rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-1.5 text-xs text-red-200 hover:bg-red-500/25"
                  >
                    Confirm Disable
                  </button>
                  <button
                    type="button"
                    onClick={() => setDisableOpen(false)}
                    className="text-xs text-zinc-400 hover:text-zinc-200"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Active Sessions */}
          {sec && sec.activeSessions.length > 0 && (
            <div className="mt-4 border-t border-zinc-800 pt-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-zinc-400">
                  Active sessions ({sec.activeSessions.length})
                </span>
                <button
                  type="button"
                  onClick={() => void handleLogoutAll()}
                  className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-red-300"
                >
                  <LogOut className="h-3 w-3" /> Sign out all
                </button>
              </div>
              <div className="mt-2 divide-y divide-zinc-800/80">
                {sec.activeSessions.slice(0, 5).map((s) => (
                  <div key={s.id} className="flex items-center justify-between gap-2 py-1.5 text-[11px]">
                    <div className="min-w-0 truncate text-zinc-300">
                      <span className="font-mono">{s.ip ?? 'local'}</span>
                      {s.id === sec.currentSessionId && (
                        <span className="ml-1.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300">
                          current
                        </span>
                      )}
                      <span className="ml-2 text-zinc-500">{formatShortTime(s.lastSeenAt)}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleRevokeSession(s.id)}
                      className="rounded p-1 text-zinc-500 hover:text-red-400"
                      aria-label="Revoke session"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Security Audit Log */}
      <div className="p-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-zinc-400" />
            <h3 className="text-xs font-semibold text-zinc-100">Security audit log</h3>
          </div>
          <button
            type="button"
            onClick={() => setShowAudit((v) => !v)}
            className="omni-press rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-zinc-700 hover:text-zinc-100"
          >
            {showAudit ? 'Hide' : 'View recent events'}
          </button>
        </div>

        {showAudit && (
          <div className="mt-3 max-h-60 divide-y divide-zinc-800/80 overflow-auto rounded-lg border border-zinc-800 bg-zinc-950 px-3">
            {auditQ.isLoading ? (
              <div className="py-4 text-center text-xs text-zinc-500">Loading audit events...</div>
            ) : (auditQ.data?.logs.length ?? 0) === 0 ? (
              <div className="py-4 text-center text-xs text-zinc-500">No security events recorded yet.</div>
            ) : (
              auditQ.data?.logs.map((ev) => (
                <div key={ev.id} className="flex items-center justify-between gap-2 py-2 text-[11px]">
                  <div className="min-w-0">
                    <span
                      className={`mr-2 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] ${
                        ev.status === 'denied'
                          ? 'bg-red-500/15 text-red-300'
                          : ev.status === 'error'
                            ? 'bg-amber-500/15 text-amber-300'
                            : 'bg-emerald-500/15 text-emerald-300'
                      }`}
                    >
                      {ev.action}
                    </span>
                    <span className="text-zinc-300">{ev.actorLabel ?? ev.actorType}</span>
                    {ev.target && <span className="ml-1.5 font-mono text-zinc-500">{ev.target}</span>}
                  </div>
                  <div className="shrink-0 font-mono text-[10px] text-zinc-500">
                    {ev.ip ?? ''} · {formatShortTime(ev.ts)}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  );
}
