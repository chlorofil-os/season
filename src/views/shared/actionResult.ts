import { isRefusal, type NoticeInput, type Refusal } from "@chlorofil-os/core";
import { REFUSALS } from "../../strings";

/** The part of a view context this helper needs (thumbnails and full views both have it). */
export interface NotifyingContext {
  readonly notify: (notice: NoticeInput) => string | Refusal;
}

/**
 * A refusal in Season's words, as the shell words its own (`ShellStrings.refusals`): a card type's
 * own text (`byType`) as is, else `REFUSALS` for its code, else its reason. A Season action's
 * reason is already Season's copy (`ACTION_REFUSALS`).
 */
export function refusalText(refusal: Refusal): string {
  if (refusal.byType) return refusal.reason;
  const worded: Partial<Record<string, (params: Refusal["params"]) => string>> = REFUSALS;
  return worded[refusal.code]?.(refusal.params) ?? refusal.reason;
}

/**
 * Shows a refused `ctx.callAction` (or other ctx write) as an error toast in Season's words
 * (`refusalText`), e.g. a cycle `close` with open tasks or a `locked` refusal inside a closed
 * Season. `unmounted` is skipped: the view is gone and `notify` would be refused too. Returns the
 * outcome unchanged.
 */
export function reportRefusal<T>(ctx: NotifyingContext, outcome: T | Refusal): T | Refusal {
  if (isRefusal(outcome) && outcome.code !== "unmounted") {
    ctx.notify({ level: "error", text: refusalText(outcome) });
  }
  return outcome;
}
