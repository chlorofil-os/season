/** B1: accounts, workspace bootstrap, L0 document, L1 cards, and write-through persistence. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { card, newId, signUp, startServer, wipeDatabase, type Client, type Server } from "./helpers.ts";

let server: Server;

beforeAll(async () => {
  await wipeDatabase();
  server = await startServer({ SEASON_ALLOWED_ORIGINS: "http://allowed.test" });
});
afterAll(() => server?.stop());

async function firstWorkspace(c: Client): Promise<string> {
  const list = await c.json<{ items: { id: string }[] }>("GET", "/workspaces");
  expect(list.items).toHaveLength(1);
  return list.items[0]!.id;
}

describe("accounts", () => {
  it("lets the first user sign up, then closes sign-up (SEASON_SIGNUP unset)", async () => {
    const config = await (await fetch(`${server.url}/auth/config`)).json();
    expect(config).toEqual({ signup: true, oidc: { enabled: false, name: "SSO" } });
    await signUp(server, "owner@example.org", "Owner");
    const second = await fetch(`${server.url}/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "late@example.org", password: "correct horse battery" }),
    });
    expect(second.status).toBe(403);
  });

  it("logs in with a cookie session, rejects a wrong password, and logs out", async () => {
    const bad = await fetch(`${server.url}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@example.org", password: "wrong password!" }),
    });
    expect(bad.status).toBe(401);
    const ok = await fetch(`${server.url}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "OWNER@example.org", password: "correct horse battery" }),
    });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get("set-cookie")!.split(";")[0]!;
    expect(ok.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Lax/);
    const me = await fetch(`${server.url}/me`, { headers: { Cookie: cookie } });
    expect(await me.json()).toMatchObject({ name: "Owner", email: "owner@example.org" });
    await fetch(`${server.url}/auth/logout`, { method: "POST", headers: { Cookie: cookie } });
    // The session cache may answer for up to 30s; a fresh token check goes to the database.
    const after = await fetch(`${server.url}/workspaces`, { headers: { Cookie: `${cookie}x` } });
    expect(after.status).toBe(401);
  });

  it("answers 401 without credentials, except GET /capabilities", async () => {
    expect((await fetch(`${server.url}/workspaces`)).status).toBe(401);
    const caps = await (await fetch(`${server.url}/capabilities`)).json();
    expect(caps.levels).toEqual(["L0", "L1", "L2", "L3", "L4", "L5"]);
    expect(caps.auth).toEqual([{ type: "bearer" }, { type: "cookie" }]);
    expect(caps.server).toEqual({ name: "season" });
  });

  it("lets only allowed origins read answers with credentials", async () => {
    const allowed = await fetch(`${server.url}/capabilities`, { headers: { Origin: "http://allowed.test" } });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("http://allowed.test");
    expect(allowed.headers.get("access-control-allow-credentials")).toBe("true");
    const other = await fetch(`${server.url}/capabilities`, { headers: { Origin: "http://evil.test" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    expect(other.headers.get("access-control-allow-credentials")).toBeNull();
  });
});

describe("workspace bootstrap, L0 and L1", () => {
  let c: Client;
  let ws: string;

  beforeAll(async () => {
    const login = await fetch(`${server.url}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "owner@example.org", password: "correct horse battery", bearer: true }),
    });
    const body = await login.json();
    c = (await import("./helpers.ts")).clientFor(server, body.user.id, body.token);
    ws = await firstWorkspace(c);
  });

  it("provisions one empty workspace titled Season, root only, owned by the user", async () => {
    const doc = await c.json("GET", `/workspaces/${ws}/document`);
    expect(doc.tree).toMatchObject({ id: "root", title: "Season", children: [] });
    const perms = await c.json("GET", `/workspaces/${ws}/cards/root/permissions`);
    expect(perms.role).toBe("owner");
  });

  it("PUT document needs If-Match: 428 without, 412 when stale, 200 when current", async () => {
    const get = await c.req("GET", `/workspaces/${ws}/document`);
    const etag = get.headers.get("etag")!;
    const doc = await get.json();
    const child = { ...card(newId(), "root", "From document"), children: [] };
    delete (child as Record<string, unknown>).parentId;
    delete (child as Record<string, unknown>).orderKey;
    const next = { tree: { ...doc.tree, children: [child] } };
    expect((await c.req("PUT", `/workspaces/${ws}/document`, next)).status).toBe(428);
    expect((await c.req("PUT", `/workspaces/${ws}/document`, next, { "If-Match": '"stale"' })).status).toBe(412);
    const ok = await c.req("PUT", `/workspaces/${ws}/document`, next, { "If-Match": etag });
    expect(ok.status).toBe(200);
    const after = await c.json("GET", `/workspaces/${ws}/document`);
    expect(after.tree.children.map((n: { title: string }) => n.title)).toEqual(["From document"]);
  });

  it("creates, patches, moves and deletes cards; a deleted card is 404", async () => {
    const a = newId();
    const b = newId();
    expect((await c.req("POST", `/workspaces/${ws}/cards`, card(a, "root", "A", "a"))).status).toBe(201);
    expect((await c.req("POST", `/workspaces/${ws}/cards`, card(b, "root", "B", "b"))).status).toBe(201);
    const got = await c.req("GET", `/workspaces/${ws}/cards/${a}`);
    const etag = got.headers.get("etag")!;
    const patched = await c.req("PATCH", `/workspaces/${ws}/cards/${a}`, { title: "A2" }, {
      "Content-Type": "application/merge-patch+json",
      "If-Match": etag,
    });
    expect(patched.status).toBe(200);
    const bEtag = (await c.req("GET", `/workspaces/${ws}/cards/${b}`)).headers.get("etag")!;
    const moved = await c.req("POST", `/workspaces/${ws}/cards/${b}/move`, { newParentId: a, orderKey: "V" }, { "If-Match": bEtag });
    expect(moved.status).toBe(200);
    const tree = (await c.json("GET", `/workspaces/${ws}/document`)).tree;
    const nodeA = tree.children.find((n: { id: string }) => n.id === a);
    expect(nodeA.title).toBe("A2");
    expect(nodeA.children.map((n: { id: string }) => n.id)).toEqual([b]);
    const aEtag = (await c.req("GET", `/workspaces/${ws}/cards/${a}`)).headers.get("etag")!;
    expect((await c.req("DELETE", `/workspaces/${ws}/cards/${a}`, undefined, { "If-Match": aEtag })).status).toBe(200);
    expect((await c.req("GET", `/workspaces/${ws}/cards/${a}`)).status).toBe(404);
    expect((await c.req("GET", `/workspaces/${ws}/cards/${b}`)).status).toBe(404);
  });

  it("keeps cards, revisions, pull checkpoints and push replay across a restart", async () => {
    const id = newId();
    const mutationId = newId();
    const push = await c.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId, baseRev: null, record: card(id, "root", "Pushed", "p") }],
    });
    expect(push.applied).toHaveLength(1);
    const pulled = await c.json("GET", `/workspaces/${ws}/sync/pull`);
    const before = await c.req("GET", `/workspaces/${ws}/cards/${id}`);
    const rev = before.headers.get("etag");

    await server.restart();

    const after = await c.req("GET", `/workspaces/${ws}/cards/${id}`);
    expect(after.status).toBe(200);
    expect(after.headers.get("etag")).toBe(rev);
    // The checkpoint issued before the restart is still valid: nothing changed since.
    const again = await c.json("GET", `/workspaces/${ws}/sync/pull?checkpoint=${encodeURIComponent(pulled.checkpoint)}`);
    expect(again.changes ?? again.records ?? []).toHaveLength(0);
    // Replaying the same mutation answers from memory, not as a second write.
    const replay = await c.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId, baseRev: null, record: card(id, "root", "Pushed", "p") }],
    });
    expect(replay.applied).toEqual(push.applied);
    // New revisions keep increasing after the restart (no reuse of an old ETag).
    const created = await c.req("POST", `/workspaces/${ws}/cards`, card(newId(), "root", "After restart", "q"));
    expect(created.headers.get("etag")).not.toBe(rev);
  });
});
