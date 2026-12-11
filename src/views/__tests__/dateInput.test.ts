import { describe, expect, it } from "vitest";
import { readDateInput } from "../shared/dateInput";

describe("readDateInput", () => {
  it("reads a complete day", () => {
    expect(readDateInput("2027-03-01", false)).toEqual({ kind: "day", day: "2027-03-01" });
  });

  it("treats an empty value as a clear only without badInput", () => {
    expect(readDateInput("", false)).toEqual({ kind: "clear" });
    expect(readDateInput("", true)).toEqual({ kind: "invalid" });
  });

  it("rejects the years Chrome reports while a year is being typed", () => {
    for (const v of ["0002-03-01", "0020-03-01", "0202-03-01", "1899-12-31"]) {
      expect(readDateInput(v, false)).toEqual({ kind: "invalid" });
    }
    expect(readDateInput("3000-01-01", false)).toEqual({ kind: "invalid" });
  });

  it("rejects days that do not exist and malformed values", () => {
    expect(readDateInput("2027-02-30", false)).toEqual({ kind: "invalid" });
    expect(readDateInput("2027-3-1", false)).toEqual({ kind: "invalid" });
  });

  it("accepts the range edges", () => {
    expect(readDateInput("1900-01-01", false).kind).toBe("day");
    expect(readDateInput("2999-12-31", false).kind).toBe("day");
  });
});
