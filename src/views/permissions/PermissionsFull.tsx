import { useState } from "react";
import { fromReact } from "@chlorofil-os/react";
import { getCardType, type FullContext } from "@chlorofil-os/core";
import { PERMISSION_VIEWS, type PermissionsData } from "../../card-types/permissions";
import { callerTotals, groupRank, MATRIX_CALLERS, type CellState, type MatrixCaller, type MatrixCell, type MatrixRow } from "../../permissions/matrix";
import { setApproval } from "../../permissions/source";
import { PERMISSIONS } from "../../strings";
import { reportRefusal } from "../shared/actionResult";
import { useMatrix } from "./useMatrix";

const CELL_CLASS: Record<CellState, string> = {
  hidden: "text-muted-foreground/60",
  auto: "text-emerald-700 dark:text-emerald-400",
  ask: "text-foreground",
  askAlways: "text-foreground",
  policy: "text-sky-700 dark:text-sky-400",
  session: "text-sky-700 dark:text-sky-400",
  always: "text-sky-700 dark:text-sky-400",
};

/** A group's heading: the named groups, then a card type's own actions by its plural name or label. */
function groupLabel(group: string): string {
  if (!group.startsWith("type:")) return PERMISSIONS.groups[group] ?? PERMISSIONS.groups["other"] ?? group;
  const type = group.slice(5);
  return PERMISSIONS.typeGroups[type] ?? getCardType(type)?.label ?? type;
}

/** Season's own types first, in `PERMISSIONS.typeGroups` order; other card types after them. */
function typeRank(group: string): number {
  const order = Object.keys(PERMISSIONS.typeGroups);
  const at = order.indexOf(group.slice(5));
  return at === -1 ? order.length : at;
}

/** Rows grouped and ordered for reading: groups by `groupRank` then name, rows by title. */
function grouped(rows: readonly MatrixRow[]): readonly (readonly [string, readonly MatrixRow[]])[] {
  const by = new Map<string, MatrixRow[]>();
  for (const r of rows) by.set(r.group, [...(by.get(r.group) ?? []), r]);
  return [...by.entries()]
    .sort(([a], [b]) => groupRank(a) - groupRank(b) || typeRank(a) - typeRank(b) || groupLabel(a).localeCompare(groupLabel(b)))
    .map(([g, rs]) => [g, [...rs].sort((x, y) => x.title.localeCompare(y.title))] as const);
}

const callerLabel = (c: PermissionsData["caller"]) => (c === "all" ? PERMISSIONS.allCallers : PERMISSIONS.callers[c]);

