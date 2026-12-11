import { afterEach, describe, expect, it } from "vitest";
import type { Caller, ToolDescriptor } from "@chlorofil-os/core";
import { permissionsType } from "../../card-types/permissions";
import { createTestRuntime, runCleanups } from "../../__tests__/testRuntime";
import { callerTotals, groupOf, groupRank, permissionMatrix, type MatrixSource } from "../matrix";

afterEach(runCleanups);

function tool(name: string, kind: "read" | "write" | "destructive", exposedTo: ToolDescriptor["exposedTo"]): ToolDescriptor {
  return {
    name,
    title: name,
    description: name,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: {
      readOnlyHint: kind === "read",
      destructiveHint: kind === "destructive",
      idempotentHint: kind === "read",
    },
    exposedTo,
  } as ToolDescriptor;
}

const TOOLS = [
  tool("workspace.card.get", "read", ["ui", "assistant", "external"]),
  tool("workspace.card.rename", "write", ["ui", "assistant", "external"]),
  tool("workspace.card.delete", "destructive", ["ui", "assistant", "external"]),
  tool("workspace.card.trash", "write", ["ui", "assistant"]),
  tool("card.note.append", "write", ["ui", "assistant", "external", "iframe"]),
];

function source(over: Partial<MatrixSource> = {}): MatrixSource {
  return {
    listTools: (caller: Caller) =>
      TOOLS.filter((t) => {
        if (caller.startsWith("card:")) return false;
        if (caller.startsWith("iframe:")) return t.exposedTo.includes("iframe") && t.name.startsWith("card.");
        return t.exposedTo.includes(caller as "external");
      }),
    policyApprovals: () => [],
    sessionApprovals: () => [],
    alwaysApprovals: [],
    ...over,
  };
}

const cell = (rows: ReturnType<typeof permissionMatrix>, name: string, caller: "external" | "assistant" | "iframe" | "card") =>
  rows.find((r) => r.name === name)?.cells[caller];

describe("permissionMatrix", () => {
  it("applies the caller rules: external confirms every write, the others only destructive tools", () => {
    const rows = permissionMatrix(source());
    expect(cell(rows, "workspace.card.get", "external")).toEqual({ state: "auto" });
    expect(cell(rows, "workspace.card.rename", "external")).toEqual({ state: "ask", key: "external:workspace.card.rename" });
    expect(cell(rows, "workspace.card.rename", "assistant")).toEqual({ state: "auto" });
    expect(cell(rows, "workspace.card.delete", "external")).toEqual({ state: "askAlways" });
    expect(cell(rows, "workspace.card.delete", "assistant")).toEqual({ state: "askAlways" });
  });

  it("marks tools a caller is not offered as hidden", () => {
    const rows = permissionMatrix(source());
    expect(cell(rows, "workspace.card.trash", "external")).toEqual({ state: "hidden" });
    expect(cell(rows, "workspace.card.rename", "iframe")).toEqual({ state: "hidden" });
    expect(cell(rows, "card.note.append", "iframe")?.state).toBe("auto");
    expect(cell(rows, "card.note.append", "card")).toEqual({ state: "hidden" });
  });

  it("shows stored approvals, policy first, and never a remembered destructive approval", () => {
    const rows = permissionMatrix(
      source({
        sessionApprovals: () => ["external:workspace.card.rename", "external:workspace.card.delete"],
        alwaysApprovals: ["external:card.note.append"],
        policyApprovals: () => ["assistant:workspace.card.delete"],
      }),
    );
    expect(cell(rows, "workspace.card.rename", "external")).toEqual({ state: "session", key: "external:workspace.card.rename" });
    expect(cell(rows, "card.note.append", "external")).toEqual({ state: "always", key: "external:card.note.append" });
    expect(cell(rows, "workspace.card.delete", "external")).toEqual({ state: "askAlways" });
    expect(cell(rows, "workspace.card.delete", "assistant")).toEqual({ state: "policy" });
  });

  it("totals visible tools and those that run without a prompt", () => {
    const totals = callerTotals(permissionMatrix(source({ sessionApprovals: () => ["external:workspace.card.rename"] })));
    expect(totals.external).toEqual({ visible: 4, unattended: 2 });
    expect(totals.assistant).toEqual({ visible: 5, unattended: 4 });
    expect(totals.card).toEqual({ visible: 0, unattended: 0 });
  });

  it("covers every tool the real registry offers an agent caller", () => {
    const { registry, store } = createTestRuntime();
    const rows = permissionMatrix({
      listTools: registry.listTools,
      policyApprovals: registry.policyApprovals,
      sessionApprovals: registry.sessionApprovals,
      alwaysApprovals: store.getState().ui.toolApprovals ?? [],
    });
    const external = rows.filter((r) => r.cells.external.state !== "hidden").map((r) => r.name);
    expect(external).toEqual([...registry.listTools("external").map((t) => t.name)].sort((a, b) => a.localeCompare(b)));
    expect(cell(rows, "workspace.card.create", "external")?.state).toBe("ask");
    expect(cell(rows, "card.season-task.complete", "external")?.state).toBe("ask");
    expect(cell(rows, "workspace.search", "external")?.state).toBe("auto");
  });
});

describe("groupOf", () => {
  it("groups by what a tool works on, card actions by their type", () => {
    expect(groupOf("workspace.search")).toBe("find");
    expect(groupOf("workspace.card.create")).toBe("items");
    expect(groupOf("workspace.card.delete")).toBe("trash");
    expect(groupOf("workspace.card.history.restore")).toBe("history");
    expect(groupOf("card.season-task.complete")).toBe("type:season-task");
    expect(groupOf("card.trash.setRetention")).toBe("trash");
    expect(groupOf("ui.notify")).toBe("notices");
    expect(groupOf("ui.theme.set")).toBe("navigation");
    expect(groupOf("workspace.watch")).toBe("find");
    expect(groupOf("something.else")).toBe("other");
  });
  it("puts card-type groups after items and other last", () => {
    expect(groupRank("items")).toBeLessThan(groupRank("type:season-task"));
    expect(groupRank("type:season-task")).toBeLessThan(groupRank("trash"));
    expect(groupRank("other")).toBeGreaterThan(groupRank("transfer"));
  });
  it("gives every tool the real registry offers a named group", () => {
    const { registry } = createTestRuntime();
    const names = new Set<string>();
    for (const c of ["external", "assistant", "iframe:x", "card:x"] as const) for (const t of registry.listTools(c)) names.add(t.name);
    expect([...names].filter((n) => groupOf(n) === "other")).toEqual([]);
  });
});

describe("season-permissions isValid", () => {
  it("accepts the default and every caller filter", () => {
    expect(permissionsType.isValid(permissionsType.defaultData())).toBe(true);
    expect(permissionsType.isValid({ caller: "all", writesOnly: true })).toBe(true);
  });
  it("rejects unknown callers, wrong types and extra fields", () => {
    expect(permissionsType.isValid({ caller: "ui", writesOnly: false })).toBe(false);
    expect(permissionsType.isValid({ caller: "external", writesOnly: "no" })).toBe(false);
    expect(permissionsType.isValid({ caller: "external", writesOnly: false, extra: 1 })).toBe(false);
    expect(permissionsType.isValid(null)).toBe(false);
  });
});
