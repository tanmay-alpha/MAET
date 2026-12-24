/** The `bun run demo:paper` walk, pinned to the rupee: quote -> fill -> ledger -> closes -> curve. */
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { useDisposableDatabase, type DisposableDatabase } from "../../db/disposable-database";
import { runPaperSessionDemo } from "./paper-session";

describe.skipIf(!process.env.TEST_DATABASE_URL)("deterministic paper session (PostgreSQL)", () => {
  let database: DisposableDatabase;
  beforeAll(async () => {
    database = await useDisposableDatabase("paper_session");
  }, 60_000);
  afterAll(async () => {
    await database.drop();
  });

  it("carries one fill across the 2026/2027 boundary to a two-point closing curve", async () => {
    const { steps, ledger, curve } = await runPaperSessionDemo();

    expect(steps.map((step) => `${step.at} ${step.outcome}`)).toEqual([
      "2026-12-31 10:00 refused: Quote for DEMO-ARKA cannot be executed: Synthetic quotes are rejected for execution",
      // 0.05% slippage on 1000; delivery charges on 10,005 of turnover.
      "2026-12-31 10:00 filled 10 @ 1000.50, fees 11.88",
      "2026-12-31 15:44 no run due",
      "2026-12-31 15:45 session 2026-12-31: 1 written, 1 stale",
      "2026-12-31 16:15 session 2026-12-31: 1 written, 0 stale",
      "2027-01-01 00:05 refused: Market is CLOSED: MARKET orders execute only during the regular session (09:15-15:30 IST)",
      "2027-01-01 00:05 session 2026-12-31: 0 written, 0 stale",
      "2027-01-01 15:45 session 2027-01-01: 1 written, 0 stale",
    ]);
    expect(ledger).toEqual([
      { entryType: "INITIAL_CASH", amount: 1_000_000, balanceAfter: 1_000_000 },
      { entryType: "TRADE_REALIZED_PNL", amount: 0, balanceAfter: 1_000_000 },
      { entryType: "EXECUTION_FEE", amount: -11.88, balanceAfter: 999_988.12 },
    ]);
    // Equity = cash + 10 x (close - 1000.50).
    expect(curve).toMatchObject([
      { date: "2026-12-31", cash: 999_988.12, unrealizedPnl: 395, equity: 1_000_383.12, isFinal: true, stalePrices: false },
      { date: "2027-01-01", cash: 999_988.12, unrealizedPnl: 245, equity: 1_000_233.12, isFinal: true, stalePrices: false },
    ]);
  }, 30_000);
});
