import type { CardTypeDef, SummaryTone } from "@chlorofil-os/core";
import {
  formatRollupText,
  isPlainObject,
  LIST_LAYOUTS,
  rollupChildFacts,
  type ListLayout,
} from "./shared";

export const LIST_TYPE = "season-list" as const;

export interface ListData {
  readonly description: string;
  readonly defaultLayout: ListLayout;
  readonly color?: string;
  readonly inbox?: true;
}

const VALID_LAYOUTS = new Set<string>(LIST_LAYOUTS);
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const listType: CardTypeDef<ListData> = {
  type: LIST_TYPE,
  label: "List",
  icon: { name: "list-todo" },
  acceptsChildren: ["season-task", "note", "link", "query", "file"],
  defaultChildType: "season-task",
  defaultData: () => ({
    description: "",
    defaultLayout: "list",
  }),
  isValid(data: unknown): data is ListData {
    if (!isPlainObject(data)) return false;
    if (typeof data["description"] !== "string") return false;
    if (typeof data["defaultLayout"] !== "string" || !VALID_LAYOUTS.has(data["defaultLayout"])) {
      return false;
    }
    if (data["color"] !== undefined) {
      if (typeof data["color"] !== "string" || !HEX_COLOR_RE.test(data["color"])) {
        return false;
      }
    }
    if (data["inbox"] !== undefined && data["inbox"] !== true) {
      return false;
    }
    return true;
  },
  summarize(data, children) {
    const rollup = rollupChildFacts(children);
    const completionPct =
      rollup.totalCount === 0 ? 0 : Math.round((rollup.doneCount / rollup.totalCount) * 100);
    let tone: SummaryTone = "neutral";
    let statusLabel = "Active";
    if (rollup.overdueCount > 0) {
      tone = "danger";
      statusLabel = `${rollup.overdueCount} overdue`;
    } else if (rollup.totalCount > 0 && rollup.doneCount === rollup.totalCount) {
      tone = "success";
      statusLabel = "All done";
    }

    return {
      text: formatRollupText(rollup),
      status: { label: statusLabel, tone },
      ...(rollup.totalCount > 0 ? { progress: rollup.doneCount / rollup.totalCount } : {}),
      facts: {
        "season.totalCount": rollup.totalCount,
        "season.doneCount": rollup.doneCount,
        "season.inProgressCount": rollup.inProgressCount,
        "season.blockedCount": rollup.blockedCount,
        "season.overdueCount": rollup.overdueCount,
        "season.effortTotal": rollup.effortTotal,
        "season.effortDone": rollup.effortDone,
        "season.completionPct": completionPct,
        "season.inbox": data.inbox === true,
      },
    };
  },
  describe(data) {
    return data.description;
  },
  views: {
    thumbnail: () => import("../views/list/ListThumbnail"),
    full: () => import("../views/list/ListFull"),
  },
};
