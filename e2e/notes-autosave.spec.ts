import { boot, expect, openTile, stage, test } from "./fixtures";

// LLD §6.8: notes save once typing pauses (1.5 s), without leaving the field; the footer says
// "Saving…", then "Saved", and counts words and characters. The text is there after a reload.
test("typed notes save while the field keeps focus and survive a reload", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  await stage(page)
    .getByRole("option", { name: "Zoom into a task", exact: true })
    .getByRole("button", { name: "Zoom into a task", exact: true })
    .click();
  const notes = stage(page).getByRole("textbox", { name: "Notes" });
  const group = stage(page).getByRole("group", { name: "Notes", exact: true });
  const status = group.getByRole("status");
  await notes.click();
  await page.keyboard.type("Call the venue about Friday");
  await expect(status).toHaveText("Saving…");
  await expect(status).toHaveText("Saved");
  await expect(notes).toBeFocused();
  await expect(group.locator("[data-notes-count]")).toHaveText("5 words · 27 characters");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("season:workspace") ?? ""))
    .toContain("Call the venue about Friday");

  await page.reload();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Zoom into a task");
  await expect(stage(page).getByRole("tabpanel")).toContainText("Call the venue about Friday");
});