function Cell({
  cell,
  caller,
  tool,
  disabled,
  onError,
}: {
  readonly cell: MatrixCell;
  readonly caller: MatrixCaller;
  readonly tool: string;
  readonly disabled: boolean;
  readonly onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = (scope: "session" | "always", allowed: boolean) => {
    if (!cell.key) return;
    setBusy(true);
    void setApproval(cell.key, scope, allowed).then((err) => {
      setBusy(false);
      if (err) onError(err);
    });
  };
  const button = (label: string, scope: "session" | "always", allowed: boolean) => (
    <button
      type="button"
      disabled={disabled || busy}
      data-permission-action={`${allowed ? "grant" : "revoke"}-${scope}`}
      className="rounded-md border px-2 py-0.5 text-xs hover:bg-muted disabled:opacity-50"
      onClick={() => run(scope, allowed)}
    >
      {label}
    </button>
  );
  return (
    <td data-permission-cell={`${caller}:${tool}`} data-permission-state={cell.state} className="px-3 py-2 align-top">
      <div className="flex flex-col items-start gap-1.5">
        <span className={`text-sm ${CELL_CLASS[cell.state]}`} title={PERMISSIONS.cellHints[cell.state]}>
          {cell.state === "hidden" ? "—" : PERMISSIONS.cells[cell.state]}
        </span>
        {cell.state === "ask" && (
          <div className="flex flex-wrap gap-1">
            {button(PERMISSIONS.allowSession, "session", true)}
            {button(PERMISSIONS.allowAlways, "always", true)}
          </div>
        )}
        {cell.state === "session" && button(PERMISSIONS.askAgain, "session", false)}
        {cell.state === "always" && button(PERMISSIONS.askAgain, "always", false)}
      </div>
    </td>
  );
}

function PermissionsFull({ ctx }: { readonly ctx: FullContext<PermissionsData> }) {
  const rows = useMatrix();
  const { data } = ctx;
  const callers: readonly MatrixCaller[] = data.caller === "all" ? MATRIX_CALLERS : [data.caller];
  const shown = grouped(
    (rows ?? []).filter((r) => (!data.writesOnly || r.kind !== "read") && callers.some((c) => r.cells[c].state !== "hidden")),
  );
  const totals = rows ? callerTotals(rows) : undefined;
  const onError = (text: string) => void ctx.notify({ level: "error", text });

  return (
    <div data-permissions-view="" className="flex flex-col gap-4 p-4">
      <p className="max-w-prose text-sm text-muted-foreground">{PERMISSIONS.intro}</p>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <label className="flex items-center gap-2">
          <span>{PERMISSIONS.show}</span>
          <select
            data-permissions-caller=""
            className="rounded-md border bg-background px-2 py-1"
            value={data.caller}
            disabled={ctx.readOnly}
            onChange={(e) =>
              reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, caller: e.target.value as PermissionsData["caller"] })))
            }
          >
            {PERMISSION_VIEWS.map((v) => (
              <option key={v} value={v}>
                {callerLabel(v)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            data-permissions-writes=""
            checked={data.writesOnly}
            disabled={ctx.readOnly}
            onChange={(e) => reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, writesOnly: e.target.checked })))}
          />
          <span>{PERMISSIONS.changesOnly}</span>
        </label>
      </div>
      {data.caller !== "all" && totals && (
        <p className="text-sm">
          <span className="font-medium">{PERMISSIONS.callers[data.caller]}</span>
          <span className="text-muted-foreground"> — {PERMISSIONS.callerHints[data.caller]}. </span>
          <span>
            {PERMISSIONS.summary(totals[data.caller].visible - totals[data.caller].unattended, totals[data.caller].visible)}
          </span>
        </p>
      )}
      {!rows ? (
        <p className="text-sm text-muted-foreground">{PERMISSIONS.loading}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted/50 text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">{PERMISSIONS.action}</th>
                <th className="px-3 py-2 font-medium">{PERMISSIONS.effect}</th>
                {callers.map((c) => (
                  <th key={c} className="px-3 py-2 font-medium" title={PERMISSIONS.callerHints[c]}>
                    {PERMISSIONS.callers[c]}
                  </th>
                ))}
              </tr>
            </thead>
            {shown.map(([group, groupRows]) => (
              <tbody key={group} data-permission-group={group}>
                <tr className="border-t bg-muted/30">
                  <th colSpan={2 + callers.length} scope="rowgroup" className="px-3 py-2 text-sm font-semibold">
                    {groupLabel(group)}
                    <span className="ml-2 text-xs font-normal text-muted-foreground">{groupRows.length}</span>
                  </th>
                </tr>
                {groupRows.map((r) => (
                  <tr key={r.name} data-permission-row={r.name} className="border-t">
                    <td className="px-3 py-2 pl-5 align-top">
                      <div>{r.title}</div>
                      <div className="font-mono text-[11px] text-muted-foreground/70">{r.name}</div>
                    </td>
                    <td className="px-3 py-2 align-top text-muted-foreground">{PERMISSIONS.kinds[r.kind]}</td>
                    {callers.map((c) => (
                      <Cell key={c} cell={r.cells[c]} caller={c} tool={r.name} disabled={ctx.readOnly} onError={onError} />
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </div>
  );
}

export default fromReact(PermissionsFull);
