import { describe, expect, it } from "vitest";
import { isSafeHref, MAX_DEPTH, parseInline, parseMarkdown, plainText, setTaskChecked, type Block } from "../parse";

const text = (t: string) => ({ kind: "text", text: t });

/** The plain text of a paragraph or heading block. */
function paraText(block: Block | undefined): string {
  return block && (block.kind === "paragraph" || block.kind === "heading") ? plainText(block.children) : "";
}

describe("parseMarkdown blocks", () => {
  it("parses paragraphs, keeping a newline inside one as a line break", () => {
    expect(parseMarkdown("one\ntwo\n\nthree")).toEqual([
      { kind: "paragraph", children: [text("one"), { kind: "break" }, text("two")] },
      { kind: "paragraph", children: [text("three")] },
    ]);
    expect(parseMarkdown("")).toEqual([]);
    expect(parseMarkdown("\n \n\t\n")).toEqual([]);
    expect(parseMarkdown("a\r\nb")).toEqual([
      { kind: "paragraph", children: [text("a"), { kind: "break" }, text("b")] },
    ]);
  });

  it("parses ATX headings 1 to 6, dropping closing hashes; #tag is not a heading", () => {
    expect(parseMarkdown("# One\n### Three ###\n###### Six")).toEqual([
      { kind: "heading", level: 1, children: [text("One")] },
      { kind: "heading", level: 3, children: [text("Three")] },
      { kind: "heading", level: 6, children: [text("Six")] },
    ]);
    expect(parseMarkdown("# C#")[0]).toEqual({ kind: "heading", level: 1, children: [text("C#")] });
    expect(parseMarkdown("#tag")[0]).toEqual({ kind: "paragraph", children: [text("#tag")] });
    expect(parseMarkdown("####### seven")[0]?.kind).toBe("paragraph");
  });

  it("parses fenced code with its language, verbatim; an unclosed fence runs to the end", () => {
    expect(parseMarkdown("```ts\nconst a = **b**;\n<b>x</b>\n```\nafter")).toEqual([
      { kind: "code", lang: "ts", text: "const a = **b**;\n<b>x</b>" },
      { kind: "paragraph", children: [text("after")] },
    ]);
    expect(parseMarkdown("~~~\nx\n~~~")).toEqual([{ kind: "code", lang: "", text: "x" }]);
    expect(parseMarkdown("```\nnever closed\n# not a heading")).toEqual([
      { kind: "code", lang: "", text: "never closed\n# not a heading" },
    ]);
    // A shorter or different fence does not close it.
    expect(parseMarkdown("````\n```\n~~~~\n````")).toEqual([{ kind: "code", lang: "", text: "```\n~~~~" }]);
  });

  it("parses horizontal rules and blockquotes (nested, holding other blocks)", () => {
    expect(parseMarkdown("a\n\n---\n\n* * *\n___")).toEqual([
      { kind: "paragraph", children: [text("a")] },
      { kind: "hr" },
      { kind: "hr" },
      { kind: "hr" },
    ]);
    expect(parseMarkdown("> quoted\n> > deeper\n>\n> - item")).toEqual([
      {
        kind: "quote",
        children: [
          { kind: "paragraph", children: [text("quoted")] },
          { kind: "quote", children: [{ kind: "paragraph", children: [text("deeper")] }] },
          { kind: "list", ordered: false, start: 1, items: [{ task: null, children: [{ kind: "paragraph", children: [text("item")] }] }] },
        ],
      },
    ]);
  });

  it("parses bullet and numbered lists with nesting and a start number", () => {
    const blocks = parseMarkdown("- a\n- b\n  - b1\n  - b2\n- c\n\n3. three\n4. four");
    expect(blocks).toHaveLength(2);
    const bullets = blocks[0] as Extract<Block, { kind: "list" }>;
    expect(bullets.ordered).toBe(false);
    expect(bullets.items.map((i) => paraText(i.children[0]))).toEqual(["a", "b", "c"]);
    const nested = bullets.items[1]!.children[1] as Extract<Block, { kind: "list" }>;
    expect(nested.kind).toBe("list");
    expect(nested.items).toHaveLength(2);
    expect(blocks[1]).toMatchObject({ kind: "list", ordered: true, start: 3 });
    expect((blocks[1] as Extract<Block, { kind: "list" }>).items).toHaveLength(2);
  });

  it("nests a list indented by one space or four, under a bullet or a number", () => {
    for (const src of ["- a\n - b", "- a\n    - b", "1. a\n  - b", "1. a\n   - b"]) {
      const list = parseMarkdown(src)[0] as Extract<Block, { kind: "list" }>;
      expect(list.items, src).toHaveLength(1);
      expect(list.items[0]!.children[1]?.kind, src).toBe("list");
    }
  });

  it("keeps a list going over blank lines and ends it at a paragraph or another list kind", () => {
    const loose = parseMarkdown("- a\n\n- b\n\npara");
    expect(loose.map((b) => b.kind)).toEqual(["list", "paragraph"]);
    expect((loose[0] as Extract<Block, { kind: "list" }>).items).toHaveLength(2);
    expect(parseMarkdown("- a\n1. b").map((b) => b.kind)).toEqual(["list", "list"]);
    expect(parseMarkdown("- a\n* b").map((b) => b.kind)).toEqual(["list", "list"]);
    // A lazy continuation line joins the item's paragraph.
    const lazy = parseMarkdown("- a\ncontinued")[0] as Extract<Block, { kind: "list" }>;
    expect(paraText(lazy.items[0]!.children[0])).toBe("a continued");
  });

  it("parses task items with their source line, also nested and inside a quote", () => {
    const src = "intro\n\n- [ ] open\n- [x] done\n  - [X] nested\n> - [ ] quoted";
    const blocks = parseMarkdown(src);
    const list = blocks[1] as Extract<Block, { kind: "list" }>;
    expect(list.items[0]!.task).toEqual({ checked: false, line: 2 });
    expect(list.items[1]!.task).toEqual({ checked: true, line: 3 });
    expect((list.items[0]!.children[0] as { children: unknown }).children).toEqual([text("open")]);
    const nested = list.items[1]!.children[1] as Extract<Block, { kind: "list" }>;
    expect(nested.items[0]!.task).toEqual({ checked: true, line: 4 });
    const quote = blocks[2] as Extract<Block, { kind: "quote" }>;
    expect((quote.children[0] as Extract<Block, { kind: "list" }>).items[0]!.task).toEqual({ checked: false, line: 5 });
    // Not task items: no space after the box, or an ordinary link-like bracket.
    expect((parseMarkdown("- [ ]x")[0] as Extract<Block, { kind: "list" }>).items[0]!.task).toBeNull();
    expect((parseMarkdown("- [y] x")[0] as Extract<Block, { kind: "list" }>).items[0]!.task).toBeNull();
    expect((parseMarkdown("1. [x] numbered")[0] as Extract<Block, { kind: "list" }>).items[0]!.task).toEqual({
      checked: true,
      line: 0,
    });
  });
});

