/**
 * The seeded starter workspace, row by row against LLD §7.1 (SPECS §4.4), and `seedIfEmpty`
 * against a stub mount (LLD §8 "Integration": seed against a root with no children; a second
 * boot seeds nothing).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ASSISTANT_TYPE,
  getCardType,
  liveChildren,
  ROOT_ID,
  TEMPLATES_TYPE,
  TRASH_TYPE,
  type CardNode,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import {
  CHECKITEM_TYPE,
  CYCLE_TYPE,
  FOCUS_TYPE,
  LIST_TYPE,
  ME_TYPE,
  TASK_TYPE,
} from "../card-types";
import { resolveInboxId, seedIfEmpty, seedSeasonWorkspace } from "../seed";
import {
  childTitled,
  cleanups,
  createTestRuntime,
  queryFromRoot,
  runCleanups,
  useTimeZone,
} from "./testRuntime";

afterEach(runCleanups);

/** Fakes only `Date` (timers stay real, so the async seed still runs) at `instant`, until cleanup. */
function freezeClock(instant: Date): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(instant);
  cleanups.push(() => vi.useRealTimers());
}

function defaultDataOf(type: string): unknown {
  const def = getCardType(type);
  if (!def) throw new Error(`Type ${type} not registered`);
  return def.defaultData?.();
}

/** YYYY-MM-DD of `d`'s local calendar day (independent of seed.ts's own helper). */
function localDay(d: Date): string {
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n, i) => String(n).padStart(i === 0 ? 4 : 2, "0"))
    .join("-");
}

const TASK_DEFAULTS = () => defaultDataOf(TASK_TYPE) as Record<string, unknown>;

/**
 * Asserts every row of LLD §7.1 against `root`. `expected` is the local calendar day the seed ran
 * on (`today`), today + 90 days, and the instant of local 23:59:59.999 on `today`.
 */
