/**
 * Sign-out (BACKEND.md §4.2, LLD §7.4): the `season.signOut` tool ends the session and reloads,
 * and the command entries that call it, against the headless registry.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { commandEntryCall, ROOT_ID } from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { SIGN_OUT_TOOL, signOutCommands, signOutTool, startSignOut } from "../signOut";
import { BackendError } from "../errors";
import { ERRORS, SIGN_OUT } from "../strings";
import { cleanups, createTestRuntime, runCleanups, type TestRuntime } from "./testRuntime";

afterEach(runCleanups);

function setup(signOut: () => Promise<void> = async () => {}) {
  const rt = createTestRuntime();
  const calls: string[] = [];
  const deps = {
    signOut: vi.fn(async () => {
      calls.push("signOut");
      await signOut();
    }),
    reload: vi.fn(() => {
      calls.push("reload");
    }),
  };
  cleanups.push(rt.registry.register(signOutTool(deps)));
  return { rt, deps, calls };
}

describe("season.signOut", () => {
  it("ends the session, then reloads", async () => {
    const { rt, calls } = setup();
    const res = await rt.registry.callTool(SIGN_OUT_TOOL, {}, "ui");
    expect(res.isError).toBeFalsy();
    expect(calls).toEqual(["signOut", "reload"]);
  });

  it("reports why, in the user's words, and stays on the page when the session cannot be ended", async () => {
    const { rt, deps } = setup(async () => {
      throw new BackendError("offline", null, "POST /auth/logout: no answer");
    });
    const res = await rt.registry.callTool(SIGN_OUT_TOOL, {}, "ui");
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toBe(SIGN_OUT.failed(ERRORS.offline));
    expect(deps.reload).not.toHaveBeenCalled();
  });

  it("is not callable by the assistant or an external client", async () => {
    const { rt, deps } = setup();
    for (const caller of ["assistant", "external"] as const) {
      const res = await rt.registry.callTool(SIGN_OUT_TOOL, {}, caller);
      expect(res.isError).toBe(true);
    }
    expect(deps.signOut).not.toHaveBeenCalled();
  });
});

describe("signOutCommands", () => {
  it("offers Sign out in the palette of every card, a folder's menu and the Me card's toolbar", () => {
    const [everyCard, folders, me] = signOutCommands();
    expect(me?.types).toEqual(["season-me"]);
    expect(me?.toolbar).toHaveLength(1);
    expect(me?.toolbar?.[0]?.label).toBe(SIGN_OUT.label);
    expect(everyCard?.types).toBeUndefined();
    expect(everyCard?.palette).toHaveLength(1);
    expect(folders?.types).toEqual(["container"]);
    expect(folders?.menu).toHaveLength(1);

    for (const entry of [everyCard?.palette?.[0], folders?.menu?.[0]]) {
      expect(entry?.label).toBe(SIGN_OUT.label);
      expect(entry && commandEntryCall({ id: ROOT_ID, type: "container" }, entry)).toEqual({
        tool: SIGN_OUT_TOOL,
        args: {},
      });
    }
  });
});

describe("startSignOut", () => {
  it("registers the tool once the mount has booted, and removes it on stop", async () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    cleanups.push(() => vi.unstubAllGlobals());

    const rt = createTestRuntime();
    let booted: TestRuntime | undefined;
    const mount = {
      get store() {
        return booted?.store;
      },
      get commands() {
        return booted?.registry;
      },
    } as unknown as ChlorofilMount;
    const deps = { signOut: vi.fn(async () => {}), reload: vi.fn() };

    const stop = startSignOut(mount, deps);
    cleanups.push(stop);
    frames.shift()?.();
    await expect(rt.registry.callTool(SIGN_OUT_TOOL, {}, "ui")).rejects.toThrow(/Unknown tool/);

    booted = rt;
    frames.shift()?.();
    expect((await rt.registry.callTool(SIGN_OUT_TOOL, {}, "ui")).isError).toBeFalsy();
    expect(deps.reload).toHaveBeenCalledTimes(1);

    stop();
    await expect(rt.registry.callTool(SIGN_OUT_TOOL, {}, "ui")).rejects.toThrow(/Unknown tool/);
  });
});
