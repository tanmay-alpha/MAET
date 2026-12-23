import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import {
  SIGN_IN_NOT_CONFIGURED_MESSAGE,
  clearQueriesOnSessionChange,
  consumeAuthRedirect,
  requestPasswordReset,
  updatePassword,
  goTrueErrorMessage,
  passwordRecoveryPending,
  safeRedirectPath,
  signInWithPassword,
  signOut,
  signUpWithPassword,
} from "./auth-session";
import { hasStoredSession, sessionEndedByExpiry, storeSession, storedSessionEmail, storedSessionIdentity } from "./auth-token";
import { MemoryStorage } from "@/test-utils/memory-storage";

// The code reads import.meta.env (Vite inlines it); in Bun it starts as process.env, but other
// test files may replace process.env, so tests set the object the code actually reads.
const testEnv = import.meta.env as Record<string, string | undefined>;

const SUPABASE_URL = "https://abcd1234.supabase.co";
const ANON_KEY = "anon-key";
const SESSION_KEY = "sb-abcd1234-auth-token";

interface Call {
  url: string;
  init: RequestInit | undefined;
}

describe("Supabase email + password auth", () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalEnv = { url: testEnv.VITE_SUPABASE_URL, key: testEnv.VITE_SUPABASE_ANON_KEY };
  let storage: MemoryStorage;
  let calls: Call[];
  let respond: (url: string) => Response | Promise<Response>;

  beforeEach(() => {
    storage = new MemoryStorage();
    globalThis.window = {
      localStorage: storage,
      sessionStorage: new MemoryStorage(),
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as Window & typeof globalThis;
    testEnv.VITE_SUPABASE_URL = `${SUPABASE_URL}/`;
    testEnv.VITE_SUPABASE_ANON_KEY = ANON_KEY;
    calls = [];
    respond = () => new Response(null, { status: 500 });
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return respond(String(url));
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    testEnv.VITE_SUPABASE_URL = originalEnv.url;
    testEnv.VITE_SUPABASE_ANON_KEY = originalEnv.key;
    if (originalEnv.url === undefined) delete testEnv.VITE_SUPABASE_URL;
    if (originalEnv.key === undefined) delete testEnv.VITE_SUPABASE_ANON_KEY;
  });

  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const goTrueSession = (email = "trader@example.com") => ({
    access_token: "access-1",
    refresh_token: "refresh-1",
    token_type: "bearer",
    expires_in: 3600,
    user: { id: "user-1", email },
  });

  test("a correct password stores the session where supabase-js keeps it, replacing any other", async () => {
    storage.setItem("supabase.auth.token", JSON.stringify({ currentSession: { access_token: "someone-else" } }));
    respond = () => json(200, goTrueSession());

    expect(await signInWithPassword("  trader@example.com ", "hunter22")).toEqual({ ok: true });

    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${SUPABASE_URL}/auth/v1/token?grant_type=password`);
    expect(calls[0]!.init?.method).toBe("POST");
    expect((calls[0]!.init?.headers as Record<string, string>).apikey).toBe(ANON_KEY);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ email: "trader@example.com", password: "hunter22" });

    // The legacy key is read first, so leaving it would sign the user in as someone else.
    expect(storage.getItem("supabase.auth.token")).toBeNull();
    const stored = JSON.parse(storage.getItem(SESSION_KEY)!);
    expect(stored.access_token).toBe("access-1");
    expect(stored.refresh_token).toBe("refresh-1");
    // expires_at is derived from expires_in when GoTrue omits it, so the token gets refreshed in time.
    expect(stored.expires_at).toBeGreaterThan(Date.now() / 1000 + 3500);
    expect(stored.expires_at).toBeLessThanOrEqual(Date.now() / 1000 + 3600);
    expect(hasStoredSession()).toBe(true);
    expect(storedSessionEmail()).toBe("trader@example.com");
  });

  test("a wrong password says so and stores nothing", async () => {
    respond = () => json(400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
    expect(await signInWithPassword("trader@example.com", "wrong")).toEqual({
      ok: false,
      message: "Incorrect email or password.",
    });
    expect(storage.length).toBe(0);
    expect(hasStoredSession()).toBe(false);
  });

  test("a 200 without tokens is not treated as a session", async () => {
    respond = () => json(200, { user: { id: "x" } });
    const result = await signInWithPassword("trader@example.com", "pw");
    expect(result.ok).toBe(false);
    expect(storage.length).toBe(0);
  });

  test("an unreachable sign-in service is reported, not thrown", async () => {
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await signInWithPassword("trader@example.com", "pw")).toEqual({
      ok: false,
      message: "Could not reach the sign-in service. Check your connection and try again.",
    });
  });

  test("without a configured project nothing is sent and the form says sign-in is not configured", async () => {
    delete testEnv.VITE_SUPABASE_URL;
    expect(await signInWithPassword("trader@example.com", "pw")).toEqual({ ok: false, message: SIGN_IN_NOT_CONFIGURED_MESSAGE });
    expect(await signUpWithPassword("trader@example.com", "pw")).toEqual({ status: "error", message: SIGN_IN_NOT_CONFIGURED_MESSAGE });
    expect(calls).toHaveLength(0);
  });

  test("sign-up creates the account through the backend, then signs in with the same password", async () => {
    respond = (url) => (url.endsWith("/api/auth/signup") ? json(201, { ok: true }) : json(200, goTrueSession("new@example.com")));
    expect(await signUpWithPassword(" new@example.com", "secret1")).toEqual({ status: "signed-in" });

    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toEndWith("/api/auth/signup");
    expect(calls[0]!.init?.method).toBe("POST");
    // The backend uses its own service key; the browser sends no Supabase credentials there.
    expect(calls[0]!.init?.headers).toEqual({ "content-type": "application/json" });
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ email: "new@example.com", password: "secret1" });
    expect(calls[1]!.url).toBe(`${SUPABASE_URL}/auth/v1/token?grant_type=password`);
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ email: "new@example.com", password: "secret1" });
    expect(storedSessionEmail()).toBe("new@example.com");
  });

  test("sign-up shows the backend's message and does not try to sign in when it is refused", async () => {
    respond = () => json(409, { message: "An account with this email already exists. Sign in instead." });
    expect(await signUpWithPassword("trader@example.com", "secret1")).toEqual({
      status: "error",
      message: "An account with this email already exists. Sign in instead.",
    });
    expect(calls).toHaveLength(1);
    expect(hasStoredSession()).toBe(false);
  });

  test("sign-up failures without a message fall back to one from the status", async () => {
    respond = () => new Response("<html>Bad Gateway</html>", { status: 502 });
    expect(await signUpWithPassword("new@example.com", "secret1")).toEqual({
      status: "error",
      message: "The sign-up service is unavailable (HTTP 502). Try again later.",
    });
    respond = () => new Response(null, { status: 429 });
    expect(await signUpWithPassword("new@example.com", "secret1")).toEqual({
      status: "error",
      message: "Too many attempts. Wait a minute and try again.",
    });
  });

  test("sign-up reports an unreachable backend", async () => {
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await signUpWithPassword("new@example.com", "secret1")).toEqual({
      status: "error",
      message: "Could not reach the sign-in service. Check your connection and try again.",
    });
  });

  test("sign-up says so when the account was created but signing in failed", async () => {
    respond = (url) =>
      url.endsWith("/api/auth/signup")
        ? json(201, { ok: true })
        : json(400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
    expect(await signUpWithPassword("new@example.com", "secret1")).toEqual({
      status: "error",
      message: "Your account was created, but signing in failed: Incorrect email or password.",
    });
    expect(hasStoredSession()).toBe(false);
  });

  test("sign-out forgets every stored session at once and revokes the old one with its token", async () => {
    storeSession({ access_token: "access-1", refresh_token: "refresh-1", expires_in: 3600 });
    storage.setItem("sb-other-auth-token", JSON.stringify({ access_token: "stale" }));
    let storedWhileRevoking: string | null = "unset";
    respond = () => {
      storedWhileRevoking = storage.getItem(SESSION_KEY);
      return new Response(null, { status: 204 });
    };

    await signOut();

    expect(hasStoredSession()).toBe(false);
    expect(storage.length).toBe(0);
    expect(storedWhileRevoking).toBeNull();
    expect(calls[0]!.url).toBe(`${SUPABASE_URL}/auth/v1/logout?scope=local`);
    expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe("Bearer access-1");
  });

  test("sign-out works offline", async () => {
    storeSession({ access_token: "access-1", refresh_token: "refresh-1" });
    respond = () => {
      throw new TypeError("Failed to fetch");
    };
    await signOut();
    expect(hasStoredSession()).toBe(false);
  });

  test("sign-out of an idle-expired session refreshes first, then revokes with the new token", async () => {
    storeSession({ access_token: "expired-access", refresh_token: "refresh-1", expires_at: Math.floor(Date.now() / 1000) - 60 });
    let storedWhileRevoking: string | null = "unset";
    respond = (url) => {
      if (url.includes("grant_type=refresh_token")) {
        return json(200, { access_token: "fresh-access", refresh_token: "refresh-2", expires_in: 3600 });
      }
      storedWhileRevoking = storage.getItem(SESSION_KEY);
      return new Response(null, { status: 204 });
    };

    await signOut();

    expect(calls.map(({ url }) => url)).toEqual([
      `${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
      `${SUPABASE_URL}/auth/v1/logout?scope=local`,
    ]);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ refresh_token: "refresh-1" });
    expect((calls[1]!.init?.headers as Record<string, string>).authorization).toBe("Bearer fresh-access");
    // The refreshed session is forgotten locally before the revocation goes out.
    expect(storedWhileRevoking).toBeNull();
    expect(storage.length).toBe(0);
  });

  test("sign-out whose refresh token was already revoked skips /logout and does not say 'expired'", async () => {
    storeSession({ access_token: "expired-access", refresh_token: "revoked", expires_at: Math.floor(Date.now() / 1000) - 60 });
    respond = () => json(400, { error_code: "refresh_token_not_found", msg: "Invalid Refresh Token" });

    await signOut();

    expect(calls.map(({ url }) => url)).toEqual([`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`]);
    expect(storage.length).toBe(0);
    expect(sessionEndedByExpiry()).toBe(false);
  });

  describe("consumeAuthRedirect", () => {
    function landOn(url: string) {
      const parsed = new URL(url, "https://maet.example");
      Object.assign(window, { location: { pathname: parsed.pathname, search: parsed.search, hash: parsed.hash } });
    }
    const replaced: string[] = [];
    const replaceUrl = (pathAndSearch: string) => void replaced.push(pathAndSearch);
    beforeEach(() => void (replaced.length = 0));

    test("stores a confirmed sign-up's session after GoTrue vouches for the token, and strips it from the URL first", async () => {
      landOn("/dashboard?tab=1#access_token=link-access&refresh_token=link-refresh&expires_in=3600&token_type=bearer&type=signup");
      let strippedBeforeCheck = false;
      respond = () => {
        strippedBeforeCheck = replaced.length === 1;
        return json(200, { id: "user-9", email: "new@example.com", aud: "authenticated" });
      };

      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "signed-in" });

      expect(replaced).toEqual(["/dashboard?tab=1"]);
      expect(strippedBeforeCheck).toBe(true);
      expect(calls[0]!.url).toBe(`${SUPABASE_URL}/auth/v1/user`);
      expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe("Bearer link-access");
      const stored = JSON.parse(storage.getItem(SESSION_KEY)!);
      expect(stored).toMatchObject({ access_token: "link-access", refresh_token: "link-refresh", user: { id: "user-9", email: "new@example.com" } });
      expect(stored.expires_at).toBeGreaterThan(Date.now() / 1000 + 3500);
      expect(storedSessionIdentity()).toBe("user-9");
    });

    test("a token GoTrue rejects is stripped but not stored", async () => {
      landOn("/#access_token=forged&refresh_token=forged");
      respond = () => json(401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "error", code: "invalid_link" });
      expect(replaced).toEqual(["/"]);
      expect(hasStoredSession()).toBe(false);
    });

    test("an error fragment is stripped and reported without any request", async () => {
      landOn("/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired");
      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "error", code: "otp_expired" });
      expect(replaced).toEqual(["/"]);
      expect(calls).toHaveLength(0);
    });

    test("a password-reset link signs in and asks for a new password", async () => {
      landOn("/login#access_token=reset-access&refresh_token=reset-refresh&expires_in=3600&token_type=bearer&type=recovery");
      respond = () => json(200, { id: "user-3", email: "forgot@example.com", aud: "authenticated" });
      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "password-recovery" });
      expect(replaced).toEqual(["/login"]);
      expect(storedSessionIdentity()).toBe("user-3");
      expect(passwordRecoveryPending()).toBe(true);
    });

    test("a link for a different user does not replace the session this tab is signed in to", async () => {
      storeSession({ ...goTrueSession("a@example.com"), expires_at: Math.floor(Date.now() / 1000) + 3600 });
      landOn("/dashboard#access_token=b-access&refresh_token=b-refresh&expires_in=3600&token_type=bearer&type=magiclink");
      respond = () => json(200, { id: "user-b", email: "b@example.com", aud: "authenticated" });

      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "error", code: "other_account" });
      expect(replaced).toEqual(["/dashboard"]);
      expect(storedSessionIdentity()).toBe("user-1");
      expect(storedSessionEmail()).toBe("a@example.com");
      expect(JSON.parse(storage.getItem(SESSION_KEY)!).access_token).toBe("access-1");
    });

    test("a password-reset link for a different user does not open the new-password form", async () => {
      storeSession({ ...goTrueSession("a@example.com"), expires_at: Math.floor(Date.now() / 1000) + 3600 });
      landOn("/login#access_token=b-access&refresh_token=b-refresh&expires_in=3600&token_type=bearer&type=recovery");
      respond = () => json(200, { id: "user-b", email: "b@example.com", aud: "authenticated" });

      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "error", code: "other_account" });
      expect(storedSessionIdentity()).toBe("user-1");
      expect(passwordRecoveryPending()).toBe(false);
    });

    test("a link for the user already signed in replaces the session as before", async () => {
      storeSession({ ...goTrueSession("a@example.com"), expires_at: Math.floor(Date.now() / 1000) + 3600 });
      landOn("/#access_token=new-access&refresh_token=new-refresh&expires_in=3600&token_type=bearer&type=recovery");
      respond = () => json(200, { id: "user-1", email: "a@example.com", aud: "authenticated" });

      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "password-recovery" });
      expect(JSON.parse(storage.getItem(SESSION_KEY)!).access_token).toBe("new-access");
      expect(passwordRecoveryPending()).toBe(true);
    });

    test("an ordinary anchor is left in place", async () => {
      landOn("/#paper");
      expect(await consumeAuthRedirect(replaceUrl)).toEqual({ kind: "none" });
      expect(replaced).toEqual([]);
      expect(calls).toHaveLength(0);
    });
  });

  describe("passwordRecoveryPending", () => {
    const recover = async () => {
      Object.assign(window, { location: { pathname: "/login", search: "", hash: "#access_token=r-access&refresh_token=r-refresh&expires_in=3600&type=recovery" } });
      respond = () => json(200, { id: "user-1", email: "trader@example.com", aud: "authenticated" });
      expect(await consumeAuthRedirect(() => {})).toEqual({ kind: "password-recovery" });
    };

    test("a session signed in any other way may not use the new-password form", async () => {
      respond = () => json(200, goTrueSession());
      expect(await signInWithPassword("trader@example.com", "hunter22")).toEqual({ ok: true });
      expect(passwordRecoveryPending()).toBe(false);

      Object.assign(window, { location: { pathname: "/", search: "", hash: "#access_token=l-access&refresh_token=l-refresh&expires_in=3600&type=magiclink" } });
      respond = () => json(200, { id: "user-1", email: "trader@example.com" });
      expect(await consumeAuthRedirect(() => {})).toEqual({ kind: "signed-in" });
      expect(passwordRecoveryPending()).toBe(false);
    });

    test("is consumed once the new password is saved", async () => {
      await recover();
      respond = () => json(200, { id: "user-1" });
      expect(await updatePassword("n3w-passw0rd")).toEqual({ ok: true });
      expect(passwordRecoveryPending()).toBe(false);
    });

    test("is kept when saving the new password fails", async () => {
      await recover();
      respond = () => json(422, { code: 422, error_code: "same_password" });
      expect((await updatePassword("hunter22")).ok).toBe(false);
      expect(passwordRecoveryPending()).toBe(true);
    });

    test("ends with sign-out, and does not carry over to the next session", async () => {
      await recover();
      respond = () => new Response(null, { status: 204 });
      await signOut();
      expect(passwordRecoveryPending()).toBe(false);
      respond = () => json(200, goTrueSession());
      expect(await signInWithPassword("trader@example.com", "hunter22")).toEqual({ ok: true });
      expect(passwordRecoveryPending()).toBe(false);
    });

    test("does not follow the session to another user", async () => {
      await recover();
      // Another tab signs in as someone else; localStorage is shared, sessionStorage is not.
      storeSession({ ...goTrueSession("other@example.com"), user: { id: "user-2", email: "other@example.com" }, expires_at: Math.floor(Date.now() / 1000) + 3600 });
      expect(passwordRecoveryPending()).toBe(false);
    });

  });

  describe("password reset", () => {
    test("requests a reset email that returns to /login on this origin", async () => {
      Object.assign(window, { location: { origin: "https://maet.example" } });
      respond = () => json(200, {});
      expect(await requestPasswordReset("  forgot@example.com ")).toEqual({ ok: true });
      expect(calls[0]!.url).toBe(`${SUPABASE_URL}/auth/v1/recover?redirect_to=${encodeURIComponent("https://maet.example/login")}`);
      expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ email: "forgot@example.com" });
    });

    test("a rate-limited reset request explains what to do", async () => {
      respond = () => json(429, { code: 429, error_code: "over_email_send_rate_limit", msg: "email rate limit exceeded" });
      expect(await requestPasswordReset("forgot@example.com")).toEqual({ ok: false, message: "Too many attempts. Wait a minute and try again." });
    });

    test("sets the new password with the reset session's token", async () => {
      storeSession({ ...goTrueSession("forgot@example.com"), access_token: "reset-access", expires_at: Math.floor(Date.now() / 1000) + 3600 });
      respond = () => json(200, { id: "user-1" });
      expect(await updatePassword("n3w-passw0rd")).toEqual({ ok: true });
      expect(calls[0]!.url).toBe(`${SUPABASE_URL}/auth/v1/user`);
      expect(calls[0]!.init?.method).toBe("PUT");
      expect((calls[0]!.init?.headers as Record<string, string>).authorization).toBe("Bearer reset-access");
      expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ password: "n3w-passw0rd" });
    });

    test("reusing the old password is reported plainly", async () => {
      storeSession({ ...goTrueSession(), expires_at: Math.floor(Date.now() / 1000) + 3600 });
      respond = () => json(422, { code: 422, error_code: "same_password", msg: "New password should be different from the old password." });
      expect(await updatePassword("hunter22")).toEqual({ ok: false, message: "Choose a password different from your current one." });
    });
  });
});

