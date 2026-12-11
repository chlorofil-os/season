/**
 * The boot-failure panel's theme (src/signin/bootTheme.ts, LLD §7): the setting ChloroFilOS cached
 * for a backend workspace, read without the framework, and the fallback to `prefers-color-scheme`.
 */
import { describe, expect, it } from "vitest";
import { bootThemeMode, savedBackendTheme, type StorageLike } from "../signin/bootTheme";

function storageOf(entries: Record<string, string>): StorageLike {
  const keys = Object.keys(entries);
  return {
    length: keys.length,
    key: (i) => keys[i] ?? null,
    getItem: (key) => entries[key] ?? null,
  };
}

const SYNC_KEY = "chlorofil:cache:abc123:ws-1:u9x:sync";

describe("savedBackendTheme", () => {
  it("reads ui.theme from the sync cache", () => {
    const storage = storageOf({
      "season:reminders:ws-1:u1": "[]",
      [SYNC_KEY]: JSON.stringify({ checkpoint: "7", shadow: [], outbox: [], ui: { theme: "light" } }),
    });
    expect(savedBackendTheme(() => storage)).toBe("light");
  });

  it("returns system as saved", () => {
    const storage = storageOf({ [SYNC_KEY]: JSON.stringify({ ui: { theme: "system" } }) });
    expect(savedBackendTheme(() => storage)).toBe("system");
  });

  it("ignores other keys, unknown values and broken JSON", () => {
    const storage = storageOf({
      "season:workspace": JSON.stringify({ ui: { theme: "light" } }),
      "chlorofil:cache:abc123:ws-1:sync": "{not json, \"theme\"",
      "chlorofil:cache:abc123:ws-2:sync": JSON.stringify({ ui: { theme: "sepia" } }),
      "chlorofil:cache:abc123:ws-3:sync": JSON.stringify({ shadow: [{ data: { theme: "dark" } }] }),
    });
    expect(savedBackendTheme(() => storage)).toBeUndefined();
  });

  it("is undefined when storage cannot be read", () => {
    expect(
      savedBackendTheme(() => {
        throw new Error("SecurityError");
      }),
    ).toBeUndefined();
  });
});

describe("bootThemeMode", () => {
  it("uses a saved dark or light setting over the device", () => {
    expect(bootThemeMode("dark", false)).toBe("dark");
    expect(bootThemeMode("light", true)).toBe("light");
  });

  it("follows the device for system or no setting", () => {
    expect(bootThemeMode("system", true)).toBe("dark");
    expect(bootThemeMode("system", false)).toBe("light");
    expect(bootThemeMode(undefined, true)).toBe("dark");
    expect(bootThemeMode(undefined, false)).toBe("light");
  });
});
