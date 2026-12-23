import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { MailCheck } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { useSessionEmail, useSessionExpired, useSignedIn } from "@/hooks/use-signed-in";
import { authErrorMessage } from "@/lib/auth-fragment";
import {
  SIGN_IN_NOT_CONFIGURED_MESSAGE,
  passwordRecoveryPending,
  requestPasswordReset,
  safeRedirectPath,
  signInWithPassword,
  signOut,
  signUpWithPassword,
  updatePassword,
} from "@/lib/auth-session";
import { supabaseAuthConfig } from "@/lib/auth-token";

export const Route = createFileRoute("/login")({
  // authError: a code for why an email link (sign-up confirmation, magic link) could not sign
  // in; set by the root route after it strips the auth fragment Supabase redirected back with.
  // Only the fixed line for a known code is shown, never text from the URL.
  // setPassword: the root route signed in from a password-reset link; choose a new password.
  // Honoured only while this tab's session came from that link (passwordRecoveryPending).
  validateSearch: (search: Record<string, unknown>): { redirect?: string; authError?: string; setPassword?: string } => ({
    ...(typeof search.redirect === "string" ? { redirect: search.redirect } : {}),
    ...(typeof search.authError === "string" ? { authError: search.authError } : {}),
    ...(typeof search.setPassword === "string" ? { setPassword: search.setPassword } : {}),
  }),
  head: () => ({ meta: [{ title: "Sign in — MAET" }] }),
  component: LoginPage,
});

type Mode = "sign-in" | "sign-up" | "reset";

const MIN_PASSWORD_LENGTH = 8;

const INPUT_CLASS =
  "w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus:border-primary/60 focus:outline-none disabled:opacity-60";
const PRIMARY_BUTTON =
  "w-full rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50";

