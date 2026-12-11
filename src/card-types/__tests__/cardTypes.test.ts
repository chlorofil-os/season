import { describe, expect, it } from "vitest";
import {
  conforms,
  isBatchAction,
  type CardTypeDef,
  type ChildSummary,
  type JsonObject,
  type JsonValue,
  type SummaryEnv,
} from "@chlorofil-os/core";
import { checkitemType } from "../checkitem";
import { cycleType } from "../cycle";
import { focusType } from "../focus";
import { focusSectionTitle, focusSectionType } from "../focusSection";
import { listType } from "../list";
import { meType } from "../me";
import { TASK_STATUSES } from "../shared";
import { ACTION_REFUSALS } from "../../strings";
import { MAX_DESCRIPTION_LENGTH, taskType, type TaskData } from "../task";

const ENV_BASE: SummaryEnv = { now: "2026-06-15T12:00:00.000Z" };

const ROLLUP_KEYS = [
  "season.totalCount",
  "season.doneCount",
  "season.inProgressCount",
  "season.blockedCount",
  "season.overdueCount",
  "season.effortTotal",
  "season.effortDone",
] as const;

/** Task-style rollup facts in `ROLLUP_KEYS` order. */
function rollupFacts(...values: number[]): Record<string, JsonValue> {
  return Object.fromEntries(ROLLUP_KEYS.map((k, i) => [k, values[i] ?? 0]));
}

function makeChildSummary(
  id: string,
  type: string,
  facts: Record<string, JsonValue>,
): ChildSummary {
  return {
    meta: {
      id,
      title: id,
      type,
      number: "1",
      childCount: 0,
      capabilities: {
        canRename: true,
        canDelete: true,
        canResize: true,
        canMove: true,
        canDock: true,
        canMoveOut: true,
        canCopy: true,
        canAddChildren: true,
        canMoveChildren: true,
        canMoveChildrenOut: true,
      },
      locked: false,
      createdAt: "2026-06-01T00:00:00.000Z",
      createdBy: "local",
      updatedAt: "2026-06-01T00:00:00.000Z",
      updatedBy: "local",
    },
    summary: { facts },
  };
}

function runAction<D>(def: CardTypeDef<D>, name: string, data: D, args: JsonObject) {
  const action = def.actions?.[name];
  if (!action || isBatchAction(action)) {
    throw new Error(`Expected non-batch action ${name}`);
  }
  return action.run(data, args);
}

