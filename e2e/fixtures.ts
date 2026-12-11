import { expect, test as base, type Locator, type Page } from "@playwright/test";

/**
 * Shared E2E fixtures (LLD §8.3). Playwright gives every test a fresh browser context, so the
 * workspace (`localStorage["season:workspace"]`) starts empty and ChloroFilOS seeds it on boot.
 * `consoleErrors` is automatic: any `console.error` or uncaught page error fails the test.
 */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
      });
      page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
      await use(errors);
      expect(errors, "no console errors or uncaught page errors").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

/** The stage (`<main>`), whose accessible name is the focused card's title. */
export function stage(page: Page): Locator {
  return page.getByRole("main");
}

/** Boots the app on a fresh workspace and waits for the seeded root stage. */
export async function boot(page: Page): Promise<void> {
  await page.goto("/");
  await expect(stage(page).getByRole("heading", { level: 1, name: "Season" })).toBeVisible();
}

/** A tile on the current stage, by its accessible name: its title (Season hides outline numbers, `chrome.numbers: false`). */
export function tile(page: Page, name: string): Locator {
  return stage(page).getByRole("article", { name, exact: true });
}

/** Zooms into a tile on the current stage via its own toolbar's Open button. */
export async function openTile(page: Page, name: string): Promise<void> {
  await tile(page, name).getByRole("button", { name: "Open", exact: true }).first().click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText(name);
}

/** The stage's own card toolbar (the first one; tiles have their own). */
export function stageToolbar(page: Page): Locator {
  return stage(page).getByRole("group", { name: "Item toolbar", exact: true }).first();
}

/** Zooms out one level and waits for the parent's heading. */
export async function zoomOut(page: Page, parentTitle: string): Promise<void> {
  await stageToolbar(page).getByRole("button", { name: "Zoom out" }).click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText(parentTitle);
}

/** The browser's local calendar day as `YYYY-MM-DD` (what a date input expects). */
export async function localToday(page: Page): Promise<string> {
  return page.evaluate(() => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  });
}

/**
 * A list row by its item's title. Since ChloroFilOS 0.3 a row is named by its content (the title
 * followed by its controls' names, WCAG 2.5.3), so the title is matched at the start of the name.
 */
export function rowOf(scope: Locator, title: string): Locator {
  const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return scope.getByRole("option", { name: new RegExp(`^${escaped}( |$)`) });
}
