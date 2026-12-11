import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { FOCUS_SECTION_TEXT } from "../../strings";
import { countLabel } from "../focus/focusSections";
import { settingsFromFacts } from "../focus/sectionQueries";
import { useDayTick, useFocusSection } from "../focus/useFocusSection";
import { countTone, rowFacts, SectionIcon, sectionEmptyText } from "./SectionParts";

/** Height of the count line and of one title line, in px (`text-2xl` and `text-xs` with gaps). */
const COUNT_PX = 40;
const ROW_PX = 18;

/**
 * A section tile: the shell's header already shows the title, so the body is the count and as many
 * task titles as the tile holds (`ctx.tile`), with "+N more" for the rest.
 */
function FocusSectionThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  useDayTick(ctx);
  const settings = settingsFromFacts(ctx.summary.facts);
  const section = useFocusSection(ctx, settings);
  // Lines below the count; when not every task fits, the last line is "+N more".
  const lines = ctx.tile ? Math.max(1, Math.floor((ctx.tile.height - COUNT_PX) / ROW_PX)) : 5;
  const all = !section.more && section.items.length <= lines;
  const shown = section.items.slice(0, all ? lines : lines - 1);
  const rest = section.count - shown.length;

  return (
    <div className="flex h-full min-w-0 flex-col gap-1.5 px-2 pb-2 text-sm">
      <div className="flex items-center gap-2">
        <SectionIcon kind={settings.kind} />
        <span className={`text-2xl font-semibold tabular-nums ${countTone(settings.kind, section.count)}`}>
          {countLabel(section)}
        </span>
      </div>
      {shown.length === 0 && rest === 0 ? (
        <p className="text-xs text-muted-foreground">{sectionEmptyText(settings)}</p>
      ) : (
        <ul className="min-w-0 space-y-0.5 text-xs">
          {shown.map((item) => (
            <li
              key={item.meta.id}
              className={rowFacts(item).done ? "truncate text-muted-foreground line-through" : "truncate"}
            >
              {item.meta.title}
            </li>
          ))}
          {(rest > 0 || section.more) && (
            <li className="text-muted-foreground">{FOCUS_SECTION_TEXT.more(section.more ? `${rest}+` : rest)}</li>
          )}
        </ul>
      )}
    </div>
  );
}

export default fromReact(FocusSectionThumbnail);
