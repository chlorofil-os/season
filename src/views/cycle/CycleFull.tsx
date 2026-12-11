import { useEffect, useState } from "react";
import { fromReact, useLayoutMount } from "@chlorofil-os/react";
import type { FullContext } from "@chlorofil-os/core";
import { Lock, Play, Plus, RotateCcw } from "lucide-react";
import type { CycleData } from "../../card-types/cycle";
import { LIST_TYPE } from "../../card-types/list";
import { LIST_LAYOUTS } from "../../card-types/shared";
import { reportRefusal } from "../shared/actionResult";
import { CYCLE_CLOSE_TEXT, EMPTY } from "../../strings";
import { AddChildButton } from "../shared/AddChildButton";
import { EmptyHint } from "../shared/EmptyHint";
import { editLock } from "../shared/editLock";
import { childLayoutOptions } from "../shared/layoutOptions";
import { DateField } from "../shared/DateField";
import { LockedHint } from "../shared/LockedHint";
import { useDraft } from "../shared/useDraft";


function CycleFull({ ctx }: { readonly ctx: FullContext<CycleData> }) {
  const { data, summary } = ctx;
  const { locked, readOnly, disabled, hint } = editLock(ctx);
  const facts = summary.facts ?? {};
  const totalCount = typeof facts["season.totalCount"] === "number" ? facts["season.totalCount"] : 0;
  const doneCount = typeof facts["season.doneCount"] === "number" ? facts["season.doneCount"] : 0;
  const overdueCount =
    typeof facts["season.overdueCount"] === "number" ? facts["season.overdueCount"] : 0;
  const completionPct =
    typeof facts["season.completionPct"] === "number" ? facts["season.completionPct"] : 0;
  const openTaskCount = Math.max(0, totalCount - doneCount);

  const currentLayout = data.defaultLayout;
  const options = childLayoutOptions(currentLayout);
  // useLayoutMount keeps the layout mounted across ctx updates (see ListFull).
  const containerRef = useLayoutMount(ctx, {
    source: "children",
    layout: currentLayout,
    ...(options ? { options } : {}),
  });
  // Dates arrive complete from DateField (a typed year is never saved half-way); null is a clear.
  const handleStartDateSave = (nextStart: string | null) => {
    if (nextStart && data.endDate && nextStart > data.endDate) {
      reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, startDate: nextStart, endDate: nextStart })));
    } else {
      reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, startDate: nextStart })));
    }
  };

  const handleEndDateSave = (nextEnd: string | null) => {
    if (nextEnd && data.startDate && nextEnd < data.startDate) {
      reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, startDate: nextEnd, endDate: nextEnd })));
    } else {
      reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, endDate: nextEnd })));
    }
  };

  // The goal saves on blur, Enter or unmount; Escape drops the edit. A refused write closes the
  // edit, so the field shows the stored goal again.
  const goal = useDraft(data.goal, (next) => {
    reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, goal: next })));
  });


  // Set after Move to Inbox in the Close refusal: once the open tasks have moved (the request is
  // gone and the count is 0), Close is offered again.
  const [closeAfterMove, setCloseAfterMove] = useState(false);

  const confirmClose = async () => {
    const ok = await ctx.confirm({
      title: CYCLE_CLOSE_TEXT.closeTitle,
      message: CYCLE_CLOSE_TEXT.closeBody,
      confirmLabel: CYCLE_CLOSE_TEXT.close,
    });
    if (ok) {
      reportRefusal(ctx, ctx.callAction("close", { openTaskCount }));
    }
  };

  const handleClose = async () => {
    if (openTaskCount === 0) {
      await confirmClose();
      return;
    }
    const move = await ctx.confirm({
      title: CYCLE_CLOSE_TEXT.openRemain(openTaskCount),
      message: CYCLE_CLOSE_TEXT.openRemainBody,
      confirmLabel: CYCLE_CLOSE_TEXT.moveToInbox,
    });
    if (!move) return;
    // A view cannot move other cards: src/effects/inboxRequests.ts acts on this request.
    const set = ctx.setData((prev) => ({ ...prev, moveOpenToInbox: true }));
    if (set === true) setCloseAfterMove(true);
    else reportRefusal(ctx, set);
  };

  useEffect(() => {
    if (!closeAfterMove || data.moveOpenToInbox === true || openTaskCount > 0) return;
    setCloseAfterMove(false);
    void confirmClose();
    // confirmClose reads the current ctx; the effect runs when the move has landed.
  }, [closeAfterMove, data.moveOpenToInbox, openTaskCount]);

  const handleReopen = async () => {
    const ok = await ctx.confirm({
      title: CYCLE_CLOSE_TEXT.reopenTitle,
      message: CYCLE_CLOSE_TEXT.reopenBody,
      confirmLabel: CYCLE_CLOSE_TEXT.reopen,
    });
    if (ok) {
      reportRefusal(ctx, ctx.callAction("reopen", {}));
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 p-4 sm:p-6">
      {locked && <LockedHint />}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="rounded-full bg-secondary px-2.5 py-0.5 text-xs font-medium capitalize">
            {data.phase}
          </span>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            <DateField
              aria-label="Season start date"
              disabled={disabled}
              title={hint}
              value={data.startDate ?? ""}
              onSave={handleStartDateSave}
            />
            <span className="flex items-center gap-1.5">
              <span>–</span>
              <DateField
                aria-label="Season end date"
                disabled={disabled}
                title={hint}
                value={data.endDate ?? ""}
                onSave={handleEndDateSave}
              />
            </span>
          </div>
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

          {data.phase === "planning" && !readOnly && (
            <button
              type="button"
              onClick={() => reportRefusal(ctx, ctx.callAction("activate", {}))}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
            >
              <Play className="h-3.5 w-3.5" />
              Activate
            </button>
          )}

          {data.phase !== "completed" && !readOnly && (
            <button
              type="button"
              onClick={() => void handleClose()}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
            >
              <Lock className="h-3.5 w-3.5" />
              Close Season
            </button>
          )}

          {data.phase === "completed" && (
            <button
              type="button"
              onClick={() => void handleReopen()}
              className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reopen
            </button>
          )}

          {!readOnly && (
            <AddChildButton
              ctx={ctx}
              type={LIST_TYPE}
              label="Add List"
              inputLabel="New list title"
              icon={<Plus className="h-3.5 w-3.5" />}
              disabled={locked}
              title={hint}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:pointer-events-none disabled:opacity-50"
            />
          )}
        </div>
      </div>

      <input
        type="text"
        aria-label="Season goal"
        disabled={disabled}
        title={hint}
        value={goal.value}
        onChange={(e) => goal.set(e.target.value)}
        onBlur={() => goal.commit()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            goal.commit();
          } else if (e.key === "Escape" && goal.value !== data.goal) {
            e.preventDefault();
            e.stopPropagation();
            goal.revert();
          }
        }}
        placeholder="Season goal or theme..."
        className="w-full rounded-lg border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
      />

      {ctx.meta.childCount === 0 && (
        <EmptyHint text={EMPTY.season} next={EMPTY.seasonNext} showNext={!locked && !readOnly} />
      )}

      <div ref={containerRef} className="min-h-[200px] flex-1" />
    </div>
  );
}

export default fromReact(CycleFull);
