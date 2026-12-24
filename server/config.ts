import { z } from "zod";
import bundledNseCalendar from "../shared/symbols/nse-holidays.json";

const isTest = process.env.BUN_TEST === "1" || process.env.NODE_ENV === "test";

const EnvSchema = z.object({
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),
  UPSTASH_REDIS_URL: z.string().min(1).optional(),
  ANGELONE_MASTER_KEY: z.string().min(32, "ANGELONE_MASTER_KEY must be at least 32 chars").optional(),
  ANGELONE_API_KEY: z.string().min(8, "ANGELONE_API_KEY looks too short").optional(),
  ANGELONE_CLIENT_ID: z.string().min(4, "ANGELONE_CLIENT_ID looks too short").optional(),
  ANGELONE_PIN: z.string().regex(/^\d{4,8}$/, "ANGELONE_PIN must be 4-8 digits").optional(),
  ANGELONE_TOTP_SECRET: z.string().min(16, "ANGELONE_TOTP_SECRET looks too short").optional(),
  ALERT_WEBHOOK_URL: z.string().url().optional(),
  NSE_HOLIDAYS_JSON: z.string().optional(),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.string().default("3000"),
  ENABLE_MARKET_SIMULATOR: z.string().transform((v) => v === "true" || v === "1").default("false"),
  // Paper fills must use a fresh exchange quote: at most 15s old and not a delayed (e.g. Yahoo) feed.
  PAPER_EXECUTION_MAX_QUOTE_AGE_MS: z.string().transform((v) => Number(v) || 15000).default("15000"),
  PAPER_EXECUTION_ALLOW_DELAYED: z.string().transform((v) => v === "true" || v === "1").default("false"),
  PAPER_INITIAL_CASH_INR: z.string().transform((v) => Number(v) || 1000000).default("1000000"),
});

export type AppConfig = {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceKey: string;
  redisUrl: string;
  angeloneMasterKey: string;
  angeloneApiKey: string;
  angeloneClientId: string;
  angelonePin: string;
  angeloneTotpSecret: string;
  alertWebhookUrl?: string;
  nseHolidays: Date[];
  nodeEnv: "development" | "production" | "test";
  port: number;
  enableMarketSimulator: boolean;
  paperExecutionMaxQuoteAgeMs: number;
  paperExecutionAllowDelayed: boolean;
  paperInitialCashInr: number;
};

let cached: AppConfig | undefined;

function requireEnv(name: string, value: string | undefined): string {
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** A real calendar date: `new Date("2026-02-30")` rolls over or yields Invalid Date, which never matches a day. */
function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function assertUnique(values: ReadonlyArray<string | number>, label: string): void {
  const duplicates = values.filter((value, index) => values.indexOf(value) !== index);
  if (duplicates.length > 0) throw new Error(`${label}: duplicate ${[...new Set(duplicates)].join(", ")}`);
}

const HolidayDateSchema = z.string().refine(isCalendarDate, "must be a real YYYY-MM-DD date");

const NseCalendarSchema = z.array(
  z.object({
    year: z.number().int(),
    /** The exchange circulars the year was transcribed from. */
    sources: z.array(z.string().url()).min(1),
    holidays: z.array(z.object({ date: HolidayDateSchema, description: z.string().min(1) })).min(1),
  })
);

export type NseHolidayYear = z.infer<typeof NseCalendarSchema>[number];

function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`).join("; ");
}

/**
 * Validates a calendar of complete years. An entry claims that every closure NSE
 * published for that year is listed, so a malformed, repeated or misfiled date
 * is an error rather than a day that silently trades.
 */
export function parseNseCalendar(raw: unknown): NseHolidayYear[] {
  const parsed = NseCalendarSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid NSE holiday calendar: ${describeIssues(parsed.error)}`);
  assertUnique(parsed.data.map((entry) => entry.year), "Invalid NSE holiday calendar");
  for (const { year, holidays } of parsed.data) {
    const dates = holidays.map((holiday) => holiday.date);
    assertUnique(dates, `Invalid NSE holiday calendar ${year}`);
    const misfiled = dates.filter((date) => !date.startsWith(`${year}-`));
    if (misfiled.length > 0) throw new Error(`Invalid NSE holiday calendar ${year}: ${misfiled.join(", ")} not in ${year}`);
  }
  return parsed.data;
}

const nseCalendar = parseNseCalendar(bundledNseCalendar);

/** IST years whose complete official holiday list is bundled. NSE_HOLIDAYS_JSON never adds one. */
export const NSE_HOLIDAY_YEARS: readonly number[] = nseCalendar.map((entry) => entry.year);

function parseHolidayOverrides(json: string | undefined): string[] {
  if (!json) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error("Invalid NSE_HOLIDAYS_JSON: not valid JSON");
  }
  const parsed = z.array(HolidayDateSchema).safeParse(raw);
  if (!parsed.success) throw new Error(`Invalid NSE_HOLIDAYS_JSON: ${describeIssues(parsed.error)}`);
  assertUnique(parsed.data, "Invalid NSE_HOLIDAYS_JSON");
  return parsed.data;
}

/**
 * NSE trading holidays: the bundled calendar plus one-off YYYY-MM-DD closures
 * from NSE_HOLIDAYS_JSON (e.g. an election day announced mid-year). Overrides
 * close single days; they never make a year count as covered
 * (NSE_HOLIDAY_YEARS). An empty or unset variable adds nothing, so the shipped
 * `NSE_HOLIDAYS_JSON=[]` cannot disable the calendar.
 */
