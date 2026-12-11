import {
  batchAction,
  cardAction,
  DESTRUCTIVE,
  MUTATING,
  type CardId,
  type CardTypeDef,
  type SummaryTone,
} from "@chlorofil-os/core";
import {
  dedupeStrings,
  isIsoDateTimeWithOffset,
  isPlainObject,
  normalizeTags,
  rollupChildFacts,
  spreadDays,
  TASK_STATUSES,
  toUtcIso,
  type TaskPriority,
  type TaskStatus,
} from "./shared";
import { setTaskChecked } from "../markdown/parse";
import { ACTION_REFUSALS, MONTHS_SHORT, PRIORITY_LABELS, STATUS_LABELS, TASK_ROW_TEXT } from "../strings";

export const TASK_TYPE = "season-task" as const;

/** The longest `description` (markdown notes) `isValid` accepts, in UTF-16 code units (LLD §2.2). */
export const MAX_DESCRIPTION_LENGTH = 50_000;

export interface TaskData {
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly dueAt: string | null;
  readonly scheduledAt: string | null;
  readonly effort: number | null;
  readonly tags: readonly string[];
  readonly assigneeIds: readonly string[];
  readonly description: string;
  readonly completedAt: string | null;
}

const VALID_STATUSES = new Set<string>(TASK_STATUSES);
const DROP_STATUSES = ["todo", "in_progress", "blocked", "cancelled"] as const;
type DropStatus = (typeof DROP_STATUSES)[number];
/** What a Board drop may carry: a status key, or its label (the Board's lanes are labels, LLD §6.2). */
const DROP_VALUES: readonly string[] = [
  ...DROP_STATUSES,
  ...DROP_STATUSES.map((s) => STATUS_LABELS[s]),
];

/** The status a `dropStatus` value names; the schema has already limited it to DROP_VALUES. */
function dropValueStatus(value: string): DropStatus {
  return DROP_STATUSES.find((s) => s === value || STATUS_LABELS[s] === value) ?? "todo";
}

function isValidStatus(v: unknown): v is TaskStatus {
  return typeof v === "string" && VALID_STATUSES.has(v);
}

function isValidPriority(v: unknown): v is TaskPriority {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 4;
}

function isNullableIsoDateTime(v: unknown): v is string | null {
  return v === null || isIsoDateTimeWithOffset(v);
}

/**
 * A day as "16 Jun" (with the year when it is not `nowYear`), from a value starting `YYYY-MM-DD`:
 * a stored date's own calendar day, which is the day the user picked (src/localIso.ts). Pure.
 */
export function formatDayLabel(value: string, nowYear: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  const label = `${Number(day)} ${MONTHS_SHORT[Number(month) - 1] ?? month}`;
  return year === nowYear ? label : `${label} ${year}`;
}

/**
 * A task's row text (SPECS FR-2.3, LLD §6.2): its status (or Overdue), the due day while it is
 * open, and its subtasks. A ChloroFilOS list row shows the type icon, title, badge and this line.
 */
function formatTaskSummary(
  data: TaskData,
  overdue: boolean,
  childDone: number,
  childTotal: number,
  nowYear: string,
): string {
  const active = data.status !== "done" && data.status !== "cancelled";
  const parts: string[] = [overdue ? TASK_ROW_TEXT.overdue : STATUS_LABELS[data.status]];
  if (active && data.dueAt !== null) {
    parts.push(`${TASK_ROW_TEXT.due} ${formatDayLabel(data.dueAt, nowYear)}`);
  }
  if (childTotal > 0) {
    parts.push(TASK_ROW_TEXT.subtasks(childDone, childTotal));
  }
  return parts.join(" · ");
}

/** The summary badge: P1 and P2 on an open task, so it marks urgency without labelling every task. */
function priorityBadge(data: TaskData): { readonly value: string; readonly tone: SummaryTone } | undefined {
  if (data.status === "done" || data.status === "cancelled") return undefined;
  if (data.priority === 1) return { value: "P1", tone: "danger" };
  if (data.priority === 2) return { value: "P2", tone: "warning" };
  return undefined;
}

