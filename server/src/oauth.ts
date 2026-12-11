/**
 * OAuth 2.1 authorization server for the MCP server (docs/BACKEND.md §4.8), served by the API
 * process because it owns accounts and sessions. On only when `SEASON_OAUTH_ISSUER` is set.
 *
 * - `GET /.well-known/oauth-authorization-server`: RFC 8414 metadata (issuer = the public origin;
 *   Caddy routes this path here).
 * - `GET /oauth/authorize`: authorization code with PKCE S256 only. Shows Season's own sign-in
 *   (password, or the OIDC provider with a return here) and then a consent page;
 *   `POST /oauth/authorize` takes those forms (each carries a one-time CSRF value).
 * - `POST /oauth/token`: `authorization_code` and `refresh_token`; refresh tokens rotate, and a
 *   reused one revokes the whole grant (OAuth 2.1 §4.3.1).
 * - Clients are public (`token_endpoint_auth_method: none`), identified by a Client ID Metadata
 *   Document (an https `client_id` that is fetched, private addresses refused) or registered with
 *   `POST /oauth/register` (RFC 7591, deprecated by MCP 2026-07-28 but still used by clients).
 *   Loopback redirect URIs match on any port (RFC 8252 §7.3).
 * - `POST /oauth/revoke` (RFC 7009). `GET /me/oauth-grants`, `DELETE /me/oauth-grants/{id}`: the
 *   signed-in user's connected apps.
 * - `POST /oauth/introspect` (RFC 7662), internal: only the MCP server, with `SEASON_MCP_SECRET`.
 *   An active answer carries a service token (`serviceTokens.ts`) for the MCP server to call the
 *   API with, so the client's access token never leaves the MCP server (no token passthrough).
 *
 * Access tokens (`mat_`, one hour) and refresh tokens (`mrt_`, 30 days) are random; only their
 * SHA-256 is stored. Codes and pending authorizations live in memory (one minute, ten minutes).
 * One scope, `season`: read and change what the user can open.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";
import type pg from "pg";
import {
  checkPassword,
  ensureWorkspace,
  newSession,
  oidcSignIn,
  SESSION_MAX_AGE,
  sessionCookie,
  userById,
  userOfRequest,
} from "./auth.ts";
import { isPrivateAddress } from "./delivery.ts";
import { dropServiceToken, serviceTokenFor } from "./serviceTokens.ts";

const ISSUER = (process.env.SEASON_OAUTH_ISSUER ?? "").replace(/\/$/, "");
export const oauthEnabled = ISSUER !== "";
const BASE = (process.env.SEASON_OAUTH_BASE ?? `${ISSUER}/api`).replace(/\/$/, "");
const BASE_PATH = oauthEnabled ? new URL(BASE).pathname.replace(/\/$/, "") : "";
const RESOURCE = process.env.SEASON_MCP_RESOURCE ?? `${ISSUER}/mcp`;
const SECRET = process.env.SEASON_MCP_SECRET ?? "";
const ALLOW_PRIVATE_CLIENTS = process.env.SEASON_OAUTH_ALLOW_PRIVATE_CLIENTS === "true";

const SCOPE = "season";
const ACCESS_TTL_S = 3600;
const REFRESH_TTL_DAYS = 30;
const CODE_TTL_MS = 60_000;
const PENDING_TTL_MS = 600_000;
const CLIENT_CACHE_MS = 3_600_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export const OAUTH_SCHEMA = `
create table if not exists oauth_clients (
  client_id text primary key,
  client_name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);
create table if not exists oauth_grants (
  id text primary key,
  user_id text not null references users(id) on delete cascade,
  client_id text not null,
  client_name text not null,
  scope text not null,
  resource text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists oauth_grants_by_user on oauth_grants (user_id);
create table if not exists oauth_tokens (
  token_hash text primary key,
  grant_id text not null references oauth_grants(id) on delete cascade,
  kind text not null check (kind in ('access', 'refresh')),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists oauth_tokens_by_grant on oauth_tokens (grant_id);
`;

/** Creates the tables (after the auth schema) and drops expired tokens; throws if on without a secret. */
export async function initOAuth(pool: pg.Pool): Promise<void> {
  if (!oauthEnabled) return;
  if (SECRET.length < 16) throw new Error("SEASON_OAUTH_ISSUER needs SEASON_MCP_SECRET (16+ characters)");
  await pool.query(OAUTH_SCHEMA);
  await pruneOAuth(pool);
}