describe("season-task", () => {
  it("validates TaskData strictly", () => {
    const valid = taskType.defaultData();
    expect(taskType.isValid(valid)).toBe(true);
    expect(
      taskType.isValid({
        ...valid,
        dueAt: "2026-06-15T23:59:59.999+05:30",
        scheduledAt: "2026-06-15T00:00:00-04:00",
        completedAt: "2026-06-15T10:00:00Z",
        effort: 30,
        tags: ["urgent", "q2"],
        assigneeIds: ["u1"],
      }),
    ).toBe(true);

    expect(taskType.isValid(null)).toBe(false);
    expect(taskType.isValid({ ...valid, status: "unknown" })).toBe(false);
    expect(taskType.isValid({ ...valid, priority: 0 })).toBe(false);
    expect(taskType.isValid({ ...valid, priority: 5 })).toBe(false);
    expect(taskType.isValid({ ...valid, priority: 2.5 })).toBe(false);
    expect(taskType.isValid({ ...valid, dueAt: "2026-06-15" })).toBe(false);
    expect(taskType.isValid({ ...valid, dueAt: "2026-02-30T12:00:00Z" })).toBe(false);
    expect(taskType.isValid({ ...valid, scheduledAt: "not-a-date" })).toBe(false);
    expect(taskType.isValid({ ...valid, effort: -1 })).toBe(false);
    expect(taskType.isValid({ ...valid, effort: Number.NaN })).toBe(false);
    expect(taskType.isValid({ ...valid, tags: ["Upper"] })).toBe(false);
    expect(taskType.isValid({ ...valid, tags: [" spaced "] })).toBe(false);
    expect(taskType.isValid({ ...valid, tags: [""] })).toBe(false);
    expect(taskType.isValid({ ...valid, assigneeIds: [""] })).toBe(false);
  });

  it("caps the description (markdown notes) at MAX_DESCRIPTION_LENGTH characters", () => {
    const valid = taskType.defaultData();
    expect(MAX_DESCRIPTION_LENGTH).toBe(50_000);
    expect(taskType.isValid({ ...valid, description: "x".repeat(MAX_DESCRIPTION_LENGTH) })).toBe(true);
    expect(taskType.isValid({ ...valid, description: "x".repeat(MAX_DESCRIPTION_LENGTH + 1) })).toBe(false);
    expect(taskType.isValid({ ...valid, description: 42 })).toBe(false);
  });

  it("setDescription replaces the notes, refusing text over MAX_DESCRIPTION_LENGTH", () => {
    const base = taskType.defaultData();
    const schema = taskType.actions!["setDescription"]!.inputSchema;
    expect(conforms(schema, { text: "## Plan\n- [ ] one" })).toBe(true);
    expect(conforms(schema, {})).toBe(false);
    expect(conforms(schema, { text: 42 })).toBe(false);
    expect(conforms(schema, { text: "x", extra: true })).toBe(false);
    expect(conforms(schema, { text: "x".repeat(MAX_DESCRIPTION_LENGTH + 1) })).toBe(false);

    const set = runAction(taskType, "setDescription", base, { text: "## Plan\n- [ ] one" });
    expect(set.data).toEqual({ ...base, description: "## Plan\n- [ ] one" });
    expect(set.result).toEqual({ length: 17 });
    expect(runAction(taskType, "setDescription", set.data, { text: "" }).data.description).toBe("");
    const full = "x".repeat(MAX_DESCRIPTION_LENGTH);
    expect(runAction(taskType, "setDescription", base, { text: full }).data.description).toBe(full);
    // 25,001 emoji are 25,001 code points (the schema passes them) but 50,002 UTF-16 units.
    expect(() => runAction(taskType, "setDescription", base, { text: "😀".repeat(25_001) })).toThrow(
      ACTION_REFUSALS.notesTooLong(MAX_DESCRIPTION_LENGTH),
    );
  });

  it("setChecked ticks or clears one checklist line of the notes and refuses other lines", () => {
    const notes = "## Trip\n- [ ] Pack bags\n  - [x] Passport\nNot a task";
    const base = { ...taskType.defaultData(), description: notes };
    const schema = taskType.actions!["setChecked"]!.inputSchema;
    expect(conforms(schema, { line: 1, checked: true })).toBe(true);
    expect(conforms(schema, { line: -1, checked: true })).toBe(false);
    expect(conforms(schema, { line: 1.5, checked: true })).toBe(false);
    expect(conforms(schema, { line: 1 })).toBe(false);

    const ticked = runAction(taskType, "setChecked", base, { line: 1, checked: true });
    expect(ticked.data.description).toBe("## Trip\n- [x] Pack bags\n  - [x] Passport\nNot a task");
    expect(ticked.result).toEqual({ line: 1, checked: true });
    const cleared = runAction(taskType, "setChecked", base, { line: 2, checked: false });
    expect(cleared.data.description).toBe("## Trip\n- [ ] Pack bags\n  - [ ] Passport\nNot a task");
    // Already in that state: no change, no refusal.
    expect(runAction(taskType, "setChecked", base, { line: 2, checked: true }).data).toBe(base);
    for (const line of [0, 3, 9]) {
      expect(() => runAction(taskType, "setChecked", base, { line, checked: true })).toThrow(
        ACTION_REFUSALS.notChecklistLine(line),
      );
    }
  });

  it("summarizes a list row: status, due day and subtasks as text, a badge for P1 and P2 only", () => {
    const base = taskType.defaultData();
    const row = (data: Partial<TaskData>, children: Parameters<typeof taskType.summarize>[1] = []) =>
      taskType.summarize({ ...base, ...data }, children, ENV_BASE);

    // The stored day, as the user picked it, not the UTC day.
    expect(row({ dueAt: "2026-06-16T02:00:00+05:30", priority: 1 })).toMatchObject({
      text: "To do · Due 16 Jun",
      badge: { value: "P1", tone: "danger" },
    });
    expect(row({ status: "in_progress", priority: 2 })).toMatchObject({
      text: "In progress",
      badge: { value: "P2", tone: "warning" },
    });
    expect(row({ priority: 3 }).badge).toBeUndefined();
    expect(row({ priority: 4 }).badge).toBeUndefined();
    // Another year shows the year.
    expect(row({ dueAt: "2027-01-04T23:59:59.999-05:00" }).text).toBe("To do · Due 4 Jan 2027");
    // Overdue replaces the status; a finished task shows neither a due day nor a badge.
    expect(row({ dueAt: "2026-06-14T23:59:59.999Z" }).text).toBe("Overdue · Due 14 Jun");
    const done = row({ status: "done", priority: 1, dueAt: "2026-06-14T23:59:59.999Z", completedAt: ENV_BASE.now });
    expect(done.text).toBe("Done");
    expect(done.badge).toBeUndefined();
    expect(row({ status: "cancelled" }).text).toBe("Cancelled");
  });

  it("publishes display facts for the Table and Board: labels and the stored local due day", () => {
    // 02:00 on the 16th in IST is the 15th in UTC; the Table shows the day the user picked.
    const task: TaskData = {
      ...taskType.defaultData(),
      status: "in_progress",
      priority: 2,
      dueAt: "2026-06-16T02:00:00+05:30",
    };
    const facts = taskType.summarize(task, [], ENV_BASE).facts ?? {};
    expect(facts["season.statusLabel"]).toBe("In progress");
    expect(facts["season.priorityLabel"]).toBe("P2 — High");
    expect(facts["season.dueDay"]).toBe("2026-06-16");
    expect(facts["season.dueAt"]).toBe("2026-06-15T20:30:00.000Z");
    // A value stored in UTC (tasks dated before src/localIso.ts) shows its UTC day.
    const utc = taskType.summarize({ ...task, dueAt: "2026-06-16T04:59:59.999Z" }, [], ENV_BASE).facts ?? {};
    expect(utc["season.dueDay"]).toBe("2026-06-16");
    const undated = taskType.summarize(taskType.defaultData(), [], ENV_BASE).facts ?? {};
    expect(undated["season.dueDay"]).toBeNull();
  });

  it("computes overdue, wakeAt, and normalized UTC facts with non-Z offsets", () => {
    // 2026-06-15T17:00:00+05:30 === 2026-06-15T11:30:00.000Z (< 12:00:00Z => overdue)
    const overdueTask: TaskData = {
      ...taskType.defaultData(),
      dueAt: "2026-06-15T17:00:00+05:30",
      scheduledAt: "2026-06-15T05:30:00+05:30",
    };
    const s1 = taskType.summarize(overdueTask, [], ENV_BASE);
    expect(s1.facts?.["season.overdue"]).toBe(true);
    expect(s1.facts?.["season.dueAt"]).toBe("2026-06-15T11:30:00.000Z");
    expect(s1.facts?.["season.scheduledAt"]).toBe("2026-06-15T00:00:00.000Z");
    expect(s1.facts?.["season.startAt"]).toBe("2026-06-15T00:00:00.000Z"); // scheduled wins
    expect(s1.wakeAt).toBeUndefined();
    expect(s1.status?.tone).toBe("danger");

    // 2026-06-15T18:00:00+05:30 === 2026-06-15T12:30:00.000Z (> 12:00:00Z => wakeAt set)
    const futureTask: TaskData = {
      ...taskType.defaultData(),
      dueAt: "2026-06-15T18:00:00+05:30",
    };
    const s2 = taskType.summarize(futureTask, [], ENV_BASE);
    expect(s2.facts?.["season.overdue"]).toBe(false);
    expect(s2.wakeAt).toBe("2026-06-15T12:30:00.000Z");
    expect(s2.status?.tone).toBe("neutral");

    // At wakeAt instant, overdue flips to true
    const s3 = taskType.summarize(futureTask, [], { now: "2026-06-15T12:30:00.000Z" });
    expect(s3.facts?.["season.overdue"]).toBe(true);
    expect(s3.wakeAt).toBeUndefined();
  });

  it("excludes cancelled tasks from counts and effort, and rolls up nested subtasks", () => {
    const cancelled: TaskData = {
      ...taskType.defaultData(),
      status: "cancelled",
      effort: 50,
    };
    const childSub = makeChildSummary("sub1", "season-task", {
      "season.totalCount": 1,
      "season.doneCount": 1,
      "season.inProgressCount": 0,
      "season.blockedCount": 0,
      "season.overdueCount": 0,
      "season.effortTotal": 10,
      "season.effortDone": 10,
    });
    const checkChild = makeChildSummary("chk1", "season-checkitem", {
      "season.done": true,
    });
    const sum = taskType.summarize(cancelled, [childSub, checkChild], ENV_BASE);
    expect(sum.facts?.["season.totalCount"]).toBe(1);
    expect(sum.facts?.["season.doneCount"]).toBe(1);
    expect(sum.facts?.["season.effortTotal"]).toBe(10);
    expect(sum.facts?.["season.effortDone"]).toBe(10);
  });

  it("runs all task cardActions and batchActions purely", () => {
    const actions = taskType.actions!;
    const base = taskType.defaultData();

    const completed = runAction(taskType, "complete", base, { completedAt: "2026-06-15T12:00:00Z" });
    expect(completed.data.status).toBe("done");
    expect(completed.data.completedAt).toBe("2026-06-15T12:00:00Z");

    expect(() => runAction(taskType, "reopen", base, {})).toThrow(ACTION_REFUSALS.taskReopenNotFinished);
    const reopened = runAction(taskType, "reopen", completed.data, {});
    expect(reopened.data.status).toBe("todo");
    expect(reopened.data.completedAt).toBeNull();

    expect(() => runAction(taskType, "setStatus", base, { status: "done" })).toThrow(
      "Give a completion time (completedAt) to mark a task done.",
    );
    const setDone = runAction(taskType, "setStatus", base, {
      status: "done",
      completedAt: "2026-06-15T12:00:00Z",
    });
    expect(setDone.data.status).toBe("done");

    const setBlocked = runAction(taskType, "setStatus", setDone.data, { status: "blocked" });
    expect(setBlocked.data.status).toBe("blocked");
    expect(setBlocked.data.completedAt).toBeNull();

    const prio = runAction(taskType, "setPriority", base, { priority: 1 });
    expect(prio.data.priority).toBe(1);

    const resched = runAction(taskType, "reschedule", base, {
      dueAt: "2026-06-20T23:59:59.999Z",
    });
    expect(resched.data.dueAt).toBe("2026-06-20T23:59:59.999Z");
    expect(() => runAction(taskType, "reschedule", base, { dueAt: "2026-06-20" })).toThrow(/UTC offset/);
    expect(() =>
      runAction(taskType, "reschedule", base, {
        scheduledAt: "2026-06-21T00:00:00+05:30",
        dueAt: "2026-06-20T23:59:59+05:30",
      }),
    ).toThrow(/after dueAt/);

    const cleared = runAction(taskType, "clearDates", resched.data, { fields: ["dueAt"] });
    expect(cleared.data.dueAt).toBeNull();
    expect(taskType.actions!["clearDates"]!.annotations.destructiveHint).toBe(true);
    expect(taskType.actions!["reschedule"]!.annotations.destructiveHint).toBe(false);

    const assigned = runAction(taskType, "assign", base, { assigneeIds: ["u1", "u1", "u2", ""] });
    expect(assigned.data.assigneeIds).toEqual(["u1", "u2"]);

    const tagged = runAction(taskType, "setTags", base, { tags: [" Work ", "work", "Q2", ""] });
    expect(tagged.data.tags).toEqual(["work", "q2"]);

    const added = runAction(taskType, "addTag", tagged.data, { tag: " Urgent " });
    expect(added.data.tags).toEqual(["work", "q2", "urgent"]);
    const dupAdded = runAction(taskType, "addTag", added.data, { tag: "work" });
    expect(dupAdded.data).toBe(added.data);

    // dropStatus rejects "done" via schema
    expect(conforms(actions["dropStatus"]!.inputSchema, { value: "done" })).toBe(false);
    expect(conforms(actions["dropStatus"]!.inputSchema, { value: "in_progress" })).toBe(true);
    const dropped = runAction(taskType, "dropStatus", base, { value: "in_progress" });
    expect(dropped.data.status).toBe("in_progress");
    // The Board's lanes are labels (LLD §6.2): a drop carries "Blocked", not "blocked".
    expect(conforms(actions["dropStatus"]!.inputSchema, { value: "Done" })).toBe(false);
    expect(conforms(actions["dropStatus"]!.inputSchema, { value: "Blocked" })).toBe(true);
    expect(runAction(taskType, "dropStatus", base, { value: "Blocked" }).data.status).toBe("blocked");

    // Batch actions
    const batchComplete = actions["batchComplete"]!;
    if (!isBatchAction(batchComplete)) throw new Error("Expected batchComplete");
    const batchDone = batchComplete.run(
      [
        { id: "t1", data: base },
        { id: "t2", data: base },
      ],
      { completedAt: "2026-06-15T12:00:00Z" },
    );
    expect(batchDone.data["t1"]?.status).toBe("done");
    expect(batchDone.data["t2"]?.status).toBe("done");

    const batchSetStatus = actions["batchSetStatus"]!;
    if (!isBatchAction(batchSetStatus)) throw new Error("Expected batchSetStatus");
    expect(() =>
      batchSetStatus.run([{ id: "t1", data: base }], { status: "done" }),
    ).toThrow();
  });
});

