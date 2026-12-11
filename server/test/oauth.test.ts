/** OAuth for the MCP server (BACKEND.md §4.8): discovery, sign-in and consent, PKCE, tokens, no passthrough. */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp, startServer, wipeDatabase, type Client, type Server } from "./helpers.ts";

const MCP_HTTP = fileURLToPath(new URL("../src/mcpHttp.ts", import.meta.url));
const BUILD = fileURLToPath(new URL("../../scripts/build-runtime.mjs", import.meta.url));
const SECRET = "test-secret-0123456789abcdef";
const PASSWORD = "correct horse battery";

let api: Server;
let owner: Client;
let mcp: ChildProcessWithoutNullStreams;
let clientSite: HttpServer;
let apiUrl = "";
let mcpUrl = "";
let siteUrl = "";
let log = "";

async function freePort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

const field = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1] ?? "";

const form = (data: Record<string, string>) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(data).toString(),
  redirect: "manual" as const,
});

/** Runs the browser part: sign in on Season's page, then allow or deny; the redirect URL it ends on. */
async function authorize(clientId: string, redirectUri: string, challenge: string, decision: "allow" | "deny" = "allow"): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-1",
    scope: "season",
    resource: `${mcpUrl}/mcp`,
  });
  const login = await fetch(`${apiUrl}/oauth/authorize?${query}`, { redirect: "manual" });
  expect(login.status).toBe(200);
  const loginHtml = await login.text();
  expect(loginHtml).toContain("Sign in to Season");
  const wrong = await fetch(
    `${apiUrl}/oauth/authorize`,
    form({ action: "login", req: field(loginHtml, "req"), csrf: field(loginHtml, "csrf"), email: "owner@example.org", password: "not the password" }),
  );
  expect(wrong.status).toBe(401);
  const wrongHtml = await wrong.text();
  expect(wrongHtml).toContain("Wrong email or password.");
  expect(wrongHtml).toContain('value="owner@example.org"');
  const signedIn = await fetch(
    `${apiUrl}/oauth/authorize`,
    form({ action: "login", req: field(loginHtml, "req"), csrf: field(loginHtml, "csrf"), email: "owner@example.org", password: PASSWORD }),
  );
  expect(signedIn.status).toBe(303);
  const cookie = /season_session=[^;]+/.exec(signedIn.headers.get("set-cookie") ?? "")![0];
  const consent = await fetch(`${apiUrl}${signedIn.headers.get("location")}`, { headers: { Cookie: cookie }, redirect: "manual" });
  const consentHtml = await consent.text();
  expect(consentHtml).toContain("Allow");
  const done = await fetch(`${apiUrl}/oauth/authorize`, {
    ...form({ action: decision, req: field(consentHtml, "req"), csrf: field(consentHtml, "csrf") }),
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
  });
  expect(done.status).toBe(303);
  return new URL(done.headers.get("location")!);
}

