import { cardAction, MUTATING, type CardTypeDef, type SummaryTone } from "@chlorofil-os/core";
import {
  CYCLE_PHASES,
  formatRollupText,
  isCalendarDay,
  isPlainObject,
  LIST_LAYOUTS,
  rollupChildFacts,
  type CyclePhase,
  type ListLayout,
} from "./shared";
import { ACTION_REFUSALS } from "../strings";

export const CYCLE_TYPE = "season-cycle" as const;

export interface CycleData {
  readonly phase: CyclePhase;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly goal: string;
  readonly defaultLayout: ListLayout;
  /**
   * Set by the Season view when the user chooses Move to Inbox in the Close refusal (SPECS
   * FR-2.2): src/effects/inboxRequests.ts moves the open tasks and removes it. A card's view cannot
   * move other cards, so the request goes through the data.
   */
  readonly moveOpenToInbox?: true;
}

const VALID_PHASES = new Set<string>(CYCLE_PHASES);
const VALID_LAYOUTS = new Set<string>(LIST_LAYOUTS);

export const cycleType: CardTypeDef<CycleData> = {
  type: CYCLE_TYPE,
  label: "Season",
  icon: { name: "calendar-range" },
  acceptsChildren: ["season-list", "season-task", "query", "note", "link"],
  defaultChildType: "season-list",
  archive: true,
  locked: (data) => data.phase === "completed",
  lockSubtree: true,
  defaultData: () => ({
    phase: "planning",
    startDate: null,
    endDate: null,
    goal: "",
    defaultLayout: "grid",
  }),
  isValid(data: unknown): data is CycleData {
    if (!isPlainObject(data)) return false;
    if (typeof data["phase"] !== "string" || !VALID_PHASES.has(data["phase"])) return false;
    const startDate = data["startDate"];
    const endDate = data["endDate"];
    if (startDate !== null && !isCalendarDay(startDate)) return false;
    if (endDate !== null && !isCalendarDay(endDate)) return false;
    if (startDate !== null && endDate !== null && startDate > endDate) return false;
    if (typeof data["goal"] !== "string") return false;
    if (typeof data["defaultLayout"] !== "string" || !VALID_LAYOUTS.has(data["defaultLayout"])) {
      return false;
    }
    if ("moveOpenToInbox" in data && data["moveOpenToInbox"] !== true) return false;
    return true;
  },
  summarize(data, children) {
    const rollup = rollupChildFacts(children);
    const completionPct =
      rollup.totalCount === 0 ? 0 : Math.round((rollup.doneCount / rollup.totalCount) * 100);

    let tone: SummaryTone = "neutral";
    if (data.phase === "completed") tone = "success";
    else if (rollup.overdueCount > 0) tone = "danger";
    else if (data.phase === "active") tone = "info";

    return {
      text: formatRollupText(rollup),
      status: { label: data.phase, tone },
      ...(rollup.totalCount > 0 ? { progress: rollup.doneCount / rollup.totalCount } : {}),
      facts: {
        "season.phase": data.phase,
        "season.startDate": data.startDate,
        "season.endDate": data.endDate,
        "season.totalCount": rollup.totalCount,
        "season.doneCount": rollup.doneCount,
        "season.inProgressCount": rollup.inProgressCount,
        "season.blockedCount": rollup.blockedCount,
        "season.overdueCount": rollup.overdueCount,
        "season.effortTotal": rollup.effortTotal,
        "season.effortDone": rollup.effortDone,
        "season.completionPct": completionPct,
      },
    };
  },
  describe(data) {
    return [data.phase, data.startDate, data.endDate, data.goal].filter(Boolean).join(" ");
  },
  actions: {
    activate: cardAction({
      title: "Activate Season",
      description: "Transitions a planning Season to active.",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: CycleData) {
        if (data.phase !== "planning") {
          throw new Error(ACTION_REFUSALS.activateNotPlanning);
        }
        const next: CycleData = { ...data, phase: "active" };
        return { data: next, result: { phase: next.phase } };
      },
    }),
    close: cardAction({
      title: "Close Season",
      description: "Closes and locks the Season if no open tasks remain.",
      inputSchema: {
        type: "object",
        properties: {
          openTaskCount: { type: "integer", minimum: 0 },
        },
        required: ["openTaskCount"],
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: CycleData, args) {
        if (data.phase === "completed") {
          throw new Error(ACTION_REFUSALS.alreadyClosed);
        }
        if (args.openTaskCount > 0) {
          throw new Error(ACTION_REFUSALS.openTasksRemain(args.openTaskCount));
        }
        const next: CycleData = { ...data, phase: "completed" };
        return { data: next, result: { phase: next.phase } };
      },
    }),
    reopen: cardAction({
      title: "Reopen Season",
      description: "Unlocks a completed Season back to active.",
      whileLocked: true,
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      annotations: MUTATING,
      run(data: CycleData) {
        if (data.phase !== "completed") {
          throw new Error(ACTION_REFUSALS.reopenNotClosed);
        }
        const next: CycleData = { ...data, phase: "active" };
        return { data: next, result: { phase: next.phase } };
      },
    }),
  },
  views: {
    thumbnail: () => import("../views/cycle/CycleThumbnail"),
    full: () => import("../views/cycle/CycleFull"),
  },
};
