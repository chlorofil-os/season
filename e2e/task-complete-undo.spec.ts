import { boot, expect, localToday, openTile, stage, test, tile, zoomOut } from "./fixtures";

// LLD §8.3: create a task in the Inbox -> complete it -> the Focus count and the List rollup
// update -> Undo (Ctrl/Cmd+Z) -> the task is open again.
test("complete a new Inbox task, then undo", async ({ page }) => {
  await boot(page);
  await expect(tile(page, "Focus")).toContainText("1 today");

  // Create a task in the Inbox (ListFull's "Add Task": title field -> ctx.addChild with title).
  await openTile(page, "Inbox");
  await stage(page).getByRole("button", { name: "Add Task", exact: true }).click();
  await stage(page).getByRole("textbox", { name: "New task title" }).fill("New Task");
  await page.keyboard.press("Enter");
  const newRow = stage(page).getByRole("option", { name: "New Task", exact: true });
  await expect(newRow).toBeVisible();
  await expect(stage(page)).toContainText("0/4 done");

  // Make it due today so it counts in Focus: zoom into it and pick today's date.
  await newRow.getByRole("button", { name: "New Task", exact: true }).click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("New Task");
  const today = await localToday(page);
  await stage(page).getByLabel("Due Date").fill(today);
  await expect(stage(page).getByLabel("Due Date")).toHaveValue(today);

  await zoomOut(page, "Inbox");
  await zoomOut(page, "Season");
  await expect(tile(page, "Focus")).toContainText("2 today");
  await expect(tile(page, "Inbox")).toContainText("0/4 done");

  // Complete it from its thumbnail checkbox (grid layout renders thumbnails).
  await openTile(page, "Inbox");
  await stage(page).getByRole("button", { name: "grid", exact: true }).click();
  const card = tile(page, "New Task");
  await card.getByRole("button", { name: "Complete task" }).click();
  await expect(card.getByRole("button", { name: "Reopen task" })).toBeVisible();
  await expect(stage(page)).toContainText("1/4 done");

  // Focus counter and the Inbox rollup on the root stage follow.
  await zoomOut(page, "Season");
  await expect(tile(page, "Focus")).toContainText("1 today");
  await expect(tile(page, "Inbox")).toContainText("1/4 done");

  // Undo with the keyboard: the completion is reverted everywhere.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(tile(page, "Focus")).toContainText("2 today");
  await expect(tile(page, "Inbox")).toContainText("0/4 done");

  await openTile(page, "Inbox");
  await expect(tile(page, "New Task").getByRole("button", { name: "Complete task" })).toBeVisible();
  await expect(stage(page)).toContainText("0/4 done");
});