describe("season-checkitem", () => {
  it("validates, summarizes, and toggles", () => {
    expect(checkitemType.isValid({ done: false })).toBe(true);
    expect(checkitemType.isValid({ done: "no" })).toBe(false);
    expect(checkitemType.leaf).toBe(true);

    const s = checkitemType.summarize({ done: true }, [], ENV_BASE);
    expect(s.facts?.["season.done"]).toBe(true);
    expect(s.facts?.["season.totalCount"]).toBeUndefined();

    const toggled = runAction(checkitemType, "toggle", { done: false }, {});
    expect(toggled.data).toEqual({ done: true });
  });
});

describe("season-task season.startAt (timeline start)", () => {
  it("is the scheduled date, else the due date, else null", () => {
    const base = taskType.defaultData();
    const facts = (d: TaskData) => taskType.summarize(d, [], ENV_BASE).facts ?? {};
    expect(facts(base)["season.startAt"]).toBeNull();
    expect(facts({ ...base, dueAt: "2026-06-20T23:59:59.999+05:30" })["season.startAt"]).toBe(
      "2026-06-20T18:29:59.999Z",
    );
    expect(
      facts({
        ...base,
        dueAt: "2026-06-20T23:59:59.999+05:30",
        scheduledAt: "2026-06-18T00:00:00.000+05:30",
      })["season.startAt"],
    ).toBe("2026-06-17T18:30:00.000Z");
  });
});

