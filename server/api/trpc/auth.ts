// Supabase JWT verification.
//
// Supabase issues JWTs to authenticated users. The signing keys live at
// ${SUPABASE_URL}/auth/v1/.well-known/jwks.json. We verify tokens against
// these asymmetric keys (ES256 or RS256). On a cold start we fetch + cache the JWKS; on a
// warm path we use the cached remote JWK set.
//
// The h3 middleware `requireAuth` extracts a Bearer token from the
// Authorization header, verifies it, and attaches `event.context.userId`.
// Routes can then read `event.context.userId` without re-verifying.
//
// Token format: `Authorization: Bearer <jwt>` (case-insensitive scheme).
//
// Failure modes:
//   - Missing/malformed Authorization header -> throws 401
//   - Token signature invalid -> throws 401
//   - Token expired -> throws 401 (jose sets `code: "ERR_JWT_EXPIRED"`)
//   - JWKS fetch fails on cold start -> throws 503 (transient; retry-safe)

import { createRemoteJWKSet, jwtVerify, errors as joseErrors } from "jose";
import { createError, getRequestHeader, type H3Event } from "h3";
import { getConfig } from "../../config";

export type AuthContext = {
  userId: string;
  email: string | null;
  role: "user" | "admin";
};

export type AuthErrorCode =
  | "MISSING_TOKEN"
  | "MALFORMED_TOKEN"
  | "INVALID_TOKEN"
  | "EXPIRED_TOKEN";

let jwksCache: ReturnType<typeof createRemoteJWKSet> | undefined;
let jwksUrlCache: string | undefined;

function getJwksUrl(): string {
  const cfg = getConfig();
  // Supabase convention: the JWKS endpoint is at /auth/v1/.well-known/jwks.json
  // under the project URL. Trailing slashes on SUPABASE_URL are tolerated.
  const base = cfg.supabaseUrl.replace(/\/+$/, "");
  return `${base}/auth/v1/.well-known/jwks.json`;
}

function getJwks() {
  const url = getJwksUrl();
  if (!jwksCache || jwksUrlCache !== url) {
    jwksCache = createRemoteJWKSet(new URL(url));
    jwksUrlCache = url;
  }
  return jwksCache;
}

export async function verifyJwt(token: string): Promise<AuthContext | null> {
  try {
    const jwks = getJwks();
    const cfg = getConfig();
    const { payload } = await jwtVerify(token, jwks, {
      clockTolerance: 5,
      issuer: `${cfg.supabaseUrl.replace(/\/+$/, "")}/auth/v1`,
      audience: "authenticated",
    });
    if (typeof payload.sub !== "string" || payload.sub.length === 0) {
      return null;
    }
    // Role selection uses server-controlled app_metadata only. User-editable
    // user_metadata must NEVER grant administrative access.
    const appRole = (payload.app_metadata as Record<string, unknown> | undefined)?.role;
    const role: "user" | "admin" = appRole === "admin" ? "admin" : "user";
    return {
      userId: payload.sub,
      email: typeof payload.email === "string" ? payload.email : null,
      role,
    };
  } catch (err) {
    // JWKS fetch/timeout/malformed-JWKS failures are infrastructure errors,
    // not bad tokens — let the caller surface 503 instead of 401.
    if (isAuthBackendUnavailable(err)) throw err;
    if (err instanceof joseErrors.JWTExpired) return null;
    if (err instanceof joseErrors.JWSSignatureVerificationFailed) return null;
    if (err instanceof joseErrors.JWTClaimValidationFailed) return null;
    if (err instanceof joseErrors.JWTInvalid) return null;
    if (err instanceof joseErrors.JOSEError) return null;
    throw err;
  }
}

// jose codes raised while fetching the JWKS (not while verifying the token):
// generic JOSEError is only thrown for non-200 / non-JSON JWKS responses.
const JWKS_BACKEND_ERROR_CODES: Record<string, true> = {
  ERR_JOSE_GENERIC: true,
  ERR_JWKS_TIMEOUT: true,
  ERR_JWKS_INVALID: true,
};

/** True when verification failed because the Supabase JWKS endpoint is unreachable or broken. */
function isAuthBackendUnavailable(err: unknown): boolean {
  if (err instanceof joseErrors.JOSEError) return JWKS_BACKEND_ERROR_CODES[err.code] === true;
  return (
    err instanceof Error &&
    (err.message.includes("fetch failed") ||
      err.message.includes("ENOTFOUND") ||
      err.message.includes("ECONNREFUSED"))
  );
}

function authBackendUnavailable(): Error {
  return createError({
    statusCode: 503,
    statusMessage: "Auth backend unreachable",
    data: { code: "AUTH_BACKEND_UNAVAILABLE" },
  });
}

function unauthorized(reason: AuthErrorCode): Error {
  // h3 createError so the framework renders the correct status + JSON body.
  return createError({
    statusCode: 401,
    statusMessage: "Unauthorized",
    data: { code: "UNAUTHORIZED", reason },
  });
}

export async function requireAuth(event: H3Event): Promise<AuthContext> {
  const header = getRequestHeader(event, "authorization");
  if (!header) {
    throw unauthorized("MISSING_TOKEN");
  }
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    throw unauthorized("MALFORMED_TOKEN");
  }
  const token = match[1].trim();
  if (!token) {
    throw unauthorized("MALFORMED_TOKEN");
  }
  let ctx: AuthContext | null;
  try {
    ctx = await verifyJwt(token);
  } catch (err) {
    // JWKS unreachable on cold start: surface 503 so the caller retries.
    // Any other unexpected error: 500 (let the framework render it).
    if (err instanceof joseErrors.JWKSNoMatchingKey) {
      throw unauthorized("INVALID_TOKEN");
    }
    if (isAuthBackendUnavailable(err)) {
      throw authBackendUnavailable();
    }
    throw err;
  }
  if (!ctx) {
    throw unauthorized("INVALID_TOKEN");
  }
  return ctx;
}

/** Like requireAuth, but additionally rejects non-admin callers with 403. */
export async function requireAdmin(event: H3Event): Promise<AuthContext> {
  const ctx = await requireAuth(event);
  if (ctx.role !== "admin") {
    throw createError({
      statusCode: 403,
      statusMessage: "Forbidden",
      data: { code: "FORBIDDEN" },
    });
  }
  return ctx;
}

/**
 * Attach an auth context to an h3 event. Useful for routes that want to
 * populate `event.context.userId` without throwing when auth fails (e.g.
 * public routes that adapt behavior for logged-in users). Returns null for a
 * missing/malformed/invalid/expired token; an unreachable auth backend still
 * throws a 503 so callers don't mistake an outage for "logged out".
 */
export async function tryAuth(event: H3Event): Promise<AuthContext | null> {
  const header = getRequestHeader(event, "authorization");
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  try {
    return await verifyJwt(match[1].trim());
  } catch (err) {
    if (isAuthBackendUnavailable(err)) throw authBackendUnavailable();
    throw err;
  }
}

/**
 * Test-only: reset the JWKS cache so the next call refetches. Production
 * code should never call this — the cache is keyed by SUPABASE_URL and
 * refetches only when that changes.
 */
export function __resetJwksCacheForTests(): void {
  jwksCache = undefined;
  jwksUrlCache = undefined;
}
