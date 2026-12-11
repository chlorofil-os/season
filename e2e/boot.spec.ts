import { boot, expect, stage, test, tile } from "./fixtures";

// LLD §8.3: boot -> the eight seeded top-level cards, no console errors (the fixture asserts that).
const TOP_LEVEL = ["Focus", "Inbox", "Current Season", "High Priority", "Completed", "Templates", "Assistant", "Trash"];

test("boot on fresh storage seeds the Season workspace", async ({ page }) => {
  await boot(page);

  await expect(stage(page)).toHaveAccessibleName("Season");
  await expect(page.getByRole("navigation", { name: "Path", exact: true })).toContainText("Season");

  // Eight top-level tiles on the root stage and nothing else (the tree below checks the order).
  for (const title of TOP_LEVEL) {
    await expect(tile(page, title)).toBeVisible();
  }
  await expect(stage(page).getByRole("article")).toHaveCount(TOP_LEVEL.length);

  // Same eight under the root in the navigation tree. The cards layout hides the panel until it is
  // opened (src/config.ts `layout`).
  await page.getByRole("button", { name: "Show navigation panel", exact: true }).click();
  const tree = page.getByRole("tree", { name: "Items" });
  await expect(tree.getByRole("treeitem", { name: "Season", exact: true })).toBeVisible();
  // A saved view's row ends with its match count: the seed's one priority-2 task, and no done task.
  const rows: Record<string, RegExp> = { "High Priority": /^High Priority\s*1$/, Completed: /^Completed\s*0$/ };
  await expect(tree.getByRole("treeitem", { level: 2 })).toHaveText(TOP_LEVEL.map((t) => rows[t] ?? t));

  // Seeded content shows through the thumbnails.
  await expect(tile(page, "Focus")).toContainText("1 today"); // "Plan your Season" is due today
  await expect(tile(page, "Inbox")).toContainText("0/3 done");
  await expect(tile(page, "Current Season")).toContainText("active");
  await expect(tile(page, "Current Season")).toContainText("0/2 done");

  // The workspace was persisted under Season's storage key.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("season:workspace") !== null))
    .toBe(true);
});
