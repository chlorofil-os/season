import { describe, expect, it } from "vitest";
import {
  applyEdit,
  continueList,
  insertCode,
  insertLink,
  toggleLineFormat,
  wrapInline,
  type Edit,
  type Selection,
} from "../edit";

/** Runs `edit` on `marked`, where `«` `»` mark the selection (or `|` the caret), and marks the result the same way. */
function run(marked: string, make: (text: string, sel: Selection) => Edit | null): string | null {
  let text = marked;
  let start: number;
  let end: number;
  if (text.includes("|")) {
    start = end = text.indexOf("|");
    text = text.replace("|", "");
  } else {
    start = text.indexOf("«");
    text = text.replace("«", "");
    end = text.indexOf("»");
    text = text.replace("»", "");
  }
  const edit = make(text, { start, end });
  if (!edit) return null;
  const out = applyEdit(text, edit);
  const { start: s, end: e } = edit.select;
  return s === e ? out.slice(0, s) + "|" + out.slice(s) : out.slice(0, s) + "«" + out.slice(s, e) + "»" + out.slice(e);
}

describe("wrapInline", () => {
  const bold = (t: string, s: Selection) => wrapInline(t, s, "**", "bold text");

  it("wraps the selection, keeping edge spaces outside", () => {
    expect(run("a «word» b", bold)).toBe("a **«word»** b");
    expect(run("a« word »b", bold)).toBe("a **«word»** b");
  });

  it("unwraps a selection already inside the markers", () => {
    expect(run("a **«word»** b", bold)).toBe("a «word» b");
  });

  it("inserts the placeholder, selected, when nothing is selected", () => {
    expect(run("a |b", bold)).toBe("a **«bold text»**b");
    expect(run("x|", (t, s) => wrapInline(t, s, "*", "italic text"))).toBe("x*«italic text»*");
  });
});

describe("toggleLineFormat", () => {
  it("adds and removes a format on the caret's line, keeping the caret on the text", () => {
    expect(run("one\ntw|o", (t, s) => toggleLineFormat(t, s, "bullet"))).toBe("one\n- tw|o");
    expect(run("one\n- tw|o", (t, s) => toggleLineFormat(t, s, "bullet"))).toBe("one\ntw|o");
    expect(run("ti|tle", (t, s) => toggleLineFormat(t, s, "heading"))).toBe("## ti|tle");
    expect(run("## ti|tle", (t, s) => toggleLineFormat(t, s, "heading"))).toBe("ti|tle");
    expect(run("|said", (t, s) => toggleLineFormat(t, s, "quote"))).toBe("> |said");
  });

  it("numbers each selected line and skips blank lines in a selection", () => {
    expect(run("«a\n\nb\nc»", (t, s) => toggleLineFormat(t, s, "numbered"))).toBe("«1. a\n\n2. b\n3. c»");
    expect(run("«1. a\n2. b»", (t, s) => toggleLineFormat(t, s, "numbered"))).toBe("«a\nb»");
  });

  it("switches a list line to another list kind and keeps its indentation", () => {
    expect(run("- a|", (t, s) => toggleLineFormat(t, s, "task"))).toBe("- [ ] a|");
    expect(run("  1. a|", (t, s) => toggleLineFormat(t, s, "bullet"))).toBe("  - a|");
    expect(run("- [x] a|", (t, s) => toggleLineFormat(t, s, "task"))).toBe("a|");
    expect(run("- [ ] a|", (t, s) => toggleLineFormat(t, s, "bullet"))).toBe("- a|");
  });

  it("does not take in the next line when the selection ends at its start", () => {
    expect(run("«a\n»b", (t, s) => toggleLineFormat(t, s, "bullet"))).toBe("«- a»\nb");
  });
});

describe("insertLink", () => {
  it("links selected text and selects the URL placeholder", () => {
    expect(run("see «docs» now", (t, s) => insertLink(t, s, "link text", "https://"))).toBe("see [docs](«https://») now");
  });

  it("makes a selected URL the target and selects the label", () => {
    const out = run("x «https://a.io» y", (t, s) => insertLink(t, s, "link text", "https://"));
    expect(out).toBe("x [«link text»](https://a.io) y");
  });

  it("inserts a placeholder link with the label selected", () => {
    expect(run("x |", (t, s) => insertLink(t, s, "link text", "https://"))).toBe("x [«link text»](https://)");
  });
});

describe("insertCode", () => {
  it("wraps a one-line selection in backticks", () => {
    expect(run("run «npm ci» now", (t, s) => insertCode(t, s, "code"))).toBe("run `«npm ci»` now");
  });

  it("fences a selection of several lines, and an empty line", () => {
    expect(run("«a\nb»", (t, s) => insertCode(t, s, "code"))).toBe("```\n«a\nb»\n```");
    expect(run("x\n|\ny", (t, s) => insertCode(t, s, "code"))).toBe("x\n```\n|\n```\ny");
  });
});

describe("continueList", () => {
  it("continues bullets, numbers and task items with the same indentation", () => {
    expect(run("- a|", continueList)).toBe("- a\n- |");
    expect(run("  * a|", continueList)).toBe("  * a\n  * |");
    expect(run("9. a|", continueList)).toBe("9. a\n10. |");
    expect(run("1) a|", continueList)).toBe("1) a\n2) |");
    expect(run("- [x] done|", continueList)).toBe("- [x] done\n- [ ] |");
  });

  it("splits an item when the caret is inside its text", () => {
    expect(run("- ab|cd", continueList)).toBe("- ab\n- |cd");
  });

  it("ends the list on an item with no text", () => {
    expect(run("- a\n- |", continueList)).toBe("- a\n|");
    expect(run("- a\n- [ ] |", continueList)).toBe("- a\n|");
  });

  it("leaves Enter alone outside a list item's text or with a selection", () => {
    expect(run("plain|", continueList)).toBeNull();
    expect(run("|- a", continueList)).toBeNull();
    expect(run("- «a»", continueList)).toBeNull();
  });
});
