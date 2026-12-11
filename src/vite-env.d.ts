/// <reference types="vite/client" />

/**
 * `window.seasonDesktop`: what the Electron preload exposes (electron/preload.ts, DESKTOP.md §4).
 * Absent in a browser.
 */
export interface SeasonDesktopBridge {
  readonly storage: {
    readonly loadWorkspace: () => Promise<unknown>;
    readonly saveWorkspace: (state: unknown) => Promise<void>;
    readonly loadAudit: () => Promise<unknown>;
    readonly saveAudit: (entries: unknown) => Promise<void>;
  };
  /** Main-process reminder timers (local-only mode; src/effects/reminderSync.ts). */
  readonly reminders: {
    readonly schedule: (item: {
      readonly cardId: string;
      readonly dueAt: string;
      readonly title: string;
    }) => Promise<void> | void;
    readonly cancel: (cardId: string) => Promise<void> | void;
  };
  readonly notify: (n: { readonly title: string; readonly body: string; readonly cardId?: string }) => void;
  readonly setBadgeCount: (count: number) => void;
  /** The global quick-add shortcut and the menu's New Task; returns the unsubscribe. */
  readonly onQuickAdd: (cb: (target: "inbox" | "focused") => void) => () => void;
  /** A notification click or a `season://card/<id>` link; returns the unsubscribe. */
  readonly onFocusCard: (cb: (cardId: string) => void) => () => void;
}

declare global {
  interface ImportMetaEnv {
    /** The Season backend's base URL (e.g. `/api`); unset = the local-only app (src/backend.ts). */
    readonly VITE_SEASON_BACKEND_URL?: string;
  }
  interface Window {
    seasonDesktop?: SeasonDesktopBridge;
  }
}
