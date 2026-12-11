import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getCardType, registerCardType, ROOT_ID, type CardNode } from "@chlorofil-os/core";
import { containerType } from "@chlorofil-os/react";
import { taskType, type TaskData } from "../../card-types/task";
import { buildReminderSnapshot, diffReminders, type TaskReminderState } from "../reminderSync";

const NOW = "2026-06-15T12:00:00.000Z";
const FUTURE_1 = "2026-06-16T12:00:00.000Z";
const FUTURE_2 = "2026-06-17T12:00:00.000Z";
const PAST = "2026-06-15T11:00:00.000Z";

describe("diffReminders", () => {
  it("schedules new future active tasks and cancels removed/completed/past tasks", () => {
    const prev = new Map<string, TaskReminderState>();
    const next = new Map<string, TaskReminderState>([
      ["t1", { dueAt: FUTURE_1, active: true, recipients: ["u1"], title: "Task 1" }],
      ["t2", { dueAt: PAST, active: true, recipients: ["u1"], title: "Past" }],
      ["t3", { dueAt: FUTURE_1, active: false, recipients: ["u1"], title: "Done" }],
      ["t4", { dueAt: FUTURE_1, active: true, recipients: [], title: "Shared unassigned" }],
    ]);

    const d1 = diffReminders(prev, next, NOW);
    expect(d1.schedule).toEqual([
      { cardId: "t1", dueAt: FUTURE_1, title: "Task 1", recipients: ["u1"] },
    ]);
    expect(d1.cancel).toEqual([]);

    // Reschedule t1, and add t5
    const next2 = new Map<string, TaskReminderState>([
      ["t1", { dueAt: FUTURE_2, active: true, recipients: ["u1"], title: "Task 1" }],
      ["t5", { dueAt: FUTURE_1, active: true, recipients: ["local"], title: "Task 5" }],
    ]);
    const d2 = diffReminders(next, next2, NOW);
    expect(d2.schedule).toHaveLength(2);
    expect(d2.cancel).toEqual([]);

    // Complete t1 and delete t5
    const next3 = new Map<string, TaskReminderState>([
      ["t1", { dueAt: FUTURE_2, active: false, recipients: ["u1"], title: "Task 1" }],
    ]);
    const d3 = diffReminders(next2, next3, NOW);
    expect(d3.schedule).toEqual([]);
    expect(d3.cancel).toEqual(["t1", "t5"]);
  });

  it("re-schedules when reopened or title/recipients change, and cancels when dueAt cleared", () => {
    const prev = new Map<string, TaskReminderState>([
      ["t1", { dueAt: FUTURE_1, active: true, recipients: ["u1"], title: "Old" }],
    ]);
    const nextTitle = new Map<string, TaskReminderState>([
      ["t1", { dueAt: FUTURE_1, active: true, recipients: ["u1"], title: "New" }],
    ]);
    expect(diffReminders(prev, nextTitle, NOW).schedule).toHaveLength(1);

    const nextCleared = new Map<string, TaskReminderState>([
      ["t1", { dueAt: null, active: true, recipients: ["u1"], title: "New" }],
    ]);
    expect(diffReminders(nextTitle, nextCleared, NOW).cancel).toEqual(["t1"]);

    const nextEmptyRecipients = new Map<string, TaskReminderState>([
      ["t1", { dueAt: FUTURE_1, active: true, recipients: [], title: "New" }],
    ]);
    expect(diffReminders(nextTitle, nextEmptyRecipients, NOW).cancel).toEqual(["t1"]);
  });
});

