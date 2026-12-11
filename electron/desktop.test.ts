import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isStoreKey, SeasonDb } from "./db";
import { cardIdFromDeepLink, deepLinkFromArgv } from "./deepLink";
import { isReminder, Reminders } from "./reminders";

describe("SeasonDb", () => {
  it("round-trips the workspace and audit as JSON, and survives reopening", () => {
    const file = join(mkdtempSync(join(tmpdir(), "season-db-")), "season.db");
    const db = new SeasonDb(file);
    expect(db.load("workspace")).toBeNull();
    db.save("workspace", { tree: { id: "root", children: [] } });
    db.save("audit", [{ id: "a1" }]);
    db.save("workspace", { tree: { id: "root", children: [{ id: "x" }] } });
    db.close();
    const again = new SeasonDb(file);
    expect(again.load("workspace")).toEqual({ tree: { id: "root", children: [{ id: "x" }] } });
    expect(again.load("audit")).toEqual([{ id: "a1" }]);
    again.close();
  });

  it("only knows the workspace and audit keys", () => {
    expect(isStoreKey("workspace")).toBe(true);
    expect(isStoreKey("audit")).toBe(true);
    expect(isStoreKey("../etc")).toBe(false);
  });
});

describe("Reminders", () => {
  afterEach(() => vi.useRealTimers());

  it("fires at dueAt, replaces on reschedule, and drops past or cancelled ones", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T10:00:00Z"));
    const fired: string[] = [];
    const r = new Reminders((x) => fired.push(x.cardId));
    r.schedule({ cardId: "a", dueAt: "2026-12-01T10:00:05Z", title: "A" });
    r.schedule({ cardId: "b", dueAt: "2026-12-01T09:00:00Z", title: "past" });
    r.schedule({ cardId: "c", dueAt: "2026-12-01T10:00:03Z", title: "C" });
    r.cancel("c");
    r.schedule({ cardId: "a", dueAt: "2026-12-01T10:00:10Z", title: "A later" });
    expect(r.pending()).toEqual(["a"]);
    vi.advanceTimersByTime(5000);
    expect(fired).toEqual([]);
    vi.advanceTimersByTime(5000);
    expect(fired).toEqual(["a"]);
    expect(r.pending()).toEqual([]);
  });

  it("validates what the renderer sends", () => {
    expect(isReminder({ cardId: "a", dueAt: "2026-12-01T10:00:00Z", title: "t" })).toBe(true);
    expect(isReminder({ cardId: "", dueAt: "2026-12-01T10:00:00Z", title: "t" })).toBe(false);
    expect(isReminder({ cardId: "a", dueAt: "soon", title: "t" })).toBe(false);
    expect(isReminder(null)).toBe(false);
  });
});

describe("deep links", () => {
  it("parses season://card/<id> and nothing else", () => {
    expect(cardIdFromDeepLink("season://card/59a66ee4-66ad-41f5-9335-4a91fafea6cb")).toBe(
      "59a66ee4-66ad-41f5-9335-4a91fafea6cb",
    );
    expect(cardIdFromDeepLink("season://card/root/")).toBe("root");
    expect(cardIdFromDeepLink("season://card/../x")).toBeNull();
    expect(cardIdFromDeepLink("https://card/x")).toBeNull();
    expect(deepLinkFromArgv(["/opt/Season/season", "--flag", "season://card/x"])).toBe("season://card/x");
  });
});
