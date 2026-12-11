import { BOOT } from "../strings";
import { SeasonMark } from "../views/shared/SeasonMark";

/**
 * The panel shown in place of the workspace when Season cannot start (src/main.tsx, LLD §7): the
 * mark, what happened in one line, and Reload. `message` is already in the user's words
 * (`friendlyError`, or `BOOT.desktopFailed`); the raw error goes to the console, not here.
 */
export function BootFailed({ message, onReload }: { readonly message: string; readonly onReload: () => void }) {
  return (
    <main className="flex min-h-full items-center justify-center bg-background p-6 text-foreground">
      <section
        role="alert"
        aria-labelledby="season-boot-failed"
        className="flex w-full max-w-sm flex-col items-center gap-3 rounded-lg border bg-card p-6 text-center shadow-sm"
      >
        <SeasonMark className="h-12 w-12" />
        <h1 id="season-boot-failed" className="text-lg font-semibold">
          {BOOT.title}
        </h1>
        <p className="text-sm text-muted-foreground">{message}</p>
        <button
          type="button"
          onClick={onReload}
          className="mt-1 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
        >
          {BOOT.retry}
        </button>
      </section>
    </main>
  );
}
