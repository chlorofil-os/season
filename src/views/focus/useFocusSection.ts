import { useEffect, useState } from "react";
import { useCardQuery } from "@chlorofil-os/react";
import type { ReadContext } from "@chlorofil-os/core";
import type { FocusSectionData as SectionResult } from "./focusSections";
import { MAX_PARTS, NOTHING, sectionOf, sectionQueries, type SectionSettings } from "./sectionQueries";

/**
 * Runs a section's queries in its read scope. Always three `useCardQuery` calls, so a change of
 * kind keeps the hook order; the slots a kind does not use run `NOTHING`.
 */
export function useFocusSection(ctx: ReadContext, s: SectionSettings): SectionResult {
  const queries = sectionQueries(s);
  const r0 = useCardQuery(ctx, queries[0] ?? NOTHING);
  const r1 = useCardQuery(ctx, queries[1] ?? NOTHING);
  const r2 = useCardQuery(ctx, queries[2] ?? NOTHING);
  return sectionOf(s, [r0, r1, r2].slice(0, Math.min(queries.length, MAX_PARTS)), todayEndMs(ctx));
}

/** The end of today as the queries see it (`season.todayEnd`), in ms; `-Infinity` if unknown. */
export function todayEndMs(ctx: ReadContext): number {
  const endIso = ctx.evaluate({ fn: "season.todayEnd", args: {} });
  const endMs = typeof endIso === "string" ? Date.parse(endIso) : NaN;
  return Number.isNaN(endMs) ? -Infinity : endMs;
}

/**
 * Re-renders at the next local midnight, so Today and Next N Days move to the new day in a view
 * left open overnight (`ctx.watch` fires only on workspace changes).
 */
export function useDayTick(ctx: ReadContext): void {
  const [dayTick, setDayTick] = useState(0);
  useEffect(() => {
    const endMs = todayEndMs(ctx);
    if (endMs === -Infinity) return;
    const delay = Math.max(1000, endMs + 1 - Date.now());
    const id = window.setTimeout(() => setDayTick((t) => t + 1), delay);
    return () => window.clearTimeout(id);
  }, [ctx, dayTick]);
}
