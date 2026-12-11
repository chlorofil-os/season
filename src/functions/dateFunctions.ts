import { registerFunction, type FunctionEnv, type JsonValue } from "@chlorofil-os/core";
import { registerAll } from "../card-types/shared";

function getTzOffsetMinutes(args: JsonValue): number | undefined {
  if (typeof args === "object" && args !== null && !Array.isArray(args)) {
    const raw = (args as Record<string, unknown>)["tzOffsetMinutes"];
    if (typeof raw === "number" && Number.isInteger(raw)) {
      return raw;
    }
  }
  return undefined;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function localDayFields(nowIso: string, tzOffsetMinutes?: number): { y: number; m: number; d: number } {
  const ms = Date.parse(nowIso);
  if (tzOffsetMinutes !== undefined) {
    // Shift UTC by tzOffsetMinutes (minutes ahead of UTC, e.g., +330 for IST, -300 for EST)
    const shifted = new Date(ms + tzOffsetMinutes * 60_000);
    return {
      y: shifted.getUTCFullYear(),
      m: shifted.getUTCMonth(),
      d: shifted.getUTCDate(),
    };
  }
  const local = new Date(ms);
  return {
    y: local.getFullYear(),
    m: local.getMonth(),
    d: local.getDate(),
  };
}

function localBoundaryIso(
  nowIso: string,
  dayOffset: number,
  endOfDay: boolean,
  tzOffsetMinutes?: number,
): string {
  const { y, m, d } = localDayFields(nowIso, tzOffsetMinutes);
  const h = endOfDay ? 23 : 0;
  const min = endOfDay ? 59 : 0;
  const s = endOfDay ? 59 : 0;
  const ms = endOfDay ? 999 : 0;

  if (tzOffsetMinutes !== undefined) {
    const utcMs = Date.UTC(y, m, d + dayOffset, h, min, s, ms) - tzOffsetMinutes * 60_000;
    return new Date(utcMs).toISOString();
  }
  return new Date(y, m, d + dayOffset, h, min, s, ms).toISOString();
}

export function seasonToday(args: JsonValue, env: FunctionEnv): string {
  const tzOffsetMinutes = getTzOffsetMinutes(args);
  const { y, m, d } = localDayFields(env.now, tzOffsetMinutes);
  return `${String(y).padStart(4, "0")}-${pad2(m + 1)}-${pad2(d)}`;
}

export function seasonTodayStart(args: JsonValue, env: FunctionEnv): string {
  return localBoundaryIso(env.now, 0, false, getTzOffsetMinutes(args));
}

export function seasonTodayEnd(args: JsonValue, env: FunctionEnv): string {
  return localBoundaryIso(env.now, 0, true, getTzOffsetMinutes(args));
}

export function seasonDaysFromNow(args: JsonValue, env: FunctionEnv): string {
  const obj = args as Record<string, unknown>;
  const days = typeof obj["days"] === "number" && Number.isInteger(obj["days"]) ? obj["days"] : 0;
  return localBoundaryIso(env.now, days, true, getTzOffsetMinutes(args));
}

/**
 * Registers the `season.*` date functions. All or nothing: if one registration throws, the ones
 * already registered are removed before the error is rethrown. Returns the remover.
 */
export function registerSeasonFunctions(register = registerFunction): () => void {
  const defs: Parameters<typeof registerFunction>[0][] = [
    {
      name: "season.today",
      description: "Returns today's local calendar date (YYYY-MM-DD).",
      argsSchema: {
        type: "object",
        properties: {
          tzOffsetMinutes: { type: "integer" },
        },
        additionalProperties: false,
      },
      run: seasonToday,
    },
    {
      name: "season.todayStart",
      description: "Returns the UTC ISO instant for local 00:00:00.000 today.",
      argsSchema: {
        type: "object",
        properties: {
          tzOffsetMinutes: { type: "integer" },
        },
        additionalProperties: false,
      },
      run: seasonTodayStart,
    },
    {
      name: "season.todayEnd",
      description: "Returns the UTC ISO instant for local 23:59:59.999 today.",
      argsSchema: {
        type: "object",
        properties: {
          tzOffsetMinutes: { type: "integer" },
        },
        additionalProperties: false,
      },
      run: seasonTodayEnd,
    },
    {
      name: "season.daysFromNow",
      description: "Returns the UTC ISO instant for local 23:59:59.999 at today + days.",
      argsSchema: {
        type: "object",
        properties: {
          days: { type: "integer" },
          tzOffsetMinutes: { type: "integer" },
        },
        required: ["days"],
        additionalProperties: false,
      },
      run: seasonDaysFromNow,
    },
  ];
  return registerAll(defs.map((def) => () => register(def)));
}
