/**
 * Season backend engine: the ChloroFilOS backend contract (contract/openapi.yaml, asyncapi.yaml)
 * over an in-memory model that src/persist.ts writes through to PostgreSQL (docs/BACKEND.md §2).
 *
 * Derived from the ChloroFilOS contract fake (chlorofil `contract/fake/server.mjs`, 655d736), whose
 * rules it keeps: placement, tombstones, checkpoints, ETags, L4 roles and private paths, history,
 * activity, notifications. Season's changes:
 * - configuration from `SEASON_*` environment variables, not argv (`flag`);
 * - revisions and checkpoints are stable across restarts (`BOOT` is fixed, counters persisted);
 * - identity comes from src/auth.ts (`req.seasonUser`, the `directory` hooks), not `Bearer user:<name>`;
 * - every write marks what it changed in `dirty`, and `handle` flushes it (src/persist.ts) before
 *   answering; timers (scheduled notifications) flush through `afterBackground`;
 * - no `/_fake/*` test hooks; `handle(req, res)` is exported instead of a listening server.
 */
import { createHmac, randomUUID } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";

/** `SEASON_<NAME>` (dashes as underscores), else `fallback`. */
const flag = (name, fallback) => {
  const v = process.env[`SEASON_${name.toUpperCase().replace(/-/g, "_")}`];
  return v === undefined || v === "" ? fallback : v;
};
const PORT = Number(flag("port", "4011"));
const HOST = flag("host", "127.0.0.1");
const IMPLEMENTED = ["L0", "L1", "L2", "L3", "L4", "L5"];
const requested = flag("levels", "L0,L1,L2,L3,L4,L5").split(",").map((l) => l.trim());
const LEVELS = requested.filter((l) => IMPLEMENTED.includes(l));
if (LEVELS.length !== requested.length) {
  console.error(`fake: only ${IMPLEMENTED.join(",")} are implemented; serving ${LEVELS.join(",")}`);
}
if (!LEVELS.includes("L0")) LEVELS.unshift("L0");
const CONFLICT_POLICY = flag("conflict-policy", "client");
const TOMBSTONE_RETENTION = Number(flag("tombstone-retention", "2592000"));
const MAX_DOCUMENT_BYTES = Number(flag("max-document-bytes", String(4 * 1024 * 1024)));
const POLL_MIN_SECONDS = 1;
const MAX_PUSH_MUTATIONS = 500;
const MAX_PULL_LIMIT = 1000;
/** `limits.maxCardDataBytes`: a card's `data` as UTF-8 JSON (`--max-card-data-bytes`). */
const MAX_CARD_DATA_BYTES = Number(flag("max-card-data-bytes", "1048576"));
/** `limits.maxDepth`: the deepest `depth` a card read serves; a larger one is capped. */
const MAX_DEPTH = 64;
const SHARE = LEVELS.includes("L4");
/** L5: `POST …/blobs`, `GET` / `DELETE …/blobs/{id}`. */
const BLOBS = LEVELS.includes("L5");
/** `limits.maxBlobBytes` at L5 (`--max-blob-bytes`). */
const MAX_BLOB_BYTES = Number(flag("max-blob-bytes", String(10 * 1024 * 1024)));
const BEARER = SHARE || flag("auth", "bearer") === "bearer";
/**
 * SEASON_ASSISTANT_UPSTREAM: a `createAssistantTurn` server on loopback (the framework's
 * contract/dev/assistant.mjs on a provider API key) that turns are relayed to after this server's own checks
 * (BACKEND.md §4.5). It has no auth of its own, so only this server may reach it.
 */
const ASSISTANT_UPSTREAM = (process.env.SEASON_ASSISTANT_UPSTREAM ?? "").replace(/\/+$/, "");
/**
 * Default features: everything but `assistant`, which is on with an upstream model
 * (SEASON_ASSISTANT_UPSTREAM) or a stub script (SEASON_ASSISTANT_SCRIPT, the scripted turns below).
 */
const FEATURES = flag(
  "features",
  `import,export,activity,notifications,history${process.env.SEASON_ASSISTANT_SCRIPT || ASSISTANT_UPSTREAM ? ",assistant" : ""}`,
).split(",").filter(Boolean);
const IMPORT = FEATURES.includes("import");
/** `--features export`: `GET …/export`. */
const EXPORT = FEATURES.includes("export");
/** `--features importAsync` (with `import`): an import answers 202 with a job, `GET /jobs/{id}`. */
const IMPORT_ASYNC = IMPORT && FEATURES.includes("importAsync");
const ASSISTANT = FEATURES.includes("assistant");
/** `--features activity` (needs L1 and bearer auth). */
const ACTIVITY = FEATURES.includes("activity") && BEARER && LEVELS.includes("L1");
/** `--features notifications` (needs bearer auth). */
const NOTIFICATIONS = FEATURES.includes("notifications") && BEARER;
/** `--features history` (needs L1): card versions, `GET …/cards/{id}/history`. */
const HISTORY = FEATURES.includes("history") && LEVELS.includes("L1");
/** `limits.historyRetentionSeconds` with feature history; versions past 10000 per workspace drop. */
const HISTORY_RETENTION = 2592000;
const MAX_VERSIONS = 10000;
if ((FEATURES.includes("activity") && !ACTIVITY) || (FEATURES.includes("notifications") && !NOTIFICATIONS)) {
  console.error("fake: activity needs L1 and bearer auth, notifications bearer auth (--auth bearer or L4)");
}
const SCRIPT_FILE = flag("assistant-script", null);
/** The assistant's scripted turns (`--assistant-script`); the next one to answer. */
const SCRIPT = SCRIPT_FILE ? JSON.parse(readFileSync(SCRIPT_FILE, "utf8")) : [];
if (!Array.isArray(SCRIPT)) throw new Error("--assistant-script: the file is not a JSON array");
let scriptAt = 0;
const MAX_ASSISTANT_TOOLS = 128;

/** Fixed (not per boot): revisions and checkpoints survive restarts; `counter` is persisted. */
const BOOT = "s";
let counter = 0;
const nextRev = () => `${BOOT}-${++counter}`;
const checkpointOf = (seq) => `${BOOT}.${seq}`;
/** The sequence number of a checkpoint this boot issued, else null (expired). */
const seqOf = (checkpoint) => {
  const [boot, n] = String(checkpoint).split(".");
  return boot === BOOT && /^\d+$/.test(n ?? "") ? Number(n) : null;
};
/** Processed push mutations: mutationId → [outcome array, entry] (spec 06-persistence-sync §7, replay). */
const mutations = new Map();
/** Stream tickets: ticket → { until (ms), user }. */
const tickets = new Map();
/** Link tokens (L4): token → { wsId, linkId }; revoked ones answer 410. */
const linkTokens = new Map();
const revokedTokens = new Set();
const now = () => new Date().toISOString();

/**
 * What writes changed since the last flush (src/persist.ts): card records by workspace, workspaces
 * whose other state (meta, grants, links, schemas, scheduled, ui) may have changed, deleted
 * workspaces, push mutations to remember. `handle` flushes after every request; background work
 * (a scheduled notification's timer) calls `afterBackground`.
 */
export const dirty = {
  cards: new Map(),
  workspaces: new Set(),
  deleted: new Set(),
  mutations: new Set(),
  /** Inboxes, channels, preferences, push subscriptions, watches or held deliveries may have changed. */
  notifications: false,
  /** Blob keys (`<ws>/<id>`) → "put" | "delete". */
  blobs: new Map(),
};
const markWorkspace = (wsId) => dirty.workspaces.add(wsId);
const markCard = (wsId, id) => {
  markWorkspace(wsId);
  const ids = dirty.cards.get(wsId) ?? new Set();
  ids.add(id);
  dirty.cards.set(wsId, ids);
};
/** The flush src/persist.ts installs: writes `dirty` to the database and clears it. */
let flush = async () => {};
export function setFlush(fn) {
  flush = fn;
}
/** Flushes after work outside a request (timers); a failed flush ends the process (see `handle`). */
function afterBackground() {
  flush().catch((error) => {
    console.error("flush failed after background work", error);
    process.exit(1);
  });
}
const quoted = (rev) => `"${rev}"`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARD_ID = /^(root|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const ORDER_KEY = /^[0-9A-Za-z]*[1-9A-Za-z]$/;
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const FIELDS = ["type", "title", "autoTitle", "data", "capabilities", "tile", "binned"];
/** The merge fields a version names as changed (spec 06-persistence-sync §11), `place` besides. */
const VERSION_FIELDS = ["title", "autoTitle", "data", "capabilities", "tile", "binned"];
/** A record's meta stamps (decision 150): read-only on the wire, assigned here. */
const STAMPS = ["createdAt", "createdBy", "updatedAt", "updatedBy"];

/** Fixed-width key for the i-th sibling of a document PUT: sorts as the index, ends in `V`. */
function indexKey(i) {
  let digits = "";
  for (let n = i, k = 0; k < 4; k++, n = Math.floor(n / 62)) digits = DIGITS[n % 62] + digits;
  return `${digits}V`;
}

/** @type {Map<string, Workspace>} */
const workspaces = new Map();

/**
 * @typedef {{ id: string, records: Map<string, any>, seqs: Map<string, number>, seq: number,
 *   streams: Set<{ res: import("node:http").ServerResponse, user: string | null }>,
 *   docRev: string | null, ui: any, createdAt: string, updatedAt: string,
 *   schemas: { rev: string, info: any }, grants: Map<string, any>, links: Map<string, any>,
 *   redeemed: Map<string, Set<string>>, activity: any[], scheduled: Map<string, any>,
 *   parents: Map<string, string | null> }} Workspace
 */

function newWorkspace(id) {
  const at = now();
  const ws = {
    id,
    records: new Map(),
    seqs: new Map(),
    seq: 0,
    streams: new Set(),
    docRev: null,
    ui: undefined,
    createdAt: at,
    updatedAt: at,
    schemas: { rev: nextRev(), info: { types: {} } },
    grants: new Map(),
    links: new Map(),
    redeemed: new Map(),
    activity: [],
    scheduled: new Map(),
    parents: new Map(),
    versions: [],
  };
  workspaces.set(id, ws);
  markWorkspace(id);
  return ws;
}

/* ------------------------------------------------------------------ access (L4) */

const RANK = { viewer: 1, editor: 2, owner: 3 };
const ROLES = Object.keys(RANK);

/** The user of a request (resolved by src/auth.ts before `handle`), else null. */
const userOf = (req) => req.seasonUser ?? null;

/**
 * The user directory (src/auth.ts installs it with `setDirectory`): display names, emails, the
 * user an email principal stands for, group members.
 */
let directory = {
  nameOf: (id) => id,
  emailOf: (_id) => undefined,
  userIdByEmail: (_email) => undefined,
  groupMembers: (_id) => [],
};
export function setDirectory(d) {
  directory = d;
}

/** Whether `principal` names `user`. */
const names = (principal, user) =>
  (principal.kind === "user" && principal.id === user) ||
  (principal.kind === "email" && directory.userIdByEmail(String(principal.email)) === user) ||
  (principal.kind === "group" && directory.groupMembers(principal.id).includes(user));

/** `id` and its live ancestors, the card first. */
function lineage(ws, id) {
  const out = [];
  for (let r = ws.records.get(id); r && !r.deleted; r = r.parentId ? ws.records.get(r.parentId) : null) {
    out.push(r.id);
  }
  return out;
}

const linkLive = (link) => !link.expiresAt || Date.parse(link.expiresAt) > Date.now();

/**
 * `user`'s effective role on `id` and where it comes from: the highest grant or redeemed live
 * link on the card or an ancestor (`path`: the card and its ancestors, default its live
 * lineage). Without L4 everyone is an owner.
 */
function access(ws, user, id, path = lineage(ws, id)) {
  if (!SHARE) return { role: "owner", source: { kind: "workspace-owner" } };
  let best = { role: null, source: { kind: "anonymous" } };
  const consider = (role, source) => {
    if (!best.role || RANK[role] > RANK[best.role]) best = { role, source };
  };
  const ids = new Set(path);
  for (const g of ws.grants.values()) {
    if (ids.has(g.cardId) && names(g.principal, user)) consider(g.role, { kind: "grant", cardId: g.cardId });
  }
  for (const linkId of ws.redeemed.get(user) ?? []) {
    const link = ws.links.get(linkId);
    if (link && ids.has(link.cardId) && linkLive(link)) consider(link.role, { kind: "link", cardId: link.cardId });
  }
  return best;
}

const roleOf = (ws, user, id) => access(ws, user, id).role;
const canRead = (ws, user, id) => !SHARE || roleOf(ws, user, id) !== null;

/** 403 unless `user`'s role on `id` is at least `min`. */
function need(ws, user, id, min) {
  if (!SHARE) return;
  const role = roleOf(ws, user, id);
  if (!role || RANK[role] < RANK[min]) {
    throw problem(403, "forbidden", "Not allowed", { detail: `Role ${role ?? "none"} cannot do this` });
  }
}

/** Whether `user` reaches any card of `ws` (a grant or a redeemed link). */
const hasAccess = (ws, user) =>
  !SHARE ||
  [...ws.grants.values()].some((g) => names(g.principal, user)) ||
  (ws.redeemed.get(user)?.size ?? 0) > 0;

/** The creator's owner grant on a new workspace's root. */
/** The reference tokens of a JSON Pointer, unescaped. */
const tokensOf = (pointer) =>
  pointer
    .split("/")
    .slice(1)
    .map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));

/** The value at `tokens` in `value`, undefined when absent. */
function valueAt(value, tokens) {
  let at = value;
  for (const t of tokens) {
    if (!at || typeof at !== "object" || !Object.hasOwn(at, t)) return undefined;
    at = at[t];
  }
  return at;
}

/** `value` with the member at `tokens` set to `next` (undefined: removed); a copy along the path. */
function withValueAt(value, tokens, next) {
  const [head, ...rest] = tokens;
  if (head === undefined) return next;
  if (!value || typeof value !== "object") {
    return next === undefined ? value : withValueAt({}, tokens, next);
  }
  const out = Array.isArray(value) ? [...value] : { ...value };
  const inner = rest.length === 0 ? next : withValueAt(out[head], rest, next);
  if (inner === undefined) {
    if (Array.isArray(out)) out.splice(Number(head), 1);
    else delete out[head];
  } else {
    out[head] = inner;
  }
  return out;
}

/** The published `privatePaths` of `type` in `ws` ([] when none). */
function privatePathsOf(ws, type) {
  const paths = ws.schemas.info?.types?.[type]?.privatePaths;
  return Array.isArray(paths) ? paths : [];
}

/** The private paths of `record` that `user` may not see (L4: role below the path's level). */
function hiddenPaths(ws, user, record) {
  if (!SHARE || !record || record.deleted) return [];
  const paths = privatePathsOf(ws, record.type);
  if (paths.length === 0) return [];
  const role = roleOf(ws, user, record.id);
  return paths.filter((p) => !role || RANK[role] < RANK[p.level]);
}

/** `record` as `user` may read it: its private paths above the user's role removed. */
function visible(ws, user, record) {
  const hidden = hiddenPaths(ws, user, record);
  if (hidden.length === 0) return record;
  let data = record.data;
  for (const p of hidden) data = withValueAt(data, tokensOf(p.path), undefined);
  return { ...record, data };
}

function ownerGrant(ws, user) {
  if (!SHARE || !user) return;
  const id = randomUUID();
  ws.grants.set(id, {
    id,
    cardId: "root",
    principal: { kind: "user", id: user, displayName: user },
    role: "owner",
    createdAt: now(),
  });
}

const live = (ws) => [...ws.records.values()].filter((r) => !r.deleted);
const sameJson = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, canonical(value[k])]),
    );
  }
  return value;
}

/** Children of `id`, sorted by (orderKey, id) in byte order. */
function childrenOf(ws, id) {
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return live(ws)
    .filter((r) => r.parentId === id)
    .sort((a, b) => cmp(a.orderKey, b.orderKey) || cmp(a.id, b.id));
}

/**
 * The nested document of the records (spec 06-persistence-sync §6 unflatten), meta stamps
 * included; with `reader` (an answer) each record as that user may read it (`visible`).
 */
function documentOf(ws, reader) {
  const build = (r) => {
    const { parentId, orderKey, rev, deleted, ...fields } = reader === undefined ? r : visible(ws, reader, r);
    return { ...fields, children: childrenOf(ws, r.id).map(build) };
  };
  const root = ws.records.get("root");
  return { tree: build(root), ...(ws.ui === undefined ? {} : { ui: ws.ui }) };
}

function touch(ws) {
  ws.docRev = nextRev();
  ws.updatedAt = now();
}

/**
 * The user of the request being handled (null without identity): `createdBy` / `updatedBy` of
 * the records it writes (decision 150).
 */
let writer = null;
/** The `meta.caller` of the push mutation being applied (a version's `actor.kind`), else undefined. */
let writerCaller = undefined;

/**
 * Writes `input` to card `id` (new rev) unless nothing changed. Stamps in `input` are ignored
 * (read-only on the wire): `createdAt` / `createdBy` are kept from a live prior record, else now
 * and the writer; `updatedAt` / `updatedBy` are now and the writer. `stamps` (document mode, where
 * meta rides each node as the client stamped it) sets them instead.
 */
function writeRecord(ws, id, input, stamps) {
  const fields = { ...input };
  for (const k of STAMPS) delete fields[k];
  const prior = ws.records.get(id);
  const live = prior && !prior.deleted;
  if (live && "data" in fields) {
    for (const p of hiddenPaths(ws, writer, prior)) {
      const tokens = tokensOf(p.path);
      fields.data = withValueAt(fields.data, tokens, valueAt(prior.data, tokens));
    }
  }
  if (live) {
    const changed = Object.keys(fields).some((k) => !sameJson(prior[k], fields[k]));
    const dropped =
      (prior.binned !== undefined && !("binned" in fields)) ||
      (prior.tile !== undefined && !("tile" in fields));
    const restamped = stamps && STAMPS.some((k) => stamps[k] !== prior[k]);
    if (!changed && !dropped && !restamped) return prior;
  }
  const at = now();
  const by = writer ?? undefined;
  const record = {
    ...fields,
    id,
    rev: nextRev(),
    createdAt: stamps ? stamps.createdAt : (live && prior.createdAt) || at,
    createdBy: stamps ? stamps.createdBy : live ? prior.createdBy : by,
    updatedAt: stamps ? stamps.updatedAt : at,
    updatedBy: stamps ? stamps.updatedBy : by,
  };
  for (const k of Object.keys(record)) if (record[k] === undefined) delete record[k];
  ws.records.set(id, record);
  changed(ws, record, prior);
  return record;
}

function tombstone(ws, id) {
  const record = { id, deleted: true, rev: nextRev(), updatedAt: now() };
  const prior = ws.records.get(id);
  ws.records.set(id, record);
  changed(ws, record, prior);
  return record;
}

/**
 * The card writes `collect` is gathering, else null: `{ id, op, path, from?, title? }` with the
 * card's path after the write (`pathOf`), a move's path before it, and its title (a tombstone's
 * last).
 */
let collecting = null;

/** `fn()` and the card writes it made, as `[result, writes]` (activity, watches). */
function collect(fn) {
  const outer = collecting;
  const list = [];
  collecting = list;
  try {
    return [fn(), list];
  } finally {
    collecting = outer;
  }
}

/** Puts a written record at the head of the change feed and sends it to the open streams. */
function changed(ws, record, prior) {
  markCard(ws.id, record.id);
  cancelRemindersFor(ws, record);
  ws.seqs.set(record.id, ++ws.seq);
  const moved =
    !!prior && !prior.deleted && (prior.parentId !== record.parentId || prior.orderKey !== record.orderKey);
  const type = record.deleted ? "card.deleted" : moved ? "card.moved" : "card.upserted";
  const op = record.deleted ? "delete" : !prior || prior.deleted ? "create" : moved ? "move" : "update";
  const from = moved ? pathOf(ws, record.id) : undefined;
  if (!record.deleted) ws.parents.set(record.id, record.parentId ?? null);
  const title = record.title ?? prior?.title;
  collecting?.push({ id: record.id, op, path: pathOf(ws, record.id), ...(from ? { from } : {}), ...(title === undefined ? {} : { title }) });
  if (HISTORY) keepVersion(ws, record, prior, op);
  for (const { res, user } of ws.streams) {
    if (record.deleted || canRead(ws, user, record.id)) {
      sendEvent(res, ws, type, ws.seq, visible(ws, user, record), record.id);
    }
  }
}

