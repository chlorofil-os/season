import { useEffect, useState } from "react";
import { fromReact, useCardQuery } from "@chlorofil-os/react";
import type { JsonValue, ThumbnailContext } from "@chlorofil-os/core";
import { AlertCircle, Sun } from "lucide-react";
import { TASK_TYPE } from "../../card-types/task";
import { EMPTY } from "../../strings";
import { countLabel, mergedSection, singleSection } from "./focusSections";

function fnRef(name: string, args: JsonValue = {}): string {
  return { fn: `season.${name}`, args } as unknown as string;
}

function FocusThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  const [dayTick, setDayTick] = useState(0);

  useEffect(() => {
    const endIso = ctx.evaluate({ fn: "season.todayEnd", args: {} });
    const endMs = typeof endIso === "string" ? Date.parse(endIso) : NaN;
    if (Number.isNaN(endMs)) return;
    const delay = Math.max(1000, endMs + 1 - Date.now());
    const id = window.setTimeout(() => setDayTick((t) => t + 1), delay);
    return () => window.clearTimeout(id);
  }, [ctx, dayTick]);

  const overdueRes = useCardQuery(ctx, {
    types: [TASK_TYPE],
    where: [{ fact: "season.overdue", op: "eq", value: true }],
  });

  const todaySchedRes = useCardQuery(ctx, {
    types: [TASK_TYPE],
    where: [
      { fact: "season.scheduledAt", op: "gte", value: fnRef("todayStart") },
      { fact: "season.scheduledAt", op: "lte", value: fnRef("todayEnd") },
    ],
  });

  const todayDueRes = useCardQuery(ctx, {
    types: [TASK_TYPE],
    where: [
      { fact: "season.dueAt", op: "gte", value: fnRef("todayStart") },
      { fact: "season.dueAt", op: "lte", value: fnRef("todayEnd") },
    ],
  });

  // One query page each (100); the tile counts past it (focusSections.ts).
  const overdue = singleSection(overdueRes);
  const today = mergedSection([todaySchedRes, todayDueRes], (item) => {
    const status = item.summary.facts?.["season.status"];
    return status !== "done" && status !== "cancelled";
  });

  return (
    <div data-season-focus-tile="" className="flex flex-col gap-2 px-2 pb-2 text-sm">
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <Sun className="h-4 w-4 text-amber-500" />
        {today.count === 0 && !today.more ? (
          <span className="text-muted-foreground">{EMPTY.focusToday}</span>
        ) : (
          <span className="font-medium text-foreground">{countLabel(today)} today</span>
        )}
        {overdue.count > 0 && (
          <span className="inline-flex items-center gap-1 rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
            <AlertCircle className="h-3 w-3" />
            {countLabel(overdue)} overdue
          </span>
        )}
      </div>
    </div>
  );
}

export default fromReact(FocusThumbnail);