describe("parseInline", () => {
  it("parses bold, italic, strikethrough, code and nesting", () => {
    expect(parseInline("**b** *i* _i_ __b__ ~~s~~ `c`")).toEqual([
      { kind: "strong", children: [text("b")] },
      text(" "),
      { kind: "em", children: [text("i")] },
      text(" "),
      { kind: "em", children: [text("i")] },
      text(" "),
      { kind: "strong", children: [text("b")] },
      text(" "),
      { kind: "del", children: [text("s")] },
      text(" "),
      { kind: "code", text: "c" },
    ]);
    expect(parseInline("**bold *and italic***")).toEqual([
      { kind: "strong", children: [text("bold "), { kind: "em", children: [text("and italic")] }] },
    ]);
    expect(parseInline("***both***")).toEqual([{ kind: "em", children: [{ kind: "strong", children: [text("both")] }] }]);
  });

  it("leaves unmatched or space-flanked markers and intraword underscores as text", () => {
    expect(parseInline("2 * 3 * 4")).toEqual([text("2 * 3 * 4")]);
    expect(parseInline("**open")).toEqual([text("**open")]);
    expect(parseInline("snake_case_name")).toEqual([text("snake_case_name")]);
    expect(parseInline("~single~")).toEqual([text("~single~")]);
    expect(parseInline("`unclosed")).toEqual([text("`unclosed")]);
  });

  it("keeps code spans literal and honours backslash escapes", () => {
    expect(parseInline("`**not bold** <b>`")).toEqual([{ kind: "code", text: "**not bold** <b>" }]);
    expect(parseInline("``a ` b``")).toEqual([{ kind: "code", text: "a ` b" }]);
    expect(parseInline("\\*not em\\*")).toEqual([text("*not em*")]);
  });

  it("links http, https and mailto targets and nothing else", () => {
    expect(parseInline("[Season](https://example.com/a_(b)) x")).toEqual([
      { kind: "link", href: "https://example.com/a_(b)", children: [text("Season")] },
      text(" x"),
    ]);
    expect(parseInline('[t](http://x.io "title")')).toEqual([{ kind: "link", href: "http://x.io", children: [text("t")] }]);
    expect(parseInline("[mail](mailto:a@b.co)")).toEqual([{ kind: "link", href: "mailto:a@b.co", children: [text("mail")] }]);
    expect(parseInline("[**b**](https://x.io)")).toEqual([
      { kind: "link", href: "https://x.io", children: [{ kind: "strong", children: [text("b")] }] },
    ]);
    for (const bad of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox",
      "/relative",
      "#anchor",
      "file:///etc/passwd",
      "&#106;avascript:alert(1)",
    ]) {
      const nodes = parseInline(`[click](${bad})`);
      expect(nodes.some((n) => n.kind === "link"), bad).toBe(false);
    }
    expect(parseInline("[click](javascript:alert(1))")).toEqual([text("click")]);
  });

  it("autolinks <url>, <email> and bare http(s) URLs, trimming trailing punctuation", () => {
    expect(parseInline("<https://x.io/a>")).toEqual([{ kind: "link", href: "https://x.io/a", children: [text("https://x.io/a")] }]);
    expect(parseInline("<me@x.io>")).toEqual([{ kind: "link", href: "mailto:me@x.io", children: [text("me@x.io")] }]);
    expect(parseInline("see https://x.io/path.")).toEqual([
      text("see "),
      { kind: "link", href: "https://x.io/path", children: [text("https://x.io/path")] },
      text("."),
    ]);
    expect(parseInline("(https://x.io/a_(b))")).toEqual([
      text("("),
      { kind: "link", href: "https://x.io/a_(b)", children: [text("https://x.io/a_(b)")] },
      text(")"),
    ]);
    expect(parseInline("<javascript:alert(1)>")).toEqual([text("<javascript:alert(1)>")]);
    expect(parseInline("xhttps://x.io")).toEqual([text("xhttps://x.io")]);
    expect(parseInline("https://")).toEqual([text("https://")]);
  });

  it("keeps HTML as text", () => {
    expect(parseInline('<img src=x onerror="alert(1)"><script>alert(1)</script>')).toEqual([
      text('<img src=x onerror="alert(1)"><script>alert(1)</script>'),
    ]);
  });
});

