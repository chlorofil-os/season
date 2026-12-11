/**
 * Season Desktop main process (DESKTOP.md): the window, the `app://` protocol serving the built
 * app, SQLite storage and reminders behind IPC, the tray and badge, the global quick-add shortcut,
 * `season://` deep links and the menu.
 *
 * Env: SEASON_DESKTOP_DEV_URL loads a Vite dev server instead of `dist/` (no CSP then);
 * SEASON_DESKTOP_USER_DATA overrides the data directory (tests).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  protocol,
  shell,
  Tray,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from "electron";
import { isStoreKey, SeasonDb } from "./db";
import { cardIdFromDeepLink, deepLinkFromArgv } from "./deepLink";
import { isReminder, Reminders, type Reminder } from "./reminders";

const DEV_URL = process.env.SEASON_DESKTOP_DEV_URL;
const DIST = path.join(__dirname, "..", "dist");
const ASSETS = path.join(__dirname, "..", "electron", "assets");
const APP_ORIGIN = "app://season";
const QUICK_ADD_SHORTCUT = "CommandOrControl+Shift+Space";

/** No inline or remote scripts; styles may be inline (React style attributes). */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

if (process.env.SEASON_DESKTOP_USER_DATA) app.setPath("userData", process.env.SEASON_DESKTOP_USER_DATA);

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let db: SeasonDb | null = null;
let quitting = false;
/** A deep link that arrived before the window could take it. */
let pendingDeepLink: string | null = null;

const reminders = new Reminders((r) => notify("Due now", r.title, r.cardId));

/* ------------------------------------------------------------------ single instance, deep links */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    showWindow();
    const link = deepLinkFromArgv(argv);
    if (link) openDeepLink(link);
  });
}
app.on("open-url", (e, url) => {
  e.preventDefault();
  openDeepLink(url);
});
if (!process.env.SEASON_DESKTOP_USER_DATA) app.setAsDefaultProtocolClient("season");

function openDeepLink(url: string): void {
  const cardId = cardIdFromDeepLink(url);
  if (!cardId) return;
  if (!win) {
    pendingDeepLink = url;
    return;
  }
  showWindow();
  win.webContents.send("focus-card", cardId);
}

/* ------------------------------------------------------------------ window */

function showWindow(): void {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/** Whether a URL belongs to the app itself (the built app or the dev server). */
function isAppUrl(url: string): boolean {
  return url.startsWith(`${APP_ORIGIN}/`) || (!!DEV_URL && url.startsWith(DEV_URL));
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    title: "Season",
    icon: path.join(ASSETS, "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.once("ready-to-show", () => win?.show());
  // Links to the web open in the default browser, never in this window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (isAppUrl(url)) return;
    e.preventDefault();
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  win.on("close", (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    win?.hide();
  });
  win.on("closed", () => {
    win = null;
  });
  win.webContents.once("did-finish-load", () => {
    if (pendingDeepLink) {
      const link = pendingDeepLink;
      pendingDeepLink = null;
      openDeepLink(link);
    }
  });
  void win.loadURL(DEV_URL ?? `${APP_ORIGIN}/index.html`);
}

/** Serves `dist/` on `app://season/…` with the CSP; nothing outside `dist/`. */
function serveApp(): void {
  protocol.handle("app", async (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
    if (!file.startsWith(DIST + path.sep)) return new Response("Not found", { status: 404 });
    try {
      const body = await readFile(file);
      return new Response(body, {
        headers: { "Content-Type": mimeOf(file), "Content-Security-Policy": CSP },
      });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};
const mimeOf = (file: string) => MIME[path.extname(file)] ?? "application/octet-stream";

/* ------------------------------------------------------------------ notifications, tray, badge */

function notify(title: string, body: string, cardId?: string): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: path.join(ASSETS, "icon.png") });
  n.on("click", () => {
    showWindow();
    if (cardId) win?.webContents.send("focus-card", cardId);
  });
  n.show();
}

function createTray(): void {
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, "tray.png")));
  tray.setToolTip("Season");
  tray.on("click", showWindow);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Open Season", click: showWindow },
      { label: "Quick-add task", click: () => quickAdd("inbox") },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
}

