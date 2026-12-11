/** The headless runtime behind the backend MCP server (BACKEND.md §4.6.8): rules apply, writes diff. */
import type { JsonObject } from "@chlorofil-os/core";
import { describe, expect, it } from "vitest";
import { keyBetween } from "../orderKey";
import { inOrder, listTools, runTool, type Mutation, type WireRecord } from "../headless";

let seq = 0;
const opts = {
  now: () => new Date("2026-06-15T12:00:00.000Z"),
  newId: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
};

const ROOT: WireRecord = {
  id: "root",
  parentId: null,
  orderKey: "V",
  rev: "r-root",
  type: "container",
  title: "Season",
  autoTitle: false,
  data: {},
};

const LIST = "11111111-1111-4111-8111-111111111111";
const TASK_A = "22222222-2222-4222-8222-222222222222";
const TASK_B = "33333333-3333-4333-8333-333333333333";
const CYCLE = "44444444-4444-4444-8444-444444444444";

const task = (id: string, parentId: string, orderKey: string, title: string, extra = {}): WireRecord => ({
  id,
  parentId,
  orderKey,
  rev: `r-${id.slice(0, 4)}`,
  type: "season-task",
  title,
  autoTitle: false,
  data: {
    status: "todo",
    priority: 3,
    dueAt: null,
    scheduledAt: null,
    effort: null,
    tags: [],
    assigneeIds: [],
    description: "",
    completedAt: null,
    ...extra,
  },
});

const list = (id: string, parentId: string, orderKey: string): WireRecord => ({
  id,
  parentId,
  orderKey,
  rev: `r-${id.slice(0, 4)}`,
  type: "season-list",
  title: "Inbox",
  autoTitle: false,
  data: { description: "", defaultLayout: "list", inbox: true },
});

const workspace = (): WireRecord[] => [
  ROOT,
  list(LIST, "root", "V"),
  task(TASK_A, LIST, "V", "Write report"),
  task(TASK_B, LIST, "k", "Book flights"),
];

const records = (ms: readonly Mutation[]) => ms.map((m) => m.record);

describe("keyBetween", () => {
  it("orders between, before, after and with no bounds", () => {
    expect(keyBetween(null, null)).toBe("V");
    const cases: [string | null, string | null][] = [
      [null, "V"],
      ["V", null],
      ["V", "W"],
      ["V", "V1"],
      ["0001V", "0002V"],
      ["z", null],
      [null, "01"],
    ];
    for (const [a, b] of cases) {
      const k = keyBetween(a, b);
      if (a !== null) expect(k > a).toBe(true);
      if (b !== null) expect(k < b).toBe(true);
      expect(k).toMatch(/^[0-9A-Za-z]*[1-9A-Za-z]$/);
    }
  });

  it("refuses bounds out of order", () => {
    expect(() => keyBetween("W", "V")).toThrow();
  });
});

describe("inOrder", () => {
  it("keeps the longest increasing run of stored keys", () => {
    expect(inOrder(["z", "V", "k", "t"])).toEqual([false, true, true, true]);
    expect(inOrder(["V", undefined, "k"])).toEqual([true, false, true]);
    expect(inOrder([])).toEqual([]);
  });
});

