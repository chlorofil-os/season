# Season — Electron Desktop App Design

**App Name:** Season Desktop  
**Shell:** Electron (Main + Preload + Renderer) hosting the Season Vite/React + ChloroFilOS app  
**Platforms:** macOS, Windows, Linux  
**Date:** 2026-12-01  
**Status:** local-only desktop built (`electron/`, `src/adapters/electronStorage.ts`, `src/effects/badgeSync.ts`); see §6 for what is not built yet.  

---

## 1. Architecture Overview

Season Desktop wraps the exact same Season web/React application (`@chlorofil-os/core` + `@chlorofil-os/react`) inside an **Electron** shell, replacing browser `localStorage` with a native **SQLite / filesystem `StorageAdapter`** over a strict `contextBridge` IPC boundary and adding OS-level productivity features.

```mermaid
flowchart TB
    subgraph Renderer["Renderer Process (Sandboxed, contextIsolation: true)"]
        SeasonUI["Season React App (mountChlorofil)"]
        ElectronAdapter["ElectronStorageAdapter (implements ChloroFilOS StorageAdapter)"]
        PreloadBridge["window.seasonDesktop (contextBridge API)"]
    end

    subgraph Main["Main Process (Node.js)"]
        IPC["IPC Handlers (ipcMain.handle)"]
        SQLite["Local SQLite DB (userData/season.db)"]
        Tray["System Tray + Badge Count"]
        Shortcut["Global Quick-Add Shortcut"]
        Notifier["Native OS Notifications (Notification API)"]
        Updater["Auto-Updater (electron-updater)"]
    end

    SeasonUI <--> ElectronAdapter
    ElectronAdapter <--> PreloadBridge
    PreloadBridge <-->|ipcRenderer.invoke| IPC
    IPC <--> SQLite
    IPC --> Tray
    IPC --> Notifier
    Shortcut -->|open quick-add| SeasonUI
```

---

## 2. Native `StorageAdapter` (No `localStorage` Quota Limits)

In the browser, `localStorage` is capped (~5–10 MB). In Electron without a configured backend, `src/main.tsx` detects `window.seasonDesktop` and mounts ChloroFilOS with `ElectronStorageAdapter` ([LLD.md](LLD.md) §7):

- **Workspace & Audit Storage:** Stored in SQLite at `<userData>/season.db` (WAL mode enabled for crash safety and fast writes), through Node's built-in `node:sqlite` (Electron 45 ships Node 24), so no native module is rebuilt. One `kv` table holds the workspace document and the audit log as JSON (`electron/db.ts`).
- **Audit log:** ChloroFilOS's `AuditStorage` is synchronous, so `createElectronStorage` reads the log once before the mount and serves it from memory; saves update that copy and write through over IPC.
- **Local Attachments (`file` cards):** Not built yet (§6). The design: content-addressed files under `<userData>/blobs/<blobId>` in local-only mode, L5 Blobs with the backend.
- **With a backend (L2 sync):** `src/main.tsx` passes `backend` and no `storage` (ChloroFilOS lets `storage` win over `backend`). ChloroFilOS's own sync engine then drives L2/L3 exactly as on the web: it keeps the outbox, shadow and per-workspace checkpoint, pushes and pulls via `POST /workspaces/{ws}/sync/push` / `GET /workspaces/{ws}/sync/pull`, and retries pending `mutationId`s after a restart. It stores that cache in the renderer's `localStorage` (`chlorofil:cache:<hash>:<ws>:sync`), which Electron persists under `<userData>`; the `localStorage` quota therefore applies to the sync cache in this mode. Season code calls no outbox method, so the preload exposes none and `electron/db.ts` has no sync tables.

---

## 3. Desktop-Specific Features

### 3.1 Global Quick-Add Shortcut

- Registers `CommandOrControl+Shift+Space` via Electron's `globalShortcut` (also in the tray menu).
- Brings the Season window to focus and sends `quick-add` (`inbox`) to the renderer, which runs `quickAddTask(mount, "inbox")` (src/quickAdd.ts, LLD §7.3): `workspace.card.create` targeting the Inbox: the `season-list` whose `season.inbox` fact is `true` (falling back to the first live `season-list` card or `"root"` if the Inbox was deleted; [LLD.md](LLD.md) §7.1) via `mount.commands.callTool(...)`.

### 3.2 System Tray, Badge & Local Reminders

- **Minimize to Tray & Timer Reliability:** Closing the window hides it to the system tray (configurable in Preferences). To prevent Chromium from throttling `wakeAt` timers when hidden, the main `BrowserWindow` sets `webPreferences.backgroundThrottling: false`, and, without a backend, due-date reminders are scheduled in the Electron Main process (`reminders` IPC) so OS notifications fire on time even if the renderer is suspended.
- **Tray Badge:** `startBadgeSync(mount, setBadgeCount)` (`src/effects/badgeSync.ts`, started from `src/main.tsx` next to `startReminderSync`) runs in the renderer. On each store change it runs the Focus Overdue and Today queries (shared with FocusFull in `src/functions/focusQueries.ts`, active tasks only) with `queryCards` over `mount.store`, merges them by `meta.id`, and calls `seasonDesktop.setBadgeCount(count)` when the count changes. It re-runs at the next local midnight like FocusFull. The count is not read from Focus facts (`season-focus` has no `summarize`). Main calls `app.setBadgeCount` (macOS Dock, Linux Unity launchers) and sets the tray tooltip ("Season: N due or overdue"); a Windows taskbar overlay icon is not built.
- **Native OS Notifications:** Exactly one notifier per environment ([LLD.md](LLD.md) §6.4):
  - **Backend connected:** Backend delivery only. The renderer subscribes to the user's stream (`GET /me/stream`, [BACKEND.md](BACKEND.md) §4.4) and calls `seasonDesktop.notify({ title, body, cardId })` for each delivered notification. The reminder-sync effect does not call `seasonDesktop.reminders.*`, so the Main-process timer stays empty.
  - **Local-only:** Only the Main-process reminder timer raises an OS `Notification`.
  - `wakeAt` re-summarization never notifies; it only flips `season.overdue`.
  - Clicking a notification focuses the window and calls `mount.focusCard(taskId)`.

