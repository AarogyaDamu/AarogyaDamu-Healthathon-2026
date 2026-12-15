import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, Clock, Lock, Mail, ShieldCheck } from 'lucide-react';
import { ApiError, activateClinicAccount } from '../api/client';
import { useAuth } from '../context/AuthContext';

export default function AuthPage() {
  const { login, authenticating, slowAuthWait, sessionNotice, clearSessionNotice } = useAuth();
  const [activationMode, setActivationMode] = useState(false);
  const [activationToken, setActivationToken] = useState('');
  const [activationNotice, setActivationNotice] = useState<string | null>(null);
  const [activating, setActivating] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const searchParams = new URLSearchParams(window.location.search);
      const tokenParam = searchParams.get('activate');
      const emailParam = searchParams.get('email');
      if (tokenParam) {
        setActivationToken(tokenParam);
        setActivationMode(true);
      }
      if (emailParam) {
        setEmail(emailParam);
      }
    }
  }, []);

  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setTimeout(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldownSeconds]);

  const handleAuthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submittingRef.current || authenticating || cooldownSeconds > 0) {
      return;
    }
    setError(null);
    clearSessionNotice();
    const normalizedEmail = email.trim().toLowerCase();

    if (activationMode) {
      if (!activationToken.trim() || activationToken.trim().length < 16) {
        setError('Enter the valid single-use clinic activation token.');
        return;
      }
      if (password.length < 10) {
        setError('New password must be at least 10 characters long.');
        return;
      }
      submittingRef.current = true;
      setActivating(true);
      try {
        const activated = await activateClinicAccount({
          token: activationToken.trim(),
          password,
          ...(normalizedEmail ? { email: normalizedEmail } : {}),
        });
        if (activated.email) setEmail(activated.email);
        setPassword('');
        setActivationToken('');
        setActivationMode(false);
        setActivationNotice('Clinic account activated. Sign in with your email and newly set password.');
      } catch (actErr) {
        setError(actErr instanceof Error ? actErr.message : 'Unable to activate clinic account.');
      } finally {
        setActivating(false);
        submittingRef.current = false;
      }
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }

    submittingRef.current = true;
    try {
      await login(normalizedEmail, password);
    } catch (authError) {
      if (authError instanceof ApiError && authError.status === 429) {
        const waitSecs = authError.retryAfterSeconds ?? 60;
        setCooldownSeconds(waitSecs);
        setError(`Too many login attempts. Please wait ${waitSecs} seconds before trying again.`);
      } else if (authError instanceof ApiError && (authError.status === 408 || authError.status === 0)) {
        setError(
          authError.status === 408
            ? 'The server took longer than 65 seconds to wake up and respond. Your credentials were not rejected — please try again in a few seconds.'
            : 'Unable to reach Diabetes Care services. Check your network connection or API availability and try again.',
        );
      } else {
        setError(authError instanceof Error ? authError.message : 'Unable to authenticate.');
      }
    } finally {
      submittingRef.current = false;
    }
  };

  const busy = authenticating;

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 py-10 text-slate-100">
      <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-7 shadow-2xl sm:p-9">
        <div className="mb-7 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-white p-2 shadow-lg ring-1 ring-teal-500/30">
            <img
              src="/diabetes_care_logo.svg"
              alt="Diabetes Care logo"
              className="h-10 w-10 object-contain"
            />
          </div>
          <p className="mt-4 text-xs font-bold uppercase tracking-[0.18em] text-teal-300">Diabetes Care</p>
          <h1 className="mt-1 text-2xl font-bold text-white">Doctor Workstation</h1>
          <p className="mt-1.5 text-xs font-medium text-teal-200/80">
            Your Personal Diabetes Management Companion
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Secure access for approved clinical accounts.
          </p>
        </div>

        {sessionNotice && !error && (
          <div
            role="status"
            className="mb-5 flex items-start justify-between gap-2 rounded-lg border border-amber-900 bg-amber-950/60 p-3 text-sm text-amber-200"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
              <span>{sessionNotice}</span>
            </div>
            <button
              type="button"
              onClick={clearSessionNotice}
              className="text-xs text-amber-400 hover:text-amber-200 font-semibold"
            >
              Dismiss
            </button>
          </div>
        )}

        {(error || cooldownSeconds > 0) && (
          <div role="alert" className="mb-5 flex items-start gap-2 rounded-lg border border-rose-900 bg-rose-950/50 p-3 text-sm text-rose-200">
            {cooldownSeconds > 0 ? (
              <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            ) : (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            )}
            <span>
              {cooldownSeconds > 0
                ? `Too many login attempts. Please wait ${cooldownSeconds} seconds before trying again.`
                : error}
            </span>
          </div>
        )}

        {slowAuthWait && busy && (
          <div role="status" aria-live="polite" className="mb-5 flex items-center gap-2.5 rounded-lg border border-teal-800/80 bg-teal-950/60 p-3 text-xs font-medium text-teal-200">
            <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-teal-400 border-t-transparent" />
            <span>Connecting to Diabetes Care services… First request may take a few seconds while cloud services wake up.</span>
          </div>
        )}

        <div className="mb-5">
          <h2 className="text-base font-semibold text-white">
            {activationMode ? 'Activate Clinic Account' : 'Doctor Login'}
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            {activationMode
              ? 'Set your personal password using the single-use invitation token provided by your clinic.'
              : 'Access is restricted to verified doctor accounts provisioned by an administrator.'}
          </p>
        </div>

        {activationNotice && (
          <div role="status" className="mb-5 rounded-lg border border-emerald-800 bg-emerald-950/60 p-3 text-xs text-emerald-200">
            {activationNotice}
          </div>
        )}

        <form onSubmit={handleAuthSubmit} className="space-y-4" noValidate>
          {activationMode && (
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300" htmlFor="activation-token">
                Single-Use Invitation Token
              </label>
              <input
                id="activation-token"
                name="activation-token"
                type="text"
                required
                placeholder="Paste invitation token"
                value={activationToken}
                onChange={(event) => setActivationToken(event.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-sm font-mono text-white placeholder:text-slate-600 outline-none focus:border-teal-500"
              />
            </div>
          )}
          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300" htmlFor="doctor-email">Email address</label>
            <div className="relative">
              <Mail className="absolute left-3 top-3 h-4 w-4 text-slate-500" aria-hidden="true" />
              <input
                id="doctor-email"
                name="doctor-email"
                type="email"
                required
                autoComplete="username"
                placeholder="doctor@hospital.org"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  clearSessionNotice();
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3 text-sm text-white placeholder:text-slate-600 outline-none focus:border-teal-500"
              />
            </div>
          </div>

          <div>
            <label className="mb-1.5 block text-xs font-semibold text-slate-300" htmlFor="doctor-password">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-3 h-4 w-4 text-slate-500" aria-hidden="true" />
              <input
                id="doctor-password"
                name="doctor-password"
                type="password"
                required
                minLength={8}
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                  clearSessionNotice();
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2.5 pl-10 pr-3 text-sm text-white placeholder:text-slate-600 outline-none focus:border-teal-500"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={busy || activating || cooldownSeconds > 0}
            className="w-full rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-bold text-white shadow-lg shadow-teal-950/40 transition hover:bg-teal-600 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cooldownSeconds > 0
              ? `Wait ${cooldownSeconds}s to retry`
              : activating
                ? 'Activating clinic account…'
                : activationMode
                  ? 'Set Password & Activate Account'
                  : authenticating
                    ? (slowAuthWait ? 'Connecting to Diabetes Care services…' : 'Verifying account…')
                    : 'Sign in to Doctor Workstation'}
          </button>

          <div className="text-center">
            <button
              type="button"
              onClick={() => {
                setError(null);
                setActivationNotice(null);
                setActivationMode((prev) => !prev);
              }}
              className="text-xs font-medium text-teal-300 hover:text-teal-200 underline underline-offset-4"
            >
              {activationMode ? 'Back to Doctor Login' : 'Have a clinic invitation token? Activate account'}
            </button>
          </div>
        </form>

        <div className="mt-6 flex items-start gap-2 border-t border-slate-800 pt-4 text-[11px] leading-relaxed text-slate-500">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-teal-400" aria-hidden="true" />
          <span>Only accounts verified by the Diabetes Care API as doctors can access this application.</span>
        </div>
      </section>
    </main>
  );
}
