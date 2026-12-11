/** Up to two initials of `name` (or of the email's local part). */
export function initials(name: string): string {
  const parts = name.trim().split(/[\s@._-]+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0]![0]! + parts[1]![0]! : (parts[0] ?? "?").slice(0, 2);
  return letters.toUpperCase();
}

/** A round badge with the account's initials, in the accent colour. */
export function Avatar({ name, large = false }: { readonly name: string; readonly large?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-primary font-semibold text-primary-foreground ${
        large ? "h-14 w-14 text-xl" : "h-9 w-9 text-sm"
      }`}
    >
      {initials(name)}
    </span>
  );
}
