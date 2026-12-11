/**
 * Season backend MCP server, stdio transport (docs/BACKEND.md §4.7). The client launches this
 * process; messages are newline-delimited JSON-RPC on stdin/stdout, logs go to stderr. Both protocol
 * eras are served (`src/mcp/protocol.ts`). The credentials come from the environment, as the MCP
 * authorization spec asks of a stdio server:
 *
 *   SEASON_TOKEN=<bearer> SEASON_API_URL=http://127.0.0.1:4011 node src/mcp.ts
 *
 * `SEASON_TOKEN`: a bearer token (`POST /auth/login` with `bearer: true`). `SEASON_WORKSPACE`: the
 * workspace id; default the first the token's user can open. The Streamable HTTP transport is
 * `src/mcpHttp.ts`.
 */
import { createInterface } from "node:readline";
import { callTool, listTools, type Connection } from "./mcp/contract.ts";
import { dispatch, ERR, errorReply } from "./mcp/protocol.ts";
import { loadRuntime } from "./mcp/runtime.ts";

const conn: Connection = {
  api: process.env.SEASON_API_URL ?? "http://127.0.0.1:4011",
  token: process.env.SEASON_TOKEN ?? "",
  workspace: process.env.SEASON_WORKSPACE ?? "",
};

if (!conn.token) {
  process.stderr.write("season-mcp: set SEASON_TOKEN to a bearer token (POST /auth/login with bearer: true)\n");
  process.exit(2);
}

const runtime = await loadRuntime();
const handlers = {
  listTools: () => listTools(runtime),
  callTool: (name: string, args: unknown) => callTool(runtime, conn, name, args),
};

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(line: string): Promise<void> {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    send(errorReply(400, null, ERR.parse, "Parse error").message);
    return;
  }
  const reply = await dispatch(msg, handlers);
  if (reply.message) send(reply.message);
}

let queue = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  if (line.trim() === "") return;
  queue = queue.then(() => handle(line));
});
lines.on("close", () => {
  void queue.then(() => process.exit(0));
});
