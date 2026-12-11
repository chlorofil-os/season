/**
 * `startReminderSync` with a backend (BACKEND.md §4.4, LLD §6.4): it schedules a reminder through
 * `workspace.notify` for the signed-in user, whose id the boot passes in.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROOT_ID, type CommandRegistry } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { LIST_TYPE, TASK_TYPE } from "../../card-types";
import { cleanups, createTestRuntime, runCleanups } from "../../__tests__/testRuntime";
import {
  createReminderMemory,
  remindersFromScheduled,
  startReminderSync,
  type ReminderMemory,
  type TaskReminderState,
} from "../reminderSync";

afterEach(runCleanups);

const USER = "6364d769-1638-4f46-937b-1a01186b8666";

/** A booted mount over the test runtime whose backend tools are recorded, not sent. */
async function backendMount(dueAt: string, notifyFails: (attempt: number) => boolean = () => false) {
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 1) as unknown as number);
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  cleanups.push(() => vi.unstubAllGlobals());

  const rt = createTestRuntime();
  const list = await rt.registry.callTool(
    "workspace.card.create",
    { parentId: ROOT_ID, type: LIST_TYPE, title: "Inbox" },
    "ui",
  );
  const listId = (list.structuredContent as { id: string }).id;
  const task = await rt.registry.callTool(
    "workspace.card.create",
    {
      parentId: listId,
      type: TASK_TYPE,
      title: "Pay rent",
      data: taskData(dueAt),
    },
    "ui",
  );
  expect(task.isError).toBeFalsy();
  const taskId = (task.structuredContent as { id: string }).id;

  const notified: { name: string; args: Record<string, unknown> }[] = [];
  const commands = {
    callTool: vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === "workspace.people.list") return { structuredContent: { items: [{ id: USER }] } };
      notified.push({ name, args });
      return notifyFails(notified.length) ? { isError: true, content: [] } : { structuredContent: null };
    }),
  } as unknown as CommandRegistry;
  const mount = { store: rt.store, commands } as unknown as ChlorofilMount;
  /** Any store change, as the sync status makes when a push completes. */
  const storeChanges = () =>
    rt.store.dispatch({
      type: "setSyncStatus",
      status: { state: "saved", pending: 0, conflicts: [], lastSyncedAt: new Date().toISOString() },
    });
  return { rt, mount, notified, taskId, storeChanges };
}

function taskData(dueAt: string) {
  return {
    status: "todo",
    priority: 3,
    dueAt,
    scheduledAt: null,
    effort: null,
    tags: [],
    assigneeIds: [],
    description: "",
    completedAt: null,
  };
}

