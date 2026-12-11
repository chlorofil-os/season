import { fromReact } from "@chlorofil-os/react";
import type { ThumbnailContext } from "@chlorofil-os/core";
import { ShieldCheck } from "lucide-react";
import { callerTotals, MATRIX_CALLERS } from "../../permissions/matrix";
import { PERMISSIONS } from "../../strings";
import { useMatrix } from "./useMatrix";

function PermissionsThumbnail({ ctx }: { readonly ctx: ThumbnailContext }) {
  const rows = useMatrix();
  const totals = rows ? callerTotals(rows) : undefined;
  return (
    <div className="flex flex-col gap-2 p-2 text-sm">
      <div className="flex items-center gap-1.5 font-medium">
        <ShieldCheck className="h-4 w-4 text-emerald-600" />
        <span>{ctx.meta.title}</span>
      </div>
      <p className="text-xs text-muted-foreground">{PERMISSIONS.tile}</p>
      {totals && (
        <ul className="flex flex-col gap-1 text-xs">
          {MATRIX_CALLERS.filter((kind) => totals[kind].visible > 0).map((kind) => (
            <li key={kind} data-permissions-total={kind} className="flex justify-between gap-2">
              <span>{PERMISSIONS.callers[kind]}</span>
              <span className="text-muted-foreground">
                {PERMISSIONS.summary(totals[kind].visible - totals[kind].unattended, totals[kind].visible)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default fromReact(PermissionsThumbnail);
