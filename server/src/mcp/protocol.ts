/**
 * MCP message dispatch for both protocol eras (BACKEND.md §4.7), shared by the stdio and the
 * Streamable HTTP transport.
 *
 * - **Modern** (`2026-07-28`): a request whose `params._meta` carries
 *   `io.modelcontextprotocol/protocolVersion`. There is no handshake: the version travels with every
 *   request, `server/discover` describes the server, results carry `resultType`, and lists carry
 *   `ttlMs` / `cacheScope`. An unsupported version is `-32022`.
 * - **Legacy** (`2025-11-25` and earlier): `initialize` negotiates the version, then requests carry
 *   no version. `ping` exists only here.
 *
 * `Reply.status` is the HTTP status the Streamable HTTP transport answers with (the stdio transport
 * ignores it): `202` and no message for a notification, `404` for an unknown modern method, `400`
 * for a bad modern request; a legacy error is a JSON-RPC error in a `200`.
 */
import type { ToolDescriptor, ToolResult } from "./runtime.ts";

export const MODERN_VERSIONS = ["2026-07-28"] as const;
export const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];

export const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const SERVER_INFO = { name: "season", version: "0.2.0" };
const TTL_MS = 3_600_000;

export const INSTRUCTIONS =
  "Season: a hierarchical todo app. Cards form a tree: Seasons (season-cycle) hold lists (season-list), lists hold tasks (season-task), tasks hold subtasks and check items. " +
  'Read with workspace.card.list (parentId "root" for the top level), workspace.card.get, workspace.card.query and workspace.search. ' +
  "Change tasks with the card.season-task.* actions; timestamps such as completedAt are arguments, in ISO 8601 with an offset. A card inside a completed Season is locked and refuses changes. " +
  "A user shared only some cards sees them directly under the root; the root itself is then read-only, and the server's sharing roles decide what can change.";

export const ERR = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  headerMismatch: -32020,
  unsupportedVersion: -32022,
} as const;

export interface Handlers {
  listTools(): readonly ToolDescriptor[];
  callTool(name: string, args: unknown): Promise<ToolResult>;
}

export type JsonRpcId = string | number;

export interface Reply {
  readonly status: number;
  readonly message?: Record<string, unknown>;
}

interface Request {
  jsonrpc: "2.0";
  id?: JsonRpcId | null;
  method: string;
  params?: Record<string, unknown>;
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** Whether `msg` is a JSON-RPC request or notification (has a string `method`). */
export function isRequestShape(msg: unknown): msg is Request {
  return isObject(msg) && msg["jsonrpc"] === "2.0" && typeof msg["method"] === "string";
}

/** The modern per-request protocol version in `params._meta`, or undefined for a legacy message. */
export function modernVersionOf(msg: Request): string | undefined {
  const meta = isObject(msg.params) ? msg.params["_meta"] : undefined;
  const v = isObject(meta) ? meta[META_VERSION] : undefined;
  return typeof v === "string" ? v : undefined;
}

export function errorReply(status: number, id: JsonRpcId | null, code: number, message: string, data?: unknown): Reply {
  return { status, message: { jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } } };
}

const resultReply = (id: JsonRpcId, result: unknown): Reply => ({ status: 200, message: { jsonrpc: "2.0", id, result } });

function toMcpTool(t: ToolDescriptor) {
  return {
    name: t.name,
    ...(t.title ? { title: t.title } : {}),
    description: t.description,
    inputSchema: t.inputSchema,
    ...(t.annotations ? { annotations: t.annotations } : {}),
  };
}

/** A registry result as an MCP `CallToolResult`: `structuredContent` only when it is an object. */
function toMcpResult(r: ToolResult) {
  const structured = isObject(r.structuredContent);
  return {
    content: r.content,
    ...(structured ? { structuredContent: r.structuredContent } : {}),
    ...(r.isError ? { isError: true } : {}),
  };
}

/**
 * Answers one parsed JSON-RPC message. `callTool` errors other than those `passThrough` names
 * become an `isError` result; those it names (an API 401, which HTTP answers as 401) are rethrown.
 */
export async function dispatch(msg: unknown, h: Handlers, passThrough: (e: unknown) => boolean = () => false): Promise<Reply> {
  if (!isRequestShape(msg)) {
    const id = isObject(msg) && (typeof msg["id"] === "string" || typeof msg["id"] === "number") ? msg["id"] : null;
    return errorReply(400, id, ERR.invalidRequest, "Invalid request");
  }
  if (msg.id === undefined || msg.id === null) return { status: 202 };
  const id = msg.id;
  const params = isObject(msg.params) ? msg.params : {};
  const version = modernVersionOf(msg);
  const modern = version !== undefined;
  const fail = (status: number, code: number, text: string, data?: unknown) =>
    errorReply(modern ? status : 200, id, code, text, data);

  if (modern && !(MODERN_VERSIONS as readonly string[]).includes(version)) {
    return fail(400, ERR.unsupportedVersion, `Unsupported protocol version ${version}`, {
      supported: SUPPORTED_VERSIONS,
      requested: version,
    });
  }

  const call = async () => {
    const name = params["name"];
    if (typeof name !== "string") return undefined;
    try {
      return toMcpResult(await h.callTool(name, params["arguments"]));
    } catch (error) {
      if (passThrough(error)) throw error;
      return toMcpResult({ content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true });
    }
  };

  if (modern) {
    switch (msg.method) {
      case "server/discover":
        return resultReply(id, {
          resultType: "complete",
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: { tools: {} },
          instructions: INSTRUCTIONS,
          ttlMs: TTL_MS,
          cacheScope: "public",
          _meta: { [META_SERVER_INFO]: SERVER_INFO },
        });
      case "tools/list":
        return resultReply(id, { resultType: "complete", tools: h.listTools().map(toMcpTool), ttlMs: TTL_MS, cacheScope: "public" });
      case "tools/call": {
        const result = await call();
        if (!result) return fail(400, ERR.invalidParams, "params.name must be a string");
        return resultReply(id, { resultType: "complete", ...result });
      }
      default:
        return fail(404, ERR.methodNotFound, `Method not found: ${msg.method}`);
    }
  }

  switch (msg.method) {
    case "initialize": {
      const asked = params["protocolVersion"];
      const legacy = LEGACY_VERSIONS as readonly string[];
      return resultReply(id, {
        protocolVersion: typeof asked === "string" && legacy.includes(asked) ? asked : LEGACY_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return resultReply(id, {});
    case "tools/list":
      return resultReply(id, { tools: h.listTools().map(toMcpTool) });
    case "tools/call": {
      const result = await call();
      if (!result) return fail(400, ERR.invalidParams, "params.name must be a string");
      return resultReply(id, result);
    }
    default:
      return fail(404, ERR.methodNotFound, `Method not found: ${msg.method}`);
  }
}
