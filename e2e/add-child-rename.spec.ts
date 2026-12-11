import { boot, expect, openTile, stage, test, tile } from "./fixtures";

// LLD §6.2: an "Add …" button asks for the title first. Clicking it focuses a title field, so
// typing names the new card and Enter adds exactly one card with that title. Nothing is added as
// "New Task" / "New Checklist Item", and focus returns to the button.
// Keystrokes go through page.keyboard (not fill) so the test also checks where focus is.

test("Add Task in the Inbox: type a title, Enter -> one task with that title", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const view = stage(page);
  const rows = view.getByRole("listbox", { name: "Inbox" }).getByRole("option");
  await expect(rows).toHaveCount(3);

  const add = view.getByRole("button", { name: "Add Task", exact: true });
  await add.click();
  await expect(view.getByRole("textbox", { name: "New task title" })).toBeFocused();
  await page.keyboard.type("Buy oat milk");
  await page.keyboard.press("Enter");

  await expect(rows).toHaveCount(4);
  await expect(view.getByRole("option", { name: "Buy oat milk", exact: true })).toHaveCount(1);
  await expect(view.getByRole("option", { name: "New Task", exact: true })).toHaveCount(0);
  await expect(view).toContainText("0/4 done");
  await expect(add).toBeFocused();

  // A blank Enter and Escape add nothing.
  await page.keyboard.press("Enter");
  await expect(view.getByRole("textbox", { name: "New task title" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(add).toBeFocused();
  await add.click();
  await page.keyboard.type("Never mind");
  await page.keyboard.press("Escape");
  await expect(add).toBeFocused();
  await expect(rows).toHaveCount(4);
});

test("Add Task in the Inbox grid layout names the new tile", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const view = stage(page);
  await view.getByRole("button", { name: "grid", exact: true }).click();
  await expect(tile(page, "Plan your Season")).toBeVisible();

  await view.getByRole("button", { name: "Add Task", exact: true }).click();
  await page.keyboard.type("Call the plumber");
  await page.keyboard.press("Enter");

  await expect(tile(page, "Call the plumber")).toBeVisible();
  await expect(view.getByRole("article", { name: /New Task/ })).toHaveCount(0);
  await expect(view.getByRole("button", { name: "Add Task", exact: true })).toBeFocused();
});

test("Add Checklist Item in a task: type a title, Enter -> one item with that title", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const view = stage(page);
  await view.getByRole("option").first().getByRole("button").first().click();
  await expect(view.getByRole("heading", { level: 1 })).toHaveText("Try the quick-add shortcut");
  // The seeded task has no children; its children list is the listbox named after it.
  const items = view.getByRole("listbox", { name: "Try the quick-add shortcut" }).getByRole("option");
  await expect(items).toHaveCount(0);

  const add = view.getByRole("button", { name: "Add Checklist Item", exact: true });
  await add.click();
  await expect(view.getByRole("textbox", { name: "New checklist item title" })).toBeFocused();
  await page.keyboard.type("Pack the charger");
  await page.keyboard.press("Enter");

  await expect(items).toHaveCount(1);
  await expect(items).toHaveAccessibleName("Pack the charger");
  await expect(view.getByRole("option", { name: "New Checklist Item", exact: true })).toHaveCount(0);
  await expect(add).toBeFocused();
});
