import { describe, expect, it } from "vitest";
import { membersFrom } from "../reminderSync";

describe("membersFrom (workspace.people.list structuredContent)", () => {
  it("reads ids from { items: [{ id, name }] }", () => {
    expect(
      membersFrom({ items: [{ id: "u1", name: "Ann" }, { id: "u2", name: "Bob" }] }),
    ).toEqual(["u1", "u2"]);
  });

  it("skips entries without a non-empty string id", () => {
    expect(membersFrom({ items: [{ id: "" }, { name: "x" }, null, 7, { id: 3 }, { id: "u3" }] })).toEqual([
      "u3",
    ]);
  });

  it("gives no members for the old `people` key, null or an empty list", () => {
    expect(membersFrom({ people: [{ id: "u1" }] })).toEqual([]);
    expect(membersFrom(null)).toEqual([]);
    expect(membersFrom(undefined)).toEqual([]);
    expect(membersFrom({ items: [] })).toEqual([]);
  });
});
