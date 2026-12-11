/**
 * Parses what the user typed into the task's tag editor into tags for `setTags`.
 * Commas separate tags; a leading `#` is dropped (chips already show one).
 * Case, whitespace and duplicates are left to the action's `normalizeTags`.
 */
export function parseTagInput(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim().replace(/^#+/, "").trim())
    .filter((tag) => tag.length > 0);
}
