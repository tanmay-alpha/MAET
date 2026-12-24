import { describe, expect, it } from "bun:test";
import { NSE_HOLIDAY_YEARS, parseNseCalendar, parseNseHolidays } from "./config";
import { computePhase, uncoveredIstYears } from "./domain/market/clock";
import { snapshotSessionFor } from "./modules/paper-trading/portfolio-snapshots";

// 2026-11-10 (Diwali-Balipratipada, a Tuesday) at 10:00 IST.
const DIWALI_MORNING = new Date("2026-11-10T04:30:00.000Z");
// 2026-12-31 (Thursday) at 10:00 IST: not an NSE holiday.
const NEW_YEARS_EVE_MORNING = new Date("2026-12-31T04:30:00.000Z");

describe("parseNseHolidays", () => {
  it("falls back to the bundled NSE calendar when NSE_HOLIDAYS_JSON is unset", () => {
    expect(computePhase(DIWALI_MORNING, parseNseHolidays(undefined))).toBe("HOLIDAY");
  });

  it("treats an empty NSE_HOLIDAYS_JSON array as unset", () => {
    expect(computePhase(DIWALI_MORNING, parseNseHolidays("[]"))).toBe("HOLIDAY");
  });

  it("adds NSE_HOLIDAYS_JSON entries to the bundled calendar", () => {
    const holidays = parseNseHolidays('["2026-12-31"]');
    expect(computePhase(NEW_YEARS_EVE_MORNING, holidays)).toBe("HOLIDAY");
    expect(computePhase(DIWALI_MORNING, holidays)).toBe("HOLIDAY");
  });

  it("does not duplicate a date present in both lists", () => {
    expect(parseNseHolidays('["2026-11-10"]')).toHaveLength(parseNseHolidays(undefined).length);
  });
});

describe("holiday date validation", () => {
  it.each([
    ["not JSON", "2026-12-31", /not valid JSON/],
    ["not an array", '{"2026-12-31":true}', /NSE_HOLIDAYS_JSON/],
    ["a non-string entry", "[20261231]", /NSE_HOLIDAYS_JSON/],
    ["a day-month swap", '["2026-31-12"]', /YYYY-MM-DD/],
    ["a day that does not exist", '["2026-02-30"]', /YYYY-MM-DD/],
    ["an unpadded date", '["2026-2-3"]', /YYYY-MM-DD/],
    ["a repeated date", '["2027-05-03","2027-05-03"]', /duplicate 2027-05-03/],
  ])("rejects an override that is %s", (_case, json, message) => {
    expect(() => parseNseHolidays(json)).toThrow(message);
  });

  const year = (year: number, ...dates: string[]) => ({
    year,
    sources: ["https://example.com/circular.pdf"],
    holidays: dates.map((date) => ({ date, description: "Holiday" })),
  });

  it("rejects a bundled year with malformed, repeated, misfiled, unsourced or missing dates", () => {
    expect(() => parseNseCalendar([year(2030, "2030-02-30")])).toThrow(/YYYY-MM-DD/);
    expect(() => parseNseCalendar([year(2030, "2030-01-26", "2030-01-26")])).toThrow(/duplicate 2030-01-26/);
    expect(() => parseNseCalendar([year(2030, "2031-01-26")])).toThrow(/2031-01-26 not in 2030/);
    expect(() => parseNseCalendar([year(2030, "2030-01-26"), year(2030, "2030-08-15")])).toThrow(/duplicate 2030/);
    expect(() => parseNseCalendar([{ ...year(2030, "2030-01-26"), sources: [] }])).toThrow(/sources/);
    expect(() => parseNseCalendar([year(2030)])).toThrow(/holidays/);
  });
});

describe("year coverage across the IST year boundary", () => {
  const ist = (date: string, time: string) => new Date(`${date}T${time}:00.000+05:30`);
  const uncoveredAt = (now: Date, years: readonly number[]) => uncoveredIstYears(now, now, years);

  it("switches year at IST midnight, not UTC midnight", () => {
    // Both instants are 2026-12-31 in UTC.
    expect(uncoveredAt(ist("2026-12-31", "23:59"), [2026])).toEqual([]);
    expect(uncoveredAt(ist("2027-01-01", "00:00"), [2026])).toEqual([2027]);
    expect(uncoveredAt(ist("2027-01-01", "00:00"), NSE_HOLIDAY_YEARS)).toEqual([]);
    expect(uncoveredIstYears(ist("2026-10-01", "10:00"), ist("2028-01-03", "10:00"), [2027])).toEqual([2026, 2028]);
  });

  it("does not treat a year as covered because of an isolated override", () => {
    const holidays = parseNseHolidays('["2028-05-02"]');
    // The override closes its own day, but Republic Day 2028 would still trade: the year stays uncovered.
    expect(computePhase(ist("2028-05-02", "10:00"), holidays)).toBe("HOLIDAY");
    expect(computePhase(ist("2028-01-26", "10:00"), holidays)).toBe("OPEN");
    expect(uncoveredAt(ist("2028-05-02", "10:00"), NSE_HOLIDAY_YEARS)).toEqual([2028]);
  });

  it("phases real closures, weekends and ordinary days around the new year", () => {
    const holidays = parseNseHolidays(undefined);
    const phaseAtTen = (date: string) => computePhase(ist(date, "10:00"), holidays);
    expect(phaseAtTen("2026-12-25")).toBe("HOLIDAY"); // Christmas, a Friday
    expect(phaseAtTen("2026-12-26")).toBe("CLOSED"); // Saturday
    expect(phaseAtTen("2026-12-31")).toBe("OPEN");
    expect(computePhase(ist("2026-12-31", "23:59"), holidays)).toBe("AFTER_HOURS");
    expect(computePhase(ist("2027-01-01", "00:00"), holidays)).toBe("CLOSED");
    expect(phaseAtTen("2027-01-01")).toBe("OPEN"); // not an NSE holiday
    expect(phaseAtTen("2027-01-02")).toBe("CLOSED"); // Saturday
    expect(phaseAtTen("2027-01-26")).toBe("HOLIDAY"); // Republic Day, a Tuesday
  });

  it("values the last session of 2026 until the first of 2027 opens", () => {
    const holidays = parseNseHolidays(undefined);
    expect(snapshotSessionFor(ist("2026-12-31", "15:44"), holidays)).toEqual({ date: "2026-12-31", isFinal: false });
    expect(snapshotSessionFor(ist("2027-01-01", "00:00"), holidays)).toEqual({ date: "2026-12-31", isFinal: true });
    expect(snapshotSessionFor(ist("2027-01-01", "09:15"), holidays)).toEqual({ date: "2027-01-01", isFinal: false });
    // Christmas Friday and its weekend still value Thursday 24 December.
    expect(snapshotSessionFor(ist("2026-12-27", "12:00"), holidays)).toEqual({ date: "2026-12-24", isFinal: true });
  });
});