export const taskType: CardTypeDef<TaskData> = {
  type: TASK_TYPE,
  label: "Task",
  icon: { name: "circle-check" },
  acceptsChildren: ["season-task", "season-checkitem", "note", "link", "file"],
  defaultChildType: "season-checkitem",
  defaultData: () => ({
    status: "todo",
    priority: 3,
    dueAt: null,
    scheduledAt: null,
    effort: null,
    tags: [],
    assigneeIds: [],
    description: "",
    completedAt: null,
  }),
  isValid(data: unknown): data is TaskData {
    if (!isPlainObject(data)) return false;
    if (!isValidStatus(data["status"])) return false;
    if (!isValidPriority(data["priority"])) return false;
    if (!isNullableIsoDateTime(data["dueAt"])) return false;
    if (!isNullableIsoDateTime(data["scheduledAt"])) return false;
    if (!isNullableIsoDateTime(data["completedAt"])) return false;
    const effort = data["effort"];
    if (effort !== null && (typeof effort !== "number" || !Number.isFinite(effort) || effort < 0)) {
      return false;
    }
    const tags = data["tags"];
    if (!Array.isArray(tags)) return false;
    for (const t of tags) {
      if (typeof t !== "string" || t.length === 0 || t !== t.trim().toLowerCase()) {
        return false;
      }
    }
    const assigneeIds = data["assigneeIds"];
    if (!Array.isArray(assigneeIds)) return false;
    for (const id of assigneeIds) {
      if (typeof id !== "string" || id.length === 0) {
        return false;
      }
    }
    const description = data["description"];
    if (typeof description !== "string" || description.length > MAX_DESCRIPTION_LENGTH) return false;
    return true;
  },
  summarize(data, children, env) {
    const active = data.status !== "done" && data.status !== "cancelled";
    const nowMs = Date.parse(env.now);
    const dueMs = data.dueAt !== null ? Date.parse(data.dueAt) : null;
    const overdue = active && dueMs !== null && nowMs >= dueMs;

    const childRollup = rollupChildFacts(children);
    const ownTotal = data.status === "cancelled" ? 0 : 1;
    const ownDone = data.status === "done" ? 1 : 0;
    const ownInProgress = data.status === "in_progress" ? 1 : 0;
    const ownBlocked = data.status === "blocked" ? 1 : 0;
    const ownOverdue = overdue ? 1 : 0;
    const ownEffort = data.status === "cancelled" ? 0 : (data.effort ?? 0);
    const ownEffortDone = data.status === "done" ? ownEffort : 0;

    const wakeAt =
      active && dueMs !== null && data.dueAt !== null && nowMs < dueMs
        ? toUtcIso(data.dueAt)
        : undefined;

    const badge = priorityBadge(data);
    let tone: SummaryTone = "neutral";
    let statusLabel = "Todo";
    if (overdue) {
      tone = "danger";
      statusLabel = "Overdue";
    } else if (data.status === "done") {
      tone = "success";
      statusLabel = "Done";
    } else if (data.status === "blocked") {
      tone = "warning";
      statusLabel = "Blocked";
    } else if (data.status === "in_progress") {
      statusLabel = "In Progress";
    } else if (data.status === "cancelled") {
      statusLabel = "Cancelled";
    }

    return {
      text: formatTaskSummary(data, overdue, childRollup.doneCount, childRollup.totalCount, env.now.slice(0, 4)),
      status: { label: statusLabel, tone },
      ...(badge !== undefined ? { badge } : {}),
      ...(wakeAt !== undefined ? { wakeAt } : {}),
      facts: {
        "season.status": data.status,
        "season.priority": data.priority,
        "season.dueAt": data.dueAt === null ? null : toUtcIso(data.dueAt),
        // Display facts for the Table and Board (LLD §6.2), which show a fact's value as stored.
        // The due day is the stored value's own calendar day: the user's local day for dates the task
        // view and seed write (src/localIso.ts), the UTC day for older values stored in UTC.
        "season.statusLabel": STATUS_LABELS[data.status],
        "season.priorityLabel": PRIORITY_LABELS[data.priority],
        "season.dueDay": data.dueAt === null ? null : data.dueAt.slice(0, 10),
        "season.scheduledAt": data.scheduledAt === null ? null : toUtcIso(data.scheduledAt),
        // Timeline start (LLD §6.2): the scheduled date, else the due date, so a task with only a
        // due date still gets a bar (ChloroFilOS's timeline leaves items without a start off).
        "season.startAt":
          data.scheduledAt !== null
            ? toUtcIso(data.scheduledAt)
            : data.dueAt !== null
              ? toUtcIso(data.dueAt)
              : null,
        "season.completedAt": data.completedAt === null ? null : toUtcIso(data.completedAt),
        "season.effort": data.effort,
        "season.tags": [...data.tags],
        "season.assigneeIds": [...data.assigneeIds],
        "season.overdue": overdue,
        "season.totalCount": ownTotal + childRollup.totalCount,
        "season.doneCount": ownDone + childRollup.doneCount,
        "season.inProgressCount": ownInProgress + childRollup.inProgressCount,
        "season.blockedCount": ownBlocked + childRollup.blockedCount,
        "season.overdueCount": ownOverdue + childRollup.overdueCount,
        "season.effortTotal": ownEffort + childRollup.effortTotal,
        "season.effortDone": ownEffortDone + childRollup.effortDone,
      },
    };
  },
  /**
   * The facts line (status, priority, tags), then the markdown notes verbatim after a blank line, so
   * search and outside agents read the notes as people wrote them (LLD §3.2).
   */
  describe(data) {
    const facts = [data.status, `P${data.priority}`, ...data.tags].join(" ");
    return data.description.trim() === "" ? facts : `${facts}\n\n${data.description}`;
  },
  actions: {
    complete: cardAction({
      title: "Complete task",
      description: "Marks the task as done and records completedAt.",
      inputSchema: {
        type: "object",
        properties: {
          completedAt: { type: "string", format: "date-time" },
        },
        required: ["completedAt"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const next: TaskData = {
          ...data,
          status: "done",
          completedAt: args.completedAt,
        };
        return { data: next, result: { status: next.status, completedAt: next.completedAt } };
      },
    }),
    reopen: cardAction({
      title: "Reopen task",
      description: "Reverts a done or cancelled task back to todo and clears completedAt.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData) {
        if (data.status !== "done" && data.status !== "cancelled") {
          throw new Error(ACTION_REFUSALS.taskReopenNotFinished);
        }
        const next: TaskData = {
          ...data,
          status: "todo",
          completedAt: null,
        };
        return { data: next, result: { status: next.status } };
      },
    }),
    setStatus: cardAction({
      title: "Set task status",
      description: "Updates the task status; requires completedAt when setting status to done.",
      inputSchema: {
        type: "object",
        properties: {
          status: { enum: TASK_STATUSES },
          completedAt: { type: "string", format: "date-time" },
        },
        required: ["status"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        if (args.status === "done") {
          if (!args.completedAt) {
            throw new Error(ACTION_REFUSALS.completedAtRequired);
          }
          const next: TaskData = {
            ...data,
            status: "done",
            completedAt: args.completedAt,
          };
          return { data: next, result: { status: next.status, completedAt: next.completedAt } };
        }
        const next: TaskData = {
          ...data,
          status: args.status,
          completedAt: null,
        };
        return { data: next, result: { status: next.status } };
      },
    }),
    setPriority: cardAction({
      title: "Set task priority",
      description: "Updates task priority (1 = Urgent, 2 = High, 3 = Medium, 4 = Low).",
      inputSchema: {
        type: "object",
        properties: {
          priority: { type: "integer", minimum: 1, maximum: 4 },
        },
        required: ["priority"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const next: TaskData = {
          ...data,
          priority: args.priority as TaskPriority,
        };
        return { data: next, result: { priority: next.priority } };
      },
    }),
    reschedule: cardAction({
      title: "Set task dates",
      description:
        "Sets the dates that place the task on the Calendar and Timeline: scheduledAt (when work starts) and/or dueAt (the deadline). Each is an ISO 8601 date-time with the user's UTC offset, e.g. 2026-12-06T09:00:00+05:30. To remove a date use clearDates; to date several tasks across a range use batchSchedule.",
      inputSchema: {
        type: "object",
        properties: {
          dueAt: { type: "string", description: "Deadline, e.g. 2026-12-06T23:59:00+05:30." },
          scheduledAt: { type: "string", description: "Start, e.g. 2026-12-06T09:00:00+05:30." },
        },
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        if (args.dueAt === undefined && args.scheduledAt === undefined) throw new Error(ACTION_REFUSALS.noDateGiven);
        for (const field of ["dueAt", "scheduledAt"] as const) {
          if (args[field] !== undefined && !isIsoDateTimeWithOffset(args[field])) {
            throw new Error(ACTION_REFUSALS.dateNeedsOffset(field, String(args[field])));
          }
        }
        if (args.dueAt !== undefined && args.scheduledAt !== undefined && Date.parse(args.scheduledAt) > Date.parse(args.dueAt)) {
          throw new Error(ACTION_REFUSALS.startAfterDue);
        }
        const next: TaskData = {
          ...data,
          ...(args.dueAt !== undefined ? { dueAt: args.dueAt } : {}),
          ...(args.scheduledAt !== undefined ? { scheduledAt: args.scheduledAt } : {}),
        };
        return {
          data: next,
          result: { dueAt: next.dueAt, scheduledAt: next.scheduledAt },
        };
      },
    }),
    clearDates: cardAction({
      title: "Clear task dates",
      description:
        "Removes the task's scheduledAt and/or dueAt, taking it off the Calendar and Timeline. Only when the user asks to remove dates; a \"N without a date\" count means dates are missing, not that they should be removed.",
      inputSchema: {
        type: "object",
        properties: {
          fields: {
            type: "array",
            items: { enum: ["dueAt", "scheduledAt"] },
            minItems: 1,
            uniqueItems: true,
          },
        },
        required: ["fields"],
        additionalProperties: false,
      },
      annotations: DESTRUCTIVE,
      run(data: TaskData, args) {
        const next: TaskData = {
          ...data,
          ...(args.fields.includes("dueAt") ? { dueAt: null } : {}),
          ...(args.fields.includes("scheduledAt") ? { scheduledAt: null } : {}),
        };
        return { data: next, result: { dueAt: next.dueAt, scheduledAt: next.scheduledAt } };
      },
    }),
    assign: cardAction({
      title: "Assign task",
      description: "Replaces the task's assigneeIds (deduplicated).",
      inputSchema: {
        type: "object",
        properties: {
          assigneeIds: { type: "array", items: { type: "string" } },
        },
        required: ["assigneeIds"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const next: TaskData = {
          ...data,
          assigneeIds: dedupeStrings(args.assigneeIds),
        };
        return { data: next, result: { assigneeIds: [...next.assigneeIds] } };
      },
    }),
    setTags: cardAction({
      title: "Set task tags",
      description: "Normalizes (trim, lowercase, dedupe) and replaces the task's tags.",
      inputSchema: {
        type: "object",
        properties: {
          tags: { type: "array", items: { type: "string" } },
        },
        required: ["tags"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const next: TaskData = {
          ...data,
          tags: normalizeTags(args.tags),
        };
        return { data: next, result: { tags: [...next.tags] } };
      },
    }),
    addTag: cardAction({
      title: "Add task tag",
      description: "Normalizes and appends a tag if non-empty and not already present.",
      inputSchema: {
        type: "object",
        properties: {
          tag: { type: "string" },
        },
        required: ["tag"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const normalized = args.tag.trim().toLowerCase();
        if (normalized.length === 0 || data.tags.includes(normalized)) {
          return { data, result: { tags: [...data.tags] } };
        }
        const next: TaskData = {
          ...data,
          tags: [...data.tags, normalized],
        };
        return { data: next, result: { tags: [...next.tags] } };
      },
    }),
    setDescription: cardAction({
      title: "Set task notes",
      description:
        "Replaces the task's notes (data.description): markdown, at most 50,000 characters. Send the whole text; it is stored as given.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", maxLength: MAX_DESCRIPTION_LENGTH },
        },
        required: ["text"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        // The schema counts code points; isValid counts UTF-16 units, so check the stored measure.
        if (args.text.length > MAX_DESCRIPTION_LENGTH) {
          throw new Error(ACTION_REFUSALS.notesTooLong(MAX_DESCRIPTION_LENGTH));
        }
        const next: TaskData = { ...data, description: args.text };
        return { data: next, result: { length: next.description.length } };
      },
    }),
    setChecked: cardAction({
      title: "Tick a checklist item in task notes",
      description:
        "Ticks (checked true) or clears one `- [ ]` / `- [x]` item in the task's notes. line is the item's 0-based line in data.description (in workspace.card.get's describe, the notes start two lines below the first line). Only the box changes.",
      inputSchema: {
        type: "object",
        properties: {
          line: { type: "integer", minimum: 0 },
          checked: { type: "boolean" },
        },
        required: ["line", "checked"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const next = setTaskChecked(data.description, args.line, args.checked);
        if (next === data.description && setTaskChecked(data.description, args.line, !args.checked) === next) {
          throw new Error(ACTION_REFUSALS.notChecklistLine(args.line));
        }
        return {
          data: next === data.description ? data : { ...data, description: next },
          result: { line: args.line, checked: args.checked },
        };
      },
    }),
    batchComplete: batchAction({
      title: "Batch complete tasks",
      description: "Marks all selected tasks as done with the given completedAt timestamp.",
      batch: true,
      inputSchema: {
        type: "object",
        properties: {
          completedAt: { type: "string", format: "date-time" },
        },
        required: ["completedAt"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(items, args) {
        const data: Record<CardId, TaskData> = {};
        for (const item of items) {
          data[item.id] = {
            ...(item.data as TaskData),
            status: "done",
            completedAt: args.completedAt,
          };
        }
        return { data, result: { count: items.length, completedAt: args.completedAt } };
      },
    }),
    batchSchedule: batchAction({
      title: "Schedule tasks across a date range",
      description:
        "Spreads the selected tasks, in the order given, over the days from `from` to `to` (both included) and sets each one's scheduledAt and dueAt, so they show on the Calendar and Timeline. Use it for \"plan these from the 4th to the 20th\" or to date every task that has no date. Dates are ISO 8601 with the user's UTC offset; only the day and offset are used, e.g. from 2026-12-04T00:00:00+05:30 to 2026-12-20T00:00:00+05:30.",
      batch: true,
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: "First day, e.g. 2026-12-04T00:00:00+05:30." },
          to: { type: "string", description: "Last day, e.g. 2026-12-20T00:00:00+05:30." },
        },
        required: ["from", "to"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(items, args) {
        const slots = spreadDays(args.from, args.to, items.length);
        const data: Record<CardId, TaskData> = {};
        items.forEach((item, i) => {
          data[item.id] = { ...(item.data as TaskData), scheduledAt: slots[i]!.start, dueAt: slots[i]!.end };
        });
        return { data, result: { count: items.length, from: slots[0]?.start ?? null, to: slots.at(-1)?.end ?? null } };
      },
    }),
    batchSetStatus: batchAction({
      title: "Batch set task status",
      description: "Updates status on all selected tasks; requires completedAt when status is done.",
      batch: true,
      inputSchema: {
        type: "object",
        properties: {
          status: { enum: TASK_STATUSES },
          completedAt: { type: "string", format: "date-time" },
        },
        required: ["status"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(items, args) {
        if (args.status === "done" && !args.completedAt) {
          throw new Error(ACTION_REFUSALS.completedAtRequired);
        }
        const data: Record<CardId, TaskData> = {};
        for (const item of items) {
          const prev = item.data as TaskData;
          data[item.id] =
            args.status === "done"
              ? { ...prev, status: "done", completedAt: args.completedAt! }
              : { ...prev, status: args.status, completedAt: null };
        }
        return { data, result: { count: items.length, status: args.status } };
      },
    }),
    dropStatus: cardAction({
      title: "Move task to status lane",
      description:
        "Board lane drop handler; accepts todo, in_progress, blocked or cancelled, or that status's label.",
      inputSchema: {
        type: "object",
        properties: {
          value: { enum: DROP_VALUES },
        },
        required: ["value"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: TaskData, args) {
        const next: TaskData = {
          ...data,
          status: dropValueStatus(args.value),
          completedAt: null,
        };
        return { data: next, result: { status: next.status } };
      },
    }),
  },
  views: {
    thumbnail: () => import("../views/task/TaskThumbnail"),
    full: () => import("../views/task/TaskFull"),
  },
};
