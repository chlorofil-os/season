/**
 * Pure text edits behind the notes editor's toolbar and keys (LLD §6.8). Each takes the text and
 * the selection and returns one replacement plus the selection after it, so the editor can apply it
 * as a single native edit (the textarea's own undo keeps working) and tests need no DOM.
 */

export interface Selection {
  readonly start: number;
  readonly end: number;
}

/** Replace `from`..`to` with `insert`, then select `select`. */
export interface Edit {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
  readonly select: Selection;
}

/** `text` after `edit`. */
export function applyEdit(text: string, edit: Edit): string {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to);
}

/**
 * Wraps the selection in `marker` (`**`, `*`, `` ` ``, `~~`), or unwraps it when the markers are
 * already around it. With nothing selected it inserts `placeholder` between markers and selects it.
 * Spaces at the selection's edges stay outside the markers.
 */
export function wrapInline(text: string, sel: Selection, marker: string, placeholder: string): Edit {
  const m = marker.length;
  const { start, end } = sel;
  if (start >= m && text.slice(start - m, start) === marker && text.slice(end, end + m) === marker) {
    return {
      from: start - m,
      to: end + m,
      insert: text.slice(start, end),
      select: { start: start - m, end: end - m },
    };
  }
  const selected = text.slice(start, end);
  const inner = selected.trim();
  if (inner === "") {
    return {
      from: start,
      to: end,
      insert: selected + marker + placeholder + marker,
      select: { start: start + selected.length + m, end: start + selected.length + m + placeholder.length },
    };
  }
  const lead = selected.length - selected.trimStart().length;
  const trail = selected.length - selected.trimEnd().length;
  const insert = selected.slice(0, lead) + marker + inner + marker + selected.slice(selected.length - trail);
  return { from: start, to: end, insert, select: { start: start + lead + m, end: start + lead + m + inner.length } };
}

export type LineFormat = "heading" | "bullet" | "numbered" | "task" | "quote";

const LINE_PATTERNS: Readonly<Record<LineFormat, RegExp>> = {
  heading: /^#{1,6}[ \t]+/,
  bullet: /^[-*+][ \t]+(?!\[[ xX]\])/,
  numbered: /^\d{1,9}[.)][ \t]+/,
  task: /^[-*+][ \t]+\[[ xX]\][ \t]+/,
  quote: /^>[ \t]?/,
};

/** Any list marker (bullet, numbered or task), replaced when a line switches to another list kind. */
const ANY_LIST = /^(?:[-*+][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)/;

/** The first and last line touched by `sel`: `from` at a line start, `to` at a line end. */
function lineRange(text: string, sel: Selection): { from: number; to: number } {
  const from = text.lastIndexOf("\n", sel.start - 1) + 1;
  let endAt = sel.end;
  if (sel.end > sel.start && text[sel.end - 1] === "\n") endAt -= 1;
  const nl = text.indexOf("\n", endAt);
  return { from, to: nl === -1 ? text.length : nl };
}

/**
 * Turns the selected lines into headings, bullet / numbered / task items or quotes; when every
 * non-blank line already has that format it is removed instead. Indentation is kept; a list line of
 * another kind changes marker.
 */
export function toggleLineFormat(text: string, sel: Selection, format: LineFormat): Edit {
  const { from, to } = lineRange(text, sel);
  const lines = text.slice(from, to).split("\n");
  const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];
  const pattern = LINE_PATTERNS[format];
  const filled = lines.filter((l) => l.trim() !== "");
  const remove = filled.length > 0 && filled.every((l) => pattern.test(l.slice(indentOf(l).length)));
  let n = 0;
  const next = lines.map((line) => {
    if (line.trim() === "" && lines.length > 1) return line;
    const indent = indentOf(line);
    const body = line.slice(indent.length);
    if (remove) return indent + body.replace(pattern, "");
    const bare = format === "heading" ? body.replace(LINE_PATTERNS.heading, "") : body;
    const plain = format === "quote" || format === "heading" ? bare : bare.replace(ANY_LIST, "");
    n += 1;
    const prefix =
      format === "heading" ? "## " : format === "bullet" ? "- " : format === "numbered" ? `${n}. ` : format === "task" ? "- [ ] " : "> ";
    return indent + prefix + plain;
  });
  const insert = next.join("\n");
  if (lines.length === 1 && sel.start === sel.end) {
    const caret = Math.max(from, sel.start + insert.length - (to - from));
    return { from, to, insert, select: { start: caret, end: caret } };
  }
  return { from, to, insert, select: { start: from, end: from + insert.length } };
}

