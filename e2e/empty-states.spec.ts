import { boot, expect, openTile, stage, test, tile, zoomOut } from "./fixtures";
import type { Locator, Page } from "@playwright/test";

// LLD §6.6: empty states use Season's copy (src/strings.ts): Season views render EMPTY (full views
// with the Season mark), the ChloroFilOS shell gets SHELL_STRINGS through MountOptions.strings.

/** Moves a card to the Trash through its own "Item actions" menu (no confirmation for a move). */
async function trash(page: Page, card: Locator): Promise<void> {
  await card.getByRole("button", { name: "Item actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
}

test("Focus, Inbox and an empty Season show Season's empty states", async ({ page }) => {
  await boot(page);

  // Empty the Inbox: the seeded "Plan your Season" is the one task due today.
  await openTile(page, "Inbox");
  const inbox = stage(page);
  const rows = inbox.getByRole("listbox", { name: "Inbox" }).getByRole("option");
  for (let left = 3; left > 0; left--) {
    await expect(rows).toHaveCount(left);
    await trash(page, rows.first());
  }
  await expect(rows).toHaveCount(0);
  await expect(inbox).toContainText("Inbox zero.");
  await expect(inbox).toContainText("Capture a task with Add Task.");

  // Empty the Current Season: Work holds the only P1/P2 task.
  await zoomOut(page, "Season");
  await openTile(page, "Current Season");
  await trash(page, tile(page, "Work"));
  await expect(tile(page, "Work")).toHaveCount(0);
  await trash(page, tile(page, "Personal"));
  await expect(stage(page)).toContainText("This Season has no lists yet.");
  await expect(stage(page)).toContainText("Add a list to plan it.");

  // Root tiles.
  await zoomOut(page, "Season");
  await expect(tile(page, "Focus")).toContainText("Nothing due or scheduled today.");
  await expect(tile(page, "Inbox")).toContainText("Inbox zero.");
  await expect(tile(page, "Current Season")).toContainText("No tasks yet");

  // Focus: all four sections empty.
  await openTile(page, "Focus");
  const focus = stage(page);
  await expect(focus).toContainText("Nothing overdue. You're on track this Season.");
  await expect(focus).toContainText("Nothing due or scheduled today.");
  await expect(focus).toContainText("Nothing due or scheduled in the next 7 days.");
  await expect(focus).toContainText("No P1 or P2 tasks open.");
});

test("an empty list, an empty task, a saved view and the Trash show Season's empty states", async ({
  page,
}) => {
  await boot(page);

  // Shell strings on the root stage.
  await expect(tile(page, "Trash")).toContainText("Trash is empty.");

  // A new list: thumbnail and full view.
  await openTile(page, "Current Season");
  await stage(page).getByRole("button", { name: "Add List", exact: true }).click();
  await stage(page).getByRole("textbox", { name: "New list title" }).fill("Errands");
  await page.keyboard.press("Enter");
  await expect(tile(page, "Errands")).toContainText("No tasks yet");
  await openTile(page, "Errands");
  const list = stage(page);
  await expect(list).toContainText("This list has no tasks yet.");
  await expect(list).toContainText("Add a task to start filling it.");
  // A full view's empty state carries the Season mark, hidden from assistive technology.
  await expect(list.locator("[data-season-empty] svg[aria-hidden='true']")).toBeVisible();

  // Adding a task clears it; the new task's own children section is empty.
  await list.getByRole("button", { name: "Add Task", exact: true }).click();
  await list.getByRole("textbox", { name: "New task title" }).fill("Pick up keys");
  await page.keyboard.press("Enter");
  const row = list.getByRole("option", { name: "Pick up keys", exact: true });
  await expect(row).toBeVisible();
  await expect(list).not.toContainText("This list has no tasks yet.");
  await row.getByRole("button", { name: "Pick up keys", exact: true }).click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Pick up keys");
  await expect(stage(page)).toContainText("No subtasks or checklist items yet.");
  await expect(stage(page)).toContainText(
    "Break this task down with Add Checklist Item or Add Subtask.",
  );

  // The seeded "Completed" saved view has no matches on a fresh workspace.
  await zoomOut(page, "Errands");
  await zoomOut(page, "Current Season");
  await zoomOut(page, "Season");
  await openTile(page, "Completed");
  await expect(stage(page)).toContainText("No tasks match this view.");

  // Trash full view.
  await zoomOut(page, "Season");
  await openTile(page, "Trash");
  await expect(stage(page)).toContainText("Trash is empty.");
  await expect(stage(page)).toContainText("Deleted tasks and lists land here and stay 30 days.");
});
