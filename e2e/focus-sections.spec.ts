import type { Locator, Page } from "@playwright/test";
import { boot, expect, openTile, stage, test, tile, zoomOut } from "./fixtures";

// LLD §6.2: Focus's sections are child cards (season-focus-section) shown as tiles; each reads the
// whole workspace (readScope { ancestor: "container" }), opens to its full list and settings, and an
// empty Focus offers the four defaults again.
const SECTIONS = ["Overdue", "Today", "Next 7 Days", "High Priority"];

async function trash(page: Page, card: Locator): Promise<void> {
  await card.getByRole("button", { name: "Item actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
}

test("Focus shows its sections as tiles; a section opens to its tasks and settings", async ({ page }) => {
  await boot(page);
  await openTile(page, "Focus");
  for (const name of SECTIONS) await expect(tile(page, name)).toBeVisible();

  // Today lists the seeded Inbox task due today; High Priority the P2 task deep in Current Season.
  await expect(tile(page, "Today")).toContainText("Plan your Season");
  await expect(tile(page, "High Priority")).toContainText("Define top Season milestone");
  await expect(tile(page, "Overdue")).toContainText("Nothing overdue.");

  // Open Today: its rows navigate to the task.
  await openTile(page, "Today");
  const view = stage(page);
  await expect(view.getByRole("checkbox", { name: "Show completed today" })).toBeVisible();
  await view.getByRole("button", { name: /^Plan your Season/ }).click();
  await expect(view.getByRole("heading", { level: 1 })).toHaveText("Plan your Season");
  // A row jumps to the task where it lives (the Inbox); Back returns to the section.
  await page.goBack();
  await expect(view.getByRole("heading", { level: 1 })).toHaveText("Today");

  // Changing the kind changes what the section lists (its title is the user's to rename).
  await view.getByRole("combobox", { name: "Shows" }).selectOption({ label: "Open P1 and P2 tasks" });
  await expect(view.getByRole("button", { name: /^Define top Season milestone/ })).toBeVisible();
  await expect(view.getByRole("checkbox", { name: "Show completed today" })).toHaveCount(0);

  // Next N Days: the horizon is a setting of the section.
  await zoomOut(page, "Focus");
  await openTile(page, "Next 7 Days");
  const days = view.getByRole("spinbutton", { name: "Days ahead" });
  await days.fill("3");
  await days.press("Enter");
  await expect(view).toContainText("Nothing due or scheduled in the next 3 days.");
});

test("an empty Focus offers the default sections again", async ({ page }) => {
  await boot(page);
  await openTile(page, "Focus");
  for (const name of SECTIONS) {
    await trash(page, tile(page, name));
    await expect(tile(page, name)).toHaveCount(0);
  }
  await expect(stage(page)).toContainText("Focus has no sections.");

  await stage(page).getByRole("button", { name: "Add the default sections" }).click();
  for (const name of SECTIONS) await expect(tile(page, name)).toBeVisible();
  await expect(stage(page).getByRole("button", { name: "Add the default sections" })).toHaveCount(0);
});
