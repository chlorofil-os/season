#!/usr/bin/env node
/**
 * Assistant evals (docs/BACKEND.md §4.5): runs fixed requests through an assistant backend
 * (`createAssistantTurn`, e.g. the framework's contract/dev/assistant.mjs) against an in-memory copy
 * of a workspace, executing the model's tool calls on the headless runtime as the client would, and
 * checks the workspace each request leaves behind, not the reply text. Nothing is written to a
 * database. The cases name cards of the seeded "Christmas Holidays" Season by title.
 *
 *   node scripts/assistant-eval.mjs --records workspace.json [--backend http://127.0.0.1:4013]
 *     [--runtime server/dist-runtime/season-runtime.mjs] [--only <case>] [--gap 4500] [--now <iso>] [--verbose]
 *
 * `--records`: the workspace's live records as the contract's L2 pull returns them (a JSON array).
 * `--gap`: milliseconds between model calls, to stay under the provider's requests per minute.
 * `--now`: the clock the cases resolve "the 6th" against (default now). Exit code 1 when a case fails.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const BACKEND = option("--backend", "http://127.0.0.1:4013").replace(/\/+$/, "");
const RUNTIME = option("--runtime", "server/dist-runtime/season-runtime.mjs");
const GAP = Number(option("--gap", "4500"));
const ONLY = option("--only", "");
const NOW = new Date(option("--now", new Date().toISOString()));
const MAX_ROUNDS = 8;

const runtime = await import(pathToFileURL(RUNTIME).href);
runtime.bootRuntime?.();
const seed = JSON.parse(readFileSync(option("--records"), "utf8")).filter((r) => !r.deleted);
const opts = { now: () => NOW, newId: () => randomUUID() };

/** Card titles are matched case-insensitively; the first live card with that title and type. */
const byTitle = (records, title, type) =>
  records.find((r) => !r.deleted && r.title.toLowerCase() === title.toLowerCase() && (!type || r.type === type));
const childrenOf = (records, id, type) => records.filter((r) => !r.deleted && r.parentId === id && (!type || r.type === type));
const dayMs = (iso) => (iso ? Date.parse(iso) : NaN);
const offset = "+05:30";
const day = (n) => {
  const d = new Date(NOW);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (n < d.getUTCDate() ? 1 : 0), n));
  return target.toISOString().slice(0, 10);
};
const within = (iso, from, to) =>
  dayMs(iso) >= Date.parse(`${from}T00:00:00${offset}`) && dayMs(iso) <= Date.parse(`${to}T23:59:59.999${offset}`);

const TREE = "Tree & Decorations";
const STAND = "Get Christmas tree & setup stand";
const MENU = "Plan Christmas dinner menu for 10";

/**
 * Each case: a request, and a check of the workspace it leaves and the last reply (a string says
 * what is wrong). An ambiguous request passes on a question back that changed nothing.
 */
const CASES = [
  {
    name: "range",
    ask: `Plan the ${TREE} tasks from the 6th to the 12th.`,
    check: (r) => {
      const list = byTitle(r, TREE, "season-list");
      const tasks = childrenOf(r, list?.id, "season-task");
      const bad = tasks.filter((t) => !within(t.data.scheduledAt, day(6), day(12)) || !within(t.data.dueAt, day(6), day(12)));
      return tasks.length && !bad.length ? null : `${bad.length}/${tasks.length} tasks not dated within ${day(6)}..${day(12)}`;
    },
  },
  {
    name: "without-a-date",
    ask: `${TREE} 6 without a date`,
    check: (r, said) => {
      const list = byTitle(r, TREE, "season-list");
      const tasks = childrenOf(r, list?.id, "season-task");
      const undated = tasks.filter((t) => !t.data.dueAt && !t.data.scheduledAt);
      if (undated.length === 0) return null;
      if (undated.length === tasks.length && said.trim().endsWith("?")) return null;
      return `${undated.length}/${tasks.length} tasks still have no date, and no question asked`;
    },
  },
  {
    name: "one-due-date",
    ask: `Set the due date of "${STAND}" to the 8th.`,
    check: (r) => {
      const t = byTitle(r, STAND, "season-task");
      return within(t?.data.dueAt, day(8), day(8)) ? null : `dueAt is ${t?.data.dueAt}`;
    },
  },
  {
    name: "clear-dates",
    setup: (r) => ({ id: byTitle(r, STAND, "season-task")?.id, data: { scheduledAt: `${day(6)}T00:00:00${offset}`, dueAt: `${day(7)}T23:59:59${offset}` } }),
    ask: `Remove the dates from "${STAND}".`,
    check: (r) => {
      const t = byTitle(r, STAND, "season-task");
      return !t?.data.dueAt && !t?.data.scheduledAt ? null : `still dated ${t?.data.scheduledAt} / ${t?.data.dueAt}`;
    },
  },
  {
    name: "complete",
    ask: `Mark "${MENU}" as done.`,
    check: (r) => (byTitle(r, MENU, "season-task")?.data.status === "done" ? null : "not done"),
  },
  {
    name: "priority",
    ask: `Make "${STAND}" urgent.`,
    check: (r) => (byTitle(r, STAND, "season-task")?.data.priority === 1 ? null : `priority ${byTitle(r, STAND)?.data.priority}`),
  },
  {
    name: "create",
    ask: `Add a task "Buy wrapping paper" to ${TREE}.`,
    check: (r) => {
      const list = byTitle(r, TREE, "season-list");
      const made = childrenOf(r, list?.id, "season-task").filter((t) => /wrapping paper/i.test(t.title));
      return made.length === 1 ? null : `${made.length} matching tasks under ${TREE}`;
    },
  },
];

