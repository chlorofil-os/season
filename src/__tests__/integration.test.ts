import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ASSISTANT_TYPE,
  commandEntryCall,
  isRefusal,
  liveChildren,
  queryCards,
  ROOT_ID,
  selectNode,
  selectParent,
  TEMPLATES_TYPE,
  TRASH_TYPE,
  type CardNode,
  type CardQuery,
  type JsonObject,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { cycleCommands } from "../appCommands";
import { CYCLE_TYPE, FOCUS_TYPE, LIST_TYPE, TASK_TYPE } from "../card-types";
import { resolveInboxId, seedSeasonWorkspace } from "../seed";
import { childTitled, cleanups, createTestRuntime, queryFromRoot, runCleanups } from "./testRuntime";

afterEach(runCleanups);

/** Fakes only `Date` at `instant` (timers stay real) until cleanup. */
function freezeClock(instant: Date): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  cleanups.push(() => vi.useRealTimers());
}

const fnRef = (name: string, args: JsonObject = {}) =>
  ({ fn: `season.${name}`, args }) as unknown as string;

/**
 * The seeded Focus's "Today" group as FocusFull builds it with `showCompletedToday: false`:
 * tasks scheduled or due today (local), excluding done and cancelled ones. Titles, sorted.
 */
function focusTodayTitles(tree: CardNode): string[] {
  const between = (fact: string): CardQuery => ({
    types: [TASK_TYPE],
    where: [
      { fact, op: "gte", value: fnRef("todayStart") },
      { fact, op: "lte", value: fnRef("todayEnd") },
    ],
  });
  const seen = new Map<string, { title: string; status: unknown }>();
  for (const item of [
    ...queryFromRoot(tree, between("season.scheduledAt")),
    ...queryFromRoot(tree, between("season.dueAt")),
  ]) {
    seen.set(item.meta.id, { title: item.meta.title, status: item.summary.facts?.["season.status"] });
  }
  return [...seen.values()]
    .filter((i) => i.status !== "done" && i.status !== "cancelled")
    .map((i) => i.title)
    .sort();
}

/** Tasks completed today (Focus's completed-today query). */
function completedTodayTitles(tree: CardNode): string[] {
  return queryFromRoot(tree, {
    types: [TASK_TYPE],
    where: [
      { fact: "season.completedAt", op: "gte", value: fnRef("todayStart") },
      { fact: "season.completedAt", op: "lte", value: fnRef("todayEnd") },
    ],
  })
    .map((i) => i.meta.title)
    .sort();
}

/** The Inbox's rollup facts, read the way views read them (Summary.facts via a query). */
function inboxFacts(tree: CardNode): Record<string, unknown> {
  const [inbox] = queryFromRoot(tree, {
    types: [LIST_TYPE],
    where: [{ fact: "season.inbox", op: "eq", value: true }],
  });
  if (!inbox) throw new Error("Inbox not found by season.inbox");
  return { ...inbox.summary.facts };
}

