/**
 * The only API the renderer gets from Electron (DESKTOP.md §4): `window.seasonDesktop`, typed by
 * `SeasonDesktopBridge` in src/vite-env.d.ts. Sandboxed: no Node, only these IPC calls.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

function listen<T>(channel: string, cb: (value: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, value: T) => cb(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("seasonDesktop", {
  storage: {
    loadWorkspace: () => ipcRenderer.invoke("storage:load", "workspace"),
    saveWorkspace: (state: unknown) => ipcRenderer.invoke("storage:save", "workspace", state),
    loadAudit: () => ipcRenderer.invoke("storage:load", "audit"),
    saveAudit: (entries: unknown) => ipcRenderer.invoke("storage:save", "audit", entries),
  },
  reminders: {
    schedule: (item: unknown) => ipcRenderer.invoke("reminders:schedule", item),
    cancel: (cardId: string) => ipcRenderer.invoke("reminders:cancel", cardId),
  },
  notify: (n: unknown) => ipcRenderer.send("notify", n),
  setBadgeCount: (count: number) => ipcRenderer.send("badge", count),
  onQuickAdd: (cb: (target: "inbox" | "focused") => void) => listen("quick-add", cb),
  onFocusCard: (cb: (cardId: string) => void) => listen("focus-card", cb),
});