describe("isSafeHref", () => {
  it("accepts http, https and mailto only, without spaces or control characters", () => {
    expect(isSafeHref("https://x.io")).toBe(true);
    expect(isSafeHref("HTTP://x.io")).toBe(true);
    expect(isSafeHref("mailto:a@b.c")).toBe(true);
    expect(isSafeHref("javascript:alert(1)")).toBe(false);
    expect(isSafeHref(" https://x.io")).toBe(false);
    expect(isSafeHref("https://x.io/\u0000")).toBe(false);
    expect(isSafeHref("https://")).toBe(false);
  });
});

describe("hostile input", () => {
  it("parses long and pathological input quickly", () => {
    const inputs = [
      "a".repeat(200_000),
      "*a".repeat(50_000),
      "[".repeat(50_000),
      "[a](".repeat(20_000),
      "`".repeat(50_000),
      "` ``".repeat(20_000),
      "<".repeat(50_000),
      " h".repeat(50_000),
      "_a ".repeat(50_000),
      "**".repeat(50_000),
      "~~a".repeat(30_000),
      "- ".repeat(5_000) + "x",
      "> ".repeat(5_000) + "x",
      "- [ ] task\n".repeat(10_000),
      "#".repeat(50_000) + " x",
      "# " + " ".repeat(50_000) + "x",
      "- - ".repeat(10_000) + "x",
    ];
    for (const src of inputs) {
      const t0 = performance.now();
      parseMarkdown(src);
      expect(performance.now() - t0, src.slice(0, 20)).toBeLessThan(1500);
    }
  });

  it("stops container nesting at MAX_DEPTH and keeps the rest as text", () => {
    let blocks: readonly Block[] = parseMarkdown("> ".repeat(MAX_DEPTH + 5) + "deep");
    let depth = 0;
    while (blocks[0]?.kind === "quote") {
      blocks = blocks[0].children;
      depth += 1;
    }
    expect(depth).toBe(MAX_DEPTH);
    expect(blocks[0]?.kind).toBe("paragraph");
    expect(paraText(blocks[0])).toBe("> > > > > deep");
  });
});

describe("setTaskChecked", () => {
  const src = "# List\n- [ ] one\r\n- [x] two\n  * [ ] nested\n> 1. [X] quoted\nplain [ ] text";

  it("flips only the box on the given line, keeping everything else byte for byte", () => {
    expect(setTaskChecked(src, 1, true)).toBe(src.replace("- [ ] one", "- [x] one"));
    expect(setTaskChecked(src, 2, false)).toBe(src.replace("- [x] two", "- [ ] two"));
    expect(setTaskChecked(src, 3, true)).toBe(src.replace("* [ ] nested", "* [x] nested"));
    expect(setTaskChecked(src, 4, false)).toBe(src.replace("1. [X] quoted", "1. [ ] quoted"));
  });

  it("changes nothing for a line that is no task item, is already in that state, or does not exist", () => {
    expect(setTaskChecked(src, 0, true)).toBe(src);
    expect(setTaskChecked(src, 5, true)).toBe(src);
    expect(setTaskChecked(src, 1, false)).toBe(src);
    expect(setTaskChecked(src, 2, true)).toBe(src);
    expect(setTaskChecked(src, 99, true)).toBe(src);
  });

  it("agrees with the parser's line numbers", () => {
    const list = parseMarkdown(src)[1] as Extract<Block, { kind: "list" }>;
    const line = list.items[0]!.task!.line;
    expect(setTaskChecked(src, line, true).split("\n")[line]).toBe("- [x] one\r");
  });
});
