import type { CardRead } from "@chlorofil-os/core";
import { localIsoWithOffset } from "../../localIso";
import { AlertCircle, CalendarDays, Flame, Sun } from "lucide-react";
import type { FocusSectionKind } from "../../card-types/focusSection";
import { EMPTY } from "../../strings";
import type { SectionSettings } from "../focus/sectionQueries";

/** The icon a section of `kind` shows beside its title. */
export function SectionIcon({ kind }: { readonly kind: FocusSectionKind }) {
  switch (kind) {
    case "overdue":
      return <AlertCircle className="h-4 w-4 shrink-0 text-red-600" />;
    case "today":
      return <Sun className="h-4 w-4 shrink-0 text-amber-500" />;
    case "upcoming":
      return <CalendarDays className="h-4 w-4 shrink-0 text-sky-600" />;
    case "highPriority":
      return <Flame className="h-4 w-4 shrink-0 text-orange-600" />;
  }
}

/** What an empty section says (Section 6.6 of the LLD). */
export function sectionEmptyText(s: SectionSettings): string {
  switch (s.kind) {
    case "overdue":
      return EMPTY.focusOverdue;
    case "today":
      return EMPTY.focusToday;
    case "upcoming":
      return EMPTY.focusUpcoming(s.horizonDays);
    case "highPriority":
      return EMPTY.focusHighPriority;
  }
}

/** A task row's priority, status and due day (the viewer's local `YYYY-MM-DD`, as the Table shows). */
export function rowFacts(item: CardRead): { priority: number; done: boolean; dueDay: string | null } {
  const facts = item.summary.facts ?? {};
  const dueAt = typeof facts["season.dueAt"] === "string" ? Date.parse(facts["season.dueAt"]) : NaN;
  return {
    priority: typeof facts["season.priority"] === "number" ? facts["season.priority"] : 3,
    done: facts["season.status"] === "done",
    dueDay: Number.isNaN(dueAt) ? null : localIsoWithOffset(new Date(dueAt)).slice(0, 10),
  };
}

/** Overdue tasks are the one count drawn in the danger colour. */
export function countTone(kind: FocusSectionKind, count: number): string {
  return kind === "overdue" && count > 0 ? "text-red-600 dark:text-red-400" : "text-foreground";
}