export async function pruneOAuth(pool: pg.Pool): Promise<void> {
  if (!oauthEnabled) return;
  await pool.query("delete from oauth_tokens where expires_at < now()");
}

/* ------------------------------------------------------------------ helpers */

const sha256 = (v: string) => createHash("sha256").update(v).digest();
const hashHex = (v: string) => sha256(v).toString("hex");
const random = (prefix = "") => `${prefix}${randomBytes(32).toString("base64url")}`;

class OAuthError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const CORS = { "Access-Control-Allow-Origin": "*" };

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > 64 * 1024) throw new OAuthError(413, "invalid_request", "Body too large");
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  return new URLSearchParams(await readBody(req));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const v = JSON.parse((await readBody(req)) || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {}
  throw new OAuthError(400, "invalid_client_metadata", "Body must be a JSON object");
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A canonical form of a resource URI for comparison: no query, fragment or trailing slash. */
function canonicalResource(uri: string): string | null {
  try {
    const u = new URL(uri);
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, "")}`;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ clients */

interface Client {
  clientId: string;
  name: string;
  redirectUris: string[];
}

const metadataCache = new Map<string, { client: Client; until: number }>();

/** Whether a redirect URI may be registered: https, or http on a loopback host; no fragment. */
function redirectUriOk(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.hash) return false;
    return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
  } catch {
    return false;
  }
}

/** Whether `uri` is one of `registered`; a loopback URI matches on any port (RFC 8252 §7.3). */
function redirectAllowed(registered: readonly string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname)) return false;
  return registered.some((r) => {
    try {
      const v = new URL(r);
      return v.protocol === "http:" && v.hostname === u.hostname && v.pathname === u.pathname && v.search === u.search;
    } catch {
      return false;
    }
  });
}

/** A Client ID Metadata Document: fetched over https from a public address, `client_id` equal to its URL. */
async function fetchClientMetadata(clientId: string): Promise<Client> {
  const hit = metadataCache.get(clientId);
  if (hit && hit.until > Date.now()) return hit.client;
  const url = new URL(clientId);
  if (url.pathname === "/" || url.hash) throw new OAuthError(400, "invalid_client", "The client_id URL needs a path");
  if (url.protocol !== "https:" && !(ALLOW_PRIVATE_CLIENTS && url.protocol === "http:")) {
    throw new OAuthError(400, "invalid_client", "A client_id URL must use https");
  }
  if (!ALLOW_PRIVATE_CLIENTS) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
    if (addresses.some(isPrivateAddress)) throw new OAuthError(400, "invalid_client", "The client_id URL is a private address");
  }
  let doc: Record<string, unknown>;
  try {
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { Accept: "application/json" } });
    const text = await res.text();
    if (!res.ok || text.length > 64 * 1024) throw new Error(`status ${res.status}`);
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch (error) {
    throw new OAuthError(400, "invalid_client", `The client's metadata document could not be read (${(error as Error).message})`);
  }
  const uris = doc["redirect_uris"];
  if (doc["client_id"] !== clientId) throw new OAuthError(400, "invalid_client", "The metadata document names another client_id");
  if (!Array.isArray(uris) || uris.length === 0 || !uris.every((u) => typeof u === "string" && redirectUriOk(u))) {
    throw new OAuthError(400, "invalid_client", "The metadata document has no valid redirect_uris");
  }
  const name = typeof doc["client_name"] === "string" && doc["client_name"].trim() ? doc["client_name"].trim().slice(0, 100) : url.hostname;
  const client = { clientId, name, redirectUris: uris as string[] };
  metadataCache.set(clientId, { client, until: Date.now() + CLIENT_CACHE_MS });
  return client;
}

