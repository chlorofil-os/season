/**
 * Season Desktop storage (DESKTOP.md §2): the workspace and audit log in SQLite in the main
 * process (`electron/db.ts`), reached through the preload bridge (`window.seasonDesktop.storage`).
 *
 * ChloroFilOS's `AuditStorage` is synchronous, so the log is read once before the mount
 * (`createElectronStorage` is async) and kept here; saves update that copy and write through.
 */
import type { AuditEntry } from "@chlorofil-os/core";
import type { AuditStorage, PersistedState, StorageAdapter } from "@chlorofil-os/core/browser/storage.js";
import type { SeasonDesktopBridge } from "../vite-env";

export async function createElectronStorage(
  bridge: SeasonDesktopBridge,
): Promise<{ workspace: StorageAdapter; audit: AuditStorage }> {
  let auditCopy = ((await bridge.storage.loadAudit()) ?? []) as readonly AuditEntry[];

  const workspace: StorageAdapter = {
    load: async () => ((await bridge.storage.loadWorkspace()) ?? null) as PersistedState | null,
    save: (state) => bridge.storage.saveWorkspace(state),
  };

  const audit: AuditStorage = {
    load: () => auditCopy,
    save: (entries) => {
      auditCopy = entries;
      void bridge.storage.saveAudit(entries).catch((error) => console.error("audit save", error));
    },
    clear: () => {
      auditCopy = [];
      void bridge.storage.saveAudit([]).catch((error) => console.error("audit clear", error));
    },
  };

  return { workspace, audit };
}