describe("season-list", () => {
  it("validates and rolls up child facts", () => {
    expect(listType.isValid(listType.defaultData())).toBe(true);
    expect(
      listType.isValid({ description: "", defaultLayout: "board", color: "#2f6f5e", inbox: true }),
    ).toBe(true);
    expect(listType.isValid({ description: "", defaultLayout: "board", color: "red" })).toBe(false);
    expect(listType.isValid({ description: "", defaultLayout: "board", inbox: false })).toBe(false);
    expect(listType.isValid({ description: "", defaultLayout: "timeline" })).toBe(true);
    expect(listType.isValid({ description: "", defaultLayout: "gantt" })).toBe(false);

    const t1 = makeChildSummary("t1", "season-task", {
      "season.totalCount": 2,
      "season.doneCount": 1,
      "season.inProgressCount": 1,
      "season.blockedCount": 0,
      "season.overdueCount": 1,
      "season.effortTotal": 20,
      "season.effortDone": 5,
    });
    const sum = listType.summarize(
      { description: "", defaultLayout: "list", inbox: true },
      [t1],
      ENV_BASE,
    );
    expect(sum.facts?.["season.totalCount"]).toBe(2);
    expect(sum.facts?.["season.doneCount"]).toBe(1);
    expect(sum.facts?.["season.completionPct"]).toBe(50);
    expect(sum.facts?.["season.inbox"]).toBe(true);
    expect(sum.text).toBe("1/2 done · 1 overdue");
  });
});