/** The client `clientId` names, or null when it is neither a metadata URL nor registered. */
async function clientOf(pool: pg.Pool, clientId: string): Promise<Client | null> {
  if (!clientId) return null;
  if (/^https?:\/\//.test(clientId)) return fetchClientMetadata(clientId);
  const row = await pool.query<{ client_name: string; redirect_uris: string[] }>(
    "select client_name, redirect_uris from oauth_clients where client_id = $1",
    [clientId],
  );
  const r = row.rows[0];
  return r ? { clientId, name: r.client_name, redirectUris: r.redirect_uris } : null;
}

async function register(pool: pg.Pool, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const uris = body["redirect_uris"];
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === "string" && redirectUriOk(u))) {
    throw new OAuthError(400, "invalid_redirect_uri", "redirect_uris must be https URLs or http loopback URLs");
  }
  const method = body["token_endpoint_auth_method"];
  if (method !== undefined && method !== "none") {
    throw new OAuthError(400, "invalid_client_metadata", "Only public clients (token_endpoint_auth_method none) are supported");
  }
  const name = typeof body["client_name"] === "string" && body["client_name"].trim() ? body["client_name"].trim().slice(0, 100) : "MCP client";
  const clientId = randomUUID();
  await pool.query("insert into oauth_clients (client_id, client_name, redirect_uris) values ($1, $2, $3)", [clientId, name, uris]);
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/* ------------------------------------------------------------------ authorize */

interface Pending {
  client: Client;
  redirectUri: string;
  state: string | null;
  challenge: string;
  resource: string;
  query: string;
  csrf: string;
  userId: string | null;
  until: number;
}

/** Authorization requests waiting for sign-in or consent, by request id. */
const pendingRequests = new Map<string, Pending>();

interface Code {
  userId: string;
  clientName: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  resource: string;
  until: number;
}

/** Issued authorization codes by hash; each is used once. The grant is created when one is redeemed. */
const codes = new Map<string, Code>();

function sweep(): void {
  const now = Date.now();
  for (const [k, p] of pendingRequests) if (p.until < now) pendingRequests.delete(k);
  for (const [k, c] of codes) if (c.until < now) codes.delete(k);
}

/** The client's redirect URI with `params`, the state and `iss` (RFC 9207). */
function redirectBack(res: ServerResponse, uri: string, state: string | null, params: Record<string, string>): void {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  if (state !== null) u.searchParams.set("state", state);
  u.searchParams.set("iss", ISSUER);
  res.writeHead(303, { Location: u.href, "Cache-Control": "no-store" });
  res.end();
}

function page(res: ServerResponse, status: number, title: string, body: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    ...headers,
  });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Season</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f6f7f4;color:#1d2420;margin:0;display:grid;place-items:center;min-height:100vh}
