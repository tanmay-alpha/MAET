import type { DataQualityReport } from "../server/modules/data-quality/contracts";

type FreshnessReport = {
  calendar: Pick<DataQualityReport["calendar"], "latestCompletedSession">;
  symbols: Pick<DataQualityReport["symbols"][number], "symbol" | "freshness" | "latestCandleDate" | "sessionsBehind">[];
};

/** The report computes session lag using the exchange calendar, not calendar days. */
export function checkFreshness(report: FreshnessReport): string {
  const newest = report.symbols.reduce<FreshnessReport["symbols"][number] | undefined>((latest, row) => {
    if (!row.latestCandleDate) return latest;
    return !latest || row.latestCandleDate > latest.latestCandleDate! ? row : latest;
  }, undefined);
  const stale = report.symbols.filter((row) => row.freshness !== "fresh");
  const staleDetail = stale.map((row) => `${row.symbol}=${row.latestCandleDate ?? "missing"} (${row.freshness})`).join(", ") || "none";
  if (!report.calendar.latestCompletedSession || !newest || newest.sessionsBehind === null
    || !Number.isInteger(newest.sessionsBehind) || newest.sessionsBehind < 0) {
    throw new Error(`Daily candle freshness is unavailable; stale/missing symbols: ${staleDetail}`);
  }
  const fresh = report.symbols.length - stale.length;
  const coverage = `${fresh}/${report.symbols.length} fresh (${(100 * fresh / report.symbols.length).toFixed(1)}%)`;
  const detail = `newest daily candle=${newest.latestCandleDate}, latest completed session=${report.calendar.latestCompletedSession}, lag=${newest.sessionsBehind} session(s); ${coverage}; stale/missing symbols: ${staleDetail}`;
  if (newest.sessionsBehind > 1 || fresh * 10 < report.symbols.length * 9) throw new Error(detail);
  return detail;
}

export async function monitorProduction(backend = "https://maet.onrender.com"): Promise<boolean> {
  async function get(path: string): Promise<Response> {
    return fetch(`${backend}${path}`, { signal: AbortSignal.timeout(120_000), redirect: "error" });
  }
  const checks = [
    { name: "readiness", check: async () => {
      const response = await get("/api/ready");
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      return "HTTP 200";
    } },
    { name: "daily candles", check: async () => {
      const input = encodeURIComponent(JSON.stringify({ universe: "nifty50" }));
      const response = await get(`/api/trpc/dataQuality.getPublicReport?input=${input}`);
      if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
      const body = await response.json() as { result: { data: DataQualityReport } };
      return checkFreshness(body.result.data);
    } },
  ];
  const results = await Promise.all(checks.map(async ({ name, check }) => {
    try {
      console.log(`PASS ${name}: ${await check()}`);
      return true;
    } catch (error) {
      console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }));
  return results.every(Boolean);
}

if (import.meta.main) process.exitCode = await monitorProduction() ? 0 : 1;