describe("season-cycle", () => {
  it("validates dates, locks when completed, and enforces lifecycle actions", () => {
    const d = cycleType.defaultData();
    expect(cycleType.isValid(d)).toBe(true);
    expect(
      cycleType.isValid({ ...d, startDate: "2026-06-01", endDate: "2026-08-31" }),
    ).toBe(true);
    expect(
      cycleType.isValid({ ...d, startDate: "2026-09-01", endDate: "2026-08-31" }),
    ).toBe(false);
    expect(cycleType.isValid({ ...d, startDate: "2026-02-30" })).toBe(false);
    // The Season view's request to move the open tasks to the Inbox (src/effects/inboxRequests.ts).
    expect(cycleType.isValid({ ...d, moveOpenToInbox: true })).toBe(true);
    expect(cycleType.isValid({ ...d, moveOpenToInbox: false })).toBe(false);

    expect(cycleType.lockSubtree).toBe(true);
    expect(cycleType.locked?.(d, {})).toBe(false);
    expect(cycleType.locked?.({ ...d, phase: "completed" }, {})).toBe(true);

    const actions = cycleType.actions!;
    const active = runAction(cycleType, "activate", d, {});
    expect(active.data.phase).toBe("active");
    expect(() => runAction(cycleType, "activate", active.data, {})).toThrow(ACTION_REFUSALS.activateNotPlanning);

    expect(() => runAction(cycleType, "close", active.data, { openTaskCount: 3 })).toThrow(
      "3 open tasks remain. Finish or move them to the Inbox first.",
    );
    expect(() => runAction(cycleType, "close", active.data, { openTaskCount: 1 })).toThrow(
      "1 open task remains. Finish or move it to the Inbox first.",
    );

    const closed = runAction(cycleType, "close", active.data, { openTaskCount: 0 });
    expect(closed.data.phase).toBe("completed");

    expect(actions["reopen"]!.whileLocked).toBe(true);
    const reopened = runAction(cycleType, "reopen", closed.data, {});
    expect(reopened.data.phase).toBe("active");
    expect(() => runAction(cycleType, "reopen", active.data, {})).toThrow(ACTION_REFUSALS.reopenNotClosed);
    expect(() => runAction(cycleType, "close", closed.data, { openTaskCount: 0 })).toThrow(ACTION_REFUSALS.alreadyClosed);
  });
});

