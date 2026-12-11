import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  seasonDaysFromNow,
  seasonToday,
  seasonTodayEnd,
  seasonTodayStart,
} from "../dateFunctions";

/** Node's `process`, declared locally: the project has no `@types/node`. */
declare const process: { env: { TZ?: string } };

describe("dateFunctions", () => {
  it("computes local calendar day and boundaries for positive, negative, and zero offsets", () => {
    const env = { now: "2026-06-15T20:00:00.000Z" };

    // UTC (0): 2026-06-15
    expect(seasonToday({ tzOffsetMinutes: 0 }, env)).toBe("2026-06-15");
    expect(seasonTodayStart({ tzOffsetMinutes: 0 }, env)).toBe("2026-06-15T00:00:00.000Z");
    expect(seasonTodayEnd({ tzOffsetMinutes: 0 }, env)).toBe("2026-06-15T23:59:59.999Z");
    expect(seasonDaysFromNow({ days: 7, tzOffsetMinutes: 0 }, env)).toBe(
      "2026-06-22T23:59:59.999Z",
    );

    // IST (+330 = +5:30): 2026-06-15T20:00Z is 2026-06-16 01:30 IST!
    expect(seasonToday({ tzOffsetMinutes: 330 }, env)).toBe("2026-06-16");
    expect(seasonTodayStart({ tzOffsetMinutes: 330 }, env)).toBe("2026-06-15T18:30:00.000Z");
    expect(seasonTodayEnd({ tzOffsetMinutes: 330 }, env)).toBe("2026-06-16T18:29:59.999Z");

    // EST (-300 = -5:00): 2026-06-15T03:00Z is 2026-06-14 22:00 EST!
    const earlyUtc = { now: "2026-06-15T03:00:00.000Z" };
    expect(seasonToday({ tzOffsetMinutes: -300 }, earlyUtc)).toBe("2026-06-14");
    expect(seasonTodayStart({ tzOffsetMinutes: -300 }, earlyUtc)).toBe(
      "2026-06-14T05:00:00.000Z",
    );
    expect(seasonTodayEnd({ tzOffsetMinutes: -300 }, earlyUtc)).toBe(
      "2026-06-15T04:59:59.999Z",
    );
  });

  it("computes local boundaries without tzOffsetMinutes using local calendar fields", () => {
    const env = { now: "2026-03-08T12:00:00.000Z" };
    const start = seasonTodayStart({}, env);
    const end = seasonTodayEnd({}, env);
    const week = seasonDaysFromNow({ days: 7 }, env);
    expect(Date.parse(start)).toBeLessThan(Date.parse(end));
    expect(Date.parse(week)).toBeGreaterThan(Date.parse(end));
  });
});

/**
 * DST transitions in America/New_York (no `tzOffsetMinutes`, so the local-calendar path runs).
 * The zone is set on `process.env.TZ` for these tests only; Node re-reads it on assignment.
 * If the runtime ignores the assignment (no ICU tz data), the tests skip instead of failing.
 */
describe("dateFunctions across DST (America/New_York)", () => {
  const ZONE = "America/New_York";
  let savedTz: string | undefined;

  beforeEach((ctx) => {
    savedTz = process.env.TZ;
    process.env.TZ = ZONE;
    // EST in January is UTC-5, EDT in July is UTC-4.
    const jan = new Date("2026-01-15T12:00:00Z").getTimezoneOffset();
    const jul = new Date("2026-07-15T12:00:00Z").getTimezoneOffset();
    if (jan !== 300 || jul !== 240) ctx.skip();
  });

  afterEach(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });

  const HOUR = 3_600_000;
  const dayLength = (env: { now: string }) =>
    Date.parse(seasonTodayEnd({}, env)) + 1 - Date.parse(seasonTodayStart({}, env));

  it("spring forward (2026-03-08) is a 23 h day", () => {
    const env = { now: "2026-03-08T12:00:00.000Z" }; // 08:00 EDT
    expect(seasonToday({}, env)).toBe("2026-03-08");
    expect(seasonTodayStart({}, env)).toBe("2026-03-08T05:00:00.000Z"); // 00:00 EST
    expect(seasonTodayEnd({}, env)).toBe("2026-03-09T03:59:59.999Z"); // 23:59:59.999 EDT
    expect(dayLength(env)).toBe(23 * HOUR);

    // From the day before (EST), daysFromNow lands on EDT end-of-day instants.
    const before = { now: "2026-03-07T17:00:00.000Z" }; // 12:00 EST
    expect(seasonTodayEnd({}, before)).toBe("2026-03-08T04:59:59.999Z");
    expect(seasonDaysFromNow({ days: 1 }, before)).toBe("2026-03-09T03:59:59.999Z");
    expect(seasonDaysFromNow({ days: 7 }, before)).toBe("2026-03-15T03:59:59.999Z");
    expect(seasonDaysFromNow({ days: 0 }, before)).toBe(seasonTodayEnd({}, before));
  });

  it("fall back (2026-11-01) is a 25 h day", () => {
    const env = { now: "2026-11-01T12:00:00.000Z" }; // 07:00 EST
    expect(seasonToday({}, env)).toBe("2026-11-01");
    expect(seasonTodayStart({}, env)).toBe("2026-11-01T04:00:00.000Z"); // 00:00 EDT
    expect(seasonTodayEnd({}, env)).toBe("2026-11-02T04:59:59.999Z"); // 23:59:59.999 EST
    expect(dayLength(env)).toBe(25 * HOUR);

    expect(seasonDaysFromNow({ days: -1 }, env)).toBe("2026-11-01T03:59:59.999Z"); // Oct 31 EDT
    expect(seasonDaysFromNow({ days: 7 }, env)).toBe("2026-11-09T04:59:59.999Z");

    // 22:30 EST on Nov 1 is already Nov 2 in UTC; the local day is still Nov 1.
    const lateEvening = { now: "2026-11-02T03:30:00.000Z" };
    expect(seasonToday({}, lateEvening)).toBe("2026-11-01");
    expect(seasonTodayStart({}, lateEvening)).toBe("2026-11-01T04:00:00.000Z");
    expect(seasonTodayEnd({}, lateEvening)).toBe("2026-11-02T04:59:59.999Z");
  });

  it("an explicit tzOffsetMinutes ignores the process zone (fixed offset)", () => {
    const env = { now: "2026-03-08T12:00:00.000Z" };
    expect(seasonTodayStart({ tzOffsetMinutes: -300 }, env)).toBe("2026-03-08T05:00:00.000Z");
    expect(seasonTodayEnd({ tzOffsetMinutes: -300 }, env)).toBe("2026-03-09T04:59:59.999Z");
  });
});