async function exchange(clientId: string, redirectUri: string, code: string, verifier: string) {
  const res = await fetch(`${apiUrl}/oauth/token`, form({ grant_type: "authorization_code", client_id: clientId, redirect_uri: redirectUri, code, code_verifier: verifier, resource: `${mcpUrl}/mcp` }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

async function refresh(clientId: string, refreshToken: string) {
  const res = await fetch(`${apiUrl}/oauth/token`, form({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken }));
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

let rpcId = 1;
async function mcpCall(token: string | null, method: string, params: Record<string, unknown> = {}) {
  const res = await fetch(`${mcpUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method, params }),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
}

beforeAll(async () => {
  const built = spawnSync(process.execPath, [BUILD], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(`runtime build failed\n${built.stderr}`);
  const [apiPort, mcpPort] = [await freePort(), await freePort()];
  apiUrl = `http://127.0.0.1:${apiPort}`;
  mcpUrl = `http://127.0.0.1:${mcpPort}`;
  clientSite = createServer((req, res) => {
    if (req.url === "/client.json") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ client_id: `${siteUrl}/client.json`, client_name: "Metadata Client", redirect_uris: [`${siteUrl}/cb`] }));
    } else res.writeHead(404).end();
  });
  await new Promise<void>((r) => clientSite.listen(0, "127.0.0.1", r));
  siteUrl = `http://127.0.0.1:${(clientSite.address() as AddressInfo).port}`;

  await wipeDatabase();
  api = await startServer({
    PORT: String(apiPort),
    SEASON_SIGNUP: "open",
    SEASON_OAUTH_ISSUER: apiUrl,
    SEASON_OAUTH_BASE: apiUrl,
    SEASON_MCP_RESOURCE: `${mcpUrl}/mcp`,
    SEASON_MCP_SECRET: SECRET,
    SEASON_OAUTH_ALLOW_PRIVATE_CLIENTS: "true",
  });
  owner = await signUp(api, "owner@example.org", "Owner");
  mcp = spawn(process.execPath, [MCP_HTTP], {
    env: {
      ...process.env,
      SEASON_API_URL: apiUrl,
      SEASON_MCP_PORT: String(mcpPort),
      SEASON_OAUTH_ISSUER: apiUrl,
      SEASON_MCP_RESOURCE: `${mcpUrl}/mcp`,
      SEASON_MCP_SECRET: SECRET,
    },
  });
  mcp.stderr.on("data", (b: Buffer) => (log += b.toString()));
  await new Promise<void>((resolve, reject) => {
    mcp.stdout.on("data", (b: Buffer) => {
      log += b.toString();
      if (log.includes("listening")) resolve();
    });
    mcp.on("exit", (code) => reject(new Error(`mcpHttp exited ${code}\n${log}`)));
  });
}, 60_000);

afterAll(async () => {
  mcp?.kill();
  clientSite?.close();
  await api?.stop();
});

