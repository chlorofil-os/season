import { expect, test, type Page } from "@playwright/test";

// LLD §7.4: a backend workspace has a Me card showing the signed-in account, with Sign out in its
// toolbar; signing out returns to the sign-in screen.
const email = `me-${Date.now()}@example.test`;
const password = "me correct horse battery";

const stage = (page: Page) => page.getByRole("main");

test("the Me card shows who is signed in and signs them out", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  await page.getByRole("button", { name: "No account yet? Create one" }).click();
  await page.getByLabel("Name").fill("Mira Example");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();

  const me = stage(page).getByRole("article", { name: "Me", exact: true });
  await expect(me).toBeVisible({ timeout: 20_000 });
  await expect(me).toContainText("Mira Example");
  await expect(me).toContainText(email);

  await me.getByRole("button", { name: "Open", exact: true }).first().click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Me");
  await expect(stage(page)).toContainText("Signed in as");
  await expect(stage(page)).toContainText(email);

  const toolbar = stage(page).getByRole("group", { name: "Item toolbar", exact: true }).first();
  await toolbar.getByRole("button", { name: "Zoom out" }).click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Season");
  await me.getByRole("button", { name: "Open", exact: true }).first().click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Me");

  await stage(page)
    .getByRole("group", { name: "Item toolbar", exact: true })
    .first()
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible({ timeout: 20_000 });

  expect(errors).toEqual([]);
});