describe("goTrueErrorMessage", () => {
  test("maps current and legacy GoTrue error shapes to what the user should do", () => {
    expect(goTrueErrorMessage(400, { error: "invalid_grant", error_description: "Invalid login credentials" })).toBe(
      "Incorrect email or password.",
    );
    expect(goTrueErrorMessage(400, { error_code: "email_not_confirmed", msg: "Email not confirmed" })).toBe(
      "Confirm your email address first: open the link in the email we sent you.",
    );
    expect(goTrueErrorMessage(429, { error_code: "over_email_send_rate_limit", msg: "email rate limit exceeded" })).toBe(
      "Too many attempts. Wait a minute and try again.",
    );
    expect(goTrueErrorMessage(429, null)).toBe("Too many attempts. Wait a minute and try again.");
    expect(goTrueErrorMessage(503, "<html>")).toBe("The sign-in service is unavailable (HTTP 503). Try again later.");
    expect(goTrueErrorMessage(422, { error_code: "weak_password", msg: "Password should be at least 6 characters." })).toBe(
      "Password should be at least 6 characters.",
    );
    expect(goTrueErrorMessage(418, {})).toBe("Sign-in failed (HTTP 418).");
  });
});

describe("safeRedirectPath", () => {
  test("keeps same-origin paths with their query and hash", () => {
    expect(safeRedirectPath("/orders")).toBe("/orders");
    expect(safeRedirectPath("/chart/RELIANCE?tf=5m#x")).toBe("/chart/RELIANCE?tf=5m#x");
  });

  test("falls back for anything that could leave the app or loop back to /login", () => {
    for (const value of [
      undefined,
      42,
      "",
      "orders",
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "javascript:alert(1)",
      "/login",
      "/login?redirect=/orders",
    ]) {
      expect(safeRedirectPath(value)).toBe("/dashboard");
    }
  });

  test("whatever the input, the result resolves on the app's own origin", () => {
    // mulberry32 over an alphabet rich in URL syntax and control characters.
    let state = 1110;
    const random = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const alphabet = ["/", "\\", ":", ".", "@", "?", "#", "%", "a", "e", "v", "l", "\t", "\n", "\r", "\u0000", " ", "http", "//"];
    const origin = "https://maet.example";
    for (let run = 0; run < 5_000; run++) {
      const length = Math.floor(random() * 10);
      const candidate = Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join("");
      const result = safeRedirectPath(candidate);
      expect(new URL(result, origin).origin).toBe(origin);
      expect(result === "/dashboard" || result === candidate).toBe(true);
    }
  });
});

