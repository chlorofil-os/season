import { fromReact, useLayoutMount } from "@chlorofil-os/react";
import type { FullContext } from "@chlorofil-os/core";
import { Sun } from "lucide-react";
import type { FocusData } from "../../card-types/focus";
import {
  FOCUS_SECTION_KINDS,
  FOCUS_SECTION_TYPE,
  focusSectionTitle,
  type FocusSectionData,
} from "../../card-types/focusSection";
import { FOCUS_SECTION_TEXT } from "../../strings";
import { reportRefusal } from "../shared/actionResult";
import { editLock } from "../shared/editLock";
import { EmptyHint } from "../shared/EmptyHint";
import { LockedHint } from "../shared/LockedHint";

/**
 * Focus shows its sections as tiles (LLD §6.2); each section card runs its own queries, and opening
 * one lists all its tasks. A Focus without sections (seeded before sections were cards, or emptied
 * by the user) offers the four defaults, carrying over Focus's old settings.
 */
function FocusFull({ ctx }: { readonly ctx: FullContext<FocusData> }) {
  const { data } = ctx;
  const { locked, disabled } = editLock(ctx);
  // Narrower than the 288px default column, so the four sections share one row on a desktop stage
  // (columns = floor((width + gap) / (column + gap))) and stack on a phone.
  const containerRef = useLayoutMount(ctx, {
    source: "children",
    layout: "grid",
    options: { column: 228, gap: 16 },
  });

  const addDefaults = () => {
    for (const kind of FOCUS_SECTION_KINDS) {
      const section: FocusSectionData = {
        kind,
        showCompletedToday: data.showCompletedToday,
        horizonDays: data.horizonDays,
      };
      const added = ctx.addChild(FOCUS_SECTION_TYPE, section, {
        title: focusSectionTitle(kind, data.horizonDays),
      });
      if (typeof added !== "string") {
        reportRefusal(ctx, added);
        return;
      }
    }
  };

  return (
    <div className="flex h-full flex-col gap-4 p-4 sm:p-6">
      {locked && <LockedHint />}
      <div className="flex items-center gap-2">
        <Sun className="h-5 w-5 text-amber-500" />
        <h2 className="text-lg font-semibold">{ctx.meta.title}</h2>
      </div>

      {ctx.meta.childCount === 0 && (
        <div className="flex flex-col items-center gap-3">
          <EmptyHint text={FOCUS_SECTION_TEXT.noSections} />
          {!disabled && (
            <button
              type="button"
              onClick={addDefaults}
              className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90"
            >
              {FOCUS_SECTION_TEXT.addDefaults}
            </button>
          )}
        </div>
      )}

      <div ref={containerRef} className="min-h-[200px] flex-1" />
    </div>
  );
}

export default fromReact(FocusFull);
