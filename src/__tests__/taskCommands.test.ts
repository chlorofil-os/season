/**
 * Complete and Reopen in a task's card menu (SPECS FR-2.3, LLD §7): a list row has no checkbox, so
 * its menu ticks the task. Against the headless registry.
 */
import { afterEach, describe, expect, it } from "vitest";
import { commandEntryCall, ROOT_ID, selectNode, type CommandEntry } from "@chlorofil-os/core";
import { taskCommands } from "../appCommands";
import { TASK_TYPE, type TaskData } from "../card-types/task";
import { TASK_COMMAND_TEXT } from "../strings";
import { createTestRuntime, runCleanups, type TestRuntime } from "./testRuntime";

afterEach(runCleanups);

const CLICKED_AT = new Date("2026-06-15T09:30:00.000Z");

/** The card a menu entry's `when` is asked about (its third argument since ChloroFilOS 0.3). */
const CARD = { id: "task", type: TASK_TYPE };

async function createTask(rt: TestRuntime): Promise<string> {
  const res = await rt.registry.callTool(
    "workspace.card.create",
    { parentId: ROOT_ID, type: TASK_TYPE, title: "Pay rent" },
    "ui",
  );
  expect(res.isError).toBeFalsy();
  return (res.structuredContent as { id: string }).id;
}

function taskOf(rt: TestRuntime, id: string) {
  const node = selectNode(rt.store.getState().tree, id);
  if (!node) throw new Error(`no card ${id}`);
  return node;
}

function entryNamed(label: string): CommandEntry {
  const entry = taskCommands(() => CLICKED_AT).menu?.find((e) => e.label === label);
  if (!entry) throw new Error(`no menu entry ${label}`);
  return entry;
}

async function run(rt: TestRuntime, id: string, entry: CommandEntry) {
  const { tool, args } = commandEntryCall({ id, type: TASK_TYPE }, entry);
  return rt.registry.callTool(tool, args, "ui");
}

describe("task menu entries", () => {
  it("are for tasks, in the menu and the palette", () => {
    const commands = taskCommands();
    expect(commands.types).toEqual([TASK_TYPE]);
    expect(commands.menu?.map((e) => e.label)).toEqual([TASK_COMMAND_TEXT.complete, TASK_COMMAND_TEXT.reopen]);
    expect(commands.palette).toEqual(commands.menu);
  });

  it("Complete marks an open task done at the time of the click, then offers Reopen instead", async () => {
    const rt = createTestRuntime();
    const id = await createTask(rt);
    const complete = entryNamed(TASK_COMMAND_TEXT.complete);
    const reopen = entryNamed(TASK_COMMAND_TEXT.reopen);
    const open = taskOf(rt, id).data as TaskData;
    expect(complete.when?.(open, {}, CARD)).toBe(true);
    expect(reopen.when?.(open, {}, CARD)).toBe(false);

    const res = await run(rt, id, complete);
    expect(res.isError).toBeFalsy();
    const done = taskOf(rt, id).data as TaskData;
    expect(done.status).toBe("done");
    expect(Date.parse(done.completedAt ?? "")).toBe(CLICKED_AT.getTime());
    expect(complete.when?.(done, {}, CARD)).toBe(false);
    expect(reopen.when?.(done, {}, CARD)).toBe(true);

    expect((await run(rt, id, reopen)).isError).toBeFalsy();
    expect(taskOf(rt, id).data).toMatchObject({ status: "todo", completedAt: null });
  });

  it("Reopen is offered for a cancelled task, Complete is not", () => {
    const cancelled = { status: "cancelled" };
    expect(entryNamed(TASK_COMMAND_TEXT.complete).when?.(cancelled, {}, CARD)).toBe(false);
    expect(entryNamed(TASK_COMMAND_TEXT.reopen).when?.(cancelled, {}, CARD)).toBe(true);
  });
});
