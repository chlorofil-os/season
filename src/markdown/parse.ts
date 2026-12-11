/**
 * Season's markdown subset (LLD §6.8): a pure, dependency-free parser from a task's notes to a
 * small AST. No DOM, no React, no HTML: the renderer (`Markdown.tsx`) turns the AST into React
 * elements, so raw HTML in the source is only ever text.
 *
 * Blocks: paragraphs (a newline inside one is a line break), ATX headings, fenced code (``` or ~~~,
 * an unclosed fence runs to the end), bullet and numbered lists with nesting, task items
 * (`- [ ]` / `- [x]`), blockquotes, horizontal rules. Inline: `**bold**` / `__bold__`, `*italic*` /
 * `_italic_`, `~~strike~~`, `` `code` ``, `[text](url)`, `<url>` and bare `http(s)://` autolinks,
 * backslash escapes. A link is kept only for `http:`, `https:` and `mailto:`; any other target
 * renders its text without a link.
 *
 * Linear in the input: every search is bounded or remembers where it failed, and container nesting
 * stops at `MAX_DEPTH` (deeper markers stay text), so hostile input cannot hang or overflow the stack.
 */

export type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "strong"; readonly children: readonly Inline[] }
  | { readonly kind: "em"; readonly children: readonly Inline[] }
  | { readonly kind: "del"; readonly children: readonly Inline[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly href: string; readonly children: readonly Inline[] }
  | { readonly kind: "break" };

/** A list item; `task` is set for `[ ]` / `[x]` items, with the 0-based source line of its marker. */
export interface ListItem {
  readonly children: readonly Block[];
  readonly task: { readonly checked: boolean; readonly line: number } | null;
}

export type Block =
  | { readonly kind: "paragraph"; readonly children: readonly Inline[] }
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly children: readonly Inline[] }
  | { readonly kind: "code"; readonly lang: string; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly start: number; readonly items: readonly ListItem[] }
  | { readonly kind: "quote"; readonly children: readonly Block[] }
  | { readonly kind: "hr" };

/** How deep lists, quotes and emphasis may nest before markers are read as text. */
export const MAX_DEPTH = 12;

/** A source line: its text with the container prefixes removed, and its 0-based line number. */
interface Line {
  readonly text: string;
  readonly line: number;
}

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const LIST_ITEM = /^( {0,3})([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*))?$/;
const TASK = /^\[([ xX])\](?:[ \t]+(.*))?$/;

/** Leading spaces of a line (tabs count as 4). */
function indentOf(text: string): number {
  let n = 0;
  for (const ch of text) {
    if (ch === " ") n += 1;
    else if (ch === "\t") n += 4;
    else break;
  }
  return n;
}

/** `text` without its first `n` columns of indentation (tabs expand to 4). */
function stripIndent(text: string, n: number): string {
  let col = 0;
  let i = 0;
  while (i < text.length && col < n) {
    const ch = text[i];
    if (ch === " ") col += 1;
    else if (ch === "\t") col += 4;
    else break;
    i += 1;
  }
  return (col > n ? " ".repeat(col - n) : "") + text.slice(i);
}

const isBlank = (text: string): boolean => text.trim() === "";

interface Marker {
  readonly indent: number;
  readonly ordered: boolean;
  /** The bullet character, or the ordered delimiter (`.` / `)`). */
  readonly symbol: string;
  readonly start: number;
  /** Column where the item's content starts. */
  readonly contentIndent: number;
  readonly rest: string;
}

function listMarker(text: string): Marker | null {
  const m = LIST_ITEM.exec(text);
  if (!m) return null;
  const indent = m[1]!.length;
  const raw = m[2]!;
  const spacing = m[3] ?? "";
  const rest = m[4] ?? "";
  const ordered = /\d/.test(raw[0]!);
  const gap = spacing.length === 0 || spacing.length > 4 || rest === "" ? 1 : spacing.length;
  return {
    indent,
    ordered,
    symbol: ordered ? raw.slice(-1) : raw,
    start: ordered ? Number(raw.slice(0, -1)) : 1,
    contentIndent: indent + raw.length + gap,
    rest: spacing.length > 4 ? spacing.slice(1) + rest : rest,
  };
}

/** Whether `text` opens a block other than a paragraph (it ends a paragraph). */
function startsBlock(text: string, containers: boolean): boolean {
  if (FENCE.test(text) || HEADING.test(text) || HR.test(text)) return true;
  if (!containers) return false;
  if (QUOTE.test(text)) return true;
  const marker = listMarker(text);
  return marker !== null && marker.rest.trim() !== "";
}

