/**
 * Errors from the Season server (src/backend.ts) and their user wording (LLD §7.5). A failed call
 * throws a `BackendError` whose `message` is technical (`GET /me 500`, for the console); what the
 * user sees is `friendlyError(err)`, one line from `ERRORS` in src/strings.ts.
 */
import { ERRORS } from "./strings";

/** What went wrong: no answer at all, or the answer's HTTP status in five groups. */
export type BackendErrorKind = "offline" | "unauthorized" | "forbidden" | "notFound" | "server";

/** A failed server call: its kind, the HTTP status (null when there was no answer). */
export class BackendError extends Error {
  readonly kind: BackendErrorKind;
  readonly status: number | null;

  constructor(kind: BackendErrorKind, status: number | null, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BackendError";
    this.kind = kind;
    this.status = status;
  }
}

/** The kind of a failed HTTP status: 401, 403, 404 / 410 by name, every other one `server`. */
export function kindOfStatus(status: number): BackendErrorKind {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404 || status === 410) return "notFound";
  return "server";
}

/** The user's line for any thrown value: a `BackendError` by kind, anything else `ERRORS.unknown`. */
export function friendlyError(error: unknown): string {
  return error instanceof BackendError ? ERRORS[error.kind] : ERRORS.unknown;
}
