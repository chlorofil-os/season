// Fills a Season backend workspace with generated cards for performance testing.
//
// It signs in, reads the root's children, and creates the cards planned by src/perf/seedPlan.ts
// through the ChloroFilOS contract's `POST /workspaces/{ws}/cards` (docs/BACKEND.md). Creates are
// idempotent on the card id and the plan is deterministic, so a second run with the same counts,
// seed and date creates nothing new. Open the app once before the first run: the starter workspace
// (Focus, Inbox, ...) is seeded by the client, and only into an empty root.
//
//   SEASON_EMAIL=... SEASON_PASSWORD=... npm run seed:perf -- --url https://host/api
//
// Options (defaults): --seasons 4 --lists 6 --tasks 60 --subtasks 1 --checkitems 2 --seed 1
//                     --workspace <id> (the account's first workspace) --concurrency 8
//                     --date YYYY-MM-DD (today, UTC): due and scheduled times are spread around it
// A server with a private CA (deploy/Caddyfile `tls internal`): NODE_EXTRA_CA_CERTS=<root.crt>.
import { planPerfSeed, type PlannedCard } from "../src/perf/seedPlan";

declare const process: {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string | undefined>>;
  exitCode?: number;
};

interface CardRecord {
  readonly id: string;
  readonly parentId?: string | null;
  readonly orderKey?: string;
  readonly deleted?: boolean;
  readonly binned?: unknown;
}

const DEFAULTS = { seasons: 4, lists: 6, tasks: 60, subtasks: 1, checkitems: 2, seed: 1, concurrency: 8 };

/** `--name value` pairs after the script name. */
function parseArgs(argv: readonly string[]): Map<string, string> {
  const args = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    const value = argv[i + 1];
    if (!name?.startsWith("--") || value === undefined) throw new Error(`Expected --name value, got "${name ?? ""}"`);
    args.set(name.slice(2), value);
  }
  return args;
}

function numberArg(args: Map<string, string>, name: keyof typeof DEFAULTS): number {
  const raw = args.get(name);
  if (raw === undefined) return DEFAULTS[name];
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`--${name} must be a whole number of zero or more`);
  return value;
}

function required(value: string | undefined, what: string): string {
  if (!value) throw new Error(`Missing ${what}`);
  return value;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const base = required(args.get("url"), "--url (the API base, e.g. https://host/api)").replace(/\/+$/, "");
  const email = required(process.env["SEASON_EMAIL"], "SEASON_EMAIL");
  const password = required(process.env["SEASON_PASSWORD"], "SEASON_PASSWORD");
  const concurrency = Math.max(1, numberArg(args, "concurrency"));

  const login = await fetch(`${base}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password, bearer: true }),
  });
  if (!login.ok) throw new Error(`Sign-in failed (${login.status})`);
  const { token } = (await login.json()) as { token?: string };
  const headers = { Authorization: `Bearer ${required(token, "bearer token in the sign-in response")}` };

  const api = async (path: string, init: RequestInit = {}): Promise<Response> =>
    fetch(`${base}${path}`, { ...init, headers: { ...headers, ...init.headers } });

  let workspace = args.get("workspace");
  if (!workspace) {
    const res = await api("/workspaces");
    if (!res.ok) throw new Error(`GET /workspaces ${res.status}`);
    const body = (await res.json()) as { items: { id: string }[] };
    workspace = required(body.items[0]?.id, "a workspace for this account");
  }
  const cards = `/workspaces/${workspace}/cards`;

  const rootRes = await api(`${cards}/root?depth=1`);
  if (!rootRes.ok) throw new Error(`GET ${cards}/root ${rootRes.status}`);
  const subtree = (await rootRes.json()) as { records: CardRecord[] };
  const children = subtree.records.filter((card) => card.parentId === "root" && !card.deleted);
  if (children.length === 0) {
    throw new Error("The workspace is empty. Open the app once so it seeds the starter workspace, then run this again.");
  }

  const date = args.get("date") ?? new Date().toISOString().slice(0, 10);
  const now = new Date(`${date}T12:00:00.000Z`);
  if (Number.isNaN(now.getTime())) throw new Error("--date must be YYYY-MM-DD");
  const options = {
    seasons: numberArg(args, "seasons"),
    listsPerSeason: numberArg(args, "lists"),
    tasksPerList: numberArg(args, "tasks"),
    subtasksPerTask: numberArg(args, "subtasks"),
    checkitemsPerTask: numberArg(args, "checkitems"),
    seed: numberArg(args, "seed"),
    now,
  };
  // The ids do not depend on the order key, so a first plan tells which root children are this
  // seed's own Seasons from an earlier run; the Seasons go after the last of the other children.
  const own = new Set(planPerfSeed({ ...options, afterOrderKey: null }).map((card) => card.id));
  const others = children.filter((card) => !own.has(card.id));
  const afterOrderKey = others.map((card) => card.orderKey ?? "").sort().at(-1) ?? null;
  const plan = planPerfSeed({ ...options, afterOrderKey });

  // A parent must exist before its children: create one tree level at a time.
  const depth = new Map<string, number>([["root", 0]]);
  const levels: PlannedCard[][] = [];
  for (const card of plan) {
    const level = (depth.get(card.parentId) ?? 0) + 1;
    depth.set(card.id, level);
    (levels[level - 1] ??= []).push(card);
  }

  let created = 0;
  let replayed = 0;
  const started = Date.now();
  const create = async (card: PlannedCard): Promise<void> => {
    const res = await api(cards, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(card),
    });
    if (res.status === 201) created += 1;
    else if (res.status === 200) replayed += 1;
    else throw new Error(`Creating ${card.type} "${card.title}" failed (${res.status}): ${await res.text()}`);
  };
  for (const level of levels) {
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let card = level[next++]; card; card = level[next++]) await create(card);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, level.length) }, worker));
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`workspace ${workspace}: ${plan.length} planned, ${created} created, ${replayed} already there, ${seconds}s`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
