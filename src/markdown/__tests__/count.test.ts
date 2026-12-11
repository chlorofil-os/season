import { describe, expect, it } from "vitest";
import { countWords } from "../count";

describe("countWords", () => {
  it("counts the words the notes read as, not markdown markers or link targets", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\n  ")).toBe(0);
    expect(countWords("one two  three")).toBe(3);
    expect(countWords("# Trip plan\n\n- [ ] Pack bags\n- [x] **Book** *hotel*")).toBe(6);
    expect(countWords("Read [the guide](https://example.com/a-long/path) first")).toBe(4);
    expect(countWords("> quoted words\n\n---\n\n1. first\n2. second")).toBe(4);
    expect(countWords("```\nconst x = 1;\n```")).toBe(3);
  });

  it("keeps contractions and hyphenated words whole, and counts other scripts", () => {
    expect(countWords("don't follow-up it’s")).toBe(3);
    expect(countWords("café naïve 東京 2026")).toBe(4);
    expect(countWords("— ... !!")).toBe(0);
  });
});