function LoginPage() {
  const { redirect, authError, setPassword } = Route.useSearch();
  const destination = safeRedirectPath(redirect);
  const router = useRouter();
  const signedIn = useSignedIn();
  const email = useSessionEmail();
  const expired = useSessionExpired();
  const configured = supabaseAuthConfig() !== null;
  // Read on every render: signed out (as in the server render) it is false without touching
  // sessionStorage, and the reset link sets it before storing the session that re-renders here.
  const recovering = signedIn && passwordRecoveryPending();
  const authErrorLine = authError === undefined ? null : authErrorMessage(authError, email);

  const [mode, setMode] = useState<Mode>("sign-in");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The address a password-reset link was requested for. */
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);
  const [passwordUpdated, setPasswordUpdated] = useState(false);
  // The form is server-rendered; until React handles submit, a native submit would post
  // the password to the page itself. Keep it disabled until hydration.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  // ?setPassword=1 without a reset link opened in this tab: just the signed-in destination.
  const strayPasswordForm = signedIn && !!setPassword && !recovering && !passwordUpdated;
  useEffect(() => {
    if (strayPasswordForm) router.history.replace(destination);
  }, [strayPasswordForm, router, destination]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const address = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    setPending(true);
    setError(null);
    if (mode === "sign-in") {
      const result = await signInWithPassword(address, password);
      if (result.ok) {
        router.history.push(destination);
        return;
      }
      setError(result.message);
    } else if (mode === "reset") {
      const result = await requestPasswordReset(address);
      if (result.ok) setResetSentTo(address.trim());
      else setError(result.message);
    } else {
      const result = await signUpWithPassword(address, password);
      if (result.status === "signed-in") {
        router.history.push(destination);
        return;
      }
      setError(result.message);
    }
    setPending(false);
  };

  const onSetPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    if (password !== String(form.get("confirm") ?? "")) {
      setError("The two passwords do not match.");
      return;
    }
    setPending(true);
    setError(null);
    const result = await updatePassword(password);
    if (result.ok) setPasswordUpdated(true);
    else setError(result.message);
    setPending(false);
  };

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
  };

  let body;
  if (!configured) {
    body = (
      <>
        <h1 className="text-lg font-semibold">Sign in</h1>
        <p role="status" className="mt-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
          {SIGN_IN_NOT_CONFIGURED_MESSAGE} Market research works without an account.
        </p>
        <Link to="/screener" className={`${PRIMARY_BUTTON} mt-4 inline-block text-center`}>
          Open the screener
        </Link>
      </>
    );
  } else if (recovering && setPassword && !passwordUpdated) {
    body = (
      <>
        <h1 className="text-lg font-semibold">Set a new password</h1>
        <p className="mt-1 break-words text-xs text-muted-foreground">{email ? `For ${email}.` : "For the account in your reset link."}</p>
        <form onSubmit={(event) => void onSetPassword(event)} className="mt-4 space-y-3">
          <label className="block text-xs font-medium">
            New password
            <input name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" disabled={!hydrated || pending} className={`${INPUT_CLASS} mt-1`} />
          </label>
          <label className="block text-xs font-medium">
            Confirm new password
            <input name="confirm" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" disabled={!hydrated || pending} className={`${INPUT_CLASS} mt-1`} />
          </label>
          {error ? (
            <p role="alert" className="rounded border border-bear/40 bg-bear/10 px-3 py-2 text-xs text-bear">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={!hydrated || pending} className={PRIMARY_BUTTON}>
            {pending ? "Saving…" : "Save new password"}
          </button>
        </form>
      </>
    );
  } else if (signedIn) {
    body = (
      <>
        <h1 className="text-lg font-semibold">{passwordUpdated ? "Password updated" : "You're signed in"}</h1>
        <p role={passwordUpdated ? "status" : undefined} className="mt-2 break-words text-sm text-muted-foreground">
          {passwordUpdated ? "Your new password is saved and you're signed in." : email ? `Signed in as ${email}.` : "This browser holds a session."}
        </p>
        {authErrorLine && !passwordUpdated ? (
          <p role="alert" className="mt-3 rounded border border-bear/40 bg-bear/10 px-3 py-2 text-xs text-bear">
            {authErrorLine}
          </p>
        ) : null}
        <a href={destination} className={`${PRIMARY_BUTTON} mt-4 inline-block text-center`}>
          Continue
        </a>
        <button
          type="button"
          onClick={() => void signOut()}
          className="mt-2 w-full rounded-md border border-border px-3 py-2 text-sm hover:bg-accent"
        >
          Sign out
        </button>
      </>
    );
  } else if (resetSentTo) {
    body = (
      <>
        <MailCheck aria-hidden="true" className="h-6 w-6 text-primary" />
        <h1 className="mt-3 text-lg font-semibold">Check your email</h1>
        <p role="status" className="mt-2 break-words text-sm text-muted-foreground">
          If <span className="font-medium text-foreground">{resetSentTo}</span> has an account, we sent it a link to reset the password. The link
          brings you back here to choose a new one.
        </p>
        <button
          type="button"
          onClick={() => {
            setResetSentTo(null);
            switchMode("sign-in");
          }}
          className="mt-4 w-full rounded-md border border-border px-3 py-2 text-sm hover:bg-accent"
        >
          Back to sign in
        </button>
      </>
    );
  } else if (mode === "reset") {
    body = (
      <>
        <h1 className="text-lg font-semibold">Reset your password</h1>
        <p className="mt-1 text-xs text-muted-foreground">Enter your account email and we'll send you a link to choose a new password.</p>
        <form method="post" onSubmit={(event) => void onSubmit(event)} className="mt-4 space-y-3">
          <label className="block text-xs font-medium">
            Email
            <input name="email" type="email" required autoComplete="email" disabled={!hydrated || pending} className={`${INPUT_CLASS} mt-1`} />
          </label>
          {error ? (
            <p role="alert" className="rounded border border-bear/40 bg-bear/10 px-3 py-2 text-xs text-bear">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={!hydrated || pending} className={PRIMARY_BUTTON}>
            {pending ? "Sending…" : "Send reset link"}
          </button>
        </form>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          Remembered it?{" "}
          <button type="button" onClick={() => switchMode("sign-in")} disabled={!hydrated} className="font-semibold text-primary hover:underline">
            Sign in
          </button>
        </p>
      </>
    );
  } else {
    const signingIn = mode === "sign-in";
    body = (
      <>
        <h1 className="text-lg font-semibold">{signingIn ? "Sign in" : "Create an account"}</h1>
        <p className="mt-1 text-xs text-muted-foreground">
          {signingIn ? "Your paper account, orders and saved research." : "A paper trading account with virtual cash. No real orders are placed."}
        </p>
        {expired && signingIn ? (
          <p role="status" className="mt-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-400">
            Your session expired. Sign in again to continue.
          </p>
        ) : null}
        {authErrorLine && signingIn ? (
          <p role="alert" className="mt-3 rounded border border-bear/40 bg-bear/10 px-3 py-2 text-xs text-bear">
            {authErrorLine}
          </p>
        ) : null}
        <form method="post" onSubmit={(event) => void onSubmit(event)} className="mt-4 space-y-3">
          <label className="block text-xs font-medium">
            Email
            <input
              name="email"
              type="email"
              required
              autoComplete="email"
              disabled={!hydrated || pending}
              className={`${INPUT_CLASS} mt-1`}
            />
          </label>
          <div>
            <div className="flex items-baseline justify-between">
              <label htmlFor="login-password" className="text-xs font-medium">
                Password
              </label>
              {signingIn ? (
                <button
                  type="button"
                  onClick={() => switchMode("reset")}
                  disabled={!hydrated}
                  className="text-xs text-primary hover:underline"
                >
                  Forgot password?
                </button>
              ) : null}
            </div>
            <input
              id="login-password"
              name="password"
              type="password"
              required
              minLength={signingIn ? undefined : MIN_PASSWORD_LENGTH}
              autoComplete={signingIn ? "current-password" : "new-password"}
              disabled={!hydrated || pending}
              className={`${INPUT_CLASS} mt-1`}
            />
            {signingIn ? null : <p className="mt-1 text-[11px] text-muted-foreground">At least {MIN_PASSWORD_LENGTH} characters.</p>}
          </div>
          {error ? (
            <p role="alert" className="rounded border border-bear/40 bg-bear/10 px-3 py-2 text-xs text-bear">
              {error}
            </p>
          ) : null}
          <button type="submit" disabled={!hydrated || pending} className={PRIMARY_BUTTON}>
            {pending ? (signingIn ? "Signing in…" : "Creating account…") : signingIn ? "Sign in" : "Create account"}
          </button>
        </form>
        <p className="mt-4 text-center text-xs text-muted-foreground">
          {signingIn ? "New to MAET? " : "Already have an account? "}
          <button
            type="button"
            onClick={() => switchMode(signingIn ? "sign-up" : "sign-in")}
            disabled={!hydrated}
            className="font-semibold text-primary hover:underline"
          >
            {signingIn ? "Create an account" : "Sign in"}
          </button>
        </p>
      </>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex h-14 max-w-5xl items-center px-4 sm:px-6">
          <Link to="/" aria-label="MAET home" className="text-base font-semibold tracking-[0.16em]">
            MAET
          </Link>
          <Link to="/screener" className="ml-auto text-xs text-muted-foreground hover:text-foreground">
            Continue without an account
          </Link>
        </div>
      </header>
      <main className="flex flex-1 items-start justify-center px-4 py-10 sm:items-center">
        <section aria-label="Account" className="w-full max-w-sm rounded-lg border border-border bg-panel p-6">
          {body}
        </section>
      </main>
    </div>
  );
}
