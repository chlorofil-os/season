import { createHash, randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

// LLD §7.4, BACKEND.md §4.8: an MCP client the user allowed on Season's consent page is listed on
// the Me card under Connected apps; Disconnect (after a confirmation) revokes it on the server.
const email = `apps-${Date.now()}@example.test`;
const password = "apps correct horse battery";
const REDIRECT = "http://127.0.0.1:18080/cb";
const APP = "E2E Assistant";

const stage = (page: Page) => page.getByRole("main");

test("a connected app is listed on the Me card and can be disconnected", async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/");
  await page.getByRole("button", { name: "No account yet? Create one" }).click();
  await page.getByLabel("Name").fill("Ada Apps");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  const me = stage(page).getByRole("article", { name: "Me", exact: true });
  await expect(me).toBeVisible({ timeout: 20_000 });
  // Signed in: from here no console errors (the 401 of the first `GET /me` was the sign-in screen's).
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  // An MCP client registers, sends the user to the consent page, and redeems the code.
  const registered = await page.request.post("/api/oauth/register", {
    data: { client_name: APP, redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" },
  });
  expect(registered.status()).toBe(201);
  const clientId = (await registered.json()).client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "e2e",
    scope: "season",
    resource: `${baseURL}/mcp`,
  });
  await page.goto(`/api/oauth/authorize?${query}`);
  await expect(page.getByRole("heading", { name: `Allow ${APP}?` })).toBeVisible();
  // Nothing listens on the client's loopback redirect: the code is read from the 303's Location.
  const [allowed] = await Promise.all([
    page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/api/oauth/authorize")),
    page.getByRole("button", { name: "Allow" }).click(),
  ]);
  expect(allowed.status()).toBe(303);
  const callback = new URL(allowed.headers()["location"]!);
  expect(`${callback.origin}${callback.pathname}`).toBe(REDIRECT);
  const token = await page.request.post("/api/oauth/token", {
    form: { grant_type: "authorization_code", client_id: clientId, redirect_uri: REDIRECT, code: callback.searchParams.get("code")!, code_verifier: verifier, resource: `${baseURL}/mcp` },
  });
  expect(token.status()).toBe(200);
  const refreshToken = (await token.json()).refresh_token as string;

  await page.goto("/");
  await expect(me).toBeVisible({ timeout: 20_000 });
  await me.getByRole("button", { name: "Open", exact: true }).first().click();
  await expect(stage(page).getByRole("heading", { level: 1 })).toHaveText("Me");
  const section = stage(page).getByRole("region", { name: "Connected apps" });
  const row = section.getByRole("listitem", { name: APP });
  await expect(row).toContainText("Connected ");
  await expect(row).toContainText("last used ");

  const trigger = row.getByRole("button", { name: `Disconnect ${APP}` });
  const confirm = row.getByRole("group", { name: `Disconnect ${APP}` });
  await trigger.click();
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await confirm.getByRole("button", { name: "Disconnect", exact: true }).click();
  await expect(page.getByText(`${APP} is disconnected.`)).toBeVisible();
  await expect(section.getByRole("status")).toHaveText("No apps are connected.");
  await expect(section.getByRole("heading", { name: "Connected apps" })).toBeFocused();

  const refreshed = await page.request.post("/api/oauth/token", {
    form: { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken },
  });
  expect(refreshed.status()).toBe(400);
  expect((await page.request.get("/api/me/oauth-grants").then((r) => r.json())).items).toEqual([]);

  expect(errors).toEqual([]);
});
