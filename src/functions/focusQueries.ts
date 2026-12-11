/**
 * The Focus dashboard's queries (LLD §6.2 FocusFull), shared by FocusFull and the desktop tray
 * badge (src/effects/badgeSync.ts) so both count the same tasks. Pure data: date bounds are
 * function references (`season.todayStart`, `season.todayEnd`) that `queryCards` evaluates.
 */
import type { CardQuery, Filter, JsonValue } from "@chlorofil-os/core";
import { TASK_TYPE } from "../card-types/task";

/** A `season.*` function reference as a filter operand (decision 160). */
export function fnRef(name: string, args: JsonValue = {}): string {
  return { fn: `season.${name}`, args } as unknown as string;
}

/** Open tasks: todo, in progress or blocked. */
export const ACTIVE_FILTER: Filter = {
  fact: "season.status",
  op: "in",
  value: ["todo", "in_progress", "blocked"],
};

export const OVERDUE_QUERY: CardQuery = {
  types: [TASK_TYPE],
  where: [{ fact: "season.overdue", op: "eq", value: true }],
  sort: [{ fact: "season.dueAt", dir: "asc" }],
};

export const TODAY_SCHEDULED_QUERY: CardQuery = {
  types: [TASK_TYPE],
  where: [
    { fact: "season.scheduledAt", op: "gte", value: fnRef("todayStart") },
    { fact: "season.scheduledAt", op: "lte", value: fnRef("todayEnd") },
  ],
};

export const TODAY_DUE_QUERY: CardQuery = {
  types: [TASK_TYPE],
  where: [
    { fact: "season.dueAt", op: "gte", value: fnRef("todayStart") },
    { fact: "season.dueAt", op: "lte", value: fnRef("todayEnd") },
  ],
};