describe("buildReminderSnapshot", () => {
  const offs: (() => void)[] = [];
  beforeAll(() => {
    for (const def of [containerType, taskType]) {
      if (!getCardType(def.type)) offs.push(registerCardType(def as never));
    }
  });
  afterAll(() => {
    while (offs.length > 0) offs.pop()?.();
  });

  const STAMPS = {
    createdAt: "2026-06-01T00:00:00.000Z",
    createdBy: "local",
    updatedAt: "2026-06-01T00:00:00.000Z",
    updatedBy: "local",
  };

  function node(id: string, type: string, data: unknown, children: CardNode[] = []): CardNode {
    return { id, title: id, autoTitle: false, type, data, capabilities: {}, children, ...STAMPS };
  }

  function task(id: string, patch: Partial<TaskData>, children: CardNode[] = []): CardNode {
    return node(id, "season-task", { ...taskType.defaultData(), ...patch }, children);
  }

  // Due dates are in the future relative to any plausible test-run clock and to NOW.
  const DUE = "2099-01-01T09:00:00+02:00";
  const DUE_UTC = "2099-01-01T07:00:00.000Z";

  function tree(): CardNode {
    return node(ROOT_ID, "container", {}, [
      task("assigned", { dueAt: DUE, assigneeIds: ["u1", "u2"] }),
      task("unassigned", { dueAt: DUE }, [task("nested", { dueAt: DUE, assigneeIds: ["u3"] })]),
      task("done", { dueAt: DUE, status: "done", completedAt: "2026-06-14T00:00:00Z" }),
      task("cancelled", { dueAt: DUE, status: "cancelled" }),
      task("undated", {}),
      node("box", "container", {}, [task("inBox", { dueAt: DUE })]),
    ]);
  }

  it("uses the assignees as recipients when the task has any", () => {
    const snap = buildReminderSnapshot(tree(), ["u1", "u2", "u3"]);
    expect(snap.get("assigned")).toEqual({
      dueAt: DUE_UTC,
      active: true,
      recipients: ["u1", "u2"],
      title: "assigned",
    });
    expect(snap.get("nested")?.recipients).toEqual(["u3"]);
  });

  it("falls back to the single member for unassigned tasks (local-only: [\"local\"])", () => {
    const snap = buildReminderSnapshot(tree(), ["local"]);
    expect(snap.get("unassigned")?.recipients).toEqual(["local"]);
    expect(snap.get("inBox")?.recipients).toEqual(["local"]);
    // Assignees still win over the single member.
    expect(snap.get("assigned")?.recipients).toEqual(["u1", "u2"]);
  });

  it("gives unassigned tasks no recipients in a shared workspace (two or more members)", () => {
    const snap = buildReminderSnapshot(tree(), ["u1", "u2"]);
    expect(snap.get("unassigned")?.recipients).toEqual([]);
    expect(snap.get("inBox")?.recipients).toEqual([]);
    expect(snap.get("assigned")?.recipients).toEqual(["u1", "u2"]);
    expect(buildReminderSnapshot(tree(), []).get("unassigned")?.recipients).toEqual([]);
  });

  it("includes every season-task at any depth, marking done/cancelled inactive and keeping null dueAt", () => {
    const snap = buildReminderSnapshot(tree(), ["local"]);
    expect([...snap.keys()].sort()).toEqual(
      ["assigned", "cancelled", "done", "inBox", "nested", "unassigned", "undated"].sort(),
    );
    expect(snap.get("done")?.active).toBe(false);
    expect(snap.get("cancelled")?.active).toBe(false);
    expect(snap.get("undated")).toMatchObject({ dueAt: null, active: true });
  });

  it("schedules for the single member, then cancels once the workspace becomes shared", () => {
    const solo = buildReminderSnapshot(tree(), ["local"]);
    const first = diffReminders(new Map(), solo, NOW);
    expect(first.schedule.map((s) => s.cardId).sort()).toEqual(
      ["assigned", "inBox", "nested", "unassigned"].sort(),
    );
    expect(first.cancel).toEqual([]);

    const shared = buildReminderSnapshot(tree(), ["local", "u9"]);
    const second = diffReminders(solo, shared, NOW);
    expect(second.schedule).toEqual([]);
    expect([...second.cancel].sort()).toEqual(["inBox", "unassigned"]);
  });
});
