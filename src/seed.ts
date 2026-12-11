import {
  ASSISTANT_TYPE,
  isRefusal,
  liveChildren,
  queryCards,
  ROOT_ID,
  TEMPLATES_TYPE,
  TRASH_TYPE,
  type CardId,
  type CardNode,
  type CommandRegistry,
  type JsonObject,
  type WorkspaceState,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { CHECKITEM_TYPE } from "./card-types/checkitem";
import { CYCLE_TYPE } from "./card-types/cycle";
import { FOCUS_TYPE } from "./card-types/focus";
import { FOCUS_SECTION_KINDS, FOCUS_SECTION_TYPE, focusSectionTitle } from "./card-types/focusSection";
import { LIST_TYPE } from "./card-types/list";
import { ME_TYPE } from "./card-types/me";
import { ME_TEXT } from "./strings";
import { TASK_TYPE } from "./card-types/task";
import { localIsoWithOffset } from "./localIso";

function formatLocalDay(date: Date): string {
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addLocalDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function endOfLocalDayIso(date: Date): string {
  return localIsoWithOffset(new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59, 999));
}

async function createCard(
  registry: CommandRegistry,
  args: {
    readonly parentId: CardId;
    readonly type: string;
    readonly title: string;
    readonly data?: JsonObject;
  },
): Promise<CardId> {
  const res = await registry.callTool("workspace.card.create", args, "ui");
  if (res.isError) {
    throw new Error(`Seed failed creating ${args.type} "${args.title}"`);
  }
  const id = (res.structuredContent as { readonly id?: string } | undefined)?.id;
  if (!id) {
    throw new Error(`Seed missing created id for ${args.type} "${args.title}"`);
  }
  return id;
}

export function resolveInboxId(tree: CardNode): CardId {
  const inboxRes = queryCards(tree, ROOT_ID, {
    types: [LIST_TYPE],
    where: [{ fact: "season.inbox", op: "eq", value: true }],
    limit: 1,
  });
  if (!isRefusal(inboxRes) && inboxRes.items.length > 0 && inboxRes.items[0]) {
    return inboxRes.items[0].meta.id;
  }

  const anyListRes = queryCards(tree, ROOT_ID, {
    types: [LIST_TYPE],
    limit: 1,
  });
  if (!isRefusal(anyListRes) && anyListRes.items.length > 0 && anyListRes.items[0]) {
    return anyListRes.items[0].meta.id;
  }

  return ROOT_ID;
}

/** The root card's title; the framework's fresh root is "ChloroFilOS Workspace". */
export const ROOT_TITLE = "Season";

export async function seedSeasonWorkspace(
  registry: CommandRegistry,
  options: { readonly me?: boolean } = {},
): Promise<void> {
  // The framework has no root-title mount option for a single workspace, so the seed renames the
  // fresh root. The seed runs headless without an audit log, so undo cannot revert it.
  const renamed = await registry.callTool(
    "workspace.card.rename",
    { cardId: ROOT_ID, title: ROOT_TITLE },
    "ui",
  );
  if (renamed.isError) {
    throw new Error(`Seed failed renaming the root to "${ROOT_TITLE}"`);
  }

  const now = new Date();
  const today = formatLocalDay(now);
  const endDate = formatLocalDay(addLocalDays(now, 90));
  const todayDueIso = endOfLocalDayIso(now);

  // 1. Focus and its sections (LLD §6.2)
  const focusId = await createCard(registry, {
    parentId: ROOT_ID,
    type: FOCUS_TYPE,
    title: "Focus",
    data: { showCompletedToday: false, horizonDays: 7 },
  });
  for (const kind of FOCUS_SECTION_KINDS) {
    await createCard(registry, {
      parentId: focusId,
      type: FOCUS_SECTION_TYPE,
      title: focusSectionTitle(kind, 7),
      data: { kind, showCompletedToday: false, horizonDays: 7 },
    });
  }

  // 2. Inbox
  const inboxId = await createCard(registry, {
    parentId: ROOT_ID,
    type: LIST_TYPE,
    title: "Inbox",
    data: { description: "Quick capture", defaultLayout: "list", inbox: true },
  });

  await createCard(registry, {
    parentId: inboxId,
    type: TASK_TYPE,
    title: "Try the quick-add shortcut",
  });
  await createCard(registry, {
    parentId: inboxId,
    type: TASK_TYPE,
    title: "Zoom into a task",
  });
  await createCard(registry, {
    parentId: inboxId,
    type: TASK_TYPE,
    title: "Plan your Season",
    data: {
      status: "todo",
      priority: 3,
      dueAt: todayDueIso,
      scheduledAt: null,
      effort: null,
      tags: [],
      assigneeIds: [],
      description: "",
      completedAt: null,
    },
  });

  // 3. Current Season
  const cycleId = await createCard(registry, {
    parentId: ROOT_ID,
    type: CYCLE_TYPE,
    title: "Current Season",
    data: {
      phase: "active",
      startDate: today,
      endDate,
      goal: "",
      defaultLayout: "grid",
    },
  });

  const personalId = await createCard(registry, {
    parentId: cycleId,
    type: LIST_TYPE,
    title: "Personal",
    data: { description: "", defaultLayout: "list" },
  });
  await createCard(registry, {
    parentId: personalId,
    type: TASK_TYPE,
    title: "Set up personal routines",
  });

  const workId = await createCard(registry, {
    parentId: cycleId,
    type: LIST_TYPE,
    title: "Work",
    data: { description: "", defaultLayout: "board" },
  });
  await createCard(registry, {
    parentId: workId,
    type: TASK_TYPE,
    title: "Define top Season milestone",
    data: {
      status: "todo",
      priority: 2,
      dueAt: null,
      scheduledAt: null,
      effort: null,
      tags: [],
      assigneeIds: [],
      description: "",
      completedAt: null,
    },
  });

  // 4. Saved views, directly under the root: a `query` card reads inside its parent (the built-in
  // type's `readScope: "parent"`), so only there do they see every task. In a folder of their own
  // they would search that folder and match nothing.
  await createCard(registry, {
    parentId: ROOT_ID,
    type: "query",
    title: "High Priority",
    data: {
      types: [TASK_TYPE],
      where: [
        { fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] },
        { fact: "season.priority", op: "lte", value: 2 },
      ],
      sort: [{ fact: "season.priority", dir: "asc" }],
      layout: "list",
    },
  });

  await createCard(registry, {
    parentId: ROOT_ID,
    type: "query",
    title: "Completed",
    data: {
      types: [TASK_TYPE],
      where: [{ fact: "season.status", op: "eq", value: "done" }],
      sort: [{ fact: "season.completedAt", dir: "desc" }],
      layout: "list",
    },
  });

  // 5. Templates
  const templatesId = await createCard(registry, {
    parentId: ROOT_ID,
    type: TEMPLATES_TYPE,
    title: "Templates",
    data: {},
  });

  const weeklyReviewId = await createCard(registry, {
    parentId: templatesId,
    type: TASK_TYPE,
    title: "Weekly Review",
  });
  for (const item of ["Clear Inbox", "Review overdue tasks", "Plan next week's priorities"]) {
    await createCard(registry, {
      parentId: weeklyReviewId,
      type: CHECKITEM_TYPE,
      title: item,
    });
  }

  const featureTaskId = await createCard(registry, {
    parentId: templatesId,
    type: TASK_TYPE,
    title: "Feature Task",
  });
  for (const step of ["Spec", "Implement", "Test", "Ship"]) {
    await createCard(registry, {
      parentId: featureTaskId,
      type: TASK_TYPE,
      title: step,
    });
  }

  // 6. Assistant
  await createCard(registry, {
    parentId: ROOT_ID,
    type: ASSISTANT_TYPE,
    title: "Assistant",
  });

  // 7. Trash
  await createCard(registry, {
    parentId: ROOT_ID,
    type: TRASH_TYPE,
    title: "Trash",
  });

  // 8. Me, in a backend workspace only (local and desktop have no account, LLD §7.4)
  if (options.me) await createMeCard(registry);
}

