import { describe, test, expect, beforeEach, afterEach, mock } from "bun:test";
import {
  trpc,
  AuthenticationError,
  retryUnlessUnauthenticated,
  TrpcRequestError,
  REQUEST_FAILED_MESSAGE,
  SERVICE_UNAVAILABLE_MESSAGE,
  PAYLOAD_TOO_LARGE_MESSAGE,
  rateLimitedMessage,
  UNSUPPORTED_REQUEST_MESSAGE,
} from "./trpc";

describe("Authenticated tRPC Client", () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    // Mock window and localStorage
    const storage: Record<string, string> = {};
    const localStorageMock = {
      getItem: (key: string) => storage[key] ?? null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      },
      removeItem: (key: string) => {
        delete storage[key];
      },
      clear: () => {
        for (const k in storage) delete storage[k];
      },
      length: 0,
      key: (i: number) => Object.keys(storage)[i] ?? null,
    };

    globalThis.window = {
      localStorage: localStorageMock,
    } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  });

  test("sends public procedures without an Authorization header when signed out", async () => {
    window.localStorage.removeItem("supabase.auth.token");

    let requested = false;
    let capturedHeader: string | null | undefined;
    globalThis.fetch = mock(async (_url: string | URL | Request, init?: RequestInit) => {
      requested = true;
      capturedHeader = (init?.headers as Record<string, string> | undefined)?.Authorization ?? null;
      return new Response(JSON.stringify({ result: { data: { ok: true } } }), { status: 200 });
    }) as unknown as typeof fetch;

    await trpc.screenerDsl.parseAndCompile.mutate({ natural: "pe below 20" });

    expect(requested).toBe(true);
    expect(capturedHeader).toBeNull();
  });

  test("maps a server 401 to AuthenticationError", async () => {
    window.localStorage.removeItem("supabase.auth.token");
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ error: { message: "UNAUTHORIZED" } }), { status: 401 })
    ) as unknown as typeof fetch;

    await expect(trpc.paperTrading.getState.query()).rejects.toThrow(AuthenticationError);
  });

  test("shows users plain language for internal failures and keeps the server text in detail", async () => {
    window.localStorage.removeItem("supabase.auth.token");
    const respond = (status: number, message: string, code: string) => {
      globalThis.fetch = mock(async () =>
        new Response(JSON.stringify({ error: { message, data: { code } } }), { status }),
      ) as unknown as typeof fetch;
    };
    const failure = () => trpc.paperTrading.getState.query().then(() => { throw new Error("expected a failure"); }, (err: unknown) => err as TrpcRequestError);

    respond(404, 'No "query"-procedure on path "paperTrading.getState"', "NOT_FOUND");
    let err = await failure();
    expect(err.message).toBe(UNSUPPORTED_REQUEST_MESSAGE);
    expect(err.detail).toContain("procedure on path");

    respond(500, "relation \"paper_accounts\" does not exist", "INTERNAL_SERVER_ERROR");
    err = await failure();
    expect(err.message).toBe(REQUEST_FAILED_MESSAGE);
    expect(err.code).toBe("INTERNAL_SERVER_ERROR");

    respond(503, "Database unavailable", "SERVICE_UNAVAILABLE");
    expect((await failure()).message).toBe(SERVICE_UNAVAILABLE_MESSAGE);

    globalThis.fetch = mock(async () => new Response("<html>Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" })) as unknown as typeof fetch;
    err = await failure();
    expect(err.message).toBe(SERVICE_UNAVAILABLE_MESSAGE);
    expect(err.detail).toContain("502");

    respond(400, "Quantity must be a positive whole number", "BAD_REQUEST");
    expect((await failure()).message).toBe("Quantity must be a positive whole number");
  });

  test("explains middleware rate-limit and body-size rejections that carry no tRPC code", async () => {
    window.localStorage.removeItem("supabase.auth.token");
    // h3 error envelopes, as the rate-limit and body-limit middleware send them before tRPC runs.
    const h3Error = (status: number, statusMessage: string, headers: Record<string, string> = {}) => {
      globalThis.fetch = mock(async () =>
        new Response(JSON.stringify({ statusCode: status, statusMessage, message: statusMessage }), { status, headers }),
      ) as unknown as typeof fetch;
    };
    const failure = () => trpc.paperTrading.getState.query().then(() => { throw new Error("expected a failure"); }, (err: unknown) => err as TrpcRequestError);

    h3Error(429, "Too Many Requests", { "retry-after": "7" });
    let err = await failure();
    expect(err.message).toBe("Too many requests. Wait 7 seconds and try again.");
    expect(err.httpStatus).toBe(429);

    // Cross-origin responses hide Retry-After unless it is exposed; the message must still say what to do.
    h3Error(429, "Too Many Requests");
    expect((await failure()).message).toBe(rateLimitedMessage(undefined));

    h3Error(413, "Payload Too Large");
    err = await failure();
    expect(err.message).toBe(PAYLOAD_TOO_LARGE_MESSAGE);
    expect(err.message).not.toBe(REQUEST_FAILED_MESSAGE);

    // A procedure's own TOO_MANY_REQUESTS message still wins over the generic wording.
    globalThis.fetch = mock(async () =>
      new Response(JSON.stringify({ error: { message: "You can run 5 backtests per hour", data: { code: "TOO_MANY_REQUESTS" } } }), { status: 429 }),
    ) as unknown as typeof fetch;
    expect((await failure()).message).toBe("You can run 5 backtests per hour");
  });

  test("queries are not retried after the server rejects the session", () => {
    expect(retryUnlessUnauthenticated(0, new AuthenticationError())).toBe(false);
    expect(retryUnlessUnauthenticated(0, new Error("tRPC query failed: Bad Gateway"))).toBe(true);
    expect(retryUnlessUnauthenticated(3, new Error("tRPC query failed: Bad Gateway"))).toBe(false);
  });

  test("sends Bearer token header on queries", async () => {
    const session = {
      currentSession: {
        access_token: "test-valid-access-token",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
    };
    window.localStorage.setItem("supabase.auth.token", JSON.stringify(session));

    let capturedHeader: string | null = null;
    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      capturedHeader = (init?.headers as Record<string, string>)?.Authorization ?? null;
      return new Response(
        JSON.stringify({
          result: {
            data: {
              account: { id: "acc-1", cashBalance: 1000000 },
              positions: [],
              orders: [],
              fills: [],
              asOf: new Date().toISOString(),
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const state = await trpc.paperTrading.getState.query();
    expect(state.account.cashBalance).toBe(1000000);
    expect(capturedHeader).toBe("Bearer test-valid-access-token");
  });

  test("encodes a query input as the tRPC input parameter", async () => {
    const session = {
      currentSession: {
        access_token: "test-options-token",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
    };
    window.localStorage.setItem("supabase.auth.token", JSON.stringify(session));

    let capturedUrl = "";
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      capturedUrl = String(url);
      return new Response(JSON.stringify({ result: { data: [] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    await trpc.options.listExpiries.query({ underlying: "NIFTY" });

    const requestUrl = new URL(capturedUrl, "http://localhost");
    expect(requestUrl.searchParams.get("input")).toBe(JSON.stringify({ underlying: "NIFTY" }));
  });

  test("sends Bearer token and Content-Type on mutations", async () => {
    const session = {
      currentSession: {
        access_token: "test-mutation-token",
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      },
    };
    window.localStorage.setItem("supabase.auth.token", JSON.stringify(session));

    let capturedHeaders: Record<string, string> = {};
    let capturedBody: string | null = null;

    globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
      capturedHeaders = (init?.headers as Record<string, string>) ?? {};
      capturedBody = (init?.body as string) ?? null;
      return new Response(
        JSON.stringify({
          result: {
            data: {
              order: { id: "ord-123", status: "FILLED" },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const res = await trpc.paperTrading.placeOrder.mutate({
      type: "MARKET",
      symbol: "RELIANCE",
      exchange: "NSE",
      side: "BUY",
      quantity: 10,
      clientOrderId: "12345678-1234-1234-1234-123456789012",
      idempotencyKey: "idem-key-1",
    });

    expect(res.order.id).toBe("ord-123");
    expect(capturedHeaders["Authorization"]).toBe("Bearer test-mutation-token");
    expect(capturedHeaders["Content-Type"]).toBe("application/json");
    expect(capturedBody).toContain("RELIANCE");
  });
});
