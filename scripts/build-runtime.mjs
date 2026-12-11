// Bundles the headless Season runtime (src/runtime/headless.ts) for Node into
// server/dist-runtime/season-runtime.mjs, for the backend MCP server (docs/BACKEND.md §4.6.4).
// The card-type modules use extensionless imports, which Node's type stripping cannot load, so they
// are bundled with the esbuild Vite ships. Views stay lazy `import()`s that a headless call never runs.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

await build({
  absWorkingDir: root,
  entryPoints: ["src/runtime/headless.ts"],
  outfile: "server/dist-runtime/season-runtime.mjs",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  jsx: "automatic",
  loader: { ".css": "empty", ".svg": "empty", ".png": "empty" },
  define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "warning",
  legalComments: "none",
});
