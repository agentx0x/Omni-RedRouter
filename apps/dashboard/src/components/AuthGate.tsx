import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Loader2, Lock, ShieldCheck, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, apiFetch, type AuthStatusResponse } from '../lib/api';

export function AuthGate({
  status,
  onAuthenticated,
}: {
  status: AuthStatusResponse;
  onAuthenticated: () => void;
}) {
  const isSetup = status.needsSetup;
  const [username, setUsername] = useState(isSetup ? 'admin' : '');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [setupToken, setSetupToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [needsTotp, setNeedsTotp] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    const cleanUser = username.trim();
    if (!cleanUser) {
      setErrorMsg('Enter your username.');
      return;
    }

    if (isSetup) {
      if (password.length < 8) {
        setErrorMsg('Password must be at least 8 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('Passwords do not match.');
        return;
      }
      if (status.setupTokenRequired && !setupToken.trim()) {
        setErrorMsg('Enter the one-time setup token printed in the gateway console.');
        return;
      }
      setSubmitting(true);
      try {
        await apiFetch('/api/auth/setup', {
          method: 'POST',
          body: JSON.stringify({
            username: cleanUser,
            password,
            setupToken: setupToken.trim() || undefined,
          }),
        });
        toast.success('Admin account created. Gateway control plane is now locked.');
        onAuthenticated();
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Setup failed');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!password) {
      setErrorMsg('Enter your password.');
      return;
    }

    setSubmitting(true);
    try {
      await apiFetch('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({
          username: cleanUser,
          password,
          totpCode: totpCode.trim() || undefined,
        }),
      });
      toast.success(`Signed in as ${cleanUser}`);
      onAuthenticated();
    } catch (err) {
      if (err instanceof ApiError && err.totpRequired) {
        setNeedsTotp(true);
        setErrorMsg(totpCode.trim() ? err.message : 'Enter the 6-digit code from your authenticator app.');
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Sign-in failed');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--omni-bg)] px-4 py-10 text-zinc-100">
      <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600/15 text-red-500 ring-1 ring-red-500/30">
            <Zap className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-base font-semibold tracking-tight text-zinc-50">Omni-RedRouter</h1>
            <p className="text-xs text-zinc-400">
              {isSetup ? 'Initial Admin Setup · Zero-Bypass Protection' : 'Sign in to Command Center'}
            </p>
          </div>
        </div>

        {isSetup && (
          <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2.5 text-xs text-emerald-200">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
            <span>
              Create your primary Admin account to unlock the dashboard. Every admin route, backup, and tunnel control
              stays locked behind this account.
            </span>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3.5">
          <div>
            <label htmlFor="auth-user" className="block text-xs font-medium text-zinc-300">
              Username
            </label>
            <input
              id="auth-user"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-red-500/60"
            />
          </div>

          <div>
            <label htmlFor="auth-pass" className="block text-xs font-medium text-zinc-300">
              Password {isSetup && <span className="text-zinc-500">(min 8 chars)</span>}
            </label>
            <div className="relative mt-1.5">
              <input
                id="auth-pass"
                type={showPassword ? 'text' : 'password'}
                autoComplete={isSetup ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pr-9 pl-3 text-sm text-zinc-100 outline-none focus:border-red-500/60"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? 'Hide password' : 'Show password'}
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {isSetup && (
            <div>
              <label htmlFor="auth-confirm" className="block text-xs font-medium text-zinc-300">
                Confirm password
              </label>
              <input
                id="auth-confirm"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="••••••••"
                className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}

          {isSetup && status.setupTokenRequired && (
            <div>
              <label htmlFor="auth-setup-token" className="block text-xs font-medium text-zinc-300">
                One-time setup token
              </label>
              <input
                id="auth-setup-token"
                value={setupToken}
                onChange={(e) => setSetupToken(e.target.value)}
                placeholder="Printed in gateway startup console"
                className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}

          {!isSetup && needsTotp && (
            <div>
              <label htmlFor="auth-totp" className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                <KeyRound className="h-3.5 w-3.5 text-red-400" />
                Authenticator 2FA code
              </label>
              <input
                id="auth-totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value.replace(/[^0-9]/g, ''))}
                placeholder="123456"
                className="mt-1.5 w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 font-mono text-sm tracking-widest text-zinc-100 outline-none focus:border-red-500/60"
              />
            </div>
          )}

          {errorMsg && (
            <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="omni-press inline-flex w-full items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-red-500 disabled:opacity-50"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
            {isSetup ? 'Create Admin & Lock Gateway' : needsTotp ? 'Verify 2FA & Sign In' : 'Sign In'}
          </button>
        </form>

        <div className="mt-4 flex items-center justify-between border-t border-zinc-800 pt-3 text-[11px] text-zinc-500">
          <span>Session: HttpOnly · SameSite=Strict</span>
          <span className="font-mono">{status.plane}</span>
        </div>
      </div>
    </div>
  );
}
