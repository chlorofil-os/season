/**
 * The MCP server's contract client (BACKEND.md §4.7): one tool call is an L2 `sync/pull`, the
 * registry call on the headless runtime as caller `external`, and one L2 `sync/push` of the
 * resulting writes with their `baseRev`s. A conflict with nothing applied re-reads and runs the
 * call again, up to `ATTEMPTS` times. Calls carry the user's bearer token; the API server stays the
 * only writer of the database.
 *
 * A user shared only part of a workspace pulls no root record; the runtime then shows the shared
 * cards under a synthetic root titled with the workspace's title (`GET /workspaces/{ws}`), and the
 * server's L4 roles decide every write.
 */
import { randomUUID } from "node:crypto";
import type { RunOptions, Runtime, ToolResult, WireRecord } from "./runtime.ts";

const ATTEMPTS = 3;
const PULL_LIMIT = 1000;
const RUN: RunOptions = { now: () => new Date(), newId: randomUUID };

interface PushAnswer {
  applied: unknown[];
  conflicts: { mutationId: string }[];
  rejected: { mutationId: string; problem: { title: string; detail?: string } }[];
}

/** An API answer that was not 2xx. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Connection {
  /** The API base URL, e.g. `http://127.0.0.1:4011` or `https://season.example/api`. */
  readonly api: string;
  readonly token: string;
  /** The workspace id; empty = the user's first. */
  readonly workspace: string;
}

export const textResult = (text: string, isError = false): ToolResult => ({
  content: [{ type: "text", text }],
  ...(isError ? { isError: true } : {}),
});

/** A contract call with the bearer token; the parsed JSON, or throws `ApiError` with the problem's title. */
async function call<T>(conn: Connection, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${conn.api.replace(/\/$/, "")}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${conn.token}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok) {
    let title = text;
    try {
      const p = JSON.parse(text) as { title?: string; detail?: string };
      title = [p.title, p.detail].filter(Boolean).join(": ") || text;
    } catch {}
    throw new ApiError(res.status, `${method} ${path}: ${res.status} ${title}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

/** The user behind the token (`GET /me`); throws `ApiError` 401 for a token the API does not accept. */
export async function whoAmI(conn: Connection): Promise<{ id: string }> {
  return call<{ id: string }>(conn, "GET", "/me");
}

async function workspaceOf(conn: Connection): Promise<string> {
  if (conn.workspace) return conn.workspace;
  const { items } = await call<{ items: { id: string }[] }>(conn, "GET", "/workspaces");
  if (items.length === 0) throw new Error("The account has no workspace");
  return items[0]!.id;
}

/** The workspace's title, for the synthetic root of partial access; empty when it cannot be read. */
async function titleOf(conn: Connection, ws: string): Promise<string | undefined> {
  try {
    const { title } = await call<{ title?: string }>(conn, "GET", `/workspaces/${ws}`);
    return title || undefined;
  } catch (error) {
    if (error instanceof ApiError && error.status !== 401) return undefined;
    throw error;
  }
}

/** Every live card the user can read, as L2 records (paged; a later page's copy of a card wins). */
async function pullAll(conn: Connection, ws: string): Promise<WireRecord[]> {
  const byId = new Map<string, WireRecord>();
  let checkpoint: string | null = null;
  for (;;) {
    const query: string = checkpoint === null ? "" : `&checkpoint=${encodeURIComponent(checkpoint)}`;
    const page: { changes: WireRecord[]; checkpoint: string; hasMore: boolean } = await call(
      conn,
      "GET",
      `/workspaces/${ws}/sync/pull?limit=${PULL_LIMIT}${query}`,
    );
    for (const r of page.changes) byId.set(r.id, r);
    checkpoint = page.checkpoint;
    if (!page.hasMore) break;
  }
  return [...byId.values()].filter((r) => r.deleted !== true);
}

/** The tools an outside agent is offered (the same for every user; no API call). */
export function listTools(runtime: Runtime) {
  const rootOnly: WireRecord[] = [
    { id: "root", parentId: null, orderKey: "V", rev: "0", type: "container", title: "Season", autoTitle: false, data: {} },
  ];
  return runtime.listTools(rootOnly, RUN);
}

/** Runs `name` as caller `external` and stores its writes; re-runs on a conflict. */
export async function callTool(runtime: Runtime, conn: Connection, name: string, args: unknown): Promise<ToolResult> {
  const ws = await workspaceOf(conn);
  for (let attempt = 1; ; attempt++) {
    const records = await pullAll(conn, ws);
    const partial = !records.some((r) => r.id === "root");
    const opts = partial ? { ...RUN, title: await titleOf(conn, ws) } : RUN;
    const { result, mutations } = await runtime.runTool(records, name, args ?? {}, opts);
    if (result.isError || mutations.length === 0) return result;
    const answer = await call<PushAnswer>(conn, "POST", `/workspaces/${ws}/sync/push`, { mutations });
    if (answer.rejected.length > 0) {
      const why = answer.rejected.map((r) => [r.problem.title, r.problem.detail].filter(Boolean).join(": "));
      const kept = answer.applied.length;
      return textResult(
        `The server refused the change: ${why.join("; ")}.` + (kept > 0 ? ` ${kept} of ${mutations.length} writes were stored.` : ""),
        true,
      );
    }
    if (answer.conflicts.length === 0) return result;
    if (answer.applied.length > 0 || attempt >= ATTEMPTS) {
      return textResult(
        `Another change to the same cards came first (${answer.conflicts.length} conflicts` +
          (answer.applied.length > 0 ? `, ${answer.applied.length} writes stored` : "") +
          "). Read the cards again and retry.",
        true,
      );
    }
  }
}