describe("season-focus", () => {
  it("validates horizonDays bounds", () => {
    expect(focusType.isValid({ showCompletedToday: false, horizonDays: 7 })).toBe(true);
    expect(focusType.isValid({ showCompletedToday: false, horizonDays: 0 })).toBe(false);
    expect(focusType.isValid({ showCompletedToday: false, horizonDays: 91 })).toBe(false);
    expect(focusType.isValid({ showCompletedToday: false, horizonDays: 7.5 })).toBe(false);
    expect(focusType.readScope).toBe("parent");
  });

  it("holds only sections, counts them, and is no longer offered inside a Season", () => {
    expect(focusType.acceptsChildren).toEqual(["season-focus-section"]);
    expect(focusType.defaultChildType).toBe("season-focus-section");
    const section = { meta: { type: "season-focus-section" }, summary: {} } as unknown as ChildSummary;
    const note = { meta: { type: "note" }, summary: {} } as unknown as ChildSummary;
    expect(focusType.summarize(focusType.defaultData(), [section, section, note], ENV_BASE).text).toBe(
      "2 sections",
    );
    expect(cycleType.acceptsChildren).not.toContain("season-focus");
  });
});

describe("season-me", () => {
  it("holds no data, one per workspace, at the root or in a folder", () => {
    expect(meType.isValid({})).toBe(true);
    expect(meType.isValid({ email: "a@b.c" })).toBe(false);
    expect(meType.isValid(null)).toBe(false);
    expect(meType.singleton).toBe(true);
    expect(meType.allowedParents).toEqual(["container"]);
    expect(meType.acceptsChildren).toBe(false);
    expect(meType.summarize({}, [], ENV_BASE).text).toBe("Your account");
  });
});

describe("season-focus-section", () => {
  const today = { kind: "today", showCompletedToday: false, horizonDays: 7 } as const;

  it("validates kind and settings", () => {
    expect(focusSectionType.isValid(today)).toBe(true);
    expect(focusSectionType.isValid({ ...today, kind: "someday" })).toBe(false);
    expect(focusSectionType.isValid({ ...today, horizonDays: 0 })).toBe(false);
    expect(focusSectionType.isValid({ ...today, horizonDays: 91 })).toBe(false);
    expect(focusSectionType.isValid({ ...today, showCompletedToday: "no" })).toBe(false);
    expect(focusSectionType.isValid(focusSectionType.defaultData())).toBe(true);
  });

  it("reads the nearest container (root or folder), lives only in Focus, holds nothing", () => {
    expect(focusSectionType.readScope).toEqual({ ancestor: "container" });
    expect(focusSectionType.allowedParents).toEqual(["season-focus"]);
    expect(focusSectionType.acceptsChildren).toBe(false);
  });

  it("publishes its settings as facts, since its thumbnail gets no data", () => {
    const s = focusSectionType.summarize({ ...today, kind: "upcoming", horizonDays: 3 }, [], ENV_BASE);
    expect(s.facts).toEqual({
      "season.sectionKind": "upcoming",
      "season.horizonDays": 3,
      "season.showCompletedToday": false,
    });
    expect(s.text).toBe("Due or scheduled in the next 3 days");
  });

  it("titles the defaults", () => {
    expect(focusSectionTitle("overdue", 7)).toBe("Overdue");
    expect(focusSectionTitle("upcoming", 7)).toBe("Next 7 Days");
    expect(focusSectionTitle("upcoming", 1)).toBe("Tomorrow");
    expect(focusSectionTitle("highPriority", 7)).toBe("High Priority");
  });
});

