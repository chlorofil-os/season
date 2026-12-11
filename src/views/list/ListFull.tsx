import { fromReact, useLayoutMount } from "@chlorofil-os/react";
import type { FullContext } from "@chlorofil-os/core";
import { Plus } from "lucide-react";
import type { ListData } from "../../card-types/list";
import { LIST_LAYOUTS } from "../../card-types/shared";
import { TASK_TYPE } from "../../card-types/task";
import { reportRefusal } from "../shared/actionResult";
import { EMPTY } from "../../strings";
import { AddChildButton } from "../shared/AddChildButton";
import { EmptyHint } from "../shared/EmptyHint";
import { editLock } from "../shared/editLock";
import { childLayoutOptions } from "../shared/layoutOptions";
import { LockedHint } from "../shared/LockedHint";


function ListFull({ ctx }: { readonly ctx: FullContext<ListData> }) {
  const { data, summary } = ctx;
  const { locked, readOnly, disabled, hint } = editLock(ctx);
  const facts = summary.facts ?? {};
  const totalCount = typeof facts["season.totalCount"] === "number" ? facts["season.totalCount"] : 0;
  const doneCount = typeof facts["season.doneCount"] === "number" ? facts["season.doneCount"] : 0;
  const overdueCount =
    typeof facts["season.overdueCount"] === "number" ? facts["season.overdueCount"] : 0;
  const effortTotal =
    typeof facts["season.effortTotal"] === "number" ? facts["season.effortTotal"] : 0;
  const effortDone = typeof facts["season.effortDone"] === "number" ? facts["season.effortDone"] : 0;
  const completionPct =
    typeof facts["season.completionPct"] === "number" ? facts["season.completionPct"] : 0;

  const isInbox = data.inbox === true;
  const currentLayout = data.defaultLayout;
  const options = childLayoutOptions(currentLayout);
  // useLayoutMount keeps the layout mounted across ctx updates (it remounts only when the spec's
  // JSON changes), so a new child's tile and the shell's focus survive the parent's rollup update.
  const containerRef = useLayoutMount(ctx, {
    source: "children",
    layout: currentLayout,
    ...(options ? { options } : {}),
  });

  return (
    <div className="flex h-full flex-col gap-4 p-4 sm:p-6">
      {locked && <LockedHint />}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <div className="flex items-center gap-2">
            <div className="h-2 w-28 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full bg-primary transition-all"
                style={{ width: `${completionPct}%` }}
              />
            </div>
            <span className="font-medium">
              {doneCount}/{totalCount} done
            </span>
          </div>

          {overdueCount > 0 && (
            <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-950 dark:text-red-300">
              {overdueCount} overdue
            </span>
          )}

          {effortTotal > 0 && (
            <span className="text-xs text-muted-foreground">
              Effort: {effortDone}/{effortTotal}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex max-w-full flex-wrap rounded-md border bg-background p-0.5">
            {LIST_LAYOUTS.map((layout) => (
              <button
                key={layout}
                type="button"
                disabled={disabled}
                title={hint}
                onClick={() => reportRefusal(ctx, ctx.setData({ ...data, defaultLayout: layout }))}
                className={`rounded px-2 py-1 text-xs capitalize transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  currentLayout === layout
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {layout}
              </button>
            ))}
          </div>

          {!readOnly && (
            <AddChildButton
              ctx={ctx}
              type={TASK_TYPE}
              label="Add Task"
              inputLabel="New task title"
              icon={<Plus className="h-3.5 w-3.5" />}
              disabled={locked}
              title={hint}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:pointer-events-none disabled:opacity-50"
            />
          )}
        </div>
      </div>

      {ctx.meta.childCount === 0 && (
        <EmptyHint
          text={isInbox ? EMPTY.inbox : EMPTY.list}
          next={isInbox ? EMPTY.inboxNext : EMPTY.listNext}
          showNext={!locked && !readOnly}
        />
      )}

      <div ref={containerRef} className="min-h-[200px] flex-1" />
    </div>
  );
}

export default fromReact(ListFull);
