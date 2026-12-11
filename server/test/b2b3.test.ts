/** B2/B3: L2 sync, L3 stream, L4 sharing and L5 blobs, each across a restart. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { card, newId, signUp, startServer, wipeDatabase, type Client, type Server } from "./helpers.ts";

let server: Server;
let owner: Client;
let bea: Client;
let cy: Client;
let ws: string;

beforeAll(async () => {
  await wipeDatabase();
  server = await startServer({ SEASON_SIGNUP: "open" });
  owner = await signUp(server, "owner@example.org", "Owner");
  bea = await signUp(server, "bea@example.org", "Bea");
  cy = await signUp(server, "cy@example.org", "Cy");
  ws = (await owner.json("GET", "/workspaces")).items[0].id;
});
afterAll(() => server?.stop());

/** Reads SSE frames from `path` until `until(frames)` holds (or 5s), then aborts. */
async function readStream(path: string, headers: Record<string, string>, until: (f: any[]) => boolean): Promise<any[]> {
  const ctrl = new AbortController();
  const frames: any[] = [];
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${server.url}${path}`, { headers, signal: ctrl.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let buf = "";
    while (!until(frames)) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += new TextDecoder().decode(value);
      let at;
      while ((at = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, at);
        buf = buf.slice(at + 2);
        const data = /^data: (.*)$/m.exec(block)?.[1];
        const id = /^id: (.*)$/m.exec(block)?.[1];
        if (data) frames.push({ id, ...JSON.parse(data) });
      }
    }
  } catch (e) {
    if ((e as Error).name !== "AbortError") throw e;
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  return frames;
}

describe("L2 sync", () => {
  it("pulls changes after a checkpoint and reports a stale baseRev as a conflict", async () => {
    const start = await owner.json("GET", `/workspaces/${ws}/sync/pull`);
    const id = newId();
    const first = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: null, record: card(id, "root", "Synced", "s") }],
    });
    expect(first.applied).toHaveLength(1);
    const changes = await owner.json("GET", `/workspaces/${ws}/sync/pull?checkpoint=${encodeURIComponent(start.checkpoint)}`);
    expect(JSON.stringify(changes)).toContain("Synced");
    const stale = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: "s-1", record: card(id, "root", "Stale edit", "s") }],
    });
    expect(stale.conflicts).toHaveLength(1);
    expect(stale.conflicts[0].current.title).toBe("Synced");
  });
});

describe("undeletable cards", () => {
  it("enforces capabilities, except on dock cards the framework adds tabs to and prunes", async () => {
    const pinned = newId();
    const dock = newId();
    const created = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [
        { mutationId: newId(), baseRev: null, record: card(pinned, "root", "Pinned", "p1", { capabilities: { canDelete: false } }) },
        { mutationId: newId(), baseRev: null, record: card(dock, "root", "Dock", "p2", { type: "dock", capabilities: { canDelete: false } }) },
      ],
    });
    expect(created.applied).toHaveLength(2);
    const del = (id: string, rev: string) =>
      owner.json("POST", `/workspaces/${ws}/sync/push`, {
        mutations: [{ mutationId: newId(), baseRev: rev, record: { id, deleted: true } }],
      });
    const revOf = (id: string) => created.applied.find((a: { id: string }) => a.id === id).rev;
    const refused = await del(pinned, revOf(pinned));
    expect(JSON.stringify(refused)).toContain("card-undeletable");
    const closed = newId();
    await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: null, record: card(closed, "root", "Closed", "p3", { capabilities: { canAddChildren: false } }) }],
    });
    const intoClosed = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: null, record: card(newId(), closed, "Child", "c") }],
    });
    expect(JSON.stringify(intoClosed)).toContain("parent-closed");
    const dock2 = newId();
    const tab = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [
        { mutationId: newId(), baseRev: null, record: card(dock2, "root", "Dock", "p4", { type: "dock", capabilities: { canAddChildren: false, canDelete: false } }) },
        { mutationId: newId(), baseRev: null, record: card(newId(), dock2, "Tab", "t", { type: "link" }) },
      ],
    });
    expect(tab.applied).toHaveLength(2);
    const pruned = await del(dock, revOf(dock));
    expect(pruned.applied).toHaveLength(1);
  });

  it("revives a pruned dock the framework writes again under its fixed id, and docks a tab into it", async () => {
    const dock = newId();
    const made = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: null, record: card(dock, "root", "Dock", "d1", { type: "dock", capabilities: { canDelete: false } }) }],
    });
    const pruned = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: made.applied[0].rev, record: { id: dock, deleted: true } }],
    });
    expect(pruned.applied).toHaveLength(1);
    const tab = newId();
    const again = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [
        { mutationId: newId(), baseRev: made.applied[0].rev, record: card(dock, "root", "Dock", "d1", { type: "dock", capabilities: { canDelete: false } }) },
        { mutationId: newId(), baseRev: null, record: card(tab, dock, "Assistant 1", "t", { type: "link" }) },
      ],
    });
    expect(again.conflicts).toHaveLength(0);
    expect(again.rejected).toHaveLength(0);
    expect(again.applied).toHaveLength(2);
    const plain = newId();
    const gone = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: null, record: card(plain, "root", "Plain", "x") }],
    });
    await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: gone.applied[0].rev, record: { id: plain, deleted: true } }],
    });
    const stillDeleted = await owner.json("POST", `/workspaces/${ws}/sync/push`, {
      mutations: [{ mutationId: newId(), baseRev: gone.applied[0].rev, record: card(plain, "root", "Plain", "x") }],
    });
    expect(stillDeleted.conflicts).toHaveLength(1);
  });
});

describe("L3 stream", () => {
  it("resumes from Last-Event-ID after a restart and sends the change it missed", async () => {
    const ticket = (await owner.json("POST", `/workspaces/${ws}/sync/stream-ticket`)).ticket;
    const id = newId();
    const live = readStream(`/workspaces/${ws}/sync/stream?ticket=${ticket}`, {}, (f) =>
      f.some((e) => e.subject === id),
    );
    await new Promise((r) => setTimeout(r, 200));
    await owner.json("POST", `/workspaces/${ws}/cards`, card(id, "root", "Live", "l"));
    const seen = await live;
    const last = seen.find((e) => e.subject === id);
    expect(last.type).toBe("card.upserted");

    await server.restart();
    const missed = newId();
    await owner.json("POST", `/workspaces/${ws}/cards`, card(missed, "root", "While away", "m"));
    const t2 = (await owner.json("POST", `/workspaces/${ws}/sync/stream-ticket`)).ticket;
    const resumed = await readStream(`/workspaces/${ws}/sync/stream?ticket=${t2}`, { "Last-Event-ID": last.id }, (f) =>
      f.some((e) => e.subject === missed),
    );
    expect(resumed.map((e) => e.subject)).toContain(missed);
    expect(resumed.map((e) => e.type)).not.toContain("workspace.reset");
  });
});

describe("L4 sharing", () => {
  let shared: string;

  beforeAll(async () => {
    shared = newId();
    await owner.json("POST", `/workspaces/${ws}/cards`, card(shared, "root", "Shared list", "x"));
  });

  it("grants Bea editor on one card: she sees the workspace, writes there, not elsewhere", async () => {
    expect((await bea.json("GET", "/workspaces")).items.map((w: any) => w.id)).not.toContain(ws);
    await owner.json("POST", `/workspaces/${ws}/cards/${shared}/grants`, {
      principal: { kind: "user", id: bea.userId },
      role: "editor",
    });
    expect((await bea.json("GET", "/workspaces")).items.map((w: any) => w.id)).toContain(ws);
    expect((await bea.req("POST", `/workspaces/${ws}/cards`, card(newId(), shared, "Bea's task"))).status).toBe(201);
    expect((await bea.req("POST", `/workspaces/${ws}/cards`, card(newId(), "root", "Not hers"))).status).toBe(403);
  });

  it("matches an email principal to the account with that email", async () => {
    await owner.json("POST", `/workspaces/${ws}/cards/${shared}/grants`, {
      principal: { kind: "email", email: "CY@example.org" },
      role: "viewer",
    });
    expect((await cy.json("GET", `/workspaces/${ws}/cards/${shared}/permissions`)).role).toBe("viewer");
    expect((await cy.req("POST", `/workspaces/${ws}/cards`, card(newId(), shared, "Viewer write"))).status).toBe(403);
  });

  it("lists the people on a card by name", async () => {
    const people = await owner.json("GET", `/workspaces/${ws}/people?cardId=${shared}`);
    expect(people.items.map((p: any) => p.name)).toEqual(["Bea", "Cy", "Owner"]);
  });

  it("hides a private path from a viewer but not from an editor", async () => {
    const schemas = await owner.req("GET", `/workspaces/${ws}/schemas`);
    await owner.json(
      "PUT",
      `/workspaces/${ws}/schemas`,
      { types: { note: { privatePaths: [{ path: "/secret", level: "editor" }] } } },
      { "If-Match": schemas.headers.get("etag")! },
    );
    const noteId = newId();
    await owner.json("POST", `/workspaces/${ws}/cards`, {
      ...card(noteId, shared, "Note"),
      type: "note",
      data: { text: "hi", secret: "42" },
    });
    const asCy = await cy.json("GET", `/workspaces/${ws}/cards/${noteId}`);
    expect(asCy.records[0].data).toEqual({ text: "hi" });
    const asBea = await bea.json("GET", `/workspaces/${ws}/cards/${noteId}`);
    expect(asBea.records[0].data).toEqual({ text: "hi", secret: "42" });
  });

  it("keeps grants, links (with their creator) and redeemed links across a restart", async () => {
    const link = await owner.json("POST", `/workspaces/${ws}/cards/${shared}/links`, { role: "viewer" });
    const dee = await signUp(server, "dee@example.org", "Dee");
    await server.restart();
    expect((await bea.json("GET", `/workspaces/${ws}/cards/${shared}/permissions`)).role).toBe("editor");
    expect((await dee.req("POST", `/links/${link.token}`)).status).toBe(200);
    await server.restart();
    expect((await dee.json("GET", `/workspaces/${ws}/cards/${shared}/permissions`)).role).toBe("viewer");
    const links = await owner.json("GET", `/workspaces/${ws}/cards/${shared}/links`);
    expect(links.items.map((l: any) => l.id)).toContain(link.id);
  });
});

describe("L5 blobs", () => {
  it("stores bytes on disk: read back after a restart, deleted for good", async () => {
    const bytes = new Uint8Array([1, 2, 3, 250, 251, 252]);
    const up = await fetch(`${server.url}/workspaces/${ws}/blobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner.token}`, "Content-Type": "application/octet-stream" },
      body: bytes,
    });
    expect(up.status).toBe(201);
    const info = await up.json();
    expect(info).toMatchObject({ mime: "application/octet-stream", size: 6 });
    await server.restart();
    const got = await owner.req("GET", `/workspaces/${ws}/blobs/${info.id}`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    expect((await owner.req("DELETE", `/workspaces/${ws}/blobs/${info.id}`)).status).toBe(204);
    await server.restart();
    expect((await owner.req("GET", `/workspaces/${ws}/blobs/${info.id}`)).status).toBe(404);
  });
});
