/**
 * The URL fragment Supabase Auth redirects to after an email link (sign-up confirmation,
 * magic link, invite, email change, recovery) in the implicit flow:
 *   #access_token=…&refresh_token=…&expires_in=3600&expires_at=…&token_type=bearer&type=signup
 * or, when the link is invalid or expired:
 *   #error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid…
 */

export type AuthFragment =
  | {
      kind: "session";
      accessToken: string;
      refreshToken: string;
      /** Seconds since the epoch; derived from expires_in when expires_at is absent. */
      expiresAt: number | undefined;
      expiresIn: number | undefined;
      /** What the link was for (signup, magiclink, recovery, invite, email_change, …). */
      type: string | null;
    }
  | { kind: "error"; code: AuthErrorCode };

const GENERIC_LINK_ERROR = "This sign-in link could not be used. Sign in with your email and password, or request a new link.";

/**
 * The only lines /login shows for a failed email link, by code: the `error_code` / `error`
 * values Supabase redirects back with, and the app's own codes. Anything in the URL is
 * attacker-controllable, so free text from it (`error_description`, an unknown code) is never
 * shown; unknown codes get the generic line.
 */
const AUTH_ERROR_MESSAGES = {
  // Supabase Auth (GoTrue) redirect errors.
  otp_expired: "This email link is invalid or has expired. Sign in, or sign up again to get a new link.",
  access_denied: "This email link was refused. Sign in with your email and password, or request a new link.",
  flow_state_expired: "This email link has expired. Sign in, or request a new link.",
  flow_state_not_found: "This email link has expired. Sign in, or request a new link.",
  user_banned: "This account is suspended.",
  email_address_not_authorized: "This email address cannot sign in on this deployment.",
  signup_disabled: "New accounts cannot be created on this deployment.",
  server_error: "The sign-in service could not complete this link. Try again later.",
  unexpected_failure: "The sign-in service could not complete this link. Try again later.",
  // Set by the app itself (consumeAuthRedirect).
  link_failed: GENERIC_LINK_ERROR,
  incomplete_link: "The sign-in link was incomplete. Sign in with your email and password.",
  invalid_link: "This sign-in link is no longer valid. Sign in with your email and password.",
  unreachable: "Could not reach the sign-in service. Check your connection and try again.",
  not_configured: "Sign-in is not configured on this deployment.",
  other_account: "You're signed in to a different account. Sign out first to use this link.",
} as const;

export type AuthErrorCode = keyof typeof AUTH_ERROR_MESSAGES;

function isAuthErrorCode(value: unknown): value is AuthErrorCode {
  return typeof value === "string" && Object.hasOwn(AUTH_ERROR_MESSAGES, value);
}

/**
 * The line for `/login?authError=<code>`. `signedInEmail` (from this browser's stored session,
 * never the URL) names the account a link for someone else was refused for.
 */
export function authErrorMessage(code: unknown, signedInEmail?: string | null): string {
  if (!isAuthErrorCode(code)) return GENERIC_LINK_ERROR;
  if (code === "other_account" && signedInEmail) {
    return `You're signed in as ${signedInEmail}. Sign out first to use a link for a different account.`;
  }
  return AUTH_ERROR_MESSAGES[code];
}

function positiveNumber(value: string | null): number | undefined {
  if (value === null || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

/**
 * Reads an auth redirect fragment; null when the fragment carries no auth parameters (an
 * ordinary in-page anchor), so it is left alone. A fragment with only one of the two tokens
 * is reported as an error: it must still be stripped from the URL.
 */
export function parseAuthFragment(hash: string): AuthFragment | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!raw) return null;
  const params = new URLSearchParams(raw);

  const errorCode = params.get("error_code");
  const error = params.get("error");
  if (error || errorCode) {
    const code = [errorCode, error].find(isAuthErrorCode) ?? "link_failed";
    return { kind: "error", code };
  }

  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken && !refreshToken) return null;
  if (!accessToken || !refreshToken) {
    return { kind: "error", code: "incomplete_link" };
  }
  const expiresIn = positiveNumber(params.get("expires_in"));
  const expiresAt =
    positiveNumber(params.get("expires_at")) ?? (expiresIn === undefined ? undefined : Math.floor(Date.now() / 1000) + expiresIn);
  return { kind: "session", accessToken, refreshToken, expiresAt, expiresIn, type: params.get("type") };
}
