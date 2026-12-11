import {
  actionToolName,
  selectParent,
  type AppCommands,
  type CardId,
  type CardNode,
  type CommandEntry,
  type Summary,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { CYCLE_TYPE, type CycleData } from "./card-types/cycle";
import { TASK_TYPE } from "./card-types/task";
import { localIsoWithOffset } from "./localIso";
import { TASK_COMMAND_TEXT } from "./strings";
import { queryAll } from "./functions/queryAll";
import { resolveInboxId } from "./seed";

function openTaskCountFromFacts(summary: Summary): number {
  const total = summary.facts?.["season.totalCount"];
  const done = summary.facts?.["season.doneCount"];
  const t = typeof total === "number" ? total : 0;
  const d = typeof done === "number" ? done : 0;
  return Math.max(0, t - d);
}

/**
 * The `workspace.card.move` arguments that move a Season's open tasks to the Inbox: every open task
 * in it (not one query page of 100, src/functions/queryAll.ts), outermost only, since a subtask
 * moves with its parent.
 */
export function openTasksToInboxArgs(tree: CardNode, cycleId: CardId): { cardIds: CardId[]; newParentId: CardId } {
  const open = queryAll(tree, cycleId, {
    types: [TASK_TYPE],
    where: [{ fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] }],
  });
  const matchedIds = new Set(open.map((item) => item.meta.id));
  const outermost = open
    .filter((item) => {
      const parentId = selectParent(tree, item.meta.id)?.id;
      return !parentId || !matchedIds.has(parentId);
    })
    .map((item) => item.meta.id);
  return { cardIds: outermost, newParentId: resolveInboxId(tree) };
}

export function cycleCommands(mount: ChlorofilMount): AppCommands {
  const moveOpenToInbox: CommandEntry = {
    label: "Move open tasks to Inbox",
    icon: { name: "inbox" },
    when: (data, summary) => {
      const cycle = data as CycleData | undefined;
      return (
        cycle?.phase !== "completed" && openTaskCountFromFacts(summary) > 0
      );
    },
    tool: {
      name: "workspace.card.move",
      args: (cycleId: CardId) => {
        const store = mount.store;
        return store ? openTasksToInboxArgs(store.getState().tree, cycleId) : { cardIds: [], newParentId: "root" };
      },
    },
  };

  return {
    types: [CYCLE_TYPE],
    toolbar: [moveOpenToInbox],
    menu: [moveOpenToInbox],
    palette: [moveOpenToInbox],
  };
}

/** Whether `data` is a task that is done or cancelled. */
function isClosedTask(data: unknown): boolean {
  const status = (data as { readonly status?: unknown } | undefined)?.status;
  return status === "done" || status === "cancelled";
}

/**
 * Mark done and Reopen in a task's card menu and the palette (SPECS FR-2.3, LLD §7). A ChloroFilOS
 * list row draws a checkbox only for a leaf type, and a task has subtasks, so its row's menu is where
 * it is ticked. Card actions take their timestamps as arguments, so Mark done reads the clock here
 * (`now`, for tests). The shell computes an entry's arguments when it draws the menu or palette, so
 * `completedAt` is the moment that opened, not the click.
 */
export function taskCommands(now: () => Date = () => new Date()): AppCommands {
  const complete: CommandEntry = {
    label: TASK_COMMAND_TEXT.complete,
    icon: { name: "circle-check" },
    when: (data) => !isClosedTask(data),
    tool: {
      name: actionToolName(TASK_TYPE, "complete"),
      args: (cardId: CardId) => ({ cardId, completedAt: localIsoWithOffset(now()) }),
    },
  };
  const reopen: CommandEntry = {
    label: TASK_COMMAND_TEXT.reopen,
    icon: { name: "rotate-ccw" },
    when: (data) => isClosedTask(data),
    action: "reopen",
  };
  return { types: [TASK_TYPE], menu: [complete, reopen], palette: [complete, reopen] };
}
