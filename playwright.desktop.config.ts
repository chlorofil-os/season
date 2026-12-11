import { defineConfig } from "@playwright/test";

// Season Desktop E2E (DESKTOP.md): drives the Electron app (dist/ + dist-electron/) through
// Playwright's Electron support. Build first: `vite build && npm run desktop:build`.
// Linux CI / containers: run under `xvfb-run -a`. SEASON_DESKTOP_EXECUTABLE=<packaged binary>
// runs the same tests against an installer's build (`electron-builder --linux dir`).
export default defineConfig({
  testDir: "./e2e-desktop",
  testMatch: "**/*.spec.ts",
  workers: 1,
  forbidOnly: true,
  reporter: "list",
  timeout: 60_000,
  use: { trace: "retain-on-failure" },
});
