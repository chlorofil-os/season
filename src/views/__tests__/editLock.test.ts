import { describe, expect, it } from "vitest";
import { refuse, type NoticeInput } from "@chlorofil-os/core";
import { editLock, LOCKED_HINT } from "../shared/editLock";
import { reportRefusal } from "../shared/actionResult";

describe("editLock", () => {
  it("is open for an unlocked, writable card", () => {
    expect(editLock({ meta: { locked: false }, readOnly: false })).toEqual({
      locked: false,
      readOnly: false,
      disabled: false,
      hint: undefined,
    });
  });

  it("disables with the Season-closed hint when meta.locked (own lock or lockSubtree ancestor)", () => {
    expect(editLock({ meta: { locked: true }, readOnly: false })).toEqual({
      locked: true,
      readOnly: false,
      disabled: true,
      hint: LOCKED_HINT,
    });
    expect(LOCKED_HINT).toBe("Locked — Season closed");
  });

  it("disables without a hint for a viewer (readOnly), and treats a thumbnail ctx as writable", () => {
    expect(editLock({ meta: { locked: false }, readOnly: true })).toMatchObject({
      locked: false,
      readOnly: true,
      disabled: true,
      hint: undefined,
    });
    expect(editLock({ meta: { locked: false } })).toMatchObject({ disabled: false, readOnly: false });
    expect(editLock({ meta: { locked: true } })).toMatchObject({ disabled: true, hint: LOCKED_HINT });
  });
});

describe("reportRefusal with ctx.setData results", () => {
  function stubCtx() {
    const notices: NoticeInput[] = [];
    return { notices, ctx: { notify: (n: NoticeInput) => (notices.push(n), `n${notices.length}`) } };
  }

  it("is silent for an accepted write (`true`)", () => {
    const { notices, ctx } = stubCtx();
    expect(reportRefusal(ctx, true)).toBe(true);
    expect(notices).toEqual([]);
  });

  it("toasts a refused write (`locked`, `readOnly`, `invalidArguments`)", () => {
    const { notices, ctx } = stubCtx();
    reportRefusal(ctx, refuse("locked", "This card is locked", { cardId: "c1" }));
    reportRefusal(ctx, refuse("readOnly", "You can only view this card"));
    reportRefusal(ctx, refuse("invalidArguments", "Data is not valid for season-task"));
    expect(notices).toEqual([
      { level: "error", text: "This item is in a closed Season. Reopen the Season to change it." },
      { level: "error", text: "You can only view this item." },
      { level: "error", text: "Data is not valid for season-task" },
    ]);
  });
});
