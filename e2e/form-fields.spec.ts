import { boot, expect, openTile, stage, test, zoomOut } from "./fixtures";

// LLD §6.7: fields save drafts on commit, never per keystroke, and an edit survives navigation.
// en-US makes the date input's segments numeric month / day / year, typed in that order.
test.use({ locale: "en-US" });

const workspace = (page: import("@playwright/test").Page) =>
  page.evaluate(() => localStorage.getItem("season:workspace") ?? "");
const audit = (page: import("@playwright/test").Page) =>
  page.evaluate(() => localStorage.getItem("season:audit") ?? "");

test("typing a Season end date saves the finished day once, never a half-typed year", async ({ page }) => {
  await boot(page);
  await openTile(page, "Current Season");
  const start = stage(page).getByLabel("Season start date");
  const end = stage(page).getByLabel("Season end date");
  const startBefore = await start.inputValue();

  await end.focus();
  await page.keyboard.type("03012028");
  await expect(end).toHaveValue("2028-03-01");
  // Still a draft: nothing written while typing (Chrome reported 0002-, 0020-, 0202- on the way).
  expect(await audit(page)).not.toMatch(/"endDate":("0\d{3}-|null)/);

  await page.keyboard.press("Enter");
  await expect.poll(() => workspace(page)).toContain('"endDate":"2028-03-01"');
  await expect(start).toHaveValue(startBefore);
  expect(await audit(page)).not.toMatch(/"endDate":("0\d{3}-|null)/);
});

test("a Season goal typed and left by browser Back is saved", async ({ page }) => {
  await boot(page);
  await openTile(page, "Current Season");
  await stage(page).getByRole("textbox", { name: "Season goal" }).pressSequentially("Ship v1");
  await page.goBack();
  await expect.poll(() => workspace(page)).toContain('"goal":"Ship v1"');
});

test("tags: commas split, a leading # is dropped, and uncommitted text survives zooming out", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const row = stage(page).getByRole("option", { name: "Plan your Season", exact: true });
  await row.getByRole("button", { name: "Plan your Season", exact: true }).click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Plan your Season");

  const input = stage(page).getByRole("textbox", { name: "Tags" });
  await input.pressSequentially("Home, weekly,#food");
  await page.keyboard.press("Enter");
  for (const tag of ["home", "weekly", "food"]) {
    await expect(stage(page).getByRole("button", { name: `Remove tag ${tag}` })).toBeVisible();
  }
  await expect(stage(page).getByRole("button", { name: /Remove tag .*[#,]/ })).toHaveCount(0);

  await input.pressSequentially("later");
  await zoomOut(page, "Inbox");
  await row.getByRole("button", { name: "Plan your Season", exact: true }).click();
  await expect(stage(page).getByRole("button", { name: "Remove tag later" })).toBeVisible();
});
