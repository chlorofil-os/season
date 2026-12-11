import { SeasonMark } from "./SeasonMark";

/**
 * A Season full view's empty state (copy in `src/strings.ts`, LLD §6.6): a centred block with a
 * small muted `SeasonMark` as the illustration, the message, and the next step on a second line
 * when the card can be edited. A locked or read-only card shows the message only, since its Add
 * buttons are disabled or hidden. Thumbnails keep a plain text line (no room for the mark).
 */
export function EmptyHint({
  text,
  next,
  showNext = true,
}: {
  readonly text: string;
  readonly next?: string;
  readonly showNext?: boolean;
}) {
  return (
    <div data-season-empty="" className="flex w-full min-w-0 flex-col items-center gap-2 px-2 py-4 text-center">
      <SeasonMark className="h-10 w-10 shrink-0 opacity-60 dark:opacity-70" />
      <p className="max-w-md text-sm font-medium text-foreground">{text}</p>
      {next && showNext && <p className="max-w-md text-sm text-muted-foreground">{next}</p>}
    </div>
  );
}
