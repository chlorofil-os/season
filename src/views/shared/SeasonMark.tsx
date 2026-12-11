/**
 * Season's note-stack mark (the geometry of `public/favicon.svg`): a back card, a front card, a
 * seed on the front card and two note lines. Colours are the `--season-mark-*` tokens in
 * src/index.css, with dark values under `.dark`. Decorative: hidden from assistive technology.
 * `className` sizes it (e.g. `h-10 w-10`).
 */
export function SeasonMark({ className = "h-10 w-10" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 64 64" aria-hidden="true" focusable="false" className={className}>
      <rect className="fill-[var(--season-mark-back)]" x="19" y="5" width="40" height="40" rx="9" />
      <rect className="fill-[var(--season-mark-card)]" x="5" y="19" width="40" height="40" rx="9" />
      <path className="fill-[var(--season-mark-leaf)]" d="M30 36 A9 9 0 0 1 40 24 A9 9 0 0 1 30 36 Z" />
      <rect className="fill-[var(--season-mark-lines)]" x="12" y="40" width="24" height="5" rx="2.5" />
      <rect className="fill-[var(--season-mark-lines)]" x="12" y="49" width="16" height="5" rx="2.5" />
    </svg>
  );
}
