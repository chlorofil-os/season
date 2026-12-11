/** Hint shown on a card that a closed Season locks (the only `locked` type in Season is `season-cycle`). */
export const LOCKED_HINT = "Locked — Season closed";

/** The part of a view context the lock check needs (thumbnails have no `readOnly`). */
export interface LockableContext {
  readonly meta: { readonly locked: boolean };
  readonly readOnly?: boolean;
}

export interface EditLock {
  /**
   * `ctx.meta.locked`: the card's own type locks it, or a `lockSubtree` ancestor does (a closed
   * Season, `season-cycle` `locked: phase === "completed"`). Temporary, so controls stay visible
   * and are disabled with `hint` as the reason.
   */
  readonly locked: boolean;
  /** Viewer role (`ctx.readOnly`, L4 backend only): permanent, so views hide edit-only controls. */
  readonly readOnly: boolean;
  /** Either of the above: editing controls are disabled. */
  readonly disabled: boolean;
  /** Reason for a disabled control (`title`), `undefined` when not locked. */
  readonly hint: string | undefined;
}

/**
 * Whether a view may offer edits. ChloroFilOS reports locks on `ctx.meta.locked` (spec 01-model §5,
 * `selectLocked`), recomputed on every state change, so a view needs no ancestor query. `readOnly`
 * stays false without an L4 backend and says nothing about locks.
 */
export function editLock(ctx: LockableContext): EditLock {
  const locked = ctx.meta.locked === true;
  const readOnly = ctx.readOnly === true;
  return {
    locked,
    readOnly,
    disabled: locked || readOnly,
    hint: locked ? LOCKED_HINT : undefined,
  };
}
