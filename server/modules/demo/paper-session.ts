/**
 * A deterministic walk from one quote to a closing equity curve, across the
 * year boundary: Thursday 2026-12-31 and Friday 2027-01-01 (both NSE sessions).
 *
 * The production service, fill writer, snapshot job and scheduler run
 * unchanged; only their existing seams are supplied: the clock, the quote
 * source and the symbol check. Prices are fixtures. The execution gate refuses
 * quotes labelled synthetic (the first step shows it), so the later fixtures
 * stand in for the live feed and carry its labels. That is why this may only
 * run against a disposable database (server/scripts/demo-paper-session.ts).
 */
import type { Tick } from "@shared/types";
import { getDb, getSqlClient } from "../../data/drizzle/client";
import { computePhase } from "../../domain/market/clock";
import { PaperValidationError } from "../paper-trading/errors";
import type { PortfolioCurvePoint } from "../paper-trading/portfolio-analytics-contracts";
import { PortfolioSnapshotScheduler } from "../paper-trading/portfolio-snapshot-scheduler";
import { createPaperPortfolioSnapshotService, type SnapshotPrice } from "../paper-trading/portfolio-snapshots";
import { createPaperTradingService } from "../paper-trading/service";
import { bundledNseHolidays } from "./calendar";

const SYMBOL = "DEMO-ARKA";
const QUANTITY = 10;

export interface PaperSessionStep {
  /** IST wall-clock time of the step. */
  at: string;
  action: string;
  outcome: string;
}

export interface PaperSessionDemo {
  steps: PaperSessionStep[];
  ledger: Array<{ entryType: string; amount: number; balanceAfter: number }>;
  curve: PortfolioCurvePoint[];
}

function ist(date: string, time: string): Date {
  return new Date(`${date}T${time}:00.000+05:30`);
}

export async function runPaperSessionDemo(): Promise<PaperSessionDemo> {
  const holidays = bundledNseHolidays();
  const userId = crypto.randomUUID();
  await getSqlClient()`INSERT INTO auth.users (id) VALUES (${userId})`;

  let now = ist("2026-12-31", "10:00");
  let quote: Pick<Tick, "price" | "source" | "quality"> = { price: 1000, source: "simulated", quality: "synthetic" };
  /** What the feed answers after the close; null while it is down. */
  let close: SnapshotPrice | null = null;

  const trading = createPaperTradingService({
    database: getDb(),
    now: () => now,
    marketPhase: (at) => computePhase(at, holidays),
    symbolExists: async () => true,
    quoteLoader: async (exchange, symbol): Promise<Tick> => ({ exchange, symbol, volume: 100, ts: now.toISOString(), ...quote }),
  });
  const snapshots = createPaperPortfolioSnapshotService({
    database: getDb(),
    now: () => now,
    holidays: () => holidays,
    loadPrice: async () => close,
  });

  const steps: PaperSessionStep[] = [];
  const step = async (date: string, time: string, action: string, run: () => Promise<string>) => {
    now = ist(date, time);
    steps.push({ at: `${date} ${time}`, action, outcome: await run() });
  };
  const buy = async () => {
    try {
      const { fill } = await trading.placeOrder({
        userId,
        command: { symbol: SYMBOL, exchange: "NSE", side: "BUY", type: "MARKET", qty: QUANTITY },
      });
      return `filled ${fill!.quantity} @ ${Number(fill!.fillPrice).toFixed(2)}, fees ${Number(fill!.fees).toFixed(2)}`;
    } catch (error) {
      if (!(error instanceof PaperValidationError)) throw error;
      return `refused: ${error.message}`;
    }
  };
  const closingQuote = (price: number, date: string): SnapshotPrice => ({
    price,
    ts: ist(date, "15:29").toISOString(),
    source: "angelone",
    quality: "delayed",
  });

  await step("2026-12-31", "10:00", "BUY on a synthetic quote", buy);
  quote = { price: 1000, source: "angelone", quality: "live" };
  await step("2026-12-31", "10:00", "BUY on a live-labelled fixture at 1000", buy);

  let scheduler = new PortfolioSnapshotScheduler(snapshots);
  const tick = async () => {
    const run = await scheduler.tick(now);
    return run === null ? "no run due" : `session ${run.date}: ${run.written} written, ${run.stale} stale`;
  };
  await step("2026-12-31", "15:44", "snapshot tick before the close buffer", tick);
  await step("2026-12-31", "15:45", "snapshot tick, feed down", tick);
  close = closingQuote(1040, "2026-12-31");
  await step("2026-12-31", "16:15", "snapshot retry, close 1040 available", tick);

  await step("2027-01-01", "00:05", "BUY after IST midnight", buy);
  scheduler = new PortfolioSnapshotScheduler(snapshots);
  await step("2027-01-01", "00:05", "process restarted, first tick", tick);
  close = closingQuote(1025, "2027-01-01");
  await step("2027-01-01", "15:45", "snapshot tick, close 1025", tick);

  const analytics = await snapshots.getAnalytics(userId);
  const ledger = await getSqlClient()<{ entry_type: string; amount: string; balance_after: string }[]>`
    SELECT entry_type, amount, balance_after FROM public.paper_ledger_entries
    WHERE user_id = ${userId}
    ORDER BY created_at, array_position(ARRAY['INITIAL_CASH', 'TRADE_REALIZED_PNL', 'EXECUTION_FEE'], entry_type)`;
  return {
    steps,
    ledger: ledger.map((row) => ({
      entryType: row.entry_type,
      amount: Number(row.amount),
      balanceAfter: Number(row.balance_after),
    })),
    curve: analytics.curve,
  };
}