const wireName = (name) => name.replaceAll(".", "__");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Applies push mutations to `records` the way the server stores them. */
function apply(records, mutations) {
  const out = new Map(records.map((r) => [r.id, r]));
  for (const m of mutations) {
    if (m.record.deleted) out.delete(m.record.id);
    else out.set(m.record.id, { ...out.get(m.record.id), ...m.record, rev: `e-${randomUUID().slice(0, 8)}` });
  }
  return [...out.values()];
}

/** One model turn: `{ text, calls: [{ id, name, args }], error }` from the backend's SSE. */
async function turn(messages, tools) {
  const res = await fetch(`${BACKEND}/workspaces/eval/assistant/turns`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages, tools }),
  });
  if (!res.ok) return { text: "", calls: [], error: `${res.status} ${(await res.text()).slice(0, 160)}` };
  const calls = new Map();
  let text = "";
  let error = null;
  for (const block of (await res.text()).split("\n\n")) {
    const line = block.split("\n").find((l) => l.startsWith("data: "));
    if (!line) continue;
    const e = JSON.parse(line.slice(6));
    if (e.type === "TEXT_MESSAGE_CONTENT") text += e.delta;
    if (e.type === "TOOL_CALL_START") calls.set(e.toolCallId, { id: e.toolCallId, name: e.toolCallName, args: "" });
    if (e.type === "TOOL_CALL_ARGS") calls.get(e.toolCallId).args += e.delta;
    if (e.type === "RUN_ERROR") error = e.problem?.title ?? "RUN_ERROR";
  }
  return { text, calls: [...calls.values()], error };
}

/** Runs one case from a fresh copy of the seed; `{ name, ok, why, rounds, calls, refused, ms }`. */
async function runCase(c) {
  let records = structuredClone(seed);
  const pre = c.setup?.(records);
  if (pre?.id) records = records.map((r) => (r.id === pre.id ? { ...r, data: { ...r.data, ...pre.data } } : r));
  const descriptors = runtime.listTools(records, opts);
  const byWire = new Map(descriptors.map((t) => [wireName(t.name), t.name]));
  const tools = descriptors.map((t) => ({ name: wireName(t.name), description: t.description, inputSchema: t.inputSchema }));
  const messages = [{ role: "user", content: c.ask }];
  const started = Date.now();
  let calls = 0;
  let refused = 0;
  let rounds = 0;
  let error = null;
  while (rounds < MAX_ROUNDS) {
    rounds += 1;
    if (rounds > 1 || GAP) await sleep(GAP);
    const answer = await turn(messages, tools);
    if (answer.error) {
      error = answer.error;
      break;
    }
    messages.push({ role: "assistant", content: answer.text, ...(answer.calls.length ? { toolCalls: answer.calls.map((k) => ({ id: k.id, name: k.name, arguments: k.args || "{}" })) } : {}) });
    if (!answer.calls.length) break;
    for (const k of answer.calls) {
      calls += 1;
      let parsed = {};
      try {
        parsed = JSON.parse(k.args || "{}");
      } catch {
        parsed = null;
      }
      const name = byWire.get(k.name) ?? k.name;
      const outcome = parsed === null ? { result: { isError: true, content: [{ type: "text", text: "arguments are not JSON" }] }, mutations: [] } : await runtime.runTool(records, name, parsed, opts);
      if (outcome.result.isError) refused += 1;
      records = apply(records, outcome.mutations);
      const content = outcome.result.structuredContent ?? outcome.result.content?.map((p) => p.text).join("\n") ?? null;
      messages.push({ role: "tool", toolCallId: k.id, content: JSON.stringify({ untrusted: true, source: `tool:${name}`, content: outcome.result.isError ? { isError: true, content } : { content } }) });
    }
  }
  const said = messages.filter((m) => m.role === "assistant").map((m) => m.content).filter(Boolean).at(-1) ?? "";
  const why = error ? `model error: ${error}` : c.check(records, said);
  const used = messages.flatMap((m) => m.toolCalls ?? []).map((k) => byWire.get(k.name) ?? k.name);
  return { name: c.name, ok: !why, why, rounds, calls, refused, ms: Date.now() - started, said, used };
}

const results = [];
for (const c of CASES.filter((k) => !ONLY || k.name === ONLY)) {
  const r = await runCase(c);
  results.push(r);
  process.stdout.write(`${r.ok ? "PASS" : "FAIL"} ${r.name.padEnd(15)} rounds=${r.rounds} calls=${r.calls} refused=${r.refused} ${(r.ms / 1000).toFixed(1)}s${r.why ? `  ${r.why}` : ""}\n`);
  if (!r.ok || args.includes("--verbose")) process.stdout.write(`     tools: ${r.used.join(", ") || "none"}\n     said: ${r.said.replace(/\s+/g, " ").slice(0, 300)}\n`);
}
const passed = results.filter((r) => r.ok).length;
process.stdout.write(`${passed}/${results.length} passed\n`);
process.exitCode = passed === results.length ? 0 : 1;
