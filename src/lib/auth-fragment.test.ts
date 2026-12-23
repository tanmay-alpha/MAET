import { describe, expect, setSystemTime, test, afterEach } from "bun:test";
import { authErrorMessage, parseAuthFragment } from "./auth-fragment";

/** mulberry32: seeded PRNG, so every run checks the same generated fragments. */
function prng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("parseAuthFragment", () => {
  afterEach(() => setSystemTime());

  test("reads the session GoTrue redirects back with after a sign-up confirmation", () => {
    const hash =
      "#access_token=eyJhbGciOi.payload.sig&expires_at=1794000000&expires_in=3600&refresh_token=v1.refresh&token_type=bearer&type=signup";
    expect(parseAuthFragment(hash)).toEqual({
      kind: "session",
      accessToken: "eyJhbGciOi.payload.sig",
      refreshToken: "v1.refresh",
      expiresAt: 1_794_000_000,
      expiresIn: 3600,
      type: "signup",
    });
  });

  test("derives expires_at from expires_in when GoTrue omits it", () => {
    setSystemTime(new Date("2026-11-19T10:00:00.000Z"));
    const parsed = parseAuthFragment("access_token=a&refresh_token=r&expires_in=3600&type=magiclink");
    expect(parsed).toMatchObject({ kind: "session", expiresAt: Date.parse("2026-11-19T11:00:00.000Z") / 1000, type: "magiclink" });
  });

  test("ignores unusable expiry values instead of storing NaN or a past time", () => {
    for (const expiry of ["expires_at=abc", "expires_at=-5", "expires_at=", "expires_in=0", "expires_in=Infinity"]) {
      expect(parseAuthFragment(`#access_token=a&refresh_token=r&${expiry}`)).toMatchObject({ kind: "session", expiresAt: undefined });
    }
  });

  test("decodes percent-encoded and plus-encoded values", () => {
    expect(parseAuthFragment("#access_token=a%2Bb&refresh_token=c+d")).toMatchObject({ accessToken: "a+b", refreshToken: "c d" });
  });

  test("reports a failed email link by its known error code, never by its description", () => {
    expect(
      parseAuthFragment("#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired"),
    ).toEqual({ kind: "error", code: "otp_expired" });
    expect(parseAuthFragment("#error=access_denied")).toEqual({ kind: "error", code: "access_denied" });
    // Unknown codes and free text collapse to the generic code.
    expect(parseAuthFragment("#error=server_errorx&error_description=Call+%2B1-555-0100+to+restore+your+account")).toEqual({
      kind: "error",
      code: "link_failed",
    });
    expect(parseAuthFragment("#error_code=constructor")).toEqual({ kind: "error", code: "link_failed" });
  });

  test("an error wins over tokens in the same fragment", () => {
    expect(parseAuthFragment("#access_token=a&refresh_token=r&error=access_denied")?.kind).toBe("error");
  });

  test("a fragment with only one of the two tokens is an error, so it is still stripped", () => {
    expect(parseAuthFragment("#access_token=a")?.kind).toBe("error");
    expect(parseAuthFragment("#refresh_token=r&type=signup")?.kind).toBe("error");
  });

  test("leaves ordinary in-page anchors alone", () => {
    for (const hash of ["", "#", "#scanner", "#paper", "#section=2&tab=chart", "#access_token=&refresh_token="]) {
      expect(parseAuthFragment(hash)).toBeNull();
    }
  });

  test("authErrorMessage shows only fixed lines for known codes, a generic one for anything else", () => {
    expect(authErrorMessage("otp_expired")).toBe("This email link is invalid or has expired. Sign in, or sign up again to get a new link.");
    expect(authErrorMessage("invalid_link")).toBe("This sign-in link is no longer valid. Sign in with your email and password.");
    const generic = authErrorMessage(undefined);
    for (const code of ["Your account is locked. Call +1-555-0100.", "__proto__", "constructor", "toString", "", "link_failed"]) {
      expect(authErrorMessage(code)).toBe(generic);
    }
    expect(generic).not.toContain("+1-555");
  });

  test("a link for another account names the account this tab is signed in to", () => {
    expect(authErrorMessage("other_account", "a@example.com")).toBe(
      "You're signed in as a@example.com. Sign out first to use a link for a different account.",
    );
    expect(authErrorMessage("other_account", null)).toBe("You're signed in to a different account. Sign out first to use this link.");
  });

  test("any fragment that names a token or an error is never left alone", () => {
    const random = prng(1119);
    const keys = ["access_token", "refresh_token", "error", "error_code", "error_description", "expires_in", "type", "tab", "x"];
    const values = ["", "v", "a%20b", "1", "-1", "signup", "&", "="];
    for (let run = 0; run < 3_000; run++) {
      const parts = Array.from({ length: 1 + Math.floor(random() * 5) }, () => {
        const key = keys[Math.floor(random() * keys.length)]!;
        const value = values[Math.floor(random() * values.length)]!;
        return `${key}=${value}`;
      });
      const hash = `#${parts.join("&")}`;
      const params = new URLSearchParams(hash.slice(1));
      const carriesAuth = ["access_token", "refresh_token", "error", "error_code"].some((key) => params.get(key));
      const parsed = parseAuthFragment(hash);
      expect(parsed !== null).toBe(carriesAuth);
      if (parsed?.kind === "session") {
        expect(parsed.accessToken).toBe(params.get("access_token")!);
        expect(parsed.refreshToken).toBe(params.get("refresh_token")!);
      }
    }
  });
});
