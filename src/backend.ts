/**
 * The Season backend (docs/BACKEND.md), when `VITE_SEASON_BACKEND_URL` is set at build time (e.g.
 * `/api`, proxied to the server in dev). Unset: the local-only app (localStorage).
 *
 * Sign-in is Season's own (`/auth/*`); the workspace itself goes through ChloroFilOS's
 * `HttpStorageAdapter` (`MountOptions.backend`) with the session cookie.
 */
import type { ConnectedApp } from "./connectedApps";
import { BackendError, friendlyError, kindOfStatus } from "./errors";

export const BACKEND_URL: string | undefined = import.meta.env.VITE_SEASON_BACKEND_URL || undefined;

/** The backend's absolute base URL, without a trailing slash. */
export function apiBase(url: string = BACKEND_URL ?? ""): string {
  return new URL(url, window.location.origin).href.replace(/\/+$/, "");
}

export interface SessionUser {
  readonly id: string;
  readonly name: string;
  readonly email?: string;
}

export interface AuthConfig {
  readonly signup: boolean;
  readonly oidc: { readonly enabled: boolean; readonly name: string };
}

/**
 * A call to the backend with the session cookie. A network failure (no answer) rejects with an
 * `offline` `BackendError`; any answer resolves, whatever its status.
 */
async function request(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${apiBase()}${path}`, { credentials: "include", ...init });
  } catch (cause) {
    throw new BackendError("offline", null, `${init.method ?? "GET"} ${path.split("?")[0]}: no answer`, { cause });
  }
}

/** The error for a failed answer; `call` names it for the console (`GET /me`). */
function failed(res: Response, call: string): BackendError {
  return new BackendError(kindOfStatus(res.status), res.status, `${call} ${res.status}`);
}

const get = (path: string) => request(path);

/** The signed-in user, or null when there is no session. */
export async function currentUser(): Promise<SessionUser | null> {
  const res = await get("/me");
  if (res.status === 401) return null;
  if (!res.ok) throw failed(res, "GET /me");
  return (await res.json()) as SessionUser;
}

/** The first workspace the user reaches (the server provisions one at sign-up). */
export async function firstWorkspaceId(): Promise<string> {
  const res = await get("/workspaces");
  if (!res.ok) throw failed(res, "GET /workspaces");
  const body = (await res.json()) as { items: { id: string }[] };
  const first = body.items[0];
  if (!first) throw new BackendError("notFound", res.status, "No workspace for this account");
  return first.id;
}

/**
 * Every pending scheduled notification of a workspace (`GET …/notifications/scheduled`, paged by
 * `next`), for the reminder effect to skip what the server already holds (LLD §6.4). Throws on any
 * failed page, including a backend without notifications.
 */
export async function scheduledNotifications(workspaceId: string): Promise<unknown[]> {
  const items: unknown[] = [];
  let cursor: string | null = null;
  do {
    const query: string = `limit=200${cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`}`;
    const res = await get(`/workspaces/${encodeURIComponent(workspaceId)}/notifications/scheduled?${query}`);
    if (!res.ok) throw failed(res, "GET notifications/scheduled");
    const body = (await res.json()) as { items?: unknown[]; next?: string | null };
    items.push(...(body.items ?? []));
    cursor = typeof body.next === "string" ? body.next : null;
  } while (cursor !== null);
  return items;
}

/**
 * The user's connected apps (`GET /me/oauth-grants`, BACKEND.md §4.8); null when the server has no
 * OAuth (404), so the Me card shows no list.
 */
export async function listConnectedApps(): Promise<readonly ConnectedApp[] | null> {
  const res = await get("/me/oauth-grants");
  if (res.status === 404) return null;
  if (!res.ok) throw failed(res, "GET /me/oauth-grants");
  return ((await res.json()) as { items: ConnectedApp[] }).items;
}

/** Revokes a connected app (`DELETE /me/oauth-grants/{id}`); one already gone (404) counts as done. */
export async function disconnectApp(id: string): Promise<void> {
  const res = await request(`/me/oauth-grants/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok && res.status !== 404) throw failed(res, "DELETE /me/oauth-grants");
}

export async function authConfig(): Promise<AuthConfig> {
  const res = await get("/auth/config");
  if (!res.ok) throw failed(res, "GET /auth/config");
  return (await res.json()) as AuthConfig;
}

/**
 * Signs in (or up); resolves to the message to show, or null on success. It never rejects: the
 * server's own words for a refused sign-in (4xx other than 404, e.g. "Wrong email or password"),
 * else `friendlyError` (no answer, a server failure, an answer without a message).
 */
export async function signIn(
  mode: "login" | "signup",
  fields: { email: string; password: string; name?: string },
): Promise<string | null> {
  try {
    const res = await request(`/auth/${mode}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fields),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { error?: unknown };
    const refused = res.status >= 400 && res.status < 500 && res.status !== 404;
    if (refused && typeof body.error === "string" && body.error) return body.error;
    return friendlyError(failed(res, `POST /auth/${mode}`));
  } catch (error) {
    return friendlyError(error);
  }
}

/** Ends the session on the server; rejects when the server does not confirm it. */
export async function signOut(): Promise<void> {
  const res = await request("/auth/logout", { method: "POST" });
  if (!res.ok) throw failed(res, "POST /auth/logout");
}

/** Where the OIDC button goes; the server sends the browser back to `returnTo`. */
export const oidcUrl = (returnTo = window.location.pathname + window.location.hash) =>
  `${apiBase()}/auth/oidc/authorize?returnTo=${encodeURIComponent(returnTo.startsWith("/") ? returnTo : "/")}`;
