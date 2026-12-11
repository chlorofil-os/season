import { registerCommands, registerFunction } from "@chlorofil-os/core";
import { mountChlorofil, type ChlorofilMount } from "@chlorofil-os/react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { createElectronStorage } from "./adapters/electronStorage";
import { cycleCommands, taskCommands } from "./appCommands";
import { startInboxRequests } from "./effects/inboxRequests";
import { setAccount } from "./account";
import {
  apiBase,
  BACKEND_URL,
  currentUser,
  disconnectApp,
  firstWorkspaceId,
  listConnectedApps,
  scheduledNotifications,
  signOut,
} from "./backend";
import { setConnectedApps } from "./connectedApps";
import { registerSeasonCardTypes } from "./card-types";
import { mountOptions, registerSeasonBuiltInTypes, SEASON_CONFIG } from "./config";
import { startBadgeSync } from "./effects/badgeSync";
import { createReminderMemory, remindersFromScheduled, startReminderSync } from "./effects/reminderSync";
import { registerSeasonFunctions } from "./functions/dateFunctions";
import { setPermissionsMount } from "./permissions/source";
import { quickAddTask, startQuickAdd } from "./quickAdd";
import { seedIfEmpty } from "./seed";
import { friendlyError } from "./errors";
import { BootFailed } from "./signin/BootFailed";
import { bootThemeMode, savedBackendTheme, type ThemeSetting } from "./signin/bootTheme";
import { SignIn } from "./signin/SignIn";
import { startSignOut } from "./signOut";
import { BOOT } from "./strings";

registerSeasonFunctions(registerFunction);
// Before the mount: it checks synchronously that `rootType` ("container") is registered.
registerSeasonBuiltInTypes();
registerSeasonCardTypes();

const root = document.getElementById("root");
if (!root) {
  throw new Error("Root element #root not found");
}
const element: HTMLElement = root;

/** The app-level pieces every mount gets (LLD §7): commands, reminder sync, quick-add. */
function startApp(mount: ChlorofilMount, backend?: { readonly userId: string; readonly workspaceId: string }): void {
  registerCommands(cycleCommands(mount));
  registerCommands(taskCommands());
  startInboxRequests(mount);
  setPermissionsMount(mount);
  startReminderSync(
    mount,
    backend === undefined
      ? {}
      : {
          hasBackend: true,
          currentUserId: backend.userId,
          // What this browser already scheduled, so a reload sends only the changes (LLD §6.4).
          memory: createReminderMemory(
            window.localStorage,
            `season:reminders:${backend.workspaceId}:${backend.userId}`,
          ),
          // What the server already holds, so a new browser does not send them all again.
          held: () => scheduledNotifications(backend.workspaceId).then(remindersFromScheduled),
        },
  );
  // Alt+N and the "Quick-add task" palette entry (src/quickAdd.ts, LLD §7.3).
  startQuickAdd(mount);
}

/**
 * Local-only (no VITE_SEASON_BACKEND_URL): SEASON_CONFIG's localStorage adapters, and the mount's
 * `seed` option builds a fresh workspace once.
 */
function bootLocal(): void {
  // Every option is set in src/config.ts (LLD §7.2); the theme is Season's own (src/index.css).
  startApp(mountChlorofil(element, mountOptions()));
}

/**
 * Season Desktop, local-only (DESKTOP.md): the workspace and audit log in SQLite through the
 * preload bridge instead of localStorage; the tray badge, the global quick-add shortcut and
 * notification / `season://` clicks are wired to the mount. Reminders go to the main process
 * through the reminder-sync effect (it checks `window.seasonDesktop` itself).
 */
async function bootDesktop(desktop: NonNullable<Window["seasonDesktop"]>): Promise<void> {
  const storage = await createElectronStorage(desktop);
  const mount = mountChlorofil(element, mountOptions({ ...SEASON_CONFIG, storage }));
  startApp(mount);
  startBadgeSync(mount, (count) => desktop.setBadgeCount(count));
  desktop.onQuickAdd((target) => void quickAddTask(mount, target));
  desktop.onFocusCard((cardId) => mount.focusCard(cardId));
}

/**
 * With the backend (docs/BACKEND.md): sign in if there is no session, then mount the first
 * workspace through ChloroFilOS's HttpStorageAdapter. `storage` wins over `backend`, so it is
 * cleared, and so is the local `seed`: the server provisions the workspace empty and
 * `seedIfEmpty` seeds it through the command registry (LLD §7.1), so the seed syncs like any write.
 */
async function bootBackend(): Promise<void> {
  const user = await currentUser();
  if (!user) {
    // ChloroFilOS sets the theme class only once it mounts, so the sign-in screen sets it itself.
    applyBootTheme(savedBackendTheme(() => window.localStorage));
    createRoot(element).render(<SignIn onSignedIn={() => window.location.reload()} />);
    return;
  }
  // The Me card's views show the session's account and its connected apps (src/account.ts,
  // src/connectedApps.ts, LLD §7.4).
  setAccount(user);
  setConnectedApps({ list: listConnectedApps, disconnect: disconnectApp });
  const workspaceId = await firstWorkspaceId();
  const mount = mountChlorofil(
    element,
    mountOptions({
      ...SEASON_CONFIG,
      storage: undefined,
      seed: undefined,
      backend: { baseUrl: apiBase(), workspaceId, credentials: "include" },
      // The backend's assistant when it advertises `features.assistant` (the framework default
      // with a backend, BACKEND.md §4.5); local mode keeps SEASON_CONFIG's `false`.
      assistant: undefined,
    }),
  );
  seedIfEmpty(mount);
  startApp(mount, { userId: user.id, workspaceId });
  // "Sign out" in the palette and the root's menu (src/signOut.ts, LLD §7.4).
  startSignOut(mount, { signOut, reload: () => window.location.reload() });
}

/**
 * Sets `.dark` on the document for a screen shown before ChloroFilOS mounts (it sets the theme class
 * only then): from `saved` (the user's cached setting), else `prefers-color-scheme` (LLD §7).
 */
function applyBootTheme(saved: ThemeSetting | undefined): void {
  const prefersDark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", bootThemeMode(saved, prefersDark) === "dark");
}

/**
 * Replaces whatever the boot left in #root with the BootFailed panel (its own React root on a
 * fresh element, so it never shares one with a half-started mount). The raw error goes to the
 * console; the panel shows `message`. ChloroFilOS has not set the theme class yet, so the panel
 * sets it itself (`applyBootTheme`).
 */
function showBootFailure(error: unknown, message: string, saved?: ThemeSetting): void {
  console.error(error);
  applyBootTheme(saved);
  const host = document.createElement("div");
  host.className = "h-full";
  element.replaceChildren(host);
  createRoot(host).render(<BootFailed message={message} onReload={() => window.location.reload()} />);
}

if (BACKEND_URL) {
  bootBackend().catch((error: unknown) =>
    showBootFailure(error, friendlyError(error), savedBackendTheme(() => window.localStorage)),
  );
} else if (window.seasonDesktop) {
  bootDesktop(window.seasonDesktop).catch((error: unknown) => showBootFailure(error, BOOT.desktopFailed));
} else {
  bootLocal();
}
