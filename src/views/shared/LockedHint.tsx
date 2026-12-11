import { Lock } from "lucide-react";
import { LOCKED_HINT } from "./editLock";

/** Banner a full view shows while its card is locked (`editLock(ctx).locked`). */
export function LockedHint() {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-lg border border-dashed bg-muted/50 px-3 py-2 text-xs font-medium text-muted-foreground"
    >
      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {LOCKED_HINT}
    </div>
  );
}

/** Compact lock mark for thumbnails, with the hint as its accessible name and tooltip. */
export function LockedMark() {
  return (
    <span className="shrink-0 text-muted-foreground" title={LOCKED_HINT} aria-label={LOCKED_HINT} role="img">
      <Lock className="h-3 w-3" aria-hidden="true" />
    </span>
  );
}
