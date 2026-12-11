import type { CardTypeDef } from "@chlorofil-os/core";
import { FOCUS_SECTION_TEXT } from "../strings";
import { isPlainObject } from "./shared";

export const FOCUS_SECTION_TYPE = "season-focus-section" as const;

export const FOCUS_SECTION_KINDS = ["overdue", "today", "upcoming", "highPriority"] as const;
export type FocusSectionKind = (typeof FOCUS_SECTION_KINDS)[number];

/**
 * One Focus section (LLD §6.2): which tasks it lists. `showCompletedToday` applies to `today`,
 * `horizonDays` to `upcoming`; every kind carries both so changing the kind keeps them.
 */
export interface FocusSectionData {
  readonly kind: FocusSectionKind;
  readonly showCompletedToday: boolean;
  readonly horizonDays: number;
}

const KINDS = new Set<string>(FOCUS_SECTION_KINDS);

export function isFocusSectionKind(value: unknown): value is FocusSectionKind {
  return typeof value === "string" && KINDS.has(value);
}

/** A section's default title, the one "Add the default sections" and the seed give it. */
export function focusSectionTitle(kind: FocusSectionKind, horizonDays: number): string {
  return kind === "upcoming" ? FOCUS_SECTION_TEXT.upcomingTitle(horizonDays) : FOCUS_SECTION_TEXT.titles[kind];
}

/**
 * A child of Focus. It reads the nearest `container` above it (the root, or the folder Focus sits
 * in), not its parent: Focus holds only sections, so a parent scope would match no task.
 */
export const focusSectionType: CardTypeDef<FocusSectionData> = {
  type: FOCUS_SECTION_TYPE,
  label: "Focus section",
  icon: { name: "list-filter" },
  acceptsChildren: false,
  allowedParents: ["season-focus"],
  readScope: { ancestor: "container" },
  // One grid cell: a section tile is a count and a few titles (FocusSectionThumbnail fits the rest).
  tileSpan: { cols: 1, rows: 1 },
  defaultData: () => ({ kind: "today", showCompletedToday: false, horizonDays: 7 }),
  isValid(data: unknown): data is FocusSectionData {
    if (!isPlainObject(data)) return false;
    if (!isFocusSectionKind(data["kind"])) return false;
    if (typeof data["showCompletedToday"] !== "boolean") return false;
    const h = data["horizonDays"];
    return typeof h === "number" && Number.isInteger(h) && h >= 1 && h <= 90;
  },
  // Thumbnails get no `data`, so the settings the section's queries need are facts.
  summarize(data) {
    return {
      text: FOCUS_SECTION_TEXT.summaries[data.kind](data.horizonDays),
      facts: {
        "season.sectionKind": data.kind,
        "season.horizonDays": data.horizonDays,
        "season.showCompletedToday": data.showCompletedToday,
      },
    };
  },
  describe(data) {
    return `Focus section: ${FOCUS_SECTION_TEXT.summaries[data.kind](data.horizonDays)}`;
  },
  views: {
    thumbnail: () => import("../views/focusSection/FocusSectionThumbnail"),
    full: () => import("../views/focusSection/FocusSectionFull"),
  },
};