describe("clearQueriesOnSessionChange", () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalEnv = { url: testEnv.VITE_SUPABASE_URL, key: testEnv.VITE_SUPABASE_ANON_KEY };

  beforeEach(() => {
    globalThis.window = {
      localStorage: new MemoryStorage(),
      sessionStorage: new MemoryStorage(),
      addEventListener: () => {},
      removeEventListener: () => {},
    } as unknown as Window & typeof globalThis;
    testEnv.VITE_SUPABASE_URL = SUPABASE_URL;
    testEnv.VITE_SUPABASE_ANON_KEY = ANON_KEY;
    globalThis.fetch = mock(async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    testEnv.VITE_SUPABASE_URL = originalEnv.url;
    testEnv.VITE_SUPABASE_ANON_KEY = originalEnv.key;
    if (originalEnv.url === undefined) delete testEnv.VITE_SUPABASE_URL;
    if (originalEnv.key === undefined) delete testEnv.VITE_SUPABASE_ANON_KEY;
  });

  test("clears cached queries when the user changes, never on a token refresh of the same user", async () => {
    storeSession({ access_token: "a1", refresh_token: "r1", user: { id: "alice" } });
    let clears = 0;
    const stop = clearQueriesOnSessionChange({ clear: () => void clears++ });

    storeSession({ access_token: "a2", refresh_token: "r2", user: { id: "alice" } });
    expect(clears).toBe(0);

    await signOut();
    expect(clears).toBe(1);

    storeSession({ access_token: "b1", refresh_token: "r3", user: { id: "bob" } });
    expect(clears).toBe(2);

    storeSession({ access_token: "c1", refresh_token: "r4", user: { id: "carol" } });
    expect(clears).toBe(3);

    stop();
    await signOut();
    expect(clears).toBe(3);
  });
});