function expectSeedTable(
  root: CardNode,
  expected: { readonly today: string; readonly endDate: string; readonly dueIso: string },
  options: { readonly me?: boolean } = {},
): void {
  const top = liveChildren(root);
  expect(top.map((c) => [c.type, c.title])).toEqual([
    [FOCUS_TYPE, "Focus"],
    [LIST_TYPE, "Inbox"],
    [CYCLE_TYPE, "Current Season"],
    ["query", "High Priority"],
    ["query", "Completed"],
    [TEMPLATES_TYPE, "Templates"],
    [ASSISTANT_TYPE, "Assistant"],
    [TRASH_TYPE, "Trash"],
    // A backend seed ends with the Me card (LLD §7.4); the local seed has none.
    ...(options.me ? [[ME_TYPE, "Me"]] : []),
  ]);

  // 1. Focus
  const focus = childTitled(root, "Focus");
  expect(focus.data).toEqual({ showCompletedToday: false, horizonDays: 7 });
  expect(liveChildren(focus).map((c) => [c.type, c.title, c.data])).toEqual([
    ["season-focus-section", "Overdue", { kind: "overdue", showCompletedToday: false, horizonDays: 7 }],
    ["season-focus-section", "Today", { kind: "today", showCompletedToday: false, horizonDays: 7 }],
    ["season-focus-section", "Next 7 Days", { kind: "upcoming", showCompletedToday: false, horizonDays: 7 }],
    [
      "season-focus-section",
      "High Priority",
      { kind: "highPriority", showCompletedToday: false, horizonDays: 7 },
    ],
  ]);

  // 2. Inbox, found by its flag
  const inbox = childTitled(root, "Inbox");
  expect(inbox.data).toEqual({ description: "Quick capture", defaultLayout: "list", inbox: true });
  expect(resolveInboxId(root)).toBe(inbox.id);

  // 2a-c
  const inboxTasks = liveChildren(inbox);
  expect(inboxTasks.map((c) => [c.type, c.title])).toEqual([
    [TASK_TYPE, "Try the quick-add shortcut"],
    [TASK_TYPE, "Zoom into a task"],
    [TASK_TYPE, "Plan your Season"],
  ]);
  expect(inboxTasks[0]?.data).toEqual(TASK_DEFAULTS());
  expect(inboxTasks[1]?.data).toEqual(TASK_DEFAULTS());
  expect(inboxTasks[2]?.data).toEqual({ ...TASK_DEFAULTS(), dueAt: expected.dueIso });
  // 2c's dueAt is an instant equal to local end of `today`
  expect(Date.parse((inboxTasks[2]?.data as { dueAt: string }).dueAt)).toBe(
    Date.parse(expected.dueIso),
  );

  // 3. Current Season
  const cycle = childTitled(root, "Current Season");
  expect(cycle.data).toEqual({
    phase: "active",
    startDate: expected.today,
    endDate: expected.endDate,
    goal: "",
    defaultLayout: "grid",
  });
  const lists = liveChildren(cycle);
  expect(lists.map((c) => [c.type, c.title])).toEqual([
    [LIST_TYPE, "Personal"],
    [LIST_TYPE, "Work"],
  ]);
  // 3a / 3b
  expect(lists[0]?.data).toEqual({ description: "", defaultLayout: "list" });
  expect(lists[1]?.data).toEqual({ description: "", defaultLayout: "board" });
  // 3c / 3d: one sample task each, default data, priority 2 on the Work task
  const personalTasks = liveChildren(lists[0]!);
  const workTasks = liveChildren(lists[1]!);
  expect(personalTasks).toHaveLength(1);
  expect(workTasks).toHaveLength(1);
  expect(personalTasks[0]?.type).toBe(TASK_TYPE);
  expect(personalTasks[0]?.data).toEqual(TASK_DEFAULTS());
  expect(workTasks[0]?.type).toBe(TASK_TYPE);
  expect(workTasks[0]?.data).toEqual({ ...TASK_DEFAULTS(), priority: 2 });
  // Only one Inbox: neither Personal nor Work carries the flag
  for (const list of lists) expect((list.data as { inbox?: unknown }).inbox).toBeUndefined();

  // 4. Both saved views, under the root so they read the whole workspace
  expect(childTitled(root, "High Priority").data).toEqual({
    types: [TASK_TYPE],
    where: [
      { fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] },
      { fact: "season.priority", op: "lte", value: 2 },
    ],
    sort: [{ fact: "season.priority", dir: "asc" }],
    layout: "list",
  });
  expect(childTitled(root, "Completed").data).toEqual({
    types: [TASK_TYPE],
    where: [{ fact: "season.status", op: "eq", value: "done" }],
    sort: [{ fact: "season.completedAt", dir: "desc" }],
    layout: "list",
  });

  // 5. Templates and their children
  const templates = childTitled(root, "Templates");
  expect(templates.data).toEqual({});
  expect(liveChildren(templates).map((c) => [c.type, c.title])).toEqual([
    [TASK_TYPE, "Weekly Review"],
    [TASK_TYPE, "Feature Task"],
  ]);
  const weekly = childTitled(templates, "Weekly Review");
  expect(weekly.data).toEqual(TASK_DEFAULTS());
  expect(liveChildren(weekly).map((c) => [c.type, c.title])).toEqual([
    [CHECKITEM_TYPE, "Clear Inbox"],
    [CHECKITEM_TYPE, "Review overdue tasks"],
    [CHECKITEM_TYPE, "Plan next week's priorities"],
  ]);
  const feature = childTitled(templates, "Feature Task");
  expect(feature.data).toEqual(TASK_DEFAULTS());
  expect(liveChildren(feature).map((c) => [c.type, c.title])).toEqual([
    [TASK_TYPE, "Spec"],
    [TASK_TYPE, "Implement"],
    [TASK_TYPE, "Test"],
    [TASK_TYPE, "Ship"],
  ]);
  for (const step of liveChildren(feature)) expect(step.data).toEqual(TASK_DEFAULTS());

  // 6 / 7. Assistant and Trash: type default data, no children
  expect(childTitled(root, "Assistant").data).toEqual(defaultDataOf(ASSISTANT_TYPE));
  expect(childTitled(root, "Trash").data).toEqual(defaultDataOf(TRASH_TYPE));
  expect(liveChildren(childTitled(root, "Trash"))).toEqual([]);

  // Queries skip template descendants: only the 5 live sample tasks are visible
  expect(
    queryFromRoot(root, { types: [TASK_TYPE] })
      .map((i) => i.meta.title)
      .sort(),
  ).toEqual(
    [
      "Define top Season milestone",
      "Plan your Season",
      "Set up personal routines",
      "Try the quick-add shortcut",
      "Zoom into a task",
    ].sort(),
  );
}