/** Parses `source` into blocks. */
export function parseMarkdown(source: string): Block[] {
  const lines = source
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((text, line) => ({ text, line }));
  return parseBlocks(lines, 0);
}

function parseBlocks(lines: readonly Line[], depth: number): Block[] {
  const blocks: Block[] = [];
  const containers = depth < MAX_DEPTH;
  let i = 0;
  while (i < lines.length) {
    const { text } = lines[i]!;
    if (isBlank(text)) {
      i += 1;
      continue;
    }

    const fence = FENCE.exec(text);
    if (fence && !(fence[2]![0] === "`" && fence[3]!.includes("`"))) {
      const indent = fence[1]!.length;
      const mark = fence[2]!;
      const close = new RegExp(`^ {0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}[ \\t]*$`);
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !close.test(lines[i]!.text)) {
        body.push(stripIndent(lines[i]!.text, indent));
        i += 1;
      }
      i += 1;
      blocks.push({ kind: "code", lang: fence[3]!.trim().split(/\s+/)[0] ?? "", text: body.join("\n") });
      continue;
    }

    const heading = HEADING.exec(text);
    if (heading) {
      const content = (heading[2] ?? "").trimEnd().replace(/(?:^|[ \t])#+$/, "").trimEnd();
      const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({ kind: "heading", level, children: parseInline(content) });
      i += 1;
      continue;
    }

    if (HR.test(text)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    if (containers && QUOTE.test(text)) {
      const inner: Line[] = [];
      while (i < lines.length) {
        const q = QUOTE.exec(lines[i]!.text);
        if (!q) break;
        inner.push({ text: q[1]!, line: lines[i]!.line });
        i += 1;
      }
      blocks.push({ kind: "quote", children: parseBlocks(inner, depth + 1) });
      continue;
    }

    const marker = containers ? listMarker(text) : null;
    if (marker) {
      const parsed = parseList(lines, i, marker, depth);
      blocks.push(parsed.block);
      i = parsed.next;
      continue;
    }

    const para: string[] = [text.trim()];
    i += 1;
    while (i < lines.length && !isBlank(lines[i]!.text) && !startsBlock(lines[i]!.text, containers)) {
      para.push(lines[i]!.text.trim());
      i += 1;
    }
    blocks.push({ kind: "paragraph", children: parseInline(para.join("\n")) });
  }
  return blocks;
}

/** Whether `b` continues the list that `a` started (same kind and symbol). */
const sameList = (a: Marker, b: Marker): boolean => a.ordered === b.ordered && a.symbol === b.symbol;

function parseList(
  lines: readonly Line[],
  from: number,
  first: Marker,
  depth: number,
): { block: Block; next: number } {
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const marker = listMarker(lines[i]!.text);
    if (!marker || !sameList(first, marker) || marker.indent > first.indent + 3) break;
    const markerLine = lines[i]!.line;
    const body: Line[] = [{ text: marker.rest, line: markerLine }];
    i += 1;
    let lastBlank = false;
    while (i < lines.length) {
      const { text, line } = lines[i]!;
      if (isBlank(text)) {
        body.push({ text: "", line });
        lastBlank = true;
        i += 1;
        continue;
      }
      const indent = indentOf(text);
      if (indent >= marker.contentIndent) {
        body.push({ text: stripIndent(text, marker.contentIndent), line });
      } else if (indent > marker.indent && listMarker(text)) {
        // A nested list indented less than the content column still belongs to this item.
        body.push({ text: stripIndent(text, Math.min(indent, marker.contentIndent)), line });
      } else if (!lastBlank && !startsBlock(text, true)) {
        body.push({ text: text.trim(), line });
      } else {
        break;
      }
      lastBlank = false;
      i += 1;
    }
    while (body.length > 1 && isBlank(body[body.length - 1]!.text)) body.pop();

    const task = TASK.exec(marker.rest);
    if (task) body[0] = { text: task[2] ?? "", line: markerLine };
    items.push({
      children: parseBlocks(body, depth + 1),
      task: task ? { checked: task[1] !== " ", line: markerLine } : null,
    });

    // A blank line between items keeps the list going; anything else ends it.
    let j = i;
    while (j < lines.length && isBlank(lines[j]!.text)) j += 1;
    const after = j < lines.length ? listMarker(lines[j]!.text) : null;
    if (after && sameList(first, after) && after.indent <= first.indent + 3) i = j;
    else break;
  }
  return {
    block: { kind: "list", ordered: first.ordered, start: first.start, items },
    next: i,
  };
}

