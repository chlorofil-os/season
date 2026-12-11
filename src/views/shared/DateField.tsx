import { useRef } from "react";
import { DATE_MAX, DATE_MIN, readDateInput } from "./dateInput";
import { FIELD } from "./fieldStyles";
import { BAD_INPUT, useDraft } from "./useDraft";

export interface DateFieldProps {
  /** The stored day as `YYYY-MM-DD`, or `""` when unset. */
  readonly value: string;
  /** Called with a valid day, or `null` for a deliberate clear. Never with a half-typed day. */
  readonly onSave: (day: string | null) => void;
  readonly disabled?: boolean;
  readonly title?: string | undefined;
  readonly "aria-label"?: string;
  readonly id?: string;
  readonly className?: string;
}

/**
 * A date input that saves only complete, deliberate days (LLD §6.7). Typed digits stay a draft until
 * blur, Enter or unmount; a day picked from the calendar (a change with no key typed) saves at once.
 * Escape drops the draft. A half-typed or out-of-range day is not saved and the field shows the
 * stored day again.
 */
export function DateField({ value, onSave, disabled, title, id, className, ...rest }: DateFieldProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Set by a typed key; a change without one comes from the picker or its Clear button.
  const typing = useRef(false);

  const draft = useDraft(value, (raw) => {
    const reading = readDateInput(raw === BAD_INPUT ? "" : raw, raw === BAD_INPUT);
    if (reading.kind === "day") onSave(reading.day);
    else if (reading.kind === "clear") onSave(null);
  });

  // A skipped commit can leave half-typed segments the controlled value cannot clear (both "").
  const resetIfBad = () => {
    const el = inputRef.current;
    if (el && el.validity.badInput) el.value = value;
  };

  return (
    <input
      ref={inputRef}
      type="date"
      id={id}
      aria-label={rest["aria-label"]}
      min={DATE_MIN}
      max={DATE_MAX}
      disabled={disabled}
      title={title}
      value={draft.value === BAD_INPUT ? "" : draft.value}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          typing.current = false;
          draft.commit();
          resetIfBad();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          typing.current = false;
          draft.revert();
          if (inputRef.current) inputRef.current.value = value;
        } else if (e.key !== "Tab" && e.key !== "Shift") {
          typing.current = true;
        }
      }}
      onChange={(e) => {
        const next = e.target.validity.badInput ? BAD_INPUT : e.target.value;
        if (typing.current) draft.set(next);
        else draft.commit(next);
      }}
      onBlur={() => {
        typing.current = false;
        draft.commit();
        resetIfBad();
      }}
      className={className ?? FIELD}
    />
  );
}
