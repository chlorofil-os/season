import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { AlertCircle, CheckCircle2, Circle, Clock } from "lucide-react";
import { formatDayLabel } from "../../card-types/task";
import { localIsoWithOffset } from "../../localIso";
import { reportRefusal } from "../shared/actionResult";
import { editLock } from "../shared/editLock";
import { LockedMark } from "../shared/LockedHint";

function TaskThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  const facts = ctx.summary.facts ?? {};
  const status = typeof facts["season.status"] === "string" ? facts["season.status"] : "todo";
  const overdue = facts["season.overdue"] === true;
  const dueAt = typeof facts["season.dueAt"] === "string" ? facts["season.dueAt"] : null;
  const totalCount = typeof facts["season.totalCount"] === "number" ? facts["season.totalCount"] : 0;
  const doneCount = typeof facts["season.doneCount"] === "number" ? facts["season.doneCount"] : 0;

  const own = status === "cancelled" ? 0 : 1;
  const ownDone = status === "done" ? 1 : 0;
  const subTotal = totalCount - own;
  const subDone = doneCount - ownDone;

  const { locked, hint } = editLock(ctx);
  const isDone = status === "done";
  const isCancelled = status === "cancelled";

  const handleToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isDone || isCancelled) {
      reportRefusal(ctx, ctx.callAction("reopen", {}));
    } else {
      reportRefusal(ctx, ctx.callAction("complete", { completedAt: new Date().toISOString() }));
    }
  };

  return (
    <div className="flex flex-col gap-1.5 p-2 text-sm">
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={handleToggle}
          disabled={locked}
          title={hint}
          className="mt-0.5 shrink-0 text-muted-foreground hover:text-foreground focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-muted-foreground"
          aria-label={isDone ? "Reopen task" : "Complete task"}
        >
          {isDone ? (
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          ) : (
            <Circle className="h-4 w-4" />
          )}
        </button>
        <span
          className={
            isDone || isCancelled
              ? "line-through text-muted-foreground font-medium leading-snug line-clamp-2"
              : "font-medium leading-snug line-clamp-2"
          }
        >
          {ctx.meta.title}
        </span>
        {locked && <LockedMark />}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pl-6 text-xs">
        {overdue && (
          <span className="inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            <AlertCircle className="h-3 w-3" />
            Overdue
          </span>
        )}

        {!overdue && dueAt && !isDone && !isCancelled && (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Clock className="h-3 w-3" />
            {formatDayLabel(localIsoWithOffset(new Date(dueAt)), String(new Date().getFullYear()))}
          </span>
        )}

        {subTotal > 0 && (
          <span className="text-muted-foreground">
            {subDone}/{subTotal}
          </span>
        )}
      </div>
    </div>
  );
}

export default fromReact(TaskThumbnail);
