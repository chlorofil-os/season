/**
 * Quick-add (SPECS FR-1.1, LLD §7.3): `Alt+N` anywhere, or the palette entry "Quick-add task",
 * creates a task and opens it with its title in edit mode.
 *
 * The task goes into the card on stage when that card holds tasks (a list, a Season or a task) and
 * is neither locked nor in a bin; otherwise into the Inbox (`resolveInboxId`). ChloroFilOS has no
 * key binding for app commands, so the key is a document listener here; every change still goes
 * through the command registry as `ui` (`workspace.card.create`), so it is validated, audited and
 * undoable.
 */
import {
  registerCommands,
  selectInBin,
  selectLocked,
  selectNode,
  type AppCommands,
  type CardId,
  type CardNode,
  type CommandEntry,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { CYCLE_TYPE } from "./card-types/cycle";
import { LIST_TYPE } from "./card-types/list";
import { TASK_TYPE } from "./card-types/task";
import { resolveInboxId } from "./seed";
import { QUICK_ADD } from "./strings";

/** Card types a quick-added task may go into directly. */
const TASK_HOLDERS: ReadonlySet<string> = new Set([LIST_TYPE, CYCLE_TYPE, TASK_TYPE]);

/** How many frames to wait for the new task's title to render before giving up on the rename. */
const RENAME_FRAMES = 30;

/** Where a quick-added task goes when `focusId` is on stage: that card if it holds tasks, else the Inbox. */
export function quickAddParent(tree: CardNode, focusId: CardId): CardId {
  const node = selectNode(tree, focusId);
  if (
    node &&
    TASK_HOLDERS.has(node.type) &&
    !selectLocked(tree, focusId) &&
    !selectInBin(tree, focusId)
  ) {
    return focusId;
  }
  return resolveInboxId(tree);
}

/** The subset of a keyboard event `isQuickAddKey` reads. */
export interface KeyLike {
  readonly code: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
}

/**
 * `Alt+N` and nothing else. Matched on the physical key (`code`), since on macOS Option+N yields
 * `key` "˜", not "n".
 */
export function isQuickAddKey(e: KeyLike): boolean {
  return (
    e.code === "KeyN" &&
    e.altKey &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey &&
    !e.repeat &&
    !e.isComposing
  );
}

/** Whether keys typed at `target` belong to a text field (quick-add leaves those alone). */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Creates the task under the card on stage (or the Inbox), opens it and starts the title rename.
 * `target: "inbox"` (the desktop's global shortcut, DESKTOP.md §3.1) always uses the Inbox.
 */
export async function quickAddTask(
  mount: ChlorofilMount,
  target: "focused" | "inbox" = "focused",
): Promise<CardId | undefined> {
  const { store, commands } = mount;
  if (!store || !commands) return undefined;
  const state = store.getState();
  const parentId =
    target === "inbox" ? resolveInboxId(state.tree) : quickAddParent(state.tree, state.ui.focusId);
  const res = await commands.callTool(
    "workspace.card.create",
    { parentId, type: TASK_TYPE, title: QUICK_ADD.newTaskTitle },
    "ui",
  );
  if (res.isError) {
    await commands.callTool("ui.notify", { level: "error", text: QUICK_ADD.refused }, "ui");
    return undefined;
  }
  const id = (res.structuredContent as { readonly id?: string } | undefined)?.id;
  if (!id) return undefined;
  mount.focusCard(id);
  beginRenameWhenShown(mount, id);
  return id;
}

/** Puts the new task's title into edit mode once its full view has rendered it. */
function beginRenameWhenShown(mount: ChlorofilMount, cardId: CardId): void {
  let frames = 0;
  const attempt = () => {
    const commands = mount.commands;
    if (!commands) return;
    void commands.callTool("ui.card.beginRename", { cardId }, "ui").then((r) => {
      if (r.isError && ++frames < RENAME_FRAMES) requestAnimationFrame(attempt);
    });
  };
  requestAnimationFrame(attempt);
}

/** The palette entry: the same create for the card the palette was opened on. */
export function quickAddCommands(mount: ChlorofilMount): AppCommands {
  const entry: CommandEntry = {
    label: QUICK_ADD.paletteLabel,
    icon: { name: "plus" },
    tool: {
      name: "workspace.card.create",
      args: (cardId: CardId) => {
        const tree = mount.store?.getState().tree;
        return {
          parentId: tree ? quickAddParent(tree, cardId) : cardId,
          type: TASK_TYPE,
          title: QUICK_ADD.newTaskTitle,
        };
      },
    },
  };
  return { palette: [entry] };
}

/** Registers the palette entry and the `Alt+N` listener; returns the function that removes both. */
export function startQuickAdd(mount: ChlorofilMount, doc: Document = document): () => void {
  const unregister = registerCommands(quickAddCommands(mount));
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !isQuickAddKey(e) || isEditable(e.target)) return;
    e.preventDefault();
    void quickAddTask(mount);
  };
  doc.addEventListener("keydown", onKeyDown);
  return () => {
    doc.removeEventListener("keydown", onKeyDown);
    unregister();
  };
}
