import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { createApp, createRouter, toWebHandler } from "h3";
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
  const handler = createSignupHandler({ config: adminConfig, ...options });
  const handle = toWebHandler(createApp().use(createRouter().post("/api/auth/signup", handler)));
  return (body: unknown, ip = "203.0.113.7") =>
    handle(
      new Request("http://localhost/api/auth/signup", {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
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
    for (const body of [{ email: "not-an-email", password: "secret123" }, { email: "a@example.com", password: "123" }, "{"]) {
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

  it("limits sign-ups per client IP with 429 and Retry-After, then resets after the window", async () => {
    const clock = { now: 1_000_000 };
    const signup = buildSignup({ now: () => clock.now, limit: { maxPerWindow: 5, windowMs: 3_600_000, maxKeys: 100 } });
    for (let i = 0; i < 5; i++) expect((await signup({ email: `u${i}@example.com`, password: "secret123" })).status).toBe(201);

    const limited = await signup({ email: "u5@example.com", password: "secret123" });
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("3600");
    expect(upstreamCalls).toHaveLength(5);

    // Another client is not affected, and the first one may sign up again once the window ends.
    expect((await signup({ email: "other@example.com", password: "secret123" }, "198.51.100.1")).status).toBe(201);
    clock.now += 3_600_000;
    expect((await signup({ email: "u5@example.com", password: "secret123" })).status).toBe(201);
  });
});
