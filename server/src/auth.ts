/**
 * Accounts and sessions (docs/BACKEND.md §4.2). The ChloroFilOS contract leaves sign-in to the app;
 * these `/auth/*` routes are Season's own:
 *
 * - `GET  /auth/config`  → `{ signup, oidc: { enabled, name } }` for the sign-in screen.
 * - `POST /auth/signup`  `{ email, password, name }` → session (open when `SEASON_SIGNUP=open`, or
 *   for the very first user).
 * - `POST /auth/login`   `{ email, password, bearer? }` → session cookie; with `bearer: true` also
 *   `{ token }` for API clients (`Authorization: Bearer <token>`).
 * - `POST /auth/logout`  ends the current session.
 * - `GET  /auth/oidc/authorize?returnTo=/` → the provider; `GET /auth/oidc/callback` → session,
 *   redirect to `returnTo`. Enabled by `SEASON_OIDC_ISSUER`, `_CLIENT_ID`, `_CLIENT_SECRET`,
 *   `_REDIRECT_URI` (and optional `_NAME`). Users are matched by (issuer, sub), then by verified email.
 *
 * Sessions are random 32-byte tokens; only their SHA-256 is stored. Passwords use scrypt.
 * A user's first sign-in provisions an empty workspace (root + owner grant); the client seeds it.
 */
