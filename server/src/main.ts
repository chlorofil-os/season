/**
 * Season backend entry point (docs/BACKEND.md): migrates, loads every workspace from PostgreSQL
 * into the engine, then serves the OAuth server for MCP clients (src/oauth.ts, when
 * `SEASON_OAUTH_ISSUER` is set), `/auth/*` (src/auth.ts) and the ChloroFilOS contract (src/engine.mjs).
 *
 *   DATABASE_URL="postgres:///season?host=/var/run/postgresql" PORT=4011 node src/main.ts
 */
import { createServer, type IncomingMessage } from "node:http";
import pg from "pg";
import { handleAuth, initAuth, userOfRequest } from "./auth.ts";
import { installTransport } from "./delivery.ts";
import { handle, setOriginPolicy } from "./engine.mjs";
import { handleOAuth, initOAuth, pruneOAuth } from "./oauth.ts";
import { flush, load, migrate, pruneMutations } from "./persist.ts";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL ?? "postgres:///season?host=/var/run/postgresql" });
await migrate(pool);
await initAuth(pool);
await initOAuth(pool);
const loaded = await load(pool);
installTransport();

const origins = new Set(
  (process.env.SEASON_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
);
setOriginPolicy((origin: string) => origins.has(origin));

const server = createServer({ maxHeaderSize: 64 * 1024 }, async (req, res) => {
  try {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    if (await handleOAuth(pool, req, res)) return;
    if (await handleAuth(pool, req, res)) return;
    (req as IncomingMessage & { seasonUser?: string | null }).seasonUser = await userOfRequest(pool, req);
    await handle(req, res);
  } catch (error) {
    console.error(error);
    if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/problem+json" });
    res.end(JSON.stringify({ type: "urn:chlorofil:problem:server-error", title: "Server error", status: 500 }));
  }
});

const port = Number(process.env.PORT ?? 4011);
const host = process.env.HOST ?? "127.0.0.1";
server.listen(port, host, () => {
  const address = server.address();
  const shown = typeof address === "object" && address ? address.port : port;
  console.log(`listening http://${host}:${shown} workspaces=${loaded.workspaces} cards=${loaded.cards}`);
});

setInterval(() => pruneMutations(pool).catch((e) => console.error("prune", e)), 3_600_000).unref();
setInterval(() => pruneOAuth(pool).catch((e) => console.error("prune oauth", e)), 3_600_000).unref();

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close();
    flush(pool)
      .catch((e) => console.error("final flush", e))
      .finally(() => pool.end().finally(() => process.exit(0)));
  });
}