/**
 * Season (docs/BACKEND.md §4.4): a pending scheduled notification about a card ends with the card,
 * whoever wrote it (another device, the assistant, an MCP client): when the card is deleted or
 * binned, or a `season-task` becomes done or cancelled or loses its due date.
 */
function cancelRemindersFor(ws, record) {
  if (ws.scheduled.size === 0) return;
  const data = record.data;
  const ended =
    record.deleted === true ||
    record.binned !== undefined ||
    (record.type === "season-task" &&
      (data?.status === "done" || data?.status === "cancelled" || !data?.dueAt));
  if (!ended) return;
  for (const pending of [...ws.scheduled.values()]) {
    if (pending.body?.cardId !== record.id) continue;
    clearTimeout(pending.timer);
    ws.scheduled.delete(pending.id);
    markWorkspace(ws.id);
    console.log(`scheduled cancelled ${pending.key ?? pending.id} (card ${record.deleted ? "deleted" : "ended"})`);
  }
}

/** Keeps the version `record` makes (feature history): what changed against `prior`. */
function keepVersion(ws, record, prior, op) {
  const was = prior && !prior.deleted ? prior : undefined;
  const fields = record.deleted
    ? []
    : VERSION_FIELDS.filter((k) => !was || !sameJson(was[k], record[k]));
  if (was && !record.deleted && (was.parentId !== record.parentId || was.orderKey !== record.orderKey)) {
    fields.push("place");
  }
  ws.versions.push({
    rev: record.rev,
    at: record.updatedAt,
    actor: actorOf(writer, writerCaller),
    operation: op,
    fields,
    record,
    path: pathOf(ws, record.id),
  });
  if (ws.versions.length > MAX_VERSIONS) ws.versions.splice(0, ws.versions.length - MAX_VERSIONS);
}

/**
 * `GET …/cards/{id}/history` (feature history): the card's versions (`subtree`: also of the cards
 * below it at write time), newest first, paged; each record as the caller may read it, versions
 * of cards the caller cannot read now left out. A card without any version is 404.
 */
function cardHistory(ws, id, url, user) {
  if (!HISTORY) throw notImplemented("Feature history");
  if (!CARD_ID.test(id)) throw invalid("/id", "invalid card id");
  const raw = url.searchParams.get("subtree");
  if (raw !== null && raw !== "true" && raw !== "false") throw invalid("/subtree", "subtree must be true or false");
  const subtree = raw === "true";
  if (!ws.versions.some((v) => v.record.id === id)) throw problem(404, "not-found", "Card not found");
  if (ws.records.get(id) && !ws.records.get(id).deleted) need(ws, user, id, "viewer");
  const list = ws.versions
    .filter((v) => (subtree ? v.path.includes(id) : v.record.id === id))
    .filter((v) => v.record.deleted || canRead(ws, user, v.record.id))
    .reverse()
    .map(({ path: _path, record, ...v }) => ({ ...v, record: visible(ws, user, record) }));
  return { status: 200, body: page(list, url) };
}

