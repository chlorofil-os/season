/**
 * Moves a Season's open tasks to the Inbox when its view asks (SPECS FR-2.2, LLD §7). Closing a
 * Season with open tasks is refused; the refusal dialog offers Move to Inbox. A card's view cannot
 * move other cards (its `ctx` reaches only its own card), so the view sets `moveOpenToInbox` on the
 * Season's data, and this store subscriber makes the same `ui` move as the Season's "Move open
 * tasks to Inbox" command, then removes the request.
 */
import type { CardId, CardNode } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { openTasksToInboxArgs } from "../appCommands";
import { CYCLE_TYPE, type CycleData } from "../card-types/cycle";

/** The live Seasons whose data carries the request. Pure. */
export function requestedSeasons(tree: CardNode): CardNode[] {
  const found: CardNode[] = [];
  const walk = (node: CardNode) => {
    if (node.type === CYCLE_TYPE && (node.data as Partial<CycleData> | undefined)?.moveOpenToInbox === true) {
      found.push(node);
    }
    for (const child of node.children) walk(child);
  };
  walk(tree);
  return found;
}

/** Starts the subscriber once the mount has booted; returns the function that stops it. */
export function startInboxRequests(mount: ChlorofilMount): () => void {
  let stopped = false;
  let rafId = 0;
  let unsubscribe: (() => void) | undefined;
  /** Seasons with a request being handled, so a store change during the calls does not repeat it. */
  const busy = new Set<CardId>();

  const handle = async (seasonId: CardId) => {
    const { store, commands } = mount;
    if (!store || !commands) return;
    try {
      const args = openTasksToInboxArgs(store.getState().tree, seasonId);
      if (args.cardIds.length > 0) {
        await commands.callTool("workspace.card.move", args, "ui");
      }
      const node = store.getState().tree;
      const season = requestedSeasons(node).find((s) => s.id === seasonId);
      if (season) {
        const { moveOpenToInbox: _done, ...rest } = season.data as CycleData;
        await commands.callTool("workspace.card.setData", { cardId: seasonId, data: rest }, "ui");
      }
    } finally {
      busy.delete(seasonId);
    }
  };

  const check = () => {
    const { store } = mount;
    if (stopped || !store) return;
    for (const season of requestedSeasons(store.getState().tree)) {
      if (busy.has(season.id)) continue;
      busy.add(season.id);
      // Outside the store's notify pass: a tool call from a listener is refused.
      queueMicrotask(() => {
        if (stopped) busy.delete(season.id);
        else void handle(season.id);
      });
    }
  };

  const start = () => {
    if (stopped) return;
    const { store, commands } = mount;
    if (!store || !commands) {
      rafId = requestAnimationFrame(start);
      return;
    }
    unsubscribe = store.subscribe(check);
    check();
  };
  start();

  return () => {
    stopped = true;
    if (rafId !== 0) cancelAnimationFrame(rafId);
    unsubscribe?.();
  };
}
