/**
 * Sibling order keys for contract writes (`orderKey`, `^[0-9A-Za-z]*[1-9A-Za-z]$`). Siblings sort
 * by byte comparison of the key, so a key between two others is a base-62 fraction between them.
 * The engine's own `indexKey` yields keys of this alphabet too, so keys mix freely.
 */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * A key strictly between `a` and `b` (`null`: no bound on that side). Throws unless `a < b`.
 * Neither bound may end in "0" (no valid key does), and the answer never does.
 */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} is not below ${b}`);
  return midpoint(a ?? "", b);
}

/** The base-62 midpoint of `a` ("" = 0) and `b` (null = 1), as in fractional indexing. */
function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    let n = 0;
    while ((a[n] ?? "0") === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]!) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]!) : DIGITS.length;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}
