import { expect, test, type Page } from "@playwright/test";

// Backend mode end to end: sign up through the form, the server's empty workspace is seeded, a
// quick-added task survives a reload and shows in a second browser that signs in.
const email = `e2e-${Date.now()}@example.test`;
const password = "e2e correct horse battery";

const stage = (page: Page) => page.getByRole("main");

test("sign up, seed, quick-add, reload, sign in elsewhere", async ({ page, browser }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  await page.getByRole("button", { name: "No account yet? Create one" }).click();
  await page.getByLabel("Name").fill("E2E");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();

  // The provisioned workspace is empty; seedIfEmpty seeds it through the registry.
  await expect(stage(page).getByRole("heading", { level: 1, name: "Season", exact: true })).toBeVisible({ timeout: 20_000 });
  for (const title of ["Focus", "Inbox", "Current Season"]) {
    await expect(stage(page).getByRole("article", { name: title, exact: true })).toBeVisible();
  }

  await page.keyboard.press("Alt+KeyN");
  const field = stage(page).getByRole("heading", { level: 1 }).getByRole("textbox", { name: "Title" });
  await expect(field).toBeFocused();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Synced task");
  await page.keyboard.press("Enter");
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Synced task");

  // Let the sync engine push, then reload: the task comes back from the server.
  await expect.poll(async () => {
    const res = await page.request.get("/api/workspaces");
    const ws = (await res.json()).items[0].id;
    const doc = await (await page.request.get(`/api/workspaces/${ws}/document`)).text();
    return doc.includes("Synced task");
  }, { timeout: 20_000 }).toBe(true);
  await page.reload();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Synced task", { timeout: 20_000 });

  // A second browser (no shared localStorage or cookie) signs in and sees the same task.
  const other = await browser.newContext();
  const page2 = await other.newPage();
  await page2.goto("/");
  await page2.getByLabel("Email").fill(email);
  await page2.getByLabel("Password").fill(password);
  await page2.getByRole("button", { name: "Sign in" }).click();
  await expect(page2.getByRole("main").getByRole("heading", { level: 1, name: "Season", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page2.getByRole("main").getByRole("article", { name: "Inbox", exact: true })).toBeVisible();
  await page2.keyboard.press("ControlOrMeta+k");
  await page2.keyboard.type("Synced task");
  await expect(page2.getByRole("option", { name: /Synced task/ }).first()).toBeVisible({ timeout: 10_000 });
  // The seed ran once: still one Inbox.
  await page2.keyboard.press("Escape");
  await expect(page2.getByRole("main").getByRole("article", { name: "Inbox", exact: true })).toHaveCount(1);
  await other.close();

  expect(errors).toEqual([]);
});
