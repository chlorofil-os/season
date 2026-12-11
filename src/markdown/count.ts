import { parseMarkdown, plainText, type Block } from "./parse";

/** A run of letters or digits, with inner apostrophes and hyphens ("don't", "follow-up"). */
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

/** The text a block reads as: inline text without markers, code as written, nested blocks in turn. */
function blockText(block: Block): string {
  switch (block.kind) {
    case "paragraph":
    case "heading":
      return plainText(block.children);
    case "code":
      return block.text;
    case "list":
      return block.items.map((item) => item.children.map(blockText).join("\n")).join("\n");
    case "quote":
      return block.children.map(blockText).join("\n");
    case "hr":
      return "";
  }
}

/**
 * How many words the notes read as (LLD §6.8): the words of the rendered text, so markdown markers
 * (`#`, `-`, `[ ]`, `**`) and a link's target do not count, and a link's text does. Pure.
 */
export function countWords(source: string): number {
  let words = 0;
  for (const block of parseMarkdown(source)) {
    words += blockText(block).match(WORD)?.length ?? 0;
  }
  return words;
}
