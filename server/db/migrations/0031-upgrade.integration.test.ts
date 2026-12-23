import { afterAll, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";

const migrationsDir = import.meta.dir;
const MIGRATION = "0031_erase_paper_history_with_owner.sql";
const databaseUrl = process.env.TEST_DATABASE_URL;

let admin: postgres.Sql | undefined;
let sql: postgres.Sql | undefined;
let freshDb: string | undefined;

afterAll(async () => {
  await sql?.end({ timeout: 5 });
  if (admin && freshDb) await admin.unsafe(`DROP DATABASE IF EXISTS ${freshDb} WITH (FORCE)`);
  await admin?.end({ timeout: 5 });
});

// postgres.js queries are lazy; settle them so a rejection can be asserted.
const outcome = (query: PromiseLike<unknown>) => query.then(() => null, (error: unknown) => error);

/** A user with an account, an order, a fill and a ledger entry that references the fill. */
async function seedUserWithHistory(db: postgres.Sql): Promise<string> {
  const [{ id }] = await db<{ id: string }[]>`INSERT INTO auth.users DEFAULT VALUES RETURNING id`;
  await db`INSERT INTO public.users (id, email) VALUES (${id}, ${`${id}@example.test`})`;
  await db`INSERT INTO paper_accounts (user_id) VALUES (${id})`;
  const [order] = await db<{ id: string }[]>`
    INSERT INTO paper_orders (user_id, symbol, side, type, qty) VALUES (${id}, 'RELIANCE', 'BUY', 'MARKET', 1) RETURNING id`;
  const [fill] = await db<{ id: string }[]>`
    INSERT INTO paper_fills (order_id, user_id, symbol, side, quantity, reference_price, fill_price, quote_source,
      quote_quality, quote_timestamp, quote_fingerprint, execution_reason, execution_sequence)
    VALUES (${order.id}, ${id}, 'RELIANCE', 'BUY', 1, 1400, 1400, 'test', 'REAL_TIME', now(), 'fp', 'MARKET', 1)
    RETURNING id`;
  await db`
    INSERT INTO paper_ledger_entries (user_id, entry_type, amount, balance_after, source_type, source_id, fill_id)
    VALUES (${id}, 'TRADE', -1400, 998600, 'fill', ${fill.id}, ${fill.id})`;
  return id;
}

async function historyCounts(db: postgres.Sql, userId: string) {
  const [row] = await db<{ fills: number; ledger: number; orders: number; accounts: number }[]>`
    SELECT (SELECT count(*) FROM paper_fills WHERE user_id = ${userId})::int AS fills,
           (SELECT count(*) FROM paper_ledger_entries WHERE user_id = ${userId})::int AS ledger,
           (SELECT count(*) FROM paper_orders WHERE user_id = ${userId})::int AS orders,
           (SELECT count(*) FROM paper_accounts WHERE user_id = ${userId})::int AS accounts`;
  return row;
}

describe("Migration 0031 erases paper history together with its owner", () => {
  it("lets a user with paper history be deleted while history stays append-only", async () => {
    if (!databaseUrl) {
      console.log("  Skipping migration 0031 PostgreSQL integration test: TEST_DATABASE_URL not set");
      return;
    }

    admin = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    freshDb = `maet_m0031_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
    const freshUrl = new URL(databaseUrl);
    freshUrl.pathname = `/${freshDb}`;
    await admin.unsafe(`CREATE DATABASE ${freshDb}`);
    const db = (sql = postgres(freshUrl.toString(), { max: 1, onnotice: () => {} }));

    // Mirror Supabase: auth stubs and client roles the earlier migrations grant to.
    await db.unsafe(`
      CREATE SCHEMA IF NOT EXISTS auth;
      CREATE TABLE IF NOT EXISTS auth.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid());
      CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid AS $$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$ LANGUAGE sql STABLE;
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role; END IF;
      END $$;
    `);
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
    for (const file of files.filter((f) => f < MIGRATION)) {
      await db.unsafe(readFileSync(join(migrationsDir, file), "utf8"));
    }

    // Before 0031: deleting the owner is refused by the append-only trigger.
    const before = await seedUserWithHistory(db);
    expect(await outcome(db`DELETE FROM auth.users WHERE id = ${before}`)).toMatchObject({ code: "55000" });

    await db.unsafe(readFileSync(join(migrationsDir, MIGRATION), "utf8"));

    // Deleting the auth user (what Supabase's admin API does) cascades through everything.
    await db`DELETE FROM auth.users WHERE id = ${before}`;
    expect(await historyCounts(db, before)).toEqual({ fills: 0, ledger: 0, orders: 0, accounts: 0 });

    // While the owner exists, history is still append-only.
    const owner = await seedUserWithHistory(db);
    expect(await outcome(db`DELETE FROM paper_ledger_entries WHERE user_id = ${owner}`)).toMatchObject({ code: "55000" });
    expect(await outcome(db`UPDATE paper_ledger_entries SET amount = 0 WHERE user_id = ${owner}`)).toMatchObject({ code: "55000" });
    expect(await outcome(db`DELETE FROM paper_fills WHERE user_id = ${owner}`)).toMatchObject({ code: "55000" });
    // Deleting an order cascades to its fills; that is still refused while the owner exists.
    expect(await outcome(db`DELETE FROM paper_orders WHERE user_id = ${owner}`)).toMatchObject({ code: "55000" });
    expect(await historyCounts(db, owner)).toEqual({ fills: 1, ledger: 1, orders: 1, accounts: 1 });

    // Nobody can call the SECURITY DEFINER trigger functions directly.
    const [{ callable }] = await db<{ callable: boolean }[]>`
      SELECT has_function_privilege('authenticated', 'public.prevent_paper_ledger_mutation()', 'EXECUTE')
          OR has_function_privilege('anon', 'public.prevent_paper_fills_mutation()', 'EXECUTE') AS callable`;
    expect(callable).toBe(false);

    // Re-running the migration is a no-op.
    await db.unsafe(readFileSync(join(migrationsDir, MIGRATION), "utf8"));
    await db`DELETE FROM auth.users WHERE id = ${owner}`;
    expect(await historyCounts(db, owner)).toEqual({ fills: 0, ledger: 0, orders: 0, accounts: 0 });
  }, 120_000);
});
