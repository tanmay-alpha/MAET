/**
 * `bun run demo:paper` — one quote, one paper fill and two closes, printed as an
 * equity curve (server/modules/demo/paper-session.ts).
 *
 * Creates its own database on the local PostgreSQL server named by
 * TEST_DATABASE_URL and drops it afterwards. No broker, network or secrets.
 */
import { useDisposableDatabase } from "../db/disposable-database";
import { runPaperSessionDemo } from "../modules/demo/paper-session";
import { DemoTargetRefusedError, resolveDemoSeedTarget } from "../modules/demo/target";

async function main(): Promise<void> {
  process.env.TEST_DATABASE_URL = resolveDemoSeedTarget(process.env, process.argv.slice(2));
  const database = await useDisposableDatabase("paper_demo");
  try {
    const { steps, ledger, curve } = await runPaperSessionDemo();
    console.log("\nPaper session demo: fixture prices, simulated fills, no broker (times in IST)\n");
    for (const step of steps) console.log(`${step.at}  ${step.action.padEnd(42)} ${step.outcome}`);
    console.log("\nLedger");
    for (const row of ledger) console.log(`  ${row.entryType.padEnd(20)} ${row.amount.toFixed(2).padStart(12)}  balance ${row.balanceAfter.toFixed(2)}`);
    console.log("\nClosing equity curve");
    for (const point of curve) {
      console.log(
        `  ${point.date}  equity ${point.equity.toFixed(2)} = cash ${point.cash.toFixed(2)} + unrealised ${point.unrealizedPnl.toFixed(2)}` +
          `  (final: ${point.isFinal}, stale: ${point.stalePrices})`
      );
    }
  } finally {
    await database.drop();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof DemoTargetRefusedError ? error.message : error);
  process.exit(1);
});
