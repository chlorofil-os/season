/**
 * The headless Season runtime bundle (`src/runtime/headless.ts`, built into `server/dist-runtime/` by
 * `npm run runtime:build` at the repo root), loaded once per process, with the surface the MCP
 * server uses typed here since the bundle has no `.d.ts`.
 */
export interface RunOptions {
  now: () => Date;
  newId: () => string;
  /** The synthetic root's title when the caller cannot read the root (partial access). */
  title?: string;
}

export interface WireRecord {
  id: string;
  parentId: string | null;
  deleted?: boolean;
  [key: string]: unknown;
}

export interface ToolDescriptor {
  name: string;
  title?: string;
  description: string;
  inputSchema: unknown;
  annotations?: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean };
}

export interface ToolResult {
  content: readonly { type: "text"; text: string }[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface RunOutcome {
  result: ToolResult;
  mutations: readonly { mutationId: string; record: { id: string } }[];
}

export interface Runtime {
  listTools(records: readonly WireRecord[], opts: RunOptions): readonly ToolDescriptor[];
  runTool(records: readonly WireRecord[], name: string, args: unknown, opts: RunOptions): Promise<RunOutcome>;
}

const BUNDLE = new URL("../../dist-runtime/season-runtime.mjs", import.meta.url);

/** The bundle; exits the process with a hint when it has not been built. */
export async function loadRuntime(): Promise<Runtime> {
  try {
    return (await import(BUNDLE.href)) as Runtime;
  } catch (error) {
    process.stderr.write(`season-mcp: cannot load ${BUNDLE.pathname}; run \`npm run runtime:build\` at the repo root\n`);
    throw error;
  }
}