/** One SSE event: `id` = checkpoint, `event` = CloudEvents type, `data` = the envelope (asyncapi.yaml). */
function sendEvent(res, ws, type, seq, data, subject) {
  const id = checkpointOf(seq);
  const event = {
    specversion: "1.0",
    id,
    source: `/workspaces/${ws.id}`,
    type,
    ...(subject ? { subject } : {}),
    time: now(),
    datacontenttype: "application/json",
    data,
  };
  res.write(`id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
}

/**
 * Whether a client at `checkpoint` may have missed a change: not issued by this boot, or a
 * tombstone written after it is past `--tombstone-retention` (so it may be gone).
 */
function expired(ws, checkpoint) {
  const seq = seqOf(checkpoint);
  if (seq === null || seq > ws.seq) return true;
  const horizon = Date.now() - TOMBSTONE_RETENTION * 1000;
  for (const r of ws.records.values()) {
    if (r.deleted && ws.seqs.get(r.id) > seq && Date.parse(r.updatedAt) <= horizon) return true;
  }
  return false;
}

/** Records changed after `seq`, oldest change first. */
function changesAfter(ws, seq) {
  return [...ws.records.values()]
    .map((r) => [ws.seqs.get(r.id) ?? 0, r])
    .filter(([s]) => s > seq)
    .sort((a, b) => a[0] - b[0]);
}

/**
 * `id` and its ancestors by the last parent each card had (`ws.parents`, kept for tombstones),
 * the card first: where a card was at its last write.
 */
function pathOf(ws, id) {
  const out = [];
  for (let at = id; at != null && out.length < 1000 && !out.includes(at); at = ws.parents.get(at)) {
    out.push(at);
  }
  return out;
}

/** Ids of `id`'s live subtree, `id` first. */
function subtree(ws, id) {
  return [id, ...childrenOf(ws, id).flatMap((c) => subtree(ws, c.id))];
}

/* ------------------------------------------------------------------ validation */

/** `format: email` as the fake checks it: one `@`, no whitespace, a dot in the domain. */
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;
const isDateTime = (value) =>
  typeof value === "string" && DATE_TIME.test(value) && !Number.isNaN(Date.parse(value));
const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

/** A string's length as JSON Schema counts it (`maxLength`): code points, not UTF-16 units. */
const chars = (text) => {
  let n = 0;
  for (const _ of text) n++;
  return n;
};

/** Why `binned` is not a contract `Binned` ({ bin, from, index, at }), or null. */
function binnedProblem(binned) {
  if (!isObject(binned)) return "binned is not an object";
  if (binned.bin !== "trash" && binned.bin !== "archive") return "binned.bin is not trash or archive";
  if (!CARD_ID.test(binned.from ?? "")) return "binned.from is not a card id";
  if (!Number.isInteger(binned.index) || binned.index < 0) return "binned.index is not an integer ≥ 0";
  if (!isDateTime(binned.at)) return "binned.at is not a date-time";
  const extra = Object.keys(binned).find((k) => !["bin", "from", "index", "at"].includes(k));
  return extra ? `binned.${extra} is not allowed` : null;
}

/** Why `tile` is not a contract `TileSpan` ({ cols, rows }, integers 1–6), or null. */
function tileProblem(tile) {
  if (!isObject(tile)) return "tile is not an object";
  const axis = (n) => Number.isInteger(n) && n >= 1 && n <= 6;
  if (!axis(tile.cols) || !axis(tile.rows)) return "tile.cols and tile.rows must be integers 1–6";
  const extra = Object.keys(tile).find((k) => k !== "cols" && k !== "rows");
  return extra ? `tile.${extra} is not allowed` : null;
}

const CAPABILITIES = [
  "canRename",
  "canDelete",
  "canResize",
  "canMove",
  "canDock",
  "canMoveOut",
  "canCopy",
  "canAddChildren",
  "canMoveChildren",
  "canMoveChildrenOut",
];

/** Why `capabilities` is not a contract `CardCapabilities` (known booleans only), or null. */
function capabilitiesProblem(capabilities) {
  if (!isObject(capabilities)) return "capabilities is not an object";
  const bad = Object.entries(capabilities).find(
    ([k, v]) => !CAPABILITIES.includes(k) || typeof v !== "boolean",
  );
  return bad ? `capabilities.${bad[0]} is not a known boolean capability` : null;
}

/** Why `types` is not a contract `SchemaInfo.types`, as [pointer, detail], or null. */
function schemaInfoProblem(body) {
  if (!isObject(body) || !isObject(body.types)) return ["/types", "types must be an object"];
  for (const [type, info] of Object.entries(body.types)) {
    const at = `/types/${type}`;
    if (!isObject(info)) return [at, "not an object"];
    const accepts = info.acceptsChildren;
    const acceptsOk =
      accepts === undefined ||
      accepts === false ||
      accepts === "any" ||
      (Array.isArray(accepts) && accepts.every((t) => typeof t === "string"));
    if (!acceptsOk) return [`${at}/acceptsChildren`, 'acceptsChildren must be false, "any" or a list of types'];
    const parents = info.allowedParents;
    if (parents !== undefined && !(Array.isArray(parents) && parents.every((t) => typeof t === "string"))) {
      return [`${at}/allowedParents`, "allowedParents must be a list of types"];
    }
    for (const key of ["maxChildren", "maxPerParent"]) {
      if (info[key] !== undefined && !(Number.isInteger(info[key]) && info[key] >= 1)) {
        return [`${at}/${key}`, `${key} must be an integer ≥ 1`];
      }
    }
    if (info.singleton !== undefined && info.singleton !== true) return [`${at}/singleton`, "singleton must be true"];
    const paths = info.privatePaths;
    if (paths !== undefined) {
      if (!Array.isArray(paths)) return [`${at}/privatePaths`, "privatePaths must be a list"];
      const bad = paths.findIndex(
        (p) =>
          !isObject(p) ||
          typeof p.path !== "string" ||
          !/^(\/([^~/]|~[01])*)+$/.test(p.path) ||
          chars(p.path) > 512 ||
          (p.level !== "editor" && p.level !== "owner") ||
          Object.keys(p).some((k) => k !== "path" && k !== "level"),
      );
      if (bad >= 0) return [`${at}/privatePaths/${bad}`, "a private path is { path: JSON Pointer, level: editor | owner }"];
    }
    if (info.actions === undefined) continue;
    if (!isObject(info.actions)) return [`${at}/actions`, "actions must be an object"];
    for (const [name, action] of Object.entries(info.actions)) {
      const p = `${at}/actions/${name}`;
      if (!isObject(action)) return [p, "not an object"];
      if (typeof action.title !== "string") return [`${p}/title`, "title must be a string"];
      if (typeof action.description !== "string" || chars(action.description) > 500) {
        return [`${p}/description`, "description must be a string of at most 500 characters"];
      }
      if (!isObject(action.inputSchema)) return [`${p}/inputSchema`, "inputSchema must be an object"];
      if (action.outputSchema !== undefined && !isObject(action.outputSchema)) {
        return [`${p}/outputSchema`, "outputSchema must be an object"];
      }
      if (!isObject(action.annotations)) return [`${p}/annotations`, "annotations must be an object"];
      const hint = ["readOnlyHint", "destructiveHint", "idempotentHint"].find(
        (k) => action.annotations[k] !== undefined && typeof action.annotations[k] !== "boolean",
      );
      if (hint) return [`${p}/annotations/${hint}`, `${hint} must be a boolean`];
    }
  }
  return null;
}

/**
 * First problem of a document's tree as [pointer, detail], or null (a contract `CardNode`: the
 * members a live record needs). An id used twice throws 409 id-conflict: no schema can say it.
 */
function treeProblem(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return ["", "body is not an object"];
  const tree = doc.tree;
  if (!tree || typeof tree !== "object") return ["/tree", "tree is missing"];
  if (tree.id !== "root") return ["/tree/id", 'root id must be "root"'];
  if (doc.ui !== undefined && !isObject(doc.ui)) return ["/ui", "ui is not an object"];
  const seen = new Set();
  const check = (node, pointer) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return [pointer, "not an object"];
    if (typeof node.id !== "string" || !CARD_ID.test(node.id)) return [`${pointer}/id`, "invalid id"];
    if (seen.has(node.id)) {
      throw problem(409, "id-conflict", "Card id used twice", { cardId: node.id, detail: `${pointer}/id repeats ${node.id}` });
    }
    seen.add(node.id);
    if (typeof node.title !== "string" || chars(node.title) > 200) {
      return [`${pointer}/title`, "title must be a string of at most 200 characters"];
    }
    if (typeof node.autoTitle !== "boolean") return [`${pointer}/autoTitle`, "autoTitle must be a boolean"];
    if (typeof node.type !== "string" || !node.type || chars(node.type) > 64) {
      return [`${pointer}/type`, "type must be a string of 1 to 64 characters"];
    }
    if (!("data" in node)) return [`${pointer}/data`, "data is required"];
    checkDataSize(node.data, node.id);
    const caps = node.capabilities === undefined ? null : capabilitiesProblem(node.capabilities);
    if (caps) return [`${pointer}/capabilities`, caps];
    const tile = node.tile === undefined ? null : tileProblem(node.tile);
    if (tile) return [`${pointer}/tile`, tile];
    const binned = node.binned === undefined ? null : binnedProblem(node.binned);
    if (binned) return [`${pointer}/binned`, binned];
    if (!Array.isArray(node.children)) return [`${pointer}/children`, "children is not an array"];
    for (let i = 0; i < node.children.length; i++) {
      const p = check(node.children[i], `${pointer}/children/${i}`);
      if (p) return p;
    }
    return null;
  };
  return check(tree, "/tree");
}

/* ------------------------------------------------------------------ HTTP plumbing */

class Problem {
  constructor(status, slug, title, extra = {}) {
    Object.assign(this, { status, slug, title, extra });
  }
}
const problem = (status, slug, title, extra) => new Problem(status, slug, title, extra);
const notImplemented = (what) => problem(501, "not-implemented", `${what} not implemented`);

const CORS = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, If-Match, If-None-Match, Authorization, X-XSRF-TOKEN, Last-Event-ID",
  "Access-Control-Expose-Headers": "ETag, Location, Retry-After",
  "Access-Control-Max-Age": "600",
};

function send(res, status, body, headers = {}) {
  const payload = body === undefined ? "" : JSON.stringify(body);
  res.writeHead(status, {
    ...headers,
    ...(body === undefined ? {} : { "Content-Type": headers["Content-Type"] ?? "application/json" }),
  });
  res.end(payload);
}

function sendProblem(res, p) {
  send(
    res,
    p.status,
    { type: `urn:chlorofil:problem:${p.slug}`, title: p.title, status: p.status, ...p.extra },
    { "Content-Type": "application/problem+json", ...p.headers },
  );
}

/**
 * A blob upload's raw body. Past `MAX_BLOB_BYTES` the rest is read and dropped, then 413: the
 * client gets the answer, not a reset connection.
 */
async function readRaw(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_BLOB_BYTES) chunks.push(chunk);
  }
  if (size > MAX_BLOB_BYTES) {
    throw problem(413, "payload-too-large", "Blob too large", {
      detail: `maxBlobBytes is ${MAX_BLOB_BYTES}`,
    });
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_DOCUMENT_BYTES) throw problem(413, "payload-too-large", "Payload too large");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw problem(400, "validation-failed", "Body is not JSON", {
      errors: [{ pointer: "", detail: "not JSON" }],
    });
  }
}

/** 413 payload-too-large when `data` is over `maxCardDataBytes` as UTF-8 JSON. */
function checkDataSize(data, cardId) {
  if (data === undefined) return;
  if (Buffer.byteLength(JSON.stringify(data), "utf8") <= MAX_CARD_DATA_BYTES) return;
  throw problem(413, "payload-too-large", "Card data too large", {
    detail: `maxCardDataBytes is ${MAX_CARD_DATA_BYTES}`,
    cardId,
  });
}

const invalid = (pointer, detail) =>
  problem(400, "validation-failed", "Request is invalid", { detail, errors: [{ pointer, detail }] });

/** 428 unless the request has an If-Match header; checked before the target is looked up. */
function requireIfMatch(req) {
  if (req.headers["if-match"] === undefined) throw problem(428, "precondition-required", "If-Match required");
}

/** If-Match against `rev` (`*` = any existing): 428 when absent, 412 (with currentRev) when stale. */
function requireMatch(req, rev) {
  requireIfMatch(req);
  const header = req.headers["if-match"];
  if (rev === null || (header !== quoted(rev) && header !== "*")) {
    throw problem(412, "precondition-failed", "Resource changed", { currentRev: rev });
  }
}

function workspaceOr404(id) {
  const ws = workspaces.get(id);
  if (!ws || !ws.records.has("root")) throw problem(404, "not-found", "Workspace not found");
  return ws;
}

function cardOr404(ws, id) {
  const record = ws.records.get(id);
  if (!record || record.deleted) throw problem(404, "not-found", "Card not found");
  return record;
}

const requireLevel = (level, what) => {
  if (!LEVELS.includes(level)) throw notImplemented(`Level ${level} (${what})`);
};

const workspaceInfo = (ws) => ({
  id: ws.id,
  title: ws.records.get("root")?.title ?? "",
  rev: ws.docRev,
  createdAt: ws.createdAt,
  updatedAt: ws.updatedAt,
});

/* ------------------------------------------------------------------ operations */

function capabilities() {
  return {
    levels: LEVELS,
    features: {
      schemasWrite: LEVELS.includes("L1"),
      export: EXPORT,
      import: IMPORT,
      importAsync: IMPORT_ASYNC,
      streamTicket: LEVELS.includes("L3"),
      assistant: ASSISTANT,
      activity: ACTIVITY,
      notifications: NOTIFICATIONS,
      history: HISTORY,
    },
    auth: BEARER ? [{ type: "bearer" }, { type: "cookie" }] : [{ type: "none" }],
    conflictPolicy: CONFLICT_POLICY,
    limits: {
      maxDocumentBytes: MAX_DOCUMENT_BYTES,
      maxCardDataBytes: MAX_CARD_DATA_BYTES,
      maxDepth: MAX_DEPTH,
      maxPushMutations: MAX_PUSH_MUTATIONS,
      maxPullLimit: MAX_PULL_LIMIT,
      mutationIdRetentionSeconds: 86400,
      tombstoneRetentionSeconds: TOMBSTONE_RETENTION,
      pollMinSeconds: POLL_MIN_SECONDS,
      ...(ASSISTANT
        ? { assistantMaxRequestBytes: MAX_DOCUMENT_BYTES, assistantMaxTools: MAX_ASSISTANT_TOOLS }
        : {}),
      ...(HISTORY ? { historyRetentionSeconds: HISTORY_RETENTION } : {}),
      ...(BLOBS ? { maxBlobBytes: MAX_BLOB_BYTES } : {}),
    },
    ...(NOTIFICATIONS
      ? { notifications: { connectors: CONNECTORS, ...(WEB_PUSH ? { webPush: { vapidPublicKey: VAPID_PUBLIC_KEY } } : {}) } }
      : {}),
    server: { name: "season" },
  };
}

function getDocument(req, wsId, user) {
  const ws = workspaceOr404(wsId);
  need(ws, user, "root", "viewer");
  const etag = quoted(ws.docRev);
  if (req.headers["if-none-match"] === etag) return { status: 304, headers: { ETag: etag } };
  return { status: 200, body: documentOf(ws, user), headers: { ETag: etag } };
}

/** A document node's meta stamps when it carries both times, else undefined (the server's). */
function stampsOf(node) {
  if (typeof node.createdAt !== "string" || typeof node.updatedAt !== "string") return undefined;
  const who = (v) => (typeof v === "string" ? v : undefined);
  return {
    createdAt: node.createdAt,
    createdBy: who(node.createdBy),
    updatedAt: node.updatedAt,
    updatedBy: who(node.updatedBy),
  };
}

/** Writes `tree` as the records (sibling index order keys); cards not in it become tombstones. */
function replaceTree(ws, tree) {
  const kept = new Set();
  const walk = (node, parentId, index) => {
    kept.add(node.id);
    const fields = { parentId, orderKey: parentId === null ? "V" : indexKey(index) };
    for (const k of FIELDS) if (node[k] !== undefined) fields[k] = node[k];
    writeRecord(ws, node.id, fields, stampsOf(node));
    node.children.forEach((child, i) => walk(child, node.id, i));
  };
  walk(tree, null, 0);
  for (const r of live(ws)) if (!kept.has(r.id)) tombstone(ws, r.id);
}

/** Replaces the records with the document's tree; missing cards become tombstones. */
function putDocument(req, wsId, doc, user) {
  const existing = workspaces.get(wsId);
  const exists = !!existing?.records.has("root");
  if (exists) need(existing, user, "root", "editor");
  const ifNoneMatch = req.headers["if-none-match"];
  if (ifNoneMatch !== undefined && ifNoneMatch !== "*") {
    throw invalid("/headers/If-None-Match", 'If-None-Match must be "*"');
  }
  if (ifNoneMatch === "*") {
    if (exists) throw problem(412, "precondition-failed", "Resource exists", { currentRev: existing.docRev });
  } else {
    requireMatch(req, exists ? existing.docRev : null);
  }
  if (!UUID.test(wsId)) throw invalid("/ws", "workspace id is not a UUID");
  const bad = treeProblem(doc) ?? metaProblem(doc.meta);
  if (bad) throw invalid(...bad);
  const ws = existing ?? newWorkspace(wsId);
  if (!exists) ownerGrant(ws, user);
  const [, writes] = collect(() => replaceTree(ws, doc.tree));
  ws.ui = doc.ui;
  touch(ws);
  if (exists) appendActivity(ws, user, writes, doc.meta, doc.meta ? undefined : "replace");
  return {
    status: exists ? 200 : 201,
    body: { rev: ws.docRev },
    headers: { ETag: quoted(ws.docRev) },
  };
}

/** `POST …/import` (`--features import`): the export file replaces the workspace. */
function importWorkspace(req, wsId, file, user) {
  if (!IMPORT) throw notImplemented("Feature import");
  requireIfMatch(req);
  const ws = workspaceOr404(wsId);
  need(ws, user, "root", "editor");
  requireMatch(req, ws.docRev);
  if (file?.format !== "chlorofil.workspace") {
    throw invalid("/format", 'format must be "chlorofil.workspace"');
  }
  if (typeof file.exportedAt !== "string" || Number.isNaN(Date.parse(file.exportedAt))) {
    throw invalid("/exportedAt", "exportedAt must be a date-time");
  }
  const bad = treeProblem({ tree: file.tree });
  if (bad) throw invalid(...bad);
  const apply = () => {
    const [, writes] = collect(() => replaceTree(ws, file.tree));
    ws.ui = undefined;
    touch(ws);
    appendActivity(ws, user, writes, undefined, "replace");
    for (const { res } of ws.streams) {
      sendEvent(res, ws, "workspace.reset", ws.seq, { reason: "import", rev: ws.docRev });
    }
    return { rev: ws.docRev };
  };
  if (IMPORT_ASYNC) {
    const job = startJob(user, apply);
    return { status: 202, body: jobView(job), headers: { Location: `/jobs/${job.id}` } };
  }
  const result = apply();
  return { status: 200, body: result, headers: { ETag: quoted(result.rev) } };
}

/** Import jobs (`--features importAsync`) by id, each `{ id, user, status, createdAt, updatedAt, result?, problem? }`. */
const jobs = new Map();

/**
 * A job that runs `work` about 50ms later: `queued` until then, `succeeded` with its result, or
 * `failed` with the Problem it throws.
 */
function startJob(user, work) {
  const at = now();
  const job = { id: randomUUID(), user: user ?? null, status: "queued", createdAt: at, updatedAt: at };
  jobs.set(job.id, job);
  setTimeout(() => {
    try {
      job.result = work();
      job.status = "succeeded";
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      job.problem = { type: `urn:chlorofil:problem:${error.slug}`, title: error.title, status: error.status, ...error.extra };
      job.status = "failed";
    }
    job.updatedAt = now();
  }, 50);
  return job;
}

/** A job as the contract's `Job`. */
const jobView = ({ user: _user, ...job }) => job;

/** `GET /jobs/{id}` (`--features importAsync`): the caller's own jobs only; Retry-After while unfinished. */
function getJob(id, user) {
  if (!IMPORT_ASYNC) throw notImplemented("Feature importAsync");
  const job = jobs.get(id);
  if (!job || job.user !== (user ?? null)) throw problem(404, "not-found", "Job not found");
  const open = job.status === "queued" || job.status === "running";
  return { status: 200, body: jobView(job), headers: open ? { "Retry-After": "1" } : {} };
}

/** `GET …/export` (`--features export`): the workspace as a `chlorofil.workspace` file. */
function exportWorkspace(wsId, user) {
  if (!EXPORT) throw notImplemented("Feature export");
  const ws = workspaceOr404(wsId);
  need(ws, user, "root", "viewer");
  const exportedAt = now();
  return {
    status: 200,
    body: { format: "chlorofil.workspace", exportedAt, tree: documentOf(ws, user).tree },
    headers: {
      ETag: quoted(ws.docRev),
      "Content-Disposition": `attachment; filename="chlorofil-workspace-${exportedAt.slice(0, 10)}.json"`,
    },
  };
}

function createWorkspace(body, user) {
  if (!body || !UUID.test(body.id ?? "")) throw invalid("/id", "id must be a UUID");
  if (typeof body.title !== "string" || chars(body.title) > 200) {
    throw invalid("/title", "title must be a string of at most 200 characters");
  }
  const existing = workspaces.get(body.id);
  if (existing?.records.has("root")) {
    if (existing.records.get("root").title === body.title) {
      return { status: 200, body: workspaceInfo(existing) };
    }
    throw problem(409, "id-conflict", "Workspace exists with different content");
  }
  const ws = newWorkspace(body.id);
  ownerGrant(ws, user);
  writeRecord(ws, "root", {
    parentId: null,
    orderKey: "V",
    type: "container",
    title: body.title,
    autoTitle: false,
    data: {},
    capabilities: { canDelete: false, canResize: false, canMove: false },
  });
  touch(ws);
  return {
    status: 201,
    body: workspaceInfo(ws),
    headers: { Location: `/workspaces/${ws.id}`, ETag: quoted(ws.docRev) },
  };
}

function deleteWorkspace(req, wsId, user) {
  requireLevel("L1", "deleteWorkspace");
  const ws = workspaceOr404(wsId);
  if (req.headers["if-match"] !== undefined) {
    const header = req.headers["if-match"];
    if (ws.docRev === null || (header !== quoted(ws.docRev) && header !== "*")) {
      throw problem(412, "precondition-failed", "Resource changed", { currentRev: ws.docRev });
    }
  }
  if (SHARE) {
    need(ws, user, "root", "owner");
  } else {
    need(ws, user, "root", "editor");
  }
  for (const id of [...ws.records.keys()]) {
    tombstone(ws, id);
  }
  for (const pending of ws.scheduled.values()) clearTimeout(pending.timer);
  ws.scheduled.clear();
  workspaces.delete(wsId);
  dirty.deleted.add(wsId);
  return { status: 204 };
}

const LIVE_REQUIRED = ["parentId", "orderKey", "type", "title", "autoTitle", "data"];

/**
 * Why `r` is not a contract `CardWrite` (the members present well-typed; a live record has
 * every `LIVE_REQUIRED` member): [pointer, detail], else null.
 */
function recordProblem(r) {
  if (!isObject(r)) return ["", "not an object"];
  if (typeof r.id !== "string" || !CARD_ID.test(r.id)) return ["/id", "invalid id"];
  if (r.deleted !== undefined && typeof r.deleted !== "boolean") return ["/deleted", "deleted must be a boolean"];
  if (r.deleted !== true) {
    const missing = LIVE_REQUIRED.find((k) => !(k in r));
    if (missing) return [`/${missing}`, `${missing} is required`];
  }
  if ("parentId" in r && r.parentId !== null && !CARD_ID.test(String(r.parentId))) {
    return ["/parentId", "invalid parentId"];
  }
  if ("orderKey" in r && (typeof r.orderKey !== "string" || !ORDER_KEY.test(r.orderKey) || chars(r.orderKey) > 256)) {
    return ["/orderKey", "invalid orderKey"];
  }
  if ("type" in r && (typeof r.type !== "string" || !r.type || chars(r.type) > 64)) {
    return ["/type", "type must be a string of 1 to 64 characters"];
  }
  if ("title" in r && (typeof r.title !== "string" || chars(r.title) > 200)) return ["/title", "invalid title"];
  if ("autoTitle" in r && typeof r.autoTitle !== "boolean") return ["/autoTitle", "autoTitle must be a boolean"];
  const caps = r.capabilities === undefined ? null : capabilitiesProblem(r.capabilities);
  if (caps) return ["/capabilities", caps];
  const tile = r.tile === undefined ? null : tileProblem(r.tile);
  if (tile) return ["/tile", tile];
  const binned = r.binned === undefined ? null : binnedProblem(r.binned);
  if (binned) return ["/binned", binned];
  return null;
}

/** `recordProblem` for `POST …/cards` (`CardCreate`: live, parentId a card id) as a 400. */
function cardWriteProblem(body) {
  const bad = recordProblem(body);
  if (bad) return invalid(...bad);
  if (body.deleted === true) return invalid("/deleted", "a created card cannot be deleted");
  if (body.parentId === null) return invalid("/parentId", "invalid parentId");
  return null;
}

function createCard(ws, body, user) {
  const bad = cardWriteProblem(body);
  if (bad) throw bad;
  checkDataSize(body.data, body.id);
  if (ws.records.has(body.parentId)) need(ws, user, body.parentId, "editor");
  const fields = { parentId: body.parentId, orderKey: body.orderKey };
  for (const k of FIELDS) if (body[k] !== undefined) fields[k] = body[k];
  fields.capabilities ??= {};
  const existing = ws.records.get(body.id);
  if (existing) {
    const same =
      !existing.deleted &&
      Object.keys(fields).every((k) => sameJson(existing[k], fields[k]));
    if (same) return { status: 200, body: existing, headers: { ETag: quoted(existing.rev) } };
    throw problem(409, "id-conflict", "Card exists with different content", { cardId: body.id });
  }
  const parent = ws.records.get(body.parentId);
  if (!parent || parent.deleted) {
    throw problem(409, "parent-not-found", "Parent not found", { cardId: body.parentId });
  }
  placement(ws, body.id, body.type, undefined, parent, body.orderKey);
  const [record, writes] = collect(() => writeRecord(ws, body.id, fields));
  touch(ws);
  appendActivity(ws, user, writes);
  return {
    status: 201,
    body: record,
    headers: { Location: `/workspaces/${ws.id}/cards/${record.id}`, ETag: quoted(record.rev) },
  };
}

/** type-not-accepted, only for parent types whose acceptsChildren was published. */
function typeAccepted(ws, parent, type) {
  const accepts = ws.schemas.info.types?.[parent.type]?.acceptsChildren;
  if (accepts === undefined || accepts === "any") return;
  if (accepts === false || (Array.isArray(accepts) && !accepts.includes(type))) {
    throw problem(409, "type-not-accepted", "Parent does not accept this type", {
      detail: `${parent.type} does not accept ${type}`,
    });
  }
}

/** A record's capability (spec 01-model §1): missing keys are true. */
/**
 * Whether `record`'s capabilities allow `key`. A `dock` card's capabilities never refuse: they keep
 * the user from editing the side and bottom docks, but the framework itself adds and removes their
 * tabs and prunes an empty dock (ChloroFilOS `dockCardInTree`, `pruneDockTree`); refusing those
 * writes left the server with a dock the client no longer had, and "Dock to side" stopped working.
 */
const can = (record, key) => record?.type === "dock" || record?.capabilities?.[key] !== false;

/** Whether card `id` lies inside a trash card (a direct child of it or deeper). */
const inTrash = (ws, id) => lineage(ws, id).slice(1).some((a) => ws.records.get(a)?.type === "trash");

/**
 * The placement rules (spec 06-persistence-sync §5.2, 01-model §6) of a create (`existing` undefined) or
 * of `existing` going to `parent` at `orderKey`, on createCard, moveCard and sync push alike.
 * Record flags always: a reorder (same parent, new orderKey) or a leave of a `canMove: false`
 * card or of a child of a `canMoveChildren: false` card → card-immovable; a leave of a `canMoveOut: false` card or of a
 * child of a `canMoveChildrenOut: false` card → card-kept; an arrival in a `canAddChildren: false`
 * card → parent-closed. Type rules only for types published with PUT …/schemas: acceptsChildren
 * and allowedParents → type-not-accepted, maxChildren and maxPerParent → parent-full, singleton
 * (one card outside the trash; checked on a create or a restore, not a move) → singleton-exists. A move into the trash or out of it (trash and
 * restore) is not a move: only a restore's arrival is checked. The caller has checked the parent.
 */
function placement(ws, id, type, existing, parent, orderKey) {
  const from = existing && ws.records.get(existing.parentId);
  if (parent.type === "trash" || inTrash(ws, parent.id)) return;
  if (existing && from?.type !== "trash") {
    const reorder = existing.parentId === parent.id;
    if (reorder && existing.orderKey === orderKey) return;
    if (!can(existing, "canMove")) {
      throw problem(409, "card-immovable", "Card cannot be moved", { cardId: id });
    }
    if (!can(from, "canMoveChildren")) {
      throw problem(409, "card-immovable", "The parent's cards cannot be moved", { cardId: id });
    }
    if (reorder) return;
    if (!can(existing, "canMoveOut") || !can(from, "canMoveChildrenOut")) {
      throw problem(409, "card-kept", "Card cannot leave its parent", { cardId: id });
    }
  }
  if (!can(parent, "canAddChildren")) {
    throw problem(409, "parent-closed", "Parent takes no new cards", { cardId: parent.id });
  }
  typeAccepted(ws, parent, type);
  const types = ws.schemas.info.types ?? {};
  const own = types[type];
  if (own?.allowedParents && !own.allowedParents.includes(parent.type)) {
    throw problem(409, "type-not-accepted", "This type cannot live under the parent", {
      detail: `${type} cannot live under ${parent.type}`,
    });
  }
  const siblings = childrenOf(ws, parent.id).filter((c) => c.id !== id);
  const max = types[parent.type]?.maxChildren;
  if (max !== undefined && siblings.length >= max) {
    throw problem(409, "parent-full", "Parent is full", { detail: `${parent.type} holds at most ${max} cards` });
  }
  const per = own?.maxPerParent;
  if (per !== undefined && siblings.filter((c) => c.type === type).length >= per) {
    throw problem(409, "parent-full", "Parent is full", { detail: `${parent.type} holds at most ${per} ${type} cards` });
  }
  const another = [...ws.records.values()].some(
    (r) => !r.deleted && r.id !== id && r.type === type && !inTrash(ws, r.id),
  );
  const arriving = !existing || from?.type === "trash";
  if (own?.singleton && arriving && another) {
    throw problem(409, "singleton-exists", "A card of this type already exists", { detail: `one ${type} per workspace` });
  }
}

function getCard(ws, id, url, user) {
  const record = cardOr404(ws, id);
  need(ws, user, id, "viewer");
  const raw = url.searchParams.get("depth");
  if (raw !== null && !/^\d+$/.test(raw)) throw invalid("/depth", "depth must be an integer ≥ 0");
  const depth = Math.min(raw === null ? 1 : Number(raw), MAX_DEPTH);
  const records = [record];
  let truncated = false;
  const walk = (parentId, level) => {
    for (const child of childrenOf(ws, parentId)) {
      if (level > depth) {
        truncated = true;
        return;
      }
      records.push(child);
      walk(child.id, level + 1);
    }
  };
  walk(id, 1);
  const shown = records.map((r) => visible(ws, user, r));
  return { status: 200, body: { records: shown, truncated }, headers: { ETag: quoted(record.rev) } };
}

/** RFC 7396. */
function mergePatch(target, patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out = target && typeof target === "object" && !Array.isArray(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

function patchCard(req, ws, id, body, user) {
  if (!(req.headers["content-type"] ?? "").startsWith("application/merge-patch+json")) {
    throw problem(415, "unsupported-media-type", "Use application/merge-patch+json");
  }
  requireIfMatch(req);
  const record = cardOr404(ws, id);
  need(ws, user, id, "editor");
  requireMatch(req, record.rev);
  const allowed = ["title", "autoTitle", "data", "capabilities", "tile", "binned"];
  if (!body || typeof body !== "object" || Object.keys(body).length === 0) {
    throw invalid("", "patch must be a non-empty object");
  }
  const extra = Object.keys(body).find((k) => !allowed.includes(k));
  if (extra) throw invalid(`/${extra}`, `${extra} is not patchable`);
  if ("title" in body && (typeof body.title !== "string" || chars(body.title) > 200)) {
    throw invalid("/title", "title must be a string of at most 200 characters");
  }
  if ("autoTitle" in body && typeof body.autoTitle !== "boolean") {
    throw invalid("/autoTitle", "autoTitle must be a boolean");
  }
  if ("data" in body && body.data === null) {
    throw invalid("/data", "data cannot be removed");
  }
  if ("capabilities" in body && !isObject(body.capabilities)) {
    throw invalid("/capabilities", "capabilities must be an object");
  }
  const tile = body.tile == null ? null : tileProblem(body.tile);
  if (tile) throw invalid("/tile", tile);
  const binned = body.binned == null ? null : binnedProblem(body.binned);
  if (binned) throw invalid("/binned", binned);
  const { id: _id, rev, updatedAt, ...fields } = record;
  const next = mergePatch(fields, body);
  checkDataSize(next.data, id);
  const [updated, writes] = collect(() => writeRecord(ws, id, next));
  touch(ws);
  appendActivity(ws, user, writes);
  return { status: 200, body: updated, headers: { ETag: quoted(updated.rev) } };
}

function deleteCard(req, ws, id, user) {
  requireIfMatch(req);
  const record = ws.records.get(id);
  if (record?.deleted) return { status: 200, body: { deleted: [] } };
  if (!record) throw problem(404, "not-found", "Card not found");
  need(ws, user, id, "editor");
  if (id === "root") throw problem(409, "root-immutable", "The root cannot be deleted");
  if (!can(record, "canDelete")) {
    throw problem(409, "card-undeletable", "Card cannot be deleted", { cardId: id });
  }
  requireMatch(req, record.rev);
  const ids = subtree(ws, id);
  const [, writes] = collect(() => {
    for (const each of ids) tombstone(ws, each);
  });
  touch(ws);
  appendActivity(ws, user, writes);
  return { status: 200, body: { deleted: ids } };
}

function moveCard(req, ws, id, body, user) {
  requireIfMatch(req);
  const record = cardOr404(ws, id);
  if (!body || !CARD_ID.test(body.newParentId ?? "")) throw invalid("/newParentId", "invalid id");
  if (!ORDER_KEY.test(body.orderKey ?? "")) throw invalid("/orderKey", "invalid orderKey");
  if (Object.keys(body).some((k) => k !== "newParentId" && k !== "orderKey")) {
    throw invalid("", "only newParentId and orderKey are allowed");
  }
  need(ws, user, id, "editor");
  if (ws.records.has(body.newParentId)) need(ws, user, body.newParentId, "editor");
  requireMatch(req, record.rev);
  if (id === "root") throw problem(409, "root-immutable", "The root cannot be moved");
  const parent = ws.records.get(body.newParentId);
  if (!parent || parent.deleted) {
    throw problem(409, "parent-not-found", "Parent not found", { cardId: body.newParentId });
  }
  if (subtree(ws, id).includes(body.newParentId)) {
    throw problem(409, "move-cycle", "Move would create a cycle", { cardId: id });
  }
  placement(ws, id, record.type, record, parent, body.orderKey);
  const { id: _id, rev, updatedAt, ...fields } = record;
  const [moved, writes] = collect(() =>
    writeRecord(ws, id, { ...fields, parentId: body.newParentId, orderKey: body.orderKey }),
  );
  touch(ws);
  appendActivity(ws, user, writes);
  return { status: 200, body: moved, headers: { ETag: quoted(moved.rev) } };
}

function putSchemas(req, ws, body, user) {
  if (!LEVELS.includes("L1")) throw notImplemented("Feature schemasWrite");
  if (SHARE) need(ws, user, "root", "editor");
  requireMatch(req, ws.schemas.rev);
  const bad = schemaInfoProblem(body);
  if (bad) throw invalid(...bad);
  ws.schemas = { rev: nextRev(), info: { types: body.types } };
  return { status: 200, body: ws.schemas.info, headers: { ETag: quoted(ws.schemas.rev) } };
}

/* ------------------------------------------------------------------ sync (L2/L3) */

function pull(ws, url, user) {
  const checkpoint = url.searchParams.get("checkpoint");
  const raw = url.searchParams.get("limit") ?? "200";
  if (!/^[1-9]\d*$/.test(raw)) throw invalid("/limit", "limit must be an integer ≥ 1");
  const limit = Math.min(Number(raw), MAX_PULL_LIMIT);
  let from = 0;
  if (checkpoint !== null) {
    if (expired(ws, checkpoint)) throw problem(410, "checkpoint-expired", "Checkpoint expired");
    from = seqOf(checkpoint);
  }
  const entries = changesAfter(ws, from).filter(
    ([, r]) => (checkpoint !== null || !r.deleted) && (r.deleted || canRead(ws, user, r.id)),
  );
  const page = entries.slice(0, limit);
  const hasMore = entries.length > limit;
  const last = hasMore ? page.at(-1)[0] : ws.seq;
  return {
    status: 200,
    body: { changes: page.map(([, r]) => visible(ws, user, r)), checkpoint: checkpointOf(last), hasMore },
  };
}

const sameContent = (record, fields) =>
  Object.keys(fields).every((k) => sameJson(record[k], fields[k])) &&
  !(record.binned !== undefined && fields.binned === undefined) &&
  !(record.tile !== undefined && fields.tile === undefined);

/**
 * One push mutation (openapi `syncPush`): `["applied" | "conflicts" | "rejected", entry]`. A write
 * to a deleted card conflicts, except a `dock` card: ChloroFilOS gives each dock a fixed id and
 * prunes it when its last tab closes, so the next "Dock to side" writes that id again and the dock
 * is revived (a conflict left the workspace unable to dock anything, and the tab docked into it
 * was refused as "Not allowed").
 */
function applyMutation(ws, m, user) {
  const { mutationId, baseRev = null, record } = m ?? {};
  const reject = (p) => [
    "rejected",
    { mutationId, problem: { type: `urn:chlorofil:problem:${p.slug}`, title: p.title, status: p.status, ...p.extra } },
  ];
  if (!record || typeof record !== "object" || !CARD_ID.test(record.id ?? "")) {
    return reject(invalid("/record/id", "invalid id"));
  }
  const id = record.id;
  const stored = ws.records.get(id);
  const revived = stored?.deleted === true && record.deleted !== true && record.type === "dock";
  const existing = revived ? undefined : stored;
  const lww = CONFLICT_POLICY === "server-lww";
  const conflict = () => [
    "conflicts",
    { mutationId, current: existing ? visible(ws, user, existing) : null },
  ];
  try {
    if (existing && !existing.deleted) {
      need(ws, user, id, "editor");
      const moved = record.deleted !== true && record.parentId !== existing.parentId;
      if (moved && ws.records.has(record.parentId)) need(ws, user, record.parentId, "editor");
    } else if (record.deleted !== true && ws.records.has(record.parentId)) {
      need(ws, user, record.parentId, "editor");
    }
    if (record.deleted === true) {
      if (!existing) return ["applied", { mutationId, id, rev: tombstone(ws, id).rev }];
      if (existing.deleted) return ["applied", { mutationId, id, rev: existing.rev }];
      if (!lww && baseRev !== existing.rev) return conflict();
      if (id === "root") throw problem(409, "root-immutable", "The root cannot be deleted");
      if (!can(existing, "canDelete")) {
        throw problem(409, "card-undeletable", "Card cannot be deleted", { cardId: id });
      }
      const ids = subtree(ws, id);
      for (const each of ids) tombstone(ws, each);
      return ["applied", { mutationId, id, rev: ws.records.get(id).rev, alsoDeleted: ids.slice(1) }];
    }
    checkDataSize(record.data, id);
    const fields = { parentId: record.parentId, orderKey: record.orderKey };
    for (const k of FIELDS) if (record[k] !== undefined) fields[k] = record[k];
    fields.capabilities ??= {};
    if (existing?.deleted) {
      if (lww) throw problem(404, "not-found", "Card was deleted", { cardId: id });
      return conflict();
    }
    if (existing && !lww && baseRev !== existing.rev) {
      if (baseRev === null && sameContent(existing, fields)) {
        return ["applied", { mutationId, id, rev: existing.rev }];
      }
      return conflict();
    }
    if (!existing && !revived && baseRev !== null && !lww) return conflict();
    if (id === "root") {
      if (record.parentId !== null) throw problem(409, "root-immutable", "The root cannot be moved");
    } else {
      if (record.parentId === null) throw invalid("/record/parentId", "only the root has no parent");
      const parent = ws.records.get(record.parentId);
      if (!parent || parent.deleted) {
        throw problem(409, "parent-not-found", "Parent not found", { cardId: record.parentId });
      }
      const moved = existing && existing.parentId !== record.parentId;
      if (moved && subtree(ws, id).includes(record.parentId)) {
        throw problem(409, "move-cycle", "Move would create a cycle", { cardId: id });
      }
      placement(ws, id, record.type, existing, parent, record.orderKey);
    }
    return ["applied", { mutationId, id, rev: writeRecord(ws, id, fields).rev }];
  } catch (error) {
    if (error instanceof Problem) return reject(error);
    throw error;
  }
}

/**
 * Whether a push mutation has the contract's shape (`Mutation`: `mutationId`, `baseRev`, a
 * `CardWrite` record): [pointer, detail], else null. A malformed body is 400 for the whole push;
 * a well-formed mutation that breaks a rule is rejected on its own.
 */
function mutationShapeProblem(m) {
  if (!isObject(m)) return ["", "mutation is not an object"];
  if (typeof m.mutationId !== "string" || !UUID.test(m.mutationId)) return ["/mutationId", "mutationId must be a UUID"];
  if (!("baseRev" in m) || (m.baseRev !== null && (typeof m.baseRev !== "string" || !m.baseRev || chars(m.baseRev) > 128))) {
    return ["/baseRev", "baseRev must be a rev or null"];
  }
  const bad = recordProblem(m.record);
  if (bad) return [`/record${bad[0]}`, bad[1]];
  return metaProblem(m.meta);
}

/** Why `meta` (optional) is not a contract `WriteMeta`, as [pointer, detail], or null. */
function metaProblem(meta) {
  if (meta === undefined) return null;
  if (!isObject(meta)) return ["/meta", "meta must be an object"];
  const extra = Object.keys(meta).find((k) => !["tool", "auditId", "caller"].includes(k));
  if (extra) return [`/meta/${extra}`, `${extra} is not allowed`];
  for (const [key, max] of [["tool", 60], ["caller", 128], ["auditId", 128]]) {
    const value = meta[key];
    if (value === undefined && key === "auditId") continue;
    if (typeof value !== "string" || chars(value) > max) return [`/meta/${key}`, `${key} must be a string of at most ${max} characters`];
  }
  return null;
}

function push(ws, body, user) {
  const list = body?.mutations;
  if (!Array.isArray(list) || list.length === 0) throw invalid("/mutations", "mutations must be a non-empty array");
  if (list.length > MAX_PUSH_MUTATIONS) throw problem(413, "payload-too-large", "Too many mutations");
  list.forEach((m, i) => {
    const bad = mutationShapeProblem(m);
    if (bad) throw invalid(`/mutations/${i}${bad[0]}`, bad[1]);
  });
  const out = { applied: [], conflicts: [], rejected: [] };
  /** Applied writes per tool call (`meta.auditId`), one activity entry each. */
  const groups = new Map();
  const notices = [];
  for (const m of list) {
    const known = mutations.get(m.mutationId);
    if (known) {
      console.log(`replay ${m.mutationId}`);
      out[known[0]].push(known[1]);
      continue;
    }
    const title = m.record.title ?? ws.records.get(m.record.id)?.title ?? "A card";
    writerCaller = typeof m?.meta?.caller === "string" ? m.meta.caller : undefined;
    const [[kind, entry], writes] = collect(() => applyMutation(ws, m, user));
    writerCaller = undefined;
    mutations.set(m.mutationId, [kind, entry]);
    dirty.mutations.add(m.mutationId);
    out[kind].push(entry);
    if (kind === "applied") {
      const key = m.meta?.auditId ?? m.meta?.tool ?? "";
      const group = groups.get(key) ?? { meta: m.meta, writes: [] };
      group.writes.push(...writes);
      groups.set(key, group);
    } else if (kind === "conflicts") {
      notices.push(["sync.conflict", "warning", `Your change to ${title} met a newer one`, m.record.id]);
    } else {
      notices.push(["sync.rejected", "error", `${title} was not synced: ${entry.problem.title}`, m.record.id]);
    }
  }
  if (out.applied.length > 0) touch(ws);
  for (const { meta, writes } of groups.values()) appendActivity(ws, user, writes, meta);
  for (const [kind, level, text, cardId] of notices) {
    const card = ws.records.get(cardId);
    deliver(ws, null, { kind, level, text, ...(card && !card.deleted ? { cardId } : {}) }, [user]);
  }
  return { status: 200, body: out };
}

/** `GET …/sync/stream`: replays from `Last-Event-ID` / `lastEventId`, then follows the feed. */
function stream(req, res, ws, url, headerUser) {
  const ticket = url.searchParams.get("ticket");
  let user = headerUser;
  if (ticket !== null) {
    const issued = tickets.get(ticket);
    tickets.delete(ticket);
    if (!issued || issued.until < Date.now()) throw problem(401, "unauthenticated", "Invalid stream ticket");
    user = issued.user;
  }
  if (BEARER && !user) throw problem(401, "unauthenticated", "Sign in required");
  const resume = req.headers["last-event-id"] ?? url.searchParams.get("lastEventId");
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.write(": open\n\n");
  if (resume) {
    if (expired(ws, resume)) {
      sendEvent(res, ws, "workspace.reset", ws.seq, { reason: "retention", rev: ws.docRev });
    } else {
      for (const [seq, r] of changesAfter(ws, seqOf(resume))) {
        if (!r.deleted && !canRead(ws, user, r.id)) continue;
        sendEvent(res, ws, r.deleted ? "card.deleted" : "card.upserted", seq, visible(ws, user, r), r.id);
      }
    }
  }
  const entry = { res, user };
  ws.streams.add(entry);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(ping);
    ws.streams.delete(entry);
  });
  return { status: 200, streaming: true };
}

function streamTicket(user) {
  const ticket = randomUUID();
  const until = Date.now() + 60_000;
  tickets.set(ticket, { until, user });
  return { status: 201, body: { ticket, expiresAt: new Date(until).toISOString() } };
}

/* ------------------------------------------------------------------ share (L4) */

const ACTIONS = (role) => {
  const write = !!role && RANK[role] >= RANK.editor;
  return { read: !!role, write, create: write, delete: write, move: write, share: role === "owner" };
};

function permissions(ws, user, id) {
  cardOr404(ws, id);
  const { role, source } = access(ws, user, id);
  return { status: 200, body: { role, source, actions: ACTIONS(role) } };
}

/** A grant as listed on card `id`: `inheritedFrom` when it is held by an ancestor. */
const listedGrant = (g, id) => ({ ...g, ...(g.cardId === id ? {} : { inheritedFrom: g.cardId }) });

function listGrants(ws, user, id) {
  cardOr404(ws, id);
  need(ws, user, id, "viewer");
  const ids = lineage(ws, id);
  const items = [...ws.grants.values()]
    .filter((g) => ids.includes(g.cardId))
    .sort((a, b) => ids.indexOf(b.cardId) - ids.indexOf(a.cardId))
    .map((g) => listedGrant(g, id));
  return { status: 200, body: { items } };
}

/** Whether removing or downgrading `grant` would leave the workspace without an owner. */
const lastOwner = (ws, grant) =>
  grant.cardId === "root" &&
  grant.role === "owner" &&
  [...ws.grants.values()].filter((g) => g.cardId === "root" && g.role === "owner").length === 1;
const LAST_OWNER = () =>
  problem(409, "last-owner", "The workspace needs at least one owner", {
    detail: "This is the only owner grant on the workspace root.",
  });

const samePrincipal = (a, b) =>
  a.kind === b.kind && (a.kind === "email" ? a.email?.toLowerCase() === b.email?.toLowerCase() : a.id === b.id);

function createGrant(ws, user, id, body) {
  cardOr404(ws, id);
  need(ws, user, id, "owner");
  const principal = body?.principal;
  if (!principal || !["user", "email", "group"].includes(principal.kind)) {
    throw invalid("/principal/kind", "kind must be user, email or group");
  }
  if (principal.kind === "email" && principal.email === undefined) {
    throw invalid("/principal/email", "email is required");
  }
  if (principal.kind !== "email" && typeof principal.id !== "string") {
    throw invalid("/principal/id", "id is required");
  }
  for (const key of ["id", "email", "displayName"]) {
    if (principal[key] !== undefined && typeof principal[key] !== "string") {
      throw invalid(`/principal/${key}`, `${key} must be a string`);
    }
  }
  if (principal.email !== undefined && !EMAIL.test(principal.email)) {
    throw invalid("/principal/email", "email must be an email address");
  }
  if (!ROLES.includes(body.role)) throw invalid("/role", "role must be viewer, editor or owner");
  const existing = [...ws.grants.values()].find(
    (g) => g.cardId === id && samePrincipal(g.principal, principal),
  );
  if (existing) {
    if (existing.role !== body.role && lastOwner(ws, existing)) throw LAST_OWNER();
    const changedRole = existing.role !== body.role;
    existing.role = body.role;
    if (changedRole) notifyGrant(ws, user, existing);
    return { status: 201, body: existing };
  }
  const grant = {
    id: randomUUID(),
    cardId: id,
    principal: {
      kind: principal.kind,
      ...(principal.id === undefined ? {} : { id: principal.id }),
      ...(principal.email === undefined ? {} : { email: principal.email }),
      displayName: principal.email ?? principal.id,
    },
    role: body.role,
    createdAt: now(),
  };
  ws.grants.set(grant.id, grant);
  notifyGrant(ws, user, grant);
  return { status: 201, body: grant };
}

function deleteGrant(ws, user, id, grantId) {
  cardOr404(ws, id);
  need(ws, user, id, "owner");
  const grant = ws.grants.get(grantId);
  if (!grant || grant.cardId !== id) throw problem(404, "not-found", "Grant not found");
  if (lastOwner(ws, grant)) throw LAST_OWNER();
  ws.grants.delete(grantId);
  return { status: 204 };
}

const listedLink = ({ token, ...link }) => link;

function listLinks(ws, user, id) {
  cardOr404(ws, id);
  need(ws, user, id, "viewer");
  const items = [...ws.links.values()].filter((l) => l.cardId === id && linkLive(l)).map(listedLink);
  return { status: 200, body: { items } };
}

function createLink(ws, user, id, body) {
  cardOr404(ws, id);
  need(ws, user, id, "owner");
  if (!["viewer", "editor"].includes(body?.role)) throw invalid("/role", "role must be viewer or editor");
  const expiresAt = body.expiresAt ?? null;
  if (expiresAt !== null && !isDateTime(expiresAt)) {
    throw invalid("/expiresAt", "expiresAt must be a date-time or null");
  }
  const link = {
    id: randomUUID(),
    cardId: id,
    role: body.role,
    token: randomUUID().replaceAll("-", ""),
    expiresAt,
    createdAt: now(),
  };
  if (user) Object.defineProperty(link, "createdBy", { value: user, enumerable: false });
  ws.links.set(link.id, link);
  linkTokens.set(link.token, { wsId: ws.id, linkId: link.id });
  return { status: 201, body: link };
}

function revokeLink(ws, user, id, linkId) {
  cardOr404(ws, id);
  need(ws, user, id, "owner");
  const link = ws.links.get(linkId);
  if (!link || link.cardId !== id) throw problem(404, "not-found", "Link not found");
  ws.links.delete(linkId);
  linkTokens.delete(link.token);
  revokedTokens.add(link.token);
  return { status: 204 };
}

function redeemLink(user, token) {
  requireLevel("L4", "redeemLinkToken");
  if (!user) throw problem(401, "unauthenticated", "Sign in required");
  if (revokedTokens.has(token)) throw problem(410, "link-expired", "This link has expired");
  const known = linkTokens.get(token);
  const ws = known && workspaces.get(known.wsId);
  const link = ws?.links.get(known.linkId);
  if (!link) throw problem(404, "not-found", "Link not found");
  if (!linkLive(link)) throw problem(410, "link-expired", "This link has expired");
  const mine = ws.redeemed.get(user) ?? new Set();
  const first = !mine.has(link.id);
  mine.add(link.id);
  ws.redeemed.set(user, mine);
  markWorkspace(ws.id);
  if (first && link.createdBy && link.createdBy !== user) {
    const title = ws.records.get(link.cardId)?.title ?? "a card";
    deliver(ws, user, { kind: "link.redeemed", level: "info", text: `${nameOf(user)} opened your link to ${title}`, cardId: link.cardId }, [link.createdBy]);
  }
  return { status: 200, body: { workspaceId: ws.id, cardId: link.cardId, role: link.role } };
}

/* ------------------------------------------------------------------ identity, activity (8e) */

/** A user's display name: the id capitalised (`a` → `A`, `ada` → `Ada`). */
const nameOf = (user) => (user ? directory.nameOf(user) : "System");

/** Users seen in any request, for `recipients.workspace` below L4. */
const knownUsers = new Set();

/** `GET /me`: the signed-in user, as the principal grants name. */
function getMe(user) {
  if (!BEARER) throw notImplemented("GET /me without auth");
  const email = directory.emailOf(user);
  return { status: 200, body: { id: user, name: nameOf(user), ...(email ? { email } : {}) } };
}

/** The users a principal stands for: a user, an email's local part, a group's members. */
function usersOfPrincipal(principal) {
  if (principal.kind === "user") return [principal.id];
  if (principal.kind === "email") {
    const id = directory.userIdByEmail(String(principal.email));
    return id ? [id] : [];
  }
  return [...directory.groupMembers(principal.id)];
}

/** Users with a role on `id` (grants on it and its ancestors, redeemed live links), or anywhere without `id`. */
function usersWithAccess(ws, id) {
  if (!SHARE) return [...knownUsers];
  const ids = id === undefined ? null : new Set(lineage(ws, id));
  const users = new Set();
  for (const g of ws.grants.values()) {
    if (!ids || ids.has(g.cardId)) for (const u of usersOfPrincipal(g.principal)) users.add(u);
  }
  for (const [user, linkIds] of ws.redeemed) {
    for (const linkId of linkIds) {
      const link = ws.links.get(linkId);
      if (link && linkLive(link) && (!ids || ids.has(link.cardId))) users.add(user);
    }
  }
  return [...users];
}

/** `GET …/people` (L4): the people of the workspace or of `cardId`, by name. */
function listPeople(ws, user, url) {
  requireLevel("L4", "listPeople");
  const cardId = url.searchParams.get("cardId");
  if (cardId !== null) {
    if (!CARD_ID.test(cardId)) throw invalid("/cardId", "invalid card id");
    cardOr404(ws, cardId);
    if (!canRead(ws, user, cardId)) throw problem(403, "forbidden", "Not allowed", { detail: "You cannot read this card" });
  } else if (!hasAccess(ws, user)) {
    throw problem(403, "forbidden", "Not allowed");
  }
  const items = usersWithAccess(ws, cardId ?? undefined)
    .map((id) => ({ id, name: nameOf(id) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1));
  return { status: 200, body: { items } };
}

let activitySeq = 0;
const VERBS = { create: "Created", update: "Changed", move: "Moved", delete: "Deleted", replace: "Saved" };

/** The actor of a write by `user` with `meta.caller` (spec 05-shell §5 actor kinds). */
function actorOf(user, caller) {
  if (!user) return { kind: "system" };
  const kind =
    caller === "assistant" || caller === "external"
      ? caller
      : /^(iframe|card):/.test(caller ?? "")
        ? "app"
        : "user";
  return { id: user, name: nameOf(user), kind };
}

/** One operation for several writes: theirs when they agree, else `update`. */
function operationOf(writes) {
  const ops = new Set(writes.map((w) => w.op));
  return ops.size === 1 ? [...ops][0] : "update";
}

/** The entry as `reader` may see it (L4): `cardIds` cut to readable cards; null when none is left. */
function visibleEntry(ws, reader, entry) {
  if (!SHARE) return entry;
  const cardIds = entry.cardIds.filter((id) => ws.records.get(id)?.deleted || canRead(ws, reader, id));
  return cardIds.length === 0 && entry.cardIds.length > 0 ? null : { ...entry, cardIds };
}

/**
 * One activity entry for `writes` (`collect`) by `user`: `meta` from the push mutation, the
 * operation from the writes unless given. Recorded and sent as `activity.appended` with feature
 * activity; matched against the card watches with feature notifications.
 */
function appendActivity(ws, user, writes, meta, operation) {
  if (writes.length === 0 || (!ACTIVITY && !NOTIFICATIONS)) return;
  const cardIds = [...new Set(writes.map((w) => w.id))].slice(0, 100);
  const op = operation ?? operationOf(writes);
  const titles = cardIds.slice(0, 3).map((id) => {
    const r = ws.records.get(id);
    return r && !r.deleted ? r.title : "a deleted card";
  });
  const more = cardIds.length > 3 ? ` and ${cardIds.length - 3} more` : "";
  const entry = {
    id: `a${++activitySeq}`,
    at: now(),
    actor: actorOf(user, meta?.caller),
    operation: op,
    ...(meta?.tool ? { tool: meta.tool } : {}),
    ...(meta?.auditId ? { auditId: meta.auditId } : {}),
    cardIds,
    summary: `${VERBS[op]} ${titles.join(", ")}${more}`,
    undoable: meta?.auditId !== undefined,
  };
  notifyWatchers(ws, user, entry, writes);
  if (!ACTIVITY) return;
  ws.activity.push(entry);
  for (const { res, user: reader } of ws.streams) {
    const shown = visibleEntry(ws, reader, entry);
    if (shown) sendEvent(res, ws, "activity.appended", ws.seq, shown);
  }
}

/** A page cursor: the offset into a newest-first list. */
const offsetOf = (cursor) => {
  if (cursor === null) return 0;
  if (!/^o\d+$/.test(cursor)) throw invalid("/cursor", "unknown cursor");
  return Number(cursor.slice(1));
};

/** `limit` (default 50, at most 200). */
function limitOf(url) {
  const raw = url.searchParams.get("limit");
  if (raw === null) return 50;
  if (!/^[1-9]\d*$/.test(raw)) throw invalid("/limit", "limit must be an integer ≥ 1");
  return Math.min(Number(raw), 200);
}

/** One page of `list` (newest first) from `url`'s cursor and limit. */
function page(list, url) {
  const from = offsetOf(url.searchParams.get("cursor"));
  const limit = limitOf(url);
  const items = list.slice(from, from + limit);
  return { items, next: from + limit < list.length ? `o${from + limit}` : null };
}

/** `GET …/activity` (feature activity). */
function listActivity(ws, user, url) {
  if (!ACTIVITY) throw notImplemented("Feature activity");
  if (!hasAccess(ws, user)) throw problem(403, "forbidden", "Not allowed");
  const cardId = url.searchParams.get("cardId");
  const actor = url.searchParams.get("actor");
  const since = url.searchParams.get("since");
  if (cardId !== null && !CARD_ID.test(cardId)) throw invalid("/cardId", "invalid card id");
  if (actor !== null && chars(actor) > 200) throw invalid("/actor", "actor must be at most 200 characters");
  if (since !== null && !isDateTime(since)) throw invalid("/since", "since must be a date-time");
  const list = [...ws.activity]
    .reverse()
    .filter(
      (e) =>
        (cardId === null || e.cardIds.includes(cardId)) &&
        (actor === null || e.actor.id === actor) &&
        (since === null || Date.parse(e.at) >= Date.parse(since)),
    )
    .map((e) => visibleEntry(ws, user, e))
    .filter(Boolean);
  return { status: 200, body: page(list, url) };
}

/* ------------------------------------------------------------------ notifications (8e) */

/** The fake's VAPID key pair (fake: nothing is ever pushed to a push service). */
/** Web Push (src/delivery.ts): advertised only when the VAPID key pair is configured. */
const VAPID_PUBLIC_KEY = process.env.SEASON_VAPID_PUBLIC_KEY || null;
const WEB_PUSH = !!(VAPID_PUBLIC_KEY && process.env.SEASON_VAPID_PRIVATE_KEY);
/** Email channels (src/delivery.ts): advertised only with an SMTP server. */
const EMAIL_CHANNELS = !!process.env.SEASON_SMTP_URL;

/**
 * The connectors Season declares: in-app always; Web Push and email when configured
 * (SEASON_VAPID_*, SEASON_SMTP_URL); webhooks by form (HTTPS, HMAC-signed). src/delivery.ts sends.
 */
const CONNECTORS = [
  { kind: "inApp", title: "In app", icon: "inbox", connect: "none", targets: ["user"] },
  ...(WEB_PUSH ? [{ kind: "webPush", title: "Browser push", icon: "bell", connect: "none", targets: ["user"] }] : []),
  ...(EMAIL_CHANNELS ? [{
    kind: "email",
    title: "Email",
    icon: "mail",
    connect: "form",
    configSchema: {
      type: "object",
      properties: { address: { type: "string", format: "email", maxLength: 320, title: "Email address" } },
      required: ["address"],
      additionalProperties: false,
    },
    targets: ["user"],
  }] : []),
  {
    kind: "webhook",
    title: "Webhook",
    icon: "webhook",
    connect: "form",
    configSchema: {
      type: "object",
      properties: {
        url: { type: "string", format: "uri", pattern: "^https://", maxLength: 2048, title: "Endpoint URL", description: "HTTPS only." },
        secret: { type: "string", minLength: 16, maxLength: 128, title: "Signing secret", description: "At least 16 characters; signs each delivery (HMAC-SHA256)." },
      },
      required: ["url", "secret"],
      additionalProperties: false,
    },
    secretFields: ["secret"],
    targets: ["user", "workspace"],
  }
];

const KIND = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
const SCHEDULE_KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const LEVELS_OF_NOTICE = ["info", "success", "warning", "error"];
const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** user → notifications, newest last. */
const inboxes = new Map();
/** user → open `/me/stream` responses. */
const userStreams = new Map();
/**
 * user → `{ events: [{ seq, frame }], from }`: the user's stream events kept for replay, oldest
 * first, at most `USER_FEED_MAX`; a resume from a position below `from` (the newest one dropped)
 * cannot be replayed.
 */
const userFeeds = new Map();
const USER_FEED_MAX = 1000;
/** The position of the newest event of every user's feed (one sequence for all users). */
let userSeq = 0;
let notificationSeq = 0;
/** channel id → channel (with `owner` and `secrets`, never sent). */
const channels = new Map();
/** user → preferences. */
const preferences = new Map();
/** user → endpoint → push subscription. */
const pushSubscriptions = new Map();
/**
 * Every delivery goes to the transport src/delivery.ts installs (`setTransport`): a webhook POST, a
 * Web Push, an email; in-app ones are already in the inbox. Not kept here.
 */
const deliveries = {
  length: 0,
  push(record) {
    this.length++;
    try {
      transport(record);
    } catch (error) {
      console.error("delivery", error);
    }
  },
};
let transport = (_record) => {};
export function setTransport(fn) {
  transport = fn;
}
/** A channel by id, with its secrets (src/delivery.ts). */
export const channelById = (id) => channels.get(id);
/** `user`'s push subscription for `endpoint` (src/delivery.ts). */
export const pushSubscriptionOf = (user, endpoint) => pushSubscriptions.get(user)?.get(endpoint);
/** Drops a push subscription the push service reports gone (404 / 410). */
export function dropPushSubscription(user, endpoint) {
  pushSubscriptions.get(user)?.delete(endpoint);
  dirty.notifications = true;
}
/** OAuth state → the pending connect. */
const oauthStates = new Map();

const DEFAULT_PREFERENCES = { matrix: {}, digest: "instant" };
/** Notifications kept per user (oldest dropped). */
const INBOX_MAX = 500;

const inboxOf = (user) => {
  let list = inboxes.get(user);
  if (!list) inboxes.set(user, (list = []));
  return list;
};

const feedOf = (user) => {
  let feed = userFeeds.get(user);
  if (!feed) userFeeds.set(user, (feed = { events: [], from: 0 }));
  return feed;
};

/** One user-stream SSE event at position `seq` (`<boot>.<n>`, like a checkpoint). */
function userFrame(seq, type, data) {
  const id = checkpointOf(seq);
  const event = { specversion: "1.0", id, source: "/me", type, time: now(), datacontenttype: "application/json", data };
  return `id: ${id}\nevent: ${type}\ndata: ${JSON.stringify(event)}\n\n`;
}

/** One event of `user`'s feed: kept for replay and sent on every open `/me/stream` of the user. */
function sendUserEvent(user, type, data) {
  const seq = ++userSeq;
  const frame = userFrame(seq, type, data);
  const feed = feedOf(user);
  feed.events.push({ seq, frame });
  if (feed.events.length > USER_FEED_MAX) feed.from = feed.events.shift().seq;
  for (const res of userStreams.get(user) ?? []) res.write(frame);
}

/** `on` unless the user's matrix turns `kind` × `channel` off (kind `*` is the default). */
function allowed(user, kind, channel) {
  const { matrix } = preferences.get(user) ?? DEFAULT_PREFERENCES;
  return (matrix[kind]?.[channel] ?? matrix["*"]?.[channel] ?? "on") === "on";
}

/** The channel as listed: without its owner and secrets. */
const listedChannel = ({ owner, secrets, ...channel }) => channel;

/**
 * Logs a delivery through `channel`; a webhook's is signed (HMAC-SHA256 of the body). `extra`:
 * `{ test }` for a channel test, `{ quiet }` for one held by quiet hours.
 */
function deliverTo(channel, notification, user, extra = {}) {
  const record = {
    id: `d${deliveries.length + 1}`,
    at: now(),
    channelId: channel.id,
    kind: channel.kind,
    ...(user ? { user } : {}),
    ...(notification.id ? { notificationId: notification.id } : {}),
    notificationKind: notification.kind,
    text: notification.text,
    ...extra,
  };
  if (channel.kind === "webhook") {
    const body = JSON.stringify({ type: extra.test ? "test" : "notification", notification });
    signed(record, channel, body);
  }
  deliveries.push(record);
  console.log(`delivery ${channel.kind} ${channel.id}${extra.test ? " (test)" : extra.quiet ? " (after quiet hours)" : ""}`);
}

/** A webhook delivery's URL, body and `X-Chlorofil-Signature`. */
function signed(record, channel, body) {
  const signature = createHmac("sha256", channel.secrets.secret ?? "").update(body).digest("hex");
  Object.assign(record, { url: channel.config.url, body, headers: { "X-Chlorofil-Signature": `sha256=${signature}` } });
}

/** Logs one digest delivery through `channel`: every notification it batched, oldest first. */
function deliverDigest(channel, user, digest, notifications) {
  const record = {
    id: `d${deliveries.length + 1}`,
    at: now(),
    channelId: channel.id,
    kind: channel.kind,
    user,
    digest,
    notificationIds: notifications.map((n) => n.id),
    notificationKind: "digest",
    text: `${notifications.length} notification${notifications.length === 1 ? "" : "s"}: ${notifications.map((n) => n.text).join(" · ")}`,
  };
  if (channel.kind === "webhook") signed(record, channel, JSON.stringify({ type: "digest", digest, notifications }));
  deliveries.push(record);
  console.log(`delivery ${channel.kind} ${channel.id} (${digest} digest of ${notifications.length})`);
}

/** Logs a Web Push delivery to `sub` (the fake has no push service). */
function pushTo(user, sub, notification, payload, extra = {}) {
  deliveries.push({ id: `d${deliveries.length + 1}`, at: now(), channelId: "webPush", kind: "webPush", user, endpoint: sub.endpoint, notificationId: notification.id, notificationKind: notification.kind, text: notification.text, payload, ...extra });
}

/* ------------------------------------------------------------------ digest and quiet hours */

/**
 * Deliveries held back, oldest first: `{ user, via: "channel" | "webPush", channelId?, sub?,
 * notification, payload?, release (ms), digest?, quiet }`. One timer runs at the earliest
 * `release`; `POST /_fake/flush` releases them all at once.
 */
const held = [];
let heldTimer;

const minutesOf = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Minutes since local midnight in `tz` at `at` (ms); an unknown zone counts as UTC. */
function localMinutes(tz, at) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(at));
  } catch {
    return tz === "UTC" ? 0 : localMinutes("UTC", at);
  }
  const part = (type) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute") + part("second") / 60;
}

/** When `user`'s quiet hours end (ms) while they are in them at `at`, else null. */
function quietUntil(user, at = Date.now()) {
  const q = preferences.get(user)?.quietHours;
  if (!q) return null;
  const start = minutesOf(q.start);
  const end = minutesOf(q.end);
  if (start === end) return null;
  const m = localMinutes(q.tz, at);
  const inside = start < end ? m >= start && m < end : m >= start || m < end;
  return inside ? at + Math.round((((end - m) % 1440) + 1440) % 1440 * 60_000) : null;
}

/** The end of `prefs`' digest window at `at` (ms): the next full hour, or the next midnight in the quiet-hours zone (else UTC). */
function digestUntil(prefs, at = Date.now()) {
  const m = localMinutes(prefs.quietHours?.tz ?? "UTC", at);
  const wait = prefs.digest === "hourly" ? 60 - (m % 60) : 1440 - m;
  return at + Math.round(wait * 60_000);
}

/** Holds a delivery until `release` and re-arms the timer. */
function hold(entry) {
  held.push(entry);
  dirty.notifications = true;
  console.log(`held ${entry.via} ${entry.channelId ?? entry.sub.endpoint} until ${new Date(entry.release).toISOString()}`);
  armHeld();
}

/** Arms the one timer at the earliest held `release` (none when nothing is held). */
function armHeld() {
  clearTimeout(heldTimer);
  if (held.length === 0) return;
  const next = Math.min(...held.map((h) => h.release));
  heldTimer = setTimeout(() => {
    releaseHeld(false);
    armHeld();
  }, Math.max(0, Math.min(next - Date.now(), MAX_TIMER_MS)));
}

/**
 * Delivers the held entries that are due (`all`: every one): a channel's digest entries as one
 * delivery per channel and window, the rest one by one marked `quiet`. A channel removed or
 * disabled meanwhile gets nothing. Returns how many entries left the queue.
 */
function releaseHeld(all) {
  const at = Date.now();
  const due = held.filter((h) => all || h.release <= at);
  if (due.length === 0) return 0;
  for (const h of due) held.splice(held.indexOf(h), 1);
  dirty.notifications = true;
  afterBackground();
  const digests = new Map();
  for (const h of due) {
    if (h.via === "webPush") {
      pushTo(h.user, h.sub, h.notification, h.payload, { quiet: true });
      continue;
    }
    const channel = channels.get(h.channelId);
    if (!channel?.enabled) continue;
    if (!h.digest) {
      deliverTo(channel, h.notification, h.user, { quiet: true });
      continue;
    }
    const key = `${h.user}\u0000${channel.id}\u0000${h.digest}`;
    const batch = digests.get(key) ?? { channel, user: h.user, digest: h.digest, notifications: [] };
    batch.notifications.push(h.notification);
    digests.set(key, batch);
  }
  for (const b of digests.values()) deliverDigest(b.channel, b.user, b.digest, b.notifications);
  armHeld();
  return due.length;
}

/** The held entries as `GET /_fake/held` lists them. */
const listedHeld = () =>
  held.map((h) => ({
    user: h.user,
    via: h.via,
    ...(h.channelId ? { channelId: h.channelId } : { endpoint: h.sub.endpoint }),
    notificationId: h.notification.id,
    text: h.notification.text,
    release: new Date(h.release).toISOString(),
    ...(h.digest ? { digest: h.digest } : {}),
    quiet: h.quiet,
  }));

/**
 * One of `user`'s channel deliveries by their preferences: held for the digest window (`hourly` /
 * `daily`; a window ending inside quiet hours waits for their end) or for the end of quiet hours,
 * else now.
 */
function deliverToChannel(channel, notification, user) {
  const prefs = preferences.get(user) ?? DEFAULT_PREFERENCES;
  const quiet = quietUntil(user);
  if (prefs.digest === "hourly" || prefs.digest === "daily") {
    const release = Math.max(digestUntil(prefs), quiet ?? 0);
    hold({ user, via: "channel", channelId: channel.id, notification, release, digest: prefs.digest, quiet: quiet !== null });
  } else if (quiet !== null) {
    hold({ user, via: "channel", channelId: channel.id, notification, release: quiet, quiet: true });
  } else {
    deliverTo(channel, notification, user);
  }
}

/**
 * The fan-out: per recipient, by their preferences, the inbox (with
 * `notification.created` on their streams), every Web Push subscription (logged with its payload:
 * the fake has no push service) and their enabled channels; to `workspace` recipients also the
 * workspace's channels. `sender` null = the server's own kind.
 */
function deliver(ws, sender, body, users, toWorkspace = false) {
  if (!NOTIFICATIONS) return 0;
  const recipients = [...new Set(users)];
  for (const user of recipients) {
    const notification = {
      id: `n${++notificationSeq}`,
      workspaceId: ws.id,
      kind: body.kind,
      level: body.level,
      text: body.text,
      ...(body.cardId ? { cardId: body.cardId } : {}),
      ...(body.action ? { action: body.action } : {}),
      ...(sender ? { actor: { id: sender, name: nameOf(sender) } } : {}),
      createdAt: now(),
      readAt: null,
    };
    if (allowed(user, body.kind, "inApp")) {
      const inbox = inboxOf(user);
      inbox.push(notification);
      if (inbox.length > INBOX_MAX) inbox.splice(0, inbox.length - INBOX_MAX);
      dirty.notifications = true;
      sendUserEvent(user, "notification.created", notification);
      deliveries.push({ id: `d${deliveries.length + 1}`, at: now(), channelId: "inApp", kind: "inApp", user, notificationId: notification.id, notificationKind: body.kind, text: body.text });
    }
    if (allowed(user, body.kind, "webPush")) {
      const quiet = quietUntil(user);
      for (const sub of pushSubscriptions.get(user)?.values() ?? []) {
        const payload = {
          title: body.kind,
          body: body.text,
          ...(body.cardId ? { cardId: body.cardId } : {}),
          workspaceId: ws.id,
        };
        if (quiet === null) pushTo(user, sub, notification, payload);
        else hold({ user, via: "webPush", sub, notification, payload, release: quiet, quiet: true });
      }
    }
    for (const channel of channels.values()) {
      if (channel.owner === user && channel.target === "user" && channel.enabled && allowed(user, body.kind, channel.id)) {
        deliverToChannel(channel, notification, user);
      }
    }
  }
  if (toWorkspace) {
    for (const channel of channels.values()) {
      if (channel.target === "workspace" && channel.workspaceId === ws.id && channel.enabled) {
        deliverTo(channel, { kind: body.kind, level: body.level, text: body.text, workspaceId: ws.id }, null);
      }
    }
  }
  return recipients.length;
}

/** `share.granted` to the grantee's users. */
function notifyGrant(ws, granter, grant) {
  const title = ws.records.get(grant.cardId)?.title ?? "a card";
  const users = usersOfPrincipal(grant.principal).filter((u) => u !== granter);
  deliver(ws, granter, { kind: "share.granted", level: "info", text: `${nameOf(granter)} shared ${title} with you (${grant.role})`, cardId: grant.cardId }, users);
}

/** Why `body` is not a contract `NotificationCreate`: [pointer, detail], else null. */
function notificationProblem(body) {
  if (!isObject(body)) return ["", "body must be an object"];
  const extra = Object.keys(body).find(
    (k) => !["recipients", "kind", "level", "text", "cardId", "action", "deliverAt", "key"].includes(k),
  );
  if (extra) return [`/${extra}`, `${extra} is not allowed`];
  const r = body.recipients;
  if (!isObject(r) || Object.keys(r).length === 0) return ["/recipients", "recipients must name principals or the workspace"];
  const rExtra = Object.keys(r).find((k) => k !== "principals" && k !== "workspace");
  if (rExtra) return [`/recipients/${rExtra}`, `${rExtra} is not allowed`];
  if (r.principals !== undefined) {
    const list = r.principals;
    if (!Array.isArray(list) || list.length === 0 || list.length > 500) return ["/recipients/principals", "principals must hold 1 to 500 ids"];
    const bad = list.findIndex((p, i) => typeof p !== "string" || !p || chars(p) > 200 || list.indexOf(p) !== i);
    if (bad >= 0) return [`/recipients/principals/${bad}`, "a unique principal id"];
  }
  if (r.workspace !== undefined && r.workspace !== true) return ["/recipients/workspace", "workspace must be true"];
  if (typeof body.kind !== "string" || !KIND.test(body.kind) || chars(body.kind) > 64) return ["/kind", "invalid kind"];
  if (!LEVELS_OF_NOTICE.includes(body.level)) return ["/level", "level must be info, success, warning or error"];
  if (typeof body.text !== "string" || !body.text || chars(body.text) > 500) return ["/text", "text must be 1 to 500 characters"];
  if (body.cardId !== undefined && !CARD_ID.test(String(body.cardId))) return ["/cardId", "invalid card id"];
  if (body.action !== undefined) {
    const a = body.action;
    if (!isObject(a) || typeof a.label !== "string" || !a.label || chars(a.label) > 40) return ["/action/label", "label must be 1 to 40 characters"];
    if (typeof a.tool !== "string" || !a.tool || chars(a.tool) > 60) return ["/action/tool", "tool must be 1 to 60 characters"];
    if (a.args !== undefined && !isObject(a.args)) return ["/action/args", "args must be an object"];
    if (Object.keys(a).some((k) => !["label", "tool", "args"].includes(k))) return ["/action", "only label, tool and args"];
  }
  if (body.deliverAt !== undefined && !isDateTime(body.deliverAt)) return ["/deliverAt", "deliverAt must be a date-time"];
  if (body.key !== undefined && (typeof body.key !== "string" || !SCHEDULE_KEY.test(body.key))) return ["/key", "invalid key"];
  return null;
}

/** The longest timer Node keeps; a later `deliverAt` re-arms. */
const MAX_TIMER_MS = 2_000_000_000;

/** Arms the pending notification's timer: at `deliverAt` it is delivered and forgotten. */
function arm(ws, pending) {
  const wait = Date.parse(pending.deliverAt) - Date.now();
  pending.timer = setTimeout(() => {
    if (ws.scheduled.get(pending.id) !== pending) return;
    if (Date.parse(pending.deliverAt) - Date.now() > 0) {
      arm(ws, pending);
      return;
    }
    ws.scheduled.delete(pending.id);
    const users = targetsOf(ws, pending.recipients);
    console.log(`scheduled delivered ${pending.key ?? pending.id}`);
    deliver(ws, pending.createdBy, pending.body, users, pending.recipients.workspace === true);
    markWorkspace(ws.id);
    afterBackground();
  }, Math.max(0, Math.min(wait, MAX_TIMER_MS)));
}

/** The users `recipients` names. */
function targetsOf(ws, recipients) {
  return recipients.workspace === true ? usersWithAccess(ws) : recipients.principals ?? [];
}

/** `POST …/notifications`: deliver now, or hold until `deliverAt` (a `key` replaces its pending one). */
function createNotification(ws, user, body) {
  if (!NOTIFICATIONS) throw notImplemented("Feature notifications");
  const bad = notificationProblem(body);
  if (bad) throw invalid(...bad);
  if (body.cardId !== undefined) {
    cardOr404(ws, body.cardId);
    if (!canRead(ws, user, body.cardId)) throw problem(403, "forbidden", "Not allowed");
  } else if (!hasAccess(ws, user)) {
    throw problem(403, "forbidden", "Not allowed");
  }
  if (SHARE) {
    const at = (body.recipients.principals ?? []).findIndex((p) => !hasAccess(ws, p));
    if (at >= 0) throw invalid(`/recipients/principals/${at}`, "this principal has no access to the workspace");
  }
  const { recipients, deliverAt, key, ...rest } = body;
  const previous = key === undefined ? undefined : [...ws.scheduled.values()].find((p) => p.key === key);
  if (previous) {
    clearTimeout(previous.timer);
    ws.scheduled.delete(previous.id);
  }
  const users = targetsOf(ws, recipients);
  if (deliverAt === undefined || Date.parse(deliverAt) <= Date.now()) {
    const count = deliver(ws, user, rest, users, recipients.workspace === true);
    return { status: 201, body: { status: "delivered", recipients: count, ...(previous ? { replaced: true } : {}) } };
  }
  const pending = { id: `s${++notificationSeq}`, key, deliverAt, body: rest, recipients, createdBy: user };
  ws.scheduled.set(pending.id, pending);
  arm(ws, pending);
  return {
    status: 201,
    body: {
      status: "scheduled",
      id: pending.id,
      ...(key === undefined ? {} : { key }),
      deliverAt,
      recipients: users.length,
      ...(previous ? { replaced: true } : {}),
    },
  };
}

const listedScheduled = (p) => ({
  id: p.id,
  ...(p.key === undefined ? {} : { key: p.key }),
  deliverAt: p.deliverAt,
  kind: p.body.kind,
  level: p.body.level,
  text: p.body.text,
  ...(p.body.cardId ? { cardId: p.body.cardId } : {}),
  recipients: p.recipients,
  ...(p.createdBy ? { createdBy: p.createdBy } : {}),
});

function listScheduled(ws, user, url) {
  if (!NOTIFICATIONS) throw notImplemented("Feature notifications");
  if (!hasAccess(ws, user)) throw problem(403, "forbidden", "Not allowed");
  const list = [...ws.scheduled.values()]
    .sort((a, b) => Date.parse(a.deliverAt) - Date.parse(b.deliverAt))
    .map(listedScheduled);
  return { status: 200, body: page(list, url) };
}

/** `DELETE …/scheduled/{key}`: 404 when nothing (about `cardId`) is pending under it. */
function cancelScheduled(ws, user, key, url) {
  if (!NOTIFICATIONS) throw notImplemented("Feature notifications");
  if (!SCHEDULE_KEY.test(key)) throw invalid("/key", "invalid key");
  if (!hasAccess(ws, user)) throw problem(403, "forbidden", "Not allowed");
  const cardId = url.searchParams.get("cardId");
  const pending = [...ws.scheduled.values()].find(
    (p) => p.key === key && (cardId === null || p.body.cardId === cardId),
  );
  if (!pending) throw problem(404, "not-found", "Nothing is scheduled under this key");
  clearTimeout(pending.timer);
  ws.scheduled.delete(pending.id);
  console.log(`scheduled cancelled ${key}`);
  return { status: 204 };
}

function requireNotifications() {
  if (!NOTIFICATIONS) throw notImplemented("Feature notifications");
}

function listNotifications(user, url) {
  requireNotifications();
  const unreadOnly = url.searchParams.get("unread");
  if (unreadOnly !== null && unreadOnly !== "true" && unreadOnly !== "false") throw invalid("/unread", "unread must be true or false");
  const ws = url.searchParams.get("workspace");
  if (ws !== null && !UUID.test(ws)) throw invalid("/workspace", "workspace must be a UUID");
  const mine = [...inboxOf(user)].reverse().filter((n) => ws === null || n.workspaceId === ws);
  const list = mine.filter((n) => unreadOnly !== "true" || n.readAt === null);
  return { status: 200, body: { ...page(list, url), unread: mine.filter((n) => n.readAt === null).length } };
}

function markRead(user, body) {
  requireNotifications();
  const byIds = isObject(body) && Array.isArray(body.ids) && Object.keys(body).length === 1;
  const byTime = isObject(body) && isDateTime(body.before) && Object.keys(body).length === 1;
  if (!byIds && !byTime) throw invalid("", "give ids (1 to 500) or before (a date-time)");
  if (byIds && (body.ids.length === 0 || body.ids.length > 500 || body.ids.some((id) => typeof id !== "string" || chars(id) > 128))) {
    throw invalid("/ids", "ids must hold 1 to 500 strings of at most 128 characters");
  }
  const readAt = now();
  const ids = [];
  for (const n of inboxOf(user)) {
    if (n.readAt !== null) continue;
    if (byIds ? body.ids.includes(n.id) : Date.parse(n.createdAt) <= Date.parse(body.before)) {
      n.readAt = readAt;
      ids.push(n.id);
    }
  }
  if (ids.length > 0) sendUserEvent(user, "notification.read", { ids, readAt });
  return { status: 200, body: { ids } };
}

function deleteNotification(user, id) {
  requireNotifications();
  const list = inboxOf(user);
  const at = list.findIndex((n) => n.id === id);
  if (at < 0) throw problem(404, "not-found", "Notification not found");
  list.splice(at, 1);
  sendUserEvent(user, "notification.deleted", { id });
  return { status: 204 };
}

/* ------------------------------------------------------------------ card watches (8f) */

/**
 * watch id → `{ id, owner, workspaceId, cardId, subtree, createdAt, shown }`, oldest first;
 * `shown` = the `inaccessible` its owner's streams were last sent.
 */
const watches = new Map();
let watchSeq = 0;

/** Whether the watch's owner may read its card: by the card's live lineage, or a tombstone's last path. */
const watchReadable = (ws, watch) => access(ws, watch.owner, watch.cardId, pathOf(ws, watch.cardId)).role !== null;

/** The watch as listed: without its owner; `inaccessible` once the owner cannot read the card. */
function listedWatch({ owner, shown, ...watch }) {
  const ws = workspaces.get(watch.workspaceId);
  const record = ws?.records.get(watch.cardId);
  const readable = !!ws && !!record && !record.deleted && canRead(ws, owner, watch.cardId);
  return readable ? watch : { ...watch, inaccessible: true };
}

/** Whether `write` (`collect`) touches what `watch` follows: its card, or with `subtree` a card under it. */
const touches = (watch, write) =>
  write.id === watch.cardId ||
  (watch.subtree && (write.path.includes(watch.cardId) || !!write.from?.includes(watch.cardId)));

/**
 * The watchers of an activity entry's `writes` by `actor`: one notification per watcher,
 * `card.deleted` when a card they watch was deleted (the watch removed, for the actor too), else
 * `card.changed`; never to the actor, nor for a card the watcher can no longer read.
 */
function notifyWatchers(ws, actor, entry, writes) {
  if (!NOTIFICATIONS || watches.size === 0) return;
  const deleted = new Map(writes.filter((w) => w.op === "delete").map((w) => [w.id, w]));
  const perUser = new Map();
  for (const watch of [...watches.values()]) {
    if (watch.workspaceId !== ws.id) continue;
    const hit = writes.find((w) => touches(watch, w));
    if (!hit) continue;
    const gone = deleted.get(watch.cardId);
    const readable = watchReadable(ws, watch);
    if (gone) removeWatch(watch);
    if (watch.owner === actor || !readable) continue;
    const slot = perUser.get(watch.owner) ?? {};
    if (gone) slot.gone ??= gone;
    else slot.hit ??= { watch, write: hit };
    perUser.set(watch.owner, slot);
  }
  const who = nameOf(actor);
  for (const [user, { gone, hit }] of perUser) {
    if (gone) {
      const text = `${who} deleted ${gone.title ?? "a card"}`;
      deliver(ws, actor, { kind: "card.deleted", level: "info", text }, [user]);
      continue;
    }
    const written = ws.records.get(hit.write.id);
    const cardId = written && !written.deleted && canRead(ws, user, hit.write.id) ? hit.write.id : hit.watch.cardId;
    deliver(ws, actor, { kind: "card.changed", level: "info", text: `${who}: ${entry.summary}`, cardId }, [user]);
  }
}

/** `GET /me/watches`: the caller's watches, newest first, `?workspace` filtered. */
function listWatches(user, url) {
  requireNotifications();
  const wsId = url.searchParams.get("workspace");
  if (wsId !== null && !UUID.test(wsId)) throw invalid("/workspace", "workspace must be a UUID");
  const list = [...watches.values()]
    .reverse()
    .filter((w) => w.owner === user && (wsId === null || w.workspaceId === wsId))
    .map(listedWatch);
  return { status: 200, body: page(list, url) };
}

/** `POST /me/watches`: creates the watch (201) or updates `subtree` of the existing one (200). */
function putWatch(user, body) {
  requireNotifications();
  if (!isObject(body)) throw invalid("", "body must be an object");
  const extra = Object.keys(body).find((k) => !["workspaceId", "cardId", "subtree"].includes(k));
  if (extra) throw invalid(`/${extra}`, `${extra} is not allowed`);
  if (typeof body.workspaceId !== "string" || !UUID.test(body.workspaceId)) throw invalid("/workspaceId", "workspaceId must be a UUID");
  if (typeof body.cardId !== "string" || !CARD_ID.test(body.cardId)) throw invalid("/cardId", "invalid card id");
  if (typeof body.subtree !== "boolean") throw invalid("/subtree", "subtree must be a boolean");
  const ws = workspaceOr404(body.workspaceId);
  cardOr404(ws, body.cardId);
  if (!canRead(ws, user, body.cardId)) throw problem(403, "forbidden", "Not allowed", { detail: "You cannot read this card" });
  const existing = [...watches.values()].find(
    (w) => w.owner === user && w.workspaceId === ws.id && w.cardId === body.cardId,
  );
  if (existing) {
    existing.subtree = body.subtree;
    return { status: 200, body: watchChanged(existing) };
  }
  const watch = { id: `w${++watchSeq}`, owner: user, workspaceId: ws.id, cardId: body.cardId, subtree: body.subtree, createdAt: now() };
  watches.set(watch.id, watch);
  return { status: 201, body: watchChanged(watch) };
}

/** Sends `watch.changed` to the owner's streams; the watch as listed. */
function watchChanged(watch) {
  const listed = listedWatch(watch);
  watch.shown = listed.inaccessible === true;
  sendUserEvent(watch.owner, "watch.changed", listed);
  return listed;
}

/** Removes the watch and sends `watch.deleted` to its owner's streams. */
function removeWatch(watch) {
  watches.delete(watch.id);
  sendUserEvent(watch.owner, "watch.deleted", { id: watch.id, workspaceId: watch.workspaceId });
}

/**
 * After every write request: a watch whose `inaccessible` changed (a grant or link revoked or
 * given, its card moved out of or into a shared subtree) is sent again as `watch.changed`.
 */
function watchAccessChanged() {
  for (const watch of watches.values()) {
    if ((listedWatch(watch).inaccessible === true) !== watch.shown) watchChanged(watch);
  }
}

/** `DELETE /me/watches/{id}`: 404 unless it is the caller's. */
function deleteWatch(user, id) {
  requireNotifications();
  const watch = watches.get(id);
  if (!watch || watch.owner !== user) throw problem(404, "not-found", "Watch not found");
  removeWatch(watch);
  return { status: 204 };
}

/**
 * `GET /me/stream`: the user's notification and watch events. With `Last-Event-ID` / `lastEventId`
 * every kept event after it is replayed first; a position not from this boot, past the head or
 * older than the kept feed gets one `user.reset` (id = the head) instead.
 */
function userStream(req, res, url, headerUser) {
  requireNotifications();
  const ticket = url.searchParams.get("ticket");
  let user = headerUser;
  if (ticket !== null) {
    const issued = tickets.get(ticket);
    tickets.delete(ticket);
    if (!issued || issued.until < Date.now()) throw problem(401, "unauthenticated", "Invalid stream ticket");
    user = issued.user;
  }
  if (!user) throw problem(401, "unauthenticated", "Sign in required");
  const resume = req.headers["last-event-id"] ?? url.searchParams.get("lastEventId");
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.write(": open\n\n");
  if (resume) {
    const seq = seqOf(resume);
    const feed = feedOf(user);
    if (seq === null || seq > userSeq || seq < feed.from) {
      res.write(userFrame(userSeq, "user.reset", { reason: seq === null || seq > userSeq ? "unknown-position" : "retention" }));
      console.log(`user reset ${user}`);
    } else {
      const missed = feed.events.filter((e) => e.seq > seq);
      for (const e of missed) res.write(e.frame);
      console.log(`user replay ${user} ${missed.length}`);
    }
  }
  let open = userStreams.get(user);
  if (!open) userStreams.set(user, (open = new Set()));
  open.add(res);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(ping);
    open.delete(res);
  });
  return { status: 200, streaming: true };
}

const FORMATS = {
  uri: /^[a-z][a-z0-9+.-]*:[^\s]+$/i,
  email: EMAIL,
  uuid: UUID,
  date: /^\d{4}-\d{2}-\d{2}$/,
  "date-time": DATE_TIME,
};

/** Why `value` fails the connector's `configSchema` (the spec 07-commands §10 subset): [pointer, detail], else null. */
function schemaProblem(schema, value, pointer = "") {
  const types = schema.type === undefined ? [] : [schema.type].flat();
  const typeOf = (v) =>
    v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v;
  if (types.length > 0) {
    const t = typeOf(value);
    if (!types.includes(t) && !(t === "integer" && types.includes("number"))) {
      return [pointer, `must be ${types.join(" or ")}`];
    }
  }
  if (schema.enum && !schema.enum.includes(value)) return [pointer, `must be one of ${schema.enum.join(", ")}`];
  if (typeof value === "string") {
    if (schema.minLength !== undefined && chars(value) < schema.minLength) return [pointer, `must be at least ${schema.minLength} characters`];
    if (schema.maxLength !== undefined && chars(value) > schema.maxLength) return [pointer, `must be at most ${schema.maxLength} characters`];
    if (schema.pattern && !new RegExp(schema.pattern, "u").test(value)) return [pointer, `must match ${schema.pattern}`];
    if (schema.format && FORMATS[schema.format] && !FORMATS[schema.format].test(value)) return [pointer, `must be a ${schema.format}`];
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) return [pointer, `must be ≥ ${schema.minimum}`];
    if (schema.maximum !== undefined && value > schema.maximum) return [pointer, `must be ≤ ${schema.maximum}`];
  }
  if (isObject(value)) {
    for (const key of schema.required ?? []) if (!(key in value)) return [`${pointer}/${key}`, "is required"];
    for (const [key, v] of Object.entries(value)) {
      const sub = schema.properties?.[key];
      if (!sub) {
        if (schema.additionalProperties === false) return [`${pointer}/${key}`, "is not allowed"];
        continue;
      }
      const bad = schemaProblem(sub, v, `${pointer}/${key}`);
      if (bad) return bad;
    }
  }
  return null;
}

/** The connector of `kind` for `target`, or a 400. */
function connectorFor(kind, target, connect) {
  const connector = CONNECTORS.find((c) => c.kind === kind);
  if (!connector) throw invalid("/kind", `unknown connector kind ${kind}`);
  if (!connector.targets.includes(target)) throw invalid("/kind", `${kind} has no ${target} target`);
  if (!connect.includes(connector.connect)) throw invalid("/kind", `${kind} connects by ${connector.connect}`);
  return connector;
}

/** Splits `config` into the listed part and the connector's secret fields. */
function splitConfig(connector, config) {
  const secrets = {};
  const shown = {};
  for (const [k, v] of Object.entries(config)) {
    if ((connector.secretFields ?? []).includes(k)) secrets[k] = v;
    else shown[k] = v;
  }
  return { config: shown, secrets };
}

/** Channels of `owner` (target user) or of workspace `wsId`. */
const channelsOf = (owner, wsId) =>
  [...channels.values()].filter((c) => (wsId ? c.workspaceId === wsId : c.owner === owner && c.target === "user"));

/** The channel `id` of `owner` / `wsId`, or 404. */
function channelOr404(owner, wsId, id) {
  const channel = channels.get(id);
  if (!channel || (wsId ? channel.workspaceId !== wsId : channel.owner !== owner || channel.target !== "user")) {
    throw problem(404, "not-found", "Channel not found");
  }
  return channel;
}

function createChannel(user, body, wsId) {
  requireNotifications();
  if (!isObject(body)) throw invalid("", "body must be an object");
  const extra = Object.keys(body).find((k) => !["kind", "title", "config"].includes(k));
  if (extra) throw invalid(`/${extra}`, `${extra} is not allowed`);
  if (typeof body.kind !== "string") throw invalid("/kind", "kind is required");
  if (body.title !== undefined && (typeof body.title !== "string" || chars(body.title) > 100)) {
    throw invalid("/title", "title must be at most 100 characters");
  }
  if (!isObject(body.config)) throw invalid("/config", "config must be an object");
  const connector = connectorFor(body.kind, wsId ? "workspace" : "user", ["form"]);
  const bad = connector.configSchema ? schemaProblem(connector.configSchema, body.config, "/config") : null;
  if (bad) throw invalid(...bad);
  const id = `ch${randomUUID().slice(0, 8)}`;
  const channel = {
    id,
    kind: connector.kind,
    title: body.title || connector.title,
    target: wsId ? "workspace" : "user",
    ...(wsId ? { workspaceId: wsId } : {}),
    ...splitConfig(connector, body.config),
    enabled: true,
    status: "active",
    createdAt: now(),
    owner: user,
  };
  channels.set(id, channel);
  return { status: 201, body: listedChannel(channel) };
}

function updateChannel(user, wsId, id, body) {
  requireNotifications();
  const channel = channelOr404(user, wsId, id);
  if (!isObject(body) || Object.keys(body).length === 0) throw invalid("", "patch must be a non-empty object");
  const extra = Object.keys(body).find((k) => !["title", "config", "enabled"].includes(k));
  if (extra) throw invalid(`/${extra}`, `${extra} is not allowed`);
  if (body.title !== undefined && (typeof body.title !== "string" || chars(body.title) > 100)) throw invalid("/title", "title must be at most 100 characters");
  if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw invalid("/enabled", "enabled must be a boolean");
  if (body.config !== undefined) {
    if (!isObject(body.config)) throw invalid("/config", "config must be an object");
    const connector = CONNECTORS.find((c) => c.kind === channel.kind);
    const merged = { ...channel.secrets, ...body.config };
    const bad = connector?.configSchema ? schemaProblem(connector.configSchema, merged, "/config") : null;
    if (bad) throw invalid(...bad);
    Object.assign(channel, splitConfig(connector ?? {}, merged));
  }
  if (body.title !== undefined) channel.title = body.title;
  if (body.enabled !== undefined) channel.enabled = body.enabled;
  return { status: 200, body: listedChannel(channel) };
}

function deleteChannel(user, wsId, id) {
  requireNotifications();
  channelOr404(user, wsId, id);
  channels.delete(id);
  return { status: 204 };
}

function testChannel(user, wsId, id) {
  requireNotifications();
  const channel = channelOr404(user, wsId, id);
  deliverTo(channel, { kind: "test", level: "info", text: "Test notification from ChloroFilOS" }, user, { test: true });
  return { status: 202 };
}

/** `POST …/connect/{kind}`: the fake's authorize page, which creates the channel and returns. */
function connectChannel(req, user, kind, body, wsId) {
  requireNotifications();
  if (!isObject(body) || typeof body.returnUrl !== "string" || !FORMATS.uri.test(body.returnUrl)) {
    throw invalid("/returnUrl", "returnUrl must be a URI");
  }
  if (body.title !== undefined && (typeof body.title !== "string" || chars(body.title) > 100)) throw invalid("/title", "title must be at most 100 characters");
  connectorFor(kind, wsId ? "workspace" : "user", ["oauth"]);
  const state = randomUUID();
  oauthStates.set(state, { user, kind, wsId, returnUrl: body.returnUrl, title: body.title });
  return {
    status: 200,
    body: { redirectUrl: `http://${req.headers.host}/_fake/oauth/authorize?state=${state}` },
  };
}

