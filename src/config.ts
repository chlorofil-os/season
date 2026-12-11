/**
 * Season's fixed ChloroFilOS configuration (LLD §7.2). Every `mountChlorofil` option is written out
 * here, including the ones where Season wants the framework default, so nothing depends on a
 * ChloroFilOS default changing under it. `main.tsx` registers the card types and passes
 * `mountOptions()` to `mountChlorofil`.
 *
 * `SEASON_CONFIG` is typed `Explicit<MountOptions>`: every key of `MountOptions` must be present,
 * so a new option in a ChloroFilOS upgrade fails `tsc` until it is decided here. A key set to
 * `undefined` means "absent on purpose"; `mountOptions()` drops those keys, because the framework
 * treats a present-but-undefined option differently from a missing one in places
 * (`exactOptionalPropertyTypes`).
 *
 * Wording lives in `src/strings.ts`; the theme (tokens and Tailwind mapping) in `src/index.css`
 * and `tailwind.config.js`.
 */
import { registerCardType, type CardTypeDef, type Flags, type TileOptions } from "@chlorofil-os/core";
import {
  assistantType,
  containerType,
  createLocalAuditStorage,
  createLocalStorageAdapter,
  linkType,
  noteType,
  queryType,
  shortcutsType,
  templatesType,
  trashType,
  type MountOptions,
} from "@chlorofil-os/react";
import { registerAll } from "./card-types/shared";
import { seedSeasonWorkspace } from "./seed";
import { SHELL_STRINGS } from "./strings";

/** Every key of `T` required; `undefined` allowed and meaning "leave the option out". */
type Explicit<T> = { readonly [K in keyof T]-?: T[K] | undefined };

/**
 * The ChloroFilOS built-in card types Season intends to use. Everything else (`app`, `file`,
 * `activity`, `approvals`, `debug`, `a2ui`) is not part of Season.
 *
 * - `container`: the root (`rootType`) and folders the user adds, shown as "Folder".
 * - `query`: the saved views ("High Priority", "Completed").
 * - `templates`: the Templates card and "New from template".
 * - `trash`: the Trash card.
 * - `note`, `link`: notes under lists and tasks; links (also what docking creates in the dock).
 * - `shortcuts`: the Keyboard shortcuts card that `?`, Ctrl/Cmd+/, the workspace menu and the
 *   palette open (LLD §7.6). Its rows come from the shell's keymap only; Season's own keys cannot
 *   be added (framework gap).
 * - `assistant`: the seeded Assistant card. It shows "not available" until an assistant provider
 *   is configured (backend phase, `assistant` below).
 *
 * Not enforced yet: see `BUILT_IN_TYPES`.
 */
export const SEASON_BUILT_IN_TYPES = [
  containerType,
  queryType,
  templatesType,
  trashType,
  noteType,
  linkType,
  shortcutsType,
  assistantType,
] as const;

/**
 * `true` (the framework default): ChloroFilOS registers all its built-ins, so "App" stays in the
 * Plus menu and the Activity / Keyboard shortcuts / Tool approvals / Debug menu items stay live.
 *
 * Why not `false` + `SEASON_BUILT_IN_TYPES`: docking needs the framework's internal `dock` card
 * type (core creates a `dock` card holding the docked links), and @chlorofil-os/react 0.1.0 does
 * not export it, so an app cannot register it. Checked in the browser on 2026-12-01 with `false`:
 * docking one card works, docking a second shows "Unknown type dock" in the side dock. Switch to
 * `false` once the package exports `dockType` (add it to the list above).
 */
const BUILT_IN_TYPES = true;

/**
 * Registers `SEASON_BUILT_IN_TYPES` (all or nothing; returns the remover). A no-op while
 * `BUILT_IN_TYPES` is `true`, since the mount then registers every built-in itself and a second
 * registration of the same type key throws.
 */
export function registerSeasonBuiltInTypes(): () => void {
  if (BUILT_IN_TYPES) return () => undefined;
  return registerAll(SEASON_BUILT_IN_TYPES.map((def) => () => registerCardType(def as CardTypeDef)));
}

/**
 * WebMCP on: tools exposed to `external` are registered with the browser's model context, so a
 * WebMCP client (e.g. Chrome's WebMCP panel) can list and call them; every mutating call confirms.
 * The rest stay off (framework default): no app tools, no a2ui, no HTML apps.
 */
const FLAGS: Flags = {
  "external.webmcp": true,
  "iframe.appTools": false,
  "assistant.a2ui": false,
  "assistant.htmlApps": false,
};

/**
 * Tile grid: the framework defaults, written out. Geometry matches the shell's CSS fallbacks
 * (288 × 148 px tracks, 24 px gap); spans up to 3 × 3; tiles keep tree order and fit row bands.
 */
