import type { Page } from "@playwright/test";
import { boot, expect, openTile, stage, test } from "./fixtures";

/** Presses Alt+N, waits for the new task's title field, and names the task `title`. */
async function quickAdd(page: Page, title: string): Promise<void> {
  await page.keyboard.press("Alt+KeyN");
  const field = stage(page).getByRole("heading", { level: 1 }).getByRole("textbox", { name: "Title" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("New task");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
}

// SPECS FR-1.1 / LLD §7.3: Alt+N creates a task, opens it and puts its title into edit mode.

test("Alt+N on the root adds a task to the Inbox and asks for its title", async ({ page }) => {
  await boot(page);

  await quickAdd(page, "Buy groceries");

  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Buy groceries");
  const path = page.getByRole("navigation", { name: "Path", exact: true });
  await expect(path).toContainText("Inbox");
});

test("Alt+N inside a list adds the task to that list, and undo removes it", async ({ page }) => {
  await boot(page);
  await openTile(page, "Current Season");
  await openTile(page, "Personal");

  await quickAdd(page, "Call the plumber");

  const heading = stage(page).getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("Call the plumber");
  await expect(page.getByRole("navigation", { name: "Path", exact: true })).toContainText("Personal");

  // Undo the rename, then the create: the task is gone and the stage is back on Personal.
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(heading).toHaveText("Personal");
  await expect(stage(page).getByText("Call the plumber")).toHaveCount(0);
  await expect(stage(page).getByText("New task")).toHaveCount(0);
});
