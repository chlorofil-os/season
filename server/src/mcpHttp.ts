/**
 * Season backend MCP server, Streamable HTTP transport (docs/BACKEND.md §4.7). Its own process, a
 * client of the API server like the stdio one, so the API server stays the only database writer.
 *
 * - One endpoint (`SEASON_MCP_PATH`, default `/mcp`): `POST` one JSON-RPC message, answered with
 *   `application/json` (never an event stream), `202` and no body for a notification. Other methods
 *   are `405`. There are no sessions: every call is stateless, so no `Mcp-Session-Id` is issued.
 * - Both protocol eras (`src/mcp/protocol.ts`). A modern request must carry `MCP-Protocol-Version`,
 *   `Mcp-Method` and, for `tools/call`, `Mcp-Name`, each matching the body, else `400` / `-32020`. A
 *   legacy request's `MCP-Protocol-Version`, when present, must be a legacy version.
 * - Auth, two modes:
 *   - OAuth (`SEASON_OAUTH_ISSUER` set; BACKEND.md §4.8): the MCP server is an OAuth protected
 *     resource. It serves Protected Resource Metadata (RFC 9728) at
 *     `/.well-known/oauth-protected-resource[/<path>]`, answers `401` with
 *     `WWW-Authenticate: Bearer resource_metadata=…`, and accepts only access tokens the API's
 *     authorization server issued for `SEASON_MCP_RESOURCE`. It checks each with the API's internal
 *     introspection (`SEASON_MCP_SECRET`, cached up to five minutes) and calls the API with the
 *     grant's service token from that answer, never with the client's token.
 *   - Header (no issuer): `Authorization: Bearer <Season token>`, the API's own bearer tokens
 *     (e.g. `POST /auth/login` with `bearer: true`), checked with `GET /me` and passed to the API.
 * - `Origin`: a request that sends one must name an origin in `SEASON_MCP_ALLOWED_ORIGINS`, else
 *   `403` (DNS-rebinding guard). Clients outside a browser send none.
 * - Workspace: `?workspace=<id>` on the endpoint URL; default the user's first.
 *
 *   SEASON_API_URL=http://127.0.0.1:4011 SEASON_MCP_PORT=4015 node src/mcpHttp.ts
 */
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ApiError, callTool, listTools, whoAmI, type Connection } from "./mcp/contract.ts";
import {
  dispatch,
  ERR,
  errorReply,
  isRequestShape,
  LEGACY_VERSIONS,
  modernVersionOf,
  type Reply,
} from "./mcp/protocol.ts";
import { loadRuntime } from "./mcp/runtime.ts";

