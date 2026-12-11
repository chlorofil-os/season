/**
 * Tool permission matrix (prototype, LLD §7.8): for every registered tool and every non-`ui`
 * caller kind, whether the caller sees the tool and what a call does: runs, asks, always asks, or
 * runs on a stored approval. Pure: it reads the registry's listings and approval lists only.
 *
 * Mirrors ChloroFilOS `callerPolicy` (spec 07-commands §4): `external` confirms every tool that is
 * not read-only; `assistant`, `iframe` and `card` confirm destructive tools; a destructive tool's
 * approval is never remembered (only a host policy pre-approves it). A tool's `confirmWhen`
 * (argument-dependent confirmation) is not in its descriptor, so the prototype cannot show it.
 */
import type { Caller, CallerKind, ToolDescriptor } from "@chlorofil-os/core";

/** The caller kinds the matrix shows: everyone but `ui`, which never confirms. */
export const MATRIX_CALLERS = ["external", "assistant", "iframe", "card"] as const;
export type MatrixCaller = (typeof MATRIX_CALLERS)[number];

/** A sample caller per kind: visibility depends on the kind only, never on the card id. */
const SAMPLE: Record<MatrixCaller, Caller> = {
  external: "external",
  assistant: "assistant",
  iframe: "iframe:matrix",
  card: "card:matrix",
};

/**
 * One cell. `hidden`: not offered to the caller. `auto`: runs without asking. `ask`: asks, and
 * the answer may be remembered. `askAlways`: asks every time (destructive). `policy` / `session` /
 * `always`: would ask, but an approval from that source lets it run.
 */
export type CellState = "hidden" | "auto" | "ask" | "askAlways" | "policy" | "session" | "always";

export interface MatrixCell {
  readonly state: CellState;
  /** `<callerKind>:<tool>`, the key `ui.toolApprovals.set` takes; set when the cell can be granted or revoked. */
  readonly key?: string;
}

export interface MatrixRow {
  readonly name: string;
  /** What the tool works on (`groupOf`), for grouping rows. */
  readonly group: string;
  readonly title: string;
  readonly kind: "read" | "write" | "destructive";
  readonly cells: Readonly<Record<MatrixCaller, MatrixCell>>;
}

/** What the matrix reads: the registry's listings and the three approval sources. */
export interface MatrixSource {
  readonly listTools: (caller: Caller) => readonly ToolDescriptor[];
  readonly policyApprovals: () => readonly string[];
  readonly sessionApprovals: () => readonly string[];
  readonly alwaysApprovals: readonly string[];
}

function confirms(tool: ToolDescriptor, kind: CallerKind): boolean {
  if (kind === "ui") return false;
  if (kind === "external") return !tool.annotations.readOnlyHint;
  return tool.annotations.destructiveHint;
}

function cellFor(tool: ToolDescriptor, kind: MatrixCaller, sets: ApprovalSets): MatrixCell {
  const key = `${kind}:${tool.name}`;
  if (!confirms(tool, kind)) return { state: "auto" };
  if (sets.policy.has(key)) return { state: "policy" };
  if (tool.annotations.destructiveHint) return { state: "askAlways" };
  if (sets.session.has(key)) return { state: "session", key };
  if (sets.always.has(key)) return { state: "always", key };
  return { state: "ask", key };
}

interface ApprovalSets {
  readonly policy: ReadonlySet<string>;
  readonly session: ReadonlySet<string>;
  readonly always: ReadonlySet<string>;
}

function kindOf(tool: ToolDescriptor): MatrixRow["kind"] {
  if (tool.annotations.readOnlyHint) return "read";
  return tool.annotations.destructiveHint ? "destructive" : "write";
}

/**
 * Groups in display order. `card.<type>.*` tools group under `type:<type>` (placed after `items`);
 * everything else by what it works on. Unknown tools fall into `other`.
 */
export const GROUP_ORDER = [
  "find",
  "items",
  "types",
  "trash",
  "history",
  "templates",
  "notices",
  "people",
  "navigation",
  "transfer",
  "other",
] as const;

const PREFIX_GROUPS: readonly (readonly [string, string])[] = [
  ["workspace.search", "find"],
  ["workspace.card.get", "find"],
  ["workspace.card.list", "find"],
  ["workspace.card.query", "find"],
  ["workspace.watch", "find"],
  ["workspace.card.trash", "trash"],
  ["workspace.card.delete", "trash"],
  ["workspace.card.restore", "trash"],
  ["workspace.card.archive", "trash"],
  ["workspace.trash.", "trash"],
  ["card.trash.", "trash"],
  ["workspace.card.history", "history"],
  ["workspace.history.", "history"],
  ["workspace.undo", "history"],
  ["workspace.redo", "history"],
  ["workspace.card.", "items"],
  ["workspace.share.", "items"],
  ["workspace.template.", "templates"],
  ["workspace.notify", "notices"],
  ["ui.notify", "notices"],
  ["workspace.people.", "people"],
  ["workspace.nav.", "navigation"],
  ["ui.", "navigation"],
  ["workspace.export", "transfer"],
  ["workspace.import", "transfer"],
];

/** The group of a tool: a `GROUP_ORDER` id, or `type:<type>` for a card type's own actions. */
export function groupOf(name: string): string {
  for (const [prefix, group] of PREFIX_GROUPS) if (name.startsWith(prefix)) return group;
  const card = /^card\.([^.]+)\./.exec(name);
  return card ? `type:${card[1]}` : "other";
}

/** Sort position of a group: card-type groups sit where `types` is, in name order. */
export function groupRank(group: string): number {
  const at = (GROUP_ORDER as readonly string[]).indexOf(group.startsWith("type:") ? "types" : group);
  return at === -1 ? GROUP_ORDER.length : at;
}

/** Rows for every tool any non-`ui` caller sees, sorted by name. */
export function permissionMatrix(source: MatrixSource): readonly MatrixRow[] {
  const sets: ApprovalSets = {
    policy: new Set(source.policyApprovals()),
    session: new Set(source.sessionApprovals()),
    always: new Set(source.alwaysApprovals),
  };
  const visible = new Map<MatrixCaller, ReadonlySet<string>>();
  const tools = new Map<string, ToolDescriptor>();
  for (const kind of MATRIX_CALLERS) {
    const listed = source.listTools(SAMPLE[kind]);
    visible.set(kind, new Set(listed.map((t) => t.name)));
    for (const t of listed) tools.set(t.name, t);
  }
  return [...tools.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((tool) => {
      const cells = {} as Record<MatrixCaller, MatrixCell>;
      for (const kind of MATRIX_CALLERS) {
        cells[kind] = visible.get(kind)?.has(tool.name)
          ? cellFor(tool, kind, sets)
          : { state: "hidden" };
      }
      return { name: tool.name, group: groupOf(tool.name), title: tool.title, kind: kindOf(tool), cells };
    });
}

/** Per caller: how many tools it sees, and how many of those run without asking anyone. */
export function callerTotals(rows: readonly MatrixRow[]): Record<MatrixCaller, { visible: number; unattended: number }> {
  const out = {} as Record<MatrixCaller, { visible: number; unattended: number }>;
  for (const kind of MATRIX_CALLERS) {
    const cells = rows.map((r) => r.cells[kind]).filter((c) => c.state !== "hidden");
    out[kind] = {
      visible: cells.length,
      unattended: cells.filter((c) => c.state !== "ask" && c.state !== "askAlways").length,
    };
  }
  return out;
}
