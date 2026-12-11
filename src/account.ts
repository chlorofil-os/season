/**
 * The signed-in account, for the Me card's views (LLD §7.4). Set once by `bootBackend` from `GET /me`
 * before the mount, so a view reads it synchronously; `null` in local-only and desktop mode, where
 * there is no account.
 */
import type { SessionUser } from "./backend";

let account: SessionUser | null = null;

export function setAccount(user: SessionUser | null): void {
  account = user;
}

export function getAccount(): SessionUser | null {
  return account;
}
