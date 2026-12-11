import type { CardTypeDef } from "@chlorofil-os/core";
import { isPlainObject } from "./shared";

export const PERMISSIONS_TYPE = "season-permissions" as const;

/** The callers the matrix shows; `all` shows the four columns. */
export const PERMISSION_VIEWS = ["all", "external", "assistant", "iframe", "card"] as const;
export type PermissionView = (typeof PERMISSION_VIEWS)[number];

export interface PermissionsData {
  readonly caller: PermissionView;
  /** Only the tools that can change something (hides read-only rows). */
  readonly writesOnly: boolean;
}

/**
 * Tool permission matrix (prototype, LLD §7.8): every tool × every non-`ui` caller, with
 * grant / revoke for the approvals a user can store. The card holds only its filter; the matrix
 * itself is read live from the command registry (`src/permissions/`).
 */
export const permissionsType: CardTypeDef<PermissionsData> = {
  type: PERMISSIONS_TYPE,
  label: "Tool permissions",
  icon: { name: "shield-check" },
  acceptsChildren: false,
  defaultData: () => ({ caller: "external", writesOnly: false }),
  suggestTitle: () => "Tool permissions",
  isValid(data: unknown): data is PermissionsData {
    if (!isPlainObject(data)) return false;
    if (Object.keys(data).some((k) => k !== "caller" && k !== "writesOnly")) return false;
    return (
      typeof data["caller"] === "string" &&
      (PERMISSION_VIEWS as readonly string[]).includes(data["caller"]) &&
      typeof data["writesOnly"] === "boolean"
    );
  },
  summarize() {
    return {
      text: "What assistants and apps may do",
    };
  },
  describe() {
    return "Tool permission matrix: which tools each agent caller sees and which ask for confirmation";
  },
  views: {
    thumbnail: () => import("../views/permissions/PermissionsThumbnail"),
    full: () => import("../views/permissions/PermissionsFull"),
  },
};
