import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  capTitleDraft,
  isRefusal,
  normalizeTitle,
  type CardId,
  type FullContext,
  type Refusal,
} from "@chlorofil-os/core";
import { reportRefusal } from "./actionResult";

/** The part of a full view's context the Add control needs. */
type AddingContext = Pick<FullContext, "addChild" | "notify">;

export interface AddChildButtonProps {
  readonly ctx: AddingContext;
  /** Card type of the child to add. */
  readonly type: string;
  /** Button text, e.g. "Add Task". */
  readonly label: string;
  /** Accessible name and placeholder of the title field, e.g. "New task title". */
  readonly inputLabel: string;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
  /** Reason for a disabled control (`editLock(ctx).hint`). */
  readonly title?: string | undefined;
  readonly className: string;
}

/**
 * An "Add …" button that asks for the title first (LLD §6.2). Clicking it swaps the button for a
 * focused title field. Enter adds the child with `ctx.addChild(type, undefined, { title })` and
 * puts focus back on the button. A blank Enter or Escape closes the field and adds nothing. Blur
 * adds the child when the field holds a title, else it only closes the field.
 *
 * Season does not use `ctx.addChild(…, { rename: true })`. ChloroFilOS can only start that rename
 * on a stage tile of the new card. List rows and leaf rows (subtasks, checklist items, the
 * default Inbox layout) have no rename target, so the title edit never opened there.
 */
export function AddChildButton({
  ctx,
  type,
  label,
  inputLabel,
  icon,
  disabled = false,
  title,
  className,
}: AddChildButtonProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // Focus goes back to the button only when the field closed by Enter / Escape, not on blur.
  const refocus = useRef(false);
  // Set once the field is closing, so the blur its removal may fire adds nothing.
  const closing = useRef(false);
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      buttonRef.current?.focus();
    }
  }, [editing]);

  /** Adds the child titled `text`; returns false when it was refused (the field stays open). */
  const add = (text: string): boolean => {
    const outcome: CardId | Refusal = reportRefusal(
      ctx,
      ctx.addChild(type, undefined, { title: normalizeTitle(text) }),
    );
    return !isRefusal(outcome);
  };

  const close = (focusButton: boolean) => {
    closing.current = true;
    refocus.current = focusButton;
    setDraft(null);
  };

  if (!editing) {
    return (
      <button
        ref={buttonRef}
        type="button"
        disabled={disabled}
        title={title}
        onClick={() => {
          closing.current = false;
          setDraft("");
        }}
        className={className}
      >
        {icon}
        {label}
      </button>
    );
  }

  return (
    <input
      type="text"
      autoFocus
      aria-label={inputLabel}
      placeholder={inputLabel}
      disabled={disabled}
      title={title}
      value={draft}
      onChange={(e) => setDraft(capTitleDraft(e.target.value))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          if (!normalizeTitle(draft)) close(true);
          else if (add(draft)) close(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          close(true);
        }
      }}
      onBlur={() => {
        if (closing.current) return;
        if (normalizeTitle(draft)) add(draft);
        close(false);
      }}
      className="w-56 rounded-md border bg-background px-2 py-1 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
    />
  );
}