describe("OAuth for the MCP server", () => {
  const redirectUri = "http://127.0.0.1:33333/callback";
  let clientId = "";
  let tokens: Record<string, any> = {};

  it("points an unauthenticated client at its metadata, and the metadata at the authorization server", async () => {
    const res = await mcpCall(null, "tools/list");
    expect(res.status).toBe(401);
    const challenge = res.headers.get("www-authenticate")!;
    const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge)![1]!;
    expect(prmUrl).toBe(`${mcpUrl}/.well-known/oauth-protected-resource/mcp`);
    const prm = await (await fetch(prmUrl)).json();
    expect(prm).toMatchObject({ resource: `${mcpUrl}/mcp`, authorization_servers: [apiUrl] });
    const as = await (await fetch(`${apiUrl}/.well-known/oauth-authorization-server`)).json();
    expect(as).toMatchObject({
      issuer: apiUrl,
      authorization_endpoint: `${apiUrl}/oauth/authorize`,
      token_endpoint: `${apiUrl}/oauth/token`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    });
  });

  it("registers a public client (RFC 7591)", async () => {
    const res = await fetch(`${apiUrl}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Test Agent", redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none" }),
    });
    expect(res.status).toBe(201);
    clientId = (await res.json()).client_id;
    const bad = await fetch(`${apiUrl}/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://evil.example/cb"] }),
    });
    expect(bad.status).toBe(400);
  });

  it("signs in, asks consent, and issues tokens for a code with the right PKCE verifier only", async () => {
    const { verifier, challenge } = pkce();
    const back = await authorize(clientId, redirectUri, challenge);
    expect(back.origin + back.pathname).toBe(redirectUri);
    expect(back.searchParams.get("state")).toBe("st-1");
    expect(back.searchParams.get("iss")).toBe(apiUrl);
    const code = back.searchParams.get("code")!;
    const wrong = await exchange(clientId, redirectUri, code, pkce().verifier);
    expect(wrong.body.error).toBe("invalid_grant");
    const { verifier: v2, challenge: c2 } = pkce();
    const code2 = (await authorize(clientId, redirectUri, c2)).searchParams.get("code")!;
    const ok = await exchange(clientId, redirectUri, code2, v2);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ token_type: "Bearer", scope: "season" });
    expect(ok.body.access_token).toMatch(/^mat_/);
    tokens = ok.body;
    const reused = await exchange(clientId, redirectUri, code2, v2);
    expect(reused.body.error).toBe("invalid_grant");
    expect(verifier).not.toBe(v2);
  });

  it("the access token works on the MCP server, which acts as the user", async () => {
    const created = await mcpCall(tokens.access_token, "tools/call", {
      name: "workspace.card.create",
      arguments: { parentId: "root", type: "season-list", title: "Via OAuth" },
    });
    expect(created.status).toBe(200);
    expect(created.json.result.isError).toBeUndefined();
    const ws = (await owner.json("GET", "/workspaces")).items[0].id;
    const id = created.json.result.structuredContent.id;
    const stored = await owner.json("GET", `/workspaces/${ws}/cards/${id}`);
    expect(stored.records[0]).toMatchObject({ title: "Via OAuth", createdBy: owner.userId });
  });

  it("does not take a Season session token (no passthrough), and the API does not take the access token", async () => {
    const res = await mcpCall(owner.token, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
    const direct = await fetch(`${apiUrl}/workspaces`, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
    expect(direct.status).toBe(401);
  });

  it("refresh tokens rotate; reusing an old one revokes the grant", async () => {
    const first = await refresh(clientId, tokens.refresh_token);
    expect(first.status).toBe(200);
    expect(first.body.refresh_token).not.toBe(tokens.refresh_token);
    const reuse = await refresh(clientId, tokens.refresh_token);
    expect(reuse.body.error).toBe("invalid_grant");
    const after = await refresh(clientId, first.body.refresh_token);
    expect(after.body.error).toBe("invalid_grant");
    const call = await mcpCall(first.body.access_token, "tools/call", { name: "workspace.card.list", arguments: { parentId: "root" } });
    expect(call.status).toBe(401);
  });

  it("lists connected apps and revokes one; its token stops working", async () => {
    const { verifier, challenge } = pkce();
    const code = (await authorize(clientId, redirectUri, challenge)).searchParams.get("code")!;
    const live = (await exchange(clientId, redirectUri, code, verifier)).body;
    expect((await mcpCall(live.access_token, "tools/call", { name: "workspace.card.list", arguments: { parentId: "root" } })).status).toBe(200);
    const { items } = await owner.json("GET", "/me/oauth-grants");
    expect(items.length).toBe(1);
    expect(items[0].clientName).toBe("Test Agent");
    const del = await owner.req("DELETE", `/me/oauth-grants/${items[0].id}`);
    expect(del.status).toBe(204);
    const call = await mcpCall(live.access_token, "tools/call", { name: "workspace.card.list", arguments: { parentId: "root" } });
    expect(call.status).toBe(401);
  });

  it("a Client ID Metadata Document identifies a client without registration", async () => {
    const metaId = `${siteUrl}/client.json`;
    const { verifier, challenge } = pkce();
    const back = await authorize(metaId, `${siteUrl}/cb`, challenge);
    const got = await exchange(metaId, `${siteUrl}/cb`, back.searchParams.get("code")!, verifier);
    expect(got.status).toBe(200);
    const { items } = await owner.json("GET", "/me/oauth-grants");
    expect(items.map((g: any) => g.clientName)).toContain("Metadata Client");
  });

  it("refuses an unregistered redirect URI on a page, and a denial goes back as access_denied", async () => {
    const page = await fetch(
      `${apiUrl}/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: "https://evil.example/cb", code_challenge: pkce().challenge, code_challenge_method: "S256" })}`,
      { redirect: "manual" },
    );
    expect(page.status).toBe(400);
    expect(await page.text()).toContain("did not register");
    const denied = await authorize(clientId, redirectUri, pkce().challenge, "deny");
    expect(denied.searchParams.get("error")).toBe("access_denied");
  });

  it("keeps introspection to the MCP server", async () => {
    const res = await fetch(`${apiUrl}/oauth/introspect`, form({ token: "mat_x" }));
    expect(res.status).toBe(401);
  });
});
