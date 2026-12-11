import { describe, expect, it } from "vitest";
import { refuse, type NoticeInput } from "@chlorofil-os/core";
import { refusalText, reportRefusal } from "../shared/actionResult";
import { ACTION_REFUSALS, REFUSALS } from "../../strings";

function stubCtx() {
  const notices: NoticeInput[] = [];
  return { notices, ctx: { notify: (n: NoticeInput) => (notices.push(n), `n${notices.length}`) } };
}

describe("reportRefusal", () => {
  it("posts an error notice with the refusal reason and returns the refusal", () => {
    const { notices, ctx } = stubCtx();
    const reason = ACTION_REFUSALS.openTasksRemain(3);
    const refusal = refuse("actionFailed", reason, { name: "close", message: reason });
    expect(reportRefusal(ctx, refusal)).toBe(refusal);
    expect(notices).toEqual([{ level: "error", text: "3 open tasks remain. Finish or move them to the Inbox first." }]);
  });

  it("words the framework's refusals Season rewords, and keeps a type's own text and every other reason", () => {
    expect(refusalText(refuse("locked", "This card is locked", { cardId: "c1" }))).toBe(REFUSALS.locked());
    expect(refusalText(refuse("readOnly", "You can only view this card", { cardId: "c1" }))).toBe(
      "You can only view this item.",
    );
    expect(refusalText(refuse("locked", "A type's own words", {}, true))).toBe("A type's own words");
    expect(refusalText(refuse("blankTitle", "A title is required"))).toBe("A title is required");
  });

  it("stays quiet for a result and for `unmounted`", () => {
    const { notices, ctx } = stubCtx();
    expect(reportRefusal(ctx, { phase: "completed" })).toEqual({ phase: "completed" });
    reportRefusal(ctx, refuse("unmounted", "View is unmounted"));
    expect(notices).toEqual([]);
  });
});