/** Link targets the renderer may link to (LLD §6.8). */
export function isSafeHref(href: string): boolean {
  return /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(href) && !/[\u0000-\u001f\u007f]/.test(href);
}

const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /\s/;
/** How far a link's label and target may run; past that the bracket is text. */
const MAX_LABEL = 1000;
const MAX_HREF = 2048;
const BARE_URL = /https?:\/\/[^\s<]+/iy;
const ANGLE_LINK = /<([a-z][a-z0-9+.-]{1,31}:[^\s<>]*|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)>/iy;
const URL_TRAIL = /[.,:;!?"'*_~]+$/;

/** Trims trailing punctuation and an unbalanced `)` from a bare URL, as GFM does. */
function trimBareUrl(url: string): string {
  let out = url.replace(URL_TRAIL, "");
  while (out.endsWith(")")) {
    const open = out.split("(").length - 1;
    const close = out.split(")").length - 1;
    if (close <= open) break;
    out = out.slice(0, -1).replace(URL_TRAIL, "");
  }
  return out;
}

/** The first value in ascending `sorted` that is >= `min`, or -1. */
function firstAtLeast(sorted: readonly number[], min: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid]! < min) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo]! : -1;
}

/** Length of the run of `ch` starting at `at`. */
function runLength(text: string, at: number, ch: string): number {
  let n = 0;
  while (text[at + n] === ch) n += 1;
  return n;
}

/** Parses inline markdown; `depth` bounds emphasis and link nesting. */
export function parseInline(text: string, depth = 0, inLink = false): Inline[] {
  const out: Inline[] = [];
  let buffer = "";
  /** Backtick run lengths whose closer search failed from some position: later ones fail too. */
  const failed = new Map<string, number>();

  const flush = () => {
    if (buffer) out.push({ kind: "text", text: buffer });
    buffer = "";
  };
  const push = (node: Inline) => {
    flush();
    out.push(node);
  };

  /** Closing positions per delimiter (`*2`): runs of exactly that length, and ends of longer runs. */
  const closers = new Map<string, { readonly exact: number[]; readonly longer: number[] }>();

  /**
   * Where `len` × `ch` closes an emphasis opened before `from`: the first run of exactly `len` that
   * can close, else the end of a longer run that ends a word (`**bold *both***`). One scan per
   * delimiter, so many openers stay linear.
   */
  const findCloser = (ch: string, len: number, from: number): number => {
    const key = ch + len;
    let found = closers.get(key);
    if (!found) {
      found = { exact: [], longer: [] };
      let at = text.indexOf(ch);
      while (at !== -1) {
        const run = runLength(text, at, ch);
        const before = text[at - 1] ?? " ";
        const after = text[at + run] ?? " ";
        const closes = !SPACE.test(before) && (ch !== "_" || !WORD.test(after));
        if (closes && run === len) found.exact.push(at);
        else if (closes && run > len && (SPACE.test(after) || PUNCTUATION.test(after))) {
          found.longer.push(at + run - len);
        }
        at = text.indexOf(ch, at + run);
      }
      closers.set(key, found);
    }
    const exact = firstAtLeast(found.exact, from);
    return exact !== -1 ? exact : firstAtLeast(found.longer, from);
  };

  let i = 0;
  while (i < text.length) {
    const ch = text[i]!;

    if (ch === "\\" && i + 1 < text.length && PUNCTUATION.test(text[i + 1]!)) {
      buffer += text[i + 1];
      i += 2;
      continue;
    }

    if (ch === "\n") {
      push({ kind: "break" });
      i += 1;
      continue;
    }

    if (ch === "`") {
      const run = runLength(text, i, "`");
      const key = "`" + run;
      const failedAt = failed.get(key);
      let close = -1;
      if (failedAt === undefined || failedAt > i) {
        let at = text.indexOf("`", i + run);
        while (at !== -1) {
          const len = runLength(text, at, "`");
          if (len === run) {
            close = at;
            break;
          }
          at = text.indexOf("`", at + len);
        }
        if (close === -1) failed.set(key, i);
      }
      if (close !== -1) {
        let code = text.slice(i + run, close).replace(/\n/g, " ");
        if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim() !== "") {
          code = code.slice(1, -1);
        }
        push({ kind: "code", text: code });
        i = close + run;
      } else {
        buffer += "`".repeat(run);
        i += run;
      }
      continue;
    }

    if (ch === "[" && !inLink && depth < MAX_DEPTH) {
      const link = readLink(text, i);
      if (link) {
        const children = parseInline(link.label, depth + 1, true);
        if (isSafeHref(link.href)) push({ kind: "link", href: link.href, children });
        else {
          flush();
          out.push(...children);
        }
        i = link.end;
        continue;
      }
    }

    if (ch === "<" && !inLink) {
      ANGLE_LINK.lastIndex = i;
      const m = ANGLE_LINK.exec(text);
      if (m) {
        const target = m[1]!;
        const href = target.includes(":") ? target : `mailto:${target}`;
        if (isSafeHref(href)) {
          push({ kind: "link", href, children: [{ kind: "text", text: target }] });
          i += m[0].length;
          continue;
        }
      }
    }

    if ((ch === "h" || ch === "H") && !inLink && !WORD.test(text[i - 1] ?? " ")) {
      BARE_URL.lastIndex = i;
      const m = BARE_URL.exec(text);
      if (m) {
        const url = trimBareUrl(m[0]);
        if (url.length > url.indexOf("//") + 2 && isSafeHref(url)) {
          push({ kind: "link", href: url, children: [{ kind: "text", text: url }] });
          i += url.length;
          continue;
        }
      }
    }

    if ((ch === "*" || ch === "_" || ch === "~") && depth < MAX_DEPTH) {
      const run = runLength(text, i, ch);
      const before = text[i - 1] ?? " ";
      const next = text[i + run] ?? " ";
      const opens = !SPACE.test(next) && (ch !== "_" || !WORD.test(before));
      const len = ch === "~" ? (run === 2 ? 2 : 0) : Math.min(run, 3);
      if (opens && len > 0) {
        const close = findCloser(ch, len, i + run);
        if (close !== -1) {
          buffer += ch.repeat(run - len);
          const inner = parseInline(text.slice(i + run, close), depth + 1, inLink);
          if (ch === "~") push({ kind: "del", children: inner });
          else if (len === 1) push({ kind: "em", children: inner });
          else if (len === 2) push({ kind: "strong", children: inner });
          else push({ kind: "em", children: [{ kind: "strong", children: inner }] });
          i = close + len;
          continue;
        }
      }
      buffer += ch.repeat(run);
      i += run;
      continue;
    }

    buffer += ch;
    i += 1;
  }
  flush();
  return out;
}

