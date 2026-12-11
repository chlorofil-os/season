/**
 * Test bench: the real server (`node src/main.ts`) as a child process against the `season_test`
 * database, wiped per test file. `restart()` stops and starts it on the same database, so tests can
 * prove what survives.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const DATABASE_URL = process.env.SEASON_TEST_DATABASE_URL ?? "postgres:///season_test?host=/var/run/postgresql";
const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url));

export async function wipeDatabase(): Promise<void> {
  const pool = new pg.Pool({ connectionString: DATABASE_URL });
  await pool.query("drop schema public cascade; create schema public;");
  await pool.end();
}

export interface Server {
  url: string;
  restart(): Promise<void>;
  stop(): Promise<void>;
  log(): string;
}

export async function startServer(env: Record<string, string> = {}): Promise<Server> {
  let child: ChildProcess | undefined;
  let out = "";
  let url = "";
  const boot = () =>
    new Promise<void>((resolve, reject) => {
      child = spawn(process.execPath, [MAIN], {
        env: {
          ...process.env,
          DATABASE_URL,
          PORT: "0",
          HOST: "127.0.0.1",
          SEASON_BLOB_DIR: join(tmpdir(), "season-test-blobs"),
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const onData = (b: Buffer) => {
        out += b.toString();
        const m = /listening (http:\/\/[^\s]+)/.exec(out.slice(out.lastIndexOf("listening")));
        if (m) {
          url = m[1]!;
          resolve();
        }
      };
      child.stdout!.on("data", onData);
      child.stderr!.on("data", (b: Buffer) => (out += b.toString()));
      child.on("exit", (code) => reject(new Error(`server exited ${code}\n${out}`)));
    });
  const stop = () =>
    new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.removeAllListeners("exit");
      child.on("exit", () => resolve());
      child.kill("SIGTERM");
    });
  await boot();
  return {
    get url() {
      return url;
    },
    restart: async () => {
      await stop();
      await boot();
    },
    stop,
    log: () => out,
  };
}

/** A signed-in API client (bearer token) for `server`. */
export interface Client {
  userId: string;
  token: string;
  req(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  json<T = any>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
}

export async function signUp(server: Server, email: string, name = email.split("@")[0]!): Promise<Client> {
  const res = await fetch(`${server.url}/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "correct horse battery", name, bearer: true }),
  });
  if (res.status !== 201) throw new Error(`signup ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { user: { id: string }; token: string };
  return clientFor(server, body.user.id, body.token);
}

export function clientFor(server: Server, userId: string, token: string): Client {
  const req = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${server.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return {
    userId,
    token,
    req,
    json: async (method, path, body, headers) => {
      const res = await req(method, path, body, headers);
      const text = await res.text();
      if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text}`);
      return text ? JSON.parse(text) : undefined;
    },
  };
}

export const newId = () => randomUUID();

/** A minimal live card record for create / push. */
export function card(id: string, parentId: string, title: string, orderKey = "V", extra: Record<string, unknown> = {}) {
  return { id, parentId, orderKey, type: "container", title, autoTitle: false, data: {}, ...extra };
}
