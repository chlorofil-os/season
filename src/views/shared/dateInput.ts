/**
 * Reading `<input type="date">` safely (LLD §6.7).
 *
 * While the user types, Chrome reports a complete but unintended day after each digit of the year
 * (`0002-…`, `0020-…`, `0202-…`) and `""` with `validity.badInput` while a segment is empty. Saving
 * either destroyed the stored date, so date fields save only on commit, through this check.
 */

/** Earliest and latest day a date field accepts (also its `min` / `max`). */
export const DATE_MIN = "1900-01-01";
export const DATE_MAX = "2999-12-31";

export type DateInputReading =
  | { readonly kind: "clear" }
  | { readonly kind: "day"; readonly day: string }
  | { readonly kind: "invalid" };

/**
 * `value` is the input's value, `badInput` its `validity.badInput` (a half-typed day).
 * `""` without `badInput` is a deliberate clear; a day outside DATE_MIN..DATE_MAX is invalid.
 */
export function readDateInput(value: string, badInput: boolean): DateInputReading {
  if (badInput) return { kind: "invalid" };
  if (value === "") return { kind: "clear" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return { kind: "invalid" };
  if (value < DATE_MIN || value > DATE_MAX) return { kind: "invalid" };
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const dt = new Date(y, m - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) {
    return { kind: "invalid" };
  }
  return { kind: "day", day: value };
}
