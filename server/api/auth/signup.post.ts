import { defineEventHandler, getRequestHeader, readBody, setResponseHeader, setResponseStatus, type H3Event } from "h3";
import type Redis from "ioredis";
import { z } from "zod";
import { getConfig } from "../../config";
import { getRedis } from "../../data/redis/client";
import { getClientIp } from "../../infra/client-ip";
import { getLogger } from "../../infra/logger";
import { isAllowedOrigin } from "../../middleware/cors";
import { MemoryRateLimitStore, RedisRateLimitStore, type RateLimitStore } from "../../middleware/rate-limit";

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
      .min(8, "Use at least 8 characters for your password.")
      .max(72, "Use at most 72 characters for your password."),
  },
  { required_error: BODY_REQUIRED_MESSAGE, invalid_type_error: BODY_REQUIRED_MESSAGE }
);

/** At most `maxPerWindow` sign-ups per client IP per `windowMs` (a token bucket refilling at that rate). */
export type SignupLimit = { maxPerWindow: number; windowMs: number };

const DEFAULT_LIMIT: SignupLimit = { maxPerWindow: 5, windowMs: 60 * 60 * 1000 };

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
  /** Where attempts are counted; defaults to signupStore(). */
  store?: RateLimitStore;
  /** The Redis client for the default store; null when Redis is not configured. Defaults to the backend's. */
  redis?: (() => Redis) | null;
};

function redisFromEnv(): (() => Redis) | null {
  try {
    return getConfig().redisUrl ? getRedis : null;
  } catch {
    return null;
  }
}

/**
 * Sign-up attempts are counted in Redis whenever it is configured, whatever RATE_LIMIT_STORE
 * says (that keeps the API-wide buckets in memory to spare the Redis command quota; sign-ups
 * are rare), so the budget survives restarts and spin-downs. Without Redis, or while a Redis
 * call fails, the in-process store still enforces the same budget: the limit never fails open.
 */
export function signupStore(redis: (() => Redis) | null): RateLimitStore {
  const memory = new MemoryRateLimitStore({ maxKeys: 10_000 });
  if (!redis) {
    getLogger().warn("sign-up: Redis is not configured; the sign-up limit is kept in process memory");
    return memory;
  }
  return new RedisRateLimitStore(memory, redis, (error) =>
    getLogger().warn(
      { err: error instanceof Error ? `${error.name}: ${error.message}` : String(error) },
      "sign-up: Redis unavailable; counting this attempt in process memory"
    )
  );
}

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
  // `signup:` keeps these buckets apart from the API rate limiter's `ip:` ones.
  const store = options.store ?? signupStore(options.redis === undefined ? redisFromEnv() : options.redis);
  const bucket = { capacity: limit.maxPerWindow, refillPerSec: limit.maxPerWindow / (limit.windowMs / 1000) };

  return defineEventHandler(async (event): Promise<SignupResponse> => {
    // A cross-site HTML form can post urlencoded, multipart or text/plain bodies without a CORS
    // preflight; only JSON, which needs one, is accepted. Browsers on other origins are refused.
    const contentType = getRequestHeader(event, "content-type")?.split(";")[0]?.trim().toLowerCase();
    if (contentType !== "application/json") return reply(event, 415, "Send the sign-up as JSON.");
    const origin = getRequestHeader(event, "origin");
    if (origin !== undefined && !isAllowedOrigin(origin)) return reply(event, 403, "Sign-up is not allowed from this site.");

    const attempt = await store.take(`signup:ip:${getClientIp(event)}`, bucket, now());
    if (!attempt.ok) {
      setResponseHeader(event, "retry-after", Math.max(1, Math.ceil(attempt.retryAfterMs / 1000)));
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
