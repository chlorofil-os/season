/**
 * The signed-in user's connected apps (BACKEND.md §4.8): the OAuth grants MCP clients hold, which
 * the Me card lists and can revoke (LLD §7.4). Like the account (src/account.ts), this is session
 * state, not card data: `bootBackend` sets the client once before the mount; it stays `null` in
 * local-only and desktop mode, where there is no server to connect to.
 */
export interface ConnectedApp {
  readonly id: string;
  readonly clientId: string;
  readonly clientName: string;
  readonly scope: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** ISO 8601, or null when the app has not called Season yet. */
  readonly lastUsedAt: string | null;
}

/** The server calls behind the Me card's list (src/backend.ts). */
export interface ConnectedAppsClient {
  /** The live grants, newest first; null when the server offers no OAuth (no apps can connect). */
  readonly list: () => Promise<readonly ConnectedApp[] | null>;
  /** Revokes a grant and every token of it; rejects when the server does not confirm. */
  readonly disconnect: (id: string) => Promise<void>;
}

let client: ConnectedAppsClient | null = null;

export function setConnectedApps(next: ConnectedAppsClient | null): void {
  client = next;
}

export function getConnectedApps(): ConnectedAppsClient | null {
  return client;
}

/**
 * Where an app comes from, to tell apart two apps with the same name: the host of a client ID
 * that is a URL (a Client ID Metadata Document), else null (a registered client's opaque ID).
 */
export function appSource(app: Pick<ConnectedApp, "clientId">): string | null {
  if (!/^https?:\/\//.test(app.clientId)) return null;
  try {
    return new URL(app.clientId).host;
  } catch {
    return null;
  }
}
