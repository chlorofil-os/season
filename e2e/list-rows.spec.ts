import { boot, expect, openTile, stage, test } from "./fixtures";

// SPECS FR-2.3, LLD §6.2: a task's row in the List layout shows its status and due day, a badge for
// P1 and P2, and its card menu marks it done (a ChloroFilOS row has no checkbox for a card with
// children).
test("list rows show status, due day and priority badge, and Mark done from the row menu", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const inbox = stage(page).getByRole("listbox", { name: "Inbox" });

  const plan = inbox.getByRole("option").filter({ hasText: "Plan your Season" });
  await expect(plan).toContainText(/To do · Due \d{1,2} [A-Z][a-z]{2}/);
  // P3: no badge.
  await expect(plan).not.toContainText(/\bP3\b/);

  await plan.getByRole("button", { name: "Item actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Reopen", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Mark done", exact: true }).click();
  await expect(plan).toContainText("Done");
  await expect(plan).not.toContainText("Due");

  await plan.getByRole("button", { name: "Item actions" }).click();
  await expect(page.getByRole("menuitem", { name: "Mark done", exact: true })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Reopen", exact: true }).click();
  await expect(plan).toContainText(/To do · Due/);

  // A P2 task carries a P2 badge.
  await stage(page).getByRole("group", { name: "Item toolbar", exact: true }).first().getByRole("button", { name: "Zoom out" }).click();
  await openTile(page, "Current Season");
  await openTile(page, "Work");
  await stage(page).getByRole("button", { name: "list", exact: true }).click();
  const milestone = stage(page).getByRole("listbox", { name: "Work" }).getByRole("option").filter({ hasText: "Define top Season milestone" });
  await expect(milestone).toContainText("P2");
  await expect(milestone).toContainText("To do");
});
