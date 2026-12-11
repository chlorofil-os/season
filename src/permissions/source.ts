/**
 * Where the permission matrix card reads the registry (prototype, LLD §7.8). A card view gets no
 * registry through `ctx`, so the app hands its mount over at start (`main.tsx` `startApp`) and the
 * view reads it here. This is the one place a Season view reaches past `ctx`; the ChloroFilOS
 * version gives the view the matrix through `ctx` instead.
 */
import type { ChlorofilMount } from "@chlorofil-os/react";
import { permissionMatrix, type MatrixRow } from "./matrix";

let current: ChlorofilMount | undefined;

/** Called once per mount by `startApp`. */
export function setPermissionsMount(mount: ChlorofilMount): void {
  current = mount;
}

/** The matrix now, or undefined before the boot resolves. */
export function readMatrix(): readonly MatrixRow[] | undefined {
  const registry = current?.commands;
  const store = current?.store;
  if (!registry || !store) return undefined;
  return permissionMatrix({
    listTools: registry.listTools,
    policyApprovals: registry.policyApprovals,
    sessionApprovals: registry.sessionApprovals,
    alwaysApprovals: store.getState().ui.toolApprovals ?? [],
  });
}

/**
 * Calls back when an approval may have changed: on every store change (the `always` list lives in
 * `ui` state) and when the session list's revision moves (session approvals are not state).
 * Returns the unsubscribe.
 */
export function watchMatrix(onChange: () => void): () => void {
  const registry = current?.commands;
  const store = current?.store;
  if (!registry || !store) return () => undefined;
  let revision = registry.sessionApprovalsRevision();
  const offStore = store.subscribe(() => onChange());
  const timer = window.setInterval(() => {
    const next = registry.sessionApprovalsRevision();
    if (next !== revision) {
      revision = next;
      onChange();
    }
  }, 1000);
  return () => {
    offStore();
    window.clearInterval(timer);
  };
}

/** Grants or revokes `key` in `scope`, as the user (`ui.toolApprovals.set`). */
export async function setApproval(key: string, scope: "session" | "always", allowed: boolean): Promise<string | undefined> {
  const registry = current?.commands;
  if (!registry) return "Not ready";
  const result = await registry.callTool("ui.toolApprovals.set", { key, scope, allowed }, "ui");
  return result.isError ? (result.content[0]?.text ?? "Refused") : undefined;
}