const API = process.env.SEASON_API_URL ?? "http://127.0.0.1:4011";
const PATH = process.env.SEASON_MCP_PATH ?? "/mcp";
const PORT = Number(process.env.SEASON_MCP_PORT ?? 4015);
const HOST = process.env.SEASON_MCP_HOST ?? "127.0.0.1";
const ORIGINS = new Set(
  (process.env.SEASON_MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
);
const MAX_BODY = 1024 * 1024;
const TOKEN_TTL_MS = 60_000;
const INTROSPECT_TTL_MS = 300_000;

const ISSUER = (process.env.SEASON_OAUTH_ISSUER ?? "").replace(/\/$/, "");
const OAUTH = ISSUER !== "";
const RESOURCE = process.env.SEASON_MCP_RESOURCE ?? `${ISSUER}/mcp`;
const SECRET = process.env.SEASON_MCP_SECRET ?? "";
const RESOURCE_PATH = OAUTH ? new URL(RESOURCE).pathname.replace(/\/$/, "") : "";
const PRM_PATH = "/.well-known/oauth-protected-resource";
const PRM_URL = OAUTH ? `${new URL(RESOURCE).origin}${PRM_PATH}${RESOURCE_PATH}` : "";
if (OAUTH && SECRET.length < 16) throw new Error("SEASON_OAUTH_ISSUER needs SEASON_MCP_SECRET (16+ characters)");

const runtime = await loadRuntime();

/** A resource URI for comparison: no query, fragment or trailing slash. */
function canonical(uri: unknown): string | null {
  if (typeof uri !== "string") return null;
  try {
    const u = new URL(uri);
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/$/, "")}`;
  } catch {
    return null;
  }
}

/** Introspected access tokens (sha256 → the grant's service token and how long to trust it). */
const introspected = new Map<string, { serviceToken: string; until: number }>();

/** The service token an OAuth access token stands for, or null when it is not active for this resource. */
async function introspect(token: string, fresh: boolean): Promise<string | null> {
  const key = createHash("sha256").update(token).digest("hex");
  const hit = introspected.get(key);
  if (!fresh && hit && hit.until > Date.now()) return hit.serviceToken;
  introspected.delete(key);
  if (!token.startsWith("mat_")) return null;
  const res = await fetch(`${API.replace(/\/$/, "")}/oauth/introspect`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });
  if (!res.ok) throw new Error(`introspection failed: ${res.status}`);
  const answer = (await res.json()) as { active?: boolean; aud?: unknown; exp?: number; season_token?: string; season_token_exp?: number };
  if (answer.active !== true || canonical(answer.aud) !== canonical(RESOURCE) || !answer.season_token) return null;
  const until = Math.min(Date.now() + INTROSPECT_TTL_MS, (answer.exp ?? 0) * 1000, (answer.season_token_exp ?? 0) * 1000 - 60_000);
  if (introspected.size > 10_000) introspected.clear();
  introspected.set(key, { serviceToken: answer.season_token, until });
  return answer.season_token;
}

/** The token to call the API with for a client's bearer token, or null to answer 401. */
async function credentialFor(token: string, fresh = false): Promise<string | null> {
  if (OAUTH) return introspect(token, fresh);
  return (await tokenOk({ api: API, token, workspace: "" })) ? token : null;
}

/** Tokens the API accepted recently (sha256 → expiry), so a busy client costs one `GET /me` a minute. */
const accepted = new Map<string, number>();

async function tokenOk(conn: Connection): Promise<boolean> {
  const key = createHash("sha256").update(conn.token).digest("hex");
  const until = accepted.get(key);
  if (until !== undefined && until > Date.now()) return true;
  try {
    await whoAmI(conn);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return false;
    throw error;
  }
  if (accepted.size > 10_000) accepted.clear();
  accepted.set(key, Date.now() + TOKEN_TTL_MS);
  return true;
}

function sendJson(res: ServerResponse, reply: Reply): void {
  if (!reply.message) {
    res.writeHead(reply.status).end();
    return;
  }
  res.writeHead(reply.status, { "Content-Type": "application/json" }).end(JSON.stringify(reply.message));
}

function unauthorized(res: ServerResponse, tokenGiven = false): void {
  const challenge = OAUTH
    ? `Bearer resource_metadata="${PRM_URL}", scope="season"${tokenGiven ? ', error="invalid_token"' : ""}`
    : 'Bearer realm="season"';
  const message = OAUTH ? "Connect with OAuth: an access token for this server is required" : "A Season bearer token is required (Authorization: Bearer <token>)";
  res.writeHead(401, { "WWW-Authenticate": challenge, "Content-Type": "application/json" }).end(JSON.stringify({ error: message }));
}

/** Protected Resource Metadata (RFC 9728). */
function resourceMetadata(res: ServerResponse): void {
  res
    .writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=3600" })
    .end(
      JSON.stringify({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: ["season"],
        bearer_methods_supported: ["header"],
        resource_name: "Season",
      }),
    );
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Why a request's headers do not match its body (`-32020`), or null. */
function headerProblem(req: IncomingMessage, msg: { method: string; params?: Record<string, unknown> }, version: string | undefined): string | null {
  const header = (name: string) => {
    const v = req.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  const sent = header("mcp-protocol-version");
  if (version === undefined) {
    if (sent !== undefined && !(LEGACY_VERSIONS as readonly string[]).includes(sent)) {
      return `MCP-Protocol-Version ${sent} is not a version this server negotiates with initialize`;
    }
    return null;
  }
  if (sent !== version) return `Header mismatch: MCP-Protocol-Version '${sent ?? ""}' does not match body value '${version}'`;
  const method = header("mcp-method");
  if (method !== msg.method) return `Header mismatch: Mcp-Method '${method ?? ""}' does not match body value '${msg.method}'`;
  if (msg.method === "tools/call") {
    const name = header("mcp-name");
    const body = msg.params?.["name"];
    if (name !== body) return `Header mismatch: Mcp-Name '${name ?? ""}' does not match body value '${String(body)}'`;
  }
  return null;
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", "http://mcp.invalid");
  if (OAUTH && req.method === "GET" && (url.pathname === PRM_PATH || url.pathname === `${PRM_PATH}${RESOURCE_PATH}`)) {
    return resourceMetadata(res);
  }
  if (url.pathname !== PATH) {
    res.writeHead(404).end();
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "POST" }).end();
    return;
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !ORIGINS.has(origin)) {
    res.writeHead(403).end();
    return;
  }
  const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
  if (!token) return unauthorized(res);

  const body = await readBody(req);
  if (body === null) return sendJson(res, errorReply(413, null, ERR.invalidRequest, "Body too large"));
  let msg: unknown;
  try {
    msg = JSON.parse(body);
  } catch {
    return sendJson(res, errorReply(400, null, ERR.parse, "Parse error"));
  }
  if (Array.isArray(msg)) return sendJson(res, errorReply(400, null, ERR.invalidRequest, "Batches are not supported"));
  if (isRequestShape(msg)) {
    const version = modernVersionOf(msg);
    const problem = headerProblem(req, msg, version);
    if (problem) {
      const id = msg.id ?? null;
      return sendJson(res, errorReply(400, id, version === undefined ? ERR.invalidRequest : ERR.headerMismatch, problem));
    }
  }
  const credential = await credentialFor(token);
  if (!credential) return unauthorized(res, true);
  const conn: Connection = { api: API, token: credential, workspace: url.searchParams.get("workspace") ?? "" };

  const unauth = (e: unknown) => e instanceof ApiError && e.status === 401;
  const run = async (name: string, args: unknown) => {
    try {
      return await callTool(runtime, conn, name, args);
    } catch (error) {
      if (!OAUTH || !unauth(error)) throw error;
      const again = await credentialFor(token, true);
      if (!again) throw error;
      return callTool(runtime, { ...conn, token: again }, name, args);
    }
  };
  try {
    const reply = await dispatch(msg, { listTools: () => listTools(runtime), callTool: run }, unauth);
    sendJson(res, reply);
  } catch (error) {
    if (unauth(error)) return unauthorized(res, true);
    throw error;
  }
}

const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    console.error(error);
    if (!res.headersSent) sendJson(res, errorReply(500, null, ERR.internal, "Server error"));
    else res.end();
  });
});

server.listen(PORT, HOST, () => {
  const address = server.address();
  const shown = typeof address === "object" && address ? address.port : PORT;
  console.log(`listening http://${HOST}:${shown}${PATH} api=${API}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