/** `GET /_fake/oauth/authorize?state=`: completes the flow and redirects back to the app. */
function authorize(url) {
  const pending = oauthStates.get(url.searchParams.get("state") ?? "");
  if (!pending) throw problem(400, "validation-failed", "Unknown OAuth state");
  oauthStates.delete(url.searchParams.get("state"));
  const connector = CONNECTORS.find((c) => c.kind === pending.kind);
  const id = `ch${randomUUID().slice(0, 8)}`;
  channels.set(id, {
    id,
    kind: pending.kind,
    title: pending.title || `${connector?.title ?? pending.kind} (fake-team)`,
    target: pending.wsId ? "workspace" : "user",
    ...(pending.wsId ? { workspaceId: pending.wsId } : {}),
    config: { team: "fake-team", channel: "#general" },
    secrets: { token: randomUUID() },
    enabled: true,
    status: "active",
    createdAt: now(),
    owner: pending.user,
  });
  console.log(`oauth connected ${pending.kind} ${id}`);
  return { status: 302, headers: { Location: pending.returnUrl } };
}

function getPreferences(user) {
  requireNotifications();
  return { status: 200, body: preferences.get(user) ?? DEFAULT_PREFERENCES };
}

function putPreferences(user, body) {
  requireNotifications();
  if (!isObject(body)) throw invalid("", "body must be an object");
  const extra = Object.keys(body).find((k) => !["matrix", "digest", "quietHours"].includes(k));
  if (extra) throw invalid(`/${extra}`, `${extra} is not allowed`);
  if (!isObject(body.matrix)) throw invalid("/matrix", "matrix must be an object");
  for (const [kind, row] of Object.entries(body.matrix)) {
    if (!isObject(row)) throw invalid(`/matrix/${kind}`, "must be an object");
    for (const [ch, state] of Object.entries(row)) {
      if (state !== "on" && state !== "off") throw invalid(`/matrix/${kind}/${ch}`, "must be on or off");
    }
  }
  if (!["instant", "hourly", "daily"].includes(body.digest)) throw invalid("/digest", "digest must be instant, hourly or daily");
  const q = body.quietHours;
  if (q !== undefined && (!isObject(q) || !HHMM.test(q.start ?? "") || !HHMM.test(q.end ?? "") || typeof q.tz !== "string" || !q.tz || chars(q.tz) > 64)) {
    throw invalid("/quietHours", "quietHours needs start and end (HH:MM) and tz (1 to 64 characters)");
  }
  const stored = { matrix: body.matrix, digest: body.digest, ...(q ? { quietHours: { start: q.start, end: q.end, tz: q.tz } } : {}) };
  preferences.set(user, stored);
  return { status: 200, body: stored };
}

