/** ChloroFilOS's theme setting (`ui.theme`): "system" follows `prefers-color-scheme`. */
export type ThemeSetting = "dark" | "light" | "system";

/** The part of `Storage` the theme lookup reads (a `Map` stands in for it in tests). */
export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
}

const SETTINGS: readonly string[] = ["dark", "light", "system"];

/** Where ChloroFilOS's HttpStorageAdapter caches a backend workspace in localStorage. */
const CACHE_PREFIX = "chlorofil:cache:";

/** `value.ui.theme` when `raw` is JSON holding a valid theme setting. */
function themeIn(raw: string | null): ThemeSetting | undefined {
  if (raw === null || !raw.includes('"theme"')) return undefined;
  try {
    const theme: unknown = (JSON.parse(raw) as { ui?: { theme?: unknown } } | null)?.ui?.theme;
    return typeof theme === "string" && SETTINGS.includes(theme) ? (theme as ThemeSetting) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The theme setting ChloroFilOS last cached in this browser for a backend workspace (LLD §7), read
 * without the framework: its sync cache keys (`chlorofil:cache:<server>:<workspace>[:<user>]:sync`)
 * hold `{ ui: { theme } }`. The first valid one wins. `undefined` when there is none or storage
 * cannot be read (e.g. blocked), so the caller falls back to `prefers-color-scheme`.
 */
export function savedBackendTheme(storage: () => StorageLike): ThemeSetting | undefined {
  try {
    const store = storage();
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key === null || !key.startsWith(CACHE_PREFIX)) continue;
      const theme = themeIn(store.getItem(key));
      if (theme) return theme;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/** The boot panel's theme: the saved setting, or the device's when it is "system" or unknown. */
export function bootThemeMode(saved: ThemeSetting | undefined, prefersDark: boolean): "dark" | "light" {
  if (saved === "dark" || saved === "light") return saved;
  return prefersDark ? "dark" : "light";
}
