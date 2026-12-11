// Builds a server release bundle (deploy/README.md): release/season-<version>-<commit>.tar.gz with
//   web/     the app built for backend mode (VITE_SEASON_BACKEND_URL=/api)
//   server/  src/, package.json, package-lock.json (install.sh runs `npm ci --omit=dev`), and
//            dist-runtime/ (the headless runtime the backend MCP server loads, `npm run runtime:build`)
//   deploy/  Caddyfile, systemd units, env example, backup and install scripts
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const run = (cmd, args, env = {}) => execFileSync(cmd, args, { stdio: "inherit", env: { ...process.env, ...env } });
const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"]).toString().trim();
const dirty = execFileSync("git", ["status", "--porcelain"]).toString().trim() !== "";
const name = `season-${version}-${commit}${dirty ? "-dirty" : ""}`;
const stage = join("release", name);

rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
run("npx", ["vite", "build", "--outDir", join(stage, "web"), "--emptyOutDir"], { VITE_SEASON_BACKEND_URL: "/api" });
mkdirSync(join(stage, "server"));
run("node", ["scripts/build-runtime.mjs"]);
for (const f of ["src", "dist-runtime", "package.json", "package-lock.json"]) cpSync(join("server", f), join(stage, "server", f), { recursive: true });
cpSync("deploy", join(stage, "deploy"), { recursive: true });
writeFileSync(join(stage, "VERSION"), `${name}\n`);
run("tar", ["-czf", `release/${name}.tar.gz`, "-C", stage, "."]);
rmSync(stage, { recursive: true, force: true });
console.log(`release/${name}.tar.gz`);
