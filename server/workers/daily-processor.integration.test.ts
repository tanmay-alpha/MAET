import { afterAll, describe, expect, it, spyOn } from "bun:test";
import { closeDb, getSqlClient } from "../data/drizzle/client";
import * as companyMaster from "../data/sources/nse-company-master";
import { DailyProcessor } from "./daily-processor";
import { DailyProcessorSchedule } from "./daily-processor-schedule";

const SYMBOL = "ZZDAILYAUDIT";
const options = {
  symbols: [SYMBOL], syncMarketData: false, syncFundamentals: false,
  syncCorporateActions: false, refreshClassifications: false, cleanupStaleData: false,
};

function scheduled(processor: DailyProcessor) {
  let completed = false;
  const schedule = new DailyProcessorSchedule({
    acquireLock: async () => true,
    isCompleted: async () => completed,
    markCompleted: async () => { completed = true; },
    holidays: () => [],
    run: async () => { await processor.run(); },
  });
  return { schedule, completed: () => completed };
}

async function latestRun() {
  const [run] = await getSqlClient()`
    SELECT status, attempted, failed, error_summary, completed_at IS NOT NULL AS completed, duration_ms
    FROM ingestion_runs WHERE source = 'daily-processor'
      AND metadata->'symbols' @> ${JSON.stringify([SYMBOL])}::jsonb
    ORDER BY started_at DESC LIMIT 1
  `;
  return run;
}

describe.skipIf(!process.env.TEST_DATABASE_URL)("scheduled daily processor run audit (PostgreSQL)", () => {
  afterAll(async () => {
    const sql = getSqlClient();
    await sql`DELETE FROM ingestion_runs WHERE source = 'daily-processor' AND metadata->'symbols' @> ${JSON.stringify([SYMBOL])}::jsonb`;
    await sql`DELETE FROM company_identifiers WHERE company_id = ${SYMBOL}`;
    await sql`DELETE FROM companies WHERE id = ${SYMBOL}`;
    await closeDb();
  });

  it("records a real company-master write as succeeded and marks the scheduled date complete", async () => {
    const provider = spyOn(companyMaster, "getNseCompanyMaster").mockResolvedValue([{
      symbol: SYMBOL, name: "Daily audit fixture", exchange: "NSE", series: "EQ",
      isin: "INAUDIT00001", source: "nse",
    }]);
    try {
      const run = scheduled(new DailyProcessor(options));
      expect(await run.schedule.tick(new Date("2026-12-23T13:00:00Z"))).toBe(true);
      expect(run.completed()).toBe(true);
      const [company] = await getSqlClient()`SELECT name FROM companies WHERE id = ${SYMBOL}`;
      expect(company?.name).toBe("Daily audit fixture");
      const audit = await latestRun();
      expect(audit).toMatchObject({ status: "succeeded", attempted: 1, failed: 0, error_summary: null });
      expect(audit?.completed).toBe(true);
      expect(audit?.duration_ms).toBeGreaterThanOrEqual(0);
    } finally {
      provider.mockRestore();
    }
  });

  it("records fatal failures and leaves the scheduled date incomplete", async () => {
    const provider = spyOn(companyMaster, "getNseCompanyMaster").mockRejectedValue(new Error("master outage"));
    try {
      const run = scheduled(new DailyProcessor(options));
      await expect(run.schedule.tick(new Date("2026-12-23T13:00:00Z"))).rejects.toThrow("master outage");
      expect(run.completed()).toBe(false);
      const audit = await latestRun();
      expect(audit).toMatchObject({ status: "failed", attempted: 1 });
      expect(audit?.error_summary).toContain("master outage");
      expect(audit?.completed).toBe(true);
    } finally {
      provider.mockRestore();
    }
  });
});
