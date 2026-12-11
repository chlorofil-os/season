/**
 * The headless Season runtime (docs/BACKEND.md §4.6.4): `@chlorofil-os/core` with the ChloroFilOS
 * built-in and Season card types, with no mount and no DOM. The backend MCP server
 * (`server/src/mcp.ts`, §4.6.8) runs every tool call through it, so `isValid`, `locked`, card
 * actions and the registry's caller rules apply to an outside agent exactly as they do to the UI.
 *
 * One call is stateless: the caller passes the workspace's records as the contract's L2 pull
 * returns them; `runTool` loads them into a fresh store, makes the registry call as caller
 * `external`, and returns the L2 push mutations (each with its `baseRev`) that turn the stored
 * records into the store's new tree. The server never sees the card rules; it gets only those
 * writes, conflict-checked against the revs that were read.
 *
 * Partial access (contract L4): a caller who cannot read the root gets no root record from the
 * pull, only the cards shared with them. As the ChloroFilOS client does, the runtime then shows a
 * synthetic root holding the topmost readable cards (`documentOf`). That root is not stored, so a
 * call that would change it, or add, move or reorder a card directly inside it, is refused
 * (`diffTrees`); a change to a shared card goes back to its real parent and key.
 *
 * Built for Node by `scripts/build-runtime.mjs` into `server/dist-runtime/season-runtime.mjs`.
 */
import {
  createAuditLog,
  createCommandRegistry,
  createStore,
  getCardType,
  initialStateFor,
  parseWorkspace,
  persistedUi,
  reducer,
  registerCardType,
  registerCardTypeTools,
  registerFunction,
  registerWorkspaceTools,
  type CardNode,
  type CardTypeDef,
  type JsonValue,
  type ToolDescriptor,
  type ToolResult,
  type WorkspaceState,
  type WorkspaceToolHooks,
} from "@chlorofil-os/core";
import {
  activityType,
  approvalsType,
  appType,
  assistantType,
  containerType,
  debugType,
  fileType,
  linkType,
  noteType,
  queryType,
  shortcutsType,
  templatesType,
  trashType,
} from "@chlorofil-os/react";
import { registerSeasonCardTypes } from "../card-types";
import { registerSeasonFunctions } from "../functions/dateFunctions";
import { keyBetween } from "./orderKey";

/**
 * The framework built-ins the mount registers while `config.ts` keeps `BUILT_IN_TYPES` true, so a
 * workspace the app wrote loads here with the same types (the `dock` type is not exported).
 */
const BUILT_IN_TYPES: readonly CardTypeDef[] = [
  containerType,
  noteType,
  linkType,
  fileType,
  queryType,
  templatesType,
  trashType,
  assistantType,
  appType,
  activityType,
  shortcutsType,
  approvalsType,
  debugType,
] as readonly CardTypeDef[];

/**
 * Tools an outside agent does not get. `ui.*` drive a shell; navigation and undo/redo need the
 * session a stateless call does not have; `workspace.card.copy` is not offered by a backend MCP
 * server (spec 07-commands §5.1); the rest read or write state outside the card tree.
 */
const EXCLUDED = [
  /^ui\./,
  /^workspace\.nav\./,
  /^workspace\.(undo|redo)$/,
  /^workspace\.card\.copy$/,
  /^workspace\.(export|import)/,
  /^workspace\.history\./,
  /^workspace\.card\.history/,
  /^workspace\.tick$/,
];

/** A card record as the contract's L2 `sync/pull` returns it. */
export interface WireRecord {
  readonly id: string;
  readonly parentId: string | null;
  readonly orderKey: string;
  readonly rev: string;
  readonly type: string;
  readonly title: string;
  readonly autoTitle: boolean;
  readonly data: unknown;
  readonly capabilities?: Readonly<Record<string, boolean>>;
  readonly tile?: unknown;
  readonly binned?: unknown;
  readonly deleted?: boolean;
  readonly createdAt?: string;
  readonly createdBy?: string;
  readonly updatedAt?: string;
  readonly updatedBy?: string;
}

/** A contract `CardWrite`: a live card, or `{ id, deleted: true }`. */
export type CardWrite =
  | {
      readonly id: string;
      readonly parentId: string | null;
      readonly orderKey: string;
      readonly type: string;
      readonly title: string;
      readonly autoTitle: boolean;
      readonly data: unknown;
      readonly capabilities: Readonly<Record<string, boolean>>;
      readonly tile?: unknown;
      readonly binned?: unknown;
    }
  | { readonly id: string; readonly deleted: true };

