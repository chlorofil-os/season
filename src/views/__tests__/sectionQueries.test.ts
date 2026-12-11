import { describe, expect, it } from "vitest";
import type { CardQueryResult, CardRead } from "@chlorofil-os/core";
import { MAX_PARTS, SECTION_ROWS, sectionOf, sectionQueries, settingsFromFacts, upcomingDate } from "../focus/sectionQueries";

const base = { kind: "today", showCompletedToday: false, horizonDays: 7 } as const;

function task(id: string, facts: Record<string, unknown>): CardRead {
  return { meta: { id, title: id }, summary: { facts } } as unknown as CardRead;
}

function result(items: CardRead[], total = items.length): CardQueryResult {
  return { items, total } as unknown as CardQueryResult;
}

describe("Focus section queries (LLD §6.2)", () => {
  it("runs one query for Overdue and High Priority, two or three for Today, two for Next N Days", () => {
    expect(sectionQueries({ ...base, kind: "overdue" })).toHaveLength(1);
    expect(sectionQueries({ ...base, kind: "highPriority" })).toHaveLength(1);
    expect(sectionQueries(base)).toHaveLength(2);
    expect(sectionQueries({ ...base, showCompletedToday: true })).toHaveLength(3);
    expect(sectionQueries({ ...base, kind: "upcoming" })).toHaveLength(2);
    for (const kind of ["overdue", "today", "upcoming", "highPriority"] as const) {
      expect(sectionQueries({ ...base, kind, showCompletedToday: true }).length).toBeLessThanOrEqual(MAX_PARTS);
    }
  });

  it("Next N Days ends at daysFromNow(horizonDays)", () => {
    const [due] = sectionQueries({ ...base, kind: "upcoming", horizonDays: 3 });
    expect(JSON.stringify(due)).toContain('"fn":"season.daysFromNow","args":{"days":3}');
  });

  it("Today merges by id and drops finished tasks unless completed ones are shown", () => {
    const a = task("a", { "season.status": "todo" });
    const done = task("d", { "season.status": "done" });
    const merged = sectionOf(base, [result([a, done]), result([a])]);
    expect(merged.items.map((i) => i.meta.id)).toEqual(["a"]);
    const shown = sectionOf({ ...base, showCompletedToday: true }, [result([a, done]), result([a]), result([])]);
    expect(shown.items.map((i) => i.meta.id)).toEqual(["a", "d"]);
  });

  it("Next N Days sorts by the earlier of due and scheduled", () => {
    const late = task("late", { "season.dueAt": "2026-06-20T00:00:00.000Z" });
    const early = task("early", {
      "season.dueAt": "2026-06-25T00:00:00.000Z",
      "season.scheduledAt": "2026-06-16T00:00:00.000Z",
    });
    const s = sectionOf({ ...base, kind: "upcoming" }, [result([late, early]), result([early])]);
    expect(s.items.map((i) => i.meta.id)).toEqual(["early", "late"]);
  });

  it("Next N Days dates a row by its earliest date after today: scheduled, not a past due date", () => {
    const todayEnd = Date.parse("2026-06-15T23:59:59.999Z");
    const pastDue = task("pastDue", {
      "season.dueAt": "2026-06-10T00:00:00.000Z",
      "season.scheduledAt": "2026-06-18T00:00:00.000Z",
    });
    const dueSoon = task("dueSoon", { "season.dueAt": "2026-06-17T00:00:00.000Z" });
    expect(upcomingDate(pastDue, todayEnd)).toEqual({ at: Date.parse("2026-06-18T00:00:00.000Z"), scheduled: true });
    expect(upcomingDate(dueSoon, todayEnd)).toEqual({ at: Date.parse("2026-06-17T00:00:00.000Z"), scheduled: false });
    // Sorted by that date, not by the past due date.
    const s = sectionOf({ ...base, kind: "upcoming" }, [result([dueSoon]), result([pastDue])], todayEnd);
    expect(s.items.map((i) => i.meta.id)).toEqual(["dueSoon", "pastDue"]);
  });

  it("merged sections keep the first 100 rows and count the rest", () => {
    const many = (prefix: string, n: number) =>
      Array.from({ length: n }, (_, i) =>
        task(`${prefix}${i}`, { "season.dueAt": new Date(Date.UTC(2026, 5, 16, 0, i)).toISOString() }),
      );
    const s = sectionOf({ ...base, kind: "upcoming" }, [result(many("d", 80)), result(many("s", 70))]);
    expect(s.items).toHaveLength(SECTION_ROWS);
    expect(s).toMatchObject({ count: 150, more: false });
    // A part cut by its own page: more beyond the count.
    const cut = sectionOf({ ...base, kind: "upcoming" }, [result(many("d", 100), 300), result(many("s", 70))]);
    expect(cut.items).toHaveLength(SECTION_ROWS);
    expect(cut.more).toBe(true);
  });

  it("a single-query section counts the uncut total", () => {
    const s = sectionOf({ ...base, kind: "overdue" }, [result([task("a", {})], 250)]);
    expect(s).toMatchObject({ count: 250, more: false });
  });

  it("settings come from the section's own facts, with defaults for anything missing", () => {
    expect(
      settingsFromFacts({
        "season.sectionKind": "upcoming",
        "season.horizonDays": 14,
        "season.showCompletedToday": true,
      }),
    ).toEqual({ kind: "upcoming", horizonDays: 14, showCompletedToday: true });
    expect(settingsFromFacts(undefined)).toEqual(base);
    expect(settingsFromFacts({ "season.sectionKind": "bogus" }).kind).toBe("today");
  });
});
