/** Backend MCP server (BACKEND.md §4.6.8): stdio protocol, rule-checked writes, external actor. */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { card, newId, signUp, startServer, wipeDatabase, type Client, type Server } from "./helpers.ts";

const MCP = fileURLToPath(new URL("../src/mcp.ts", import.meta.url));
const MCP_HTTP = fileURLToPath(new URL("../src/mcpHttp.ts", import.meta.url));
const BUILD = fileURLToPath(new URL("../../scripts/build-runtime.mjs", import.meta.url));

let server: Server;
let owner: Client;
let ws: string;
let mcp: ChildProcessWithoutNullStreams;
let nextId = 1;
const waiting = new Map<number, (msg: any) => void>();
let stderr = "";
let http: ChildProcessWithoutNullStreams;
let httpUrl = "";

/** One JSON-RPC request to the MCP process; its `result`, or throws its `error`. */
function rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, (msg) => (msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)));
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

const tool = (name: string, args: Record<string, unknown>) => rpc("tools/call", { name, arguments: args });

beforeAll(async () => {
  const built = spawnSync(process.execPath, [BUILD], { encoding: "utf8" });
  if (built.status !== 0) throw new Error(`runtime build failed\n${built.stderr}`);
  await wipeDatabase();
  server = await startServer({ SEASON_SIGNUP: "open" });
  owner = await signUp(server, "owner@example.org", "Owner");
  ws = (await owner.json("GET", "/workspaces")).items[0].id;
  mcp = spawn(process.execPath, [MCP], {
    env: { ...process.env, SEASON_API_URL: server.url, SEASON_TOKEN: owner.token },
  });
  mcp.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
  let buf = "";
  mcp.stdout.on("data", (b: Buffer) => {
    buf += b.toString();
    let at;
    while ((at = buf.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buf.slice(0, at));
      buf = buf.slice(at + 1);
      waiting.get(msg.id)?.(msg);
      waiting.delete(msg.id);
    }
  });
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
  expect(init.serverInfo.name).toBe("season");
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
}, 60_000);

afterAll(async () => {
  mcp?.kill();
  http?.kill();
  await server?.stop();
  if (stderr) console.log(stderr);
});

describe("backend MCP", () => {
  let listId: string;
  let taskId: string;

  it("lists the registry's external tools", async () => {
    const { tools } = await rpc("tools/list");
    const names = tools.map((t: { name: string }) => t.name);
    expect(names).toContain("card.season-task.complete");
    expect(names).toContain("workspace.card.create");
    expect(names.some((n: string) => n.startsWith("ui."))).toBe(false);
  });

  it("creates a list and a task through the registry; the server stores them", async () => {
    const list = await tool("workspace.card.create", { parentId: "root", type: "season-list", title: "Errands" });
    expect(list.isError).toBeUndefined();
    listId = list.structuredContent.id;
    const task = await tool("workspace.card.create", { parentId: listId, type: "season-task", title: "Buy milk" });
    expect(task.isError).toBeUndefined();
    taskId = task.structuredContent.id;

    const stored = await owner.json("GET", `/workspaces/${ws}/cards/${taskId}`);
    expect(stored.records[0]).toMatchObject({ id: taskId, parentId: listId, type: "season-task", title: "Buy milk" });
    expect(stored.records[0].data.status).toBe("todo");
  });

  it("runs a card action and records the actor as external", async () => {
    const done = await tool("card.season-task.complete", { cardId: taskId, completedAt: "2026-12-03T10:00:00+05:30" });
    expect(done.isError).toBeUndefined();
    const stored = await owner.json("GET", `/workspaces/${ws}/cards/${taskId}`);
    expect(stored.records[0].data).toMatchObject({ status: "done", completedAt: "2026-12-03T10:00:00+05:30" });

    const activity = await owner.json("GET", `/workspaces/${ws}/activity`);
    const entry = activity.items.find((e: any) => JSON.stringify(e).includes(taskId) && e.actor?.kind === "external");
    expect(entry).toBeDefined();
  });

  it("refuses data the card type rejects, and stores nothing", async () => {
    const before = await owner.json("GET", `/workspaces/${ws}/cards/${listId}`);
    const bad = await tool("workspace.card.create", {
      parentId: listId,
      type: "season-task",
      title: "Bad",
      data: { status: "someday" },
    });
    expect(bad.isError).toBe(true);
    const after = await owner.json("GET", `/workspaces/${ws}/cards/${listId}`);
    expect(after.records.length).toBe(before.records.length);
  });

  it("reads see another writer's change", async () => {
    const card = (await owner.json("GET", `/workspaces/${ws}/cards/${taskId}`)).records[0];
    await owner.json("PATCH", `/workspaces/${ws}/cards/${taskId}`, { title: "Buy oat milk" }, {
      "Content-Type": "application/merge-patch+json",
      "If-Match": `"${card.rev}"`,
    });
    const got = await tool("workspace.card.get", { cardId: taskId });
    expect(JSON.stringify(got)).toContain("Buy oat milk");
  });

  it("answers an unknown method with a JSON-RPC error", async () => {
    await expect(rpc("resources/list")).rejects.toThrow(/Method not found/);
  });

  it("serves the 2026-07-28 era over stdio: server/discover and per-request _meta", async () => {
    const meta = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } };
    const found = await rpc("server/discover", meta);
    expect(found).toMatchObject({ resultType: "complete", cacheScope: "public" });
    expect(found.supportedVersions).toContain("2026-07-28");
    expect(found._meta["io.modelcontextprotocol/serverInfo"].name).toBe("season");
    const listed = await rpc("tools/list", meta);
    expect(listed.resultType).toBe("complete");
    expect(listed.tools.length).toBeGreaterThan(10);
    await expect(
      rpc("tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } }),
    ).rejects.toThrow(/Unsupported protocol version/);
  });
});

