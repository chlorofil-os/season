import { describe, expect, it } from "vitest";
import { parseTagInput } from "../task/tagInput";

describe("parseTagInput", () => {
  it("splits on commas and trims each tag", () => {
    expect(parseTagInput("home, weekly ,errands")).toEqual(["home", "weekly", "errands"]);
  });

  it("drops a leading # so chips do not show ##", () => {
    expect(parseTagInput("#food, ##q2")).toEqual(["food", "q2"]);
  });

  it("keeps a # inside a tag", () => {
    expect(parseTagInput("c#")).toEqual(["c#"]);
  });

  it("yields nothing for blanks, bare commas and bare #", () => {
    expect(parseTagInput("")).toEqual([]);
    expect(parseTagInput(" , ,# ")).toEqual([]);
  });

  it("leaves case and duplicates to normalizeTags", () => {
    expect(parseTagInput("Work, work")).toEqual(["Work", "work"]);
  });
});
