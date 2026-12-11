import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { Calendar } from "lucide-react";
import { EMPTY } from "../../strings";

const PHASE_BADGE: Record<string, string> = {
  planning: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  active: "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300",
  completed: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300",
};

function CycleThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  const facts = ctx.summary.facts ?? {};
  const phase = typeof facts["season.phase"] === "string" ? facts["season.phase"] : "planning";
  const startDate = typeof facts["season.startDate"] === "string" ? facts["season.startDate"] : null;
  const endDate = typeof facts["season.endDate"] === "string" ? facts["season.endDate"] : null;
  const totalCount = typeof facts["season.totalCount"] === "number" ? facts["season.totalCount"] : 0;
  const doneCount = typeof facts["season.doneCount"] === "number" ? facts["season.doneCount"] : 0;
  const completionPct =
    typeof facts["season.completionPct"] === "number" ? facts["season.completionPct"] : 0;

  const dateText =
    startDate && endDate
      ? `${startDate} – ${endDate}`
      : startDate
        ? `From ${startDate}`
        : endDate
          ? `Until ${endDate}`
          : "No dates";

  return (
    <div className="flex flex-col gap-2 p-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium truncate">{ctx.meta.title}</span>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium capitalize ${
            PHASE_BADGE[phase] ?? PHASE_BADGE["planning"]
          }`}
        >
          {phase}
        </span>
      </div>

      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Calendar className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{dateText}</span>
      </div>

      <div className="space-y-1">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full bg-primary transition-all"
            style={{ width: `${completionPct}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{totalCount === 0 ? EMPTY.noTasks : `${doneCount}/${totalCount} done`}</span>
          <span>{completionPct}%</span>
        </div>
      </div>
    </div>
  );
}

export default fromReact(CycleThumbnail);
