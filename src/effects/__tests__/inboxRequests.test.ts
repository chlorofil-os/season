/**
 * The Season view asks for its open tasks to go to the Inbox by setting `moveOpenToInbox` (SPECS
 * FR-2.2); the effect moves them as `ui` and clears the request. Against the headless registry.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ROOT_ID, selectNode } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import type { CycleData } from "../../card-types/cycle";
import { resolveInboxId, seedSeasonWorkspace } from "../../seed";
import { childTitled, cleanups, createTestRuntime, runCleanups } from "../../__tests__/testRuntime";
import { startInboxRequests } from "../inboxRequests";

afterEach(runCleanups);

async function seeded() {
  const rt = createTestRuntime();
  await seedSeasonWorkspace(rt.registry);
  const season = childTitled(rt.store.getState().tree, "Current Season");
  const mount = { store: rt.store, commands: rt.registry } as unknown as ChlorofilMount;
  const dataOf = (id: string) => selectNode(rt.store.getState().tree, id)?.data as CycleData;
  return { rt, season, mount, dataOf };
}

describe("startInboxRequests", () => {
  it("moves a Season's open tasks to the Inbox and clears the request", async () => {
    const { rt, season, mount, dataOf } = await seeded();
    const inboxId = resolveInboxId(rt.store.getState().tree);
    const inboxBefore = selectNode(rt.store.getState().tree, inboxId)?.children.length ?? 0;
    cleanups.push(startInboxRequests(mount));

    const res = await rt.registry.callTool(
      "workspace.card.setData",
      { cardId: season.id, data: { ...dataOf(season.id), moveOpenToInbox: true } },
      "ui",
    );
    expect(res.isError).toBeFalsy();

    await vi.waitFor(() => expect(dataOf(season.id).moveOpenToInbox).toBeUndefined());
    const inbox = selectNode(rt.store.getState().tree, inboxId);
    expect((inbox?.children.length ?? 0) - inboxBefore).toBe(2);
    expect(inbox?.children.map((c) => c.title)).toEqual(
      expect.arrayContaining(["Set up personal routines", "Define top Season milestone"]),
    );
  });

  it("clears a request with nothing to move, and acts on a request made before it started", async () => {
    const { rt, season, mount, dataOf } = await seeded();
    await rt.registry.callTool(
      "workspace.card.setData",
      { cardId: season.id, data: { ...dataOf(season.id), moveOpenToInbox: true } },
      "ui",
    );
    cleanups.push(startInboxRequests(mount));
    await vi.waitFor(() => expect(dataOf(season.id).moveOpenToInbox).toBeUndefined());

    await rt.registry.callTool(
      "workspace.card.setData",
      { cardId: season.id, data: { ...dataOf(season.id), moveOpenToInbox: true } },
      "ui",
    );
    await vi.waitFor(() => expect(dataOf(season.id).moveOpenToInbox).toBeUndefined());
    expect(selectNode(rt.store.getState().tree, ROOT_ID)?.children.length).toBeGreaterThan(0);
  });
});
