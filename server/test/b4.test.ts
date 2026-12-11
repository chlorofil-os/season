/** B4: scheduled reminders, Season's auto-cancel, inbox, watches, channels, delivery guard. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isPrivateAddress } from "../src/delivery.ts";
import { card, newId, signUp, startServer, wipeDatabase, type Client, type Server } from "./helpers.ts";

let server: Server;
let owner: Client;
let ws: string;

beforeAll(async () => {
  await wipeDatabase();
  server = await startServer();
  owner = await signUp(server, "owner@example.org", "Owner");
  ws = (await owner.json("GET", "/workspaces")).items[0].id;
});
afterAll(() => server?.stop());

const inFuture = (ms: number) => new Date(Date.now() + ms).toISOString();

async function task(title: string, data: Record<string, unknown>): Promise<string> {
  const id = newId();
  await owner.json("POST", `/workspaces/${ws}/cards`, {
    ...card(id, "root", title, `t${Math.random().toString(36).slice(2, 7)}x`),
    type: "season-task",
    data: { status: "todo", priority: 3, tags: [], assigneeIds: [], description: "", ...data },
  });
  return id;
}

async function remind(cardId: string, deliverAt: string) {
  return owner.json("POST", `/workspaces/${ws}/notifications`, {
    recipients: { principals: [owner.userId] },
    kind: "season.due",
    level: "info",
    text: "Task due",
    cardId,
    deliverAt,
    key: `due:${cardId}`,
  });
}

const scheduledKeys = async () =>
  (await owner.json("GET", `/workspaces/${ws}/notifications/scheduled`)).items.map((s: any) => s.key);

async function patchData(id: string, data: Record<string, unknown>) {
  const etag = (await owner.req("GET", `/workspaces/${ws}/cards/${id}`)).headers.get("etag")!;
  const res = await owner.req("PATCH", `/workspaces/${ws}/cards/${id}`, { data }, {
    "Content-Type": "application/merge-patch+json",
    "If-Match": etag,
  });
  expect(res.status).toBe(200);
}

describe("capabilities", () => {
  it("advertises only connectors Season can deliver (no VAPID or SMTP configured here)", async () => {
    const caps = await (await fetch(`${server.url}/capabilities`)).json();
    expect(caps.notifications.connectors.map((c: any) => c.kind)).toEqual(["inApp", "webhook"]);
    expect(caps.notifications.webPush).toBeUndefined();
  });
});

describe("scheduled reminders", () => {
  it("keeps a pending reminder across a restart, then delivers it to the inbox", async () => {
    const id = await task("Due soon", { dueAt: inFuture(60_000) });
    expect((await remind(id, inFuture(2500))).status).toBe("scheduled");
    await server.restart();
    expect(await scheduledKeys()).toContain(`due:${id}`);
    await new Promise((r) => setTimeout(r, 3500));
    expect(await scheduledKeys()).not.toContain(`due:${id}`);
    const inbox = await owner.json("GET", "/me/notifications");
    expect(inbox.items.map((n: any) => n.cardId)).toContain(id);
    await server.restart();
    const after = await owner.json("GET", "/me/notifications");
    expect(after.items.map((n: any) => n.cardId)).toContain(id);
  });

  it("cancels a task's reminder when the task is completed, loses its due date, or is deleted", async () => {
    const done = await task("Will be done", { dueAt: inFuture(60_000) });
    const undated = await task("Will lose its date", { dueAt: inFuture(60_000) });
    const deleted = await task("Will be deleted", { dueAt: inFuture(60_000) });
    for (const id of [done, undated, deleted]) await remind(id, inFuture(60_000));
    expect(await scheduledKeys()).toEqual(expect.arrayContaining([`due:${done}`, `due:${undated}`, `due:${deleted}`]));

    await patchData(done, { status: "done", completedAt: new Date().toISOString() });
    await patchData(undated, { dueAt: null });
    const etag = (await owner.req("GET", `/workspaces/${ws}/cards/${deleted}`)).headers.get("etag")!;
    expect((await owner.req("DELETE", `/workspaces/${ws}/cards/${deleted}`, undefined, { "If-Match": etag })).status).toBe(200);

    const keys = await scheduledKeys();
    for (const id of [done, undated, deleted]) expect(keys).not.toContain(`due:${id}`);
    await server.restart();
    const again = await scheduledKeys();
    for (const id of [done, undated, deleted]) expect(again).not.toContain(`due:${id}`);
  });

  it("replaces a pending reminder with the same key", async () => {
    const id = await task("Rescheduled", { dueAt: inFuture(60_000) });
    await remind(id, inFuture(60_000));
    const second = await remind(id, inFuture(120_000));
    expect(second.replaced).toBe(true);
    expect((await scheduledKeys()).filter((k: string) => k === `due:${id}`)).toHaveLength(1);
  });
});

describe("watches, channels and preferences", () => {
  it("keeps them across a restart", async () => {
    const watched = newId();
    await owner.json("POST", `/workspaces/${ws}/cards`, card(watched, "root", "Watched", "w"));
    const watch = await owner.json("POST", "/me/watches", { workspaceId: ws, cardId: watched, subtree: true });
    const channel = await owner.json("POST", "/me/notification-channels", {
      kind: "webhook",
      title: "Hook",
      config: { url: "https://127.0.0.1:9/hook", secret: "0123456789abcdef" },
    });
    await owner.json("PUT", "/me/notification-preferences", { matrix: {}, digest: "instant" });
    await server.restart();
    expect((await owner.json("GET", "/me/watches")).items.map((w: any) => w.id)).toContain(watch.id);
    const channels = (await owner.json("GET", "/me/notification-channels")).items;
    expect(channels.map((c: any) => c.id)).toContain(channel.id);
    expect(JSON.stringify(channels)).not.toContain("0123456789abcdef"); // secrets never listed
  });
});

describe("delivery guard", () => {
  it("treats loopback, private, link-local and CGNAT addresses as private", () => {
    for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.31.111", "169.254.1.1", "100.88.1.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "0.0.0.0"]) {
      expect(isPrivateAddress(a), a).toBe(true);
    }
    for (const a of ["1.1.1.1", "172.32.0.1", "2606:4700::1111"]) expect(isPrivateAddress(a), a).toBe(false);
  });

  it("refuses to POST a webhook to a private address", async () => {
    const channel = (await owner.json("GET", "/me/notification-channels")).items[0];
    await owner.req("POST", `/me/notification-channels/${channel.id}/test`);
    await new Promise((r) => setTimeout(r, 300));
    expect(server.log()).toMatch(/delivery webhook .* failed: .*private address/);
  });
});