function setBadge(count: number): void {
  lastBadge = count;
  app.setBadgeCount(count); // macOS Dock, Linux Unity launchers
  tray?.setToolTip(count > 0 ? `Season: ${count} due or overdue` : "Season");
}

function quickAdd(target: "inbox" | "focused"): void {
  showWindow();
  win?.webContents.send("quick-add", target);
}

/* ------------------------------------------------------------------ menu */

function createMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    ...(process.platform === "darwin" ? [{ role: "appMenu" as const }] : []),
    {
      label: "File",
      submenu: [
        { label: "New Task", accelerator: "CmdOrCtrl+N", click: () => quickAdd("focused") },
        { type: "separator" },
        { role: process.platform === "darwin" ? "close" : "quit" },
      ],
    },
    // No Undo item: Ctrl/Cmd+Z reaches the page, where ChloroFilOS runs workspace.undo.
    { label: "Edit", submenu: [{ role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        ...(DEV_URL ? [{ role: "toggleDevTools" as const }] : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ------------------------------------------------------------------ IPC */

/** Only the app's own page may call (not a frame or a page navigated elsewhere). */
function trusted(e: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const frame = e.senderFrame;
  return !!frame && frame === win?.webContents.mainFrame && isAppUrl(frame.url);
}

function registerIpc(): void {
  ipcMain.handle("storage:load", (e, key: unknown) => {
    if (!trusted(e) || !isStoreKey(key)) throw new Error("refused");
    return db!.load(key);
  });
  ipcMain.handle("storage:save", (e, key: unknown, value: unknown) => {
    if (!trusted(e) || !isStoreKey(key)) throw new Error("refused");
    db!.save(key, value);
  });
  ipcMain.handle("reminders:schedule", (e, r: unknown) => {
    if (!trusted(e) || !isReminder(r)) throw new Error("refused");
    reminders.schedule(r as Reminder);
  });
  ipcMain.handle("reminders:cancel", (e, cardId: unknown) => {
    if (!trusted(e) || typeof cardId !== "string") throw new Error("refused");
    reminders.cancel(cardId);
  });
  ipcMain.on("notify", (e, n: { title?: unknown; body?: unknown; cardId?: unknown }) => {
    if (!trusted(e) || typeof n?.title !== "string" || typeof n.body !== "string") return;
    notify(n.title.slice(0, 200), n.body.slice(0, 1000), typeof n.cardId === "string" ? n.cardId : undefined);
  });
  ipcMain.on("badge", (e, count: unknown) => {
    if (!trusted(e) || !Number.isInteger(count) || (count as number) < 0) return;
    setBadge(count as number);
  });
}

/** Main-process handle for Playwright (`electronApp.evaluate`), only in test runs. */
let lastBadge = -1;
if (process.env.SEASON_DESKTOP_USER_DATA) {
  (globalThis as Record<string, unknown>).__seasonTest = {
    reminders: () => reminders.pending(),
    badge: () => lastBadge,
    openDeepLink,
    quickAdd,
  };
}

/* ------------------------------------------------------------------ lifecycle */

app.whenReady().then(() => {
  db = new SeasonDb(path.join(app.getPath("userData"), "season.db"));
  if (!DEV_URL) serveApp();
  registerIpc();
  createMenu();
  createWindow();
  createTray();
  if (!globalShortcut.register(QUICK_ADD_SHORTCUT, () => quickAdd("inbox"))) {
    console.warn(`could not register ${QUICK_ADD_SHORTCUT}`);
  }
  const link = deepLinkFromArgv(process.argv);
  if (link) openDeepLink(link);
});

app.on("activate", () => (win ? showWindow() : createWindow()));
app.on("before-quit", () => {
  quitting = true;
});
app.on("will-quit", () => {
  globalShortcut.unregisterAll();
  reminders.clear();
  db?.close();
});
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
