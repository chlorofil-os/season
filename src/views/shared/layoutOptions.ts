import type { CardLayoutOptions } from "@chlorofil-os/core";
import { TASK_STATUSES, type ListLayout } from "../../card-types/shared";
import { STATUS_LABELS } from "../../strings";

/**
 * The `useLayoutMount` options for a list's or Season's children in `layout` (LLD §6.2, SPECS
 * FR-2.3). Pure: no React, so it is unit-tested in Node.
 *
 * The framework shows a lane's value and a cell's fact as stored, so the Board and the Table read the
 * task's display facts (`season.statusLabel`, `season.priorityLabel`, `season.dueDay`) rather than
 * the raw ones.
 *
 * - `board`: one lane per status, titled with its label; drops call `dropStatus` with that label
 *   (Done accepts none).
 * - `calendar`: by due date (the framework's calendar takes one date field).
 * - `timeline`: a bar from `season.startAt` (the scheduled date, else the due date) to the due
 *   date. A task with only one of the two shows as a one-day bar; one with neither is counted as
 *   "without a date".
 * - `table`: Title, Status, Priority, Due (the day), Effort.
 * - `list` and `grid`: the framework defaults.
 */
export function childLayoutOptions(layout: ListLayout): CardLayoutOptions | undefined {
  switch (layout) {
    case "board":
      return {
        by: { fact: "season.statusLabel" },
        lanes: TASK_STATUSES.map((s) => STATUS_LABELS[s]),
        dropAction: "dropStatus",
      };
    case "calendar":
      return { date: { fact: "season.dueAt" } };
    case "timeline":
      return { start: { fact: "season.startAt" }, end: { fact: "season.dueAt" } };
    case "table":
      return {
        columns: [
          { ref: { meta: "title" }, label: "Title" },
          { ref: { fact: "season.statusLabel" }, label: "Status" },
          { ref: { fact: "season.priorityLabel" }, label: "Priority" },
          { ref: { fact: "season.dueDay" }, label: "Due" },
          { ref: { fact: "season.effort" }, label: "Effort" },
        ],
      };
    default:
      return undefined;
  }
}
