import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Download, Shield, Trash2, Webhook } from 'lucide-react';
import { apiFetch } from '../lib/api';

export function SettingsView() {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<'admin' | 'operator' | 'viewer'>('operator');
  const [hookType, setHookType] = useState<'discord' | 'telegram' | 'webhook'>('discord');
  const [hookUrl, setHookUrl] = useState('');
  const [backupOut, setBackupOut] = useState('');

  const usersQ = useQuery({
    queryKey: ['users'],
    queryFn: () => apiFetch<{ users: Array<{ id: string; username: string; role: string }> }>('/api/admin/users'),
  });
  const cacheQ = useQuery({
    queryKey: ['cache'],
    queryFn: () => apiFetch<{ entries: number; maxEntries: number; hits: number; misses: number }>('/api/admin/cache'),
  });
  const alertsQ = useQuery({
    queryKey: ['alerts'],
    queryFn: () => apiFetch<{ channels: Array<{ id: string; type: string; url: string; enabled: boolean }> }>('/api/admin/alerts'),
  });

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {/* Multi-User RBAC */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Shield className="h-3.5 w-3.5 text-red-400" /> Users & RBAC
        </h3>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="username"
            className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="password"
            className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs outline-none"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as typeof role)}
            className="min-w-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs"
          >
            <option value="admin">Admin</option>
            <option value="operator">Operator</option>
            <option value="viewer">Viewer</option>
          </select>
        </div>
        <button
          onClick={async () => {
            if (!username || password.length < 6) {
              toast.error('Username & password (>= 6 chars) required');
              return;
            }
            await apiFetch('/api/admin/users', { method: 'POST', body: JSON.stringify({ username, password, role }) });
            toast.success(`Added ${role}: ${username}`);
            setUsername('');
            setPassword('');
            void qc.invalidateQueries({ queryKey: ['users'] });
          }}
          className="omni-press rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
        >
          Add User
        </button>

        <div className="space-y-1.5 pt-2">
          {(usersQ.data?.users ?? []).map((u) => (
            <div key={u.id} className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 text-xs">
              <span>
                <strong>{u.username}</strong> <span className="ml-1 rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px]">{u.role}</span>
              </span>
              <button
                onClick={async () => {
                  await apiFetch(`/api/admin/users/${u.id}`, { method: 'DELETE' });
                  void qc.invalidateQueries({ queryKey: ['users'] });
                }}
                className="text-zinc-500 hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Alert Webhooks */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Webhook className="h-3.5 w-3.5 text-amber-400" /> Alert Webhooks (Discord / Telegram / HTTP)
        </h3>
        <div className="flex flex-col gap-2 sm:flex-row">
          <select
            value={hookType}
            onChange={(e) => setHookType(e.target.value as typeof hookType)}
            className="shrink-0 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs"
          >
            <option value="discord">Discord</option>
            <option value="telegram">Telegram</option>
            <option value="webhook">Generic Webhook</option>
          </select>
          <input
            value={hookUrl}
            onChange={(e) => setHookUrl(e.target.value)}
            placeholder="https://discord.com/api/webhooks/..."
            className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs outline-none"
          />
          <button
            onClick={async () => {
              if (!hookUrl) return;
              const next = [...(alertsQ.data?.channels ?? []), { id: `al_${Date.now()}`, type: hookType, url: hookUrl, enabled: true }];
              await apiFetch('/api/admin/alerts', { method: 'POST', body: JSON.stringify({ channels: next }) });
              toast.success('Alert channel saved');
              setHookUrl('');
              void qc.invalidateQueries({ queryKey: ['alerts'] });
            }}
            className="omni-press shrink-0 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500"
          >
            Add
          </button>
        </div>
        <div className="space-y-1.5 text-xs text-zinc-400">
          {(alertsQ.data?.channels ?? []).map((ch) => (
            <div key={ch.id} className="truncate rounded-lg border border-zinc-800 bg-zinc-950/70 px-3 py-2 font-mono text-[11px]">
              [{ch.type}] {ch.url}
            </div>
          ))}
        </div>
      </div>

      {/* Response Cache & Built-in MCP Bridge */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-xs">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Smart Cache, Prometheus & MCP Bridge</h3>
        <div className="grid grid-cols-1 gap-2 font-mono sm:grid-cols-3">
          <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5">
            <div className="text-[10px] text-zinc-500">CACHE ENTRIES</div>
            <div className="mt-0.5 text-sm font-bold text-zinc-100">
              {cacheQ.data?.entries ?? 0} / {cacheQ.data?.maxEntries ?? 500}
            </div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5">
            <div className="text-[10px] text-zinc-500">CACHE HITS</div>
            <div className="mt-0.5 text-sm font-bold text-emerald-400">{cacheQ.data?.hits ?? 0}</div>
          </div>
          <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-2.5">
            <div className="text-[10px] text-zinc-500">MCP ENDPOINT</div>
            <div className="mt-0.5 text-sm font-bold text-red-400">POST /mcp</div>
          </div>
        </div>
        <p className="text-[11px] text-zinc-400">
          Prometheus metrics available at <code className="font-mono text-zinc-200">GET /metrics</code>. Use{' '}
          <code className="font-mono text-zinc-200">model: "auto"</code> for automatic complexity-based routing.
        </p>
      </div>

      {/* Encrypted Backup */}
      <div className="space-y-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-xs">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Download className="h-3.5 w-3.5 text-emerald-400" /> Encrypted Backup (AES-256-GCM)
        </h3>
        <button
          onClick={async () => {
            const res = await apiFetch<{ encryptedBundle: string }>('/api/admin/backup/export');
            setBackupOut(res.encryptedBundle);
            toast.success('Encrypted backup generated');
          }}
          className="omni-press rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs text-zinc-100 hover:bg-zinc-700"
        >
          Export Encrypted Config Bundle
        </button>
        {backupOut && (
          <textarea
            readOnly
            rows={4}
            value={backupOut}
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-2 font-mono text-[10px] text-emerald-300"
          />
        )}
      </div>
    </div>
  );
}