describe("runTool", () => {
  it("offers the Season actions and no shell or copy tools", () => {
    const names = listTools(workspace(), opts).map((t) => t.name);
    expect(names).toContain("card.season-task.complete");
    expect(names).toContain("workspace.card.create");
    expect(names.some((n) => n.startsWith("ui."))).toBe(false);
    expect(names).not.toContain("workspace.card.copy");
  });

  it("a card action writes the one card, against the rev it read", async () => {
    const out = await runTool(
      workspace(),
      "card.season-task.complete",
      { cardId: TASK_A, completedAt: "2026-06-15T12:00:00.000Z" },
      opts,
    );
    expect(out.result.isError).toBeFalsy();
    expect(out.mutations).toHaveLength(1);
    const [m] = out.mutations;
    expect(m!.baseRev).toBe("r-2222");
    expect(m!.meta).toMatchObject({ tool: "card.season-task.complete", caller: "external" });
    expect(m!.record).toMatchObject({ id: TASK_A, parentId: LIST, orderKey: "V" });
    expect((m!.record as { data: { status: string } }).data.status).toBe("done");
  });

  it("an outside agent writes and ticks task notes through the notes actions", async () => {
    const names = listTools(workspace(), opts).map((t) => t.name);
    expect(names).toContain("card.season-task.setDescription");
    expect(names).toContain("card.season-task.setChecked");

    const notes = "## Plan\n- [ ] Book the room";
    const set = await runTool(workspace(), "card.season-task.setDescription", { cardId: TASK_A, text: notes }, opts);
    expect(set.result.isError).toBeFalsy();
    expect(set.mutations).toHaveLength(1);
    expect((set.mutations[0]!.record as { data: { description: string } }).data.description).toBe(notes);

    const withNotes = [ROOT, list(LIST, "root", "V"), task(TASK_A, LIST, "V", "Write report", { description: notes })];
    const tick = await runTool(withNotes, "card.season-task.setChecked", { cardId: TASK_A, line: 1, checked: true }, opts);
    expect(tick.result.isError).toBeFalsy();
    expect((tick.mutations[0]!.record as { data: { description: string } }).data.description).toBe(
      "## Plan\n- [x] Book the room",
    );

    const wrongLine = await runTool(withNotes, "card.season-task.setChecked", { cardId: TASK_A, line: 0, checked: true }, opts);
    expect(wrongLine.result.isError).toBe(true);
    expect(wrongLine.result.content[0]).toMatchObject({ text: expect.stringContaining("not a checklist item") });
    expect(wrongLine.mutations).toEqual([]);
  });

  it("a read writes nothing", async () => {
    const out = await runTool(workspace(), "workspace.card.get", { cardId: TASK_B }, opts);
    expect(out.result.isError).toBeFalsy();
    expect(out.mutations).toEqual([]);
  });

  it("invalid data is refused and writes nothing", async () => {
    const out = await runTool(
      workspace(),
      "workspace.card.create",
      { parentId: LIST, type: "season-task", title: "Bad", data: { status: "nope" } },
      opts,
    );
    expect(out.result.isError).toBe(true);
    expect(out.mutations).toEqual([]);
  });

  it("a locked card (inside a completed Season) is refused", async () => {
    const ws: WireRecord[] = [
      ROOT,
      {
        id: CYCLE,
        parentId: "root",
        orderKey: "V",
        rev: "r-cyc",
        type: "season-cycle",
        title: "Q2",
        autoTitle: false,
        data: { phase: "completed", startDate: "2026-04-01", endDate: "2026-06-30", goal: "", defaultLayout: "list" },
      },
      task(TASK_A, CYCLE, "V", "Old task"),
    ];
    const out = await runTool(ws, "workspace.card.rename", { cardId: TASK_A, title: "New" }, opts);
    expect(out.result.isError).toBe(true);
    expect(out.mutations).toEqual([]);
  });

  it("a create at an index gets a key between its neighbours", async () => {
    const out = await runTool(
      workspace(),
      "workspace.card.create",
      { parentId: LIST, type: "season-task", title: "Call mum", index: 1 },
      opts,
    );
    expect(out.result.isError).toBeFalsy();
    const [created] = records(out.mutations) as { orderKey: string; baseRev?: unknown; title: string }[];
    expect(out.mutations).toHaveLength(1);
    expect(out.mutations[0]!.baseRev).toBeNull();
    expect(created!.title).toBe("Call mum");
    expect(created!.orderKey > "V" && created!.orderKey < "k").toBe(true);
  });

  it("moving the last of three to the top rewrites only that card", async () => {
    const C = "66666666-6666-4666-8666-666666666666";
    const ws = [...workspace(), task(C, LIST, "t", "Buy eggs")];
    const out = await runTool(ws, "workspace.card.move", { cardId: C, newParentId: LIST, index: 0 }, opts);
    expect(out.result.isError).toBeFalsy();
    const writes = records(out.mutations) as { id: string; orderKey: string }[];
    expect(writes.map((w) => w.id)).toEqual([C]);
    expect(writes[0]!.orderKey < "V").toBe(true);
  });

  it("a reorder rewrites one card and yields the new order", async () => {
    const out = await runTool(workspace(), "workspace.card.move", { cardId: TASK_B, newParentId: LIST, index: 0 }, opts);
    expect(out.result.isError).toBeFalsy();
    expect(out.mutations).toHaveLength(1);
    const keys = new Map([
      [TASK_A, "V"],
      [TASK_B, "k"],
    ]);
    for (const r of records(out.mutations) as { id: string; orderKey: string }[]) keys.set(r.id, r.orderKey);
    expect(keys.get(TASK_B)! < keys.get(TASK_A)!).toBe(true);
  });

  it("a delete with no trash card writes one tombstone for the subtree's top", async () => {
    const ws = [...workspace(), task("55555555-5555-4555-8555-555555555555", TASK_A, "V", "Subtask")];
    const out = await runTool(ws, "workspace.card.delete", { cardId: TASK_A }, opts);
    expect(out.result.isError).toBeFalsy();
    expect(records(out.mutations)).toEqual([{ id: TASK_A, deleted: true }]);
  });
});

