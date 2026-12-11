/**
 * `queryAll` (LLD §5.1): every match of a card query, past the framework's page of 100 (500 at
 * most), and the three app-level readers that must not stop at one page.
 */
import { afterEach, describe, expect, it } from "vitest";
import { commandEntryCall, isRefusal, queryCards, ROOT_ID, type CardId, type JsonObject } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { cycleCommands } from "../../appCommands";
import { CYCLE_TYPE, LIST_TYPE, TASK_TYPE } from "../../card-types";
import { badgeCount } from "../../effects/badgeSync";
import { buildReminderSnapshot } from "../../effects/reminderSync";
import { createTestRuntime, runCleanups, type TestRuntime } from "../../__tests__/testRuntime";
import { queryAll } from "../queryAll";

afterEach(runCleanups);

const YESTERDAY = "2026-06-14T12:00:00.000Z";
const NOW = "2026-06-15T12:00:00.000Z";

async function create(rt: TestRuntime, parentId: CardId, type: string, title: string, data?: JsonObject): Promise<CardId> {
  const res = await rt.registry.callTool("workspace.card.create", { parentId, type, title, ...(data ? { data } : {}) }, "ui");
  if (res.isError) throw new Error(`create ${type} "${title}" refused`);
  return (res.structuredContent as { id: CardId }).id;
}

const task = (dueAt: string | null): JsonObject => ({
  status: "todo",
  priority: 3,
  dueAt,
  scheduledAt: null,
  effort: null,
  tags: [],
  assigneeIds: [],
  description: "",
  completedAt: null,
});

/** A Season holding one list with `count` open tasks due yesterday, and an Inbox. */
async function bigSeason(count: number) {
  const rt = createTestRuntime();
  await create(rt, ROOT_ID, LIST_TYPE, "Inbox", { description: "", defaultLayout: "list", inbox: true });
  const cycleId = await create(rt, ROOT_ID, CYCLE_TYPE, "Big Season");
  const listId = await create(rt, cycleId, LIST_TYPE, "Big list");
  for (let i = 0; i < count; i += 1) await create(rt, listId, TASK_TYPE, `Task ${i + 1}`, task(YESTERDAY));
  return { rt, cycleId, tree: () => rt.store.getState().tree };
}

describe("queryAll", () => {
  it("returns every match where one query page stops at 100", async () => {
    const { tree } = await bigSeason(620);
    const page = queryCards(tree(), ROOT_ID, { types: [TASK_TYPE] });
    expect(isRefusal(page) ? -1 : page.items.length).toBe(100);

    const all = queryAll(tree(), ROOT_ID, { types: [TASK_TYPE] });
    expect(all).toHaveLength(620);
    expect(new Set(all.map((card) => card.meta.id)).size).toBe(620);
    expect(all[0]?.summary.facts?.["season.status"]).toBe("todo");
  });

  it("keeps the filters and the scope of the query", async () => {
    const { tree, cycleId, rt } = await bigSeason(120);
    const inbox = queryAll(tree(), ROOT_ID, { types: [LIST_TYPE], where: [{ fact: "season.inbox", op: "eq", value: true }] });
    expect(inbox.map((card) => card.meta.title)).toEqual(["Inbox"]);
    const inboxId = inbox[0]?.meta.id ?? "";
    await create(rt, inboxId, TASK_TYPE, "Outside the Season", task(null));
    expect(queryAll(tree(), cycleId, { types: [TASK_TYPE] })).toHaveLength(120);
    expect(queryAll(tree(), ROOT_ID, { types: [TASK_TYPE] })).toHaveLength(121);
    expect(queryAll(tree(), ROOT_ID, { types: [TASK_TYPE], where: [{ fact: "season.status", op: "eq", value: "done" }] })).toEqual([]);
  });

  it("is empty for a refused query", () => {
    const rt = createTestRuntime();
    expect(queryAll(rt.store.getState().tree, "no-such-card", { types: [TASK_TYPE] })).toEqual([]);
  });
});

describe("readers of every task", () => {
  it("the reminder snapshot covers every task", async () => {
    const { tree } = await bigSeason(150);
    expect(buildReminderSnapshot(tree(), ["local"]).size).toBe(150);
  });

  it("the badge counts every overdue task", async () => {
    const { tree } = await bigSeason(150);
    expect(badgeCount(tree(), NOW)).toBe(150);
  });

  it("Move open tasks to Inbox moves every open task of the Season", async () => {
    const { rt, cycleId } = await bigSeason(150);
    const mount = { store: rt.store, commands: rt.registry } as unknown as ChlorofilMount;
    const entry = cycleCommands(mount).menu?.[0];
    const call = entry && commandEntryCall({ id: cycleId, type: CYCLE_TYPE }, entry);
    expect((call?.args as { cardIds: string[] }).cardIds).toHaveLength(150);
  });
});