const MODERN = "2026-07-28";
const modernMeta = { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} };

/** One POST to the HTTP endpoint; `modern` adds `_meta` and the matching headers. */
async function post(body: Record<string, unknown>, opts: { modern?: boolean; token?: string | null; headers?: Record<string, string>; query?: string } = {}) {
  const params = { ...((body.params as Record<string, unknown>) ?? {}), ...(opts.modern ? { _meta: modernMeta } : {}) };
  const msg = { jsonrpc: "2.0", ...body, params };
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(opts.token === null ? {} : { Authorization: `Bearer ${opts.token ?? owner.token}` }),
    ...(opts.modern
      ? {
          "MCP-Protocol-Version": MODERN,
          "Mcp-Method": String(body.method),
          ...(body.method === "tools/call" ? { "Mcp-Name": String((body.params as { name: string }).name) } : {}),
        }
      : {}),
    ...opts.headers,
  };
  const res = await fetch(`${httpUrl}${opts.query ?? ""}`, { method: "POST", headers, body: JSON.stringify(msg) });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : undefined };
}

describe("backend MCP over Streamable HTTP", () => {
  beforeAll(async () => {
    http = spawn(process.execPath, [MCP_HTTP], {
      env: { ...process.env, SEASON_API_URL: server.url, SEASON_MCP_PORT: "0", SEASON_MCP_ALLOWED_ORIGINS: "https://season.example" },
    });
    http.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    httpUrl = await new Promise<string>((resolve, reject) => {
      let out = "";
      http.stdout.on("data", (b: Buffer) => {
        out += b.toString();
        const m = /listening (http:\/\/\S+)/.exec(out);
        if (m) resolve(m[1]!);
      });
      http.on("exit", (code) => reject(new Error(`mcpHttp exited ${code}\n${stderr}`)));
    });
  }, 30_000);

  it("refuses GET with 405, a missing token with 401, a foreign Origin with 403", async () => {
    expect((await fetch(httpUrl)).status).toBe(405);
    const noToken = await post({ id: 1, method: "tools/list" }, { token: null });
    expect(noToken.status).toBe(401);
    expect(noToken.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect((await post({ id: 1, method: "tools/list" }, { token: "not-a-session" })).status).toBe(401);
    expect((await post({ id: 1, method: "tools/list" }, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await post({ id: 1, method: "tools/list" }, { headers: { Origin: "https://season.example" } })).status).toBe(200);
  });

  it("a notification is 202 with no body", async () => {
    const res = await post({ method: "notifications/initialized" });
    expect(res.status).toBe(202);
    expect(res.json).toBeUndefined();
  });

  it("legacy era: initialize, then tools/call without headers", async () => {
    const init = await post({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
    expect(init.status).toBe(200);
    expect(init.json.result.protocolVersion).toBe("2025-06-18");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    const got = await post({ id: 2, method: "tools/call", params: { name: "workspace.card.list", arguments: { parentId: "root" } } }, { headers: { "MCP-Protocol-Version": "2025-06-18" } });
    expect(got.status).toBe(200);
    expect(JSON.stringify(got.json.result)).toContain("Errands");
  });

  it("modern era: discover, then a write through a card action", async () => {
    const found = await post({ id: 1, method: "server/discover" }, { modern: true });
    expect(found.json.result.supportedVersions).toContain(MODERN);
    const created = await post(
      { id: 2, method: "tools/call", params: { name: "workspace.card.create", arguments: { parentId: "root", type: "season-list", title: "Over HTTP" } } },
      { modern: true },
    );
    expect(created.status).toBe(200);
    expect(created.json.result.resultType).toBe("complete");
    const id = created.json.result.structuredContent.id;
    const stored = await owner.json("GET", `/workspaces/${ws}/cards/${id}`);
    expect(stored.records[0]).toMatchObject({ type: "season-list", title: "Over HTTP" });
  });

  it("modern era: headers that do not match the body are 400 / -32020; an unknown version is 400 / -32022; an unknown method 404", async () => {
    const wrongName = await post(
      { id: 3, method: "tools/call", params: { name: "workspace.card.list", arguments: { parentId: "root" } } },
      { modern: true, headers: { "Mcp-Name": "workspace.card.get" } },
    );
    expect(wrongName.status).toBe(400);
    expect(wrongName.json.error.code).toBe(-32020);
    const missing = await post({ id: 4, method: "tools/list" }, { modern: true, headers: { "Mcp-Method": "" } });
    expect(missing.json.error.code).toBe(-32020);
    const future = await post(
      { id: 5, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2099-01-01" } } },
      { headers: { "MCP-Protocol-Version": "2099-01-01", "Mcp-Method": "tools/list" } },
    );
    expect(future.status).toBe(400);
    expect(future.json.error).toMatchObject({ code: -32022, data: { requested: "2099-01-01" } });
    const unknown = await post({ id: 6, method: "resources/list" }, { modern: true });
    expect(unknown.status).toBe(404);
  });

  it("a user shared only some cards works inside them; the root and viewer cards stay unchanged", async () => {
    const guest = await signUp(server, "guest@example.org", "Guest");
    const [edit, view, viewTask] = [newId(), newId(), newId()];
    await owner.json("POST", `/workspaces/${ws}/cards`, card(edit, "root", "Shared plans", "x1"));
    await owner.json("POST", `/workspaces/${ws}/cards`, card(view, "root", "Read only", "x2"));
    await owner.json("POST", `/workspaces/${ws}/cards`, card(viewTask, view, "Look only"));
    await owner.json("POST", `/workspaces/${ws}/cards/${edit}/grants`, { principal: { kind: "user", id: guest.userId }, role: "editor" });
    await owner.json("POST", `/workspaces/${ws}/cards/${view}/grants`, { principal: { kind: "user", id: guest.userId }, role: "viewer" });
    const call = (id: number, name: string, args: Record<string, unknown>) =>
      post({ id, method: "tools/call", params: { name, arguments: args } }, { token: guest.token, query: `?workspace=${ws}` });

    const top = await call(20, "workspace.card.list", { parentId: "root" });
    expect(top.json.result.isError, JSON.stringify(top.json.result)).toBeUndefined();
    const listed = JSON.stringify(top.json.result);
    expect(listed).toContain("Shared plans");
    expect(listed).toContain("Read only");
    expect(listed).not.toContain("Errands");
    const { title } = await owner.json("GET", `/workspaces/${ws}`);
    expect(JSON.stringify((await call(21, "workspace.card.get", { cardId: "root" })).json.result)).toContain(title);

    const created = await call(22, "workspace.card.create", { parentId: edit, type: "season-task", title: "Guest task" });
    expect(created.json.result.isError).toBeUndefined();
    const stored = await owner.json("GET", `/workspaces/${ws}/cards/${created.json.result.structuredContent.id}`);
    expect(stored.records[0]).toMatchObject({ parentId: edit, title: "Guest task" });
    const renamed = await call(23, "workspace.card.rename", { cardId: edit, title: "Shared plans Q3" });
    expect(renamed.json.result.isError).toBeUndefined();
    expect((await owner.json("GET", `/workspaces/${ws}/cards/${edit}`)).records[0]).toMatchObject({ parentId: "root", orderKey: "x1", title: "Shared plans Q3" });

    const atRoot = await call(24, "workspace.card.create", { parentId: "root", type: "season-list", title: "Guest list" });
    expect(atRoot.json.result.isError).toBe(true);
    expect(JSON.stringify(atRoot.json.result)).toContain("takes no new cards");
    const rootCard = await call(26, "workspace.card.get", { cardId: "root" });
    expect(rootCard.json.result.structuredContent.meta.capabilities).toMatchObject({ canAddChildren: false, canRename: false });
    const viewerWrite = await call(25, "workspace.card.rename", { cardId: viewTask, title: "Changed" });
    expect(viewerWrite.json.result.isError).toBe(true);
    expect(JSON.stringify(viewerWrite.json.result)).toContain("refused");
    expect((await owner.json("GET", `/workspaces/${ws}/cards/${viewTask}`)).records[0].title).toBe("Look only");
  });

  it("?workspace= picks the workspace", async () => {
    const res = await post({ id: 7, method: "tools/call", params: { name: "workspace.card.list", arguments: { parentId: "root" } } }, { query: "?workspace=no-such-workspace" });
    expect(res.json.result.isError).toBe(true);
  });
});
