/**
 * Focus sections from `useCardQuery` results (LLD §6.2 FocusFull). A query returns at most one
 * page (`QUERY_LIMIT`, 100) and a view has no paging (ChloroFilOS `CardQuery` has no offset or cursor), so a section
 * keeps the page it got and counts honestly: a single query knows its uncut `total`; merged
 * queries know only a lower bound once any part was cut, shown as "N+".
 */
import { isRefusal, type CardQueryResult, type CardRead, type Refusal } from "@chlorofil-os/core";
import { FOCUS_MORE } from "../../strings";

export interface FocusSectionData {
  /** The matches loaded, in order. */
  readonly items: readonly CardRead[];
  /** How many match: exact unless `more`, then a lower bound. */
  readonly count: number;
  /** A merged part was cut, so matches beyond `count` exist. */
  readonly more: boolean;
}

type Result = CardQueryResult | Refusal;

const EMPTY_SECTION: FocusSectionData = { items: [], count: 0, more: false };

export function singleSection(res: Result): FocusSectionData {
  if (isRefusal(res)) return EMPTY_SECTION;
  return { items: res.items, count: res.total, more: false };
}

/** Merged by `meta.id` in order, then filtered by `keep`. */
export function mergedSection(
  results: readonly Result[],
  keep: (item: CardRead) => boolean = () => true,
): FocusSectionData {
  const seen = new Set<string>();
  const items: CardRead[] = [];
  let more = false;
  for (const res of results) {
    if (isRefusal(res)) continue;
    if (res.total > res.items.length) more = true;
    for (const item of res.items) {
      if (seen.has(item.meta.id)) continue;
      seen.add(item.meta.id);
      if (keep(item)) items.push(item);
    }
  }
  return { items, count: items.length, more };
}

export function countLabel(section: FocusSectionData): string {
  return section.more ? `${section.count}+` : String(section.count);
}

/** The line under a section that does not list every match, or `null`. */
export function moreNote(section: FocusSectionData): string | null {
  if (section.more) return FOCUS_MORE.unknown(section.items.length);
  if (section.count > section.items.length) return FOCUS_MORE.of(section.items.length, section.count);
  return null;
}
