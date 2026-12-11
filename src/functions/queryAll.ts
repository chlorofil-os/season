import {
  isRefusal,
  MAX_QUERY_LIMIT,
  queryCards,
  selectNode,
  type CardId,
  type CardNode,
  type CardQuery,
  type CardRead,
} from "@chlorofil-os/core";

/** The evaluation options of `queryCards` (the time "now" a query runs at). */
type QueryRun = Parameters<typeof queryCards>[4];

/**
 * Every match of `query` read from `scope`, for app-level code that must see all of them (the
 * reminder sync, the badge count, "Move open tasks to Inbox"). `queryCards` returns one page: 100
 * matches by default, 500 at most, and it has no offset. When one page of 500 holds them all, that
 * page is the result, in the query's own order. Otherwise the cards of the query's types inside
 * the scope are asked for by id, 500 ids at a time, and the result is in outline order: `sort` and
 * `group` do not apply across pages. A refused query gives no matches. Pure.
 */
export function queryAll(
  tree: CardNode,
  scope: CardId,
  query: CardQuery,
  run?: QueryRun,
): readonly CardRead[] {
  const first = queryCards(tree, scope, { ...query, limit: MAX_QUERY_LIMIT }, undefined, run);
  if (isRefusal(first)) return [];
  if (first.total <= first.items.length) return first.items;

  const types = query.types ? new Set(query.types) : undefined;
  const wanted = query.ids ? new Set(query.ids) : undefined;
  const ids: CardId[] = [];
  const collect = (node: CardNode): void => {
    for (const child of node.children) {
      if ((!types || types.has(child.type)) && (!wanted || wanted.has(child.id))) ids.push(child.id);
      collect(child);
    }
  };
  const base = selectNode(tree, query.under ?? scope);
  if (base) collect(base);

  const all: CardRead[] = [];
  for (let at = 0; at < ids.length; at += MAX_QUERY_LIMIT) {
    const page = queryCards(
      tree,
      scope,
      { ...query, ids: ids.slice(at, at + MAX_QUERY_LIMIT), limit: MAX_QUERY_LIMIT },
      undefined,
      run,
    );
    if (!isRefusal(page)) all.push(...page.items);
  }
  return all;
}