/** `[label](href)` at `at`: the label, the target and the index after `)`, or null. */
function readLink(text: string, at: number): { label: string; href: string; end: number } | null {
  let level = 0;
  let close = -1;
  const limit = Math.min(text.length, at + MAX_LABEL);
  for (let j = at; j < limit; j += 1) {
    const c = text[j];
    if (c === "\\") {
      j += 1;
      continue;
    }
    if (c === "[") level += 1;
    else if (c === "]") {
      level -= 1;
      if (level === 0) {
        close = j;
        break;
      }
    }
  }
  if (close === -1 || text[close + 1] !== "(") return null;
  const m = /^\(\s*([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"\n]*")?\s*\)/.exec(
    text.slice(close + 1, close + 1 + MAX_HREF),
  );
  if (!m) return null;
  return { label: text.slice(at + 1, close), href: m[1]!, end: close + 1 + m[0].length };
}

/** The text of inline nodes without formatting (accessible names). */
export function plainText(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "code":
          return n.text;
        case "break":
          return " ";
        default:
          return plainText(n.children);
      }
    })
    .join("");
}

const TASK_LINE = /^((?:[ \t]*>)*[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)+\[)([ xX])(\])/;

/**
 * `source` with the task item on 0-based `line` ticked (`checked`) or cleared, or `source` unchanged
 * when that line is no task item or already has that state. Only the box character changes, so the
 * rest of the text, line endings included, is kept byte for byte.
 */
export function setTaskChecked(source: string, line: number, checked: boolean): string {
  let start = 0;
  for (let n = 0; n < line; n += 1) {
    const nl = source.indexOf("\n", start);
    if (nl === -1) return source;
    start = nl + 1;
  }
  const nl = source.indexOf("\n", start);
  const text = source.slice(start, nl === -1 ? source.length : nl);
  const m = TASK_LINE.exec(text);
  if (!m) return source;
  if ((m[2] !== " ") === checked) return source;
  const at = start + m[1]!.length;
  return source.slice(0, at) + (checked ? "x" : " ") + source.slice(at + 1);
}