function createPushSubscription(user, body) {
  requireNotifications();
  if (!isObject(body) || typeof body.endpoint !== "string" || chars(body.endpoint) > 2048 || !FORMATS.uri.test(body.endpoint)) {
    throw invalid("/endpoint", "endpoint must be a URI of at most 2048 characters");
  }
  if (!isObject(body.keys) || typeof body.keys.p256dh !== "string" || typeof body.keys.auth !== "string" || chars(body.keys.p256dh) > 256 || chars(body.keys.auth) > 256) {
    throw invalid("/keys", "keys needs p256dh and auth of at most 256 characters");
  }
  if (body.expirationTime !== undefined && body.expirationTime !== null && typeof body.expirationTime !== "number") {
    throw invalid("/expirationTime", "expirationTime must be a number or null");
  }
  let mine = pushSubscriptions.get(user);
  if (!mine) pushSubscriptions.set(user, (mine = new Map()));
  const id = mine.get(body.endpoint)?.id ?? `p${randomUUID().slice(0, 8)}`;
  mine.set(body.endpoint, { id, endpoint: body.endpoint, keys: body.keys, expirationTime: body.expirationTime ?? null });
  console.log(`push subscribed ${user}`);
  return { status: 201, body: { id } };
}

function deletePushSubscription(user, url) {
  requireNotifications();
  const endpoint = url.searchParams.get("endpoint");
  if (!endpoint || chars(endpoint) > 2048 || !FORMATS.uri.test(endpoint)) throw invalid("/endpoint", "endpoint must be a URI of at most 2048 characters");
  pushSubscriptions.get(user)?.delete(endpoint);
  return { status: 204 };
}

