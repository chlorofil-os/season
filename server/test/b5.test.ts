/**
 * B5: the assistant proxy: the scripted stub (SEASON_ASSISTANT_SCRIPT) and the relay to an upstream
 * model (SEASON_ASSISTANT_UPSTREAM), both after the server's own auth and role checks.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp, startServer, wipeDatabase, type Client, type Server } from "./helpers.ts";

let plain: Server;
let scripted: Server;
let owner: Client;
let ws: string;

beforeAll(async () => {
  await wipeDatabase();
  plain = await startServer();
  owner = await signUp(plain, "owner@example.org", "Owner");
  ws = (await owner.json("GET", "/workspaces")).items[0].id;
  await plain.stop();
  const script = join(mkdtempSync(join(tmpdir(), "season-assistant-")), "script.json");
  writeFileSync(
    script,
    JSON.stringify([
      { text: "I'll add it." , toolCalls: [{ name: "workspace.card.create", arguments: { parentId: "root", title: "Milk" } }] },
      { text: "Done." },
    ]),
  );
  scripted = await startServer({ SEASON_ASSISTANT_SCRIPT: script });
});
afterAll(async () => {
  await plain?.stop();
  await scripted?.stop();
});

const turn = (c: Client) =>
  c.req("POST", `/workspaces/${ws}/assistant/turns`, {
    messages: [{ role: "user", content: "Add milk to my list" }],
    tools: [{ name: "workspace__card__create", description: "Create a card", inputSchema: { type: "object" } }],
  });

describe("assistant", () => {
  it("is not advertised without a script", async () => {
    await plain.restart();
    const caps = await (await fetch(`${plain.url}/capabilities`)).json();
    expect(caps.features.assistant).toBe(false);
    const c = (await import("./helpers.ts")).clientFor(plain, owner.userId, owner.token);
    expect((await turn(c)).status).toBe(501);
    await plain.stop();
  });

  it("streams the scripted turn and proposes tool calls without running them", async () => {
    const caps = await (await fetch(`${scripted.url}/capabilities`)).json();
    expect(caps.features.assistant).toBe(true);
    const c = (await import("./helpers.ts")).clientFor(scripted, owner.userId, owner.token);
    const res = await turn(c);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/text\/event-stream/);
    const text = await res.text();
    expect(text).toContain("I'll add it.");
    expect(text).toContain("workspace__card__create");
    const doc = await c.json("GET", `/workspaces/${ws}/document`);
    expect(JSON.stringify(doc)).not.toContain("Milk");
  });
});

describe("assistant relay", () => {
  let upstream: HttpServer;
  let relayed: Server;
  const seen: { path: string; body: unknown }[] = [];

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        seen.push({ path: req.url ?? "", body: JSON.parse(raw) });
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end('data: {"type":"RUN_STARTED","runId":"run_up"}\n\ndata: {"type":"RUN_FINISHED","runId":"run_up"}\n\n');
      });
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const port = (upstream.address() as AddressInfo).port;
    relayed = await startServer({ SEASON_ASSISTANT_UPSTREAM: `http://127.0.0.1:${port}/` });
  });
  afterAll(async () => {
    await relayed?.stop();
    await new Promise((r) => upstream?.close(r));
  });

  it("advertises the assistant and relays a checked turn to the upstream unchanged", async () => {
    const caps = await (await fetch(`${relayed.url}/capabilities`)).json();
    expect(caps.features.assistant).toBe(true);
    const c = (await import("./helpers.ts")).clientFor(relayed, owner.userId, owner.token);
    const res = await turn(c);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("run_up");
    expect(seen.at(-1)?.path).toBe(`/workspaces/${ws}/assistant/turns`);
    expect(JSON.stringify(seen.at(-1)?.body)).toContain("Add milk to my list");
  });

  it("never relays a turn without a session", async () => {
    const before = seen.length;
    const res = await fetch(`${relayed.url}/workspaces/${ws}/assistant/turns`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }], tools: [] }),
    });
    expect(res.status).toBe(401);
    expect(seen.length).toBe(before);
  });

  it("answers 502 when the upstream is down", async () => {
    await new Promise((r) => upstream.close(r));
    const c = (await import("./helpers.ts")).clientFor(relayed, owner.userId, owner.token);
    const res = await turn(c);
    expect(res.status).toBe(502);
  });
});
