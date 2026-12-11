/**
 * Service tokens (docs/BACKEND.md §4.7, OAuth): the credential the MCP server calls the API with on
 * behalf of an OAuth grant, so the client's access token (issued for the MCP server) is never passed
 * on to the API. Introspection mints one per grant, `sst_` plus 32 random bytes, valid for an hour.
 *
 * Held in memory only, by hash: a restart drops them all, and the MCP server, getting a 401, asks
 * introspection again. Revoking a grant drops its token at once.
 */
import { createHash, randomBytes } from "node:crypto";

const TTL_MS = 3_600_000;
const REUSE_MIN_MS = 300_000;

interface Entry {
  userId: string;
  grantId: string;
  until: number;
  token: string;
}

const byHash = new Map<string, Entry>();
const byGrant = new Map<string, Entry>();

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

/** The grant's live service token, minted when it has none or it expires within five minutes. */
export function serviceTokenFor(grantId: string, userId: string): { token: string; expiresAt: number } {
  const now = Date.now();
  const current = byGrant.get(grantId);
  if (current && current.until - now > REUSE_MIN_MS) return { token: current.token, expiresAt: current.until };
  if (current) byHash.delete(hashOf(current.token));
  const entry: Entry = { userId, grantId, until: now + TTL_MS, token: `sst_${randomBytes(32).toString("base64url")}` };
  byHash.set(hashOf(entry.token), entry);
  byGrant.set(grantId, entry);
  return { token: entry.token, expiresAt: entry.until };
}

/** The user a service token stands for, else null (unknown, expired or revoked). */
export function serviceTokenUser(token: string): string | null {
  const entry = byHash.get(hashOf(token));
  if (!entry) return null;
  if (entry.until <= Date.now()) {
    byHash.delete(hashOf(token));
    byGrant.delete(entry.grantId);
    return null;
  }
  return entry.userId;
}

/** Drops the grant's service token (the grant was revoked). */
export function dropServiceToken(grantId: string): void {
  const entry = byGrant.get(grantId);
  if (!entry) return;
  byGrant.delete(grantId);
  byHash.delete(hashOf(entry.token));
}