/** A workspace channel request: the root's `share` (owner) permission. */
function workspaceChannels(wsId, user) {
  const ws = workspaceOr404(wsId);
  need(ws, user, "root", "owner");
  return ws.id;
}

/* ------------------------------------------------------------------ assistant */

const MESSAGE_ROLES = ["user", "assistant", "tool"];
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The `AssistantTurnRequest` problem of `body` as `[pointer, detail]`, or null. */
function turnProblem(body) {
  if (!isObject(body)) return ["", "body must be an object"];
  const { messages, tools } = body;
  if (!Array.isArray(messages) || messages.length === 0) return ["/messages", "messages must be a non-empty array"];
  for (const [i, m] of messages.entries()) {
    if (!isObject(m) || !MESSAGE_ROLES.includes(m.role) || typeof m.content !== "string") {
      return [`/messages/${i}`, "a message needs role user, assistant or tool and string content"];
    }
  }
  if (!Array.isArray(tools)) return ["/tools", "tools must be an array"];
  if (tools.length > MAX_ASSISTANT_TOOLS) return ["/tools", `at most ${MAX_ASSISTANT_TOOLS} tools`];
  for (const [i, t] of tools.entries()) {
    if (!isObject(t) || !TOOL_NAME.test(t.name ?? "") || typeof t.description !== "string" || !isObject(t.inputSchema)) {
      return [`/tools/${i}`, "a tool needs a name matching ^[A-Za-z0-9_-]{1,64}$, a description and an inputSchema"];
    }
  }
  if (body.context !== undefined && !isObject(body.context)) return ["/context", "context must be an object"];
  return null;
}

