import { describe, expect, it } from "vitest";
import { checkitemType, cycleType, listType, taskType } from "../../card-types";
import { planPerfSeed, type PerfSeedOptions } from "../seedPlan";

const OPTIONS: PerfSeedOptions = {
  seasons: 2,
  listsPerSeason: 3,
  tasksPerList: 10,
  subtasksPerTask: 2,
  checkitemsPerTask: 3,
  seed: 7,
  now: new Date("2026-12-02T10:00:00.000Z"),
  afterOrderKey: null,
};

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const VALIDATORS: Record<string, (data: unknown) => boolean> = {
  [cycleType.type]: (data) => cycleType.isValid(data),
  [listType.type]: (data) => listType.isValid(data),
  [taskType.type]: (data) => taskType.isValid(data),
  [checkitemType.type]: (data) => checkitemType.isValid(data),
};

describe("planPerfSeed", () => {
  it("plans exactly the requested number of cards of each type", () => {
    const plan = planPerfSeed(OPTIONS);
    const count = (type: string) => plan.filter((card) => card.type === type).length;

    const lists = 2 * 3;
    const topTasks = lists * 10;
    expect(count(cycleType.type)).toBe(2);
    expect(count(listType.type)).toBe(lists);
    expect(count(taskType.type)).toBe(topTasks + topTasks * 2);
    expect(count(checkitemType.type)).toBe(topTasks * 3);
    expect(plan).toHaveLength(2 + lists + topTasks * 3 + topTasks * 3);
  });

  it("gives every card data its card type accepts", () => {
    for (const card of planPerfSeed(OPTIONS)) {
      const isValid = VALIDATORS[card.type];
      expect(isValid, `unexpected type ${card.type}`).toBeDefined();
      expect(isValid?.(card.data), `${card.type} "${card.title}"`).toBe(true);
    }
  });

  it("lists a parent before its children and places every Season under the root", () => {
    const seen = new Set<string>(["root"]);
    for (const card of planPerfSeed(OPTIONS)) {
      expect(seen.has(card.parentId), `parent of "${card.title}"`).toBe(true);
      if (card.type === cycleType.type) expect(card.parentId).toBe("root");
      seen.add(card.id);
    }
  });

  it("uses unique UUID v4 ids", () => {
    const ids = planPerfSeed(OPTIONS).map((card) => card.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(UUID_V4);
  });

  it("orders siblings by strictly increasing order keys", () => {
    const last = new Map<string, string>();
    for (const card of planPerfSeed(OPTIONS)) {
      const previous = last.get(card.parentId);
      if (previous !== undefined) expect(card.orderKey > previous).toBe(true);
      last.set(card.parentId, card.orderKey);
    }
  });

  it("places the Seasons after the root's last existing child", () => {
    const plan = planPerfSeed({ ...OPTIONS, afterOrderKey: "V" });
    const seasons = plan.filter((card) => card.type === cycleType.type);
    for (const season of seasons) expect(season.orderKey > "V").toBe(true);
  });

  it("is the same plan for the same options, and another one for another seed", () => {
    expect(planPerfSeed(OPTIONS)).toEqual(planPerfSeed(OPTIONS));
    const other = planPerfSeed({ ...OPTIONS, seed: 8 });
    expect(other.map((card) => card.id)).not.toEqual(planPerfSeed(OPTIONS).map((card) => card.id));
  });

  it("records completedAt on done tasks only", () => {
    const tasks = planPerfSeed(OPTIONS).filter((card) => card.type === taskType.type);
    const statuses = new Set<string>();
    for (const task of tasks) {
      const data = task.data as { status: string; completedAt: string | null };
      statuses.add(data.status);
      if (data.status === "done") expect(data.completedAt).not.toBeNull();
      else expect(data.completedAt).toBeNull();
    }
    expect(statuses.size).toBeGreaterThan(2);
  });

  it("refuses counts that are not whole numbers of zero or more", () => {
    expect(() => planPerfSeed({ ...OPTIONS, tasksPerList: -1 })).toThrow(/tasksPerList/);
    expect(() => planPerfSeed({ ...OPTIONS, seasons: 1.5 })).toThrow(/seasons/);
  });
});
