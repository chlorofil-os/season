/**
 * Season Desktop's local database (DESKTOP.md §2): `<userData>/season.db`, SQLite in WAL mode
 * through Node's built-in `node:sqlite` (no native module). One key-value table holds the
 * workspace document and the audit log as JSON; the renderer reads and writes them over IPC.
 */
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

// Loaded as a built-in at run time: Vite (Vitest) does not know `node:sqlite` as a builtin yet.
const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

export const STORE_KEYS = ["workspace", "audit"] as const;
export type StoreKey = (typeof STORE_KEYS)[number];
export const isStoreKey = (k: unknown): k is StoreKey => (STORE_KEYS as readonly unknown[]).includes(k);

export class SeasonDb {
  private readonly db: DatabaseSyncType;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      create table if not exists kv (
        key text primary key,
        value text not null,
        updated_at text not null
      );
    `);
  }

  /** The stored value of `key`, or null when nothing (or nothing readable) is stored. */
  load(key: StoreKey): unknown {
    const row = this.db.prepare("select value from kv where key = ?").get(key) as { value: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value);
    } catch {
      return null;
    }
  }

  save(key: StoreKey, value: unknown): void {
    this.db
      .prepare(
        `insert into kv (key, value, updated_at) values (?, ?, ?)
         on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), new Date().toISOString());
  }

  close(): void {
    this.db.close();
  }
}