import { createHash, randomBytes, randomUUID, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import type pg from "pg";
import { hasAnyWorkspace, provisionWorkspace, setDirectory } from "./engine.mjs";
import { flush } from "./persist.ts";
import { serviceTokenUser } from "./serviceTokens.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;

export const AUTH_SCHEMA = `
create table if not exists users (
  id text primary key,
  email text unique,
  name text not null,
  avatar_url text,
  password_hash text,
  oidc_issuer text,
  oidc_sub text,
  created_at timestamptz not null default now(),
  unique (oidc_issuer, oidc_sub)
);
create table if not exists sessions (
  token_hash text primary key,
  user_id text not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sessions_by_user on sessions (user_id);
`;

const COOKIE = "season_session";
const SESSION_DAYS = Number(process.env.SEASON_SESSION_DAYS ?? 30);
const SECURE_COOKIE = process.env.SEASON_COOKIE_SECURE === "true";
const SIGNUP_OPEN = process.env.SEASON_SIGNUP === "open";
const FIRST_WORKSPACE_TITLE = "Season";
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MIN_PASSWORD = 10;

interface User {
  id: string;
  email: string | null;
  name: string;
  avatarUrl: string | null;
}

/** The user directory the engine reads (names, emails, email principals). */
const users = new Map<string, User>();
const byEmail = new Map<string, string>();

function remember(u: User): void {
  users.set(u.id, u);
  if (u.email) byEmail.set(u.email.toLowerCase(), u.id);
}

type Row = { id: string; email: string | null; name: string; avatar_url: string | null };
const toUser = (r: Row): User => ({ id: r.id, email: r.email, name: r.name, avatarUrl: r.avatar_url });

export async function initAuth(pool: pg.Pool): Promise<void> {
  await pool.query(AUTH_SCHEMA);
  const rows = await pool.query<Row>("select id, email, name, avatar_url from users");
  for (const r of rows.rows) remember(toUser(r));
  setDirectory({
    nameOf: (id: string) => users.get(id)?.name ?? id,
    emailOf: (id: string) => users.get(id)?.email ?? undefined,
    userIdByEmail: (email: string) => byEmail.get(email.toLowerCase()),
    groupMembers: () => [],
  });
  await pool.query("delete from sessions where expires_at < now()");
}

export const SESSION_MAX_AGE = SESSION_DAYS * 86400;
export const oidcSignIn = () => (oidcEnabled ? OIDC.name : null);

/* ------------------------------------------------------------------ passwords */

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("base64url")}$${key.toString("base64url")}`;
}

export async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  const parts = stored?.split("$");
  if (!parts || parts.length !== 6 || parts[0] !== "scrypt") {
    // Same cost whether or not the account exists.
    await scrypt(password, randomBytes(16), 32, { N: 16384, r: 8, p: 1 });
    return false;
  }
  const [, n, r, p, salt, hash] = parts as [string, string, string, string, string, string];
  const expected = Buffer.from(hash, "base64url");
  const key = await scrypt(password, Buffer.from(salt, "base64url"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
  });
  return timingSafeEqual(key, expected);
}

/* ------------------------------------------------------------------ sessions */

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export async function newSession(pool: pg.Pool, userId: string): Promise<string> {
  const token = randomBytes(32).toString("base64url");
  await pool.query(
    "insert into sessions (token_hash, user_id, expires_at) values ($1, $2, now() + make_interval(days => $3))",
    [tokenHash(token), userId, SESSION_DAYS],
  );
  return token;
}

export function cookieOf(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=");
  }
  return undefined;
}

function bearerOf(req: IncomingMessage): string | undefined {
  return /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
}

/** Short cache so every API request does not hit the sessions table. */
const sessionCache = new Map<string, { userId: string | null; until: number }>();
const CACHE_MS = 30_000;

/** A user's name and email, from the directory. */
export function userById(id: string): User | undefined {
  return users.get(id);
}

/** The signed-in user of `req` (cookie, session bearer, or an OAuth grant's service token), else null. */
export async function userOfRequest(pool: pg.Pool, req: IncomingMessage): Promise<string | null> {
  const token = bearerOf(req) ?? cookieOf(req);
  if (!token) return null;
  if (token.startsWith("sst_")) return serviceTokenUser(token);
  const h = tokenHash(token);
  const hit = sessionCache.get(h);
  if (hit && hit.until > Date.now()) return hit.userId;
  const row = await pool.query<{ user_id: string }>(
    "select user_id from sessions where token_hash = $1 and expires_at > now()",
    [h],
  );
  const userId = row.rows[0]?.user_id ?? null;
  sessionCache.set(h, { userId, until: Date.now() + CACHE_MS });
  return userId;
}

export function sessionCookie(token: string, maxAgeSeconds: number): string {
  return [
    `${COOKIE}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSeconds}`,
    ...(SECURE_COOKIE ? ["Secure"] : []),
  ].join("; ");
}

/* ------------------------------------------------------------------ accounts */

/** Creates a user; their first workspace is provisioned and flushed before this returns. */
async function createUser(
  pool: pg.Pool,
  fields: { email: string | null; name: string; passwordHash?: string; issuer?: string; sub?: string },
): Promise<User> {
  const id = randomUUID();
  const r = await pool.query<Row>(
    `insert into users (id, email, name, password_hash, oidc_issuer, oidc_sub)
     values ($1, $2, $3, $4, $5, $6) returning id, email, name, avatar_url`,
    [id, fields.email, fields.name, fields.passwordHash ?? null, fields.issuer ?? null, fields.sub ?? null],
  );
  const user = toUser(r.rows[0]!);
  remember(user);
  await ensureWorkspace(pool, user.id);
  return user;
}

/** Provisions an empty workspace for a user who reaches none (BACKEND.md §4.2). */
export async function ensureWorkspace(pool: pg.Pool, userId: string): Promise<void> {
  if (hasAnyWorkspace(userId)) return;
  provisionWorkspace(userId, FIRST_WORKSPACE_TITLE);
  await flush(pool);
}

async function userCount(pool: pg.Pool): Promise<number> {
  const r = await pool.query<{ n: string }>("select count(*) as n from users");
  return Number(r.rows[0]!.n);
}

/* ------------------------------------------------------------------ OIDC */

const OIDC = {
  issuer: process.env.SEASON_OIDC_ISSUER,
  clientId: process.env.SEASON_OIDC_CLIENT_ID,
  clientSecret: process.env.SEASON_OIDC_CLIENT_SECRET,
  redirectUri: process.env.SEASON_OIDC_REDIRECT_URI,
  name: process.env.SEASON_OIDC_NAME ?? "SSO",
};
const oidcEnabled = !!(OIDC.issuer && OIDC.clientId && OIDC.redirectUri);
type OidcClient = typeof import("openid-client");
let oidcConfig: Promise<{ lib: OidcClient; config: import("openid-client").Configuration }> | undefined;

function oidc() {
  oidcConfig ??= (async () => {
    const lib = await import("openid-client");
    const config = await lib.discovery(new URL(OIDC.issuer!), OIDC.clientId!, OIDC.clientSecret);
    return { lib, config };
  })();
  return oidcConfig;
}

/** Pending authorizations: state → PKCE verifier, nonce, where to go after. Ten minutes. */
const pending = new Map<string, { verifier: string; nonce: string; returnTo: string; until: number }>();

/** Only same-site paths: never redirect to another origin after sign-in. */
const safeReturn = (to: string | null) => (to && /^\/(?!\/)/.test(to) ? to : "/");

/* ------------------------------------------------------------------ routes */

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64 * 1024) throw new HttpError(413, "Body too large");
    chunks.push(c as Buffer);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {}
  throw new HttpError(400, "Body must be a JSON object");
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** Serves `/auth/*`; returns false for any other path. */
export async function handleAuth(pool: pg.Pool, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://season");
  if (!url.pathname.startsWith("/auth/")) return false;
  const route = `${req.method} ${url.pathname}`;
  try {
    switch (route) {
      case "GET /auth/config":
        json(res, 200, {
          signup: SIGNUP_OPEN || (await userCount(pool)) === 0,
          oidc: { enabled: oidcEnabled, name: OIDC.name },
        });
        return true;

      case "POST /auth/signup": {
        if (!SIGNUP_OPEN && (await userCount(pool)) > 0) throw new HttpError(403, "Sign-up is closed");
        const body = await readJson(req);
        const email = str(body.email).trim().toLowerCase();
        const name = str(body.name).trim() || email.split("@")[0]!;
        const password = str(body.password);
        if (!EMAIL.test(email)) throw new HttpError(400, "A valid email is required");
        if (password.length < MIN_PASSWORD) {
          throw new HttpError(400, `The password needs at least ${MIN_PASSWORD} characters`);
        }
        if (byEmail.has(email)) throw new HttpError(409, "An account with this email exists");
        const user = await createUser(pool, { email, name, passwordHash: await hashPassword(password) });
        const token = await newSession(pool, user.id);
        json(res, 201, { user, ...(body.bearer === true ? { token } : {}) }, {
          "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400),
        });
        return true;
      }

      case "POST /auth/login": {
        const body = await readJson(req);
        const email = str(body.email).trim().toLowerCase();
        const row = await pool.query<Row & { password_hash: string | null }>(
          "select id, email, name, avatar_url, password_hash from users where email = $1",
          [email],
        );
        const found = row.rows[0];
        if (!(await checkPassword(str(body.password), found?.password_hash ?? null)) || !found) {
          throw new HttpError(401, "Wrong email or password");
        }
        await ensureWorkspace(pool, found.id);
        const token = await newSession(pool, found.id);
        json(res, 200, { user: toUser(found), ...(body.bearer === true ? { token } : {}) }, {
          "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400),
        });
        return true;
      }

      case "POST /auth/logout": {
        const token = bearerOf(req) ?? cookieOf(req);
        if (token) {
          await pool.query("delete from sessions where token_hash = $1", [tokenHash(token)]);
          sessionCache.delete(tokenHash(token));
        }
        res.writeHead(204, { "Set-Cookie": sessionCookie("", 0) });
        res.end();
        return true;
      }

      case "GET /auth/oidc/authorize": {
        if (!oidcEnabled) throw new HttpError(404, "OIDC is not configured");
        const { lib, config } = await oidc();
        const verifier = lib.randomPKCECodeVerifier();
        const state = lib.randomState();
        const nonce = lib.randomNonce();
        pending.set(state, {
          verifier,
          nonce,
          returnTo: safeReturn(url.searchParams.get("returnTo")),
          until: Date.now() + 600_000,
        });
        const target = lib.buildAuthorizationUrl(config, {
          redirect_uri: OIDC.redirectUri!,
          scope: "openid email profile",
          code_challenge: await lib.calculatePKCECodeChallenge(verifier),
          code_challenge_method: "S256",
          state,
          nonce,
        });
        res.writeHead(302, { Location: target.href, "Cache-Control": "no-store" });
        res.end();
        return true;
      }

      case "GET /auth/oidc/callback": {
        if (!oidcEnabled) throw new HttpError(404, "OIDC is not configured");
        const state = url.searchParams.get("state") ?? "";
        const p = pending.get(state);
        pending.delete(state);
        if (!p || p.until < Date.now()) throw new HttpError(400, "Sign-in expired; start again");
        const { lib, config } = await oidc();
        const current = new URL(OIDC.redirectUri!);
        current.search = url.search;
        const tokens = await lib.authorizationCodeGrant(config, current, {
          pkceCodeVerifier: p.verifier,
          expectedState: state,
          expectedNonce: p.nonce,
        });
        const claims = tokens.claims();
        if (!claims) throw new HttpError(400, "The provider sent no ID token");
        const issuer = String(claims.iss);
        const sub = String(claims.sub);
        const email = typeof claims.email === "string" ? claims.email.toLowerCase() : null;
        const verified = claims.email_verified === true;
        const name = typeof claims.name === "string" && claims.name ? claims.name : (email ?? sub);
        let userId = (
          await pool.query<{ id: string }>("select id from users where oidc_issuer = $1 and oidc_sub = $2", [issuer, sub])
        ).rows[0]?.id;
        if (!userId && email && verified && byEmail.has(email)) {
          userId = byEmail.get(email)!;
          await pool.query("update users set oidc_issuer = $1, oidc_sub = $2 where id = $3", [issuer, sub, userId]);
        }
        if (!userId) {
          const taken = email !== null && byEmail.has(email);
          userId = (await createUser(pool, { email: taken ? null : email, name, issuer, sub })).id;
        } else {
          await ensureWorkspace(pool, userId);
        }
        const token = await newSession(pool, userId);
        res.writeHead(302, {
          Location: p.returnTo,
          "Set-Cookie": sessionCookie(token, SESSION_DAYS * 86400),
          "Cache-Control": "no-store",
        });
        res.end();
        return true;
      }

      default:
        json(res, 404, { error: "Not found" });
        return true;
    }
  } catch (error) {
    if (error instanceof HttpError) json(res, error.status, { error: error.message });
    else {
      console.error(route, error);
      json(res, 500, { error: "Server error" });
    }
    return true;
  }
}
