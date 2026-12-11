import type { Locator, Page } from "@playwright/test";
import { boot, expect, openTile, stage, stageToolbar, test, tile, zoomOut } from "./fixtures";

// LLD §8.3 (Season lifecycle, SPECS FR-2.2):
//  - close a Season with open tasks -> the dialog offers Move to Inbox -> Close is offered again;
//  - close a Season -> its subtree is read-only (`locked`, `lockSubtree`) -> reopen -> editable again.

/** Confirms the view's dialog (ctx.confirm renders a native <dialog> in the view). */
async function confirmDialog(page: Page, title: string, confirmLabel: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: title });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: confirmLabel, exact: true }).click();
  await expect(dialog).toBeHidden();
}

/** A control a locked card must not offer: either not rendered or disabled. */
async function expectUnusable(control: Locator): Promise<void> {
  await expect(control.and(control.page().locator(":enabled"))).toHaveCount(0);
}

/** From the root stage: opens Current Season, moves its open tasks to the Inbox and closes it. */
async function moveOpenTasksAndClose(page: Page): Promise<void> {
  await openTile(page, "Current Season");
  await stageToolbar(page).getByRole("button", { name: "Move open tasks to Inbox" }).click();
  await expect(stage(page)).toContainText("0/0 done");
  await stage(page).getByRole("button", { name: "Close Season", exact: true }).click();
  await confirmDialog(page, "Close Season?", "Close Season");
  await expect(stage(page).getByRole("button", { name: "Reopen", exact: true })).toBeVisible();
}

test("closing a Season with open tasks offers Move to Inbox, then Close again", async ({ page }) => {
  await boot(page);
  await openTile(page, "Current Season");
  const view = stage(page);
  await expect(view).toContainText("0/2 done");

  // Cancel leaves everything as it was.
  await view.getByRole("button", { name: "Close Season", exact: true }).click();
  const refusal = page.getByRole("dialog", { name: "2 open tasks remain" });
  await expect(refusal).toBeVisible();
  await refusal.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(refusal).toBeHidden();
  await expect(view).toContainText("0/2 done");
  await expect(view.getByText("active", { exact: true })).toBeVisible();

  // Move to Inbox moves the open tasks, then Close is offered again.
  await view.getByRole("button", { name: "Close Season", exact: true }).click();
  await confirmDialog(page, "2 open tasks remain", "Move to Inbox");
  await expect(view).toContainText("0/0 done");
  await confirmDialog(page, "Close Season?", "Close Season");
  await expect(view.getByText("completed", { exact: true })).toBeVisible();
  await expect(view.getByRole("button", { name: "Close Season", exact: true })).toHaveCount(0);

  // The moved tasks are in the Inbox.
  await zoomOut(page, "Season");
  await expect(tile(page, "Inbox")).toContainText("0/5 done");
  await expect(tile(page, "Current Season")).toContainText("completed");
});

test("a closed Season's subtree is read-only until it is reopened", async ({ page }) => {
  await boot(page);
  await moveOpenTasksAndClose(page);
  const view = stage(page);

  // The Season itself: every edit control is gone or disabled.
  await expectUnusable(view.getByRole("button", { name: "Add List", exact: true }));
  await expectUnusable(view.getByRole("textbox", { name: "Season goal" }));
  await expectUnusable(view.getByRole("textbox", { name: "Season start date" }));
  await expectUnusable(view.getByRole("textbox", { name: "Season end date" }));
  await expectUnusable(view.getByRole("button", { name: "board", exact: true }));

  // A list inside it (lockSubtree).
  await openTile(page, "Personal");
  await expectUnusable(view.getByRole("button", { name: "Add Task", exact: true }));
  await expectUnusable(view.getByRole("button", { name: "board", exact: true }));
  await zoomOut(page, "Current Season");

  // Reopen (declared whileLocked) unlocks the whole subtree.
  await view.getByRole("button", { name: "Reopen", exact: true }).click();
  await confirmDialog(page, "Reopen Season?", "Reopen");
  await expect(view.getByText("active", { exact: true })).toBeVisible();
  await expect(view.getByRole("button", { name: "Close Season", exact: true })).toBeVisible();
  await expect(view.getByRole("button", { name: "Add List", exact: true })).toBeVisible();
  await expect(view.getByRole("textbox", { name: "Season goal" })).toBeEnabled();

  await openTile(page, "Personal");
  await expect(view.getByRole("button", { name: "board", exact: true })).toBeEnabled();
  await view.getByRole("button", { name: "Add Task", exact: true }).click();
  await view.getByRole("textbox", { name: "New task title" }).fill("After reopen");
  await page.keyboard.press("Enter");
  await expect(view.getByRole("option", { name: "After reopen", exact: true })).toBeVisible();
  await expect(view).toContainText("0/1 done");
});
