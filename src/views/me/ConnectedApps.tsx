import { useCallback, useEffect, useRef, useState } from "react";
import type { NoticeInput, Refusal } from "@chlorofil-os/core";
import { appSource, getConnectedApps, type ConnectedApp } from "../../connectedApps";
import { friendlyError } from "../../errors";
import { CONNECTED_APPS } from "../../strings";

type Listing =
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "unavailable" }
  | { readonly kind: "ready"; readonly apps: readonly ConnectedApp[] };

/** A day as the user's locale writes it, e.g. "3 Dec 2026". */
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

const BUTTON = "rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60";
const DANGER =
  "rounded-md border border-destructive bg-destructive px-2.5 py-1.5 text-xs font-medium text-destructive-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60";

/**
 * The Me card's Connected apps (LLD §7.4, BACKEND.md §4.8): the MCP clients the user allowed, each
 * with Disconnect behind a confirmation. Revoking a grant is a session action on the server, not a
 * card change, so it goes through the account's client (src/connectedApps.ts), not the registry;
 * the outcome is a toast through `ctx.notify`. Renders nothing without a client (local mode) or
 * when the server offers no OAuth.
 *
 * Focus: opening the confirmation focuses its Cancel; Cancel returns focus to the row's
 * Disconnect, and a completed disconnect moves it to the heading. Status lines are announced
 * (`role="status"`). Answers that arrive after unmount, or after a newer load, are dropped.
 */
export function ConnectedApps({ notify }: { readonly notify: (notice: NoticeInput) => string | Refusal }) {
  const client = getConnectedApps();
  const [listing, setListing] = useState<Listing>({ kind: "loading" });
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [focusTo, setFocusTo] = useState<string | null>(null);
  const mounted = useRef(true);
  const loads = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement>());

  const load = useCallback(() => {
    if (!client) return;
    const at = ++loads.current;
    const current = () => mounted.current && at === loads.current;
    setListing({ kind: "loading" });
    client.list().then(
      (apps) => current() && setListing(apps === null ? { kind: "unavailable" } : { kind: "ready", apps }),
      (error: unknown) => current() && setListing({ kind: "failed", reason: friendlyError(error) }),
    );
  }, [client]);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  useEffect(() => {
    if (confirming !== null) cancel.current?.focus();
  }, [confirming]);

  useEffect(() => {
    if (focusTo === null) return;
    (focusTo === "heading" ? heading.current : triggers.current.get(focusTo))?.focus();
    setFocusTo(null);
  }, [focusTo]);

  if (!client || listing.kind === "unavailable") return null;

  const disconnect = async (app: ConnectedApp) => {
    setBusy(app.id);
    let ok = false;
    try {
      await client.disconnect(app.id);
      ok = true;
    } catch (error) {
      notify({ level: "error", text: CONNECTED_APPS.disconnectFailed(app.clientName, friendlyError(error)) });
    }
    if (ok) notify({ level: "success", text: CONNECTED_APPS.disconnected(app.clientName) });
    if (!mounted.current) return;
    setBusy(null);
    if (!ok) return;
    setListing((l) => (l.kind === "ready" ? { kind: "ready", apps: l.apps.filter((a) => a.id !== app.id) } : l));
    setConfirming(null);
    setFocusTo("heading");
  };

  const stopConfirming = (id: string) => {
    setConfirming(null);
    setFocusTo(id);
  };

  return (
    <section aria-labelledby="season-connected-apps" className="flex w-full min-w-0 max-w-xl flex-col gap-3">
      <div>
        <h2 id="season-connected-apps" ref={heading} tabIndex={-1} className="text-sm font-semibold focus:outline-none">
          {CONNECTED_APPS.title}
        </h2>
        <p className="text-xs text-muted-foreground">{CONNECTED_APPS.intro}</p>
        <div role="status" className="mt-3 text-sm text-muted-foreground empty:mt-0">
          {listing.kind === "loading" && <p>{CONNECTED_APPS.loading}</p>}
          {listing.kind === "failed" && (
            <p>
              {CONNECTED_APPS.failed} {listing.reason}
            </p>
          )}
          {listing.kind === "ready" && listing.apps.length === 0 && <p>{CONNECTED_APPS.none}</p>}
        </div>
      </div>
      {listing.kind === "failed" && (
        <button type="button" className={`${BUTTON} self-start`} onClick={() => load()}>
          {CONNECTED_APPS.retry}
        </button>
      )}
      {listing.kind === "ready" && listing.apps.length > 0 && (
        <ul className="flex flex-col gap-2">
          {listing.apps.map((app) => {
            const source = appSource(app);
            return (
              <li key={app.id} aria-label={app.clientName} className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-3">
                <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">{app.clientName}</p>
                    {source && <p className="break-all text-xs text-muted-foreground">{source}</p>}
                    <p className="text-xs text-muted-foreground">
                      <span className="whitespace-nowrap">{CONNECTED_APPS.connected(dayOf(app.createdAt))}</span> ·{" "}
                      <span className="whitespace-nowrap">
                        {app.lastUsedAt ? CONNECTED_APPS.lastUsed(dayOf(app.lastUsedAt)) : CONNECTED_APPS.neverUsed}
                      </span>
                    </p>
                  </div>
                  {confirming !== app.id && (
                    <button
                      type="button"
                      ref={(el) => {
                        if (el) triggers.current.set(app.id, el);
                        else triggers.current.delete(app.id);
                      }}
                      className={BUTTON}
                      aria-label={CONNECTED_APPS.disconnectLabel(app.clientName)}
                      onClick={() => setConfirming(app.id)}
                    >
                      {CONNECTED_APPS.disconnect}
                    </button>
                  )}
                </div>
                {confirming === app.id && (
                  <div role="group" aria-label={CONNECTED_APPS.disconnectLabel(app.clientName)} className="flex flex-col gap-2">
                    <p className="text-xs">{CONNECTED_APPS.confirm(app.clientName)}</p>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={DANGER} disabled={busy === app.id} onClick={() => void disconnect(app)}>
                        {CONNECTED_APPS.disconnect}
                      </button>
                      <button type="button" ref={cancel} className={BUTTON} disabled={busy === app.id} onClick={() => stopConfirming(app.id)}>
                        {CONNECTED_APPS.cancel}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
