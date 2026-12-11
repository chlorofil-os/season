import type { Locator } from "@playwright/test";
import { boot, expect, openTile, stage, test } from "./fixtures";

// LLD §8.3: switch a List's layout between list, board, table and timeline (ctx.setData defaultLayout,
// rendered by ctx.mountLayout).
const SEEDED = ["Try the quick-add shortcut", "Zoom into a task", "Plan your Season"];
const startsWith = (title: string) => new RegExp(`^${title}`);

/**
 * Drops `card` on `lane` with HTML5 drag events sharing one DataTransfer, as ChloroFilOS's own
 * drag-drop E2E does: Playwright's mouse drag (`dragTo`) does not start a native drag on a board tile.
 */
async function dropOnLane(card: Locator, lane: Locator): Promise<void> {
  const target = await lane.elementHandle();
  await card.evaluate((source, laneEl) => {
    const dataTransfer = new DataTransfer();
    const init = { bubbles: true, cancelable: true, dataTransfer };
    source.dispatchEvent(new DragEvent("dragstart", init));
    const over = new DragEvent("dragover", init);
    laneEl!.dispatchEvent(over);
    if (over.defaultPrevented) laneEl!.dispatchEvent(new DragEvent("drop", init));
    source.dispatchEvent(new DragEvent("dragend", init));
  }, target);
}

test("Inbox layout switches list -> board -> table -> timeline -> list", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const view = stage(page);

  // Seeded default: list.
  const list = view.getByRole("listbox", { name: "Inbox" });
  await expect(list.getByRole("option")).toHaveText(SEEDED.map(startsWith));

  // Board: one lane per status, titled with its label; the three seeded tasks in "To do".
  await view.getByRole("button", { name: "board", exact: true }).click();
  await expect(list).toHaveCount(0);
  for (const lane of ["To do", "In progress", "Blocked", "Done", "Cancelled"]) {
    await expect(view.getByRole("region", { name: lane, exact: true })).toBeVisible();
  }
  const todo = view.getByRole("region", { name: "To do", exact: true });
  await expect(todo.getByRole("heading")).toHaveAccessibleName("To do 3");
  await expect(todo.getByRole("article")).toHaveCount(3);
  await expect(view.getByRole("region", { name: "Done", exact: true }).getByRole("article")).toHaveCount(0);

  // A drop on a lane carries its label; dropStatus maps it back to the status.
  const inProgress = view.getByRole("region", { name: "In progress", exact: true });
  await dropOnLane(todo.getByRole("article").filter({ hasText: "Zoom into a task" }), inProgress);
  await expect(inProgress.getByRole("article")).toHaveCount(1);
  await expect(todo.getByRole("article")).toHaveCount(2);

  // Table: the configured columns and one row per task.
  await view.getByRole("button", { name: "table", exact: true }).click();
  await expect(view.getByRole("region", { name: "To do", exact: true })).toHaveCount(0);
  const table = view.getByRole("grid", { name: "Inbox" });
  await expect(table.getByRole("columnheader")).toHaveText(["Title", "Status", "Priority", "Due", "Effort"]);
  await expect(table.getByRole("row")).toHaveCount(1 + SEEDED.length);
  // Labels, not stored values: no "in_progress", no bare priority, the due day not a UTC time.
  await expect(table.getByRole("row", { name: /^Zoom into a task In progress P3 — Medium/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /^Try the quick-add shortcut To do P3 — Medium/ })).toBeVisible();
  await expect(
    table.getByRole("row", { name: /^Plan your Season To do P3 — Medium \d{4}-\d{2}-\d{2}( |$)/ }),
  ).toBeVisible();
  await expect(table.getByText("in_progress")).toHaveCount(0);

  // Timeline: "Plan your Season" (due today, no scheduled date) gets a bar; the other two have
  // no date (season.startAt falls back to the due date).
  await view.getByRole("button", { name: "timeline", exact: true }).click();
  await expect(table).toHaveCount(0);
  await expect(view.getByText("Plan your Season")).not.toHaveCount(0);
  await expect(view.getByText("2 without a date")).toBeVisible();

  // And back to list.
  await view.getByRole("button", { name: "list", exact: true }).click();
  await expect(list.getByRole("option")).toHaveText(SEEDED.map(startsWith));
});