main{background:#fff;border:1px solid #dfe3dc;border-radius:12px;padding:28px;max-width:380px;width:calc(100% - 32px);box-sizing:border-box}
h1{font-size:20px;margin:0 0 12px}p{margin:0 0 16px;color:#4a544e}label{display:block;font-size:14px;margin:12px 0 4px}
input{width:100%;box-sizing:border-box;padding:9px 10px;border:1px solid #c9cfc6;border-radius:8px;font:inherit}
.row{display:flex;gap:8px;margin-top:20px}button,a.btn{flex:1;padding:10px;border-radius:8px;border:1px solid #2f6b4f;font:inherit;cursor:pointer;text-align:center;text-decoration:none}
.primary{background:#2f6b4f;color:#fff}.secondary{background:#fff;color:#2f6b4f}.error{color:#a3271f}
@media (prefers-color-scheme:dark){body{background:#151a17;color:#e6ebe7}main{background:#1d2420;border-color:#34403a}p{color:#aab5ae}input{background:#151a17;color:inherit;border-color:#3e4a44}.secondary{background:transparent;color:#8fc9aa}}
</style></head><body><main>${body}</main></body></html>`);
}

function errorPage(res: ServerResponse, message: string): void {
  page(res, 400, "Cannot connect", `<h1>Cannot connect</h1><p>${esc(message)}</p>`);
}

const formAction = () => `${BASE_PATH}/oauth/authorize`;

function loginPage(res: ServerResponse, reqId: string, p: Pending, error?: string, email = ""): void {
  const oidc = oidcSignIn();
  const back = `${BASE_PATH}/oauth/authorize?${p.query}`;
  page(
    res,
    error ? 401 : 200,
    "Sign in",
    `<h1>Sign in to Season</h1><p>${esc(p.client.name)} wants to connect to your Season account.</p>
${error ? `<p class="error">${esc(error)}</p>` : ""}
<form method="post" action="${esc(formAction())}">
<input type="hidden" name="action" value="login"><input type="hidden" name="req" value="${esc(reqId)}"><input type="hidden" name="csrf" value="${esc(p.csrf)}">
<label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" value="${esc(email)}" required${email ? "" : " autofocus"}>
<label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required${email ? " autofocus" : ""}>
<div class="row"><button class="primary" type="submit">Sign in</button></div></form>
${oidc ? `<div class="row"><a class="btn secondary" href="${esc(`${BASE_PATH}/auth/oidc/authorize?returnTo=${encodeURIComponent(back)}`)}">Sign in with ${esc(oidc)}</a></div>` : ""}`,
  );
}

function consentPage(res: ServerResponse, reqId: string, p: Pending, userId: string): void {
  const user = userById(userId);
  const who = user ? (user.email ? `${user.name} (${user.email})` : user.name) : userId;
  page(
    res,
    200,
    "Allow access",
    `<h1>Allow ${esc(p.client.name)}?</h1>
<p>${esc(p.client.name)} will be able to read and change the Season cards that <strong>${esc(who)}</strong> can open, through Season's card rules. You can disconnect it at any time.</p>
<p>It returns to <strong>${esc(new URL(p.redirectUri).host)}</strong>.</p>
<form method="post" action="${esc(formAction())}">
<input type="hidden" name="req" value="${esc(reqId)}"><input type="hidden" name="csrf" value="${esc(p.csrf)}">
<div class="row"><button class="secondary" type="submit" name="action" value="deny">Deny</button><button class="primary" type="submit" name="action" value="allow">Allow</button></div></form>`,
  );
}

async function authorizeGet(pool: pg.Pool, req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  sweep();
  const q = url.searchParams;
  const clientId = q.get("client_id") ?? "";
  let client: Client | null;
  try {
    client = await clientOf(pool, clientId);
  } catch (error) {
    return errorPage(res, error instanceof OAuthError ? error.message : "The client could not be checked.");
  }
  if (!client) return errorPage(res, "This app is not registered with Season.");
  const redirectUri = q.get("redirect_uri") ?? "";
  if (!redirectAllowed(client.redirectUris, redirectUri)) return errorPage(res, "The app asked to return to an address it did not register.");
  const state = q.get("state");
  const fail = (error: string, description: string) => redirectBack(res, redirectUri, state, { error, error_description: description });
  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "Only response_type=code is supported");
  const challenge = q.get("code_challenge") ?? "";
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
  }
  const asked = q.get("resource");
  if (asked !== null && canonicalResource(asked) !== canonicalResource(RESOURCE)) {
    return fail("invalid_target", `This server issues tokens only for ${RESOURCE}`);
  }
  const reqId = random();
  const p: Pending = {
    client,
    redirectUri,
    state,
    challenge,
    resource: RESOURCE,
    query: url.search.slice(1),
    csrf: random(),
    userId: null,
    until: Date.now() + PENDING_TTL_MS,
  };
  pendingRequests.set(reqId, p);
  const userId = await userOfRequest(pool, req);
  if (!userId) return loginPage(res, reqId, p);
  p.userId = userId;
  consentPage(res, reqId, p, userId);
}

async function authorizePost(pool: pg.Pool, req: IncomingMessage, res: ServerResponse): Promise<void> {
  sweep();
  const form = await readForm(req);
  const reqId = form.get("req") ?? "";
  const p = pendingRequests.get(reqId);
  if (!p || p.until < Date.now()) return errorPage(res, "This sign-in has expired. Start again from your app.");
  const csrf = form.get("csrf") ?? "";
  if (csrf.length !== p.csrf.length || !timingSafeEqual(Buffer.from(csrf), Buffer.from(p.csrf))) {
    return errorPage(res, "This form is no longer valid. Start again from your app.");
  }
  const action = form.get("action");

  if (action === "login") {
    const email = (form.get("email") ?? "").trim().toLowerCase();
    const row = await pool.query<{ id: string; password_hash: string | null }>(
      "select id, password_hash from users where email = $1",
      [email],
    );
    const found = row.rows[0];
    if (!(await checkPassword(form.get("password") ?? "", found?.password_hash ?? null)) || !found) {
      return loginPage(res, reqId, p, "Wrong email or password.", email);
    }
    await ensureWorkspace(pool, found.id);
    const token = await newSession(pool, found.id);
    pendingRequests.delete(reqId);
    res.writeHead(303, {
      Location: `${BASE_PATH}/oauth/authorize?${p.query}`,
      "Set-Cookie": sessionCookie(token, SESSION_MAX_AGE),
      "Cache-Control": "no-store",
    });
    res.end();
    return;
  }

  const userId = await userOfRequest(pool, req);
  if (!userId || userId !== p.userId) return errorPage(res, "You are no longer signed in. Start again from your app.");
  pendingRequests.delete(reqId);
  if (action !== "allow") return redirectBack(res, p.redirectUri, p.state, { error: "access_denied", error_description: "The user denied access" });

  const code = random();
  codes.set(hashHex(code), {
    userId,
    clientName: p.client.name,
    clientId: p.client.clientId,
    redirectUri: p.redirectUri,
    challenge: p.challenge,
    resource: p.resource,
    until: Date.now() + CODE_TTL_MS,
  });
  redirectBack(res, p.redirectUri, p.state, { code });
}

/* ------------------------------------------------------------------ tokens */

async function issueTokens(pool: pg.Pool, grantId: string): Promise<Record<string, unknown>> {
  const access = random("mat_");
  const refresh = random("mrt_");
  await pool.query(
    `insert into oauth_tokens (token_hash, grant_id, kind, expires_at) values
       ($1, $3, 'access', now() + make_interval(secs => $4)),
       ($2, $3, 'refresh', now() + make_interval(days => $5))`,
    [hashHex(access), hashHex(refresh), grantId, ACCESS_TTL_S, REFRESH_TTL_DAYS],
  );
  await pool.query("update oauth_grants set last_used_at = now() where id = $1", [grantId]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: SCOPE };
}

export async function revokeGrant(pool: pg.Pool, grantId: string): Promise<void> {
  await pool.query("update oauth_grants set revoked_at = now() where id = $1 and revoked_at is null", [grantId]);
  await pool.query("delete from oauth_tokens where grant_id = $1", [grantId]);
  dropServiceToken(grantId);
}

function pkceOk(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(sha256(verifier).toString("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

async function token(pool: pg.Pool, form: URLSearchParams): Promise<Record<string, unknown>> {
  const clientId = form.get("client_id") ?? "";
  const resource = form.get("resource");
  if (resource !== null && canonicalResource(resource) !== canonicalResource(RESOURCE)) {
    throw new OAuthError(400, "invalid_target", `Tokens are issued only for ${RESOURCE}`);
  }
  switch (form.get("grant_type")) {
    case "authorization_code": {
      sweep();
      const key = hashHex(form.get("code") ?? "");
      const code = codes.get(key);
      codes.delete(key);
      if (!code || code.until < Date.now()) throw new OAuthError(400, "invalid_grant", "The code is invalid or expired");
      if (code.clientId !== clientId || code.redirectUri !== (form.get("redirect_uri") ?? "")) {
        throw new OAuthError(400, "invalid_grant", "The code was issued to another client or redirect URI");
      }
      if (!pkceOk(form.get("code_verifier") ?? "", code.challenge)) {
        throw new OAuthError(400, "invalid_grant", "The code_verifier does not match the code_challenge");
      }
      const grantId = randomUUID();
      await pool.query(
        "insert into oauth_grants (id, user_id, client_id, client_name, scope, resource) values ($1, $2, $3, $4, $5, $6)",
        [grantId, code.userId, code.clientId, code.clientName, SCOPE, code.resource],
      );
      return issueTokens(pool, grantId);
    }
    case "refresh_token": {
      const row = await pool.query<{ grant_id: string; used_at: Date | null; client_id: string; revoked_at: Date | null }>(
        `select t.grant_id, t.used_at, g.client_id, g.revoked_at from oauth_tokens t join oauth_grants g on g.id = t.grant_id
          where t.token_hash = $1 and t.kind = 'refresh' and t.expires_at > now()`,
        [hashHex(form.get("refresh_token") ?? "")],
      );
      const r = row.rows[0];
      if (!r || r.revoked_at !== null || r.client_id !== clientId) throw new OAuthError(400, "invalid_grant", "The refresh token is invalid");
      if (r.used_at !== null) {
        await revokeGrant(pool, r.grant_id);
        throw new OAuthError(400, "invalid_grant", "The refresh token was already used; the grant is revoked");
      }
      await pool.query("update oauth_tokens set used_at = now() where token_hash = $1", [hashHex(form.get("refresh_token") ?? "")]);
      return issueTokens(pool, r.grant_id);
    }
    default:
      throw new OAuthError(400, "unsupported_grant_type", "grant_type must be authorization_code or refresh_token");
  }
}

async function introspect(pool: pg.Pool, form: URLSearchParams): Promise<Record<string, unknown>> {
  const row = await pool.query<{ id: string; user_id: string; client_id: string; scope: string; resource: string; expires_at: Date }>(
    `select g.id, g.user_id, g.client_id, g.scope, g.resource, t.expires_at from oauth_tokens t join oauth_grants g on g.id = t.grant_id
      where t.token_hash = $1 and t.kind = 'access' and t.expires_at > now() and g.revoked_at is null`,
    [hashHex(form.get("token") ?? "")],
  );
  const r = row.rows[0];
  if (!r) return { active: false };
  await pool.query("update oauth_grants set last_used_at = now() where id = $1", [r.id]);
  const service = serviceTokenFor(r.id, r.user_id);
  return {
    active: true,
    sub: r.user_id,
    client_id: r.client_id,
    scope: r.scope,
    aud: r.resource,
    exp: Math.floor(r.expires_at.getTime() / 1000),
    grant_id: r.id,
    season_token: service.token,
    season_token_exp: Math.floor(service.expiresAt / 1000),
  };
}

function secretOk(req: IncomingMessage): boolean {
  const given = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
  return timingSafeEqual(sha256(given), sha256(SECRET));
}

function metadata(): Record<string, unknown> {
  return {
    issuer: ISSUER,
    authorization_endpoint: `${BASE}/oauth/authorize`,
    token_endpoint: `${BASE}/oauth/token`,
    registration_endpoint: `${BASE}/oauth/register`,
    revocation_endpoint: `${BASE}/oauth/revoke`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/* ------------------------------------------------------------------ routes */

const PUBLIC_CORS_PATHS = new Set(["/.well-known/oauth-authorization-server", "/oauth/token", "/oauth/register", "/oauth/revoke"]);

/** Serves the OAuth routes and `/me/oauth-grants`; false for any other path or while OAuth is off. */
export async function handleOAuth(pool: pg.Pool, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  if (!oauthEnabled) return false;
  const url = new URL(req.url ?? "/", "http://season");
  const path = url.pathname;
  const grants = /^\/me\/oauth-grants(?:\/([^/]+))?$/.exec(path);
  if (!PUBLIC_CORS_PATHS.has(path) && !path.startsWith("/oauth/") && !grants) return false;
  const cors = PUBLIC_CORS_PATHS.has(path) ? CORS : {};
  try {
    if (req.method === "OPTIONS" && PUBLIC_CORS_PATHS.has(path)) {
      res.writeHead(204, { ...CORS, "Access-Control-Allow-Methods": "GET, POST", "Access-Control-Allow-Headers": "Content-Type, MCP-Protocol-Version", "Access-Control-Max-Age": "86400" });
      res.end();
      return true;
    }
    const route = `${req.method} ${grants ? (grants[1] ? "/me/oauth-grants/:id" : "/me/oauth-grants") : path}`;
    switch (route) {
      case "GET /.well-known/oauth-authorization-server":
        json(res, 200, metadata(), { ...CORS, "Cache-Control": "public, max-age=3600" });
        return true;
      case "GET /oauth/authorize":
        await authorizeGet(pool, req, res, url);
        return true;
      case "POST /oauth/authorize":
        await authorizePost(pool, req, res);
        return true;
      case "POST /oauth/token":
        json(res, 200, await token(pool, await readForm(req)), cors);
        return true;
      case "POST /oauth/register":
        json(res, 201, await register(pool, await readJson(req)), cors);
        return true;
      case "POST /oauth/revoke": {
        const form = await readForm(req);
        const row = await pool.query<{ grant_id: string; kind: string }>("select grant_id, kind from oauth_tokens where token_hash = $1", [
          hashHex(form.get("token") ?? ""),
        ]);
        const r = row.rows[0];
        if (r?.kind === "refresh") await revokeGrant(pool, r.grant_id);
        else if (r) await pool.query("delete from oauth_tokens where token_hash = $1", [hashHex(form.get("token") ?? "")]);
        res.writeHead(200, { ...cors, "Cache-Control": "no-store" });
        res.end();
        return true;
      }
      case "POST /oauth/introspect": {
        if (!secretOk(req)) throw new OAuthError(401, "invalid_client", "Introspection is for the MCP server only");
        json(res, 200, await introspect(pool, await readForm(req)));
        return true;
      }
      case "GET /me/oauth-grants":
      case "DELETE /me/oauth-grants/:id": {
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
        const userId = bearer?.startsWith("sst_") ? null : await userOfRequest(pool, req);
        if (!userId) throw new OAuthError(401, "unauthorized", "Sign in to manage connected apps");
        if (route.startsWith("GET")) {
          const rows = await pool.query<{ id: string; client_id: string; client_name: string; scope: string; created_at: Date; last_used_at: Date | null }>(
            `select id, client_id, client_name, scope, created_at, last_used_at from oauth_grants
              where user_id = $1 and revoked_at is null order by created_at desc`,
            [userId],
          );
          json(res, 200, {
            items: rows.rows.map((g) => ({
              id: g.id,
              clientId: g.client_id,
              clientName: g.client_name,
              scope: g.scope,
              createdAt: g.created_at.toISOString(),
              lastUsedAt: g.last_used_at?.toISOString() ?? null,
            })),
          });
          return true;
        }
        const id = grants![1]!;
        const owned = await pool.query("select 1 from oauth_grants where id = $1 and user_id = $2 and revoked_at is null", [id, userId]);
        if (owned.rowCount === 0) throw new OAuthError(404, "not_found", "No such connected app");
        await revokeGrant(pool, id);
        res.writeHead(204);
        res.end();
        return true;
      }
      default:
        json(res, 404, { error: "not_found" });
        return true;
    }
  } catch (error) {
    if (error instanceof OAuthError) json(res, error.status, { error: error.code, error_description: error.message }, cors);
    else {
      console.error(`${req.method} ${path}`, error);
      json(res, 500, { error: "server_error" }, cors);
    }
    return true;
  }
}