/** A contract L2 push `Mutation`. */
export interface Mutation {
  readonly mutationId: string;
  readonly baseRev: string | null;
  readonly record: CardWrite;
  readonly meta: { readonly tool: string; readonly caller: "external"; readonly auditId: string };
}

export interface RunOptions {
  /** Audit times and the card actions' clock (`env.now`). */
  readonly now: () => Date;
  /** Call ids, the ids of created cards and the mutation ids. */
  readonly newId: () => string;
  /** The synthetic root's title when the caller cannot read the root (the workspace's title). */
  readonly title?: string;
}

/** The synthetic root's title when the caller passes none. */
export const SHARED_ROOT_TITLE = "Shared with you";

/**
 * The synthetic root's capabilities: the ChloroFilOS client's (no rename, delete, resize or move)
 * and no new arrivals, so a create or move into it is refused before it runs and `workspace.card.get`
 * reports it. Its children may still leave it (into another shared card); a reorder among them is
 * refused by `diffTrees`, since `canMoveChildren` off would stop leaves too.
 */
const LOCKED = { canRename: false, canDelete: false, canResize: false, canMove: false, canAddChildren: false } as const;

/** A change the synthetic root cannot store: it is refused with this message. */
export class SharedRootError extends Error {}

const SHARED_ROOT_REFUSAL =
  "The top level of this workspace is not shared with you, so nothing can be added to it, moved into it, " +
  "reordered in it or changed on it. Work inside the shared cards: workspace.card.list with parentId \"root\" lists them.";

export interface RunOutcome {
  readonly result: ToolResult;
  /** Empty for a read, a refusal or an error. */
  readonly mutations: readonly Mutation[];
}

let registered = false;

/** Registers the date functions, built-in and Season card types once per process (boot order of `main.tsx`). */
export function bootRuntime(): void {
  if (registered) return;
  registerSeasonFunctions(registerFunction);
  for (const def of BUILT_IN_TYPES) if (!getCardType(def.type)) registerCardType(def);
  registerSeasonCardTypes();
  registered = true;
}

/** Navigation hooks for `workspace.nav.*`: a headless runtime has no history stack. */
const NO_HISTORY: WorkspaceToolHooks["history"] = {
  back: () => {},
  forward: () => {},
  canGoBack: () => false,
  canGoForward: () => false,
};

/** Whether an outside agent is offered `name`. */
export function exposed(name: string): boolean {
  return !EXCLUDED.some((re) => re.test(name));
}

/** A registry over `state` with every tool, `external` calls to the exposed ones pre-approved. */
function registryFor(state: WorkspaceState, opts: RunOptions) {
  bootRuntime();
  const store = createStore(reducer, state);
  const audit = createAuditLog();
  const registry = createCommandRegistry(store, {
    audit,
    now: opts.now,
    newId: opts.newId,
    autoAllow: { allow: [{ caller: "external", tools: "*" }] },
  });
  registerWorkspaceTools(registry, {
    audit,
    history: NO_HISTORY,
    copyLink: async (id) => ({ url: id, copied: false }),
  });
  registerCardTypeTools(registry);
  return { store, registry };
}

/** Whether `records` lack the root, so the caller sees the workspace through a synthetic root. */
export const isPartial = (records: readonly WireRecord[]): boolean =>
  !records.some((r) => r.id === "root" && r.deleted !== true);

/**
 * The records as a ChloroFilOS document: the tree, siblings by `(orderKey, id)` as the engine
 * orders them, and a fresh `ui` (the contract's records carry none, and no tool reads it here).
 * Without a root record, a synthetic root titled `title` holds every card whose parent is not
 * among the records.
 */