/** `date`'s local UTC offset as `±hh:mm`, written independently of src/localIso.ts. */
function offsetOf(date: Date): string {
  const m = -date.getTimezoneOffset();
  const abs = Math.abs(m);
  return `${m >= 0 ? "+" : "-"}${String(Math.trunc(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

describe("seedSeasonWorkspace (LLD §7.1)", () => {
  it("creates every seeded row with its type, parent, title and data, dated from the local today", async () => {
    // Whatever TZ the runner has; the expected values come from an independent local-day helper.
    const now = new Date(2026, 5, 15, 10, 30); // local 2026-06-15 10:30
    freezeClock(now);
    const rt = createTestRuntime();

    await seedSeasonWorkspace(rt.registry);

    expectSeedTable(rt.store.getState().tree, {
      today: localDay(now),
      endDate: localDay(new Date(2026, 5, 15 + 90)),
      dueIso: `${localDay(now)}T23:59:59.999${offsetOf(new Date(2026, 5, 15, 23, 59, 59, 999))}`,
    });
  });

  it("uses the local calendar day, not the UTC one, east of UTC", async () => {
    useTimeZone("Asia/Kolkata"); // +05:30, no DST
    // 02:00 local on 2026-06-15 is still 2026-06-14 in UTC
    freezeClock(new Date("2026-06-14T20:30:00.000Z"));
    const rt = createTestRuntime();

    await seedSeasonWorkspace(rt.registry);

    expectSeedTable(rt.store.getState().tree, {
      today: "2026-06-15",
      endDate: "2026-09-13",
      dueIso: "2026-06-15T23:59:59.999+05:30", // the instant 2026-06-15T18:29:59.999Z
    });
  });

  it("uses the local calendar day west of UTC, with +90 days crossing a DST change", async () => {
    useTimeZone("America/New_York"); // EST -05:00 until 2026-03-08, then EDT -04:00
    // 21:00 local on 2026-03-01 is already 2026-03-02 in UTC
    freezeClock(new Date("2026-03-02T02:00:00.000Z"));
    const rt = createTestRuntime();

    await seedSeasonWorkspace(rt.registry);

    expectSeedTable(rt.store.getState().tree, {
      today: "2026-03-01",
      endDate: "2026-05-30",
      dueIso: "2026-03-01T23:59:59.999-05:00", // the instant 2026-03-02T04:59:59.999Z, a UTC day later
    });
  });
});

describe("seedIfEmpty (LLD §7.1 backend workspaces)", () => {
  /** A mount whose store/commands appear only after `attach()`, like a booting `mountChlorofil`. */
  function stubMount(rt: ReturnType<typeof createTestRuntime>) {
    const mount: { store: unknown; commands: unknown } = { store: undefined, commands: undefined };
    return {
      mount: mount as unknown as ChlorofilMount,
      attach: () => {
        mount.store = rt.store;
        mount.commands = rt.registry;
      },
    };
  }

  /** requestAnimationFrame backed by real timers (the tests run in Node). */
  function stubAnimationFrame(): void {
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) =>
      setTimeout(() => cb(Date.now()), 1) as unknown as number,
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) =>
      clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    );
    cleanups.push(() => vi.unstubAllGlobals());
  }

  /** What the save loop and the backend adapter report to the store (`setSyncStatus`). */
  function reportSync(
    rt: ReturnType<typeof createTestRuntime>,
    state: "saved" | "syncing" | "offline",
    roles?: Record<string, "owner" | "editor" | "viewer" | null>,
  ): void {
    rt.store.dispatch({
      type: "setSyncStatus",
      status: {
        state,
        pending: state === "syncing" ? 1 : 0,
        conflicts: [],
        ...(roles ? { access: { roles } } : {}),
      },
    });
  }

  const OWNER = { [ROOT_ID]: "owner" } as const;

  const titles = (rt: ReturnType<typeof createTestRuntime>) =>
    liveChildren(rt.store.getState().tree).map((c) => c.title);
  const settle = () => new Promise((r) => setTimeout(r, 40));

  const countCards = (node: CardNode): number =>
    1 + node.children.reduce((n, c) => n + countCards(c), 0);

  it("waits for the store, seeds an empty root once, and a second call seeds nothing", async () => {
    stubAnimationFrame();
    const now = new Date(2026, 5, 15, 10, 30);
    freezeClock(now);
    const rt = createTestRuntime();
    const { mount, attach } = stubMount(rt);

    expect(liveChildren(rt.store.getState().tree)).toEqual([]);
    cleanups.push(seedIfEmpty(mount));

    // Not booted yet: nothing can be seeded, and seedIfEmpty keeps polling instead of giving up.
    await new Promise((r) => setTimeout(r, 20));
    expect(liveChildren(rt.store.getState().tree)).toEqual([]);

    attach();
    reportSync(rt, "saved", OWNER);
    await vi.waitFor(() => {
      expect(liveChildren(rt.store.getState().tree).map((c) => c.title)).toContain("Me");
    });

    const seeded = rt.store.getState().tree;
    expectSeedTable(
      seeded,
      {
        today: localDay(now),
        endDate: localDay(new Date(2026, 5, 15 + 90)),
        dueIso: `${localDay(now)}T23:59:59.999${offsetOf(new Date(2026, 5, 15, 23, 59, 59, 999))}`,
      },
      { me: true },
    );
    // These seed calls go through the mount's registry, so they are audited (unlike MountOptions.seed).
    expect(rt.audit.getEntries().length).toBeGreaterThan(0);

    // Second boot: the root has live children, so nothing is created.
    const cardsAfterFirst = countCards(seeded);
    const auditAfterFirst = rt.audit.getEntries().length;
    cleanups.push(seedIfEmpty(mount));
    await new Promise((r) => setTimeout(r, 50));
    expect(countCards(rt.store.getState().tree)).toBe(cardsAfterFirst);
    expect(rt.audit.getEntries().length).toBe(auditAfterFirst);
    expect(rt.store.getState().tree.id).toBe(ROOT_ID);
  });

  /** A `document` whose stage heading records each focus, with the root's child count at the time. */
  function stubDocument(rt: ReturnType<typeof createTestRuntime>, activeElement: unknown) {
    const body = {};
    const focused: { id: string; childrenAtFocus: number }[] = [];
    vi.stubGlobal("document", {
      body,
      activeElement: activeElement === "body" ? body : activeElement,
      getElementById: (id: string) => ({
        focus: () =>
          focused.push({ id, childrenAtFocus: liveChildren(rt.store.getState().tree).length }),
      }),
    });
    return focused;
  }

  it("focuses the stage heading before seeding when nothing has focus", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const focused = stubDocument(rt, "body");
    const { mount, attach } = stubMount(rt);
    attach();
    reportSync(rt, "saved", OWNER);
    cleanups.push(seedIfEmpty(mount));

    await vi.waitFor(() => expect(titles(rt)).toContain("Trash"));
    expect(focused).toEqual([{ id: "chlorofil-stage-title", childrenAtFocus: 0 }]);
  });

  it("leaves focus alone when an element already has it", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const focused = stubDocument(rt, { tagName: "BUTTON" });
    const { mount, attach } = stubMount(rt);
    attach();
    reportSync(rt, "saved", OWNER);
    cleanups.push(seedIfEmpty(mount));

    await vi.waitFor(() => expect(titles(rt)).toContain("Trash"));
    expect(focused).toEqual([]);
  });

  it("waits until the save loop has reported the workspace saved", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const { mount, attach } = stubMount(rt);
    attach();
    cleanups.push(seedIfEmpty(mount));

    // The store is there but nothing has reported a status: the save loop is not attached yet,
    // so a seed now would never be saved.
    await settle();
    expect(titles(rt)).toEqual([]);

    reportSync(rt, "syncing", OWNER);
    await settle();
    expect(titles(rt)).toEqual([]);
    reportSync(rt, "offline", OWNER);
    await settle();
    expect(titles(rt)).toEqual([]);

    reportSync(rt, "saved", OWNER);
    await vi.waitFor(() => expect(titles(rt)).toContain("Trash"));
  });

  it("waits until the caller's role on the root is known to allow writes", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const { mount, attach } = stubMount(rt);
    attach();
    cleanups.push(seedIfEmpty(mount));

    // A sharing backend: the roles arrive after the first status. Until then the root reads as
    // view-only and the seed's first write would be refused.
    reportSync(rt, "saved", {});
    await settle();
    expect(titles(rt)).toEqual([]);

    // A status without roles says nothing about the caller's rights either.
    reportSync(rt, "saved");
    await settle();
    expect(titles(rt)).toEqual([]);

    reportSync(rt, "saved", OWNER);
    await vi.waitFor(() => expect(titles(rt)).toContain("Trash"));
  });

  it("never seeds a workspace the caller may only view", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const { mount, attach } = stubMount(rt);
    attach();
    cleanups.push(seedIfEmpty(mount));

    reportSync(rt, "saved", { [ROOT_ID]: "viewer" });
    await settle();
    expect(titles(rt)).toEqual([]);
  });

  it("seeds once even when more statuses follow", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const { mount, attach } = stubMount(rt);
    attach();
    cleanups.push(seedIfEmpty(mount));

    reportSync(rt, "saved", OWNER);
    reportSync(rt, "saved", { ...OWNER });
    await vi.waitFor(() => expect(titles(rt)).toContain("Trash"));
    reportSync(rt, "saved", OWNER);
    await settle();
    expect(titles(rt).filter((t) => t === "Inbox")).toHaveLength(1);
  });

  it("adds only the Me card to a root that already has cards", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const created = await rt.registry.callTool(
      "workspace.card.create",
      { parentId: ROOT_ID, type: LIST_TYPE, title: "My list" },
      "ui",
    );
    expect(created.isError).toBeFalsy();
    const { mount, attach } = stubMount(rt);
    attach();

    cleanups.push(seedIfEmpty(mount));
    reportSync(rt, "saved", OWNER);
    await new Promise((r) => setTimeout(r, 50));

    await vi.waitFor(() => {
      expect(liveChildren(rt.store.getState().tree).map((c) => c.title)).toEqual(["My list", "Me"]);
    });
    expect(liveChildren(rt.store.getState().tree)[1]?.type).toBe(ME_TYPE);
  });

  it("leaves a Me card the user moved to the trash there", async () => {
    stubAnimationFrame();
    const rt = createTestRuntime();
    const create = (type: string, title: string) =>
      rt.registry.callTool("workspace.card.create", { parentId: ROOT_ID, type, title }, "ui");
    expect((await create(TRASH_TYPE, "Trash")).isError).toBeFalsy();
    const me = await create(ME_TYPE, "Me");
    const meId = (me.structuredContent as { id: string }).id;
    expect((await rt.registry.callTool("workspace.card.trash", { cardId: meId }, "ui")).isError).toBeFalsy();
    const { mount, attach } = stubMount(rt);
    attach();

    cleanups.push(seedIfEmpty(mount));
    reportSync(rt, "saved", OWNER);
    await new Promise((r) => setTimeout(r, 50));

    expect(liveChildren(rt.store.getState().tree).map((c) => c.title)).toEqual(["Trash"]);
  });
});
