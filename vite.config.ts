import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `/api` → the Season backend (server/, docs/BACKEND.md), so the app and API share one origin and
// the session cookie needs no CORS. Used when the app runs with VITE_SEASON_BACKEND_URL=/api.
const API = process.env.SEASON_API_PROXY ?? "http://127.0.0.1:4011";

// `/dev-assistant` → a `createAssistantTurn` dev backend (the framework's contract/dev/assistant.mjs), used
// by dev builds opened with `?assistant=dev` (src/config.ts `devAssistant`, LLD §7.9).
const DEV_ASSISTANT = process.env.SEASON_DEV_ASSISTANT ?? "http://127.0.0.1:4013";

export default defineConfig({
  plugins: [react()],
  // The dependency scan starts at the app's own page only. By default it crawls every *.html in the
  // repo, and a stray page under the gitignored tmp/ (a Lighthouse report, a framework checkout)
  // fails the scan, so the first requests of a cold start 404 while Vite re-optimizes.
  optimizeDeps: { entries: ["index.html"] },
  server: {
    // tmp/ holds scratch checkouts and reports: watching it only costs file handles and reloads.
    watch: { ignored: ["**/tmp/**"] },
    proxy: {
      "/api": {
        target: API,
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
      "/dev-assistant": {
        target: DEV_ASSISTANT,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/dev-assistant/, ""),
      },
    },
  },
});
