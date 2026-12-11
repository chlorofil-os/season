import type { CardTypeDef } from "@chlorofil-os/core";
import { isPlainObject } from "./shared";

export const ME_TYPE = "season-me" as const;

/** The Me card holds nothing of its own: who is signed in comes from the session (src/account.ts). */
export type MeData = Readonly<Record<string, never>>;

/**
 * The signed-in account (LLD §7.4): name, email and Sign out (a toolbar entry, src/signOut.ts). One
 * per workspace (`singleton`); every member sees themselves, since the view reads the viewer's
 * session, not the card.
 */
export const meType: CardTypeDef<MeData> = {
  type: ME_TYPE,
  label: "Me",
  icon: { name: "circle-user" },
  acceptsChildren: false,
  allowedParents: ["container"],
  singleton: true,
  tileSpan: { cols: 1, rows: 1 },
  defaultData: () => ({}),
  isValid(data: unknown): data is MeData {
    return isPlainObject(data) && Object.keys(data).length === 0;
  },
  summarize() {
    return { text: "Your account" };
  },
  describe() {
    return "The signed-in user's account: name, email and Sign out";
  },
  views: {
    thumbnail: () => import("../views/me/MeThumbnail"),
    full: () => import("../views/me/MeFull"),
  },
};
