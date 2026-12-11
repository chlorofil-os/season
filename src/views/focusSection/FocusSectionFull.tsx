import { fromReact } from "@chlorofil-os/react";
import type { FullContext } from "@chlorofil-os/core";
import { FOCUS_SECTION_KINDS, type FocusSectionData, type FocusSectionKind } from "../../card-types/focusSection";
import { FOCUS_SECTION_TEXT } from "../../strings";
import { reportRefusal } from "../shared/actionResult";
import { editLock } from "../shared/editLock";
import { EmptyHint } from "../shared/EmptyHint";
import { FIELD } from "../shared/fieldStyles";
import { LockedHint } from "../shared/LockedHint";
import { BAD_INPUT, useDraft } from "../shared/useDraft";
import { countLabel, moreNote } from "../focus/focusSections";
import { todayEndMs, useDayTick, useFocusSection } from "../focus/useFocusSection";
import { upcomingDate } from "../focus/sectionQueries";
import { localIsoWithOffset } from "../../localIso";
import { formatDayLabel } from "../../card-types/task";
import { PriorityBadge } from "../shared/PriorityBadge";
import { countTone, rowFacts, SectionIcon, sectionEmptyText } from "./SectionParts";

function FocusSectionFull({ ctx }: { readonly ctx: FullContext<FocusSectionData> }) {
  const { data } = ctx;
  const { locked, disabled, hint } = editLock(ctx);
  useDayTick(ctx);
  const section = useFocusSection(ctx, data);
  const endOfToday = todayEndMs(ctx);
  const note = moreNote(section);

  // Days ahead saves on blur / Enter / unmount; a value outside 1–90 is dropped.
  const horizon = useDraft(String(data.horizonDays), (raw) => {
    const n = Number(raw);
    if (raw === BAD_INPUT || !Number.isInteger(n) || n < 1 || n > 90) return;
    reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, horizonDays: n })));
  });

  return (
    <div className="flex w-full min-w-0 flex-col gap-4 p-4 sm:p-6">
      {locked && <LockedHint />}
      <div className="flex flex-col gap-3">
        <h2 className="flex min-w-0 items-center gap-2 text-lg font-semibold">
          <SectionIcon kind={data.kind} />
          <span className="truncate">{ctx.meta.title}</span>
          <span
            className={`rounded-full border bg-card px-2 py-0.5 text-sm font-semibold tabular-nums ${countTone(data.kind, section.count)}`}
          >
            {countLabel(section)}
          </span>
        </h2>
        <div className="flex flex-wrap items-end gap-3">
          <label className="flex w-full flex-col gap-1 text-xs font-medium text-muted-foreground sm:w-auto">
            {FOCUS_SECTION_TEXT.kind}
            <select
              disabled={disabled}
              title={hint}
              value={data.kind}
              onChange={(e) =>
                reportRefusal(
                  ctx,
                  ctx.setData((prev) => ({ ...prev, kind: e.target.value as FocusSectionKind })),
                )
              }
              className={`${FIELD} w-full`}
            >
              {FOCUS_SECTION_KINDS.map((k) => (
                <option key={k} value={k}>
                  {FOCUS_SECTION_TEXT.summaries[k](data.horizonDays)}
                </option>
              ))}
            </select>
          </label>
          {data.kind === "upcoming" && (
            <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
              {FOCUS_SECTION_TEXT.horizon}
              <input
                type="number"
                min={1}
                max={90}
                disabled={disabled}
                title={hint}
                value={horizon.value === BAD_INPUT ? "" : horizon.value}
                onChange={(e) => horizon.set(e.target.validity.badInput ? BAD_INPUT : e.target.value)}
                onBlur={() => horizon.commit()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    horizon.commit();
                  } else if (e.key === "Escape" && horizon.value !== String(data.horizonDays)) {
                    e.preventDefault();
                    e.stopPropagation();
                    horizon.revert();
                  }
                }}
                onWheel={(e) => e.currentTarget.blur()}
                className={`${FIELD} w-24`}
              />
            </label>
          )}
          {data.kind === "today" && (
            <label className="inline-flex items-center gap-2 pb-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                disabled={disabled}
                title={hint}
                checked={data.showCompletedToday}
                onChange={(e) =>
                  reportRefusal(
                    ctx,
                    ctx.setData((prev) => ({ ...prev, showCompletedToday: e.target.checked })),
                  )
                }
                className="rounded border"
              />
              {FOCUS_SECTION_TEXT.showCompletedToday}
            </label>
          )}
        </div>
      </div>

      {section.items.length === 0 ? (
        <EmptyHint text={sectionEmptyText(data)} />
      ) : (
        // A list on a phone; on wider stages a grid of compact task cards, each title with its
        // priority and date beside it rather than across a stretched row.
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {section.items.map((item) => {
            const { priority, done, dueDay } = rowFacts(item);
            const thisYear = String(new Date().getFullYear());
            // Next N Days: the date that put the row here (a scheduled day, not a past due date).
            const upcoming = data.kind === "upcoming" ? upcomingDate(item, endOfToday) : null;
            const day =
              upcoming && Number.isFinite(upcoming.at)
                ? localIsoWithOffset(new Date(upcoming.at)).slice(0, 10)
                : dueDay;
            const dayTitle = upcoming?.scheduled ? FOCUS_SECTION_TEXT.scheduled : FOCUS_SECTION_TEXT.due;
            return (
              <li key={item.meta.id}>
                <button
                  type="button"
                  onClick={() => reportRefusal(ctx, ctx.navigate(item.meta.id))}
                  className="flex w-full items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2 text-left text-sm transition-colors hover:bg-accent/50"
                >
                  <span
                    className={`min-w-0 flex-1 truncate ${done ? "text-muted-foreground line-through" : "font-medium"}`}
                  >
                    {item.meta.title}
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                    <PriorityBadge priority={priority} />
                    {day && (
                      <span className="tabular-nums" title={dayTitle}>
                        {upcoming?.scheduled ? `${FOCUS_SECTION_TEXT.scheduled} ` : ""}
                        {formatDayLabel(day, thisYear)}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

export default fromReact(FocusSectionFull);
