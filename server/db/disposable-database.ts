import postgres from "postgres";
import { closeDb } from "../data/drizzle/client";
import { applyMigrations } from "../scripts/apply-migrations";

export interface DisposableDatabase {
  name: string;
  /** Closes the shared client, points it back at the original database and drops this one. */
  drop(): Promise<void>;
}

/**
 * Creates a uniquely named, fully migrated database on the TEST_DATABASE_URL
 * server and points the shared client (getDb) at it. For code that acts on
 * every row of a table, whose result must not depend on what other suites left
 * in the shared test database.
 */
export async function useDisposableDatabase(label: string): Promise<DisposableDatabase> {
  const originalUrl = process.env.TEST_DATABASE_URL;
  if (!originalUrl) throw new Error("TEST_DATABASE_URL is required to create a disposable database.");
  const name = `maet_${label}_${Date.now()}_${crypto.randomUUID().slice(0, 8)}`;
  const url = new URL(originalUrl);
  url.pathname = `/${name}`;

  const admin = postgres(originalUrl, { max: 1, onnotice: () => {} });
  const drop = async () => {
    await closeDb();
    process.env.TEST_DATABASE_URL = originalUrl;
    await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.end({ timeout: 1 });
  };
  try {
    await admin.unsafe(`CREATE DATABASE ${name}`);
    // Its own connection: re-runnable migrations raise hundreds of "does not exist, skipping" notices.
    const migrator = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} });
    try {
      await applyMigrations({ sql: migrator });
    } finally {
      await migrator.end({ timeout: 1 });
    }
    await closeDb();
    process.env.TEST_DATABASE_URL = url.toString();
  } catch (error) {
    await drop();
    throw error;
  }
  return { name, drop };
}
