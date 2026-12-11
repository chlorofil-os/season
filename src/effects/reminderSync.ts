import {
  ROOT_ID,
  type CardId,
  type CardNode,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { TASK_TYPE } from "../card-types/task";
import { queryAll } from "../functions/queryAll";

export interface TaskReminderState {
  readonly dueAt: string | null;
  readonly active: boolean;
  readonly recipients: readonly string[];
  readonly title: string;
}

export interface ScheduledReminder {
  readonly cardId: CardId;
  readonly dueAt: string;
  readonly title: string;
  readonly recipients: readonly string[];
}

export interface ReminderDiff {
  readonly schedule: readonly ScheduledReminder[];
  readonly cancel: readonly CardId[];
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function isSchedulable(state: TaskReminderState, nowMs: number): state is TaskReminderState & { readonly dueAt: string } {
  return (
    state.active &&
    state.dueAt !== null &&
    Date.parse(state.dueAt) > nowMs &&
    state.recipients.length > 0
  );
}

export function buildReminderSnapshot(
  tree: CardNode,
  members: readonly string[],
): Map<CardId, TaskReminderState> {
  const snapshot = new Map<CardId, TaskReminderState>();
  // Every task, not one query page of 100 (src/functions/queryAll.ts).
  for (const item of queryAll(tree, ROOT_ID, { types: [TASK_TYPE] })) {
    const facts = item.summary.facts ?? {};
    const status = facts["season.status"];
    const active = status !== "done" && status !== "cancelled";
    const rawDue = facts["season.dueAt"];
    const dueAt = typeof rawDue === "string" ? rawDue : null;
    const rawAssignees = facts["season.assigneeIds"];
    const assigneeIds = Array.isArray(rawAssignees)
      ? rawAssignees.filter((id): id is string => typeof id === "string" && id.length > 0)
      : [];

    const recipients: readonly string[] =
      assigneeIds.length > 0
        ? assigneeIds
        : members.length === 1 && members[0]
          ? [members[0]]
          : [];

    snapshot.set(item.meta.id, {
      dueAt,
      active,
      recipients,
      title: item.meta.title,
    });
  }

  return snapshot;
}

export function diffReminders(
  prev: ReadonlyMap<CardId, TaskReminderState>,
  next: ReadonlyMap<CardId, TaskReminderState>,
  now: string,
): ReminderDiff {
  const nowMs = Date.parse(now);
  const schedule: ScheduledReminder[] = [];
  const cancel: CardId[] = [];

  for (const [cardId, prevState] of prev) {
    const wasScheduled = isSchedulable(prevState, nowMs);
    if (!wasScheduled) continue;

    const nextState = next.get(cardId);
    if (!nextState || !isSchedulable(nextState, nowMs)) {
      cancel.push(cardId);
    }
  }

  for (const [cardId, nextState] of next) {
    if (!isSchedulable(nextState, nowMs)) continue;

    const prevState = prev.get(cardId);
    const wasScheduled = prevState !== undefined && isSchedulable(prevState, nowMs);

    if (
      !wasScheduled ||
      prevState.dueAt !== nextState.dueAt ||
      prevState.title !== nextState.title ||
      !sameStringArray(prevState.recipients, nextState.recipients)
    ) {
      schedule.push({
        cardId,
        dueAt: nextState.dueAt,
        title: nextState.title,
        recipients: nextState.recipients,
      });
    }
  }

  return { schedule, cancel };
}

/**
 * The member ids in a `workspace.people.list` result (`structuredContent`), which is
 * `{ items: [{ id, name }] }`; entries without a non-empty string id are skipped. Anything else
 * (null, a refusal payload, the wrong shape) gives no members.
 */
export function membersFrom(structuredContent: unknown): string[] {
  if (!structuredContent || typeof structuredContent !== "object") return [];
  const items = (structuredContent as { readonly items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const ids: string[] = [];
  for (const item of items) {
    const id = item && typeof item === "object" ? (item as { readonly id?: unknown }).id : undefined;
    if (typeof id === "string" && id.length > 0) ids.push(id);
  }
  return ids;
}

/**
 * The reminders this device knows the backend holds, kept between page loads so that a boot sends
 * only what changed instead of every reminder again. Per workspace and user; another device has
 * its own and sends each reminder once (the backend replaces a reminder posted under its key).
 */
export interface ReminderMemory {
  load(): Map<CardId, TaskReminderState>;
  save(scheduled: ReadonlyMap<CardId, TaskReminderState>): void;
}

/**
 * A `ReminderMemory` in one storage key (`localStorage`): `{ v: 1, items: { [cardId]: [dueAt,
 * title, recipients] } }`. Anything unreadable loads as empty, and a refused write is dropped:
 * the cost is only that the next boot sends those reminders again.
 */
export function createReminderMemory(
  storage: Pick<Storage, "getItem" | "setItem">,
  key: string,
): ReminderMemory {
  return {
    load() {
      const scheduled = new Map<CardId, TaskReminderState>();
      try {
        const parsed: unknown = JSON.parse(storage.getItem(key) ?? "null");
        const items = (parsed as { readonly v?: unknown; readonly items?: unknown } | null)?.items;
        if ((parsed as { readonly v?: unknown } | null)?.v !== 1 || !items || typeof items !== "object") {
          return scheduled;
        }
        for (const [cardId, entry] of Object.entries(items)) {
          if (!Array.isArray(entry)) continue;
          const [dueAt, title, recipients] = entry as unknown[];
          if (typeof dueAt !== "string" || typeof title !== "string" || !Array.isArray(recipients)) continue;
          if (!recipients.every((id): id is string => typeof id === "string")) continue;
          scheduled.set(cardId, { dueAt, title, recipients, active: true });
        }
      } catch {
        scheduled.clear();
      }
      return scheduled;
    },
    save(scheduled) {
      const items: Record<string, [string | null, string, readonly string[]]> = {};
      for (const [cardId, state] of scheduled) items[cardId] = [state.dueAt, state.title, state.recipients];
      try {
        storage.setItem(key, JSON.stringify({ v: 1, items }));
      } catch {
        // Storage full or unavailable: nothing remembered.
      }
    },
  };
}

/**
 * The due-date reminders in the items of `GET /workspaces/{ws}/notifications/scheduled`
 * (BACKEND.md §4.4): those under a `due:<cardId>` key with a string `deliverAt`, a `Due: <title>`
 * text and principal recipients, as the effect sends them. Anything else is skipped.
 */
export function remindersFromScheduled(items: readonly unknown[]): Map<CardId, TaskReminderState> {
  const held = new Map<CardId, TaskReminderState>();
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const { key, deliverAt, text, recipients } = item as Record<string, unknown>;
    if (typeof key !== "string" || !key.startsWith("due:") || key.length === 4) continue;
    if (typeof deliverAt !== "string" || typeof text !== "string" || !text.startsWith("Due: ")) continue;
    const principals = (recipients as { readonly principals?: unknown } | null)?.principals;
    if (!Array.isArray(principals) || !principals.every((id): id is string => typeof id === "string")) continue;
    held.set(key.slice(4), { dueAt: deliverAt, title: text.slice(5), recipients: principals, active: true });
  }
  return held;
}

/** How long the memory waits for more acknowledgements before it is written. */
const MEMORY_SAVE_MS = 200;

/** Each card's `createdAt` in `tree`, by id. Pure. */
function createdAtOf(tree: CardNode): Map<CardId, string> {
  const out = new Map<CardId, string>();
  const walk = (node: CardNode) => {
    out.set(node.id, node.createdAt);
    for (const child of node.children) walk(child);
  };
  walk(tree);
  return out;
}

/** How often one reminder is sent to the backend before it is given up until the next boot. */
const SCHEDULE_TRIES = 3;

export function startReminderSync(
  mount: ChlorofilMount,
  options: {
    readonly hasBackend?: boolean;
    /** The signed-in user's id (`GET /me`), from the boot; reminders go only to their own user. */
    readonly currentUserId?: string;
    /** With a backend: what this device already scheduled (absent: every boot sends them all). */
    readonly memory?: ReminderMemory;
    /**
     * With a backend: the reminders the server holds (`remindersFromScheduled`). When it resolves
     * it replaces `memory` as what is already scheduled, so a new browser sends only what the
     * server lacks; when it fails, `memory` stands.
     */
    readonly held?: () => Promise<ReadonlyMap<CardId, TaskReminderState>>;
  } = {},
): () => void {
  let cancelled = false;
  let rafId = 0;
  let unsubStore: (() => void) | undefined;
  /** The reminders the backend acknowledged, as scheduled; written to `options.memory`. */
  const confirmed = (options.hasBackend ? options.memory?.load() : undefined) ?? new Map<CardId, TaskReminderState>();
  let prev = new Map(confirmed);
  /** Schedule calls made for a card since its last success. */
  const attempts = new Map<CardId, number>();
  /** Backend calls run one after another, so a boot with many reminders is not one burst. */
  let queue: Promise<unknown> = Promise.resolve();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const remember = () => {
    if (!options.memory || saveTimer !== undefined) return;
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      options.memory?.save(confirmed);
    }, MEMORY_SAVE_MS);
  };

  const init = async () => {
    if (cancelled) return;
    const { store, commands } = mount;
    if (!store || !commands) {
      rafId = requestAnimationFrame(() => void init());
      return;
    }

    const currentUserId = options.currentUserId ?? "local";
    let members: readonly string[] = ["local"];

    if (options.hasBackend) {
      try {
        const peopleRes = await commands.callTool("workspace.people.list", {}, "ui");
        if (!peopleRes.isError) {
          const ids = membersFrom(peopleRes.structuredContent);
          if (ids.length > 0) members = ids;
        }
      } catch {
        // Fallback to local
      }
    }

    if (options.hasBackend && options.held) {
      try {
        const held = await options.held();
        confirmed.clear();
        for (const [cardId, state] of held) confirmed.set(cardId, state);
        prev = new Map(confirmed);
        remember();
      } catch {
        // The list failed: what this device remembers stands.
      }
    }

    if (cancelled) return;

    const syncNow = () => {
      const state = store.getState();
      const sync = state.sync;
      // Changes held by a sync error or conflict may never go, so those states do not wait (a
      // refusal is retried); offline waits, as every send would fail.
      const held = sync !== undefined && (sync.state === "error" || sync.state === "conflict");
      if (options.hasBackend && sync !== undefined && sync.pending > 0 && !held) return;
      // A card created after the last completed sync is not on the server yet (the save loop
      // pushes a moment after a change, and until then the status reads saved with nothing
      // pending), so its reminder waits for the status that reports the push.
      const all = buildReminderSnapshot(state.tree, members);
      const syncedMs = sync?.lastSyncedAt === undefined ? NaN : Date.parse(sync.lastSyncedAt);
      let next = all;
      if (options.hasBackend && !held && !Number.isNaN(syncedMs)) {
        const created = createdAtOf(state.tree);
        next = new Map();
        for (const [cardId, reminder] of all) {
          const createdMs = Date.parse(created.get(cardId) ?? "");
          if (prev.has(cardId) || !(createdMs > syncedMs)) next.set(cardId, reminder);
        }
      }
      const diff = diffReminders(prev, next, new Date().toISOString());
      prev = next;

      if (diff.schedule.length === 0 && diff.cancel.length === 0) return;

      queueMicrotask(() => {
        if (cancelled) return;
        if (options.hasBackend) {
          for (const item of diff.schedule) {
            if (!item.recipients.includes(currentUserId)) continue;
            const tries = (attempts.get(item.cardId) ?? 0) + 1;
            attempts.set(item.cardId, tries);
            queue = queue
              .then(() =>
                cancelled
                  ? false
                  : commands
                      .callTool(
                        "workspace.notify",
                        {
                          recipients: { principals: [...item.recipients] },
                          kind: "reminder",
                          level: "info",
                          text: `Due: ${item.title}`,
                          cardId: item.cardId,
                          deliverAt: item.dueAt,
                          key: `due:${item.cardId}`,
                        },
                        "ui",
                      )
                      .then((res) => !res.isError),
              )
              .catch(() => false)
              .then((scheduled) => {
                if (cancelled) return;
                if (scheduled) {
                  attempts.delete(item.cardId);
                  confirmed.set(item.cardId, {
                    dueAt: item.dueAt,
                    title: item.title,
                    recipients: item.recipients,
                    active: true,
                  });
                  remember();
                }
                // Refused (e.g. "card not found" when another device's change is still on its
                // way) or failed: forget it, so the next change of the store schedules it again,
                // up to SCHEDULE_TRIES times.
                else if (tries < SCHEDULE_TRIES) prev.delete(item.cardId);
              });
          }
          for (const cardId of diff.cancel) {
            if (confirmed.delete(cardId)) remember();
            queue = queue
              .then(() =>
                cancelled ? undefined : commands.callTool("workspace.notify.cancel", { key: `due:${cardId}` }, "ui"),
              )
              .catch(() => {});
          }
        } else if (window.seasonDesktop) {
          for (const item of diff.schedule) {
            void window.seasonDesktop.reminders.schedule({
              cardId: item.cardId,
              dueAt: item.dueAt,
              title: item.title,
            });
          }
          for (const cardId of diff.cancel) {
            void window.seasonDesktop.reminders.cancel(cardId);
          }
        }
      });
    };

    syncNow();
    unsubStore = store.subscribe(syncNow);
  };

  rafId = requestAnimationFrame(() => void init());

  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
    unsubStore?.();
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      options.memory?.save(confirmed);
    }
  };
}
