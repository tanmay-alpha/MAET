import type { EndOfDayRunResult, SnapshotSession } from "./portfolio-snapshots";

export interface EndOfDaySnapshotRunner {
  sessionFor(now: Date): SnapshotSession;
  runEndOfDay(now: Date): Promise<EndOfDayRunResult>;
}

export interface PortfolioSnapshotSchedulerOptions {
  intervalMs?: number;
  onRun?: (result: EndOfDayRunResult) => void;
  onError?: (error: unknown) => void;
  /** Wait before revaluing a session that still has stale prices (default 30 minutes). */
  staleRetryMs?: number;
  /** Ticks are skipped while this returns false (the database circuit is open). */
  isDatabaseAvailable?: () => boolean;
}

/** Outside the session quote-service caches quotes this long, so an earlier retry would see the same price. */
const STALE_RETRY_MS = 30 * 60_000;

/**
 * Runs the end-of-day paper snapshot job in-process (Render runs a single web
 * instance and no background workers). Every tick after a session's close
 * runs the job until it completes without failures; the Postgres advisory
 * lock inside the job keeps overlapping instances from duplicating it. A
 * session is done only once no snapshot has stale prices, the one state in
 * which the job may still rewrite a final row; until then it is revalued every
 * `staleRetryMs`, up to the next session's open. After a restart the first
 * tick catches up the latest closed session.
 */
export class PortfolioSnapshotScheduler {
  private completedSessionDate: string | undefined;
  private staleRetry: { sessionDate: string; notBefore: number } | undefined;
  private inFlight: Promise<EndOfDayRunResult | null> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly runner: EndOfDaySnapshotRunner,
    private readonly options: PortfolioSnapshotSchedulerOptions = {}
  ) {}

  /** Runs the job when the latest session has closed and is not yet done; returns its result or null. */
  async tick(now: Date = new Date()): Promise<EndOfDayRunResult | null> {
    if (this.inFlight) return null;
    if (this.options.isDatabaseAvailable && !this.options.isDatabaseAvailable()) return null;
    const session = this.runner.sessionFor(now);
    if (!session.isFinal || this.completedSessionDate === session.date) return null;
    if (this.staleRetry?.sessionDate === session.date && now.getTime() < this.staleRetry.notBefore) return null;

    this.inFlight = this.runner.runEndOfDay(now);
    try {
      const result = await this.inFlight;
      if (result && result.status === "ran" && result.failed === 0) {
        if (result.stale === 0) this.completedSessionDate = result.date;
        else this.staleRetry = { sessionDate: result.date, notBefore: now.getTime() + (this.options.staleRetryMs ?? STALE_RETRY_MS) };
      }
      if (result) this.options.onRun?.(result);
      return result;
    } finally {
      this.inFlight = undefined;
    }
  }

  start(): void {
    if (this.timer) return;
    const run = () => {
      this.tick().catch((error) => this.options.onError?.(error));
    };
    this.timer = setInterval(run, this.options.intervalMs ?? 60_000);
    this.timer.unref?.();
    run();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight?.catch(() => undefined);
  }
}