export function documentOf(records: readonly WireRecord[], title = SHARED_ROOT_TITLE): { tree: unknown; ui: unknown } {
  const live = records.filter((r) => r.deleted !== true);
  const byParent = new Map<string | null, WireRecord[]>();
  for (const r of live) {
    const list = byParent.get(r.parentId) ?? [];
    list.push(r);
    byParent.set(r.parentId, list);
  }
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const build = (r: WireRecord): unknown => {
    const { parentId: _p, orderKey: _o, rev: _r, deleted: _d, ...fields } = r;
    const kids = (byParent.get(r.id) ?? []).sort((a, b) => cmp(a.orderKey, b.orderKey) || cmp(a.id, b.id));
    return { capabilities: {}, ...fields, children: kids.map(build) };
  };
  const ids = new Set(live.map((r) => r.id));
  if (isPartial(live)) {
    const shared: WireRecord = { id: "root", parentId: null, orderKey: "V", rev: "", type: "container", title, autoTitle: false, data: {}, capabilities: LOCKED };
    byParent.set("root", live.filter((r) => r.parentId === null || !ids.has(r.parentId)));
    live.push(shared);
  }
  const root = live.find((r) => r.id === "root");
  if (!root) throw new Error("The workspace has no root card");
  const rootDef = getCardType(root.type);
  if (!rootDef) throw new Error(`The root's type ${root.type} is not registered`);
  return { tree: build(root), ui: persistedUi(initialStateFor(rootDef).ui) };
}

/** `records` as a workspace state, or throws with the parse error. */
export function stateOf(records: readonly WireRecord[], title?: string): WorkspaceState {
  bootRuntime();
  const parsed = parseWorkspace(documentOf(records, title));
  if (!parsed.ok) throw new Error(`The workspace does not load: ${parsed.error}`);
  return parsed.state;
}

/** The tools an outside agent is offered, as `external` sees them. */
export function listTools(records: readonly WireRecord[], opts: RunOptions): readonly ToolDescriptor[] {
  const { registry } = registryFor(stateOf(records, opts.title), opts);
  return registry.listTools("external").filter((t) => exposed(t.name));
}

/** Runs `name` as caller `external` on `records`; the writes that store its effect. */
export async function runTool(
  records: readonly WireRecord[],
  name: string,
  args: JsonValue,
  opts: RunOptions,
): Promise<RunOutcome> {
  if (!exposed(name)) {
    return { result: errorResult(`Tool ${name} is not offered here`), mutations: [] };
  }
  const before = stateOf(records, opts.title);
  const { store, registry } = registryFor(before, opts);
  const result = await registry.callTool(name, args, "external");
  if (result.isError) return { result, mutations: [] };
  let writes: CardWrite[];
  try {
    writes = diffTrees(before.tree, store.getState().tree, records);
  } catch (error) {
    if (error instanceof SharedRootError) return { result: errorResult(error.message), mutations: [] };
    throw error;
  }
  const auditId = opts.newId();
  const meta = { tool: name.slice(0, 60), caller: "external" as const, auditId };
  const revs = new Map(records.map((r) => [r.id, r.rev]));
  const mutations = writes.map((record) => ({
    mutationId: opts.newId(),
    baseRev: revs.get(record.id) ?? null,
    record,
    meta,
  }));
  return { result, mutations };
}

function errorResult(text: string): ToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

interface Placed {
  readonly node: CardNode;
  readonly parentId: string | null;
  readonly depth: number;
}

