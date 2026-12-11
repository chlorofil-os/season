/**
 * Write-through persistence (docs/BACKEND.md §3): the engine keeps every workspace in memory and
 * marks what each write changed (`dirty`); `flush` writes that to PostgreSQL in one transaction
 * before the engine answers. Boot loads everything back (`load`).
 *
 * One server process owns the database (single node). Flushes run one at a time, in order.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type pg from "pg";
import {
  blobByKey,
  blobSaved,
  cardRow,
  dirty,
  forgetMutations,
  mutationById,
  notificationState,
  restoreBlob,
  restoreMutation,
  restoreNotificationState,
  restoreServerState,
  restoreWorkspace,
  serverState,
  setBlobPath,
  setFlush,
  workspaceById,
  workspaceMeta,
} from "./engine.mjs";

/** How long a push mutation id is remembered for replay (`limits.mutationIdRetentionSeconds`). */
const MUTATION_RETENTION_SECONDS = 86400;
/** Versions kept per workspace (the engine's `MAX_VERSIONS`). */
const MAX_VERSIONS = 10000;
/** Where blob bytes live: `<dir>/<workspace id>/<blob id>`. */
const BLOB_DIR = resolve(process.env.SEASON_BLOB_DIR ?? "data/blobs");
const SAFE_KEY = /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/i;
const blobFile = (key: string) => {
  if (!SAFE_KEY.test(key)) throw new Error(`bad blob key ${key}`);
  return join(BLOB_DIR, key);
};

export const SCHEMA = `
create table if not exists server_state (
  id int primary key default 1 check (id = 1),
  state jsonb not null
);
create table if not exists workspaces (
  id text primary key,
  meta jsonb not null,
  saved_at timestamptz not null default now()
);
create table if not exists cards (
  workspace_id text not null references workspaces(id) on delete cascade,
  id text not null,
  seq bigint not null,
  parent_id text,
  record jsonb not null,
  primary key (workspace_id, id)
);
create index if not exists cards_by_seq on cards (workspace_id, seq);
create table if not exists card_versions (
  workspace_id text not null references workspaces(id) on delete cascade,
  n bigserial,
  version jsonb not null,
  primary key (workspace_id, n)
);
create table if not exists activity (
  workspace_id text not null references workspaces(id) on delete cascade,
  n bigserial,
  entry jsonb not null,
  primary key (workspace_id, n)
);
create table if not exists blobs (
  workspace_id text not null references workspaces(id) on delete cascade,
  id text not null,
  mime text not null,
  size bigint not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, id)
);
create table if not exists user_inboxes (
  user_id text primary key,
  inbox jsonb not null
);
create table if not exists notification_state (
  id int primary key default 1 check (id = 1),
  state jsonb not null
);
create table if not exists push_mutations (
  id text primary key,
  value jsonb not null,
  created_at timestamptz not null default now()
);
`;

/** Versions and activity entries already in the database (objects the engine holds). */
const saved = new WeakSet<object>();
/** The notification state as last saved (JSON), to write only what changed. */
const savedInboxes = new Map<string, string>();
let savedNotificationRest = "";

export async function migrate(pool: pg.Pool): Promise<void> {
  await pool.query(SCHEMA);
}

