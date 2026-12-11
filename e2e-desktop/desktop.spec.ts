import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, test, type ElectronApplication, type Page } from "@playwright/test";

// The app as installed: dist/ served on app://season with the CSP, the workspace in SQLite.
const userData = mkdtempSync(join(tmpdir(), "season-desktop-"));

/** Starts the app on `userData`; resolves once the stage shows `heading` (the card it reopens on). */
async function launch(heading = "Season"): Promise<{ app: ElectronApplication; page: Page; errors: string[] }> {
  // SEASON_DESKTOP_EXECUTABLE: test a packaged build (e.g. release/linux-unpacked/season).
  const packaged = process.env.SEASON_DESKTOP_EXECUTABLE;
  const app = await electron.launch({
    ...(packaged ? { executablePath: packaged, args: ["--no-sandbox"] } : { args: ["--no-sandbox", "."] }),
    env: { ...process.env, SEASON_DESKTOP_USER_DATA: userData },
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await expect(page.getByRole("main").getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible({
    timeout: 30_000,
  });
  return { app, page, errors };
}

const main = (page: Page) => page.getByRole("main");

test("boots from app:// in a sandbox, seeds into SQLite, not localStorage", async () => {
  const { app, page, errors } = await launch();
  expect(page.url()).toMatch(/^app:\/\/season\//);
  for (const title of ["Focus", "Inbox", "Current Season"]) {
    await expect(main(page).getByRole("article", { name: title, exact: true })).toBeVisible();
  }
  const exposed = await page.evaluate(() => ({
    bridge: Object.keys((window as unknown as { seasonDesktop: object }).seasonDesktop).sort(),
    node: typeof (window as unknown as { require?: unknown }).require,
    process: typeof (window as unknown as { process?: unknown }).process,
    local: localStorage.getItem("season:workspace"),
  }));
  expect(exposed).toEqual({
    bridge: ["notify", "onFocusCard", "onQuickAdd", "reminders", "setBadgeCount", "storage"],
    node: "undefined",
    process: "undefined",
    local: null,
  });
  // The seeded "Plan your Season" is due today: a main-process reminder and a badge of 1.
  await expect.poll(() => app.evaluate(() => (globalThis as any).__seasonTest.reminders().length)).toBe(1);
  await expect.poll(() => app.evaluate(() => (globalThis as any).__seasonTest.badge())).toBe(1);
  expect(errors).toEqual([]);
  await app.close();
});

test("global quick-add goes to the Inbox and survives a restart", async () => {
  let { app, page } = await launch();
  await app.evaluate(() => (globalThis as any).__seasonTest.quickAdd("inbox"));
  const field = main(page).getByRole("heading", { level: 1 }).getByRole("textbox", { name: "Title" });
  await expect(field).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Desktop task");
  await page.keyboard.press("Enter");
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Desktop task");
  await expect(page.getByRole("navigation", { name: "Path", exact: true })).toContainText("Inbox");
  await page.waitForTimeout(500); // the persistence loop saves after a short debounce
  await app.close();

  // Reopens where it was: on the new task, read back from SQLite.
  ({ app, page } = await launch("Desktop task"));
  await expect(page.getByRole("navigation", { name: "Path", exact: true })).toContainText("Inbox");
  await main(page).getByRole("group", { name: "Item toolbar", exact: true }).first().getByRole("button", { name: "Zoom out" }).click();
  await main(page).getByRole("group", { name: "Item toolbar", exact: true }).first().getByRole("button", { name: "Zoom out" }).click();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Season");
  await app.close();
});

test("a season://card link opens that card", async () => {
  const { app, page } = await launch();
  await main(page).getByRole("article", { name: "Inbox", exact: true }).getByRole("button", { name: "Open", exact: true }).first().click();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Inbox");
  const inboxId = /\/c\/([0-9a-f-]+)/.exec(page.url())![1]!;
  await main(page).getByRole("group", { name: "Item toolbar", exact: true }).first().getByRole("button", { name: "Zoom out" }).click();
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Season");
  await app.evaluate((_e, id) => (globalThis as any).__seasonTest.openDeepLink(`season://card/${id}`), inboxId);
  await expect(main(page).getByRole("heading", { level: 1 })).toHaveText("Inbox");
  await app.close();
});
