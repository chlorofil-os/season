import { describe, expect, it } from "vitest";
import { refuse, type CardQueryResult, type CardRead } from "@chlorofil-os/core";
import { countLabel, mergedSection, moreNote, singleSection } from "../focus/focusSections";

function card(id: string, status = "todo"): CardRead {
  return {
    meta: { id, title: id },
    summary: { facts: { "season.status": status } },
  } as unknown as CardRead;
}

function result(ids: readonly string[], total = ids.length): CardQueryResult {
  return { items: ids.map((id) => card(id)), total };
}

const refusal = refuse("outsideScope", "Outside the scope.");

describe("Focus sections past one query page (QUERY_LIMIT = 100)", () => {
  it("a single query counts its uncut total, not the page it returned", () => {
    const section = singleSection(result(["a", "b"], 250));
    expect(section.items.map((c) => c.meta.id)).toEqual(["a", "b"]);
    expect(section.count).toBe(250);
    expect(section.more).toBe(false);
    expect(countLabel(section)).toBe("250");
    expect(moreNote(section)).toBe("Showing the first 2 of 250.");
  });

  it("a single query that fits shows no note", () => {
    const section = singleSection(result(["a", "b"]));
    expect(countLabel(section)).toBe("2");
    expect(moreNote(section)).toBeNull();
  });

  it("a refused query is an empty section", () => {
    const section = singleSection(refusal);
    expect(section).toEqual({ items: [], count: 0, more: false });
    expect(mergedSection([refusal, refusal])).toEqual({ items: [], count: 0, more: false });
  });

  it("merged queries dedupe by id and filter; the count is exact when no part was cut", () => {
    const section = mergedSection(
      [result(["a", "b"]), { items: [card("b"), card("c", "done")], total: 2 }],
      (c) => c.summary.facts?.["season.status"] !== "done",
    );
    expect(section.items.map((c) => c.meta.id)).toEqual(["a", "b"]);
    expect(section).toMatchObject({ count: 2, more: false });
    expect(countLabel(section)).toBe("2");
    expect(moreNote(section)).toBeNull();
  });

  it("merged queries with a cut part give a lower bound: N+", () => {
    const section = mergedSection([result(["a", "b"], 300), result(["c"])]);
    expect(section).toMatchObject({ count: 3, more: true });
    expect(countLabel(section)).toBe("3+");
    expect(moreNote(section)).toBe("Showing the first 3; there are more.");
  });
});