/**
 * A link: `[selection](urlPlaceholder)` with the target selected, or `[labelPlaceholder](urlPlaceholder)`
 * with the label selected. A selected URL becomes the target, with the label selected.
 */
export function insertLink(text: string, sel: Selection, labelPlaceholder: string, urlPlaceholder: string): Edit {
  const selected = text.slice(sel.start, sel.end);
  if (/^(https?:\/\/|mailto:)\S+$/i.test(selected.trim())) {
    const insert = `[${labelPlaceholder}](${selected.trim()})`;
    return { from: sel.start, to: sel.end, insert, select: { start: sel.start + 1, end: sel.start + 1 + labelPlaceholder.length } };
  }
  if (selected.trim() !== "" && !selected.includes("\n")) {
    const insert = `[${selected}](${urlPlaceholder})`;
    const at = sel.start + selected.length + 3;
    return { from: sel.start, to: sel.end, insert, select: { start: at, end: at + urlPlaceholder.length } };
  }
  const insert = `${selected}[${labelPlaceholder}](${urlPlaceholder})`;
  const at = sel.start + selected.length + 1;
  return { from: sel.start, to: sel.end, insert, select: { start: at, end: at + labelPlaceholder.length } };
}

/**
 * Code: inline backticks around a selection within one line; a fenced block around a selection of
 * several lines, or on an empty line.
 */
export function insertCode(text: string, sel: Selection, placeholder: string): Edit {
  const selected = text.slice(sel.start, sel.end);
  const lineStart = text.lastIndexOf("\n", sel.start - 1) + 1;
  const lineEndAt = text.indexOf("\n", sel.end);
  const lineEnd = lineEndAt === -1 ? text.length : lineEndAt;
  const emptyLine = selected === "" && text.slice(lineStart, lineEnd).trim() === "";
  if (!selected.includes("\n") && !emptyLine) return wrapInline(text, sel, "`", placeholder);
  const { from, to } = emptyLine ? { from: lineStart, to: lineEnd } : lineRange(text, sel);
  const body = emptyLine ? "" : text.slice(from, to);
  const insert = "```\n" + body + "\n```";
  return { from, to, insert, select: { start: from + 4, end: from + 4 + body.length } };
}

const LIST_LINE = /^([ \t]*)(?:([-*+])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?/;

/**
 * Enter in a list line: continues the list on a new line (the next number, an unticked box), or,
 * on an item with no text, removes its marker to end the list. `null` when the caret is not in a
 * list line's text, so Enter keeps its default.
 */
export function continueList(text: string, sel: Selection): Edit | null {
  if (sel.start !== sel.end) return null;
  const lineStart = text.lastIndexOf("\n", sel.start - 1) + 1;
  const nl = text.indexOf("\n", sel.start);
  const lineEnd = nl === -1 ? text.length : nl;
  const line = text.slice(lineStart, lineEnd);
  const m = LIST_LINE.exec(line);
  if (!m || sel.start < lineStart + m[0].length) return null;
  if (line.slice(m[0].length).trim() === "") {
    return { from: lineStart, to: lineEnd, insert: "", select: { start: lineStart, end: lineStart } };
  }
  const indent = m[1]!;
  const marker = m[2] !== undefined ? m[2] : `${Number(m[3]) + 1}${m[4]}`;
  const insert = `\n${indent}${marker}${m[5]}${m[6] !== undefined ? "[ ] " : ""}`;
  const at = sel.start + insert.length;
  return { from: sel.start, to: sel.start, insert, select: { start: at, end: at } };
}
