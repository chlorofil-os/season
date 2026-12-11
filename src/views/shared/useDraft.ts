import { useEffect, useRef, useState } from "react";

/**
 * A draft taken while the input reported `validity.badInput` (a half-typed date or number, whose
 * `value` is `""`), so commit can tell it from a deliberate clear.
 */
export const BAD_INPUT = "\u0000bad";

export interface Draft {
  /** What the field shows: the user's edit while one is open, else the stored value. */
  readonly value: string;
  /** Records an edit without saving it. */
  readonly set: (next: string) => void;
  /** Saves the open edit (or `override`) if it differs from the stored value, then closes it. */
  readonly commit: (override?: string) => void;
  /** Drops the open edit; the field shows the stored value again. */
  readonly revert: () => void;
  /**
   * Saves the open edit if it differs from the stored value and keeps it open, so typing goes on
   * (autosave while idle). `false` when there was nothing to save.
   */
  readonly flush: () => boolean;
}

/**
 * Local edit state for a field that must not write on every keystroke (LLD §6.7).
 *
 * The field shows `stored` until the user edits it, then the edit, until `commit` or `revert`.
 * `save` runs on commit with the edit; it may decide not to write (an invalid edit). Either way the
 * edit closes and the field shows `stored` again, so a refused or skipped write leaves the stored
 * value on screen. An edit still open when the view unmounts (navigation, zoom out, browser Back)
 * is saved then too: unmounting removes the element without a blur.
 */
export function useDraft(stored: string, save: (draft: string) => void): Draft {
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef<string | null>(null);
  const storedRef = useRef(stored);
  const saveRef = useRef(save);
  storedRef.current = stored;
  saveRef.current = save;

  const set = (next: string) => {
    draftRef.current = next;
    setDraft(next);
  };

  const close = () => {
    draftRef.current = null;
    setDraft(null);
  };

  const commit = (override?: string) => {
    const value = override ?? draftRef.current;
    close();
    if (value !== null && value !== storedRef.current) saveRef.current(value);
  };

  const flush = () => {
    const value = draftRef.current;
    if (value === null || value === storedRef.current) return false;
    saveRef.current(value);
    return true;
  };

  useEffect(
    () => () => {
      const value = draftRef.current;
      draftRef.current = null;
      if (value !== null && value !== storedRef.current) saveRef.current(value);
    },
    [],
  );

  return { value: draft ?? stored, set, commit, revert: close, flush };
}