const sse = (res, event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/**
 * `POST …/assistant/turns` (feature `assistant`): the stub. Streams the next scripted turn of
 * SEASON_ASSISTANT_SCRIPT (a JSON array of `{ text?, toolCalls?, outcome? }`, one per turn, shared
 * by all users). It never runs tools: tool calls go back to the client (docs/BACKEND.md §4.5).
 */
/**
 * Relays a checked turn to SEASON_ASSISTANT_UPSTREAM and streams its answer back unchanged: the
 * upstream speaks the same contract (AssistantEvent SSE, or a problem). Unreachable → 502.
 * Streams like the script path: the route answers `{ streaming: true }` and the relay writes `res`.
 */
function relayTurn(res, wsId, body) {
  void (async () => {
    try {
      const upstream = await fetch(
        `${ASSISTANT_UPSTREAM}/workspaces/${encodeURIComponent(wsId)}/assistant/turns`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
          body: JSON.stringify(body),
        },
      );
      console.log(`assistant turn relayed messages=${body.messages.length} status=${upstream.status}`);
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") ?? "text/event-stream",
        "Cache-Control": "no-cache",
      });
      if (upstream.body) for await (const chunk of upstream.body) res.write(chunk);
      res.end();
    } catch (error) {
      console.error(`assistant upstream: ${error.message}`);
      if (!res.headersSent) sendProblem(res, problem(502, "server-error", "The assistant model is not reachable"));
      else res.end();
    }
  })();
  return { status: 200, streaming: true };
}

function assistantTurn(res, wsId, body, user) {
  if (!ASSISTANT) throw notImplemented("Feature assistant");
  const ws = workspaceOr404(wsId);
  need(ws, user, "root", "viewer");
  const bad = turnProblem(body);
  if (bad) throw invalid(...bad);
  if (ASSISTANT_UPSTREAM) return relayTurn(res, wsId, body);
  const n = scriptAt++;
  const step = SCRIPT[n] ?? { text: "The script has no more turns." };
  const last = body.messages.at(-1).role;
  console.log(`assistant turn ${n + 1} messages=${body.messages.length} last=${last}`);
  if (typeof step.status === "number") {
    const slug = step.status === 429 ? "rate-limited" : "server-error";
    const title = step.title ?? (step.status === 429 ? "Assistant quota exceeded" : "Server error");
    const refused = problem(step.status, slug, title);
    if (step.status === 429) refused.headers = { "Retry-After": "30" };
    throw refused;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
  const runId = `run_${randomUUID().slice(0, 8)}`;
  void (async () => {
    sse(res, { type: "RUN_STARTED", runId });
    if (typeof step.error === "string") {
      sse(res, { type: "RUN_ERROR", runId, problem: { type: "about:blank", title: step.error, status: 502 } });
      res.end();
      return;
    }
    if (step.text) {
      const messageId = `msg_${n + 1}`;
      sse(res, { type: "TEXT_MESSAGE_START", messageId });
      for (const delta of step.text.split(/(?<=[.!?\n]\s)/)) {
        await tick();
        sse(res, { type: "TEXT_MESSAGE_CONTENT", messageId, delta });
      }
      sse(res, { type: "TEXT_MESSAGE_END", messageId });
    }
    const calls = step.toolCalls ?? [];
    for (const [i, call] of calls.entries()) {
      const toolCallId = `call_${n + 1}_${i + 1}`;
      const args = typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {});
      const half = Math.floor(args.length / 2);
      await tick();
      sse(res, { type: "TOOL_CALL_START", toolCallId, toolCallName: String(call.name).replaceAll(".", "__") });
      sse(res, { type: "TOOL_CALL_ARGS", toolCallId, delta: args.slice(0, half) });
      sse(res, { type: "TOOL_CALL_ARGS", toolCallId, delta: args.slice(half) });
      sse(res, { type: "TOOL_CALL_END", toolCallId });
    }
    const outcome = step.outcome ?? (calls.length > 0 ? "tool-calls" : "stop");
    sse(res, { type: "RUN_FINISHED", runId, outcome });
    res.end();
  })();
  return { status: 200, streaming: true };
}

/* ------------------------------------------------------------------ blobs (L5) */

/** Stored blobs: `<ws id>/<blob id>` → { mime, bytes }. */
/**
 * Blobs (L5): `<ws>/<id>` → `{ mime, size, bytes? }`. The bytes live on disk (src/persist.ts,
 * `SEASON_BLOB_DIR`); a new upload keeps them here only until its flush has written the file.
 */
const blobs = new Map();
/** The file a blob's bytes are in; src/persist.ts sets the directory. */
let blobPath = (key) => key;
export function setBlobPath(fn) {
  blobPath = fn;
}
const MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

/** Whether `user` may write somewhere in `ws` (L4: an editor or owner grant or link). */
function writesIn(ws, user) {
  if (!SHARE) return true;
  const editor = (role) => RANK[role] >= RANK.editor;
  if ([...ws.grants.values()].some((g) => names(g.principal, user) && editor(g.role))) return true;
  return [...(ws.redeemed.get(user) ?? [])].some((linkId) => {
    const link = ws.links.get(linkId);
    return !!link && linkLive(link) && editor(link.role);
  });
}

const blobOr404 = (ws, id) => {
  const blob = blobs.get(`${ws.id}/${id}`);
  if (!blob) throw problem(404, "not-found", "Blob not found");
  return blob;
};

/** `POST …/blobs`: stores `bytes` (the raw body) as a new blob. */
function uploadBlob(req, ws, bytes, user) {
  if (!writesIn(ws, user)) throw problem(403, "forbidden", "Not allowed", { detail: "No write role here" });
  if (req.headers["content-type"] === undefined) throw invalid("", "a body with a Content-Type is required");
  const type = String(req.headers["content-type"]).split(";")[0].trim().toLowerCase();
  const mime = MIME.test(type) && type.length <= 255 ? type : "application/octet-stream";
  const id = randomUUID();
  const key = `${ws.id}/${id}`;
  blobs.set(key, { mime, size: bytes?.length ?? 0, bytes: bytes ?? Buffer.alloc(0) });
  dirty.blobs.set(key, "put");
  const info = { id, mime, size: bytes?.length ?? 0 };
  return { status: 201, body: info, headers: { Location: `/workspaces/${ws.id}/blobs/${id}` } };
}

/** `GET …/blobs/{id}`: the bytes, or 304 when `If-None-Match` names its ETag. */
function getBlob(req, ws, id, user) {
  if (!hasAccess(ws, user)) throw problem(404, "not-found", "Blob not found");
  const blob = blobOr404(ws, id);
  const tag = quoted(id);
  const headers = { ETag: tag, "Cache-Control": "private, max-age=31536000, immutable" };
  const match = req.headers["if-none-match"];
  if (match !== undefined && match.split(",").some((t) => t.trim() === tag || t.trim() === "*")) {
    return { status: 304, headers };
  }
  const typed = { ...headers, "Content-Type": blob.mime, "Content-Length": String(blob.size) };
  return blob.bytes
    ? { status: 200, raw: blob.bytes, headers: typed }
    : { status: 200, rawFile: blobPath(`${ws.id}/${id}`), headers: typed };
}

/** `DELETE …/blobs/{id}`. */
function deleteBlob(ws, id, user) {
  if (!writesIn(ws, user)) throw problem(403, "forbidden", "Not allowed", { detail: "No write role here" });
  blobOr404(ws, id);
  blobs.delete(`${ws.id}/${id}`);
  dirty.blobs.set(`${ws.id}/${id}`, "delete");
  return { status: 204 };
}

/* ------------------------------------------------------------------ routing */

