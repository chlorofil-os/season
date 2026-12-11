import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { CheckSquare, Square } from "lucide-react";
import { reportRefusal } from "../shared/actionResult";
import { editLock } from "../shared/editLock";
import { LockedMark } from "../shared/LockedHint";

function CheckItemThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  const done = ctx.summary.facts?.["season.done"] === true;
  const { locked, hint } = editLock(ctx);

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    reportRefusal(ctx, ctx.callAction("toggle", {}));
  };

  return (
    <div className="flex items-center gap-2 px-1 py-0.5 text-sm">
      <button
        type="button"
        onClick={handleToggle}
        disabled={locked}
        title={hint}
        className="-m-1 inline-flex h-6 w-6 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-muted-foreground"
        aria-label={done ? "Mark not done" : "Mark done"}
      >
        {done ? (
          <CheckSquare className="h-4 w-4 text-emerald-600" />
        ) : (
          <Square className="h-4 w-4" />
        )}
      </button>
      <span className={done ? "line-through text-muted-foreground truncate" : "truncate"}>
        {ctx.meta.title}
      </span>
      {locked && <LockedMark />}
    </div>
  );
}

export default fromReact(CheckItemThumbnail);
