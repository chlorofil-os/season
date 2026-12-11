import type { ChildSummary } from "@chlorofil-os/core";
import { ACTION_REFUSALS, EMPTY } from "../strings";

export type TaskStatus = "todo" | "in_progress" | "blocked" | "done" | "cancelled";
export type TaskPriority = 1 | 2 | 3 | 4;
export type CyclePhase = "planning" | "active" | "completed";

export const TASK_STATUSES: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

export const CYCLE_PHASES: readonly CyclePhase[] = ["planning", "active", "completed"];

export const LIST_LAYOUTS = ["list", "board", "table", "calendar", "timeline", "grid"] as const;
export type ListLayout = (typeof LIST_LAYOUTS)[number];

export interface RollupCounts {
  readonly totalCount: number;
  readonly doneCount: number;
  readonly inProgressCount: number;
  readonly blockedCount: number;
  readonly overdueCount: number;
  readonly effortTotal: number;
  readonly effortDone: number;
}

export const EMPTY_ROLLUP: RollupCounts = {
  totalCount: 0,
  doneCount: 0,
  inProgressCount: 0,
  blockedCount: 0,
  overdueCount: 0,
  effortTotal: 0,
  effortDone: 0,
};

const CALENDAR_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_OFFSET_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isCalendarDay(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = CALENDAR_DAY_RE.exec(value);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isIsoDateTimeWithOffset(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = ISO_DATETIME_OFFSET_RE.exec(value);
  if (!match) return false;
  const datePart = `${match[1]}-${match[2]}-${match[3]}`;
  if (!isCalendarDay(datePart)) return false;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[8] !== "Z") {
    const offH = Number(match[10]);
    const offM = Number(match[11]);
    if (offH > 23 || offM > 59) return false;
  }
  return !Number.isNaN(Date.parse(value));
}

/**
 * `count` day slots spread over the calendar days `from`..`to` (both included, read from their
 * date part), in order: slot i starts at 00:00:00 of its first day and ends at 23:59:59 of its last,
 * in `from`'s UTC offset. More slots than days share days. Throws an ACTION_REFUSALS message on a
 * date without an offset, a range that ends before it starts, or no slots.
 */
export function spreadDays(from: string, to: string, count: number): { start: string; end: string }[] {
  for (const value of [from, to]) {
    if (!isIsoDateTimeWithOffset(value)) throw new Error(ACTION_REFUSALS.dateNeedsOffset("from/to", value));
  }
  if (count < 1) throw new Error(ACTION_REFUSALS.nothingToSchedule);
  const first = Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1, Number(from.slice(8, 10)));
  const last = Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5, 7)) - 1, Number(to.slice(8, 10)));
  if (last < first) throw new Error(ACTION_REFUSALS.rangeBackwards);
  const days = Math.round((last - first) / 86_400_000) + 1;
  const offset = ISO_DATETIME_OFFSET_RE.exec(from)![8]!;
  const day = (n: number) => new Date(first + n * 86_400_000).toISOString().slice(0, 10);
  return Array.from({ length: count }, (_, i) => {
    const startDay = Math.floor((i * days) / count);
    const endDay = Math.max(startDay, Math.floor(((i + 1) * days) / count) - 1);
    return { start: `${day(startDay)}T00:00:00${offset}`, end: `${day(endDay)}T23:59:59${offset}` };
  });
}

export function toUtcIso(iso: string): string {
  return new Date(Date.parse(iso)).toISOString();
}

function numFact(facts: Readonly<Record<string, unknown>> | undefined, key: string): number {
  if (!facts) return 0;
  const v = facts[key];
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export function rollupChildFacts(children: readonly ChildSummary[]): RollupCounts {
  let totalCount = 0;
  let doneCount = 0;
  let inProgressCount = 0;
  let blockedCount = 0;
  let overdueCount = 0;
  let effortTotal = 0;
  let effortDone = 0;

  for (const child of children) {
    const facts = child.summary.facts;
    if (!facts || typeof facts["season.totalCount"] !== "number") continue;
    totalCount += numFact(facts, "season.totalCount");
    doneCount += numFact(facts, "season.doneCount");
    inProgressCount += numFact(facts, "season.inProgressCount");
    blockedCount += numFact(facts, "season.blockedCount");
    overdueCount += numFact(facts, "season.overdueCount");
    effortTotal += numFact(facts, "season.effortTotal");
    effortDone += numFact(facts, "season.effortDone");
  }

  return {
    totalCount,
    doneCount,
    inProgressCount,
    blockedCount,
    overdueCount,
    effortTotal,
    effortDone,
  };
}

export function formatRollupText(rollup: RollupCounts): string {
  if (rollup.totalCount === 0) return EMPTY.noTasks;
  const base = `${rollup.doneCount}/${rollup.totalCount} done`;
  return rollup.overdueCount > 0 ? `${base} · ${rollup.overdueCount} overdue` : base;
}

export function normalizeTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase();
    if (tag.length > 0 && !seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

export function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (item.length > 0 && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

/** Runs each registration in order; on a throw, undoes the earlier ones (reverse order). */
export function registerAll(registrations: readonly (() => () => void)[]): () => void {
  const offs: (() => void)[] = [];
  const undo = () => {
    while (offs.length > 0) offs.pop()?.();
  };
  try {
    for (const register of registrations) offs.push(register());
  } catch (error) {
    undo();
    throw error;
  }
  return undo;
}