describe("Season runtime integration", () => {
  it("registers all card types, tools, functions, and seeds the starter workspace", async () => {
    const rt = createTestRuntime();

    await seedSeasonWorkspace(rt.registry);

    const tree = rt.store.getState().tree;
    const top = liveChildren(tree);
    expect(top.map((c) => c.title)).toEqual([
      "Focus",
      "Inbox",
      "Current Season",
      "High Priority",
      "Completed",
      "Templates",
      "Assistant",
      "Trash",
    ]);
    expect(top.map((c) => c.type)).toEqual([
      FOCUS_TYPE,
      LIST_TYPE,
      CYCLE_TYPE,
      "query",
      "query",
      TEMPLATES_TYPE,
      ASSISTANT_TYPE,
      TRASH_TYPE,
    ]);

    const inboxId = resolveInboxId(tree);
    const inboxNode = top.find((c) => c.id === inboxId);
    expect(inboxNode?.title).toBe("Inbox");
    expect((inboxNode?.data as { inbox?: boolean }).inbox).toBe(true);

    // Templates are excluded from queryCards
    const allTasks = queryCards(tree, ROOT_ID, { types: [TASK_TYPE] });
    expect(isRefusal(allTasks)).toBe(false);
    if (!isRefusal(allTasks)) {
      const titles = allTasks.items.map((i) => i.meta.title);
      expect(titles).toContain("Try the quick-add shortcut");
      expect(titles).toContain("Plan your Season");
      expect(titles).toContain("Define top Season milestone");
      expect(titles).not.toContain("Weekly Review");
      expect(titles).not.toContain("Feature Task");
    }

    // Focus date functions work in queryCards
    const todayRes = queryCards(tree, ROOT_ID, {
      types: [TASK_TYPE],
      where: [
        { fact: "season.dueAt", op: "gte", value: { fn: "season.todayStart", args: {} } as never },
        { fact: "season.dueAt", op: "lte", value: { fn: "season.todayEnd", args: {} } as never },
      ],
    });
    expect(isRefusal(todayRes)).toBe(false);
    if (!isRefusal(todayRes)) {
      expect(todayRes.items.map((i) => i.meta.title)).toContain("Plan your Season");
    }
  });

  it("supports clearing a date, cycle close refusal, Move open tasks to Inbox, lockSubtree, and reopen", async () => {
    const rt = createTestRuntime();

    await seedSeasonWorkspace(rt.registry);

    const mount = {
      store: rt.store,
      commands: rt.registry,
      focusCard: () => {},
      hold: () => () => {},
      unmount: () => {},
    } as unknown as ChlorofilMount;

    const cmds = cycleCommands(mount);
    const moveEntry = cmds.toolbar![0]!;

    const treeBefore = rt.store.getState().tree;
    const cycleNode = liveChildren(treeBefore).find((c) => c.type === CYCLE_TYPE)!;
    const inboxId = resolveInboxId(treeBefore);

    // Clear a task date via tool call; reschedule no longer takes null
    const tasksRes = queryCards(treeBefore, ROOT_ID, { types: [TASK_TYPE] });
    if (isRefusal(tasksRes)) throw new Error("Expected queryCards to succeed");
    const planTask = tasksRes.items.find((i) => i.meta.title === "Plan your Season")!;
    const reschedRes = await rt.registry.callTool(
      "card.season-task.clearDates",
      { cardId: planTask.meta.id, fields: ["dueAt"] },
      "ui",
    );
    expect(reschedRes.isError).toBeFalsy();
    const nullRes = await rt.registry.callTool(
      "card.season-task.reschedule",
      { cardId: planTask.meta.id, dueAt: null },
      "ui",
    );
    expect(nullRes.isError).toBe(true);

    // Closing cycle with open tasks fails
    const closeFail = await rt.registry.callTool(
      "card.season-cycle.close",
      { cardId: cycleNode.id, openTaskCount: 2 },
      "ui",
    );
    expect(closeFail.isError).toBe(true);

    // Run "Move open tasks to Inbox"
    const call = commandEntryCall({ id: cycleNode.id, type: cycleNode.type }, moveEntry);
    const moveRes = await rt.registry.callTool(call.tool, call.args, "ui");
    expect(moveRes.isError).toBeFalsy();

    const treeAfterMove = rt.store.getState().tree;
    const inboxAfter = liveChildren(treeAfterMove).find((c) => c.id === inboxId)!;
    expect(liveChildren(inboxAfter).map((c) => c.title)).toEqual(
      expect.arrayContaining(["Set up personal routines", "Define top Season milestone"]),
    );

    // Now closing cycle with 0 open tasks succeeds
    const closeOk = await rt.registry.callTool(
      "card.season-cycle.close",
      { cardId: cycleNode.id, openTaskCount: 0 },
      "ui",
    );
    expect(closeOk.isError).toBeFalsy();

    // Subtree is locked: creating a task inside a list of the closed cycle is refused
    const cycleAfterClose = liveChildren(rt.store.getState().tree).find(
      (c) => c.id === cycleNode.id,
    )!;
    const personalList = liveChildren(cycleAfterClose).find((c) => c.title === "Personal")!;
    const createLocked = await rt.registry.callTool(
      "workspace.card.create",
      { parentId: personalList.id, type: TASK_TYPE, title: "Should fail" },
      "ui",
    );
    expect(createLocked.isError).toBe(true);

    // Reopen (whileLocked: true) unlocks the cycle and subtree
    const reopenOk = await rt.registry.callTool(
      "card.season-cycle.reopen",
      { cardId: cycleNode.id },
      "ui",
    );
    expect(reopenOk.isError).toBeFalsy();

    const createUnlocked = await rt.registry.callTool(
      "workspace.card.create",
      { parentId: personalList.id, type: TASK_TYPE, title: "Now succeeds" },
      "ui",
    );
    expect(createUnlocked.isError).toBeFalsy();
  });

  it("completes an Inbox task, updates the Inbox rollup and Focus today, and workspace.undo reopens it", async () => {
    freezeClock(new Date(2026, 5, 15, 12, 0)); // local noon, far from a day boundary
    const rt = createTestRuntime();
    await seedSeasonWorkspace(rt.registry);

    const tree0 = rt.store.getState().tree;
    const inboxId = resolveInboxId(tree0);
    expect(inboxFacts(tree0)).toMatchObject({ "season.totalCount": 3, "season.doneCount": 0 });

    // Create a task in the Inbox, due at local end of today
    const dueAt = new Date(2026, 5, 15, 23, 59, 59, 999).toISOString();
    const created = await rt.registry.callTool(
      "workspace.card.create",
      {
        parentId: inboxId,
        type: TASK_TYPE,
        title: "Send the report",
        data: {
          status: "todo",
          priority: 3,
          dueAt,
          scheduledAt: null,
          effort: null,
          tags: [],
          assigneeIds: [],
          description: "",
          completedAt: null,
        },
      },
      "ui",
    );
    expect(created.isError).toBeFalsy();
    const taskId = (created.structuredContent as { id: string }).id;

    const tree1 = rt.store.getState().tree;
    expect(inboxFacts(tree1)).toMatchObject({ "season.totalCount": 4, "season.doneCount": 0 });
    expect(focusTodayTitles(tree1)).toEqual(["Plan your Season", "Send the report"]);
    expect(completedTodayTitles(tree1)).toEqual([]);

    // Complete it (every caller passes the current time)
    const completedAt = new Date().toISOString();
    const done = await rt.registry.callTool(
      "card.season-task.complete",
      { cardId: taskId, completedAt },
      "ui",
    );
    expect(done.isError).toBeFalsy();

    const tree2 = rt.store.getState().tree;
    expect(selectNode(tree2, taskId)?.data).toMatchObject({ status: "done", completedAt });
    expect(inboxFacts(tree2)).toMatchObject({ "season.totalCount": 4, "season.doneCount": 1 });
    expect(focusTodayTitles(tree2)).toEqual(["Plan your Season"]);
    expect(completedTodayTitles(tree2)).toEqual(["Send the report"]);
    // The seeded "Completed" saved view now lists it. A saved view reads inside its parent
    // (the built-in `query` type's `readScope: "parent"`), so it is evaluated from there, as the
    // shell does, not from the root.
    const savedCompleted = childTitled(tree2, "Completed");
    const scope = selectParent(tree2, savedCompleted.id)?.id ?? "";
    const matches = queryCards(tree2, scope, savedCompleted.data as CardQuery, savedCompleted.id);
    expect(isRefusal(matches) ? matches : matches.items.map((i) => i.meta.title)).toEqual([
      "Send the report",
    ]);

    // Undo (Ctrl/Cmd+Z) reverses the newest audited change: the completion
    const undo = await rt.registry.callTool("workspace.undo", {}, "ui");
    expect(undo.isError).toBeFalsy();
    expect((undo.structuredContent as { undid: { tool: string } }).undid.tool).toBe(
      "card.season-task.complete",
    );

    const tree3 = rt.store.getState().tree;
    expect(selectNode(tree3, taskId)?.title).toBe("Send the report");
    expect(selectNode(tree3, taskId)?.data).toMatchObject({ status: "todo", completedAt: null });
    expect(inboxFacts(tree3)).toMatchObject({ "season.totalCount": 4, "season.doneCount": 0 });
    expect(focusTodayTitles(tree3)).toEqual(["Plan your Season", "Send the report"]);
    expect(completedTodayTitles(tree3)).toEqual([]);
  });
});