/** The Me card at the end of the root (LLD §7.4). */
function createMeCard(registry: CommandRegistry): Promise<CardId> {
  return createCard(registry, { parentId: ROOT_ID, type: ME_TYPE, title: ME_TEXT.title });
}

/** Whether any card in `node`'s subtree, trash included, is a Me card. */
function hasMeCard(node: CardNode): boolean {
  return node.type === ME_TYPE || node.children.some(hasMeCard);
}

/**
 * Whether a backend workspace should get the starter seed now: the root has no live card, the
 * workspace is reported saved with nothing pending, and the caller's role on the root is known and
 * allows writes. Pure.
 *
 * - The role comes with the sync status, which only the mount's save loop writes to the store
 *   (`WorkspaceState.sync`). The store exists before that loop is attached, and the loop saves
 *   only changes made after it; a seed before it would stay on this device. A known role therefore
 *   also means the loop is attached. (A status without roles cannot show that: the store keeps no
 *   trace of a plain "saved".) Season's backend always has sharing (L4), so the roles do arrive.
 * - Until the root's role has arrived it reads as view-only, and the seed's first write is refused.
 * - A status other than `saved` (syncing, offline, error, conflict): the server's cards may not
 *   all be here, so an empty root does not mean an empty workspace.
 */
export function shouldSeed(state: WorkspaceState): boolean {
  return readyToWrite(state) && liveChildren(state.tree).length === 0;
}

