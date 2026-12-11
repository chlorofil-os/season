/**
 * Quick-add (SPECS FR-1.1, LLD §7.3): where `Alt+N` / the palette entry puts the task, which keys
 * trigger it, and the create → open → rename sequence against the headless registry.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandEntryCall, ROOT_ID, selectNode, selectParent, type CardNode } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { CYCLE_TYPE, LIST_TYPE, TASK_TYPE } from "../card-types";
import { isQuickAddKey, quickAddCommands, quickAddParent, quickAddTask, type KeyLike } from "../quickAdd";
import { resolveInboxId, seedSeasonWorkspace } from "../seed";
import { QUICK_ADD } from "../strings";
import { childTitled, cleanups, createTestRuntime, runCleanups, type TestRuntime } from "./testRuntime";

afterEach(runCleanups);

async function seeded(): Promise<{ rt: TestRuntime; tree: () => CardNode }> {
  const rt = createTestRuntime();
  await seedSeasonWorkspace(rt.registry);
  return { rt, tree: () => rt.store.getState().tree };
}

/** A mount over the test runtime; `focusCard` is a spy, as is `ui.card.beginRename` (shell-only). */
function stubMount(rt: TestRuntime): ChlorofilMount & { focusCard: ReturnType<typeof vi.fn> } {
  return {
    store: rt.store,
    commands: rt.registry,
    focusCard: vi.fn(),
    hold: () => ({ release() {} }),
    unmount() {},
  } as unknown as ChlorofilMount & { focusCard: ReturnType<typeof vi.fn> };
}

const KEY: KeyLike = {
  code: "KeyN",
  altKey: true,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
};

describe("quickAddParent", () => {
  it("keeps a list, a Season or a task on stage as the parent", async () => {
    const { tree } = await seeded();
    const season = childTitled(tree(), "Current Season");
    const personal = childTitled(season, "Personal");
    const task = childTitled(personal, "Set up personal routines");
    for (const node of [season, personal, task]) {
      expect([CYCLE_TYPE, LIST_TYPE, TASK_TYPE]).toContain(node.type);
      expect(quickAddParent(tree(), node.id)).toBe(node.id);
    }
  });

  it("falls back to the Inbox for the root, Focus, a saved view or an unknown id", async () => {
    const { tree } = await seeded();
    const inboxId = resolveInboxId(tree());
    for (const id of [
      ROOT_ID,
      childTitled(tree(), "Focus").id,
      childTitled(tree(), "High Priority").id,
      "no-such-card",
    ]) {
      expect(quickAddParent(tree(), id)).toBe(inboxId);
    }
  });

  it("falls back to the Inbox inside a closed (locked) Season", async () => {
    const { rt, tree } = await seeded();
    const season = childTitled(tree(), "Current Season");
    // Move its open tasks out so `close` is allowed, then close it.
    for (const list of ["Personal", "Work"]) {
      const l = childTitled(childTitled(tree(), "Current Season"), list);
      for (const t of l.children) {
        const res = await rt.registry.callTool(
          "card.season-task.complete",
          { cardId: t.id, completedAt: "2026-06-15T12:00:00.000Z" },
          "ui",
        );
        expect(res.isError).toBeFalsy();
      }
    }
    const closed = await rt.registry.callTool(
      "card.season-cycle.close",
      { cardId: season.id, openTaskCount: 0 },
      "ui",
    );
    expect(closed.isError).toBeFalsy();
    const personal = childTitled(childTitled(tree(), "Current Season"), "Personal");
    expect(quickAddParent(tree(), season.id)).toBe(resolveInboxId(tree()));
    expect(quickAddParent(tree(), personal.id)).toBe(resolveInboxId(tree()));
  });
});

describe("isQuickAddKey", () => {
  it("is Alt+N by physical key, so macOS Option+N (key '˜') counts", () => {
    expect(isQuickAddKey(KEY)).toBe(true);
  });

  it("ignores other keys, extra modifiers, auto-repeat and IME composition", () => {
    for (const change of [
      { code: "KeyM" },
      { altKey: false },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { repeat: true },
      { isComposing: true },
    ]) {
      expect(isQuickAddKey({ ...KEY, ...change })).toBe(false);
    }
  });
});

describe("quickAddTask", () => {
  it("creates a titled task under the card on stage, opens it and asks for a rename", async () => {
    const { rt, tree } = await seeded();
    const personal = childTitled(childTitled(tree(), "Current Season"), "Personal");
    const nav = await rt.registry.callTool("workspace.nav.focus", { cardId: personal.id }, "ui");
    expect(nav.isError).toBeFalsy();
    const focusId = rt.store.getState().ui.focusId;
    expect(focusId).toBe(personal.id);
    const mount = stubMount(rt);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    cleanups.push(() => vi.unstubAllGlobals());

    const id = await quickAddTask(mount);

    expect(id).toBeDefined();
    const node = selectNode(tree(), id!)!;
    expect(node.type).toBe(TASK_TYPE);
    expect(node.title).toBe(QUICK_ADD.newTaskTitle);
    expect(selectParent(tree(), id!)?.id).toBe(quickAddParent(tree(), focusId));
    expect(mount.focusCard).toHaveBeenCalledWith(id);
    expect(frames).toHaveLength(1); // the rename attempt waits for the next frame
  });
});

describe("quickAddCommands", () => {
  it("offers one palette entry that creates the task under the card it is shown for", async () => {
    const { rt, tree } = await seeded();
    const entries = quickAddCommands(stubMount(rt));
    expect(entries.toolbar).toBeUndefined();
    expect(entries.menu).toBeUndefined();
    expect(entries.palette).toHaveLength(1);
    const entry = entries.palette![0]!;
    expect(entry.label).toBe(QUICK_ADD.paletteLabel);

    const work = childTitled(childTitled(tree(), "Current Season"), "Work");
    const call = commandEntryCall({ id: work.id, type: work.type }, entry);
    const res = await rt.registry.callTool(call.tool, call.args, "ui");
    expect(res.isError).toBeFalsy();
    const titles = childTitled(childTitled(tree(), "Current Season"), "Work").children.map((c) => c.title);
    expect(titles).toContain(QUICK_ADD.newTaskTitle);
  });
});
