import { boot, expect, stage, test } from "./fixtures";

// LLD §7.6: `?` (outside a text field) opens ChloroFilOS's Keyboard shortcuts card in Season's
// words; Esc leaves it. The palette offers it too.
test("? opens the Keyboard shortcuts card and Esc closes it", async ({ page }) => {
  await boot(page);
  await page.keyboard.press("Shift+Slash");
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Keyboard shortcuts");
  await expect(stage(page).getByText("Jump to an item or run a command")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Season");

  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("keyboard shortcuts");
  const command = page.getByRole("option", { name: "Keyboard shortcuts", exact: true });
  await expect(command).toBeVisible();
  await command.click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Keyboard shortcuts");
});
