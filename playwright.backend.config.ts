import { defineConfig, devices } from "@playwright/test";

// E2E of the app in backend mode (docs/BACKEND.md): its own server on :4012 against the
// `season_e2e` database (wiped at start, sign-up open, OAuth on) and a Vite on :5175 with
// VITE_SEASON_BACKEND_URL=/api proxied to it. Run: npx playwright test -c playwright.backend.config.ts
const baseURL = "http://127.0.0.1:5175";
const DB = process.env.SEASON_E2E_DATABASE_URL ?? "postgres:///season_e2e?host=/var/run/postgresql";

export default defineConfig({
  testDir: "./e2e-backend",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  reporter: "list",
  use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: `psql "${DB}" -qc "drop schema public cascade; create schema public;" && node src/main.ts`,
      cwd: "server",
      url: "http://127.0.0.1:4012/healthz",
      env: {
        DATABASE_URL: DB,
        PORT: "4012",
        HOST: "127.0.0.1",
        SEASON_SIGNUP: "open",
        SEASON_BLOB_DIR: "/tmp/season-e2e-blobs",
        // OAuth for MCP clients (BACKEND.md §4.8), public at the Vite origin with the API under /api.
        SEASON_OAUTH_ISSUER: baseURL,
        SEASON_MCP_SECRET: "e2e-secret-0123456789abcdef",
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: "npm run dev -- --host 127.0.0.1 --port 5175 --strictPort",
      url: baseURL,
      env: { VITE_SEASON_BACKEND_URL: "/api", SEASON_API_PROXY: "http://127.0.0.1:4012" },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
