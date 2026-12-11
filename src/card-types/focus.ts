import type { CardTypeDef } from "@chlorofil-os/core";
import { FOCUS_SECTION_TYPE } from "./focusSection";
import { isPlainObject } from "./shared";

export const FOCUS_TYPE = "season-focus" as const;

/**
 * Focus holds its sections as child cards (LLD §6.2). The two fields are the settings Focus had
 * before that; "Add the default sections" copies them into the Today and Next N Days sections.
 */
export interface FocusData {
  readonly showCompletedToday: boolean;
  readonly horizonDays: number;
}

export const focusType: CardTypeDef<FocusData> = {
  type: FOCUS_TYPE,
  label: "Focus",
  icon: { name: "sun" },
  acceptsChildren: [FOCUS_SECTION_TYPE],
  defaultChildType: FOCUS_SECTION_TYPE,
  readScope: "parent",
  defaultData: () => ({
    showCompletedToday: false,
    horizonDays: 7,
  }),
  isValid(data: unknown): data is FocusData {
    if (!isPlainObject(data)) return false;
    if (typeof data["showCompletedToday"] !== "boolean") return false;
    const h = data["horizonDays"];
    if (typeof h !== "number" || !Number.isInteger(h) || h < 1 || h > 90) return false;
    return true;
  },
  summarize(_data, children) {
    const sections = children.filter((c) => c.meta.type === FOCUS_SECTION_TYPE).length;
    return {
      text: sections === 1 ? "1 section" : `${sections} sections`,
      status: { label: "Focus", tone: "info" },
    };
  },
  describe() {
    return "Focus dashboard: overdue, today, upcoming and high-priority tasks";
  },
  views: {
    thumbnail: () => import("../views/focus/FocusThumbnail"),
    full: () => import("../views/focus/FocusFull"),
  },
};