### 3.3 Deep Linking (`season://`)

- Registers the custom protocol `season://` (`app.setAsDefaultProtocolClient("season")`).
- Opening `season://card/<cardId>` parses the ID and calls `mount.focusCard(cardId)` in the renderer.

### 3.4 Native Menus & Window Chrome

- Application menu: File → New Task (`CmdOrCtrl+N`, quick-add into the card on stage), Edit (cut, copy, paste, select all), View (reload, zoom, full screen; dev tools only with the dev server), Window. There is no Undo menu item on purpose: `Ctrl/Cmd+Z` reaches the page, where ChloroFilOS runs `workspace.undo`; a menu role would undo text instead.
- Theme: ChloroFilOS's `system` theme follows `prefers-color-scheme`, which Electron maps from the OS setting; no extra wiring.

---

## 4. Security & Sandboxing

Electron follows strict security hardening:

- `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true` on all `BrowserWindow` instances.
- **Preload (`electron/preload.ts`):** Exposes only a narrow, typed `seasonDesktop` API (`SeasonDesktopBridge`, src/vite-env.d.ts) via `contextBridge.exposeInMainWorld`:
  - `storage.loadWorkspace()` / `saveWorkspace(state)` / `loadAudit()` / `saveAudit(entries)`
  - `reminders.schedule({ cardId, dueAt, title })` / `reminders.cancel(cardId)` (Main-process reminder timer, local-only mode; called only by the renderer's reminder-sync effect, `src/effects/reminderSync.ts`, [LLD.md](LLD.md) §6.4)
  - `notify({ title, body, cardId })`
  - `setBadgeCount(count)`
  - `onQuickAdd(cb)` / `onFocusCard(cb)`
- **IPC:** every handler checks that the sender is the window's main frame on the app's own origin, and validates the payload (store keys, reminder shape, badge count).
- **External Links & Iframe App Cards:** External URLs open in the user's default browser via `shell.openExternal` (after `will-navigate` / `setWindowOpenHandler` allowlist validation), never inside the main Electron window.
- **Strict CSP:** the built app is served on a privileged `app://season` scheme (`protocol.handle`, files only from `dist/`) with `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; …; object-src 'none'; base-uri 'none'`. The dev server (`SEASON_DESKTOP_DEV_URL`) runs without it.

---

## 5. Project Structure & Packaging

```text
seasons/
├── electron/
│   ├── main.ts                # App lifecycle, BrowserWindow, Tray, globalShortcut, IPC
│   ├── preload.ts             # contextBridge API (window.seasonDesktop)
│   ├── db.ts                  # SQLite tables (workspace, audit) behind IPC handlers
│   ├── reminders.ts           # Main-process reminder timers
│   ├── deepLink.ts            # season://card/<id> parsing
│   ├── assets/                # tray.png, icon.png
│   └── tsconfig.json          # Compiles main/preload into dist-electron/ (CommonJS)
├── src/
│   ├── adapters/
│   │   └── electronStorage.ts # Implements ChloroFilOS StorageAdapter over seasonDesktop
│   └── main.tsx               # backend if configured, else ElectronStorageAdapter if window.seasonDesktop exists
└── electron-builder.yml       # Build targets: macOS (.dmg), Windows (.exe), Linux (.AppImage/.deb)
```

### Build & Distribution (`electron-builder`)

- **Dev:** `npm run dev` (Vite on :5173) and `npm run desktop:dev` (compiles `electron/`, then `electron .` against the dev server).
- **Run the built app:** `npm run desktop` (`vite build`, compile, `electron .`).
- **Installers:** `npm run desktop:dist` → `release/` (Linux AppImage + deb, Windows NSIS, macOS dmg; `electron-builder.yml`). No `node_modules` ship: the renderer is bundled and main/preload use only Electron and Node built-ins. Code signing and auto-update (`electron-updater`) are not set up (§6).
- **Tests:** `electron/desktop.test.ts` (Vitest: SQLite store, reminder timers, deep links); `npx playwright test -c playwright.desktop.config.ts` drives the app through Playwright's Electron support (under `xvfb-run -a` on a headless Linux host); `SEASON_DESKTOP_EXECUTABLE=release/linux-unpacked/season` runs the same tests against a packaged build.

## 6. Not built yet

- **Desktop with the backend:** the app is served from `app://season`, so the backend's session cookie is cross-site; it needs bearer tokens (`HttpStorageConfig.getToken`, kept with `safeStorage`) and the `/me/stream` → `seasonDesktop.notify` relay. Today the desktop app is local-only.
- **Local attachments** for `file` cards (`<userData>/blobs`).
- **Auto-update and code signing.**
- **Windows taskbar overlay** badge (the tray tooltip carries the count).
