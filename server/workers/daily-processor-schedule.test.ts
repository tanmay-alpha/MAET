import { describe, expect, it, spyOn } from "bun:test";
import { DailyProcessor } from "./daily-processor";
import {
  DailyProcessorSchedule,
  isDailyProcessorWindow,
  type DailyProcessorScheduleDeps,
} from "./daily-processor-schedule";

// 2026-11-05 is a Thursday. IST = UTC + 05:30.
const THU_1829_IST = new Date("2026-11-05T12:59:00.000Z");
const THU_1847_IST = new Date("2026-11-05T13:17:00.000Z");
const THU_1848_IST = new Date("2026-11-05T13:18:00.000Z");
const THU_2050_IST = new Date("2026-11-05T15:20:00.000Z");
const THU_2300_IST = new Date("2026-11-05T17:30:00.000Z");
const FRI_1900_IST = new Date("2026-11-06T13:30:00.000Z");
const SAT_1900_IST = new Date("2026-11-07T13:30:00.000Z");

const LOCK_TTL_MS = 2 * 60 * 60 * 1000;

/** Redis stand-in shared by "instances": an expiring lock plus a completion marker. */
function sharedStore() {
  let now = 0;
  const locks = new Map<string, number>();
  const completed = new Set<string>();
  return {
    setNow: (date: Date) => {
      now = date.getTime();
    },
    deps: {
      acquireLock: async (istDate: string) => {
        const expiresAt = locks.get(istDate);
        if (expiresAt !== undefined && expiresAt > now) return false;
        locks.set(istDate, now + LOCK_TTL_MS);
        return true;
      },
      isCompleted: async (istDate: string) => completed.has(istDate),
      markCompleted: async (istDate: string) => {
        completed.add(istDate);
      },
    } satisfies Partial<DailyProcessorScheduleDeps>,
  };
}

function instance(store: ReturnType<typeof sharedStore>, run: () => Promise<void> = async () => {}) {
  let runs = 0;
  const schedule = new DailyProcessorSchedule({
    ...store.deps,
    run: async () => {
      runs++;
      await run();
    },
    holidays: () => [],
  });
  return {
    tick: (now: Date) => {
      store.setNow(now);
      return schedule.tick(now);
    },
    runs: () => runs,
  };
}

describe("isDailyProcessorWindow", () => {
  it("opens at 18:30 IST on weekdays and stays open for the rest of the IST day", () => {
    expect(isDailyProcessorWindow(THU_1829_IST, [])).toBe(false);
    expect(isDailyProcessorWindow(THU_1847_IST, [])).toBe(true);
    expect(isDailyProcessorWindow(THU_2300_IST, [])).toBe(true);
  });

  it("is closed on weekends and exchange holidays", () => {
    expect(isDailyProcessorWindow(SAT_1900_IST, [])).toBe(false);
    expect(isDailyProcessorWindow(FRI_1900_IST, [new Date("2026-11-06")])).toBe(false);
  });
});

describe("DailyProcessorSchedule", () => {
  it("runs once per IST day even when the 18:30 tick was missed", async () => {
    const a = instance(sharedStore());
    expect(await a.tick(THU_1829_IST)).toBe(false);
    expect(await a.tick(THU_1847_IST)).toBe(true);
    expect(await a.tick(THU_2300_IST)).toBe(false);
    expect(await a.tick(FRI_1900_IST)).toBe(true);
    expect(a.runs()).toBe(2);
  });

  it("lets only one instance run per day, even after the lock expires", async () => {
    const store = sharedStore();
    const a = instance(store);
    const b = instance(store);
    await Promise.all([a.tick(THU_1847_IST), b.tick(THU_1847_IST)]);
    await b.tick(THU_2300_IST);
    expect(a.runs() + b.runs()).toBe(1);
  });

  it("retries the same evening once the lock of a failed run expires", async () => {
    const store = sharedStore();
    let fail = true;
    const a = instance(store, async () => {
      if (fail) throw new Error("ingestion crashed");
    });
    await expect(a.tick(THU_1847_IST)).rejects.toThrow("ingestion crashed");
    fail = false;
    // Lock still held: no immediate retry loop.
    expect(await a.tick(THU_1848_IST)).toBe(false);
    expect(await a.tick(THU_2050_IST)).toBe(true);
    expect(a.runs()).toBe(2);
    expect(await a.tick(THU_2300_IST)).toBe(false);
  });

  it("does not complete a fatal processor run and retries after the existing backoff", async () => {
    const processor = new DailyProcessor({ dryRun: true });
    const failure = spyOn(processor as unknown as {
      syncCompanyMasterEntries: () => Promise<number>;
    }, "syncCompanyMasterEntries").mockRejectedValue(new Error("company master unavailable"));
    const store = sharedStore();
    const schedule = instance(store, async () => { await processor.run(); });
    try {
      await expect(schedule.tick(THU_1847_IST)).rejects.toThrow("company master unavailable");
      expect(await store.deps.isCompleted("2026-11-05")).toBe(false);
      expect(await schedule.tick(THU_1848_IST)).toBe(false);
      await expect(schedule.tick(THU_2050_IST)).rejects.toThrow("company master unavailable");
      expect(schedule.runs()).toBe(2);
    } finally {
      failure.mockRestore();
    }
  });

  it("does not complete a run when every symbol failed", async () => {
    const processor = new DailyProcessor({
      symbols: ["RELIANCE", "TCS"], dryRun: true,
      syncCompanyMaster: false, syncFundamentals: false, syncCorporateActions: false,
      refreshClassifications: false, cleanupStaleData: false,
    });
    const failure = spyOn(processor as unknown as {
      processSymbol: () => Promise<never>;
    }, "processSymbol").mockRejectedValue(new Error("Yahoo unavailable"));
    const store = sharedStore();
    const schedule = instance(store, async () => { await processor.run(); });
    try {
      await expect(schedule.tick(THU_1847_IST)).rejects.toThrow("Every symbol failed");
      expect(await store.deps.isCompleted("2026-11-05")).toBe(false);
    } finally {
      failure.mockRestore();
    }
  });

  it("does not start a second run while one is in progress", async () => {
    const gate = Promise.withResolvers<void>();
    const a = instance(sharedStore(), () => gate.promise);
    const first = a.tick(THU_1847_IST);
    expect(await a.tick(THU_1847_IST)).toBe(false);
    gate.resolve();
    expect(await first).toBe(true);
    expect(a.runs()).toBe(1);
  });

  it("still runs once when the lock store is unavailable", async () => {
    const errors: unknown[] = [];
    let runs = 0;
    const down = async (): Promise<never> => {
      throw new Error("redis down");
    };
    const s = new DailyProcessorSchedule({
      acquireLock: down,
      isCompleted: down,
      markCompleted: down,
      run: async () => {
        runs++;
      },
      holidays: () => [],
      onLockError: (error) => errors.push(error),
    });
    await s.tick(THU_1847_IST);
    await s.tick(THU_2300_IST);
    expect(runs).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
  });
});
