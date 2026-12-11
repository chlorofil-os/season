/**
 * Sign-out in backend mode (BACKEND.md §4.2, LLD §7.4). ChloroFilOS leaves accounts to the app, so
 * Season adds its own tool, `season.signOut`, to the mount's command registry and offers it as a
 * command entry: in the palette of every card and in the menu of a folder (the root is one). The
 * tool ends the session on the server and reloads the page, which then shows the sign-in screen.
 */
import {
  refuse,
  registerCommands,
  ToolError,
  type AppCommands,
  type CommandEntry,
  type ToolDef,
} from "@chlorofil-os/core";
import type { ChlorofilMount } from "@chlorofil-os/react";
import { ME_TYPE } from "./card-types/me";
import { friendlyError } from "./errors";
import { SIGN_OUT } from "./strings";

export const SIGN_OUT_TOOL = "season.signOut";

/** What the tool does to the world, passed in so the registry tests need no network or page. */
export interface SignOutDeps {
  /** Ends the session on the server; rejects when it could not. */
  readonly signOut: () => Promise<void>;
  /** Reloads the page. */
  readonly reload: () => void;
}

const NO_ARGS = { type: "object", properties: {}, additionalProperties: false } as const;

/**
 * The `season.signOut` tool. Only the user can call it (`ui`): signing the user out is not for the
 * assistant or an external client to decide.
 */
export function signOutTool(deps: SignOutDeps): ToolDef<typeof NO_ARGS, null> {
  return {
    name: SIGN_OUT_TOOL,
    title: SIGN_OUT.label,
    description: "Ends the signed-in session on the Season server and reloads the page to the sign-in screen.",
    inputSchema: NO_ARGS,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    exposedTo: ["ui"],
    handler: async () => {
      try {
        await deps.signOut();
      } catch (error) {
        throw new ToolError(refuse("failed", SIGN_OUT.failed(friendlyError(error))));
      }
      deps.reload();
      return null;
    },
  };
}

/**
 * The command entries that call the tool: every card's palette, a folder's menu, and the Me card's
 * toolbar (src/card-types/me.ts), where the signed-in account is shown.
 */
export function signOutCommands(): readonly [AppCommands, AppCommands, AppCommands] {
  const entry: CommandEntry = {
    label: SIGN_OUT.label,
    icon: { name: "log-out" },
    tool: { name: SIGN_OUT_TOOL, args: {} },
  };
  return [
    { palette: [entry] },
    { types: ["container"], menu: [entry] },
    { types: [ME_TYPE], toolbar: [entry] },
  ];
}

/**
 * Registers the command entries, and the tool once the mount has booted (its registry does not
 * exist before). Returns the function that removes them.
 */
export function startSignOut(mount: ChlorofilMount, deps: SignOutDeps): () => void {
  const removers = signOutCommands().map((entries) => registerCommands(entries));
  let stopped = false;
  let rafId = 0;

  const registerTool = () => {
    if (stopped) return;
    const commands = mount.commands;
    if (!commands) {
      rafId = requestAnimationFrame(registerTool);
      return;
    }
    removers.push(commands.register(signOutTool(deps)));
  };
  rafId = requestAnimationFrame(registerTool);

  return () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    for (const remove of removers.splice(0)) remove();
  };
}