const TILES: TileOptions = {
  column: 288,
  row: 148,
  gap: 24,
  maxCols: 3,
  maxRows: 3,
  packing: "ordered",
  fit: "row",
  resize: { handle: true, menu: true, keys: true },
  /** The card menu's Size list. Its labels are not in `strings`; reword them here. */
  presets: [
    { label: "Small", cols: 1, rows: 1 },
    { label: "Medium", cols: 1, rows: 2 },
    { label: "Tall", cols: 1, rows: 3 },
    { label: "Wide", cols: 2, rows: 2 },
    { label: "Large", cols: 2, rows: 3 },
    { label: "Banner", cols: 3, rows: 1 },
  ],
  scope: { layouts: ["grid"], docked: true },
  clamp: "shrink",
  storage: "card",
};

export const SEASON_CONFIG: Explicit<MountOptions> = {
  // --- Boot ---
  /** Local-only (Phase 1): the workspace and audit log in this browser's localStorage. */
  storage: {
    workspace: createLocalStorageAdapter("season:workspace"),
    audit: createLocalAuditStorage("season:audit"),
  },
  /** No sync backend in Phase 1 (BACKEND.md is a later phase; `storage` would win anyway). */
  backend: undefined,
  /** Builds a fresh workspace once (LLD §7.1). */
  seed: seedSeasonWorkspace,
  /** The framework default, written out: the root is a plain container titled "Season" by the seed. */
  rootType: "container",
  builtInTypes: BUILT_IN_TYPES,
  flags: FLAGS,
  tiles: TILES,
  /** No host pre-approval: every confirming call from a non-`ui` caller shows the dialog. */
  confirm: { allow: [] },
  /** One workspace, no workspace switcher. */
  workspaces: undefined,

  // --- Shell ---
  /**
   * Cards layout, fixed: the stage card fills the viewport and the navigation panel overlays it on
   * demand. The Layout menu group is gone and `ui.layout.set` refuses.
   */
  layout: { default: "cards", userCanChange: false },
  chrome: {
    /** Outline numbers ("3.2") are framework mechanics, not planner concepts. */
    numbers: false,
    /** No "Copy card ID" and no UUID row in Settings; Season has no use for raw ids. */
    cardIds: false,
    cardIdLine: false,
    /**
     * Keep the breadcrumb's forward trail: after zooming out of a task the crumbs still show
     * the way back in, which suits deep Season › list › task › subtask paths.
     */
    crumbTrail: true,
    /** No decorative ⤢ in icon cells and preview rows: open buttons already exist. */
    openGlyph: false,
    /** Drag opacities: the framework defaults, written out. */
    dragOpacity: 0.7,
    dragSourceOpacity: 0.3,
  },
  /** Side dock only (the framework default, written out). */
  dock: { bottom: false },
  strings: SHELL_STRINGS,
  /** Shell motion at normal speed (the framework default, written out); reduced motion still wins. */
  motionScale: 1,
  // `tiles` (above) is both a boot and a shell option: one object feeds both.
  /**
   * Unset: the browser's locale formats shell dates and the calendar, matching Season's own date
   * helpers, which use the device's local time zone.
   */
  locale: undefined,
  /** Only the Web Components shell adopts these; Season mounts the React shell. */
  cardStyleSheets: undefined,
  onError: (error, info) => {
    console.error(`[Season] ${info.phase} error on card ${info.cardId ?? "root"}:`, error);
  },

  // --- App host and assistant ---
  /** No `app` cards are registered, so no iframe sandbox origin. */
  sandboxOrigin: undefined,
  /**
   * No assistant provider in Phase 1. With a backend this becomes
   * `{ endpoint: backend, requireFeature: true }` (the framework default when `backend` is set).
   */
  assistant: false,
};

/**
 * Dev builds opened with `?assistant=dev`: the Built-in assistant talks to a `createAssistantTurn` dev
 * backend (the framework's `contract/dev/assistant.mjs`) through the dev server's `/dev-assistant` proxy
 * (vite.config.ts, LLD §7.9). The published framework drops its own `?assistant=dev` hook, so
 * Season sets it here. Undefined otherwise: production builds never reach it.
 */
export function devAssistant(dev: boolean, search: string): MountOptions["assistant"] {
  if (!dev || new URLSearchParams(search).get("assistant") !== "dev") return undefined;
  return { endpoint: { baseUrl: "/dev-assistant", workspaceId: "dev" } };
}

/**
 * `SEASON_CONFIG` without the keys set to `undefined`, as `mountChlorofil` takes it; in a dev
 * build opened with `?assistant=dev`, the assistant points at the dev backend (`devAssistant`).
 */
export function mountOptions(config: Explicit<MountOptions> = SEASON_CONFIG): MountOptions {
  const dev = devAssistant(import.meta.env.DEV, typeof location === "undefined" ? "" : location.search);
  return Object.fromEntries(
    Object.entries(dev ? { ...config, assistant: dev } : config).filter(([, value]) => value !== undefined),
  ) as MountOptions;
}