describe("season-task batchSetStatus", () => {
  const batchSetStatus = taskType.actions!["batchSetStatus"]!;
  if (!isBatchAction(batchSetStatus)) throw new Error("Expected batchSetStatus to be a batch action");

  const doneTask: TaskData = {
    ...taskType.defaultData(),
    status: "done",
    completedAt: "2026-06-14T09:00:00.000Z",
    tags: ["keep"],
  };
  const openTask: TaskData = { ...taskType.defaultData(), status: "in_progress", priority: 1 };
  const items = [
    { id: "t1", data: doneTask },
    { id: "t2", data: openTask },
    { id: "t3", data: taskType.defaultData() },
  ];
  const ids = items.map((i) => i.id);

  it.each(TASK_STATUSES.filter((s) => s !== "done"))(
    "sets %s on every selected card with one result and clears completedAt",
    (status) => {
      expect(conforms(batchSetStatus.inputSchema, { status })).toBe(true);
      const out = batchSetStatus.run(items, { status });
      expect(Object.keys(out.data).sort()).toEqual(ids);
      for (const id of ids) {
        const next = out.data[id] as TaskData;
        expect(next.status).toBe(status);
        expect(next.completedAt).toBeNull();
        expect(taskType.isValid(next)).toBe(true);
      }
      // Other fields are kept.
      expect((out.data["t1"] as TaskData).tags).toEqual(["keep"]);
      expect((out.data["t2"] as TaskData).priority).toBe(1);
      expect(out.result).toEqual({ count: 3, status });
    },
  );

  it("sets done with completedAt on every selected card with one result", () => {
    const completedAt = "2026-06-15T12:00:00.000Z";
    const out = batchSetStatus.run(items, { status: "done", completedAt });
    expect(Object.keys(out.data).sort()).toEqual(ids);
    for (const id of ids) {
      const next = out.data[id] as TaskData;
      expect(next.status).toBe("done");
      expect(next.completedAt).toBe(completedAt);
      expect(taskType.isValid(next)).toBe(true);
    }
    expect(out.result).toEqual({ count: 3, status: "done" });
  });

  it("refuses done without completedAt in run (schema accepts it) and rejects unknown statuses by schema", () => {
    expect(conforms(batchSetStatus.inputSchema, { status: "done" })).toBe(true);
    expect(() => batchSetStatus.run(items, { status: "done" })).toThrow(ACTION_REFUSALS.completedAtRequired);
    expect(conforms(batchSetStatus.inputSchema, { status: "archived" })).toBe(false);
    expect(conforms(batchSetStatus.inputSchema, {})).toBe(false);
  });
});

describe("season-cycle summarize", () => {
  const base = {
    ...cycleType.defaultData(),
    phase: "active" as const,
    startDate: "2026-06-01",
    endDate: "2026-08-31",
    goal: "Ship v1",
  };

  it("publishes phase, startDate, endDate, rollup counts and completionPct", () => {
    const list = makeChildSummary("l1", "season-list", {
      ...rollupFacts(3, 1, 1, 0, 0, 30, 10),
      "season.completionPct": 33,
      "season.inbox": false,
    });
    const task = makeChildSummary("t1", "season-task", rollupFacts(1, 1, 0, 0, 0, 5, 5));
    const note = makeChildSummary("n1", "note", {});
    const s = cycleType.summarize(base, [list, task, note], ENV_BASE);

    expect(s.facts).toEqual({
      "season.phase": "active",
      "season.startDate": "2026-06-01",
      "season.endDate": "2026-08-31",
      "season.totalCount": 4,
      "season.doneCount": 2,
      "season.inProgressCount": 1,
      "season.blockedCount": 0,
      "season.overdueCount": 0,
      "season.effortTotal": 35,
      "season.effortDone": 15,
      "season.completionPct": 50,
    });
    expect(s.progress).toBe(0.5);
    expect(s.status).toEqual({ label: "active", tone: "info" });
    expect(s.text).toBe("2/4 done");
  });

  it("publishes null dates and 0% with no children, and maps phase/overdue to tone", () => {
    const planning = cycleType.defaultData();
    const empty = cycleType.summarize(planning, [], ENV_BASE);
    expect(empty.facts?.["season.phase"]).toBe("planning");
    expect(empty.facts?.["season.startDate"]).toBeNull();
    expect(empty.facts?.["season.endDate"]).toBeNull();
    expect(empty.facts?.["season.completionPct"]).toBe(0);
    expect(empty.progress).toBeUndefined();
    expect(empty.status).toEqual({ label: "planning", tone: "neutral" });
    expect(empty.text).toBe("No tasks yet");

    const overdueChild = makeChildSummary("t1", "season-task", rollupFacts(3, 0, 0, 0, 1));
    const overdue = cycleType.summarize(base, [overdueChild], ENV_BASE);
    expect(overdue.status?.tone).toBe("danger");
    expect(overdue.facts?.["season.completionPct"]).toBe(0);
    expect(overdue.text).toBe("0/3 done · 1 overdue");

    // completed wins over overdue
    const completed = cycleType.summarize({ ...base, phase: "completed" }, [overdueChild], ENV_BASE);
    expect(completed.facts?.["season.phase"]).toBe("completed");
    expect(completed.status).toEqual({ label: "completed", tone: "success" });

    // completionPct rounds
    const third = makeChildSummary("t2", "season-task", rollupFacts(3, 1));
    expect(cycleType.summarize(base, [third], ENV_BASE).facts?.["season.completionPct"]).toBe(33);
  });
});

