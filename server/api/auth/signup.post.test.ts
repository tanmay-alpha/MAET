import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { createApp, createRouter, toWebHandler } from "h3";
import type Redis from "ioredis";
import { getLogger } from "../../infra/logger";
import { MemoryRateLimitStore, type BucketLimit, type RateLimitStore } from "../../middleware/rate-limit";
import { createSignupHandler, SIGNUP_EXISTS_MESSAGE, type SignupHandlerOptions } from "./signup.post";

const SUPABASE_URL = "https://project.supabase.test";
const SERVICE_KEY = "service-role-secret";
const adminConfig = () => ({ url: SUPABASE_URL, serviceKey: SERVICE_KEY });

type Upstream = (request: Request) => Response | Promise<Response>;

const originalFetch = globalThis.fetch;
let upstreamCalls: Request[];
let upstream: Upstream;

beforeEach(() => {
  upstreamCalls = [];
  upstream = () => Response.json({ id: "user-1" }, { status: 200 });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    upstreamCalls.push(request.clone());
    return upstream(request);
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function buildSignup(options: SignupHandlerOptions = {}) {
  const handler = createSignupHandler({ config: adminConfig, store: new MemoryRateLimitStore(), ...options });
  const handle = toWebHandler(createApp().use(createRouter().post("/api/auth/signup", handler)));
  return (body: unknown, ip = "203.0.113.7", headers: Record<string, string> = {}) =>
    handle(
      new Request("http://localhost/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    );
}

describe("POST /api/auth/signup", () => {
  it("creates a confirmed user through the admin API and answers 201", async () => {
    const signup = buildSignup();
    const res = await signup({ email: "  New.User@Example.COM ", password: "secret123" });

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ ok: true });
    expect(upstreamCalls).toHaveLength(1);
    const call = upstreamCalls[0];
    expect(call.url).toBe(`${SUPABASE_URL}/auth/v1/admin/users`);
    expect(call.method).toBe("POST");
    expect(call.headers.get("apikey")).toBe(SERVICE_KEY);
    expect(call.headers.get("authorization")).toBe(`Bearer ${SERVICE_KEY}`);
    expect(await call.json()).toEqual({ email: "new.user@example.com", password: "secret123", email_confirm: true });
  });

  it("answers 409 for an email that already has an account", async () => {
    upstream = () =>
      Response.json(
        { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" },
        { status: 422 }
      );
    const res = await buildSignup()({ email: "taken@example.com", password: "secret123" });

    expect(res.status).toBe(409);
    expect((await res.json()).message).toBe(SIGNUP_EXISTS_MESSAGE);
  });

  it("answers 400 for an invalid body without calling Supabase", async () => {
    const signup = buildSignup();
    for (const body of [{ email: "not-an-email", password: "secret123" }, { email: "a@example.com", password: "1234567" }, "{"]) {
      const res = await signup(body);
      expect(res.status).toBe(400);
      expect((await res.json()).message).toEqual(expect.any(String));
    }
    expect(upstreamCalls).toHaveLength(0);
  });

  it("answers 503 without echoing the upstream body when Supabase fails", async () => {
    upstream = () => Response.json({ msg: `internal error near ${SERVICE_KEY}` }, { status: 500 });
    const res = await buildSignup()({ email: "a@example.com", password: "secret123" });

    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text).message).toBe("The sign-up service is unavailable. Try again later.");
    expect(text).not.toContain(SERVICE_KEY);
  });

  it("answers 503 when the deployment has no service-role key", async () => {
    const res = await buildSignup({ config: () => null })({ email: "a@example.com", password: "secret123" });
    expect(res.status).toBe(503);
    expect((await res.json()).message).toBe("Sign-up is not configured on this deployment.");
    expect(upstreamCalls).toHaveLength(0);
  });

  it("requires at least 8 password characters", async () => {
    const signup = buildSignup();
    const short = await signup({ email: "a@example.com", password: "seven77" });
    expect(short.status).toBe(400);
    expect((await short.json()).message).toBe("Use at least 8 characters for your password.");
    expect((await signup({ email: "a@example.com", password: "eight888" })).status).toBe(201);
    expect(upstreamCalls).toHaveLength(1);
  });

  it("answers 415 to bodies a cross-site HTML form can send, without calling Supabase", async () => {
    const signup = buildSignup();
    for (const contentType of ["application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain"]) {
      const res = await signup("email=a%40example.com&password=secret123", undefined, { "content-type": contentType });
      expect(res.status).toBe(415);
    }
    expect(upstreamCalls).toHaveLength(0);
    // A JSON body with a charset parameter is still JSON.
    const res = await signup({ email: "a@example.com", password: "secret123" }, undefined, { "content-type": "Application/JSON; charset=utf-8" });
    expect(res.status).toBe(201);
  });

  it("answers 403 to a browser on an origin outside the CORS allowlist", async () => {
    const signup = buildSignup();
    const foreign = await signup({ email: "a@example.com", password: "secret123" }, undefined, { origin: "https://evil.example" });
    expect(foreign.status).toBe(403);
    expect(upstreamCalls).toHaveLength(0);

    expect((await signup({ email: "a@example.com", password: "secret123" }, undefined, { origin: "http://localhost:3000" })).status).toBe(201);
    // Non-browser clients send no Origin.
    expect((await signup({ email: "b@example.com", password: "secret123" })).status).toBe(201);
  });

  it("limits sign-ups to 5 per hour per client IP with 429 and Retry-After", async () => {
    const clock = { now: 1_000_000 };
    const signup = buildSignup({ now: () => clock.now, limit: { maxPerWindow: 5, windowMs: 3_600_000 } });
    for (let i = 0; i < 5; i++) expect((await signup({ email: `u${i}@example.com`, password: "secret123" })).status).toBe(201);

    const limited = await signup({ email: "u5@example.com", password: "secret123" });
    expect(limited.status).toBe(429);
    // One attempt comes back every 12 minutes: 5 per hour.
    expect(limited.headers.get("retry-after")).toBe("720");
    expect(upstreamCalls).toHaveLength(5);

    // Another client is not affected, and the first one may try again once an attempt has come back.
    expect((await signup({ email: "other@example.com", password: "secret123" }, "198.51.100.1")).status).toBe(201);
    clock.now += 720_000;
    expect((await signup({ email: "u5@example.com", password: "secret123" })).status).toBe(201);
    expect((await signup({ email: "u6@example.com", password: "secret123" })).status).toBe(429);
  });

  it("keeps the count in the shared rate-limit store, so a restart does not reset it", async () => {
    const store = new MemoryRateLimitStore();
    const keys: string[] = [];
    const recording: RateLimitStore = {
      take: (key: string, limit: BucketLimit, nowMs: number) => {
        keys.push(key);
        return store.take(key, limit, nowMs);
      },
    };
    const before = buildSignup({ store: recording });
    for (let i = 0; i < 5; i++) expect((await before({ email: `u${i}@example.com`, password: "secret123" })).status).toBe(201);

    // A new process (new handler) sharing the store, as with RATE_LIMIT_STORE=redis.
    const after = buildSignup({ store: recording });
    expect((await after({ email: "u5@example.com", password: "secret123" })).status).toBe(429);
    // Its own key space, apart from the API-wide `ip:` buckets, keyed by the shared client-IP resolution.
    expect(new Set(keys)).toEqual(new Set(["signup:ip:203.0.113.7"]));
  });

  describe("with Redis configured", () => {
    const originalStore = process.env.RATE_LIMIT_STORE;
    beforeEach(() => void delete process.env.RATE_LIMIT_STORE);
    afterEach(() => {
      if (originalStore === undefined) delete process.env.RATE_LIMIT_STORE;
      else process.env.RATE_LIMIT_STORE = originalStore;
    });

    it("counts attempts in Redis even though RATE_LIMIT_STORE is unset", async () => {
      const counts = new Map<string, number>();
      const evalKeys: string[] = [];
      const fakeRedis = {
        status: "ready",
        eval: async (_script: string, _keys: number, key: string, capacity: number) => {
          evalKeys.push(key);
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          return count <= capacity ? [1, (capacity - count) * 1000] : [0, 0];
        },
      } as unknown as Redis;
      const signup = buildSignup({ store: undefined, redis: () => fakeRedis });
      for (let i = 0; i < 5; i++) expect((await signup({ email: `u${i}@example.com`, password: "secret123" })).status).toBe(201);
      expect((await signup({ email: "u5@example.com", password: "secret123" })).status).toBe(429);
      expect(new Set(evalKeys)).toEqual(new Set(["ratelimit:bucket:signup:ip:203.0.113.7"]));
      expect(evalKeys).toHaveLength(6);
    });

    it("falls back to the in-process budget when a Redis call fails, logs it, and still limits", async () => {
      const warn = spyOn(getLogger(), "warn").mockImplementation(() => {});
      try {
        const fakeRedis = {
          status: "ready",
          eval: async () => {
            throw new Error("Command timed out");
          },
        } as unknown as Redis;
        const signup = buildSignup({ store: undefined, redis: () => fakeRedis });
        for (let i = 0; i < 5; i++) expect((await signup({ email: `u${i}@example.com`, password: "secret123" })).status).toBe(201);
        expect((await signup({ email: "u5@example.com", password: "secret123" })).status).toBe(429);
        expect(upstreamCalls).toHaveLength(5);
        expect(warn.mock.calls.some(([, message]) => String(message).includes("Redis unavailable"))).toBe(true);
      } finally {
        warn.mockRestore();
      }
    });

    it("keeps the in-process budget when Redis is not configured", async () => {
      const warn = spyOn(getLogger(), "warn").mockImplementation(() => {});
      try {
        const signup = buildSignup({ store: undefined, redis: null });
        for (let i = 0; i < 5; i++) expect((await signup({ email: `u${i}@example.com`, password: "secret123" })).status).toBe(201);
        expect((await signup({ email: "u5@example.com", password: "secret123" })).status).toBe(429);
      } finally {
        warn.mockRestore();
      }
    });
  });
});
