/**
 * Shared headless runtime for the registry-level integration tests (`*.test.ts` in this folder).
 * Not a test file itself: vitest only collects `*.test.ts`.
 *
 * Every registration (and every global or env override) a test makes is pushed onto `cleanups`
 * as soon as it is made; each test file calls `afterEach(runCleanups)`, which undoes them in
 * reverse order, so a throw part-way through a test still leaves the next test a clean registry.
 * Vitest gives every test file its own module instance, so `cleanups` is per file.
 */
import {
  createAuditLog,
  createCommandRegistry,
  createStore,
  getCardType,
  initialStateFor,
  isRefusal,
  liveChildren,
  queryCards,
  reducer,
  registerCardType,
  registerCardTypeTools,
  registerFunction,
  registerWorkspaceTools,
  ROOT_ID,
  type CardNode,
  type CardQuery,
  type CardRead,
  type CardTypeDef,
  type WorkspaceToolHooks,
} from "@chlorofil-os/core";
import {
  assistantType,
  containerType,
  fileType,
  linkType,
  noteType,
  queryType,
  templatesType,
  trashType,
} from "@chlorofil-os/react";
import { registerSeasonCardTypes } from "../card-types";
import { registerSeasonFunctions } from "../functions/dateFunctions";

/** Built-in types the seed and the Season types' `acceptsChildren` refer to. */
const BUILT_IN_TYPES: readonly CardTypeDef[] = [
  containerType,
  noteType,
  linkType,
  fileType,
  queryType,
  templatesType,
  trashType,
  assistantType,
] as readonly CardTypeDef[];

export const cleanups: (() => void)[] = [];

export function runCleanups(): void {
  const errors: unknown[] = [];
  while (cleanups.length > 0) {
    try {
      cleanups.pop()?.();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, "test cleanup failed");
}

/** Navigation hooks for `workspace.nav.*` (back/forward); a headless runtime has no history stack. */
const NAV_HISTORY: WorkspaceToolHooks["history"] = {
  back: () => {},
  forward: () => {},
  canGoBack: () => false,
  canGoForward: () => false,
};

/**
 * A store + command registry with the built-in and Season types, the Season functions, the
 * workspace tools (incl. `workspace.undo`, which reverses the newest entry of `audit`) and the
 * card-type tools. `registry.callTool` records audit entries, as the mounted app does.
 */
export function createTestRuntime() {
  for (const def of BUILT_IN_TYPES) {
    if (!getCardType(def.type)) cleanups.push(registerCardType(def));
  }
  cleanups.push(registerSeasonFunctions(registerFunction));
  cleanups.push(registerSeasonCardTypes());

  const containerDef = getCardType("container");
  if (!containerDef) throw new Error("Built-in container type not registered");

  const store = createStore(reducer, initialStateFor(containerDef));
  const audit = createAuditLog();
  const registry = createCommandRegistry(store, {
    audit,
    now: () => new Date("2026-06-15T12:00:00.000Z"),
  });

  cleanups.push(
    registerWorkspaceTools(registry, {
      audit,
      history: NAV_HISTORY,
      copyLink: async (id) => ({ url: id, copied: false }),
    }),
  );
  cleanups.push(registerCardTypeTools(registry));

  return { store, registry, audit };
}

export type TestRuntime = ReturnType<typeof createTestRuntime>;

/** The live child of `parent` titled `title`; throws when there is none. */
export function childTitled(parent: CardNode, title: string): CardNode {
  const node = liveChildren(parent).find((c) => c.title === title);
  if (!node) throw new Error(`No live child "${title}" under "${parent.title}"`);
  return node;
}

/** `queryCards` from the root (the seeded Focus's `readScope: "parent"`), refusals thrown. */
export function queryFromRoot(tree: CardNode, query: CardQuery): readonly CardRead[] {
  const res = queryCards(tree, ROOT_ID, query);
  if (isRefusal(res)) throw new Error(`queryCards refused: ${JSON.stringify(res)}`);
  return res.items;
}

/** Node global; the project has no @types/node. */
declare const process: { env: { TZ?: string } };

/** Overrides `process.env.TZ` until cleanup (Node re-reads TZ on assignment). */
export function useTimeZone(tz: string): void {
  const prev = process.env.TZ;
  process.env.TZ = tz;
  cleanups.push(() => {
    if (prev === undefined) delete process.env.TZ;
    else process.env.TZ = prev;
  });
}
