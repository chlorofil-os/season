/** Desktop tray badge (DESKTOP.md §3.2): open tasks Focus lists under Overdue and Today, once each. */
import { afterEach, describe, expect, it } from "vitest";
import { badgeCount } from "../effects/badgeSync";
import { seedSeasonWorkspace } from "../seed";
import { childTitled, createTestRuntime, runCleanups } from "./testRuntime";

afterEach(runCleanups);

describe("badgeCount", () => {
  it("counts the seeded task due today, then drops it once it is done", async () => {
    const rt = createTestRuntime();
    await seedSeasonWorkspace(rt.registry);
    const now = new Date().toISOString();
    expect(badgeCount(rt.store.getState().tree, now)).toBe(1);

    const inbox = childTitled(rt.store.getState().tree, "Inbox");
    const due = childTitled(inbox, "Plan your Season");
    const res = await rt.registry.callTool(
      "card.season-task.complete",
      { cardId: due.id, completedAt: now },
      "ui",
    );
    expect(res.isError).toBeFalsy();
    expect(badgeCount(rt.store.getState().tree, now)).toBe(0);
  });
});
