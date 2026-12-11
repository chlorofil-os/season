import { fromReact } from "@chlorofil-os/react";
import type { FullContext } from "@chlorofil-os/core";
import { ArrowLeft, CheckSquare, Pencil, Square } from "lucide-react";
import type { CheckItemData } from "../../card-types/checkitem";
import { reportRefusal } from "../shared/actionResult";
import { editLock } from "../shared/editLock";
import { LockedHint } from "../shared/LockedHint";

function CheckItemFull({ ctx }: { readonly ctx: FullContext<CheckItemData> }) {
  const done = ctx.data.done;
  const { locked, readOnly, disabled, hint } = editLock(ctx);

  return (
    <div className="mx-auto max-w-xl space-y-4 p-6">
      <button
        type="button"
        onClick={() => ctx.zoomOut()}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-4 w-4" />
        Back to parent task
      </button>

      {locked && <LockedHint />}

      <div className="flex items-center justify-between rounded-lg border bg-card p-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={disabled}
            title={hint}
            onClick={() => reportRefusal(ctx, ctx.callAction("toggle", {}))}
            className="-m-1 inline-flex h-7 w-7 items-center justify-center text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
            aria-label={done ? "Mark not done" : "Mark done"}
          >
            {done ? (
              <CheckSquare className="h-5 w-5 text-emerald-600" />
            ) : (
              <Square className="h-5 w-5" />
            )}
          </button>
          <span className={done ? "text-base line-through text-muted-foreground" : "text-base font-medium"}>
            {ctx.meta.title}
          </span>
        </div>

        {!readOnly && (
          <button
            type="button"
            disabled={locked}
            title={hint}
            onClick={() => reportRefusal(ctx, ctx.beginRename())}
            className="inline-flex items-center gap-1 rounded border px-2.5 py-1 text-xs hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
          >
            <Pencil className="h-3.5 w-3.5" />
            Rename
          </button>
        )}
      </div>
    </div>
  );
}

export default fromReact(CheckItemFull);
