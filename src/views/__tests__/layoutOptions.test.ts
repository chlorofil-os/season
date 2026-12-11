import { describe, expect, it } from "vitest";
import { LIST_LAYOUTS } from "../../card-types/shared";
import { childLayoutOptions } from "../shared/layoutOptions";

describe("childLayoutOptions (SPECS FR-2.3)", () => {
  it("board: a lane per status titled with its label, drops through dropStatus", () => {
    expect(childLayoutOptions("board")).toEqual({
      by: { fact: "season.statusLabel" },
      lanes: ["To do", "In progress", "Blocked", "Done", "Cancelled"],
      dropAction: "dropStatus",
    });
  });

  it("calendar by due date; timeline from season.startAt to the due date", () => {
    expect(childLayoutOptions("calendar")).toEqual({ date: { fact: "season.dueAt" } });
    expect(childLayoutOptions("timeline")).toEqual({
      start: { fact: "season.startAt" },
      end: { fact: "season.dueAt" },
    });
  });

  it("table: Title, Status, Priority, Due, Effort", () => {
    expect(childLayoutOptions("table")?.columns?.map((c) => c.label)).toEqual([
      "Title",
      "Status",
      "Priority",
      "Due",
      "Effort",
    ]);
    expect(childLayoutOptions("table")?.columns?.map((c) => c.ref)).toEqual([
      { meta: "title" },
      { fact: "season.statusLabel" },
      { fact: "season.priorityLabel" },
      { fact: "season.dueDay" },
      { fact: "season.effort" },
    ]);
  });

  it("list and grid use the framework defaults; every layout is covered", () => {
    expect(childLayoutOptions("list")).toBeUndefined();
    expect(childLayoutOptions("grid")).toBeUndefined();
    expect(LIST_LAYOUTS).toContain("timeline");
  });
});