export function parseNseHolidays(json: string | undefined): Date[] {
  const bundled = nseCalendar.flatMap((entry) => entry.holidays.map((holiday) => holiday.date));
  return [...new Set([...bundled, ...parseHolidayOverrides(json)])].map((date) => new Date(date));
}

export function getConfig(): AppConfig {
  if (cached) return cached;
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const d = parsed.data;
  if (isTest) {
    // Return safe test defaults — real values are injected by individual tests.
    cached = {
      supabaseUrl: d.SUPABASE_URL ?? "postgresql://test:test@localhost/test",
      supabaseAnonKey: d.SUPABASE_ANON_KEY ?? "test-anon-key",
      supabaseServiceKey: d.SUPABASE_SERVICE_ROLE_KEY ?? "test-service-key",
      redisUrl: d.UPSTASH_REDIS_URL ?? "redis://localhost:6379",
      angeloneMasterKey: d.ANGELONE_MASTER_KEY ?? "test-master-key-00000000000000000000000000000000",
      angeloneApiKey: d.ANGELONE_API_KEY ?? "test-api-key",
      angeloneClientId: d.ANGELONE_CLIENT_ID ?? "test-client",
      angelonePin: d.ANGELONE_PIN ?? "1234",
      angeloneTotpSecret: d.ANGELONE_TOTP_SECRET ?? "test-totp-secret-0000000000000000",
      alertWebhookUrl: d.ALERT_WEBHOOK_URL,
      nseHolidays: [],
      nodeEnv: "test",
      port: Number(d.PORT ?? "3000"),
      enableMarketSimulator: d.ENABLE_MARKET_SIMULATOR,
      paperExecutionMaxQuoteAgeMs: d.PAPER_EXECUTION_MAX_QUOTE_AGE_MS,
      paperExecutionAllowDelayed: d.PAPER_EXECUTION_ALLOW_DELAYED,
      paperInitialCashInr: d.PAPER_INITIAL_CASH_INR,
    };
    return cached;
  }
  // Production / development — all values required.
  const holidays = parseNseHolidays(d.NSE_HOLIDAYS_JSON);
  cached = {
    supabaseUrl: requireEnv("SUPABASE_URL", d.SUPABASE_URL),
    supabaseAnonKey: requireEnv("SUPABASE_ANON_KEY", d.SUPABASE_ANON_KEY),
    supabaseServiceKey: requireEnv("SUPABASE_SERVICE_ROLE_KEY", d.SUPABASE_SERVICE_ROLE_KEY),
    redisUrl: requireEnv("UPSTASH_REDIS_URL", d.UPSTASH_REDIS_URL),
    angeloneMasterKey: requireEnv("ANGELONE_MASTER_KEY", d.ANGELONE_MASTER_KEY),
    angeloneApiKey: requireEnv("ANGELONE_API_KEY", d.ANGELONE_API_KEY),
    angeloneClientId: requireEnv("ANGELONE_CLIENT_ID", d.ANGELONE_CLIENT_ID),
    angelonePin: requireEnv("ANGELONE_PIN", d.ANGELONE_PIN),
    angeloneTotpSecret: requireEnv("ANGELONE_TOTP_SECRET", d.ANGELONE_TOTP_SECRET),
    alertWebhookUrl: d.ALERT_WEBHOOK_URL,
    nseHolidays: holidays,
    nodeEnv: d.NODE_ENV,
    port: Number(d.PORT),
    enableMarketSimulator: d.ENABLE_MARKET_SIMULATOR,
    paperExecutionMaxQuoteAgeMs: d.PAPER_EXECUTION_MAX_QUOTE_AGE_MS,
    paperExecutionAllowDelayed: d.PAPER_EXECUTION_ALLOW_DELAYED,
    paperInitialCashInr: d.PAPER_INITIAL_CASH_INR,
  };
  return cached;
}

export function resetConfigForTests(): void {
  cached = undefined;
}

export interface StrategyJobSettings {
  /** Run queued strategy jobs inside the API process (server/plugins/strategy-jobs.ts). */
  inProcess: boolean;
  /** A single strategy job still running after this long is failed. */
  jobTimeBudgetMs: number;
}

const StrategyJobEnvSchema = z.object({
  STRATEGY_JOBS_IN_PROCESS: z.enum(["true", "false", "1", "0"]).optional(),
  STRATEGY_JOB_TIME_BUDGET_MS: z.coerce.number().int().min(10_000).default(15 * 60 * 1000),
});

/**
 * Read separately from getConfig() so the job runner does not depend on the broker and Supabase
 * secrets. The in-process runner defaults on outside tests: Render's free plan has one web
 * instance and no background workers, so without it queued jobs never run.
 */
export function readStrategyJobSettings(env: NodeJS.ProcessEnv = process.env): StrategyJobSettings {
  const parsed = StrategyJobEnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  const flag = parsed.data.STRATEGY_JOBS_IN_PROCESS;
  const testRun = env.BUN_TEST === "1" || env.NODE_ENV === "test";
  return {
    inProcess: flag === undefined ? !testRun : flag === "true" || flag === "1",
    jobTimeBudgetMs: parsed.data.STRATEGY_JOB_TIME_BUDGET_MS,
  };
}