describe("describe", () => {
  it("season-task: the facts line, then the markdown notes verbatim after a blank line", () => {
    expect(taskType.describe?.(taskType.defaultData())).toBe("todo P3");
    expect(taskType.describe?.({ ...taskType.defaultData(), description: " \n " })).toBe("todo P3");
    const notes = "## Plan\n\n- [ ] Draft the **roadmap**\n- [x] Book [room](https://x.io)\n";
    expect(
      taskType.describe?.({
        ...taskType.defaultData(),
        status: "in_progress",
        priority: 1,
        tags: ["work", "q2"],
        description: notes,
      }),
    ).toBe(`in_progress P1 work q2\n\n${notes}`);
  });

  it("season-list: the description", () => {
    expect(listType.describe?.(listType.defaultData())).toBe("");
    expect(
      listType.describe?.({ description: "Errands and chores", defaultLayout: "board", inbox: true }),
    ).toBe("Errands and chores");
  });

  it("season-cycle: phase, dates and goal, skipping empty ones", () => {
    expect(cycleType.describe?.(cycleType.defaultData())).toBe("planning");
    expect(
      cycleType.describe?.({
        ...cycleType.defaultData(),
        phase: "active",
        startDate: "2026-06-01",
        endDate: "2026-08-31",
        goal: "Ship v1",
      }),
    ).toBe("active 2026-06-01 2026-08-31 Ship v1");
  });
});

describe("season-task batchSchedule", () => {
  const batchSchedule = taskType.actions!["batchSchedule"]!;
  if (!isBatchAction(batchSchedule)) throw new Error("Expected batchSchedule to be a batch action");
  const items = ["a", "b", "c", "d"].map((id) => ({ id, data: taskType.defaultData() }));

  it("spreads the tasks in order over the days of the range, in the range's offset", () => {
    const args = { from: "2026-12-04T00:00:00+05:30", to: "2026-12-11T00:00:00+05:30" };
    expect(conforms(batchSchedule.inputSchema, args)).toBe(true);
    const out = batchSchedule.run(items, args);
    const dates = items.map((i) => out.data[i.id] as TaskData);
    expect(dates.map((d) => [d.scheduledAt, d.dueAt])).toEqual([
      ["2026-12-04T00:00:00+05:30", "2026-12-05T23:59:59+05:30"],
      ["2026-12-06T00:00:00+05:30", "2026-12-07T23:59:59+05:30"],
      ["2026-12-08T00:00:00+05:30", "2026-12-09T23:59:59+05:30"],
      ["2026-12-10T00:00:00+05:30", "2026-12-11T23:59:59+05:30"],
    ]);
    for (const d of dates) expect(taskType.isValid(d)).toBe(true);
  });

  it("lets more tasks than days share days, and refuses a backwards range or a date without an offset", () => {
    const out = batchSchedule.run(items, { from: "2026-12-04T00:00:00Z", to: "2026-12-05T00:00:00Z" });
    expect(items.map((i) => (out.data[i.id] as TaskData).scheduledAt)).toEqual([
      "2026-12-04T00:00:00Z",
      "2026-12-04T00:00:00Z",
      "2026-12-05T00:00:00Z",
      "2026-12-05T00:00:00Z",
    ]);
    expect(() => batchSchedule.run(items, { from: "2026-12-05T00:00:00Z", to: "2026-12-04T00:00:00Z" })).toThrow(
      /ends before it starts/,
    );
    expect(() => batchSchedule.run(items, { from: "2026-12-04", to: "2026-12-05T00:00:00Z" })).toThrow(/UTC offset/);
  });
});