describe("partial access (no root record)", () => {
  const HIDDEN_A = "77777777-7777-4777-8777-777777777777";
  const LIST_B = "99999999-9999-4999-8999-999999999999";
  // One shared card sits in a hidden card, the other directly in the (unreadable) root.
  const shared = (): WireRecord[] => [
    list(LIST, HIDDEN_A, "V"),
    { ...list(LIST_B, "root", "V"), title: "Team" },
    task(TASK_A, LIST, "V", "Write report"),
  ];
  const partialOpts = { ...opts, title: "Acme" };
  const text = (out: { result: { content: readonly { text: string }[] } }) => out.result.content.map((c) => c.text).join("\n");

  it("shows the shared cards under a read-only root titled with the workspace", async () => {
    const out = await runTool(shared(), "workspace.card.list", { parentId: "root" }, partialOpts);
    expect(out.result.isError).toBeFalsy();
    expect(text(out)).toContain(LIST);
    expect(text(out)).toContain(LIST_B);
    const root = await runTool(shared(), "workspace.card.get", { cardId: "root" }, partialOpts);
    expect(text(root)).toContain("Acme");
    expect(root.result.structuredContent).toMatchObject({ meta: { capabilities: { canAddChildren: false, canRename: false } } });
  });

  it("a change to a shared card keeps its real parent and key", async () => {
    const out = await runTool(shared(), "workspace.card.rename", { cardId: LIST_B, title: "Team Q3" }, partialOpts);
    expect(out.result.isError).toBeFalsy();
    expect(records(out.mutations)).toEqual([expect.objectContaining({ id: LIST_B, parentId: "root", orderKey: "V", title: "Team Q3" })]);
  });

  it("creates inside a shared card and moves between shared cards", async () => {
    const created = await runTool(shared(), "workspace.card.create", { parentId: LIST_B, type: "season-task", title: "Plan" }, partialOpts);
    expect(created.result.isError).toBeFalsy();
    expect(records(created.mutations)).toEqual([expect.objectContaining({ parentId: LIST_B, title: "Plan" })]);
    const moved = await runTool(shared(), "workspace.card.move", { cardId: TASK_A, newParentId: LIST_B }, partialOpts);
    expect(moved.result.isError).toBeFalsy();
    expect(records(moved.mutations)).toEqual([expect.objectContaining({ id: TASK_A, parentId: LIST_B })]);
  });

  it("deletes a shared card", async () => {
    const out = await runTool(shared(), "workspace.card.delete", { cardId: LIST_B }, partialOpts);
    expect(out.result.isError).toBeFalsy();
    expect(records(out.mutations)).toEqual([{ id: LIST_B, deleted: true }]);
  });

  it("refuses to add to, move into, reorder or rename the root", async () => {
    const calls: [string, JsonObject][] = [
      ["workspace.card.create", { parentId: "root", type: "season-list", title: "Mine" }],
      ["workspace.card.move", { cardId: TASK_A, newParentId: "root" }],
      ["workspace.card.move", { cardId: LIST_B, newParentId: "root", index: 0 }],
      ["workspace.card.rename", { cardId: "root", title: "Mine" }],
    ];
    for (const [name, args] of calls) {
      const out = await runTool(shared(), name, args, partialOpts);
      expect(out.result.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
      expect(out.mutations).toEqual([]);
    }
    const added = await runTool(shared(), "workspace.card.create", { parentId: "root", type: "season-list", title: "Mine" }, partialOpts);
    expect(text(added)).toContain("takes no new cards");
    const reorder = await runTool(shared(), "workspace.card.move", { cardId: LIST_B, newParentId: "root", index: 0 }, partialOpts);
    expect(text(reorder)).toContain("not shared with you");
  });
});
