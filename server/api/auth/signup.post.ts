import { defineEventHandler, readBody, setResponseHeader, setResponseStatus, type H3Event } from "h3";
import { z } from "zod";
import { getConfig } from "../../config";
import { getClientIp } from "../../infra/client-ip";
import { getLogger } from "../../infra/logger";

/**
 * Creates an email + password account that is already confirmed, through the Supabase Auth
 * admin API (service-role key, never sent to the browser). The project's built-in mailer only
 * reaches Supabase team members, so a GoTrue /signup that requires email confirmation would
 * leave real users unable to sign in. The browser signs in with the password afterwards.
 */

export const SIGNUP_EXISTS_MESSAGE = "An account with this email already exists. Sign in instead.";
const UNAVAILABLE_MESSAGE = "The sign-up service is unavailable. Try again later.";
const NOT_CONFIGURED_MESSAGE = "Sign-up is not configured on this deployment.";
const UPSTREAM_TIMEOUT_MS = 10_000;

const BODY_REQUIRED_MESSAGE = "Enter an email address and password.";

const SignupBody = z.object(
  {
    email: z
      .string({ required_error: "Enter your email address." })
      .trim()
      .toLowerCase()
      .max(254, "That email address is too long.")
      .email("Enter a valid email address."),
    password: z
      .string({ required_error: "Enter a password." })
      .min(6, "Use at least 6 characters for your password.")
      .max(72, "Use at most 72 characters for your password."),
  },
  { required_error: BODY_REQUIRED_MESSAGE, invalid_type_error: BODY_REQUIRED_MESSAGE }
);

export type SignupLimit = { maxPerWindow: number; windowMs: number; maxKeys: number };

const DEFAULT_LIMIT: SignupLimit = { maxPerWindow: 5, windowMs: 60 * 60 * 1000, maxKeys: 10_000 };

type AdminConfig = { url: string; serviceKey: string };

function adminConfigFromEnv(): AdminConfig | null {
  try {
    const config = getConfig();
    if (!config.supabaseUrl || !config.supabaseServiceKey) return null;
    return { url: config.supabaseUrl.replace(/\/+$/, ""), serviceKey: config.supabaseServiceKey };
  } catch {
    return null;
  }
}

export type SignupHandlerOptions = {
  limit?: SignupLimit;
  now?: () => number;
  config?: () => AdminConfig | null;
};

/** GoTrue's `error_code`, `msg` (current) or `error_description`/`message` (older), if present. */
function goTrueField(body: unknown, key: string): string | undefined {
  const value = typeof body === "object" && body !== null ? Reflect.get(body, key) : undefined;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isDuplicate(body: unknown): boolean {
  const code = goTrueField(body, "error_code");
  if (code === "email_exists" || code === "user_already_exists") return true;
  const message = goTrueField(body, "msg") ?? goTrueField(body, "message") ?? goTrueField(body, "error_description");
  return message?.toLowerCase().includes("already been registered") ?? false;
}

type SignupResponse = { ok: true } | { message: string };

/** Error answers carry `{ message }` for the form; h3 error bodies would omit the text. */
function reply(event: H3Event, status: number, message: string): SignupResponse {
  setResponseStatus(event, status);
  return { message };
}

export function createSignupHandler(options: SignupHandlerOptions = {}) {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const now = options.now ?? Date.now;
  const readConfig = options.config ?? adminConfigFromEnv;
  // Fixed window per client IP, kept in insertion order: entries whose window has ended are
  // dropped when the map is full, then the oldest ones if it is still full.
  const attempts = new Map<string, { count: number; resetAt: number }>();

  /** Counts an attempt for the client; returns the seconds to wait when it is over the limit. */
  function takeAttempt(ip: string): number | null {
    const nowMs = now();
    let entry = attempts.get(ip);
    if (entry && entry.resetAt <= nowMs) {
      attempts.delete(ip);
      entry = undefined;
    }
    if (!entry) {
      if (attempts.size >= limit.maxKeys) {
        for (const [key, value] of attempts) if (value.resetAt <= nowMs) attempts.delete(key);
        for (const key of attempts.keys()) {
          if (attempts.size < limit.maxKeys) break;
          attempts.delete(key);
        }
      }
      entry = { count: 0, resetAt: nowMs + limit.windowMs };
      attempts.set(ip, entry);
    }
    if (entry.count >= limit.maxPerWindow) return Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
    entry.count += 1;
    return null;
  }

  return defineEventHandler(async (event): Promise<SignupResponse> => {
    const retryAfterSec = takeAttempt(getClientIp(event));
    if (retryAfterSec !== null) {
      setResponseHeader(event, "retry-after", retryAfterSec);
      return reply(event, 429, "Too many sign-up attempts from this network. Try again later.");
    }

    const parsed = SignupBody.safeParse(await readBody(event).catch(() => undefined));
    if (!parsed.success) return reply(event, 400, parsed.error.issues[0]?.message ?? BODY_REQUIRED_MESSAGE);

    const config = readConfig();
    if (!config) return reply(event, 503, NOT_CONFIGURED_MESSAGE);

    let res: Response;
    try {
      res = await fetch(`${config.url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: config.serviceKey,
          authorization: `Bearer ${config.serviceKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: parsed.data.email, password: parsed.data.password, email_confirm: true }),
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (error) {
      getLogger().error(
        { err: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
        "sign-up: Supabase admin API unreachable"
      );
      return reply(event, 503, UNAVAILABLE_MESSAGE);
    }

    if (res.ok) {
      await res.body?.cancel();
      setResponseStatus(event, 201);
      return { ok: true };
    }

    const body: unknown = await res.json().catch(() => null);
    if (isDuplicate(body)) return reply(event, 409, SIGNUP_EXISTS_MESSAGE);
    const errorCode = goTrueField(body, "error_code");
    if (errorCode === "weak_password") return reply(event, 400, goTrueField(body, "msg") ?? "Choose a stronger password.");
    if (res.status === 400 || res.status === 422) {
      // Anything else GoTrue rejects about the address or password; its wording stays server-side.
      getLogger().warn({ status: res.status, errorCode }, "sign-up: rejected by Supabase");
      return reply(event, 400, "This email address and password cannot be used. Check them and try again.");
    }
    getLogger().error({ status: res.status, errorCode }, "sign-up: Supabase admin API rejected the request");
    return reply(event, 503, UNAVAILABLE_MESSAGE);
  });
}

export default createSignupHandler();