/** Saved with nothing pending, and the caller's role on the root allows writes. Pure. */
function readyToWrite(state: WorkspaceState): boolean {
  const sync = state.sync;
  const role = sync?.access?.roles[ROOT_ID];
  return sync?.state === "saved" && sync.pending === 0 && (role === "owner" || role === "editor");
}

/**
 * Whether a backend workspace that already has cards lacks its Me card (LLD §7.4): workspaces seeded
 * before the Me card existed. A Me card in the trash counts, so one the user deleted stays deleted
 * until they empty the trash. Pure.
 */
export function needsMeCard(state: WorkspaceState): boolean {
  return readyToWrite(state) && liveChildren(state.tree).length > 0 && !hasMeCard(state.tree);
}

/** The shell's stage `<h1>` id (`STAGE_HEADING_ID`, which `@chlorofil-os/react` does not export). */
const STAGE_HEADING_ID = "chlorofil-stage-title";

/**
 * Keyboard focus to the stage heading, as the shell's `focusStageHeading` does, when nothing has
 * focus. The seed creates its cards as `ui`, and the shell reveals a `ui` add made while focus is
 * lost by starting the new card's rename (spec 05-shell §4.2); after the sign-in reload nothing has
 * focus, so the first seeded card (Focus) was left in edit mode and `Alt+N` was ignored (LLD §7.1).
 */
function focusStageHeadingIfLost(): void {
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active && active !== document.body) return;
  document.getElementById(STAGE_HEADING_ID)?.focus({ preventScroll: true });
}

/**
 * Prepares a backend workspace once, when it is first saved with the caller allowed to write (LLD
 * §7.1, §7.4): an empty root gets the starter seed, Me card included; a root that already has cards
 * gets a Me card if it has none. One decision, so the seed and the Me card never race. Returns the
 * function that stops waiting.
 */
export function seedIfEmpty(mount: ChlorofilMount): () => void {
  let cancelled = false;
  let rafId = 0;
  let unsubscribe: (() => void) | undefined;

  /** Outside the store's notify pass (a tool call from a listener is refused), and re-checked. */
  const prepareNextFrame = () => {
    rafId = requestAnimationFrame(() => {
      const { store, commands } = mount;
      if (cancelled || !store || !commands) return;
      const state = store.getState();
      if (shouldSeed(state)) {
        focusStageHeadingIfLost();
        void seedSeasonWorkspace(commands, { me: true });
      } else if (needsMeCard(state)) {
        focusStageHeadingIfLost();
        void createMeCard(commands);
      } else if (!readyToWrite(state)) watch();
    });
  };

  const watch = () => {
    const { store } = mount;
    if (cancelled || !store) return;
    if (readyToWrite(store.getState())) {
      prepareNextFrame();
      return;
    }
    unsubscribe = store.subscribe((state) => {
      if (!readyToWrite(state)) return;
      unsubscribe?.();
      unsubscribe = undefined;
      prepareNextFrame();
    });
  };

  const waitForBoot = () => {
    if (cancelled) return;
    if (!mount.store || !mount.commands) {
      rafId = requestAnimationFrame(waitForBoot);
      return;
    }
    watch();
  };

  rafId = requestAnimationFrame(waitForBoot);
  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
    unsubscribe?.();
  };
}
