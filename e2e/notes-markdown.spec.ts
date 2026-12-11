import { boot, expect, openTile, stage, test, zoomOut } from "./fixtures";

// LLD §6.8 / §8.3: markdown notes. Typed markdown (list continuation, Ctrl/Cmd+B) renders in
// Preview; ticking a checklist box rewrites that line of the stored notes, survives leaving the
// task, and Ctrl/Cmd+Z takes it back.
test("task notes render markdown, and a ticked box is saved and undoable", async ({ page }) => {
  await boot(page);
  await openTile(page, "Inbox");
  const openTask = async () => {
    await stage(page)
      .getByRole("option", { name: "Zoom into a task", exact: true })
      .getByRole("button", { name: "Zoom into a task", exact: true })
      .click();
    await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Zoom into a task");
  };
  await openTask();

  // Empty notes open on Write.
  const notes = stage(page).getByRole("textbox", { name: "Notes" });
  await expect(notes).toBeVisible();
  await notes.click();
  await page.keyboard.type("# Trip plan");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Read [the guide](https://example.com/guide) first");
  await page.keyboard.press("Enter");
  // Enter continues a checklist, and ends it on an empty item.
  await page.keyboard.type("- [ ] Pack bags");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Book hotel");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ControlOrMeta+b");
  await page.keyboard.type("Urgent");
  await expect(notes).toHaveValue(
    "# Trip plan\nRead [the guide](https://example.com/guide) first\n- [ ] Pack bags\n- [ ] Book hotel\n\n**Urgent**",
  );

  // Preview renders it (the click saves the draft).
  await stage(page).getByRole("tab", { name: "Preview" }).click();
  const preview = stage(page).getByRole("tabpanel");
  await expect(preview.getByRole("heading", { level: 3, name: "Trip plan" })).toBeVisible();
  const link = preview.getByRole("link", { name: "the guide" });
  await expect(link).toHaveAttribute("href", "https://example.com/guide");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  await expect(preview.locator("strong")).toHaveText("Urgent");
  await expect(preview.locator("strong")).toHaveCSS("font-weight", "600");
  const pack = preview.getByRole("checkbox", { name: "Pack bags" });
  await expect(pack).toHaveAttribute("aria-checked", "false");
  await expect(preview.getByRole("checkbox", { name: "Book hotel" })).toHaveAttribute("aria-checked", "false");

  // Tick a box: the stored notes change on that line only, and stay after leaving the task. The
  // tick is a card action (`setChecked`), so it is its own undo step even right after the save.
  await pack.click();
  await expect(pack).toHaveAttribute("aria-checked", "true");
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem("season:workspace") ?? ""))
    .toContain("- [x] Pack bags\\n- [ ] Book hotel");
  await zoomOut(page, "Inbox");
  await openTask();
  // Notes with text open on Preview.
  await expect(stage(page).getByRole("tab", { name: "Preview" })).toHaveAttribute("aria-selected", "true");
  const packAgain = stage(page).getByRole("checkbox", { name: "Pack bags" });
  await expect(packAgain).toHaveAttribute("aria-checked", "true");

  // Undo (focus is on a button, not a text field, so the workspace undo runs): unticked again.
  await packAgain.focus();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(packAgain).toHaveAttribute("aria-checked", "false");
  await stage(page).getByRole("tab", { name: "Write" }).click();
  await expect(notes).toHaveValue(
    "# Trip plan\nRead [the guide](https://example.com/guide) first\n- [ ] Pack bags\n- [ ] Book hotel\n\n**Urgent**",
  );
});
