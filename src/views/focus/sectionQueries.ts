/**
 * What a Focus section lists (LLD §6.2), shared by the section's thumbnail and full view. Pure, so
 * it is unit-tested in Node; `useFocusSection` (./useFocusSection.ts) runs the queries.
 */
import type { CardQuery, CardQueryResult, CardRead, Refusal } from "@chlorofil-os/core";
import {
  isFocusSectionKind,
  type FocusSectionData,
  type FocusSectionKind,
} from "../../card-types/focusSection";
import { TASK_TYPE } from "../../card-types/task";
import {
  ACTIVE_FILTER,
  fnRef,
  OVERDUE_QUERY,
  TODAY_DUE_QUERY,
  TODAY_SCHEDULED_QUERY,
} from "../../functions/focusQueries";
import { mergedSection, singleSection, type FocusSectionData as SectionResult } from "./focusSections";

export type SectionSettings = FocusSectionData;

/** The most queries one kind runs (Today with completed tasks shown). */
export const MAX_PARTS = 3;

/** A valid query that matches nothing: fills the hook slots a kind does not use. */
export const NOTHING: CardQuery = {
  types: [TASK_TYPE],
  where: [{ fact: "season.status", op: "in", value: [] }],
};

/** The queries a section runs. A query cannot OR two facts, so Today and Next N Days run several. */
export function sectionQueries(s: SectionSettings): readonly CardQuery[] {
  switch (s.kind) {
    case "overdue":
      return [OVERDUE_QUERY];
    case "today":
      return s.showCompletedToday
        ? [
            TODAY_SCHEDULED_QUERY,
            TODAY_DUE_QUERY,
            {
              types: [TASK_TYPE],
              where: [
                { fact: "season.completedAt", op: "gte", value: fnRef("todayStart") },
                { fact: "season.completedAt", op: "lte", value: fnRef("todayEnd") },
              ],
            },
          ]
        : [TODAY_SCHEDULED_QUERY, TODAY_DUE_QUERY];
    case "upcoming": {
      const end = fnRef("daysFromNow", { days: s.horizonDays });
      return [
        {
          types: [TASK_TYPE],
          where: [
            ACTIVE_FILTER,
            { fact: "season.dueAt", op: "gt", value: fnRef("todayEnd") },
            { fact: "season.dueAt", op: "lte", value: end },
          ],
        },
        {
          types: [TASK_TYPE],
          where: [
            ACTIVE_FILTER,
            { fact: "season.scheduledAt", op: "gt", value: fnRef("todayEnd") },
            { fact: "season.scheduledAt", op: "lte", value: end },
          ],
        },
      ];
    }
    case "highPriority":
      return [
        {
          types: [TASK_TYPE],
          where: [ACTIVE_FILTER, { fact: "season.priority", op: "lte", value: 2 }],
          sort: [{ fact: "season.priority", dir: "asc" }],
        },
      ];
  }
}

/** The most rows a merged section keeps: one query page, as a single query returns. */
export const SECTION_ROWS = 100;

/**
 * A Next N Days row's date: the earliest of its due and scheduled dates after `afterMs` (the end of
 * today), which is the one that put it in the section, so a task scheduled this week shows that
 * day rather than its past due date. Without a date after `afterMs`, the earliest it has. Pure.
 */
export function upcomingDate(item: CardRead, afterMs = -Infinity): { at: number; scheduled: boolean } {
  const facts = item.summary.facts ?? {};
  const due = typeof facts["season.dueAt"] === "string" ? Date.parse(facts["season.dueAt"]) : NaN;
  const sched = typeof facts["season.scheduledAt"] === "string" ? Date.parse(facts["season.scheduledAt"]) : NaN;
  const dates = [
    { at: due, scheduled: false },
    { at: sched, scheduled: true },
  ].filter((d) => !Number.isNaN(d.at));
  const pool = dates.some((d) => d.at > afterMs) ? dates.filter((d) => d.at > afterMs) : dates;
  return pool.reduce((a, b) => (b.at < a.at ? b : a), { at: Infinity, scheduled: false });
}

/** The first `SECTION_ROWS` rows of a merged section; `count` keeps every match. */
function capped(section: SectionResult): SectionResult {
  return section.items.length > SECTION_ROWS ? { ...section, items: section.items.slice(0, SECTION_ROWS) } : section;
}

/**
 * The section from its queries' results, in `sectionQueries` order; `todayEndMs` dates the Next N
 * Days rows (`upcomingDate`).
 */
export function sectionOf(
  s: SectionSettings,
  results: readonly (CardQueryResult | Refusal)[],
  todayEndMs = -Infinity,
): SectionResult {
  switch (s.kind) {
    case "overdue":
    case "highPriority":
      return singleSection(results[0]!);
    case "today":
      return capped(
        mergedSection(results, (item) => {
          if (s.showCompletedToday) return true;
          const st = item.summary.facts?.["season.status"];
          return st !== "done" && st !== "cancelled";
        }),
      );
    case "upcoming": {
      const merged = mergedSection(results);
      const at = (item: CardRead) => upcomingDate(item, todayEndMs).at;
      return capped({ ...merged, items: [...merged.items].sort((a, b) => at(a) - at(b)) });
    }
  }
}

/** A section's settings from its own summary facts (a thumbnail gets no `data`). */
export function settingsFromFacts(facts: Readonly<Record<string, unknown>> | undefined): SectionSettings {
  const kind: FocusSectionKind = isFocusSectionKind(facts?.["season.sectionKind"])
    ? facts["season.sectionKind"]
    : "today";
  const h = facts?.["season.horizonDays"];
  return {
    kind,
    showCompletedToday: facts?.["season.showCompletedToday"] === true,
    horizonDays: typeof h === "number" ? h : 7,
  };
}
