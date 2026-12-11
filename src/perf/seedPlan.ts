import { CHECKITEM_TYPE, type CheckItemData } from "../card-types/checkitem";
import { CYCLE_TYPE, type CycleData } from "../card-types/cycle";
import { LIST_TYPE, type ListData } from "../card-types/list";
import { LIST_LAYOUTS, type TaskPriority, type TaskStatus } from "../card-types/shared";
import { TASK_TYPE, type TaskData } from "../card-types/task";

/**
 * How much the performance seed creates (`scripts/perf-seed.ts`). Every Season holds
 * `listsPerSeason` lists, every list `tasksPerList` tasks, and every one of those tasks
 * `subtasksPerTask` subtasks and `checkitemsPerTask` checklist items.
 */
export interface PerfSeedOptions {
  readonly seasons: number;
  readonly listsPerSeason: number;
  readonly tasksPerList: number;
  readonly subtasksPerTask: number;
  readonly checkitemsPerTask: number;
  /** Same seed and counts: the same ids and content, so a second run creates nothing new. */
  readonly seed: number;
  /** Due, scheduled and completed times are spread around this instant. */
  readonly now: Date;
  /** The order key of the root's last child, so the Seasons land after it; null for an empty root. */
  readonly afterOrderKey: string | null;
}

/** One card to create, in the wire form of the ChloroFilOS contract's `CardCreate`. */
export interface PlannedCard {
  readonly id: string;
  readonly parentId: string;
  readonly orderKey: string;
  readonly type: string;
  readonly title: string;
  readonly autoTitle: false;
  readonly data: CycleData | ListData | TaskData | CheckItemData;
}

const ROOT = "root";
const DAY_MS = 86_400_000;
const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const STATUS_WEIGHTS: readonly (readonly [TaskStatus, number])[] = [
  ["todo", 40],
  ["in_progress", 20],
  ["blocked", 10],
  ["done", 25],
  ["cancelled", 5],
];
const TAGS = ["backend", "frontend", "design", "research", "bug", "docs", "ops", "review"] as const;
const VERBS = ["Draft", "Review", "Fix", "Ship", "Plan", "Measure", "Refactor", "Test"] as const;
const NOUNS = ["onboarding", "billing", "search", "sync", "reports", "sharing", "reminders", "import"] as const;
const SENTENCE = "Check the edge cases, note what changed, and link the follow-up.";

/** A seeded generator of numbers in [0, 1) (mulberry32). */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * The order key of sibling number `index`: four base-62 digits and a closing `V`, so keys sort in
 * byte order by index and never end in `0` (ChloroFilOS contract, order keys).
 */
function siblingKey(index: number): string {
  let digits = "";
  let rest = index;
  for (let i = 0; i < 4; i += 1) {
    digits = BASE62.charAt(rest % 62) + digits;
    rest = Math.floor(rest / 62);
  }
  return `${digits}V`;
}

function assertCount(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a whole number of zero or more, got ${value}`);
  }
}

/**
 * Plans the performance seed: Seasons under the root, lists under them, tasks under the lists, and
 * subtasks and checklist items under those tasks. Parents come before their children. Pure: the
 * same options give the same plan.
 */
export function planPerfSeed(options: PerfSeedOptions): PlannedCard[] {
  assertCount("seasons", options.seasons);
  assertCount("listsPerSeason", options.listsPerSeason);
  assertCount("tasksPerList", options.tasksPerList);
  assertCount("subtasksPerTask", options.subtasksPerTask);
  assertCount("checkitemsPerTask", options.checkitemsPerTask);

  const random = createRandom(options.seed);
  const nowMs = options.now.getTime();
  const plan: PlannedCard[] = [];

  const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;
  const hex = (length: number) =>
    Array.from({ length }, () => BASE62.charAt(int(0, 15)).toLowerCase()).join("");
  const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${"89ab".charAt(int(0, 3))}${hex(3)}-${hex(12)}`;
  const instant = (minDays: number, maxDays: number) =>
    new Date(nowMs + int(minDays * 24, maxDays * 24) * 3_600_000).toISOString();
  const day = (offsetDays: number) => new Date(nowMs + offsetDays * DAY_MS).toISOString().slice(0, 10);

  const status = (): TaskStatus => {
    let roll = random() * 100;
    for (const [value, weight] of STATUS_WEIGHTS) {
      roll -= weight;
      if (roll < 0) return value;
    }
    return "todo";
  };

  const taskData = (): TaskData => {
    const taskStatus = status();
    const tags = [...new Set(Array.from({ length: int(0, 2) }, () => pick(TAGS)))];
    return {
      status: taskStatus,
      priority: int(1, 4) as TaskPriority,
      dueAt: random() < 0.7 ? instant(-30, 90) : null,
      scheduledAt: random() < 0.3 ? instant(-7, 30) : null,
      effort: random() < 0.6 ? int(1, 8) : null,
      tags,
      assigneeIds: [],
      description: Array.from({ length: int(0, 3) }, () => SENTENCE).join(" "),
      completedAt: taskStatus === "done" ? instant(-30, 0) : null,
    };
  };

  const add = (card: Omit<PlannedCard, "id" | "autoTitle">): PlannedCard => {
    const planned: PlannedCard = { id: uuid(), autoTitle: false, ...card };
    plan.push(planned);
    return planned;
  };

  const addTask = (parentId: string, index: number, title: string): PlannedCard =>
    add({ parentId, orderKey: siblingKey(index), type: TASK_TYPE, title, data: taskData() });

  for (let s = 0; s < options.seasons; s += 1) {
    const season = add({
      parentId: ROOT,
      orderKey: `${options.afterOrderKey ?? ""}${siblingKey(s)}`,
      type: CYCLE_TYPE,
      title: `Perf Season ${s + 1}`,
      data: {
        phase: s === 0 ? "active" : "planning",
        startDate: day(s * 90),
        endDate: day(s * 90 + 89),
        goal: `Performance seed, Season ${s + 1}`,
        defaultLayout: "grid",
      },
    });

    for (let l = 0; l < options.listsPerSeason; l += 1) {
      const layout = LIST_LAYOUTS[l % LIST_LAYOUTS.length] ?? "list";
      const list = add({
        parentId: season.id,
        orderKey: siblingKey(l),
        type: LIST_TYPE,
        title: `List ${s + 1}.${l + 1} (${layout})`,
        data: { description: `Opens in the ${layout} layout`, defaultLayout: layout },
      });

      for (let t = 0; t < options.tasksPerList; t += 1) {
        const task = addTask(list.id, t, `${pick(VERBS)} ${pick(NOUNS)} ${s + 1}.${l + 1}.${t + 1}`);
        for (let u = 0; u < options.subtasksPerTask; u += 1) {
          addTask(task.id, u, `${pick(VERBS)} ${pick(NOUNS)} step ${u + 1}`);
        }
        for (let c = 0; c < options.checkitemsPerTask; c += 1) {
          add({
            parentId: task.id,
            orderKey: siblingKey(options.subtasksPerTask + c),
            type: CHECKITEM_TYPE,
            title: `Check ${c + 1}`,
            data: { done: random() < 0.4 },
          });
        }
      }
    }
  }

  return plan;
}
