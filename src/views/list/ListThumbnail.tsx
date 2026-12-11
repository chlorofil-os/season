import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { AlertCircle, Inbox } from "lucide-react";
import { EMPTY } from "../../strings";

function ListThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  const facts = ctx.summary.facts ?? {};
  const totalCount = typeof facts["season.totalCount"] === "number" ? facts["season.totalCount"] : 0;
  const doneCount = typeof facts["season.doneCount"] === "number" ? facts["season.doneCount"] : 0;
  const overdueCount =
    typeof facts["season.overdueCount"] === "number" ? facts["season.overdueCount"] : 0;
  const completionPct =
    typeof facts["season.completionPct"] === "number" ? facts["season.completionPct"] : 0;
  const isInbox = facts["season.inbox"] === true;

  return (
    <div className="flex flex-col gap-2 p-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-medium truncate">
          {isInbox && <Inbox className="h-4 w-4 shrink-0 text-sky-600" />}
          <span className="truncate">{ctx.meta.title}</span>
        </div>
        {overdueCount > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            <AlertCircle className="h-3 w-3" />
            {overdueCount}
          </span>
        )}
      </div>

      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${completionPct}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{totalCount === 0 ? (isInbox ? EMPTY.inbox : EMPTY.noTasks) : `${doneCount}/${totalCount} done`}</span>
          <span>{completionPct}%</span>
        </div>
      </div>
    </div>
  );
}

export default fromReact(ListThumbnail);