/** Loads the whole state into the engine (boot, before serving) and installs `flush`. */
export async function load(pool: pg.Pool): Promise<{ workspaces: number; cards: number }> {
  const server = await pool.query<{ state: Record<string, unknown> }>("select state from server_state");
  if (server.rows[0]) restoreServerState(server.rows[0].state);

  const wsRows = await pool.query<{ id: string; meta: Record<string, unknown> }>(
    "select id, meta from workspaces",
  );
  let cardCount = 0;
  for (const { id, meta } of wsRows.rows) {
    const cards = await pool.query<{ record: Record<string, unknown>; seq: string; parent_id: string | null }>(
      "select record, seq, parent_id from cards where workspace_id = $1",
      [id],
    );
    const versions = await pool.query<{ version: object }>(
      "select version from card_versions where workspace_id = $1 order by n",
      [id],
    );
    const activity = await pool.query<{ entry: object }>(
      "select entry from activity where workspace_id = $1 order by n",
      [id],
    );
    for (const v of versions.rows) saved.add(v.version);
    for (const a of activity.rows) saved.add(a.entry);
    restoreWorkspace(
      id,
      meta,
      cards.rows.map((c) => ({ record: c.record, seq: Number(c.seq), parentId: c.parent_id })),
      versions.rows.map((v) => v.version),
      activity.rows.map((a) => a.entry),
    );
    cardCount += cards.rows.length;
  }

  await pool.query(
    `delete from push_mutations where created_at < now() - make_interval(secs => $1)`,
    [MUTATION_RETENTION_SECONDS],
  );
  const mutations = await pool.query<{ id: string; value: unknown }>("select id, value from push_mutations");
  for (const m of mutations.rows) restoreMutation(m.id, m.value);

  const inboxRows = await pool.query<{ user_id: string; inbox: unknown[] }>("select user_id, inbox from user_inboxes");
  const rest = await pool.query<{ state: Record<string, unknown> }>("select state from notification_state");
  restoreNotificationState(
    inboxRows.rows.map((r) => [r.user_id, r.inbox]),
    rest.rows[0]?.state,
  );
  for (const r of inboxRows.rows) savedInboxes.set(r.user_id, JSON.stringify(r.inbox));
  savedNotificationRest = rest.rows[0] ? JSON.stringify(rest.rows[0].state) : "";

  setBlobPath(blobFile);
  const blobRows = await pool.query<{ workspace_id: string; id: string; mime: string; size: string }>(
    "select workspace_id, id, mime, size from blobs",
  );
  for (const b of blobRows.rows) restoreBlob(`${b.workspace_id}/${b.id}`, b.mime, Number(b.size));

  setFlush(() => flush(pool));
  return { workspaces: wsRows.rows.length, cards: cardCount };
}

let chain: Promise<void> = Promise.resolve();

/** Writes everything `dirty` names, after any flush still running. */
export function flush(pool: pg.Pool): Promise<void> {
  const run = chain.then(() => flushNow(pool));
  chain = run.catch(() => {});
  return run;
}

