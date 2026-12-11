import { boot, expect, stage, test, tile } from "./fixtures";
import type { Page } from "@playwright/test";

// LLD §7.2: Season's fixed mount configuration (src/config.ts) and type names (src/strings.ts).

async function dockToSide(page: Page, title: string): Promise<void> {
  await tile(page, title).getByRole("button", { name: "Item actions" }).first().click();
  await page.getByRole("menuitem", { name: "Dock to side" }).click();
}

test("Plus offers built-ins under Season's type names, without outline numbers", async ({ page }) => {
  await boot(page);

  // `chrome.numbers: false`: tiles are named by their title alone.
  await expect(tile(page, "Inbox")).toBeVisible();
  await expect(stage(page).getByRole("article", { name: /^\d/ })).toHaveCount(0);

  await stage(page).getByRole("group", { name: "Item toolbar", exact: true }).first()
    .getByRole("button", { name: "Add item" }).click();
  for (const name of ["Folder", "Task", "List", "Season", "Focus", "Note", "Saved view"]) {
    await expect(page.getByRole("menuitem", { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("menuitem", { name: "Card", exact: true })).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Filtered view", exact: true })).toHaveCount(0);
});

test("the layout is fixed: the workspace menu has no Layout group", async ({ page }) => {
  await boot(page);

  await page.getByRole("button", { name: "Workspace menu", exact: true }).click();
  const menu = page.getByRole("menu");
  await expect(menu).toContainText("Light"); // the Theme group is there
  await expect(menu).not.toContainText("Classic");
  await expect(menu).not.toContainText("Layout");
});

test("docking two cards to the side shows them as dock tabs", async ({ page }) => {
  await boot(page);

  // The second docked card makes core create a `dock` card; its type must be registered
  // (`builtInTypes: true`, src/config.ts).
  await dockToSide(page, "Inbox");
  await dockToSide(page, "Focus");
  await expect(page.getByText(/Unknown type/)).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /Inbox/ })).toBeVisible();
  await expect(page.getByRole("tab", { name: /Focus/ })).toBeVisible();
});
