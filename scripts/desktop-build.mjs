// Compiles electron/*.ts to dist-electron/ (CommonJS: the sandboxed preload needs it) and marks the
// folder CommonJS, since the root package.json is "type": "module".
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const tsc = spawnSync("npx", ["tsc", "-p", "electron"], { stdio: "inherit" });
if (tsc.status !== 0) process.exit(tsc.status ?? 1);
mkdirSync("dist-electron", { recursive: true });
writeFileSync("dist-electron/package.json", JSON.stringify({ type: "commonjs" }) + "\n");