async function flushNow(pool: pg.Pool): Promise<void> {
  if (
    dirty.cards.size === 0 &&
    dirty.workspaces.size === 0 &&
    dirty.deleted.size === 0 &&
    dirty.mutations.size === 0 &&
    dirty.blobs.size === 0 &&
    !dirty.notifications
  ) {
    return;
  }
  // Snapshot synchronously: later writes mark `dirty` again and go in the next flush.
  const deleted = [...dirty.deleted];
  const wsIds = [...dirty.workspaces].filter((id) => workspaceById(id));
  const cards = new Map(dirty.cards);
  const mutationIds = [...dirty.mutations];
  const blobOps = [...dirty.blobs];
  dirty.blobs.clear();
  const notifications = dirty.notifications ? notificationState() : undefined;
  dirty.notifications = false;
  const inboxWrites: { user: string; json: string }[] = [];
  let restWrite: string | undefined;
  if (notifications) {
    for (const [user, list] of Object.entries(notifications.inboxes)) {
      const json = JSON.stringify(list);
      if (savedInboxes.get(user) !== json) inboxWrites.push({ user, json });
    }
    const json = JSON.stringify(notifications.rest);
    if (json !== savedNotificationRest) restWrite = json;
  }
  dirty.deleted.clear();
  dirty.workspaces.clear();
  dirty.cards.clear();
  dirty.mutations.clear();

  const metas = wsIds.map((id) => ({ id, meta: JSON.stringify(workspaceMeta(workspaceById(id))) }));
  const cardBatches = [...cards]
    .filter(([wsId]) => workspaceById(wsId))
    .map(([wsId, ids]) => {
      const ws = workspaceById(wsId);
      const rows = [...ids].map((id) => cardRow(ws, id));
      return {
        wsId,
        ids: rows.map((r) => r.record.id as string),
        seqs: rows.map((r) => r.seq),
        parents: rows.map((r) => r.parentId),
        records: rows.map((r) => JSON.stringify(r.record)),
      };
    });
  const appended = wsIds.map((id) => {
    const ws = workspaceById(id);
    const versions = unsaved(ws.versions as object[]);
    const activity = unsaved(ws.activity as object[]);
    return {
      id,
      versions: versions.map((v) => JSON.stringify(v)),
      activity: activity.map((a) => JSON.stringify(a)),
      prune: (ws.versions as object[]).length >= MAX_VERSIONS,
    };
  });
  const mutationRows = mutationIds
    .map((id) => ({ id, value: mutationById(id) }))
    .filter((m) => m.value !== undefined)
    .map((m) => ({ id: m.id, value: JSON.stringify(m.value) }));
  const state = JSON.stringify(serverState());
  // Blob bytes go to disk before the transaction, so a committed row always has its file.
  const blobPuts = blobOps.filter(([, op]) => op === "put").map(([key]) => ({ key, blob: blobByKey(key) }));
  for (const { key, blob } of blobPuts) {
    if (!blob?.bytes) continue;
    await mkdir(dirname(blobFile(key)), { recursive: true });
    await writeFile(blobFile(key), blob.bytes);
  }
  const blobDeletes = blobOps.filter(([, op]) => op === "delete").map(([key]) => key);

  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const id of deleted) await client.query("delete from workspaces where id = $1", [id]);
    for (const { id, meta } of metas) {
      await client.query(
        `insert into workspaces (id, meta) values ($1, $2::jsonb)
         on conflict (id) do update set meta = excluded.meta, saved_at = now()`,
        [id, meta],
      );
    }
    for (const b of cardBatches) {
      await client.query(
        `insert into cards (workspace_id, id, seq, parent_id, record)
         select $1, * from unnest($2::text[], $3::bigint[], $4::text[], $5::jsonb[])
         on conflict (workspace_id, id) do update
           set seq = excluded.seq, parent_id = excluded.parent_id, record = excluded.record`,
        [b.wsId, b.ids, b.seqs, b.parents, b.records],
      );
    }
    for (const a of appended) {
      if (a.versions.length > 0) {
        await client.query(
          "insert into card_versions (workspace_id, version) select $1, unnest($2::jsonb[])",
          [a.id, a.versions],
        );
      }
      if (a.prune) {
        await client.query(
          `delete from card_versions where workspace_id = $1 and n < (
             select min(n) from (select n from card_versions where workspace_id = $1 order by n desc limit $2) newest)`,
          [a.id, MAX_VERSIONS],
        );
      }
      if (a.activity.length > 0) {
        await client.query(
          "insert into activity (workspace_id, entry) select $1, unnest($2::jsonb[])",
          [a.id, a.activity],
        );
      }
    }
    for (const { key, blob } of blobPuts) {
      if (!blob) continue;
      const [wsId, id] = key.split("/");
      await client.query(
        "insert into blobs (workspace_id, id, mime, size) values ($1, $2, $3, $4) on conflict do nothing",
        [wsId, id, blob.mime, blob.size],
      );
    }
    for (const key of blobDeletes) {
      const [wsId, id] = key.split("/");
      await client.query("delete from blobs where workspace_id = $1 and id = $2", [wsId, id]);
    }
    for (const m of mutationRows) {
      await client.query(
        "insert into push_mutations (id, value) values ($1, $2::jsonb) on conflict (id) do nothing",
        [m.id, m.value],
      );
    }
    for (const w of inboxWrites) {
      await client.query(
        `insert into user_inboxes (user_id, inbox) values ($1, $2::jsonb)
         on conflict (user_id) do update set inbox = excluded.inbox`,
        [w.user, w.json],
      );
    }
    if (restWrite !== undefined) {
      await client.query(
        `insert into notification_state (id, state) values (1, $1::jsonb)
         on conflict (id) do update set state = excluded.state`,
        [restWrite],
      );
    }
    await client.query(
      `insert into server_state (id, state) values (1, $1::jsonb)
       on conflict (id) do update set state = excluded.state`,
      [state],
    );
    await client.query("commit");
    for (const w of inboxWrites) savedInboxes.set(w.user, w.json);
    if (restWrite !== undefined) savedNotificationRest = restWrite;
    for (const { key } of blobPuts) blobSaved(key);
    for (const key of blobDeletes) await rm(blobFile(key), { force: true });
    for (const wsId of deleted) await rm(join(BLOB_DIR, wsId), { recursive: true, force: true });
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** The entries of `list` not yet saved, oldest first; marks them saved. */
function unsaved(list: object[]): object[] {
  const out: object[] = [];
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i]!;
    if (saved.has(item)) break;
    out.push(item);
  }
  out.reverse();
  for (const item of out) saved.add(item);
  return out;
}

/** Drops push mutations past the replay window, in memory and in the database (hourly). */
export async function pruneMutations(pool: pg.Pool): Promise<void> {
  const gone = await pool.query<{ id: string }>(
    `delete from push_mutations where created_at < now() - make_interval(secs => $1) returning id`,
    [MUTATION_RETENTION_SECONDS],
  );
  forgetMutations(gone.rows.map((r) => r.id));
}