describe("startReminderSync with a backend", () => {
  it("schedules a due-date reminder for the signed-in user", async () => {
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const { mount, notified, taskId } = await backendMount(dueAt);

    cleanups.push(startReminderSync(mount, { hasBackend: true, currentUserId: USER }));

    await vi.waitFor(() => expect(notified).toHaveLength(1));
    expect(notified[0]).toEqual({
      name: "workspace.notify",
      args: {
        recipients: { principals: [USER] },
        kind: "reminder",
        level: "info",
        text: "Due: Pay rent",
        cardId: taskId,
        deliverAt: dueAt,
        key: `due:${taskId}`,
      },
    });
  });

  it("waits until this device's changes have reached the server", async () => {
    // A task created with a due date: its card is still in the push, so the server would answer
    // "card not found". Nothing is sent until the push completes.
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const { mount, notified, taskId, storeChanges } = await backendMount(dueAt);
    mount.store!.dispatch({
      type: "setSyncStatus",
      status: { state: "syncing", pending: 1, conflicts: [], lastSyncedAt: new Date().toISOString() },
    });

    cleanups.push(startReminderSync(mount, { hasBackend: true, currentUserId: USER }));
    await new Promise((r) => setTimeout(r, 40));
    expect(notified).toHaveLength(0);

    storeChanges();
    await vi.waitFor(() => expect(notified).toHaveLength(1));
    expect(notified[0]?.args).toMatchObject({ cardId: taskId, key: `due:${taskId}` });
  });

  it("holds a task created after it started until a push has completed", async () => {
    // The seed and quick-add create a task, and the save loop pushes it a moment later; until then
    // the sync status still reads saved with nothing pending, and the server has no such card.
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const { rt, mount, notified, storeChanges } = await backendMount(dueAt);
    cleanups.push(startReminderSync(mount, { hasBackend: true, currentUserId: USER }));
    await vi.waitFor(() => expect(notified).toHaveLength(1)); // the task that was there at start

    // The last sync before the task is created (the test runtime's clock reads 2026-06-15T12:00Z).
    rt.store.dispatch({
      type: "setSyncStatus",
      status: { state: "saved", pending: 0, conflicts: [], lastSyncedAt: "2026-06-15T11:00:00.000Z" },
    });
    const inbox = rt.store.getState().tree.children.find((c) => c.title === "Inbox")!;
    const res = await rt.registry.callTool(
      "workspace.card.create",
      { parentId: inbox.id, type: TASK_TYPE, title: "Water plants", data: taskData(dueAt) },
      "ui",
    );
    const created = (res.structuredContent as { id: string }).id;
    await new Promise((r) => setTimeout(r, 40));
    expect(notified.map((n) => n.args["cardId"])).not.toContain(created);

    storeChanges(); // the push completed
    await vi.waitFor(() => expect(notified.map((n) => n.args["cardId"])).toContain(created));
  });

  it("does not wait on changes stuck behind a sync error or conflict", async () => {
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    for (const state of ["error", "conflict"] as const) {
      const { mount, notified } = await backendMount(dueAt);
      mount.store!.dispatch({
        type: "setSyncStatus",
        status: { state, pending: 2, conflicts: [], lastSyncedAt: new Date().toISOString() },
      });
      const stop = startReminderSync(mount, { hasBackend: true, currentUserId: USER });
      await vi.waitFor(() => expect(notified).toHaveLength(1));
      stop();
      runCleanups();
    }
  });

  it("schedules again after a refusal, on the next change of the store", async () => {
    // A task created with a due date is scheduled before its card has reached the server, which
    // answers "card not found"; the push that follows changes the sync status.
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const { mount, notified, taskId, storeChanges } = await backendMount(dueAt, (n) => n === 1);

    cleanups.push(startReminderSync(mount, { hasBackend: true, currentUserId: USER }));
    await vi.waitFor(() => expect(notified).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(notified).toHaveLength(1);

    storeChanges();
    await vi.waitFor(() => expect(notified).toHaveLength(2));
    expect(notified[1]?.args).toMatchObject({ cardId: taskId, key: `due:${taskId}` });

    // It went through: later changes schedule nothing more.
    storeChanges();
    await new Promise((r) => setTimeout(r, 40));
    expect(notified).toHaveLength(2);
  });

  it("gives up on a reminder the server keeps refusing after three tries", async () => {
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const { mount, notified, storeChanges } = await backendMount(dueAt, () => true);

    cleanups.push(startReminderSync(mount, { hasBackend: true, currentUserId: USER }));
    for (let i = 0; i < 6; i += 1) {
      await new Promise((r) => setTimeout(r, 20));
      storeChanges();
    }
    await new Promise((r) => setTimeout(r, 40));
    expect(notified).toHaveLength(3);
  });

  it("schedules nothing for a user the reminder is not addressed to", async () => {
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const { mount, notified } = await backendMount(dueAt);

    cleanups.push(startReminderSync(mount, { hasBackend: true, currentUserId: "someone-else" }));

    await new Promise((r) => setTimeout(r, 60));
    expect(notified).toEqual([]);
  });

  describe("what this device already scheduled", () => {
    /** A memory held in a variable, as `createReminderMemory` holds it in localStorage. */
    function memoryOf(initial: [string, TaskReminderState][] = []) {
      let stored = new Map(initial);
      const memory: ReminderMemory = {
        load: () => new Map(stored),
        save: (scheduled) => {
          stored = new Map(scheduled);
        },
      };
      return { memory, stored: () => stored };
    }
    const options = (memory: ReminderMemory) => ({ hasBackend: true, currentUserId: USER, memory });

    it("is remembered after a schedule, and not sent again by the next boot", async () => {
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const { mount, notified, taskId } = await backendMount(dueAt);
      const { memory, stored } = memoryOf();

      const stop = startReminderSync(mount, options(memory));
      cleanups.push(stop);
      await vi.waitFor(() => expect(stored().get(taskId)).toMatchObject({ dueAt, title: "Pay rent" }));
      expect(notified).toHaveLength(1);
      stop();

      // The next page load: same task, same memory.
      cleanups.push(startReminderSync(mount, options(memory)));
      await new Promise((r) => setTimeout(r, 60));
      expect(notified).toHaveLength(1);
    });

    it("is sent again when the task's due time is not the remembered one", async () => {
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const { mount, notified, taskId } = await backendMount(dueAt);
      const earlier = new Date(Date.now() + 3_600_000).toISOString();
      const { memory } = memoryOf([[taskId, { dueAt: earlier, active: true, recipients: [USER], title: "Pay rent" }]]);

      cleanups.push(startReminderSync(mount, options(memory)));
      await vi.waitFor(() => expect(notified).toHaveLength(1));
      expect(notified[0]?.args).toMatchObject({ deliverAt: dueAt });
    });

    it("is cancelled and forgotten when the remembered task is gone", async () => {
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const { mount, notified } = await backendMount(dueAt, () => false);
      const { memory, stored } = memoryOf([
        ["gone-card", { dueAt, active: true, recipients: [USER], title: "Old" }],
      ]);

      cleanups.push(startReminderSync(mount, options(memory)));
      await vi.waitFor(() =>
        expect(notified.map((n) => [n.name, n.args["key"]])).toContainEqual(["workspace.notify.cancel", "due:gone-card"]),
      );
      await vi.waitFor(() => expect(stored().has("gone-card")).toBe(false));
    });

    it("keeps its entries in a storage key, and reads anything else as empty", () => {
      const items = new Map<string, string>();
      const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
      const memory = createReminderMemory(storage, "season:reminders:ws:user");
      expect(memory.load().size).toBe(0);

      const state: TaskReminderState = { dueAt: "2026-06-16T12:00:00.000Z", active: true, recipients: ["u1"], title: "Pay rent" };
      memory.save(new Map([["card-1", state]]));
      expect([...createReminderMemory(storage, "season:reminders:ws:user").load()]).toEqual([["card-1", state]]);
      expect(createReminderMemory(storage, "season:reminders:other:user").load().size).toBe(0);

      items.set("season:reminders:ws:user", "{not json");
      expect(memory.load().size).toBe(0);
      items.set("season:reminders:ws:user", JSON.stringify({ v: 1, items: { a: ["x"], b: 3 } }));
      expect(memory.load().size).toBe(0);
    });

    it("does not fail when the storage refuses the write", () => {
      const storage = {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      };
      const memory = createReminderMemory(storage, "k");
      expect(() => memory.save(new Map())).not.toThrow();
    });
  });

  describe("what the server already holds (GET …/notifications/scheduled)", () => {
    function memoryOf(initial: [string, TaskReminderState][] = []) {
      let stored = new Map(initial);
      const memory: ReminderMemory = {
        load: () => new Map(stored),
        save: (scheduled) => {
          stored = new Map(scheduled);
        },
      };
      return { memory, stored: () => stored };
    }
    const reminder = (dueAt: string): TaskReminderState => ({ dueAt, active: true, recipients: [USER], title: "Pay rent" });

    it("a new browser sends nothing the server holds, and remembers it", async () => {
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const { mount, notified, taskId } = await backendMount(dueAt);
      const { memory, stored } = memoryOf();

      cleanups.push(
        startReminderSync(mount, {
          hasBackend: true,
          currentUserId: USER,
          memory,
          held: async () => new Map([[taskId, reminder(dueAt)]]),
        }),
      );
      await vi.waitFor(() => expect(stored().get(taskId)).toMatchObject({ dueAt }));
      await new Promise((r) => setTimeout(r, 60));
      expect(notified).toHaveLength(0);
    });

    it("wins over this device's memory: a reminder the server no longer holds is sent again", async () => {
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const { mount, notified, taskId } = await backendMount(dueAt);
      const { memory } = memoryOf([[taskId, reminder(dueAt)]]);

      cleanups.push(
        startReminderSync(mount, { hasBackend: true, currentUserId: USER, memory, held: async () => new Map() }),
      );
      await vi.waitFor(() => expect(notified).toHaveLength(1));
      expect(notified[0]?.args).toMatchObject({ key: `due:${taskId}`, deliverAt: dueAt });
    });

    it("falls back to this device's memory when the list fails", async () => {
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const { mount, notified, taskId } = await backendMount(dueAt);
      const { memory } = memoryOf([[taskId, reminder(dueAt)]]);

      cleanups.push(
        startReminderSync(mount, {
          hasBackend: true,
          currentUserId: USER,
          memory,
          held: () => Promise.reject(new Error("GET 503")),
        }),
      );
      await new Promise((r) => setTimeout(r, 60));
      expect(notified).toHaveLength(0);
    });

    it("reads due-date reminders from the list items, and skips anything else", () => {
      const items = [
        { key: "due:card-1", cardId: "card-1", deliverAt: "2026-06-16T12:00:00.000Z", text: "Due: Pay rent", recipients: { principals: [USER] } },
        { key: "other:card-2", cardId: "card-2", deliverAt: "2026-06-16T12:00:00.000Z", text: "Due: X", recipients: { principals: [USER] } },
        { key: "due:card-3", cardId: "card-3", deliverAt: "2026-06-16T12:00:00.000Z", text: "Due: Y", recipients: { workspace: true } },
        { key: "due:card-4", deliverAt: 5, text: "Due: Z", recipients: { principals: [] } },
        null,
      ];
      expect([...remindersFromScheduled(items)]).toEqual([
        ["card-1", { dueAt: "2026-06-16T12:00:00.000Z", title: "Pay rent", recipients: [USER], active: true }],
      ]);
    });
  });
});