function flatten(tree: CardNode): Map<string, Placed> {
  const out = new Map<string, Placed>();
  const walk = (node: CardNode, parentId: string | null, depth: number) => {
    out.set(node.id, { node, parentId, depth });
    for (const child of node.children) walk(child, node.id, depth + 1);
  };
  walk(tree, null, 0);
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Whether the stored fields of a card differ (children, stamps and placement aside). */
function fieldsChanged(a: CardNode, b: CardNode): boolean {
  return (
    a.type !== b.type ||
    a.title !== b.title ||
    a.autoTitle !== b.autoTitle ||
    !same(a.data, b.data) ||
    !same(a.capabilities, b.capabilities) ||
    !same(a.tile, b.tile) ||
    !same(a.binned, b.binned)
  );
}

/**
 * The card writes that turn `before` (stored with `records`' order keys) into `after`.
 *
 * - A card new in `after`, moved to another parent, or out of key order among its siblings gets
 *   a key between its neighbours; the longest run of siblings already in key order keeps its keys
 *   (`inOrder`), so a reorder writes only the cards that moved.
 * - A card gone from `after` is deleted; only the topmost of a removed subtree, since deleting a
 *   card deletes its subtree.
 * - Order: parents before children, deletes last.
 * - Without a root record (`isPartial`), `before` has a synthetic root. A change to it, or a card
 *   added, moved or reordered directly inside it, throws `SharedRootError`; a card that stays in
 *   it keeps its real parent and key.
 */
export function diffTrees(before: CardNode, after: CardNode, records: readonly WireRecord[]): CardWrite[] {
  const was = flatten(before);
  const now = flatten(after);
  const storedKey = new Map(records.map((r) => [r.id, r.orderKey]));
  const storedParent = new Map(records.map((r) => [r.id, r.parentId]));
  const partial = isPartial(records);
  const keyOf = new Map<string, string>();

  if (partial && fieldsChanged(before, after)) throw new SharedRootError(SHARED_ROOT_REFUSAL);
  for (const { node } of now.values()) {
    const kids = node.children;
    if (partial && node.id === after.id) {
      const order = new Map(before.children.map((c, i) => [c.id, i]));
      const keep = inOrder(kids.map((c) => order.get(c.id)));
      if (keep.some((k) => !k)) throw new SharedRootError(SHARED_ROOT_REFUSAL);
      for (const c of kids) keyOf.set(c.id, storedKey.get(c.id)!);
      continue;
    }
    const keep = inOrder(
      kids.map((c) => {
        const prior = was.get(c.id);
        return prior !== undefined && prior.parentId === node.id ? storedKey.get(c.id) : undefined;
      }),
    );
    let prev: string | null = null;
    for (let i = 0; i < kids.length; i++) {
      const id = kids[i]!.id;
      if (keep[i]) {
        prev = storedKey.get(id)!;
        keyOf.set(id, prev);
        continue;
      }
      let next: string | null = null;
      for (let j = i + 1; j < kids.length; j++) {
        if (keep[j]) {
          next = storedKey.get(kids[j]!.id)!;
          break;
        }
      }
      prev = keyBetween(prev, next);
      keyOf.set(id, prev);
    }
  }
  keyOf.set(after.id, storedKey.get(after.id) ?? "V");

  const live: { write: CardWrite; depth: number }[] = [];
  for (const [id, { node, parentId, depth }] of now) {
    const prior = was.get(id);
    const orderKey = keyOf.get(id)!;
    const moved = prior === undefined || prior.parentId !== parentId || storedKey.get(id) !== orderKey;
    if (prior !== undefined && !moved && !fieldsChanged(prior.node, node)) continue;
    if (partial && id === after.id) continue;
    const realParent = partial && parentId === after.id ? (storedParent.get(id) ?? null) : parentId;
    live.push({ write: liveWrite(node, realParent, orderKey), depth });
  }
  live.sort((a, b) => a.depth - b.depth);

  const deletes: CardWrite[] = [];
  for (const [id, { parentId }] of was) {
    if (now.has(id)) continue;
    if (parentId !== null && !now.has(parentId)) continue;
    deletes.push({ id, deleted: true });
  }
  return [...live.map((l) => l.write), ...deletes];
}

/**
 * Which of `keys` (a sibling's stored key, or undefined for a card that needs a new one) keep their
 * key: the longest strictly increasing run, so a move writes as few siblings as possible.
 */
export function inOrder<K extends string | number>(keys: readonly (K | undefined)[]): boolean[] {
  const length = keys.map(() => 0);
  const from = keys.map(() => -1);
  let best = -1;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (k === undefined) continue;
    length[i] = 1;
    for (let j = 0; j < i; j++) {
      const kj = keys[j];
      if (kj !== undefined && kj < k && length[j]! + 1 > length[i]!) {
        length[i] = length[j]! + 1;
        from[i] = j;
      }
    }
    if (best === -1 || length[i]! > length[best]!) best = i;
  }
  const keep = keys.map(() => false);
  for (let i = best; i !== -1; i = from[i]!) keep[i] = true;
  return keep;
}

function liveWrite(node: CardNode, parentId: string | null, orderKey: string): CardWrite {
  return {
    id: node.id,
    parentId,
    orderKey,
    type: node.type,
    title: node.title,
    autoTitle: node.autoTitle,
    data: node.data,
    capabilities: node.capabilities as Readonly<Record<string, boolean>>,
    ...(node.tile === undefined ? {} : { tile: node.tile }),
    ...(node.binned === undefined ? {} : { binned: node.binned }),
  };
}
