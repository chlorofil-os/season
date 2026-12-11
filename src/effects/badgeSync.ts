/**
 * Desktop tray badge (DESKTOP.md §3.2): the number of open tasks Focus shows under Overdue and
 * Today, sent to the main process on change. Re-counts on every store change and at local midnight.
 */
import { ROOT_ID, type CardNode } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { OVERDUE_QUERY, TODAY_DUE_QUERY, TODAY_SCHEDULED_QUERY } from "../functions/focusQueries";
import { queryAll } from "../functions/queryAll";

const ACTIVE = new Set(["todo", "in_progress", "blocked"]);

/** Open tasks that are overdue or due / scheduled today, each counted once. Pure over `tree`. */
export function badgeCount(tree: CardNode, now?: string): number {
  const ids = new Set<string>();
  const run = now ? { now } : undefined;
  for (const query of [OVERDUE_QUERY, TODAY_SCHEDULED_QUERY, TODAY_DUE_QUERY]) {
    // Every match, not one query page of 100 (src/functions/queryAll.ts).
    for (const item of queryAll(tree, ROOT_ID, query, run)) {
      if (ACTIVE.has(String(item.summary.facts?.["season.status"]))) ids.add(item.meta.id);
    }
  }
  return ids.size;
}

/** Milliseconds until the next local midnight (plus a second). */
function untilMidnight(): number {
  const next = new Date();
  next.setHours(24, 0, 1, 0);
  return next.getTime() - Date.now();
}

export function startBadgeSync(mount: ChlorofilMount, setBadgeCount: (count: number) => void): () => void {
  let last = -1;
  let unsub: (() => void) | undefined;
  let rafId = 0;
  let timer = 0;
  const update = () => {
    const tree = mount.store?.getState().tree;
    if (!tree) return;
    const count = badgeCount(tree);
    if (count !== last) {
      last = count;
      setBadgeCount(count);
    }
  };
  const midnight = () => {
    update();
    timer = window.setTimeout(midnight, untilMidnight());
  };
  const init = () => {
    const store = mount.store;
    if (!store) {
      rafId = requestAnimationFrame(init);
      return;
    }
    unsub = store.subscribe(update);
    update();
    timer = window.setTimeout(midnight, untilMidnight());
  };
  init();
  return () => {
    cancelAnimationFrame(rafId);
    window.clearTimeout(timer);
    unsub?.();
  };
}