const ROUTES = [
  ["GET", /^\/capabilities$/, () => ({ status: 200, body: capabilities() })],
  ["GET", /^\/workspaces\/([^/]+)\/document$/, (c) => getDocument(c.req, c.m[1], c.user)],
  ["PUT", /^\/workspaces\/([^/]+)\/document$/, (c) => putDocument(c.req, c.m[1], c.body, c.user)],
  ["POST", /^\/workspaces\/([^/]+)\/import$/, (c) => importWorkspace(c.req, c.m[1], c.body, c.user)],
  ["GET", /^\/workspaces\/([^/]+)\/export$/, (c) => exportWorkspace(c.m[1], c.user)],
  ["GET", /^\/jobs\/([^/]+)$/, (c) => getJob(c.m[1], c.user)],
  ["GET", /^\/workspaces$/, (c) => {
    requireLevel("L1", "listWorkspaces");
    const limit = c.url.searchParams.get("limit");
    if (limit !== null && !/^[1-9]\d*$/.test(limit)) throw invalid("/limit", "limit must be an integer ≥ 1");
    const items = [...workspaces.values()]
      .filter((ws) => ws.records.has("root") && hasAccess(ws, c.user))
      .map(workspaceInfo);
    return { status: 200, body: { items, next: null } };
  }],
  ["POST", /^\/workspaces$/, (c) => (requireLevel("L1", "createWorkspace"), createWorkspace(c.body, c.user))],
  ["GET", /^\/workspaces\/([^/]+)$/, (c) => {
    requireLevel("L1", "getWorkspace");
    const ws = workspaceOr404(c.m[1]);
    if (!hasAccess(ws, c.user)) throw problem(404, "not-found", "Workspace not found");
    const role = SHARE ? { role: roleOf(ws, c.user, "root") ?? undefined } : {};
    return { status: 200, body: { ...workspaceInfo(ws), ...role }, headers: { ETag: quoted(ws.docRev) } };
  }],
  ["DELETE", /^\/workspaces\/([^/]+)$/, (c) => deleteWorkspace(c.req, c.m[1], c.user)],
  ["POST", /^\/workspaces\/([^/]+)\/cards$/, (c) => (requireLevel("L1", "createCard"), createCard(workspaceOr404(c.m[1]), c.body, c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/cards\/([^/]+)$/, (c) => (requireLevel("L1", "getCard"), getCard(workspaceOr404(c.m[1]), c.m[2], c.url, c.user))],
  ["PATCH", /^\/workspaces\/([^/]+)\/cards\/([^/]+)$/, (c) => (requireLevel("L1", "patchCard"), patchCard(c.req, workspaceOr404(c.m[1]), c.m[2], c.body, c.user))],
  ["DELETE", /^\/workspaces\/([^/]+)\/cards\/([^/]+)$/, (c) => (requireLevel("L1", "deleteCard"), deleteCard(c.req, workspaceOr404(c.m[1]), c.m[2], c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/history$/, (c) => (requireLevel("L1", "getHistory"), cardHistory(workspaceOr404(c.m[1]), c.m[2], c.url, c.user))],
  ["POST", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/move$/, (c) => (requireLevel("L1", "moveCard"), moveCard(c.req, workspaceOr404(c.m[1]), c.m[2], c.body, c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/schemas$/, (c) => {
    requireLevel("L1", "getSchemas");
    const ws = workspaceOr404(c.m[1]);
    return { status: 200, body: ws.schemas.info, headers: { ETag: quoted(ws.schemas.rev) } };
  }],
  ["PUT", /^\/workspaces\/([^/]+)\/schemas$/, (c) => (requireLevel("L1", "putSchemas"), putSchemas(c.req, workspaceOr404(c.m[1]), c.body, c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/sync\/pull$/, (c) => (requireLevel("L2", "syncPull"), pull(workspaceOr404(c.m[1]), c.url, c.user))],
  ["POST", /^\/workspaces\/([^/]+)\/sync\/push$/, (c) => (requireLevel("L2", "syncPush"), push(workspaceOr404(c.m[1]), c.body, c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/sync\/stream$/, (c) => (requireLevel("L3", "syncStream"), stream(c.req, c.res, workspaceOr404(c.m[1]), c.url, c.user))],
  ["POST", /^\/workspaces\/([^/]+)\/sync\/stream-ticket$/, (c) => (requireLevel("L3", "createStreamTicket"), workspaceOr404(c.m[1]), streamTicket(c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/permissions$/, (c) => (requireLevel("L4", "getEffectivePermissions"), permissions(workspaceOr404(c.m[1]), c.user, c.m[2]))],
  ["GET", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/grants$/, (c) => (requireLevel("L4", "listGrants"), listGrants(workspaceOr404(c.m[1]), c.user, c.m[2]))],
  ["POST", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/grants$/, (c) => (requireLevel("L4", "createGrant"), createGrant(workspaceOr404(c.m[1]), c.user, c.m[2], c.body))],
  ["DELETE", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/grants\/([^/]+)$/, (c) => (requireLevel("L4", "deleteGrant"), deleteGrant(workspaceOr404(c.m[1]), c.user, c.m[2], decodeURIComponent(c.m[3])))],
  ["GET", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/links$/, (c) => (requireLevel("L4", "listLinkTokens"), listLinks(workspaceOr404(c.m[1]), c.user, c.m[2]))],
  ["POST", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/links$/, (c) => (requireLevel("L4", "createLinkToken"), createLink(workspaceOr404(c.m[1]), c.user, c.m[2], c.body))],
  ["DELETE", /^\/workspaces\/([^/]+)\/cards\/([^/]+)\/links\/([^/]+)$/, (c) => (requireLevel("L4", "revokeLinkToken"), revokeLink(workspaceOr404(c.m[1]), c.user, c.m[2], decodeURIComponent(c.m[3])))],
  ["POST", /^\/links\/([^/]+)$/, (c) => redeemLink(c.user, decodeURIComponent(c.m[1]))],
  ["POST", /^\/workspaces\/([^/]+)\/blobs$/, (c) => (requireLevel("L5", "uploadBlob"), uploadBlob(c.req, workspaceOr404(c.m[1]), c.body, c.user))],
  ["GET", /^\/workspaces\/([^/]+)\/blobs\/([^/]+)$/, (c) => (requireLevel("L5", "getBlob"), getBlob(c.req, workspaceOr404(c.m[1]), decodeURIComponent(c.m[2]), c.user))],
  ["DELETE", /^\/workspaces\/([^/]+)\/blobs\/([^/]+)$/, (c) => (requireLevel("L5", "deleteBlob"), deleteBlob(workspaceOr404(c.m[1]), decodeURIComponent(c.m[2]), c.user))],
  ["POST", /^\/workspaces\/([^/]+)\/assistant\/turns$/, (c) => assistantTurn(c.res, c.m[1], c.body, c.user)],
  ["GET", /^\/me$/, (c) => getMe(c.user)],
  ["GET", /^\/workspaces\/([^/]+)\/people$/, (c) => listPeople(workspaceOr404(c.m[1]), c.user, c.url)],
  ["GET", /^\/workspaces\/([^/]+)\/activity$/, (c) => (requireLevel("L1", "listActivity"), listActivity(workspaceOr404(c.m[1]), c.user, c.url))],
  ["GET", /^\/me\/notifications$/, (c) => listNotifications(c.user, c.url)],
  ["POST", /^\/me\/notifications\/read$/, (c) => markRead(c.user, c.body)],
  ["DELETE", /^\/me\/notifications\/(?!read$)([^/]+)$/, (c) => deleteNotification(c.user, decodeURIComponent(c.m[1]))],
  ["GET", /^\/me\/watches$/, (c) => listWatches(c.user, c.url)],
  ["POST", /^\/me\/watches$/, (c) => putWatch(c.user, c.body)],
  ["DELETE", /^\/me\/watches\/([^/]+)$/, (c) => deleteWatch(c.user, decodeURIComponent(c.m[1]))],
  ["POST", /^\/workspaces\/([^/]+)\/notifications$/, (c) => createNotification(workspaceOr404(c.m[1]), c.user, c.body)],
  ["GET", /^\/workspaces\/([^/]+)\/notifications\/scheduled$/, (c) => listScheduled(workspaceOr404(c.m[1]), c.user, c.url)],
  ["DELETE", /^\/workspaces\/([^/]+)\/notifications\/scheduled\/([^/]+)$/, (c) => cancelScheduled(workspaceOr404(c.m[1]), c.user, decodeURIComponent(c.m[2]), c.url)],
  ["GET", /^\/me\/stream$/, (c) => userStream(c.req, c.res, c.url, c.user)],
  ["POST", /^\/me\/stream-ticket$/, (c) => (requireNotifications(), streamTicket(c.user))],
  ["POST", /^\/me\/notification-channels\/connect\/([^/]+)$/, (c) => connectChannel(c.req, c.user, decodeURIComponent(c.m[1]), c.body)],
  ["GET", /^\/me\/notification-channels$/, (c) => (requireNotifications(), { status: 200, body: { items: channelsOf(c.user).map(listedChannel) } })],
  ["POST", /^\/me\/notification-channels$/, (c) => createChannel(c.user, c.body)],
  ["PATCH", /^\/me\/notification-channels\/([^/]+)$/, (c) => updateChannel(c.user, undefined, decodeURIComponent(c.m[1]), c.body)],
  ["DELETE", /^\/me\/notification-channels\/([^/]+)$/, (c) => deleteChannel(c.user, undefined, decodeURIComponent(c.m[1]))],
  ["POST", /^\/me\/notification-channels\/([^/]+)\/test$/, (c) => testChannel(c.user, undefined, decodeURIComponent(c.m[1]))],
  ["POST", /^\/workspaces\/([^/]+)\/notification-channels\/connect\/([^/]+)$/, (c) => (requireNotifications(), connectChannel(c.req, c.user, decodeURIComponent(c.m[2]), c.body, workspaceChannels(c.m[1], c.user)))],
  ["GET", /^\/workspaces\/([^/]+)\/notification-channels$/, (c) => (requireNotifications(), { status: 200, body: { items: channelsOf(c.user, workspaceChannels(c.m[1], c.user)).map(listedChannel) } })],
  ["POST", /^\/workspaces\/([^/]+)\/notification-channels$/, (c) => (requireNotifications(), createChannel(c.user, c.body, workspaceChannels(c.m[1], c.user)))],
  ["PATCH", /^\/workspaces\/([^/]+)\/notification-channels\/([^/]+)$/, (c) => (requireNotifications(), updateChannel(c.user, workspaceChannels(c.m[1], c.user), decodeURIComponent(c.m[2]), c.body))],
  ["DELETE", /^\/workspaces\/([^/]+)\/notification-channels\/([^/]+)$/, (c) => (requireNotifications(), deleteChannel(c.user, workspaceChannels(c.m[1], c.user), decodeURIComponent(c.m[2])))],
  ["POST", /^\/workspaces\/([^/]+)\/notification-channels\/([^/]+)\/test$/, (c) => (requireNotifications(), testChannel(c.user, workspaceChannels(c.m[1], c.user), decodeURIComponent(c.m[2])))],
  ["GET", /^\/me\/notification-preferences$/, (c) => getPreferences(c.user)],
  ["PUT", /^\/me\/notification-preferences$/, (c) => putPreferences(c.user, c.body)],
  ["POST", /^\/me\/push-subscriptions$/, (c) => createPushSubscription(c.user, c.body)],
  ["DELETE", /^\/me\/push-subscriptions$/, (c) => deletePushSubscription(c.user, c.url)],
];

/** Paths of operations the fake serves only at a level or with a feature it was not given. */
const NOT_IMPLEMENTED = [
  /^\/me(\/|$)/,
  /^\/workspaces\/[^/]+\/(activity|people|notifications|notification-channels)/,
  /^\/workspaces\/[^/]+\/sync\//,
  /^\/workspaces\/[^/]+\/(export|import|assistant)/,
  /^\/jobs\//,
];

/**
 * The request line and headers may hold 64 KiB: a query parameter at its contract `maxLength` of
 * 4-byte characters, percent-encoded, passes Node's 16 KiB default (the 2048-character push
 * `endpoint` is about 24 KiB).
 */
const MAX_HEADER_BYTES = 64 * 1024;

/**
 * Serves one request (src/main.ts resolves `req.seasonUser` first). A write's changes are flushed
 * to the database before the response is sent; a failed flush answers 500 and ends the process,
 * so the service restarts from the database instead of serving state it could not save.
 */
export async function handle(req, res) {
  const url = new URL(req.url ?? "/", "http://season");
  const origin = req.headers.origin;
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  // Only allowed origins may read answers with the user's cookie (SEASON_ALLOWED_ORIGINS).
  if (!origin) res.setHeader("Access-Control-Allow-Origin", "*");
  else if (allowOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
  }
  res.setHeader("Vary", "Origin");
  const logged = url.pathname.replace(/^\/links\/[^/]+/, "/links/<token>");
  const query = url.search.replace(/([?&]ticket=)[^&]+/, "$1<ticket>");
  const done = (status) => console.log(`${req.method} ${logged}${query} ${status}`);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  try {
    const route = ROUTES.find(([method, re]) => method === req.method && re.test(url.pathname));
    if (!route) {
      const allowed = ROUTES.filter(([, re]) => re.test(url.pathname)).map(([method]) => method);
      if (allowed.length > 0) {
        res.setHeader("Allow", allowed.join(", "));
        throw problem(405, "method-not-allowed", "Method not allowed");
      }
      if (NOT_IMPLEMENTED.some((re) => re.test(url.pathname))) throw notImplemented(url.pathname);
      throw problem(404, "not-found", "Not found");
    }
    const user = userOf(req);
    const streamed = url.pathname.endsWith("/sync/stream") || url.pathname === "/me/stream";
    const open = url.pathname === "/capabilities";
    if (BEARER && !user && !open && !streamed) {
      throw problem(401, "unauthenticated", "Sign in required");
    }
    if (user) knownUsers.add(user);
    const repeated = [...url.searchParams.keys()].find(
      (k, i, keys) => keys.indexOf(k) !== i,
    );
    if (repeated) throw invalid(`/${repeated}`, `${repeated} must be given once`);
    const upload = req.method === "POST" && /^\/workspaces\/[^/]+\/blobs$/.test(url.pathname);
    const body = upload
      ? await readRaw(req)
      : ["POST", "PUT", "PATCH"].includes(req.method)
        ? await readBody(req)
        : undefined;
    if (req.method !== "GET") {
      dirty.notifications = true;
      const wsId = /^\/workspaces\/([^/]+)/.exec(url.pathname)?.[1];
      if (wsId && workspaces.has(wsId)) markWorkspace(wsId);
    }
    writer = user;
    let result;
    try {
      result = route[2]({ req, res, url, body, user, m: url.pathname.match(route[1]) });
    } finally {
      writer = null;
    }
    if (result.streaming) {
      done(200);
      return;
    }
    if (NOTIFICATIONS && req.method !== "GET" && result.status < 400) watchAccessChanged();
    await flushOrExit();
    if (result.rawFile !== undefined) {
      const file = createReadStream(result.rawFile);
      file.once("open", () => {
        res.writeHead(result.status, result.headers);
        file.pipe(res);
      });
      file.once("error", (error) => {
        console.error("blob read", error);
        if (!res.headersSent) sendProblem(res, problem(500, "server-error", "Server error"));
        else res.destroy();
      });
    } else if (result.raw !== undefined) {
      res.writeHead(result.status, result.headers);
      res.end(result.raw);
    } else {
      send(res, result.status, result.status === 304 ? undefined : result.body, result.headers);
    }
    done(result.status);
  } catch (error) {
    if (!(error instanceof Problem)) {
      console.error(error);
      sendProblem(res, problem(500, "server-error", "Server error"));
      done(500);
      return;
    }
    // A refused write may still have changed state before it threw (e.g. a partial push).
    await flushOrExit();
    sendProblem(res, error);
    done(error.status);
  }
}

async function flushOrExit() {
  try {
    await flush();
  } catch (error) {
    console.error("flush failed; exiting so the service restarts from the database", error);
    process.exit(1);
  }
}

/* ------------------------------------------------------------------ persistence (src/persist.ts) */

/** The workspace `id` in memory, else undefined. */
export const workspaceById = (id) => workspaces.get(id);

/** Global counters and the revoked link tokens: one row in `server_state`. */
export function serverState() {
  return {
    counter,
    activitySeq,
    notificationSeq,
    userSeq,
    watchSeq,
    revokedTokens: [...revokedTokens],
  };
}

/** A workspace's state besides its cards, versions and activity: one row in `workspaces`. */
export function workspaceMeta(ws) {
  return {
    docRev: ws.docRev,
    ui: ws.ui ?? null,
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
    schemas: ws.schemas,
    seq: ws.seq,
    grants: [...ws.grants.values()],
    // A link's `createdBy` is non-enumerable (kept out of answers), so it is saved explicitly.
    links: [...ws.links.values()].map((l) => ({ ...l, ...(l.createdBy ? { createdBy: l.createdBy } : {}) })),
    redeemed: Object.fromEntries([...ws.redeemed].map(([user, ids]) => [user, [...ids]])),
    scheduled: [...ws.scheduled.values()].map(({ timer: _timer, ...p }) => p),
  };
}

/** Card `id` of `ws` as a `cards` row: the record (a tombstone too), its change seq and last parent. */
export function cardRow(ws, id) {
  return { record: ws.records.get(id), seq: ws.seqs.get(id) ?? 0, parentId: ws.parents.get(id) ?? null };
}

/** The push mutation `id` remembered for replay, else undefined. */
export const mutationById = (id) => mutations.get(id);

/** Restores the counters and revoked tokens (boot, before any request). */
export function restoreServerState(state) {
  counter = state.counter ?? 0;
  activitySeq = state.activitySeq ?? 0;
  notificationSeq = state.notificationSeq ?? 0;
  userSeq = state.userSeq ?? 0;
  watchSeq = state.watchSeq ?? 0;
  for (const t of state.revokedTokens ?? []) revokedTokens.add(t);
}

/**
 * Restores one workspace (boot): its meta, card rows (`{ record, seq, parentId }`), versions and
 * activity, both oldest first. Re-arms its pending scheduled notifications. Nothing is marked dirty.
 */
export function restoreWorkspace(id, meta, cards, versions, activity) {
  const ws = newWorkspace(id);
  ws.docRev = meta.docRev;
  ws.ui = meta.ui === null ? undefined : meta.ui;
  ws.createdAt = meta.createdAt;
  ws.updatedAt = meta.updatedAt;
  ws.schemas = meta.schemas;
  ws.seq = meta.seq;
  for (const g of meta.grants ?? []) ws.grants.set(g.id, g);
  for (const { createdBy, ...l } of meta.links ?? []) {
    if (createdBy) Object.defineProperty(l, "createdBy", { value: createdBy, enumerable: false });
    ws.links.set(l.id, l);
    linkTokens.set(l.token, { wsId: id, linkId: l.id });
  }
  for (const [user, ids] of Object.entries(meta.redeemed ?? {})) ws.redeemed.set(user, new Set(ids));
  for (const c of cards) {
    ws.records.set(c.record.id, c.record);
    ws.seqs.set(c.record.id, c.seq);
    if (c.parentId !== undefined) ws.parents.set(c.record.id, c.parentId);
  }
  ws.versions.push(...versions);
  ws.activity.push(...activity);
  for (const pending of meta.scheduled ?? []) {
    ws.scheduled.set(pending.id, pending);
    arm(ws, pending);
  }
  dirty.workspaces.delete(id);
  return ws;
}

/** Restores a remembered push mutation (boot). */
export function restoreMutation(id, value) {
  mutations.set(id, value);
}

/** Forgets push mutations older than the replay window (`mutationIdRetentionSeconds`). */
export function forgetMutations(ids) {
  for (const id of ids) mutations.delete(id);
}

/* ------------------------------------------------------------------ accounts (src/auth.ts) */

/** Which browser origins may call with credentials; src/main.ts sets it from SEASON_ALLOWED_ORIGINS. */
let allowOrigin = (_origin) => false;
export function setOriginPolicy(fn) {
  allowOrigin = fn;
}

/**
 * A new user's first workspace (docs/BACKEND.md §4.2): root only, an owner grant for `user` on it.
 * The client seeds it (seedIfEmpty). Returns its id.
 */
export function provisionWorkspace(user, title) {
  const id = randomUUID();
  writer = user;
  try {
    createWorkspace({ id, title }, user);
  } finally {
    writer = null;
  }
  return id;
}

/** Whether `user` reaches any workspace (a grant or a redeemed link). */
export function hasAnyWorkspace(user) {
  return [...workspaces.values()].some((ws) => ws.records.has("root") && hasAccess(ws, user));
}

/** The blob `key` (`<ws>/<id>`), else undefined (src/persist.ts). */
export const blobByKey = (key) => blobs.get(key);
/** Drops a flushed blob's bytes from memory; reads now stream from its file. */
export function blobSaved(key) {
  const b = blobs.get(key);
  if (b) delete b.bytes;
}
/** Restores a blob's metadata (boot); its bytes stay on disk. */
export function restoreBlob(key, mime, size) {
  blobs.set(key, { mime, size });
}

/* ------------------------------------------------------------------ notification state (src/persist.ts) */

/** Every user's inbox (one row each) and the rest of the notification state (one row). */
export function notificationState() {
  return {
    inboxes: Object.fromEntries(inboxes),
    rest: {
      channels: [...channels.values()],
      preferences: Object.fromEntries(preferences),
      pushSubscriptions: Object.fromEntries([...pushSubscriptions].map(([u, subs]) => [u, [...subs.values()]])),
      watches: [...watches.values()],
      held,
    },
  };
}

/** Restores the notification state (boot) and re-arms the held deliveries. */
export function restoreNotificationState(inboxRows, rest) {
  for (const [user, list] of inboxRows) inboxes.set(user, list);
  for (const c of rest?.channels ?? []) channels.set(c.id, c);
  for (const [u, prefs] of Object.entries(rest?.preferences ?? {})) preferences.set(u, prefs);
  for (const [u, subs] of Object.entries(rest?.pushSubscriptions ?? {})) {
    pushSubscriptions.set(u, new Map(subs.map((sub) => [sub.endpoint, sub])));
  }
  for (const w of rest?.watches ?? []) watches.set(w.id, w);
  held.push(...(rest?.held ?? []));
  armHeld();
  dirty.notifications = false;
}
