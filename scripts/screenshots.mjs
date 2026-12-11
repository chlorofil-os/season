// Capture the README screenshots (docs/screenshots/*.png) from a fresh workspace.
// Needs the dev server on :5173 (npm run dev) and Playwright's Chromium:
//   node scripts/screenshots.mjs
import { chromium, expect } from "@playwright/test";

const OUT = "docs/screenshots";
const BASE = "http://127.0.0.1:5173/";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const main = () => page.getByRole("main");
const h1 = () => main().getByRole("heading", { level: 1 });
const settle = () => page.waitForTimeout(600);
async function shot(name) {
  // Bottom-right: the left edge opens the cards layout's navigation panel on hover.
  await page.mouse.move(1439, 859);
  await settle();
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log("wrote", `${OUT}/${name}.png`);
}
async function openTile(name, title) {
  await main().getByRole("article", { name, exact: true }).getByRole("button", { name: "Open", exact: true }).first().click();
  await expect(h1()).toHaveText(title);
}
async function zoomOut(title) {
  await main().getByRole("group", { name: "Item toolbar", exact: true }).first().getByRole("button", { name: "Zoom out" }).click();
  await expect(h1()).toHaveText(title);
}

await page.goto(BASE);
await expect(h1()).toHaveText("Season");
await shot("workspace");

await openTile("Focus", "Focus");
await shot("focus");
await zoomOut("Season");

await openTile("Inbox", "Inbox");
await main().getByRole("button", { name: "board", exact: true }).click();
await expect(main().getByRole("region", { name: "todo", exact: true })).toBeVisible();
await shot("inbox-board");

const task = main().getByRole("article").filter({ hasText: "Zoom into a task" }).first();
await task.getByRole("button", { name: "Open", exact: true }).first().click();
await expect(h1()).toHaveText("Zoom into a task");
await shot("task");

await browser.close();
if (errors.length) {
  console.error("page errors:", errors);
  process.exit(1);
}
