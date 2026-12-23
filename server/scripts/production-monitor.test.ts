import { describe, expect, it } from "bun:test";
import { checkFreshness, monitorProduction } from "../../scripts/production-monitor";

const calendar = { latestCompletedSession: "2026-12-23" };
const report = (latestCandleDate: string | null, sessionsBehind: number | null) => ({
  calendar, symbols: [{
    symbol: "TEST", latestCandleDate, sessionsBehind,
    freshness: latestCandleDate === null ? "missing" as const : sessionsBehind !== null && sessionsBehind <= 1 ? "fresh" as const : "stale" as const,
  }],
});

describe("production daily freshness monitor", () => {
  it("fails when the newest stored candle trails by more than one exchange session", () => {
    expect(() => checkFreshness(report("2026-12-18", 3))).toThrow("lag=3");
  });

  it("passes when all symbols are fresh", () => {
    expect(checkFreshness(report("2026-12-23", 0))).toContain("100.0%");
  });

  it("fails when only the three browsed symbols are fresh and 43 remain stale", () => {
    const symbols = Array.from({ length: 46 }, (_, index) => ({
      symbol: `SYMBOL${index}`,
      freshness: index < 3 ? "fresh" as const : "stale" as const,
      latestCandleDate: index < 3 ? "2026-12-22" : "2026-12-18",
      sessionsBehind: index < 3 ? 1 : 3,
    }));
    expect(() => checkFreshness({ calendar, symbols })).toThrow("3/46 fresh");
    expect(() => checkFreshness({ calendar, symbols })).toThrow("SYMBOL45=2026-12-18 (stale)");
  });

  it("allows at most ten percent stale or missing symbols", () => {
    const symbols = Array.from({ length: 10 }, (_, index) => ({
      symbol: `SYMBOL${index}`,
      freshness: index === 9 ? "missing" as const : "fresh" as const,
      latestCandleDate: index === 9 ? null : "2026-12-23",
      sessionsBehind: index === 9 ? null : 0,
    }));
    expect(checkFreshness({ calendar, symbols })).toContain("90.0%");
    symbols[8] = { symbol: "SYMBOL8", freshness: "missing", latestCandleDate: null, sessionsBehind: null };
    expect(() => checkFreshness({ calendar, symbols })).toThrow("80.0%");
  });

  it("uses exchange-session lag from the report rather than elapsed calendar days", () => {
    expect(checkFreshness({
      calendar: { latestCompletedSession: "2026-12-28" },
      symbols: [{ symbol: "TEST", freshness: "fresh", latestCandleDate: "2026-12-24", sessionsBehind: 1 }],
    })).toContain("lag=1");
  });

  it("fails closed when all candles or the session lag are unavailable", () => {
    expect(() => checkFreshness(report(null, null))).toThrow("unavailable");
    expect(() => checkFreshness(report("2026-12-23", null))).toThrow("unavailable");
    expect(() => checkFreshness(report("2026-12-23", Number.NaN))).toThrow("unavailable");
  });

  for (const [readyStatus, lag, expected] of [[200, 1, true], [503, 0, false], [200, 3, false]] as const) {
    it(`returns ${expected} for readiness ${readyStatus} and ${lag} sessions behind`, async () => {
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          const url = new URL(request.url);
          if (request.method !== "GET") return new Response(null, { status: 405 });
          if (url.pathname === "/api/ready") return Response.json({}, { status: readyStatus });
          if (url.pathname === "/api/trpc/dataQuality.getPublicReport"
            && url.searchParams.get("input") === JSON.stringify({ universe: "nifty50" })) {
            return Response.json({ result: { data: report(lag > 1 ? "2026-12-18" : "2026-12-22", lag) } });
          }
          return new Response(null, { status: 404 });
        },
      });
      try {
        expect(await monitorProduction(server.url.origin)).toBe(expected);
      } finally {
        await server.stop(true);
      }
    });
  }
});
