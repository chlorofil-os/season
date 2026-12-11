# Season — Low-Level Design (LLD)

**App Name:** Season  
**Framework:** ChloroFilOS (`@chlorofil-os/core`, `@chlorofil-os/react`)  
**Date:** 2026-12-01  

---

## 1. Repository & Directory Structure

```text
seasons/
├── index.html
├── public/                            # Copied into the build: robots.txt (keeps crawlers off /api and /mcp), favicon.svg
├── package.json
├── tailwind.config.js                 # Season's own token → utility mapping, motion, radii; chlorofilContent in `content` (Section 6.5)
├── tsconfig.json
├── vite.config.ts
├── electron-builder.yml               # Desktop build targets (DESKTOP.md §5)
├── docs/
│   ├── SPECS.md
│   ├── HLD.md
│   ├── LLD.md
│   ├── BACKEND.md
│   └── DESKTOP.md
├── electron/
│   ├── main.ts                        # Electron main process, tray, globalShortcut, IPC
│   ├── preload.ts                     # contextBridge API (window.seasonDesktop)
│   ├── db.ts                          # SQLite tables (workspace, audit) behind IPC handlers
│   ├── updater.ts                     # electron-updater configuration
│   └── tsconfig.json                  # Compiles main/preload into dist-electron/
└── src/
    ├── main.tsx                       # Registers functions, card types, and calls mountChlorofil(root, mountOptions())
    ├── config.ts                      # SEASON_CONFIG: every MountOptions value, built-in type set (Section 7.2)
    ├── index.css                      # Tailwind directives + Season's full :root / .dark token set (Section 6.5)
    ├── seed.ts                        # seedSeasonWorkspace + seedIfEmpty (Sections 7.1, 7.4)
    ├── appCommands.ts                 # registerCommands entries (Move open tasks to Inbox, Section 6.2; Mark done / Reopen, Section 7)
    ├── strings.ts                     # All copy: EMPTY (views), TYPE_NAMES, ME_TEXT, ACTION_REFUSALS, REFUSALS, ERRORS, SHELL_STRINGS (MountOptions.strings, Sections 6.3, 6.6, 7.2, 7.5)
    ├── account.ts                     # setAccount / getAccount: the signed-in user for the Me views (Section 7.4)
    ├── connectedApps.ts               # setConnectedApps / getConnectedApps: the Me card's connected apps client (Section 7.4)
    ├── errors.ts                      # BackendError (kind, status) and friendlyError: server failures in the user's words (Section 7.5)
    ├── signin/
    │   ├── SignIn.tsx                 # Sign-in / sign-up screen before the mount (Section 7)
    │   ├── BootFailed.tsx             # Branded "Season could not start" panel with Reload (Section 7)
    │   └── bootTheme.ts               # The sign-in screen's and boot panel's theme: cached ui.theme, else prefers-color-scheme (Section 7)
    ├── adapters/
    │   └── electronStorage.ts         # Implements ChloroFilOS StorageAdapter over seasonDesktop
    ├── effects/
    │   ├── reminderSync.ts            # App-level reminder sync (pure diffReminders + store subscriber)
    │   └── badgeSync.ts               # Desktop badge count (Overdue + Today query, DESKTOP.md §3.2)
    ├── functions/
    │   └── dateFunctions.ts           # registerFunction("season.today"), etc.
    ├── markdown/                      # Task notes (Section 6.8); no card type imports React from here
    │   ├── parse.ts                   # Pure parser → Block / Inline AST, isSafeHref, setTaskChecked
    │   ├── edit.ts                    # Pure toolbar / key edits (wrapInline, toggleLineFormat, continueList…)
    │   ├── count.ts                   # countWords: words of the rendered text (the editor's footer)
    │   └── Markdown.tsx               # AST → React elements (no HTML), task boxes as role="checkbox" buttons
    ├── card-types/
    │   ├── index.ts                   # registerSeasonCardTypes()
    │   ├── shared.ts                  # Shared types, constants, rollup helpers
    │   ├── task.ts                    # season-task CardTypeDef + actions
    │   ├── checkitem.ts               # season-checkitem (leaf) CardTypeDef + actions
    │   ├── list.ts                    # season-list CardTypeDef + actions
    │   ├── cycle.ts                   # season-cycle CardTypeDef + actions
    │   ├── focus.ts                   # season-focus CardTypeDef
    │   ├── focusSection.ts            # season-focus-section (leaf) CardTypeDef
    │   └── me.ts                      # season-me (singleton account card) CardTypeDef
    └── views/
        ├── task/
        │   ├── TaskThumbnail.tsx
        │   └── TaskFull.tsx
        ├── checkitem/
        │   ├── CheckItemThumbnail.tsx
        │   └── CheckItemFull.tsx
        ├── list/
        │   ├── ListThumbnail.tsx
        │   └── ListFull.tsx
        ├── cycle/
        │   ├── CycleThumbnail.tsx
        │   └── CycleFull.tsx
        ├── focus/
        │   ├── FocusThumbnail.tsx
        │   ├── FocusFull.tsx
        │   ├── focusSections.ts       # Section counts past one query page (Section 6.2)
        │   ├── sectionQueries.ts      # Pure: sectionQueries, sectionOf, settingsFromFacts
        │   └── useFocusSection.ts     # useFocusSection, useDayTick
        ├── focusSection/
        │   ├── FocusSectionThumbnail.tsx
        │   ├── FocusSectionFull.tsx
        │   └── SectionParts.tsx       # SectionIcon, sectionEmptyText, rowFacts
        ├── me/
        │   ├── MeThumbnail.tsx
        │   ├── MeFull.tsx
        │   └── Avatar.tsx             # Round badge with up to two initials
        └── shared/
            ├── actionResult.ts        # reportRefusal: refused ctx write → error toast (Section 6.3)
            ├── AddChildButton.tsx     # "Add …" button → title field → ctx.addChild with { title } (Section 6.2)
            ├── editLock.ts            # editLock(ctx): meta.locked / readOnly → disabled + hint (Section 6.3)
            ├── EmptyHint.tsx          # Full-view empty state: muted SeasonMark, message, optional next step (Section 6.6)
            ├── LockedHint.tsx         # "Locked — Season closed" banner and thumbnail lock mark
            ├── MarkdownEditor.tsx     # Notes field: Write / Preview tabs, toolbar, keys, limit hint (Section 6.8)
            └── SeasonMark.tsx         # The note-stack mark as inline SVG, --season-mark-* colours (Section 6.5)
```

---

## 2. Data Schemas & TypeScript Interfaces

### 2.1 Shared Domain Types (`src/card-types/shared.ts`)

```ts
export type TaskStatus = "todo" | "in_progress" | "blocked" | "done" | "cancelled";
export type TaskPriority = 1 | 2 | 3 | 4; // 1: Urgent, 2: High, 3: Medium, 4: Low
export type CyclePhase = "planning" | "active" | "completed";

export const TASK_STATUSES: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "blocked",
  "done",
  "cancelled",
];

export interface RollupCounts {
  readonly totalCount: number;
  readonly doneCount: number;
  readonly inProgressCount: number;
  readonly blockedCount: number;
  readonly overdueCount: number;
  readonly effortTotal: number;
  readonly effortDone: number;
}
```

### 2.2 Card Data Models

#### `season-task`

```ts
export const TASK_TYPE = "season-task" as const;

export interface TaskData {
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly dueAt: string | null;       // RFC 3339 date-time with offset; an all-day pick is stored as local 23:59:59.999 with the local offset (localIsoWithOffset, src/localIso.ts)
  readonly scheduledAt: string | null; // RFC 3339 date-time with offset; a day pick is stored as local 00:00:00.000 converted to an instant
  readonly effort: number | null;      // >= 0
  readonly tags: readonly string[];    // non-empty, trimmed, lowercase strings
  readonly assigneeIds: readonly string[]; // user/principal IDs from workspace.people.list
  readonly description: string;        // markdown notes (Section 6.8), at most MAX_DESCRIPTION_LENGTH = 50_000 UTF-16 code units; agents write it with setDescription / setChecked (Section 4.1)
  readonly completedAt: string | null; // RFC 3339 date-time with offset (from action args)
}
```

- **Default Data:** `{ status: "todo", priority: 3, dueAt: null, scheduledAt: null, effort: null, tags: [], assigneeIds: [], description: "", completedAt: null }`.
- **Validation (`isValid`):** Checks non-null object, valid `status`, integer `priority` in `1..4`, `dueAt`/`scheduledAt`/`completedAt` are each `null` or an RFC 3339 date-time with offset (`/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/`) for which `Date.parse` succeeds, `effort` is `null` or finite `number >= 0`, `tags` is `string[]` where every tag is non-empty (`t.length > 0`), trimmed, and lowercase (`t === t.trim().toLowerCase()`), `assigneeIds` is `string[]` of non-empty strings, and `description` is a `string` of at most `MAX_DESCRIPTION_LENGTH` (50,000) characters (`.length`, the unit a textarea's `maxLength` counts). The cap keeps one card's data, and with it every sync push and audit entry, bounded.

#### `season-checkitem` (`leaf: true`)

```ts
export const CHECKITEM_TYPE = "season-checkitem" as const;

export interface CheckItemData {
  readonly done: boolean;
}
```

- **Default Data:** `{ done: false }`.
- **Validation (`isValid`):** Non-null object; `typeof data.done === "boolean"`.

#### `season-list`

```ts
export const LIST_TYPE = "season-list" as const;

export interface ListData {
  readonly description: string;
  readonly defaultLayout: "list" | "board" | "table" | "calendar" | "timeline" | "grid";
  readonly color?: string;
  readonly inbox?: true;               // marks the quick-capture Inbox (Section 7.1)
}
```

- **Default Data:** `{ description: "", defaultLayout: "list" }`.
- **Validation (`isValid`):** Non-null object; `description` string; `defaultLayout` in the enum; `color` absent or a `#RRGGBB` string; `inbox` absent or `true`.

#### `season-cycle` (Season)

```ts
export const CYCLE_TYPE = "season-cycle" as const;

export interface CycleData {
  readonly phase: CyclePhase;
  readonly startDate: string | null;   // local calendar day YYYY-MM-DD; null until set
  readonly endDate: string | null;     // local calendar day YYYY-MM-DD; null until set
  readonly goal: string;
  readonly defaultLayout: "grid" | "list" | "board" | "calendar" | "timeline" | "table";
  readonly moveOpenToInbox?: true;     // Close refusal's Move to Inbox request; src/effects/inboxRequests.ts clears it (Section 6.2)
}
```

- **Default Data:** `{ phase: "planning", startDate: null, endDate: null, goal: "", defaultLayout: "grid" }`. `defaultData` has no clock, so the dates are set by the creating view or the seed (Section 7.1).
- **Validation (`isValid`):** Non-null object; `phase` in `CyclePhase`; `startDate`/`endDate` each `null` or a valid `YYYY-MM-DD` day, and `startDate <= endDate` when both are set; `goal` string; `defaultLayout` in the enum.
- **Archive & Lock:** `archive: true`, `locked: (data) => data.phase === "completed"`, `lockSubtree: true`. ChloroFilOS (spec 01-model §5) then refuses `locked` for every caller on the cycle and every descendant: rename, `setData`, card actions, trash, delete, arrivals, reorders and leaves. The one exception is an action declared `whileLocked: true`, which runs on the locked card itself; `reopen` (Section 4.3) is that action, so a closed Season can always be reopened. Locks do not apply to load, import, sync merge or undo.

#### `season-focus`

```ts
export const FOCUS_TYPE = "season-focus" as const;

export interface FocusData {
  readonly showCompletedToday: boolean;
  readonly horizonDays: number;        // default 7
}
```

- **Default Data:** `{ showCompletedToday: false, horizonDays: 7 }`. Focus's own queries moved to its sections; the data is kept valid and is used only by "Add the default sections" (Section 6.2), which copies it into the four new sections.
- **Validation (`isValid`):** Non-null object; `showCompletedToday` boolean; `horizonDays` integer in `1..90`.
- **Placement:** Top level only: under `root` or a folder. It has no `allowedParents`, but no Season type accepts it (`season-cycle` no longer lists `season-focus` in `acceptsChildren`).
- **Children:** `acceptsChildren: ["season-focus-section"]`, `defaultChildType: "season-focus-section"`.
- **Read Scope:** `readScope: "parent"`.
- **`summarize`:** Text "N sections" ("1 section"), counting the `season-focus-section` children; status `{ label: "Focus", tone: "info" }`; no facts.

#### `season-focus-section`

```ts
export const FOCUS_SECTION_TYPE = "season-focus-section" as const;

export const FOCUS_SECTION_KINDS = ["overdue", "today", "upcoming", "highPriority"] as const;
export type FocusSectionKind = (typeof FOCUS_SECTION_KINDS)[number];

export interface FocusSectionData {
  readonly kind: FocusSectionKind;
  readonly showCompletedToday: boolean; // applies to "today"
  readonly horizonDays: number;         // applies to "upcoming"
}
```

- **Default Data:** `{ kind: "today", showCompletedToday: false, horizonDays: 7 }`. Every kind carries both settings, so changing the kind keeps them.
- **Validation (`isValid`):** Non-null object; `kind` in `FOCUS_SECTION_KINDS`; `showCompletedToday` boolean; `horizonDays` integer in `1..90`.
- **Placement:** `acceptsChildren: false`, `allowedParents: ["season-focus"]`.
- **Read Scope:** `readScope: { ancestor: "container" }`: the nearest `container` above it, which is the root or the folder its Focus sits in. A parent scope would match no task, since Focus holds only sections.
- **`summarize`:** Facts `season.sectionKind`, `season.horizonDays` and `season.showCompletedToday`, because a thumbnail gets no `data`. Text from `FOCUS_SECTION_TEXT.summaries`: "Overdue tasks", "Due or scheduled today", "Due or scheduled in the next N days" ("the next day" when N = 1), "Open P1 and P2 tasks".
- **Titles:** `focusSectionTitle(kind, horizonDays)` gives the title the seed and "Add the default sections" use: Overdue, Today, Next N Days (Tomorrow when N = 1), High Priority.

#### `season-me`

```ts
export const ME_TYPE = "season-me" as const;
export type MeData = Readonly<Record<string, never>>;
```

- **Default Data:** `{}`. The card holds nothing: who is signed in comes from the session (`src/account.ts`), so every member sees themselves.
- **Validation (`isValid`):** plain object with no keys.
- **Placement:** `acceptsChildren: false`, `allowedParents: ["container"]`, `singleton: true` (one per workspace), `tileSpan` 1x1, icon `circle-user`.
- **`summarize`:** text "Your account"; no facts, no status. **`describe`:** "The signed-in user's account: name, email and Sign out". No actions.

---

## 3. Card Type Definitions & Pure Logic

### 3.1 `summarize` & Fact Rollups

**Instants.** `env.now` is a UTC ISO string (`SummaryEnv.now`, `toISOString()` form). Stored dates carry any offset, so `summarize` never compares them as strings: it compares `Date.parse(data.dueAt)` with `Date.parse(env.now)` numerically. Published date facts and `wakeAt` are normalized with the shared helper `toUtcIso(s) = new Date(Date.parse(s)).toISOString()` (deterministic: no clock read). ChloroFilOS query filters compare two strings lexicographically (spec 04-facts-query §3.3), so normalized `Z` facts order correctly against the `Z` instants that the date functions (Section 5) return.

#### `season-task` `summarize(data, children, env)`

1. Determine if task is active: `active = data.status !== "done" && data.status !== "cancelled"`.
2. Compute `overdue`: `active && data.dueAt !== null && Date.parse(env.now) >= Date.parse(data.dueAt)`.
3. Compute child subtask rollups using `rollupChildFacts(children)` (which reads `season.totalCount`, `season.doneCount`, `season.inProgressCount`, `season.blockedCount`, `season.overdueCount`, `season.effortTotal`, `season.effortDone` from direct children).
4. Combine own contribution with child rollups:
   - `ownTotal = data.status === "cancelled" ? 0 : 1`, `ownDone = data.status === "done" ? 1 : 0` (a cancelled task counts toward neither `totalCount` nor `doneCount`)
   - `ownInProgress = data.status === "in_progress" ? 1 : 0`
   - `ownBlocked = data.status === "blocked" ? 1 : 0`
   - `ownOverdue = overdue ? 1 : 0`
   - `ownEffort = data.status === "cancelled" ? 0 : (data.effort ?? 0)`, `ownEffortDone = data.status === "done" ? ownEffort : 0`
5. Compute `wakeAt`: if `active && data.dueAt !== null && Date.parse(env.now) < Date.parse(data.dueAt)`, set `wakeAt: toUtcIso(data.dueAt)`. `wakeAt` only re-runs `summarize` so `season.overdue` flips; it never raises a notification (Section 6.4).
6. Compute the status badge `status: { label, tone }` (ChloroFilOS `Summary` has no top-level `tone`; the tile tone is `status.tone`):
   - `{ label: "Overdue", tone: "danger" }` if `overdue`
   - `{ label: "Done", tone: "success" }` if `data.status === "done"`
   - `{ label: "Blocked", tone: "warning" }` if `data.status === "blocked"`
   - `{ label: "In Progress" | "Cancelled" | "Todo", tone: "neutral" }` otherwise, by status.
7. Compute the priority badge `badge` (`priorityBadge(data)`; ChloroFilOS draws `Summary.badge` in list rows, tile headers, the tree and board cards): `{ value: "P1", tone: "danger" }` or `{ value: "P2", tone: "warning" }` when `active` and the priority is 1 or 2; omitted for P3, P4 and for a done or cancelled task.
8. Compute the row text (`formatTaskSummary`, the line a list row shows under the title, Section 6.2), parts joined with `" · "`:
   - `"Overdue"` if `overdue`, else `STATUS_LABELS[data.status]` (`To do`, `In progress`, `Blocked`, `Done`, `Cancelled`);
   - while `active` and `data.dueAt !== null`: `"Due " + <day>`, the stored value's own calendar day (`dueAt.slice(0, 10)`, the day the user picked, not the UTC day) as `16 Jun`, with the year (`4 Jan 2027`) when it differs from the year of `env.now` (UTC); month names are `MONTHS_SHORT` in `src/strings.ts`;
   - when the task has subtasks: `"<doneCount>/<totalCount> subtasks"` from the child rollup.

   The priority is not in the text (the badge carries P1 and P2). Examples: `To do · Due 16 Jun · 1/3 subtasks`, `Overdue · Due 14 Jun`, `Done`.
9. Return:

```ts
{
  text: formatTaskSummary(data, overdue, childRollup.doneCount, childRollup.totalCount, env.now.slice(0, 4)),
  status: { label: statusLabel, tone },
  badge, // omitted when undefined
  wakeAt, // omitted when undefined
  facts: {
    "season.status": data.status,
    "season.priority": data.priority,
    "season.dueAt": data.dueAt === null ? null : toUtcIso(data.dueAt),
    "season.scheduledAt": data.scheduledAt === null ? null : toUtcIso(data.scheduledAt),
    // display facts: the Table and Board show a fact's value as stored (Section 6.2)
    "season.statusLabel": STATUS_LABELS[data.status],
    "season.priorityLabel": PRIORITY_LABELS[data.priority],
    "season.dueDay": data.dueAt === null ? null : data.dueAt.slice(0, 10), // the stored value's own day
    // timeline start: the scheduled date, else the due date (ChloroFilOS's timeline drops items with no start)
    "season.startAt": data.scheduledAt !== null ? toUtcIso(data.scheduledAt) : data.dueAt !== null ? toUtcIso(data.dueAt) : null,
    "season.completedAt": data.completedAt === null ? null : toUtcIso(data.completedAt),
    "season.effort": data.effort,
    "season.tags": [...data.tags],
    "season.assigneeIds": [...data.assigneeIds],
    "season.overdue": overdue,
    "season.totalCount": ownTotal + childRollup.totalCount,
    "season.doneCount": ownDone + childRollup.doneCount,
    "season.inProgressCount": ownInProgress + childRollup.inProgressCount,
    "season.blockedCount": ownBlocked + childRollup.blockedCount,
    "season.overdueCount": ownOverdue + childRollup.overdueCount,
    "season.effortTotal": ownEffort + childRollup.effortTotal,
    "season.effortDone": ownEffortDone + childRollup.effortDone,
  },
}
```

#### `season-list` & `season-cycle` `summarize(data, children)`

Uses the same shared pure helper `rollupChildFacts(children)` in `src/card-types/shared.ts`:

- Iterates direct `children` and sums the pre-rolled-up numeric facts (`season.totalCount`, `season.doneCount`, `season.inProgressCount`, `season.blockedCount`, `season.overdueCount`, `season.effortTotal`, `season.effortDone`).
- Because `season-task`, `season-list`, and `season-cycle` all publish the exact same rollup fact keys (with `season-task` already including its own nested subtasks), `rollupChildFacts` aggregates uniformly to any depth with **zero omission and zero double-counting**. Non-rollup cards (e.g., `note`, `link`, `file`) have no `season.totalCount` fact and are ignored.
- Computes `completionPct = totalCount === 0 ? 0 : Math.round((doneCount / totalCount) * 100)`.
- Returns `text` (e.g., `"5/8 done · 1 overdue"` or `"No tasks yet"`), `progress` (`doneCount / totalCount`, omitted when `totalCount` is `0`), a `status: { label, tone }` badge and all `season.*` rollup facts. List badge: `"<N> overdue"`/`danger` when any task is overdue, `"All done"`/`success` when every counted task is done, else `"Active"`/`neutral`. Cycle badge: label `data.phase`; tone `success` when `completed`, else `danger` when any task is overdue, else `info` when `active`, else `neutral`.
- `season-list` also publishes `"season.inbox": data.inbox === true`.
- `season-cycle` also publishes `"season.phase": data.phase`, `"season.startDate": data.startDate`, `"season.endDate": data.endDate` (local `YYYY-MM-DD` days or `null`), so `CycleThumbnail` needs no `data`.

#### `season-checkitem` `summarize(data)`

Returns `{ text: "", status: { label: data.done ? "Done" : "Todo", tone: data.done ? "success" : "neutral" }, facts: { "season.done": data.done } }`. It publishes no `season.totalCount`, so `rollupChildFacts` ignores checklist items.

### 3.2 `describe(data)` (Search & Assistant Indexing)

- `season-task`: a facts line, `[data.status, "P" + data.priority, ...data.tags].join(" ")`, then, when the notes are not blank, an empty line and `data.description` verbatim (`"in_progress P1 work q2\n\n## Plan\n- [ ] Draft…"`). The markdown stays intact, so an assistant or MCP client reads the notes as people wrote them, checklist state included.
- ChloroFilOS uses the text two ways: content search (`workspace.search` with `content: true`, the switcher) matches the whole text and squashes whitespace in its snippet, so notes stay searchable past any length; `describe` in `workspace.card.get`, card resources and the assistant context is cut to 2 KB UTF-8 by the framework (`describeCard`, spec 08-assistant §3), so an outside agent sees only the first ~2 KB of long notes. `data` itself goes to `ui` callers only. Raising or bypassing that cut is a framework change (Later in `tmp/qol-plan.md`). Agents write notes with `setDescription` and tick items with `setChecked` (Section 4.1).
- `season-list`: `data.description`
- `season-cycle`: `[data.phase, data.startDate, data.endDate, data.goal].filter(Boolean).join(" ")`

---

## 4. Command Registry Actions (`cardAction` & `batchAction`)

All mutations use `cardAction` / `batchAction` from `@chlorofil-os/core` with `MUTATING` annotations (`{ readOnlyHint: false, destructiveHint: false, idempotentHint: false }`).

`run` receives only the card's own `data` and `args` (no children, summary or clock). A precondition that fails makes `run` throw an `Error` whose message states the reason; ChloroFilOS returns it as the refusal `actionFailed` `{ name, message }` and changes nothing.

### 4.1 `season-task` Actions

| Action Key | Tool Name | Input Schema | Behavior |
| --- | --- | --- | --- |
| `complete` | `card.season-task.complete` | `{ type: "object", properties: { completedAt: { type: "string", format: "date-time" } }, required: ["completedAt"], additionalProperties: false }` | Sets `status: "done"`, `completedAt: args.completedAt`. `completedAt` is required because ChloroFilOS calls `run(data, args)` with no clock, so the timestamp can only arrive through `args`; every caller (UI, command palette, assistant, MCP client) passes `new Date().toISOString()` at call time. |
| `reopen` | `card.season-task.reopen` | `{ type: "object", properties: {}, additionalProperties: false }` | Allowed only when `status` is `done` or `cancelled` (otherwise throws `ACTION_REFUSALS.taskReopenNotFinished`); sets `status: "todo"`, `completedAt: null`. |
| `setStatus` | `card.season-task.setStatus` | `{ type: "object", properties: { status: { enum: TASK_STATUSES }, completedAt: { type: "string", format: "date-time" } }, required: ["status"], additionalProperties: false }` | Updates `status`; sets `completedAt: args.completedAt` when `"done"` (required in that case, see `complete`), clears it otherwise. ChloroFilOS tool schemas accept only a JSON Schema 2020-12 keyword subset (no `if`/`then`, `$ref`, `anyOf`, `allOf`; `core/jsonSchema.ts` `checkSchema`), so the "`completedAt` required for `done`" rule is enforced in `run` (throws `ACTION_REFUSALS.completedAtRequired`, "Give a completion time (completedAt) to mark a task done."), not in the schema. |
| `setPriority` | `card.season-task.setPriority` | `{ type: "object", properties: { priority: { type: "integer", minimum: 1, maximum: 4 } }, required: ["priority"], additionalProperties: false }` | Updates `priority`. |
| `reschedule` | `card.season-task.reschedule` | `{ type: "object", properties: { dueAt: { type: "string" }, scheduledAt: { type: "string" } }, additionalProperties: false }` | Sets `dueAt` and/or `scheduledAt` (each an ISO date-time with offset). Throws `ACTION_REFUSALS.noDateGiven` with neither, `dateNeedsOffset` for a value without an offset (the schema has no `format` so the model gets this wording, not the generic argument error), and `startAfterDue` when both are given out of order. Clearing is `clearDates`. The description names the Calendar and Timeline and gives an example, for weaker models. The reminder-sync effect (Section 6.4) schedules or cancels the reminder; the action itself does not. |
| `clearDates` | `card.season-task.clearDates` | `{ type: "object", properties: { fields: { type: "array", items: { enum: ["dueAt", "scheduledAt"] }, minItems: 1, uniqueItems: true } }, required: ["fields"], additionalProperties: false }` | Sets the named dates to `null`. Annotated `DESTRUCTIVE`, so the assistant and other non-`ui` callers confirm it ("Allow" only); the Task view calls it when a date field is emptied. |
| `assign` | `card.season-task.assign` | `{ type: "object", properties: { assigneeIds: { type: "array", items: { type: "string" } } }, required: ["assigneeIds"], additionalProperties: false }` | Replaces `assigneeIds` (deduplicated). |
| `setTags` | `card.season-task.setTags` | `{ type: "object", properties: { tags: { type: "array", items: { type: "string" } } }, required: ["tags"], additionalProperties: false }` | Trims, lowercases, deduplicates, and filters out empty strings before storing `tags`. |
| `addTag` | `card.season-task.addTag` | `{ type: "object", properties: { tag: { type: "string" } }, required: ["tag"], additionalProperties: false }` | Normalizes (`trim().toLowerCase()`) and appends `tag` if non-empty and not already present. |
| `batchComplete` | `card.season-task.batchComplete` | `batchAction` over selected `season-task` cards; args `{ type: "object", properties: { completedAt: { type: "string", format: "date-time" } }, required: ["completedAt"], additionalProperties: false }` | Marks all selected tasks `"done"` with the same `completedAt`. |
| `batchSetStatus` | `card.season-task.batchSetStatus` | `batchAction` over selected `season-task` cards; args `{ type: "object", properties: { status: { enum: TASK_STATUSES }, completedAt: { type: "string", format: "date-time" } }, required: ["status"], additionalProperties: false }` | Applies `setStatus` semantics to every selected task in one audit entry and one undo step; `run` throws when `status` is `"done"` without `completedAt` (same schema-subset reason as `setStatus`). |
| `batchSchedule` | `card.season-task.batchSchedule` | `batchAction` over selected `season-task` cards; args `{ type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"], additionalProperties: false }` | Spreads the selected tasks, in `cardIds` order, over the calendar days `from`..`to` (both included, date part only) with `spreadDays` (`shared.ts`): each gets `scheduledAt` at 00:00:00 of its first day and `dueAt` at 23:59:59 of its last, in `from`'s offset; more tasks than days share days. Refuses a value without an offset, a backwards range, or no tasks. One call for "plan these from the 4th to the 20th". |
| `setDescription` | `card.season-task.setDescription` | `{ type: "object", properties: { text: { type: "string", maxLength: 50000 } }, required: ["text"], additionalProperties: false }` | Replaces the notes (`description`) with `text` as given: the notes write path for MCP clients and the assistant (`workspace.card.setData` is `ui`-only). The schema's `maxLength` counts code points and `isValid` UTF-16 units, so `run` checks `text.length` itself and throws `ACTION_REFUSALS.notesTooLong` ("Notes can be at most 50,000 characters."). Result `{ length }`. The task view saves notes with `ctx.setData` (Section 6.8). |
| `setChecked` | `card.season-task.setChecked` | `{ type: "object", properties: { line: { type: "integer", minimum: 0 }, checked: { type: "boolean" } }, required: ["line", "checked"], additionalProperties: false }` | Ticks or clears the task item on 0-based `line` of the notes (`setTaskChecked`, Section 6.8): only the box character changes. A line that is no task item throws `ACTION_REFUSALS.notChecklistLine` ("Line N of the notes is not a checklist item."); one already in that state is a no-op. In `describe` (Section 3.2) the notes start two lines below the facts line, so notes line `n` is describe line `n + 2`. Result `{ line, checked }`. Preview's checkboxes call it, so a tick is its own undo step: ChloroFilOS merges only `workspace.card.setData` calls on one card under 1 s apart (audit `COALESCE_MS`), not card actions. |
| `dropStatus` | `card.season-task.dropStatus` | `{ type: "object", properties: { value: { enum: ["todo", "in_progress", "blocked", "cancelled", "To do", "In progress", "Blocked", "Cancelled"] } }, required: ["value"], additionalProperties: false }` (the four keys and their `STATUS_LABELS`) | The board layout's `dropAction` (Section 6.2). ChloroFilOS calls it with only `{ value }`, the lane value, which is the status label because the board groups by `season.statusLabel`; so it cannot carry a `completedAt`. `"done"` and `"Done"` are outside the enum, `checkCall` refuses them, and the Done lane accepts no drops. A status key is accepted too. Otherwise behaves as `setStatus` with the status `value` names. |

### 4.2 `season-checkitem` Actions

- `toggle`: Flips `done: !data.done`.

### 4.3 `season-cycle` Actions

Every reason a cycle or task action throws is Season copy from `ACTION_REFUSALS` in `src/strings.ts`: it reaches the user as a toast (Section 6.3) and MCP clients and the assistant as the refusal text (`actionFailed`, `params.message`), so a reason about an argument names it.

- `activate`: Allowed only when `phase === "planning"` (otherwise throws "Only a Season in planning can be activated."); sets `phase: "active"`.
- `close`: Input `{ type: "object", properties: { openTaskCount: { type: "integer", minimum: 0 } }, required: ["openTaskCount"], additionalProperties: false }`. `run` cannot see the cycle's descendants, so the caller passes `openTaskCount = season.totalCount − season.doneCount` from the cycle's own facts (cancelled tasks are in neither count): CycleFull from `ctx.summary`, the assistant and MCP clients from `workspace.card.get`. The check trusts that count, since ChloroFilOS gives card actions no other way to see descendants. A closed cycle throws "This Season is already closed.". When `openTaskCount > 0`, `run` throws `ACTION_REFUSALS.openTasksRemain(N)` ("3 open tasks remain. Finish or move them to the Inbox first.", singular for 1) and the cycle stays open (refusal `actionFailed`, `params.message`). Otherwise it sets `phase: "completed"`, which locks the cycle and its subtree (`lockSubtree`). CycleFull's close flow is in Section 6.2.
- `reopen`: Declared `whileLocked: true`, so it runs on the locked cycle. Allowed only when `phase === "completed"` (otherwise throws "Only a closed Season can be reopened."); sets `phase: "active"`, which unlocks the subtree. Requires `confirm` in UI.

---

## 5. Pure Function References (`src/functions/dateFunctions.ts`)

Registered before `mountChlorofil` via `registerFunction` so saved `query` cards and the Focus section views filter relative to the **user's local calendar day** (not UTC midnight). Each function accepts an optional `tzOffsetMinutes` (an explicit integer for deterministic tests). When `tzOffsetMinutes` is omitted, each boundary is computed in the runtime's local time zone from the local fields of `new Date(env.now)` (`new Date(y, m, d, 0, 0, 0, 0)` / `new Date(y, m, d + days, 23, 59, 59, 999)`), not by shifting with the current offset, so DST transition days and windows that cross a transition get the right edges. `FunctionEnv` carries only `now` (a UTC ISO string), no time zone. Instants are returned as `toISOString()` strings, the same form as the normalized date facts (Section 3.1).

**Referencing a function in a query.** ChloroFilOS evaluates a filter `value` of the exact shape `{ fn, args }` (both keys, nothing else) once per query run, with that run's `now` (spec 04-facts-query §3.3). `args` is required, `{}` when there are none:

```ts
{ fact: "season.dueAt", op: "lte", value: { fn: "season.todayEnd", args: {} } }
{ fact: "season.dueAt", op: "lte", value: { fn: "season.daysFromNow", args: { days: 7 } } }
```

| Function Name | Args Schema | Return Value |
| --- | --- | --- |
| `season.today` | `{ type: "object", properties: { tzOffsetMinutes: { type: "integer" } }, additionalProperties: false }` | Local `YYYY-MM-DD` computed by shifting `env.now` by `tzOffsetMinutes`. |
| `season.todayStart` | `{ type: "object", properties: { tzOffsetMinutes: { type: "integer" } }, additionalProperties: false }` | UTC ISO instant corresponding to local `00:00:00.000` of today. |
| `season.todayEnd` | `{ type: "object", properties: { tzOffsetMinutes: { type: "integer" } }, additionalProperties: false }` | UTC ISO instant corresponding to local `23:59:59.999` of today. |
| `season.daysFromNow` | `{ type: "object", properties: { days: { type: "integer" }, tzOffsetMinutes: { type: "integer" } }, required: ["days"], additionalProperties: false }` | UTC ISO instant for local `23:59:59.999` at `today + days`. |

---

### 5.1 Complete queries (`src/functions/queryAll.ts`)

`queryCards` returns one page: 100 matches by default (`QUERY_LIMIT`), 500 at most (`MAX_QUERY_LIMIT`), and has no offset. App-level code that must see every match uses `queryAll(tree, scope, query, run?)` (pure): one page of 500 when that holds them all, in the query's own order; otherwise the cards of the query's types inside the scope are asked for by id, 500 ids at a time, and come back in outline order (`sort` and `group` do not apply across pages). A refused query gives no matches.

Its callers: the reminder snapshot (`buildReminderSnapshot`, Section 6.4), the desktop badge count (`badgeCount`), and **Move open tasks to Inbox** (`src/appCommands.ts`). Before it, each stopped at the first 100 tasks. Views cannot use it (they read through `ctx.query`, which has the same page size); a view that lists more than a page shows the page and the query's `total`.

## 6. Views & UI Components (`fromReact`)

Every view is wrapped with `fromReact(Component)` from `@chlorofil-os/react`.

### 6.1 Thumbnail Views (All Card Types)

Thumbnails receive `ThumbnailContext` (`summary`, `children`, `callAction`, `navigate`, plus `ReadContext`: `query`, `watch`, `read`—never `data`) and render compact tile previews from `summary.facts`:

- **`TaskThumbnail`:** Status checkbox (`callAction("complete" | "reopen")`), title (no priority chip: the tile header shows the P1/P2 summary badge), due day ("16 Jun", `formatDayLabel`) or overdue pill from `summary.facts["season.overdue"]`, and subtask progress excluding the task itself: with `own = status === "cancelled" ? 0 : 1` and `ownDone = status === "done" ? 1 : 0` (from `season.status`), shows `(doneCount − ownDone) / (totalCount − own)` when `totalCount − own > 0`. While `ctx.meta.locked` the checkbox is disabled and a lock mark follows the title (Section 6.3).
- **`CheckItemThumbnail`:** Inline checkbox (`callAction("toggle")`) + title; checked state and strikethrough from `summary.facts["season.done"]`. Disabled with a lock mark while locked (Section 6.3).
- **`ListThumbnail`:** Progress bar (`completionPct%`), `doneCount/totalCount`, and overdue count badge. With no tasks it shows "No tasks yet" ("Inbox zero." for the Inbox, Section 6.6).
- **`CycleThumbnail`:** Phase badge from `season.phase`, date range from `season.startDate` / `season.endDate` ("No dates" when `null`), and overall Season completion percentage (`season.completionPct`); "No tasks yet" when it holds no tasks.
- **`FocusThumbnail`:** Live count of active Overdue + Today tasks using `useCardQuery(ctx, ...)` with the Overdue and Today queries (Section 6.2), which it builds itself, merged by `meta.id`, so the Focus tile on the root stage acts as a live counter. Its counts use the same section helpers (`focusSections.ts`) as the section views, so they run past 100 (Overdue exact, Today as `N+` once a query is cut). It ignores `showCompletedToday` (that flag is `data`). With no active task today it shows the Focus Today empty text instead of "0 today" (Section 6.6). It sets its own next-local-midnight timer, the same code as `useDayTick`. The tile header already shows the title, so the body is the sun icon and the counts. The shell draws a child count in every tile header with no per-type switch; on Focus that is the number of sections, so `FocusThumbnail` marks its root `data-season-focus-tile` and `src/index.css` hides `[data-tile-count]` inside the tile that holds it (`article:has(...)`), on that tile only.
- **`MeThumbnail` (`src/views/me/`):** A 1x1 tile (the tile header shows "Me"): `Avatar` (`src/views/me/Avatar.tsx`, a round badge with up to two initials) and the account's name from `getAccount()` (the email when there is no name), with the email below it when the account has both. In local mode (no account) it shows `ME_TEXT.local` ("Not signed in").

### 6.2 Full Views

#### `TaskFull` (`src/views/task/TaskFull.tsx`)

- **Width:** the view fills the stage (no centred reading column). Below the `2xl` breakpoint it is one column; from `2xl` the details (fields, tags, notes) sit on the left and Subtasks & Checklist on the right, so neither runs the full width of a wide stage. The Subtasks header and its add buttons wrap on a phone.
- **Header Controls:** Status selector (`todo`, `in_progress`, `blocked`, `done`, `cancelled`, shown as `STATUS_LABELS` from `src/strings.ts`: To do, In progress, Blocked, Done, Cancelled), Priority selector (`P1`–`P4`), Assignee picker (populated via `ctx.call("workspace.people.list")`, whose `structuredContent` is `{ items: [{ id, name }] }`; empty in local-only mode; invoking `callAction("assign", ...)`; an assigned id the list does not name shows as "Unknown person" with the id as its tooltip), Due Date & Scheduled Date pickers (`DateField`, Section 6.7; a committed local day is converted to an instant at write time: due = local `23:59:59.999`, scheduled = local `00:00:00.000`, e.g. `new Date(y, m, d, 23, 59, 59, 999).toISOString()`, then `callAction("reschedule", …)`), Effort input (saves on blur, Enter or unmount, Section 6.7; an empty field stores `null`, a negative or unparsable entry is dropped), Tag chips editor: one field box holding the chips and a text input. Enter, `,` or leaving the field commits the typed text, split on commas with a leading `#` dropped (`parseTagInput` in `src/views/task/tagInput.ts`), as one `callAction("setTags", ...)` (one undo step); Backspace in the empty input removes the last tag, Escape clears the input, text still in the input when the view unmounts is committed too, and a chip's × calls `setTags` without it.
- **Body:** The `description` under a "Notes" caption (`aria-labelledby`), edited with `MarkdownEditor` (Section 6.8): Write / Preview tabs, Preview first when there is text. Write saves with `ctx.setData` on blur, Ctrl/Cmd+Enter or unmount (`useDraft`, Section 6.7); a refused write is reported and the field falls back to the stored text. Ticking a box in Preview calls `ctx.setData` with `setTaskChecked(prev.description, line, checked)`, one undoable write that changes that line's box character only (nothing when the line already has that state). Caption, placeholder and the view's other labels (Tags, No tags, Optional, Subtasks & Checklist, tag placeholders) are `TASK_FULL_TEXT` in `src/strings.ts`. There is no reminder toggle: a reminder exists exactly when the task is active, has a future `dueAt` and has recipients (Section 6.4).
- **Refusals:** `ctx.callAction` returns `JsonValue | Refusal`, `ctx.setData` / `ctx.beginRename` return `true | Refusal`, `ctx.addChild` returns `CardId | Refusal`. Every Season view passes each of these results through `reportRefusal` (Section 6.3), which shows a refusal as `ctx.notify({ level: "error", text: refusalText(refusal) })` (Season's wording) (e.g. `close` with open tasks, `activate` outside `planning`, `locked`), so a refused write is never silent. The same applies in `CycleFull`, `ListFull`, `FocusFull` and the thumbnails.
- **Locked state:** Inside a closed Season the header controls, tag editor and the Add buttons are disabled with a "Locked — Season closed" banner (Section 6.3); Notes show the rendered markdown only (no tabs, no toolbar, boxes disabled with the lock reason as tooltip). A read-only viewer gets the same Notes.
- **Reminders:** `TaskFull` does not schedule or cancel reminders itself. The app-level reminder-sync effect (Section 6.4) handles every task change, including changes made while `TaskFull` is not mounted.
- **Children Section:** Renders child subtasks, checklist items, and notes via `useLayoutMount(ctx, { source: "children", layout: "list" })` + quick "Add Subtask" / "Add Checklist Item" buttons (`AddChildButton`, see **Add buttons** below). With no children (`ctx.meta.childCount === 0`) an `EmptyHint` sits above the layout (Section 6.6).

#### `CheckItemFull` (`src/views/checkitem/CheckItemFull.tsx`)

- Required by `registerCardType` (`views.full` must be defined even for `leaf: true` cards).
- Renders a minimal focused toggle + title rename trigger (`ctx.beginRename`) and a "Back to parent task" button (`ctx.zoomOut()`), since checklist items are primarily interacted with inline inside `TaskFull`.

#### `ListFull` & `CycleFull`

- **Header Bar:** Progress bar (`doneCount / totalCount`), overdue badge, effort summary, and layout switcher (`list`, `board`, `calendar`, `timeline`, `table`, `grid`; options from `childLayoutOptions` in `src/views/shared/layoutOptions.ts`, shared by both views). Switching calls `ctx.setData({ …data, defaultLayout })` through `reportRefusal`. Both views follow Section 6.3 when locked: the banner shows, and the layout switcher, Add List / Add Task, and `CycleFull`'s dates and goal are disabled. `CycleFull`'s start and end dates are `DateField`s (Section 6.7); a committed start after the end moves the end to it, and an end before the start moves the start. The goal saves on blur, Enter or unmount; Escape drops the edit. `CycleFull`'s **Reopen** stays enabled (`reopen` is `whileLocked`).
- **Task rows (`list` layout):** ChloroFilOS draws a task's row itself: the type icon, the title, the summary `badge` (`P1` / `P2` on an open task) and the summary `text` (`To do · Due 16 Jun · 1/3 subtasks`, Section 3.1). It has no checkbox: a list row draws a type's own view only for `leaf` types, a task accepts children, and ChloroFilOS has no row-accessory API (checked in the installed 0.1.0 and in the 0.1.1 source). The task is ticked from the row's "Item actions" menu instead, through the **Mark done** / **Reopen** app commands (Section 7). A checkbox in the row needs a row accessory, or a row view for non-leaf types, in ChloroFilOS (TODO.md).
- **Child Container:** Delegates rendering to `useLayoutMount(ctx, { source: "children", layout: currentLayout, options: { … } })` (the `@chlorofil-os/react` wrapper of `ctx.mountLayout`) so ChloroFilOS handles drag-and-drop reordering, multi-select, and keyboard navigation natively. The board passes `options: { by: { fact: "season.statusLabel" }, lanes: ["To do", "In progress", "Blocked", "Done", "Cancelled"], dropAction: "dropStatus" }`: ChloroFilOS titles a lane with its value as stored and has no lane-label option, so the lanes are the `STATUS_LABELS`. A drop between lanes calls `card.season-task.dropStatus` with `{ value: <lane label> }` (Section 4.1). For the same reason the table's Status, Priority and Due columns read `season.statusLabel`, `season.priorityLabel` and `season.dueDay` (the due day, not the UTC instant). The Done lane accepts no drops, because a drop cannot supply `completedAt`; tasks reach Done through the checkbox, `complete` or `batchComplete`. The calendar passes `options: { date: { fact: "season.dueAt" } }`: ChloroFilOS `CardLayoutOptions.date` takes a single field, so the calendar plots due dates only (`scheduledAt` is shown in Focus and the task views, not on the calendar). There is no `timeline` layout in Phase 1. ChloroFilOS layouts draw nothing for zero children (an empty list or grid, the board's empty lanes, an empty calendar month), so with `ctx.meta.childCount === 0` the view renders an `EmptyHint` above the layout (Section 6.6).
- **Close flow (`CycleFull` only):** The Close button reads `openTaskCount = season.totalCount − season.doneCount` from `ctx.summary.facts`. When it is `0`, it confirms (`ctx.confirm`) and calls `callAction("close", { openTaskCount })`. When it is `> 0`, the dialog says "N open tasks remain" and offers **Move to Inbox** before closing. A card view's `ctx.call` reaches only the provision tools (`workspace.notify*`, `workspace.people.list`), so the move is an app command entry (`src/appCommands.ts`, registered from `src/main.tsx`) via `registerCommands({ types: ["season-cycle"], toolbar: [entry], menu: [entry], palette: [entry] })`. `entry = { label: "Move open tasks to Inbox", when: (data, summary) => <phase not completed and open count > 0>, tool: { name: "workspace.card.move", args: (cycleId) => ({ cardIds, newParentId: inboxId }) } }`, called as `ui` (audited, undoable). The `args` function runs app code over `mount.store`: `queryCards(tree, cycleId, { types: ["season-task"], where: [{ fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] }] })`, keeps only the outermost tasks (whose `meta.parentId` is not itself in the set), and resolves `inboxId` as described in Section 7.1. The dialog itself offers **Move to Inbox**: the view sets `moveOpenToInbox: true` on the Season's data (`ctx.setData`), and `src/effects/inboxRequests.ts` (a store subscriber started in `startApp`) makes the same `ui` move with `openTasksToInboxArgs` and removes the flag through `workspace.card.setData`. When the flag is gone and the open count is 0, the view offers "Close Season?" again. Cancel changes nothing.

#### Layout mounting and Add buttons (`TaskFull`, `ListFull`, `CycleFull`)

- **Layout mounting:** Views mount child layouts with `useLayoutMount(ctx, spec)` from `@chlorofil-os/react`. Do not call `ctx.mountLayout` from an effect that depends on `ctx`. The shell gives the view a new `ctx` object on every change to the card, and a child add changes the parent's rollup facts. An effect keyed on `ctx` therefore unmounts and remounts the whole layout, which destroys the tile that was just added and moves focus to `<body>`. `useLayoutMount` depends only on `ctx.mountLayout`, whose identity is stable for the life of the mount, and on the spec's JSON. It remounts only when the layout or its options change.
- **Add buttons (`src/views/shared/AddChildButton.tsx`):** "Add Task" (`ListFull`), "Add List" (`CycleFull`), "Add Subtask" and "Add Checklist Item" (`TaskFull`) ask for the title first. A click swaps the button for a focused text field labelled "New task title", "New list title", "New subtask title" or "New checklist item title". The draft is held to 200 characters after trimming (`capTitleDraft`).
  - **Enter** with a title calls `ctx.addChild(type, undefined, { title: normalizeTitle(draft) })` through `reportRefusal`. The child is added already named (`autoTitle: false`), the field closes and focus returns to the button. A refused add keeps the field open with its text.
  - **Enter** on a blank field, or **Escape**, closes the field without adding anything. Focus returns to the button.
  - **Blur** adds the child when the field holds a title, then closes the field. Focus stays where the user moved it.
  - Locked or read-only: the button follows Section 6.3, disabled when locked and hidden when `readOnly`.
- **Why not `ctx.addChild(…, { rename: true })`:** ChloroFilOS starts that rename only on a stage tile of the new card. `ctx.addChild` calls `ui.card.beginRename` and drops its outcome. On the next frame the shell focuses `main article[data-chlorofil-card=<id>]` and puts the tile's bound title into edit mode. List rows (`LayoutRows`), table rows and leaf rows bind no title and are not `article` tiles, and the grid layout renders leaves (checklist items) as rows too. So with the default `list` layout, in `TaskFull` and for every checklist item, the edit never opens and focus stays on the button. The rename cannot be started by the view either: `ctx.beginRename` renames only the view's own card, and `ctx.call` reaches only the provision tools. Asking for the title before the add is the one path that works in every layout.

#### `FocusFull` and the section views

- **`FocusFull` (`src/views/focus/FocusFull.tsx`):** The Focus heading, then its children through `useLayoutMount(ctx, { source: "children", layout: "grid", options: { column: 228, gap: 16 } })`, so each section is a tile. The grid has `floor((width + gap) / (column + gap))` columns; the narrower column (default 288) puts the four sections on one row on a desktop stage and stacks them on a phone. With `ctx.meta.childCount === 0` it shows "Focus has no sections." and an **Add the default sections** button (hidden while disabled, Section 6.3). The button makes four `ctx.addChild("season-focus-section", data, { title })` calls through `reportRefusal`, one per kind in `FOCUS_SECTION_KINDS` order, with Focus's own `showCompletedToday` and `horizonDays` and the `focusSectionTitle`; it stops at the first refusal.
- **`FocusSectionThumbnail` (`src/views/focusSection/`):** A 1×1 tile by default (`tileSpan`). The shell's tile header shows the title, so the body is the section's icon and a large count (red for Overdue above 0), then as many task titles as fit `ctx.tile.height` and "+N more" for the rest ("+N+ more" when a query was cut). It reads its settings from its own facts with `settingsFromFacts`.
- **`FocusSectionFull`:** A **Shows** select (the kind, labelled with the summary texts), **Days ahead** (1–90, saved on blur, Enter or unmount, Section 6.7) for an Upcoming section and **Show completed today** for a Today section, each through `ctx.setData` and `reportRefusal`. Below them, the tasks as compact cards (title, a P1/P2 `PriorityBadge` styled as the summary badge, due day as "16 Jun") in a grid that fills the stage: one column on a phone (`grid-cols-1`, so titles truncate), two from `sm`, three from `xl`, four from `2xl`; a card calls `ctx.navigate(item.meta.id)`.
- **Queries:** Both section views call `useFocusSection(ctx, settings)` (`src/views/focus/useFocusSection.ts`), with the section's own `kind`, `showCompletedToday` and `horizonDays` (`ctx.data` in the full view, `settingsFromFacts` in a tile). The queries are built by the pure `sectionQueries(settings)` in `src/views/focus/sectionQueries.ts`, and `sectionOf` merges the results. `useFocusSection` always makes three `useCardQuery` calls, so a change of kind keeps the hook order; slots the kind does not use run `NOTHING`, a query that matches no task. Each section runs one group below, in the section's read scope (Section 2):

`T(fn, args)` below is shorthand for the function reference `{ fn: "season." + fn, args }` (Section 5); `ACTIVE` is `{ fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] }`.

1. **Overdue:**
   `{ types: ["season-task"], where: [{ fact: "season.overdue", op: "eq", value: true }], sort: [{ fact: "season.dueAt", dir: "asc" }] }`
2. **Today (`scheduledAt` OR `dueAt` is today):** A query cannot OR two facts, so this runs two watched queries:
   - (a) `{ types: ["season-task"], where: [{ fact: "season.scheduledAt", op: "gte", value: T("todayStart", {}) }, { fact: "season.scheduledAt", op: "lte", value: T("todayEnd", {}) }] }`
   - (b) the same with `season.dueAt`.
   - When the section's `showCompletedToday` is `true`, a third: (c) the same with `season.completedAt`, so tasks completed today show even if they were not scheduled or due today.

   Results are merged and deduplicated by `meta.id` in memory. Unless `showCompletedToday` is `true`, items whose `season.status` is `done` or `cancelled` are dropped. The **Show completed today** checkbox in a Today section's full view flips the flag.
3. **Next `horizonDays` Days (`upcoming`, `(todayEnd, daysFromNow(horizonDays)]`):** Two watched queries, merged and deduplicated by `meta.id`. Each row is dated and sorted by `upcomingDate(item, todayEnd)`: the earliest of its due and scheduled dates after today, the one that put it in the section, so a task scheduled this week shows "Scheduled 18 Jun" rather than its past due date:
   - `{ types: ["season-task"], where: [ACTIVE, { fact: "season.dueAt", op: "gt", value: T("todayEnd", {}) }, { fact: "season.dueAt", op: "lte", value: T("daysFromNow", { days: horizonDays }) }] }`
   - the same with `season.scheduledAt`.
4. **High Priority:**
   `{ types: ["season-task"], where: [{ fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] }, { fact: "season.priority", op: "lte", value: 2 }], sort: [{ fact: "season.priority", dir: "asc" }] }`

- **Day rollover:** `ctx.watch` fires only on workspace changes, and a section has no `wakeAt`, so a view left open overnight would keep yesterday's windows. Both section views call `useDayTick(ctx)` (`useFocusSection.ts`), which sets a timer for the next local midnight (`Date.parse(ctx.evaluate(T("todayEnd", {}))) + 1 − Date.now()`); FocusThumbnail keeps its own identical timer. When it fires the view bumps a state counter to re-render and re-arms the timer. `useCardQuery` calls `ctx.query` on every render, and each run evaluates the `{ fn, args }` values with its own `now`, so the Today and Next N windows move to the new day. This timer lives in the view, which may be impure. The timer is cleared on unmount.
- An empty section shows its `EMPTY.focus*` text (`sectionEmptyText`, Section 6.6), in its tile and its full view.
- **Past one query page:** each `useCardQuery` returns at most `QUERY_LIMIT` (100) items with an uncut `total`, and a view has no paging. `src/views/focus/focusSections.ts` builds each section: a single-query section (Overdue, High Priority) counts `total`; a merged section (Today, Next N Days) counts its merged items, keeps the first `SECTION_ROWS` (100) of them, and, when any of its queries was cut, shows the count as a lower bound `N+`. A section that lists fewer than its matches shows `FOCUS_MORE` under its rows ("Showing the first 100 of 250.", or "Showing the first 100; there are more.").

#### `MeFull`

- **`MeFull` (`src/views/me/MeFull.tsx`):** A panel with a large `Avatar`, "Signed in as" (`ME_TEXT.signedInAs`), the name (the email when there is no name) and, when the account has both, the email; below it `ME_TEXT.signOutHint` ("To sign out, use the Sign out button (the log-out icon) in this card's toolbar."); the panel is capped at `max-w-xl` and long names wrap, and a long email wraps before its `@`. Without an account (a Me card in a local workspace, e.g. copied in) it shows `ME_TEXT.local` and `ME_TEXT.localBody` ("This workspace is stored on this device only.") and no hint. It never reads `ctx.data`; the account is module state set once by `bootBackend`. With an account it ends with **Connected apps** (`ConnectedApps`, Section 7.4).
- **`ConnectedApps` (`src/views/me/ConnectedApps.tsx`):** a section (`region` "Connected apps", `CONNECTED_APPS` copy) under the hint: a heading, one line on what a connected app can do, then "Loading connected apps…", the list, "No apps are connected.", or "Connected apps could not be loaded." followed by `friendlyError` of the failure (Section 7.5), with *Try again*. Each app is a `listitem` named by the app: its name, the host of its client ID when that is a URL (`appSource`), "Connected <day> · last used <day>" (or "not used yet"), and *Disconnect* (`aria-label` "Disconnect <name>"). Disconnect opens an inline confirmation (`group` "Disconnect <name>": what disconnecting does, *Disconnect* in the destructive colour, *Cancel*); confirming revokes it, drops the row and toasts "<name> is disconnected." through `ctx.notify`, and a failure toasts "<name> could not be disconnected." with `friendlyError` of the failure and keeps the row. Focus: opening the confirmation focuses *Cancel*, *Cancel* returns it to the row's *Disconnect*, and a completed disconnect moves it to the heading. The loading, failed and empty lines are a `role="status"` region. A list answer that arrives after unmount or after a newer load is dropped, and state is not set after unmount. It renders nothing without a client (local, desktop) or when the server has no OAuth.

### 6.3 Locked State & Write Refusals (`src/views/shared/`)

**Lock signal.** ChloroFilOS reports locks on `ctx.meta.locked` (`CardMeta.locked`, spec 01-model §5, the same value as `selectLocked(tree, id)`). It is true when the card's own type `locked(data)` holds or a `lockSubtree` ancestor's does, and the shell recomputes it on every state change, so a view re-renders when its Season closes or reopens. It is on `BaseContext`, so thumbnails get it too. In Season only `season-cycle` has `locked` (`phase === "completed"`, `lockSubtree: true`), so every locked card is in, or is, a closed Season. Views therefore read neither the cycle's `data` nor its `season.phase` fact and need no ancestor query. `ctx.readOnly` is a different signal: the viewer role, always `false` without an L4 backend, and not set by locks.

**`editLock(ctx)`** (`editLock.ts`, pure, unit-tested) returns `{ locked, readOnly, disabled: locked || readOnly, hint }`, with `hint = "Locked — Season closed"` when locked. Views use it as follows:

- A lock is temporary, so its controls stay visible and are **disabled** with `title={hint}` (spec 01-model §5: shells disable the rest with the reason). `readOnly` is permanent, so edit-only controls (Add buttons, tag editor, Rename, Activate / Close) stay **hidden** for it, as before.
- Full views (`TaskFull`, `CheckItemFull`, `ListFull`, `CycleFull`) show the `LockedHint` banner (`role="status"`) at the top while `locked`.
- `TaskFull` disables status, priority, due / scheduled dates, effort, assignees, tag add / remove, Notes, Add Checklist Item and Add Subtask. `CheckItemFull` disables the toggle and Rename.
- `TaskThumbnail` and `CheckItemThumbnail` disable the checkbox and show a lock mark (`LockedMark`, the hint as tooltip and accessible name) after the title.
- `FocusSectionFull` disables its settings (Shows, Days ahead, Show completed today) under `editLock`, and `FocusFull` hides Add the default sections. Focus is top level only, so neither is normally locked.
- Shell-owned parts (layout rows, card menus, drag and drop) apply their own lock handling and are not changed by Season views.

**`reportRefusal(ctx, outcome)`** (`actionResult.ts`, unit-tested) wraps every view write: `callAction`, `setData`, `addChild`, `beginRename`. A `Refusal` other than `unmounted` becomes `ctx.notify({ level: "error", text: refusalText(refusal) })`; the outcome is returned unchanged. `refusalText` words it as the shell words its own toasts: a card type's own text (`byType`) as is, else `REFUSALS[code]` from `src/strings.ts`, else the refusal's `reason`. `REFUSALS` is also `SHELL_STRINGS.refusals` (`ShellStrings.refusals`), so shell and views say the same: `locked` "This item is in a closed Season. Reopen the Season to change it." (only a closed Season locks), `readOnly`, `alreadyInTrash` and `alreadyArchived` (the framework's say "card"). Every other code keeps its reason; a Season action's reason is already `ACTION_REFUSALS` copy (Section 4). A disabled control cannot normally send a write, so with a lock the toast is the backstop for writes that race the lock (a Season closed from another client or the assistant while a field is being edited). Views that keep a local draft (`TaskFull` Notes, `CycleFull` goal) reset the draft to the stored value when the write is refused.

### 6.4 Reminder Sync Effect (`src/effects/reminderSync.ts`)

Reminders must follow a task wherever it changes: `TaskFull`, a thumbnail checkbox, `batchComplete`, the command palette, the assistant, an MCP client, or a remote write arriving through sync. No card view is mounted for most of these, so the effect runs once per app, outside any view.

- **Hook point:** `mountChlorofil` returns `ChlorofilMount { store, commands, focusCard, hold, unmount }`. `store` and `commands` are `undefined` until boot finishes, and there is no ready event, so `startReminderSync(mount)` polls on `requestAnimationFrame` until both are defined. It then subscribes with `store.subscribe`. That is the only observer that also sees remote and external changes, which arrive as a `replaceWorkspace` dispatch and never fire `commands.onToolCalled`.
- **Context (impure, once at start):** `currentUserId` and `members`. With a backend, `currentUserId` is passed in by the boot (`startReminderSync(mount, { hasBackend: true, currentUserId })`: the user `src/main.tsx` got from `GET /me` on the API base before mounting; the effect makes no request for it) and `members` from `commands.callTool("workspace.people.list", {}, "ui")` (the ids of `structuredContent.items`, which is `{ items: [{ id, name }] }`; parsed by the pure `membersFrom`), both fetched once at start (a membership change takes effect on the next boot). Without a backend, both use the local principal: `currentUserId = "local"`, `members = ["local"]`.
- **Snapshot (pure):** On each store change, `queryCards(tree, …, { types: ["season-task"] })` from `@chlorofil-os/core` builds `Map<cardId, { dueAt, active, recipients, title }>` from the published facts (`season.dueAt`, `season.status`, `season.assigneeIds`), where `active = status ∉ { "done", "cancelled" }`. Binned cards are excluded. `recipients` is `assigneeIds` when non-empty; else `[members[0]]` when the workspace has exactly one member; else `[]` (an unassigned task in a shared workspace gets no server reminder; its in-app overdue state still shows).
- **Diff (pure, unit-tested):** `diffReminders(prev, next, now: string): { schedule: Reminder[]; cancel: CardId[] }`. `now` is an argument (the effect passes `new Date().toISOString()`), so the diff reads no clock and its tests are deterministic. Dates are compared with `Date.parse`.
  - **Schedule** a task when it is active, its `dueAt` is non-null and `Date.parse(dueAt) > Date.parse(now)`, its `recipients` is non-empty, and it is new, or its `dueAt`, `recipients` or `title` changed, or it was reopened.
  - **Cancel** a task when it was in `prev` with a reminder and is now inactive, has `dueAt: null`, has a `dueAt` changed to a time `<= now`, has empty `recipients`, or has gone from `next` (binned or deleted).
- **Effects (impure, deferred):** The effect applies the diff after the current dispatch, using `queueMicrotask`, because the command registry guards against re-entrant calls (`ReentrantCallError`). Exactly one notifier is active per environment ([DESKTOP.md](DESKTOP.md) §3.2):
  - **Backend connected (web or desktop):**
    - **Schedule:** sent only by a client whose `currentUserId` is in the reminder's `recipients`, so the reminder does not depend on which member's client booted last: `commands.callTool("workspace.notify", { recipients: { principals: recipients }, kind: "reminder", level: "info", text: "Due: " + title, cardId, deliverAt: dueAt, key: "due:" + cardId }, "ui")`. The same `key` replaces the pending reminder ([BACKEND.md](BACKEND.md) §4.4 upsert), so rescheduling needs no prior cancel.
    - **Refused or failed schedule:** the card is dropped from the remembered snapshot, so the next store change diffs it as new and schedules it again, at most 3 times per card until a success (`SCHEDULE_TRIES`); after that it waits for the next boot, which schedules every active reminder afresh. A task created with a due date no longer causes one: with a backend the effect does nothing while the sync status reports pending changes (`sync.pending > 0`), and a card created after the last completed sync (`createdAt > sync.lastSyncedAt`: the seed, quick-add) is held until the status reports the push, because the save loop pushes a moment after a change and the status reads saved with nothing pending until then. It does not wait in the `error` or `conflict` states, whose changes may never go (a refusal there is retried as above); `offline` waits, as every send would fail. A refusal can still happen when the card is not on the server for another reason.
    - **Memory between loads (`ReminderMemory`, backend only):** the reminders the backend acknowledged are kept in `localStorage` under `season:reminders:<workspaceId>:<userId>` (`createReminderMemory`: `{ v: 1, items: { [cardId]: [dueAt, title, recipients] } }`, written 200 ms after the last acknowledgement and on stop). A boot starts its diff from that memory, so it sends only what changed since this browser last ran; without it every boot re-sent every reminder (1,058 requests on a 5,815-card workspace). Unreadable content loads as empty and a refused write is dropped: the next boot then sends them again, which the backend accepts, since a reminder posted under its key replaces the pending one. Each browser has its own memory.
    - **What the server holds (`held`, backend only):** before its first diff the effect reads every page of `GET /workspaces/{ws}/notifications/scheduled` (`scheduledNotifications` in `src/backend.ts`, `limit=200`, following `next`) and keeps the `due:<cardId>` items as already scheduled (`remindersFromScheduled`: `deliverAt`, the title from `Due: <title>`, `recipients.principals`). When the list arrives it replaces the memory, so a new browser, or one whose memory was cleared, sends only the reminders the server lacks, and a reminder the server no longer holds is sent again. When the list fails (including a backend without notifications), the memory stands.
    - **Order:** backend calls run one after another, not as one burst.
    - **Cancel:** any client may send `commands.callTool("workspace.notify.cancel", { key: "due:" + cardId }, "ui")`. It is keyed and idempotent; the effect ignores the `notFound` refusal that ChloroFilOS returns when nothing is pending.
    - The effect does not call `seasonDesktop.reminders.*` in this mode. On desktop, backend-delivered notifications are shown as OS notifications ([DESKTOP.md](DESKTOP.md) §3.2).
  - **Desktop, local-only (no backend):** The effect calls `seasonDesktop.reminders.schedule({ cardId, dueAt, title })` or `seasonDesktop.reminders.cancel(cardId)` for the Main-process timer, which is the only notifier. It does not call `workspace.notify`.
  - **Web, local-only:** No reminder is sent (`workspace.notify` would refuse with `urn:chlorofil:problem:not-implemented`). In-app overdue still works through `wakeAt`.
  - `wakeAt` never raises a notification in any mode; it only flips `season.overdue`.
- **First run:** `prev` starts empty, so boot schedules every active future-due task that has recipients. This is idempotent because each reminder is keyed.
- **Backstop:** When a backend is connected, the server also cancels a pending reminder on any write that completes, cancels or un-dues a task ([BACKEND.md](BACKEND.md) §4.4). Reminders are therefore cancelled correctly even if this client never saw the change.

### 6.5 Theme Tokens (`src/index.css`, `tailwind.config.js`)

Season owns its theme. It loads neither `@chlorofil-os/react/theme.css` nor the `@chlorofil-os/react/tailwind-preset` preset; everything they provided is declared in Season's two files.

- **CSS pipeline:** `main.tsx` imports only `./index.css` (`@tailwind base; components; utilities;`, the page frame, and the token blocks). The shell ships no compiled CSS: Tailwind generates the shell's classes too, so `tailwind.config.js` spreads `chlorofilContent` (a named import from `@chlorofil-os/react/tailwind-preset`; a scan path to the package's dist files, not theme config) into `content`. Without it, shell classes such as `sr-only` are missing and screen-reader text renders visibly (e.g. a tile count reading "33 cards").
- **`tailwind.config.js` (in place of the preset):** `darkMode: ["class"]`; `colors` mapping the 19 shadcn/ui tokens to `hsl(var(--x))` (`border input ring background foreground`, `{ DEFAULT, foreground }` for `primary secondary destructive muted accent popover card`) and `chlorofil.{desktop,success,warning,info}` as `hsl(var(--chlorofil-x, var(<fallback>)) / <alpha-value>)` so opacity modifiers work; `borderRadius` `xl`/`lg`/`md`/`sm` from `--radius` (+4px, 0, −2px, −4px); `borderColor.DEFAULT` = `hsl(var(--border))` (preflight's border for every element); `fontFamily.sans`/`mono` led by `var(--chlorofil-font-sans|mono, …)`; `transitionTimingFunction.out-expo`; `transitionDuration` `DEFAULT`/`enter` 150 ms and `state` 220 ms, each `calc(ms*var(--chlorofil-motion-scale,1))`; keyframes `chlorofil-zoom-in`/`-zoom-out`/`-fade-in` with animations `zoom-in`/`zoom-out`/`fade-in` (220 ms out-expo, scaled); plugin `@tailwindcss/forms({ strategy: "class" })`. The generated utility CSS is rule-for-rule identical to the preset's (792 rules, diffed on 2026-12-01).
- **`index.css` (in place of `theme.css`):** full `:root` and `.dark` blocks with all 19 colour tokens (`--background` … `--ring`), `--radius`, the four `--chlorofil-desktop/-success/-warning/-info` tones, and the mark's colours `--season-mark-card/-back/-leaf/-lines` (hex; light `#2f6f5e #a7c9bb #e2c48a #d4e7de`, dark `#4a8a75 #3b6357 #e8cc95 #e3f0ea`, as `public/favicon.svg`), which `SeasonMark` (`src/views/shared/SeasonMark.tsx`, inline SVG, `aria-hidden`) fills with `fill-[var(--season-mark-*)]`. Every colour token must be declared in both blocks: a missing one makes `hsl(var(--x))` invalid (transparent background, `currentColor` border).
- **Page frame:** the shell's top element is `h-full`, so `index.css` gives `html`, `body` and `#root` `height: 100%` (in `@layer base`), plus `body` `bg-background text-foreground font-sans`, `color-scheme: light` / `dark` (on `html.dark`) and `accent-color: hsl(var(--primary))` on `html` (native checkboxes and ranges in the accent), as the framework's own host page does. Without the height the shell collapses to its content.
- **Light / dark:** ChloroFilOS toggles the `.dark` class on `<html>` (`createThemeSync`). Its theme setting is `dark` (the default), `light` or `system` (follows `prefers-color-scheme`). Season therefore themes through `:root` and `.dark` blocks, not a media query.
- **Palette (evergreen):** neutrals carry a faint green cast (light: background `150 20% 98%`, cards white, borders `150 14% 89%`; dark: background `165 20% 8%`, cards `165 16% 13%`, borders `165 12% 19%`) instead of the framework's slate blue; `--radius` is `0.5rem` (framework `0.75rem`). `--season-accent` is an HSL triplet with `--season-accent-foreground`; light `164 40% 31%` (evergreen `#2f6f5e`) on white text, dark `162 45% 58%` on near-black green. Both blocks map `--primary`, `--primary-foreground` and `--ring` onto them, so primary buttons, the selected layout switch, tag chips, focus rings, progress bars (`bg-primary`) and native controls carry the accent in both themes. The shadcn `--accent` token is the neutral hover surface, not a brand colour. Status colours (`--destructive`, `--chlorofil-success` / `-warning` / `-info`, and the red/amber/sky Tailwind classes in Season's badges) stay semantic and do not follow the accent.

### 6.6 Empty States (`src/strings.ts`)

All empty-state copy lives in `src/strings.ts`. Copy rules: one short line, optionally a second line with the next step; sentence case; no exclamation marks or emoji; Season's nouns (Season, list, task, checklist, Inbox, Focus). Only shortcuts that exist are named; Season has no quick-add shortcut, so the Inbox points to Add Task.

**Season views (`EMPTY`).** Rendered by Season's own views. The full views (`ListFull`, `CycleFull`, `TaskFull`, `FocusFull`, `FocusSectionFull`) use `EmptyHint` (`src/views/shared/EmptyHint.tsx`): a centred `data-season-empty` block with the `SeasonMark` (Section 6.5) at 40 px and 60 % opacity (70 % under `.dark`) as an illustration, the message (`text-sm font-medium`), then the next step (`text-muted-foreground`), each capped at `max-w-md` so they wrap in a narrow card. The block sits where the children will appear (directly above the layout, which is the view's last element), so nothing above it moves when the first child arrives; Focus's "Add default sections" button is centred under it. The next step is dropped while the card is locked or read-only, because its Add buttons are then disabled or hidden. Thumbnails (`ListThumbnail`, `CycleThumbnail`, the Focus tile, `FocusSectionThumbnail`) keep a plain text line: a tile has no room for the mark. The shell's own empties (`SHELL_STRINGS` below) stay text, since ChloroFilOS renders them.

| Where | Text |
| --- | --- |
| Focus Overdue | Nothing overdue. You're on track this Season. |
| Focus Today (full view and Focus tile) | Nothing due or scheduled today. |
| Focus Next N Days | Nothing due or scheduled in the next N days. ("the next day" when N = 1) |
| Focus High Priority | No P1 or P2 tasks open. |
| `ListFull`, Inbox, no children | Inbox zero. / Capture a task with Add Task. |
| `ListFull`, other list, no children | This list has no tasks yet. / Add a task to start filling it. |
| `CycleFull`, no children | This Season has no lists yet. / Add a list to plan it. |
| `TaskFull` children section, no children | No subtasks or checklist items yet. / Break this task down with Add Checklist Item or Add Subtask. |
| `ListThumbnail` / `CycleThumbnail`, no tasks; list and Season `summary.text` | No tasks yet (`ListThumbnail` of the Inbox: Inbox zero.) |

`formatRollupText` (`card-types/shared.ts`) reads `EMPTY.noTasks`; `strings.ts` imports only a type from `@chlorofil-os/react`, so card types stay free of React at runtime.

**ChloroFilOS shell (`SHELL_STRINGS`).** Passed as `MountOptions.strings` by `src/config.ts` (Section 7.2) (`Partial<ShellStrings>`, `ShellOptions.strings`; the shell merges it over `DEFAULT_SHELL_STRINGS` in `shellConfigOf`). It is the only supported hook: there is no per-type or per-layout empty text, so each key applies to every card that shows that state. Season overrides `workspaceEmpty` (root), `containerEmpty` (Templates, other containers, empty tabs layout), `queryNone` (saved views), `trashEmpty` / `trashEmptyBody` / `trashEmptyBodyOne` (Trash tile and full view), `assistantEmpty`, `searchHint` and `noTitleMatches` (Ctrl/Cmd+K switcher). Neutral framework texts are left at their defaults (`noCommandsMatch`, `historyEmpty`, `noteEmpty`, `activityEmpty`, `inboxEmpty`, settings and sharing lists). `layoutEmpty` is declared by ChloroFilOS 0.1.0 but not rendered, and `archiveEmpty` belongs to an archive list no Season view mounts, so neither is overridden. `SHELL_STRINGS` also carries `typeNames`, Season's wording for the shell's "card" texts (Section 7.2), and `refusals` (`REFUSALS`, Section 6.3).


### 6.7 Form Fields (`src/views/shared/`)

- **One look.** Every form field in the full views uses `FIELD` (`fieldStyles.ts`): `rounded border bg-background px-2 py-1.5 text-sm`, a 1px `ring` focus ring, and the shared disabled state. Composite fields (the tag box) copy it with `focus-within`.
- **Drafts, not keystrokes.** Text, number and date fields never write per keystroke. `useDraft(stored, save)` keeps the edit locally and calls `save` once on commit: blur, Enter (Ctrl/Cmd+Enter in Notes, where Enter continues a list), switching Notes to Preview, or unmount. Notes also save while typing pauses (`flush`, Section 6.8), which writes and keeps the edit open. Unmount matters because navigation, zoom out and browser Back remove the element without a blur. Commit skips `save` when the edit equals the stored value; after a commit, a skipped or refused write leaves the stored value on screen. Escape drops the edit where Escape has no other use in the field.
- **`badInput`.** A half-typed date or number reports `value === ""` with `validity.badInput`. The draft then holds the `BAD_INPUT` sentinel, so commit can tell it from a deliberate clear and saves nothing.
- **Dates (`DateField`, `dateInput.ts`).** While a year is typed, Chrome reports a complete day after each digit (`0002-…`, `0020-…`), so writing on change stored years like 0002 or cleared the field. `DateField` keeps typed digits as a draft and commits through `readDateInput`: a valid day between `DATE_MIN` (`1900-01-01`) and `DATE_MAX` (`2999-12-31`, also the input's `min` / `max`) is saved, `""` without `badInput` is a clear (`null`), anything else is dropped and the field shows the stored day again. A change with no key typed first (a day picked from the calendar popup, or its Clear) commits at once.

### 6.8 Markdown Notes (`src/markdown/`, `MarkdownEditor.tsx`)

A task's `description` is a markdown string, stored as typed. People, search, the assistant and MCP clients all read and write that same text; Season never stores HTML or a second format.

**Supported subset** (`parseMarkdown`, pure, no dependencies). Anything outside it shows as the text that was typed.

| Syntax | Renders as |
| --- | --- |
| Blank-line separated text; a single newline inside a paragraph | `<p>`; `<br>` (as in GitHub comments) |
| `#` … `######` + space (closing `#`s dropped) | Headings, one rank below the view's own: `#` → `<h3>`, `##` → `<h4>`, `###` → `<h5>`, deeper → `<h6>` (the stage owns `<h1>`, the task view's sections `<h2>`) |
| `**bold**` / `__bold__`, `*italic*` / `_italic_`, `***both***`, `~~strike~~` | `<strong>`, `<em>`, `<del>`; `_` does not open or close inside a word (`snake_case`) |
| `` `code` `` (any backtick run length) | `<code>`, contents literal |
| ```` ``` ```` or `~~~` fence, optional language | `<pre><code data-lang>`, contents literal; an unclosed fence runs to the end |
| `-` / `*` / `+` items, `1.` / `1)` items (start number kept) | `<ul>` / `<ol>`; nesting by indenting under the item (one space past the marker is enough); a blank line between items keeps one list |
| `- [ ] text` / `- [x] text` (also numbered, nested, inside a quote) | A box (`role="checkbox"` button named by the item text) and the text, struck through when ticked |
| `> ` lines | `<blockquote>`, holding any of the above |
| `---`, `***`, `___` | `<hr>` |
| `[text](url "title")`, `<url>`, `<name@host>`, bare `http(s)://…` | A link for `http:`, `https:`, `mailto:` targets only (`isSafeHref`); any other target (`javascript:`, `data:`, relative, `#`) renders the label as plain text. Bare URLs drop trailing punctuation and an unbalanced `)` |
| `\*` and other backslash-escaped punctuation | The character itself |

Not supported: raw HTML (shown as text), tables, images, setext headings, indented code blocks, footnotes, entity references (shown as typed).

**Safety.** The renderer (`Markdown.tsx`) builds React elements from the AST; text is always a React text child and `dangerouslySetInnerHTML` is never used. Links get `target="_blank" rel="noopener noreferrer"` (the desktop window hands http(s) links to the system browser, DESKTOP.md; it does not open `mailto:` links yet). Parsing is linear in the input: link labels and targets are scanned at most 1,000 / 2,048 characters, emphasis and code closers are found from one scan per delimiter, and lists, quotes and emphasis stop nesting at `MAX_DEPTH` (12), past which markers stay text; the hostile-input tests time inputs of 50,000–200,000 characters.

**Checklist ticks.** Each task item carries the 0-based source line of its marker (container prefixes such as `> ` are tracked, CRLF counts as one line break). `setTaskChecked(source, line, checked)` rewrites only the box character on that line, after checking it is still a task item in the other state; anything else returns the source unchanged, so a stale click writes nothing. A tick in Preview calls the card action `setChecked` (Section 4.1), not `setData`: ChloroFilOS merges `setData` calls on one card less than 1 s apart into one undo step (audit `COALESCE_MS`), and card actions never, so a tick right after a notes save is still its own undo step.

**Editor (`MarkdownEditor`).** Props: the stored text, `onSave`, `onToggleTask`, `disabled`, the lock hint, the caption id, placeholder and `maxLength` (`MAX_DESCRIPTION_LENGTH`). Copy is `NOTES_EDITOR_TEXT` in `src/strings.ts`.
- **Tabs:** Write / Preview (`role="tablist"`, arrow keys switch). It opens on Preview when the stored text is not blank, on Write when it is. Switching to Preview saves the draft first, so Preview always shows, and ticks, the stored text.
- **Toolbar (Write only, `role="toolbar"`):** Bold, Italic, Heading, Bulleted list, Numbered list, Checklist, Link, Code, Quote, lucide icons with those accessible names. Each is a pure edit in `src/markdown/edit.ts` (`wrapInline` toggles `**` / `*`; `toggleLineFormat` adds or removes `## `, `- `, `1. `…, `- [ ] `, `> ` on every selected line and swaps one list kind for another; `insertLink`; `insertCode` wraps one line in backticks and fences several lines or an empty line). The edit is applied with `document.execCommand("insertText")` so the textarea's own undo takes it back (falling back to setting the value); buttons keep the textarea's focus on mousedown, so a click does not save the draft.
- **Keys in Write:** Ctrl/Cmd+B bold, Ctrl/Cmd+I italic, Ctrl/Cmd+K link (its `preventDefault` stops the shell's switcher, which skips handled keys); Enter in a list item continues it (`continueList`: same indent, next number, an unticked box), and on an item with no text removes the marker to end the list; Ctrl/Cmd+Enter saves.
- **Autosave:** every edit (typed, toolbar, list continuation) restarts a 1.5 s timer (`AUTOSAVE_IDLE_MS`); when it fires, `useDraft`'s `flush` saves the draft through `onSave` and keeps the edit open, so the caret and typing are undisturbed. Blur, Ctrl/Cmd+Enter, Preview and unmount still save at once and cancel the timer. `onSave` returns whether it wrote (`TaskFull`: `ctx.setData` returned `true`). One undo step per pause: saves are at least 1.5 s apart, past ChloroFilOS's 1 s `setData` merge window; a blur within 1 s of an autosave merges into it.
- **Footer** (always shown while editable): in Write the hint "Markdown supported. Saves as you type."; on the right a `role="status"` `aria-live="polite"` line, "Saving…" from the first edit until the save, then "Saved" (a refused save clears it and closes the edit, so the stored text shows again; the refusal toasts once), and the count "12 words · 80 characters" once there is text. Words are counted on the rendered text (`countWords`, `src/markdown/count.ts`: markers and link targets do not count, a link's text does, `don't` and `follow-up` are one word each); characters are `.length`, the unit of the cap.
- **Limit:** the textarea has `maxLength`; from 90 % of the cap the count reads "1,234 words · 45,000 of 50,000 characters", and at the cap "Notes are at the 50,000-character limit." in the destructive colour, both `aria-live="polite"`.
- **Disabled** (locked or read-only): the rendered notes in a bordered block, or "No notes." when blank; boxes disabled.
- **Look:** Season tokens only (`bg-card`, `border`, `bg-muted` code, `text-primary` links, `border-primary/40` quote bar, `bg-primary` ticked boxes), so light and dark follow `:root` / `.dark` (Section 6.5).

---

## 7. Boot & Mount Sequence (`src/main.tsx`)

Every mount option is fixed in `src/config.ts` (Section 7.2). `main.tsx` registers types and boots one of two ways (built):

- **Local (no `VITE_SEASON_BACKEND_URL`):** `mountChlorofil(root, mountOptions())` with SEASON_CONFIG's localStorage adapters and the mount's `seed` option.
- **Backend (`VITE_SEASON_BACKEND_URL`, e.g. `/api`; `src/backend.ts`):** `GET /me`; on 401 it renders `src/signin/SignIn.tsx` (email + password, sign-up when the server allows it, the OIDC button when configured) and reloads after sign-in. Signed in, it calls `setAccount(user)` (the Me views read it, Section 7.4) and mounts the first workspace from `GET /workspaces` with `backend: { baseUrl, workspaceId, credentials: "include" }`, `storage` and `seed` cleared, then calls `seedIfEmpty(mount)` and `startReminderSync(mount, { hasBackend: true, currentUserId: user.id })`. In dev, Vite proxies `/api` to the server (`vite.config.ts`, `SEASON_API_PROXY`), so the app and API share one origin and the cookie needs no CORS.
- **Desktop, local-only (`window.seasonDesktop`, DESKTOP.md):** `createElectronStorage(seasonDesktop)` (`src/adapters/electronStorage.ts`) reads the workspace and audit log from SQLite through the preload, then mounts with that `storage`; `startBadgeSync` feeds the tray badge, and the bridge's `onQuickAdd` / `onFocusCard` drive `quickAddTask(mount, target)` and `mount.focusCard`.
- **Boot failure (backend, desktop):** a rejected `bootBackend` or `bootDesktop` logs the raw error with `console.error` and renders `src/signin/BootFailed.tsx` into a fresh element in `#root` (its own React root, never the mount's): the `SeasonMark`, "Season could not start" (`BOOT.title`), one line (backend: `friendlyError(error)`, Section 7.5, e.g. "Season cannot reach its server. Check your connection and try again."; desktop: `BOOT.desktopFailed`) and a **Reload** button that reloads the page. The panel is `role="alert"`. It renders before ChloroFilOS has set the theme class, so `showBootFailure` sets `.dark` on `<html>` itself (`applyBootTheme`, `src/signin/bootTheme.ts`; the sign-in screen does the same before it renders): in backend mode from the `ui.theme` ChloroFilOS cached in localStorage (`chlorofil:cache:<server>:<workspace>[:<user>]:sync`, the first valid one), and when that is `system`, missing or unreadable (and always on desktop, whose workspace is in SQLite) from `prefers-color-scheme`.
- **Sign-in errors (`SignIn.tsx`):** `signIn` never rejects; it resolves to the server's own words for a refused sign-in (a 4xx other than 404 with an `error` string, e.g. "Wrong email or password") or else `friendlyError` (no answer, a 5xx, a 404, an answer without a message). `submit` still catches, so `busy` always clears and the message shows. A failed `GET /auth/config` shows `friendlyError` too.
- All of them then register the app commands and quick-add (`startApp`). The app commands (`src/appCommands.ts`, each through `registerCommands`):
  - `cycleCommands(mount)`: **Move open tasks to Inbox** on a Season (toolbar, menu, palette; Section 6.2).
  - `taskCommands()`: **Mark done** and **Reopen** on every `season-task`, in its card menu (which is also a list row's "Item actions" menu) and the palette, labels from `TASK_COMMAND_TEXT` in `src/strings.ts`. Mark done is offered unless the task is done or cancelled and calls `card.season-task.complete` (`actionToolName`) with `completedAt` = `localIsoWithOffset(now())` with the local offset, read when the shell draws the menu or palette (it computes an entry's arguments then, so this is the moment it opened, not the click) (card actions take timestamps as arguments, Section 4.1; `now` is a parameter for tests). Reopen is offered on a done or cancelled task and runs the `reopen` action. They stand in for the list-row checkbox ChloroFilOS cannot draw (Section 6.2, Task rows).

The desktop-with-backend branch is not built (DESKTOP.md §6). Target shape with it:

```ts
import { registerCommands, registerFunction } from "@chlorofil-os/core";
import { mountChlorofil } from "@chlorofil-os/react";
import "./index.css"; // Season's own tokens; no @chlorofil-os/react/theme.css (Section 6.5)
import { registerSeasonFunctions } from "./functions/dateFunctions";
import { registerSeasonCardTypes } from "./card-types";
import { mountOptions, registerSeasonBuiltInTypes, SEASON_CONFIG } from "./config";
import { seedIfEmpty } from "./seed";
import { createElectronStorage } from "./adapters/electronStorage";
import { cycleCommands, taskCommands } from "./appCommands";
import { startReminderSync } from "./effects/reminderSync";
import { startQuickAdd } from "./quickAdd";
import { startBadgeSync } from "./effects/badgeSync";

registerSeasonFunctions(registerFunction);
registerSeasonBuiltInTypes(); // before the mount, which checks `rootType` synchronously; no-op while builtInTypes is true
registerSeasonCardTypes();

const backendUrl = import.meta.env.VITE_SEASON_BACKEND_URL as string | undefined;

// ChloroFilOS: `storage` wins over `backend`, so exactly one of them is set (the other `undefined`).
const persistence = backendUrl
  ? {
      storage: undefined,
      backend: {
        baseUrl: backendUrl,
        workspaceId: await firstWorkspaceId(backendUrl), // GET /workspaces, first item (BACKEND.md §4.2)
        credentials: "include" as const,
      },
      assistant: undefined, // with a backend: the framework's `{ endpoint: backend, requireFeature: true }`
    }
  : window.seasonDesktop
    ? { storage: createElectronStorage(window.seasonDesktop) } // { workspace, audit } over IPC
    : {}; // Phase 1: SEASON_CONFIG's localStorage adapters

const root = document.getElementById("root")!;
const mount = mountChlorofil(root, mountOptions({ ...SEASON_CONFIG, ...persistence }));

registerCommands(cycleCommands(mount)); // Section 6.2: Move open tasks to Inbox
registerCommands(taskCommands()); // Mark done / Reopen in a task's menu and the palette
if (backendUrl) seedIfEmpty(mount); // Section 7.1: only backend workspaces, provisioned empty by the server
startReminderSync(mount); // Section 6.4: waits for mount.store/commands, then subscribes
startQuickAdd(mount); // Section 7.3: Alt+N and the "Quick-add task" palette entry
if (window.seasonDesktop) startBadgeSync(mount, window.seasonDesktop); // DESKTOP.md §3.2
```

- **Who drives sync:** With `backend`, ChloroFilOS's own sync engine (`HttpStorageAdapter`, spec 06-persistence-sync §7) diffs the tree into mutations, keeps the outbox, shadow and checkpoint, pushes and pulls (`/workspaces/{ws}/sync/push|pull`) and opens the L3 stream. It stores that cache under `chlorofil:cache:<hash>:<ws>:sync` in the renderer's `localStorage`. Season code calls no outbox or sync method, on web or desktop. `ElectronStorageAdapter` is used only when no backend is configured.

### 7.1 Seed (`src/seed.ts`)

`seedSeasonWorkspace(registry: CommandRegistry, options?: { me?: boolean })` builds the starter workspace of [SPECS.md](SPECS.md) §4.4 through registry calls only (`workspace.card.create`, as `ui`). It is used two ways:

- **Fresh local workspace:** passed as `MountOptions.seed`. ChloroFilOS runs it once against a headless registry, without audit entries, so undo never removes seeded cards.
- **Backend workspace:** the server provisions an empty workspace (root only, [BACKEND.md](BACKEND.md) §4.2), which ChloroFilOS does not treat as fresh. `seedIfEmpty(mount)` waits for `mount.store`/`mount.commands` (as in Section 6.4), then for `readyToWrite(state)` (below), and then, once and on the next animation frame (a tool call from inside a store listener is refused), either calls `seedSeasonWorkspace(mount.commands, { me: true })` when `shouldSeed(state)` holds, or, when `needsMeCard(state)` holds, creates the Me card alone (Section 7.4). These calls are audited. Just before seeding, if nothing has keyboard focus (always the case after the sign-in reload), it focuses the stage heading (`#chlorofil-stage-title`, the shell's `STAGE_HEADING_ID`, which `@chlorofil-os/react` does not export). The shell reveals a `ui` add made while focus is lost by starting the new card's rename (spec 05-shell §4.2); without that focus the first seeded card (Focus) opened in edit mode and `Alt+N` was ignored. `main.tsx` calls it only when a backend is configured; local-only and desktop rely on `MountOptions.seed` alone, so a user who empties a local workspace is not re-seeded on the next boot. Phase 1 has no backend, so it never calls `seedIfEmpty`.
  - **`readyToWrite(state)` and `shouldSeed(state)` (pure):** `readyToWrite` is `sync.state === "saved"` with `pending === 0` and `sync.access.roles.root` `owner` or `editor`; `shouldSeed` is `readyToWrite` and `root` has no live children. The known role is the readiness signal for two things. (1) The mount exposes its store before its save loop is attached, and that loop saves only changes made after it; `WorkspaceState.sync` is written only by that loop, so a role in it means the loop is attached. A plain "saved" status cannot show that, because the store keeps no trace of it (unset means saved). (2) Until the root's role has arrived the root reads as view-only and the seed's first write is refused. A status other than `saved` means the server's cards may not all be here, so an empty root is not an empty workspace. A root that gets a live child while waiting is never seeded, though it may get a Me card; a workspace the caller may only view gets neither. This relies on Season's backend always having sharing (L4), so roles always arrive.

**Ids.** `workspace.card.create` takes no `id` (ChloroFilOS generates ids), so only `root` has a fixed id. The seed keeps each returned `id` to parent the next cards. The Inbox is found by its data flag `inbox: true`, published as the `season.inbox` fact, not by id: `inboxId` = the first `season-list` matching `{ fact: "season.inbox", op: "eq", value: true }`, else the first live `season-list`, else `"root"`.

**Root title.** The seed's first step renames `root` from the framework's fresh title "ChloroFilOS Workspace" to `ROOT_TITLE` ("Season"), so the sidebar and breadcrumb say Season. It is a seed step, not a mount option: ChloroFilOS has no root-title option for a single workspace. The call goes through the registry as `ui`; a refusal throws and fails the seed. In the fresh local seed it runs headless without audit, so undo cannot revert it; through `seedIfEmpty` it is audited like the other seed calls.

**Dates.** The seed is app code and may read the clock. `today` = the local calendar day at seed time.

| # | Type | Parent | Title | `data` |
| --- | --- | --- | --- | --- |
| 0 | (rename) | — | `root` → "Season" | `workspace.card.rename { cardId: "root", title: ROOT_TITLE }` (`ROOT_TITLE = "Season"`, exported from `seed.ts`) |
| 1 | `season-focus` | `root` | Focus | `{ showCompletedToday: false, horizonDays: 7 }` |
| 1a | `season-focus-section` | Focus | Overdue | `{ kind: "overdue", showCompletedToday: false, horizonDays: 7 }` |
| 1b | `season-focus-section` | Focus | Today | `{ kind: "today", showCompletedToday: false, horizonDays: 7 }` |
| 1c | `season-focus-section` | Focus | Next 7 Days | `{ kind: "upcoming", showCompletedToday: false, horizonDays: 7 }` |
| 1d | `season-focus-section` | Focus | High Priority | `{ kind: "highPriority", showCompletedToday: false, horizonDays: 7 }` |
| 2 | `season-list` | `root` | Inbox | `{ description: "Quick capture", defaultLayout: "list", inbox: true }` |
| 2a–c | `season-task` | Inbox | "Try the quick-add shortcut", "Zoom into a task", "Plan your Season" | default data; 2c has `dueAt` = local 23:59:59.999 of `today` as an instant |
| 3 | `season-cycle` | `root` | Current Season | `{ phase: "active", startDate: today, endDate: today + 90 days, goal: "", defaultLayout: "grid" }` |
| 3a | `season-list` | Current Season | Personal | `{ description: "", defaultLayout: "list" }` |
| 3b | `season-list` | Current Season | Work | `{ description: "", defaultLayout: "board" }` |
| 3c–d | `season-task` | Personal / Work | one sample task each | default data, `priority: 2` on the Work task |
| 4a | `query` | `root` | High Priority | `{ types: ["season-task"], where: [{ fact: "season.status", op: "in", value: ["todo", "in_progress", "blocked"] }, { fact: "season.priority", op: "lte", value: 2 }], sort: [{ fact: "season.priority", dir: "asc" }], layout: "list" }` (Focus query 4) |
| 4b | `query` | `root` | Completed | `{ types: ["season-task"], where: [{ fact: "season.status", op: "eq", value: "done" }], sort: [{ fact: "season.completedAt", dir: "desc" }], layout: "list" }` |
| 5 | `templates` | `root` | Templates | `{}` |
| 5a | `season-task` | Templates | Weekly Review | default data; children `season-checkitem` "Clear Inbox", "Review overdue tasks", "Plan next week's priorities" |
| 5b | `season-task` | Templates | Feature Task | default data; children `season-task` "Spec", "Implement", "Test", "Ship" |
| 6 | `assistant` | `root` | Assistant | type default |
| 7 | `trash` | `root` | Trash | type default |
| 8 | `season-me` | `root` | Me | `{}` (backend workspaces only: `seedSeasonWorkspace(registry, { me: true })`, which `seedIfEmpty` passes; the local `seed` option and the desktop never create it) |

**Me card (backend).** `seedSeasonWorkspace(registry, options?)` takes `{ me?: boolean }`; the Me card is created last, only with `me: true`. `seedIfEmpty` makes one decision when the workspace is first saved with a writable root (`readyToWrite`): an empty root gets the full seed with `me: true` (`shouldSeed`); a root that already has live cards and no `season-me` anywhere in its tree, Trash included, gets just a Me card (`needsMeCard`, `createMeCard`), so workspaces seeded before the Me card get one at their next boot. A Me card in the Trash counts, so a user who deleted it keeps it deleted until the Trash is emptied. It is also the only seed step that is not in the local seed.

**Saved views sit under the root.** The built-in `query` type has `readScope: "parent"`: a saved view searches inside its parent card. Under `root` that is the whole workspace; inside a folder of their own (the earlier "Saved Views" container) they searched only that folder and matched nothing. Workspaces seeded before this change keep that folder; moving the two views to the root fixes them.

**Focus sections.** Workspaces seeded before sections were cards keep a Focus without sections, which offers "Add the default sections" (Section 6.2); there is no automatic migration.

Queries skip the templates card's descendants (spec 04-facts-query §3.2), so template tasks never show in Focus or rollups.

### 7.2 App Configuration (`src/config.ts`)

`SEASON_CONFIG` sets every `MountOptions` key. It is typed `Explicit<MountOptions>` (every key required, `undefined` allowed), so a new option in a ChloroFilOS upgrade fails `tsc` until it is decided here. `undefined` means "absent on purpose"; `mountOptions()` drops those keys before `mountChlorofil` (the tsconfig has `exactOptionalPropertyTypes`). Where Season wants the framework default, the value is written out with a comment.

| Option | Value | Why |
| --- | --- | --- |
| `storage` | `season:workspace` / `season:audit` localStorage adapters | Local-only Phase 1 |
| `backend` | `undefined` | No sync backend yet ([BACKEND.md](BACKEND.md)) |
| `seed` | `seedSeasonWorkspace` | Fresh workspace (Section 7.1) |
| `rootType` | `"container"` (default) | The root is a plain container, renamed "Season" by the seed |
| `builtInTypes` | `true` (default; see below) | `dock` cannot be registered by the app |
| `flags` | `external.webmcp: true`; the other three `false` (default) | Tools exposed to `external` (search, query, templates) are registered with the browser's WebMCP model context, so a WebMCP client can list and call them; mutating calls confirm (`confirm.allow` is empty). No app tools, a2ui or inline-HTML apps |
| `tiles` | framework defaults written out: 288 × 148 px tracks, 24 px gap, max 3 × 3, `ordered`, fit `row`, all resize affordances, the six default Size presets (Small … Banner), scope `["grid"]` + docked, clamp `shrink`, storage `card` | Explicit; preset labels are reworded only here (not in `strings`) |
| `confirm` | `{ allow: [] }` | No host pre-approval: every confirming non-`ui` call asks |
| `workspaces` | `undefined` | One workspace, no switcher |
| `layout` | `{ default: "cards", userCanChange: false }` | The focused card fills the viewport and the navigation panel overlays it on demand, so a task gets the whole screen (SPECS §2, focus-driven makers); the Layout menu group is removed and `ui.layout.set` refuses |
| `chrome` | `numbers: false`, `cardIds: false`, `cardIdLine: false`, `crumbTrail: true`, `openGlyph: false`, `dragOpacity: 0.7`, `dragSourceOpacity: 0.3` | Outline numbers and UUIDs are framework mechanics; the forward crumb trail helps back into deep Season › list › task paths; the ⤢ glyph is decorative clutter. Tile accessible names are the bare title ("Inbox", not "2 Inbox"). Dock tab labels still show numbers (framework, not covered by `chrome.numbers` in 0.1.0) |
| `dock` | `{ bottom: false }` (default) | Side dock only |
| `strings` | `SHELL_STRINGS` (`src/strings.ts`) | Section 6.6 and below |
| `motionScale` | `1` (default) | Normal motion; reduced motion still wins (`motion-safe:`) |
| `locale` | `undefined` | Browser locale for shell dates and the calendar, matching Season's local-time date helpers |
| `onError` | logs `[Season] <phase> error on card <id>` | No telemetry |
| `sandboxOrigin` | `undefined` | No `app` cards in Season |
| `assistant` | `false` | No provider in Phase 1; the seeded Assistant card shows "not available". With a backend it becomes `{ endpoint: backend, requireFeature: true }` |

**Built-in types.** The intended set is `SEASON_BUILT_IN_TYPES`: `container` (root, folders the user adds), `query` (saved views), `templates`, `trash`, `note`, `link`, `shortcuts` (the Keyboard shortcuts card, Section 7.6), `assistant`; not `app`, `file`, `activity`, `approvals`, `debug`, `a2ui`. It would be enforced with `builtInTypes: false` and `registerSeasonBuiltInTypes()`. That breaks docking: core creates a `dock` card (holding links to the docked cards) and @chlorofil-os/react 0.1.0 does not export `dockType`. Checked in the browser on 2026-12-01: with `false`, docking one card works and docking a second shows "Unknown type dock". So `builtInTypes` stays `true` and `registerSeasonBuiltInTypes()` is a no-op; consequences: "App" stays in the Plus menu, and Activity / Tool approvals / Debug stay live in the workspace menu. Switch to `false` (adding `dockType` to the list) once the package exports it. `e2e/config.spec.ts` docks two cards to guard this.

**Strings (`src/strings.ts`).** `TYPE_NAMES` (passed as `strings.typeNames`, a partial map) names every type a user meets: `container` "Folder", `query` "Saved view", `templates` "Templates", `trash` "Trash", `note` "Note", `link` "Link", `assistant` "Assistant", and Season's "Task", "Checklist item", "List", "Season", "Focus", "Focus section". The shell lower-cases them in "Add {type}". Where the framework says "card" for any node, Season says "item": `addCard` "Add item", `cardActions` "Item actions", `cardToolbar` "Item toolbar", `titleLabel` "Title", `jumpPlaceholder` "Jump to an item…", `cardsSection` "Items" (switcher section and the panel tree), `cardsIn`, `cardPath` "Path", `childCount(One)`, the move/copy/link pickers, bulk selection, move/copy/trash/archive toasts, delete and permanent-delete dialogs, `deleteLinks(One)`, `retentionLabel`, link-card texts, saved-view counts and `queryTypes` "Types", `layoutSourceGroups` (full map: the merge is shallow), `layoutTabsNewTab`, the Settings rows, unknown-type / invalid-data / render-failure texts, `historySubtree` and `importBody`. Keys of features Season turns off (card IDs, the layout switch, multi-workspace, share, notifications, app/file cards) keep their defaults. Not reachable through `strings`: the built-in summaries ("2 cards" on a Folder tile, "2 templates", "N items" in Trash), the query `describe` text and the dock card's title "Dock".

### 7.3 Quick-add (`src/quickAdd.ts`)

`Alt+N` (SPECS FR-1.1) and the palette entry **Quick-add task** create a task titled "New task" (`QUICK_ADD.newTaskTitle`) with `workspace.card.create` as `ui`, so the create is validated, audited and undoable.

- **Parent (`quickAddParent(tree, focusId)`, pure):** the card on stage (`ui.focusId`) when it is a `season-list`, `season-cycle` or `season-task`, not `selectLocked` and not `selectInBin`; else the Inbox (`resolveInboxId`, Section 7.1). The palette entry applies the same rule to the card it is shown for.
- **Key (`isQuickAddKey`, pure):** `code === "KeyN"` with Alt and no Ctrl, Meta or Shift, not auto-repeat, not IME composition. It matches `code`, not `key`: macOS Option+N yields `key` "˜". ChloroFilOS `CommandEntry` has no key binding, so `startQuickAdd` adds a `keydown` listener on `document`. It skips events already handled (`defaultPrevented`) and keys typed in an input, textarea, select or contenteditable.
- **After the create (`Alt+N` only):** `mount.focusCard(id)` opens the new task, then `ui.card.beginRename({ cardId })` puts its stage title into edit mode. That tool refuses until the title is on screen, so it is retried once per animation frame, up to 30 frames. Enter keeps the typed title; Escape keeps "New task". `Ctrl/Cmd+Z` twice undoes the rename and the create.
- **Palette entry:** `registerCommands({ palette: [entry] })` for every type, `tool: workspace.card.create`. It creates the task without opening or renaming it (a command entry is a single tool call).
- **Refusal:** a refused create shows `QUICK_ADD.refused` through `ui.notify` (`level: "error"`).

### 7.4 Account and sign-out (`src/account.ts`, `src/signOut.ts`)

Backend mode only (`bootBackend` calls `startSignOut`). ChloroFilOS leaves accounts to the app, so sign-out is Season's own tool on the mount's command registry, reached through command entries.

- **Tool `season.signOut`** (`signOutTool(deps)`, registered with `mount.commands.register` once the mount has booted): no arguments, `exposedTo: ["ui"]` only, so the assistant and external clients cannot call it. It awaits `deps.signOut()` (`POST /auth/logout`, which rejects on a non-2xx answer), then `deps.reload()`; the reload finds no session and shows the sign-in screen. When the session cannot be ended it fails (refusal `failed`) with `SIGN_OUT.failed(friendlyError(error))`, e.g. "Could not sign out. Season cannot reach its server. Check your connection and try again.", and does not reload.
- **Entries (`signOutCommands()`):** **Sign out** in the palette of every card, in the card menu of a `container` (the root, and any folder the user adds), and in the toolbar of the Me card (`{ types: [ME_TYPE], toolbar: [entry] }`).
- **Me card (`season-me`, Section 2.2):** shows who is signed in and is where Sign out is easy to find. `bootBackend` calls `setAccount(user)` (`src/account.ts`, a module store with `getAccount`) with the `GET /me` user before the mount, so the views read the viewer's own session and every member of a shared workspace sees themselves, not the card's creator. The Me views are the one documented exception to "views communicate only through `ctx`": they read the signed-in account from the module store `src/account.ts`, which is set once before the mount and is not reactive; that holds because sign-out reloads the page. The account is not card data, so reading it crosses no card boundary. The card is seeded, and back-filled into older workspaces, by `seedIfEmpty` (Section 7.1). Local and desktop have no account and no Me card; if one is present its views show `ME_TEXT.local`.
- **Connected apps (`src/connectedApps.ts`, [BACKEND.md](BACKEND.md) §4.8):** the MCP clients the user allowed through OAuth. `bootBackend` calls `setConnectedApps({ list: listConnectedApps, disconnect: disconnectApp })` before the mount; the calls are in `src/backend.ts`: `GET /me/oauth-grants` (null on `404`, a server without OAuth) and `DELETE /me/oauth-grants/{id}` (a `404` counts as done), both with the session cookie. `MeFull`'s Connected apps section (Section 6.2) reads that client from the module store, the same documented exception as the account (set once by `bootBackend` before the mount, never replaced; the section keeps its own list state and fetches it when it mounts, so opening the Me card again shows the current list): revoking a grant is a session action on the server, not a card change, so it goes through neither `ctx` nor the command registry and is not undoable. Local and desktop leave the client `null`, and the section is not shown.
- **Wording:** `SIGN_OUT`, `ME_TEXT` and `CONNECTED_APPS` in `src/strings.ts`.

### 7.5 Server errors (`src/errors.ts`)

Every call in `src/backend.ts` goes through one `request` (session cookie). A call that gets no answer (the fetch rejects) throws `BackendError` kind `offline` (status `null`); a failed answer throws `BackendError` with `kindOfStatus(status)`: `401` `unauthorized`, `403` `forbidden`, `404` / `410` `notFound`, any other `server`. An account with no workspace is `notFound`. The error's `message` stays technical (`GET /me 500`) for the console; nothing shows it to the user.

`friendlyError(error)` is the one mapper to the user's words: `ERRORS[kind]` from `src/strings.ts` for a `BackendError`, `ERRORS.unknown` ("Something went wrong. Try again.") for anything else. Each line is the cause and the next step; a caller puts what failed in front. Callers: the boot-failure panel and the sign-in screen (Section 7), `season.signOut` (`SIGN_OUT.failed(reason)`, Section 7.4), and the Me card's Connected apps (load and Disconnect, Section 6.2). Quick-add's refused create keeps `QUICK_ADD.refused` (Section 7.3): it is a refusal, not a server error.


### 7.6 Keyboard shortcuts and sync status (ChloroFilOS's own)

- **Shortcuts.** ChloroFilOS has a Keyboard shortcuts card (built-in type `shortcuts`, one under the root, made on first open). `?` outside a text field (while "Single-key shortcuts" is ticked on that card, the default), Ctrl/Cmd+/, the workspace menu's "Keyboard shortcuts" and the palette's "Keyboard shortcuts" (`ui.shortcuts.open`, offered because the palette lists every `ui` tool) open it; Esc zooms out to the root. It lists the shell's keymap (Ctrl/Cmd+K, Ctrl/Cmd+Z, Ctrl/Cmd+[ / ], Alt+↑, Ctrl/Cmd+\\ …), with ⌘ ⌥ ⇧ on Apple devices and Ctrl / Alt / Shift elsewhere. Season builds no second sheet and words the rows as items (`SHELL_STRINGS.shortcutLabels`, `shortcutOpenCard`, `shortcutCardMenu`, `shortcutReorderPins`). The rows come from the shell's keymap only, so Season's own keys (Alt+N quick-add, Ctrl/Cmd+Enter and Ctrl/Cmd+B / I / K in notes) cannot be listed there: a framework gap (Later in `tmp/qol-plan.md`). The notes keys are in the toolbar tooltips; there is no redo key (Ctrl/Cmd+Shift+Z is unbound).
- **Sync status.** ChloroFilOS shows save and sync status itself ("Saved", "Syncing…", "Offline — N changes pending", "N conflicts", "Not saved") as the workspace menu's status line, and in the classic layout's top bar. Season's `cards` layout has no top bar and the shell has no slot for an always-visible badge, so Season adds none (Later in `tmp/qol-plan.md`).

### 7.7 External tools (WebMCP)

`flags["external.webmcp"]` is on (Section 7.2): ChloroFilOS registers every tool exposed to `external` (38 in Season: the workspace tools plus every Season card action) with the page's WebMCP model context while a workspace is mounted. Calls run as caller `external`: read-only tools run, every other tool shows the in-page confirmation ("Allow", "Allow for this session", "Always allow"; destructive tools offer only "Allow"), and every change is audited with caller `external`.

### 7.8 Tool permission matrix (prototype, `src/permissions/`, `season-permissions`)

A card that shows, for every tool and every non-`ui` caller kind (`external`, `assistant`, `iframe`, `card`), whether the caller is offered the tool and what a call does. It prototypes a ChloroFilOS feature; the framework version replaces it.

- **Matrix (`permissionMatrix(source)`, pure):** rows for every tool any of the four callers sees (`registry.listTools` with a sample caller per kind), sorted by name. A cell is `hidden` (not offered), `auto` (runs), `ask` (confirms; the answer can be stored), `askAlways` (destructive: confirms every time), or `policy` / `session` / `always` (would confirm, but a stored approval lets it run). Rules mirror ChloroFilOS `callerPolicy`: `external` confirms every tool that is not read-only, the other callers only destructive tools, a host policy approval comes first and a destructive approval is never remembered. `confirmWhen` (confirmation that depends on the arguments, e.g. `workspace.notify` to the whole workspace) is not in a tool's descriptor, so the prototype shows the default for those tools.
- **Title:** `suggestTitle` gives "Tool permissions" (not "New Tool permissions").
- **Card data:** `{ caller: "all" | "external" | "assistant" | "iframe" | "card", writesOnly: boolean }`, the filter only; default `external`, all tools. No children, no facts.
- **Wording (`PERMISSIONS` in `src/strings.ts`):** written for the user, not in tool terms. Callers are "Browser AI" (`external`), "Built-in assistant", "Embedded apps" (`iframe`) and "Card add-ons" (`card`); cells read "Allowed", "Asks you", "Always asks you" (destructive), "Allowed by the app" (policy), "Allowed this session", "Always allowed"; buttons "Allow this session", "Always allow", "Ask me again". Each cell has a hint (`title`) saying what it means. No alarm colours: only "Allowed" (green) and stored approvals (blue) are coloured.
- **Grouping (`groupOf`, `groupRank`, pure):** rows group by what the tool works on: Finding things, Adding and organising items, one group per card type for its own actions (Season's types first: Tasks, Seasons, Lists, Checklists), Trash and archive, History and undo, Templates, Reminders and notices, People, Moving around the workspace, Import and export. Rows sort by label within a group.
- **Views:** the tile shows per caller how many actions it has and before how many it asks you (`callerTotals`). The full view shows the filtered table for the user: each row leads with the tool's label (its `title`, e.g. "Create card"), sorted by label, with the tool name under it; an `ask` cell offers **session** / **always**, a `session` or `always` cell **revoke**. These call `ui.toolApprovals.set` as `ui`.
- **Registry access (the one exception to "views talk only through `ctx`", Section 6):** `ctx` gives a view no command registry, so `startApp` hands the mount to `src/permissions/source.ts` (`setPermissionsMount`) and the views read the matrix there. It re-reads on every store change (the `always` list is `ui` state) and when `registry.sessionApprovalsRevision()` moves (checked every second; session approvals are not state).
- **Adding it:** **Add item ▸ Tool permissions** on any container.

### 7.9 Built-in assistant in development (`?assistant=dev`)

Local mode has no assistant provider (`assistant: false`, Section 7.2) and the backend's assistant is a scripted stub (BACKEND.md §4.5). For a real model in development, a dev build opened with `?assistant=dev` points the Built-in assistant at a `createAssistantTurn` dev backend: the framework's `contract/dev/assistant.mjs`, which calls a provider API with a key (it only proposes tool calls, the client runs them as caller `assistant`).

- **Season:** `devAssistant(import.meta.env.DEV, location.search)` in `src/config.ts` sets `assistant: { endpoint: { baseUrl: "/dev-assistant", workspaceId: "dev" } }` in every boot's `mountOptions`; production builds never set it. The published framework drops its own `?assistant=dev` hook, hence Season's copy. `vite.config.ts` proxies `/dev-assistant` to `SEASON_DEV_ASSISTANT` (default `http://127.0.0.1:4013`).
- **Backend:** `node contract/dev/assistant.mjs --host 127.0.0.1 --port 4013` from the framework checkout (loopback only: no auth), with `ASSISTANT_PROVIDER`, `ASSISTANT_MODEL` and the provider's API key in the environment (see the file's header).
- **Use:** `http://<dev host>:5173/?assistant=dev`, open the Assistant card.

---

## 8. Testing Strategy

1. **Unit Tests (Vitest):**
   - Pure tests for `isValid` (all seven types, including date strings with `Z` and `±HH:MM` offsets, date-only and unparsable strings rejected), `summarize` (including `wakeAt` overdue transitions, `dueAt` with a non-`Z` offset compared against `env.now` as instants, normalized date facts, cancelled tasks excluded from `totalCount`/`doneCount`/`effortTotal`, and multi-level `rollupChildFacts`), `describe`, `locked` (`lockSubtree`), and every `cardAction` without DOM:
     - `season-task`: `complete`, `reopen` (refused unless `done`/`cancelled`), `setStatus`, `setPriority`, `reschedule`, `assign`, `setTags`, `addTag`, `batchComplete`, `batchSetStatus` (every status; `done` without `completedAt` refused by `run`, since the schema subset has no `if`/`then`; one result for all selected cards), `dropStatus` (`"done"` rejected by the schema).
     - `season-task` row summary (`src/card-types/__tests__/cardTypes.test.ts`, Section 3.1): text `To do · Due 16 Jun` from the stored local day (not the UTC day), the year added for another year, `Overdue` in place of the status, no due day on a done or cancelled task; badge `P1`/`danger` and `P2`/`warning` on open tasks, none for P3, P4 or a done task.
     - `season-checkitem`: `toggle`; `summarize` publishes `season.done`.
     - `season-focus` and `season-focus-section` (`src/card-types/__tests__/cardTypes.test.ts`): Focus accepts only sections and counts them, and `season-cycle` does not accept Focus; a section validates its kind and `horizonDays` 1–90, reads `{ ancestor: "container" }`, lives only in Focus, publishes its settings as facts; `focusSectionTitle` gives Overdue, Next 7 Days, Tomorrow, High Priority.
     - `season-me` (`src/card-types/__tests__/cardTypes.test.ts`): `{}` is valid, a key or `null` is not; singleton; allowed only under a `container`; accepts no children; `summarize` text "Your account".
     - `season-cycle`: `activate` (refused unless `planning`), `close` (refused with the count in the message when `openTaskCount > 0`; closes at `0`), `reopen` (refused unless `completed`; declared `whileLocked`); `summarize` publishes `season.phase`, `season.startDate`, `season.endDate`.
   - Pure tests for the reminder-sync diff (`diffReminders(prev, next, now)`, Section 6.4), with a fixed `now`: due date set / changed / cleared / moved into the past, completed or cancelled from any entry point (thumbnail, batch, palette, assistant), reopened, binned; recipients from assignees, from the single member, and none in a shared workspace (no schedule; cancel when it had a reminder).
   - Reminder sync with a backend (`src/effects/__tests__/reminderSync.backend.test.ts`, Section 6.4), among its cases: "waits until this device's changes have reached the server": with `sync.pending > 0` nothing is sent; the next store change after the push sends the reminder once, keyed `due:<cardId>`; "holds a task created after it started until a push has completed"; "does not wait on changes stuck behind a sync error or conflict": with `pending > 0` in either state the reminder is sent.
   - Focus section queries (`src/views/__tests__/sectionQueries.test.ts`, Section 6.2): the number of queries per kind, the Next N Days end bound, the Today merge and its completed-task filter, the Next N Days row date and sort (`upcomingDate`), the 100-row cap of merged sections, the single-query count, and `settingsFromFacts` defaults.
   - Pure tests for `season.today`, `season.todayStart`, `season.todayEnd` and `season.daysFromNow`, with positive, negative and zero `tzOffsetMinutes`, and a DST-transition date.
   - Markdown notes (`src/markdown/__tests__/`, Section 6.8): `parse.test.ts` covers every block and inline form of the subset, nesting (one space, four spaces, under a number), loose lists and lazy lines, task items with their source lines (nested, numbered, in a quote), unsafe targets (`javascript:` in any case, `data:`, relative, `#`, entity-encoded) and HTML kept as text, timed hostile inputs (long runs of `[`, `` ` ``, `<`, `*`, `~~`, deep `- ` / `> ` nesting) and the `MAX_DEPTH` stop, and `setTaskChecked` (only that box changes, CRLF kept, no-ops); `edit.test.ts` every toolbar and key edit with its resulting selection; `render.test.ts` (`react-dom/server`) the elements, heading ranks from `<h3>`, link `target` / `rel`, no `<script>` / `<img>` / unsafe `href` in the output, and task boxes named by their text, disabled without a toggle handler.
   - `season-task` notes: `isValid` accepts 50,000 characters and refuses 50,001; `describe` is the facts line alone for blank notes, else the facts line, an empty line and the notes verbatim; `setDescription` (schema, replace, clear, the cap in UTF-16 units: 25,001 emoji pass the schema and are refused by `run`) and `setChecked` (schema, tick, clear a nested item, a no-op in the same state, refusal for a heading, plain or missing line). `countWords` (`src/markdown/__tests__/count.test.ts`): markers, link targets and code fences, contractions and hyphenated words, other scripts.
   - Headless runtime (`src/runtime/__tests__/headless.test.ts`): an outside agent is offered `setDescription` and `setChecked`, writes notes and ticks an item (one mutation each), and a non-checklist line is refused with no write.
2. **Integration Tests (Vitest, registry-level, headless):**
   - Seed through `seedSeasonWorkspace` -> verify every seeded card of Section 7.1 (types, parents, titles, Focus's four sections, Inbox `inbox: true`, Current Season dates from the local today, both saved queries, both templates and their children).
   - Seed against a mount whose root has no children (`seedIfEmpty`) -> same result; a second call seeds nothing. It waits for the saved status and a writable role on the root, never seeds a view-only workspace, and seeds once. This stays at registry level because Phase 1 has no backend to boot against.
   - Me card (`src/__tests__/seed.test.ts`): the local seed (`seedSeasonWorkspace` without `me`) has none; `seedIfEmpty` seeds an empty root with the Me card last under the root; a root that already has cards and no Me card gets only a Me card; a Me card in the trash counts as present, so nothing is added.
   - Quick-add (`src/__tests__/quickAdd.test.ts`, Section 7.3): `quickAddParent` keeps a list, Season or task and falls back to the Inbox for the root, Focus, a saved view, an unknown id and the inside of a closed Season; `isQuickAddKey` accepts only Alt+N by `code`; `quickAddTask` creates "New task" under the card on stage, opens it and schedules the rename; the palette entry creates under the card it is shown for.
   - Task menu entries (`src/__tests__/taskCommands.test.ts`, Section 7): `taskCommands()` is for `season-task`, with Mark done and Reopen in the menu and the same entries in the palette; Mark done on an open task sets `done` with `completedAt` at the injected click time, then only Reopen is offered; Reopen returns it to `todo` with `completedAt: null`; a cancelled task offers Reopen, not Mark done.
   - Complete a task via `card.season-task.complete` -> Inbox `season.doneCount` and the Focus today query update -> `workspace.undo` -> the task is open again.
3. **E2E Tests (Playwright, against the Vite dev server, fresh `localStorage` per test):**
   - Cold start: `vite.config.ts` starts Vite's dependency scan at `index.html` only (`optimizeDeps.entries`) and does not watch `tmp/`. The default scan crawls every `*.html` in the repo, so a stray page in the gitignored `tmp/` (a Lighthouse report, a framework checkout) failed it and the first page loads of a cold run got `504 (Outdated Optimize Dep)` and failed view imports.
   - Boot -> the eight seeded top-level cards (local mode; a backend workspace has a ninth, Me), no console errors; the two saved views show their match counts (1 and 0).
   - Add a task or checklist item with an Add button (`e2e/add-child-rename.spec.ts`): click Add Task in the Inbox (list and grid layouts) or Add Checklist Item in a task -> the title field has focus -> type a title, Enter -> exactly one new card with that title and none named "New Task" / "New Checklist Item"; focus is back on the button; a blank Enter or Escape adds nothing.
   - Quick-add (`e2e/quick-add.spec.ts`, Section 7.3): `Alt+N` on the root -> the title field of a new task under the Inbox has focus -> type a title, Enter -> the task has that title; `Alt+N` inside a list -> the task is under that list -> `Ctrl/Cmd+Z` twice -> it is gone.
   - Create a task in Inbox -> complete it -> verify Focus count & List rollup update -> Undo (`Ctrl/Cmd+Z`) -> verify task reopens.
   - List rows (`e2e/list-rows.spec.ts`, Section 6.2): the Inbox row of "Plan your Season" reads `To do · Due <d> <Mon>` with no badge (P3); its "Item actions" menu offers Mark done and not Reopen -> after Mark done the row shows `Done` and no due day -> the menu offers Reopen and not Mark done -> after Reopen it shows `To do · Due …` again; in the Work list (`list` layout) the P2 task "Define top Season milestone" shows a `P2` badge.
   - Focus sections (`e2e/focus-sections.spec.ts`): Focus shows its sections as tiles; a section opens to its tasks and settings; an empty Focus offers the default sections again.
   - Switch List layout between `list`, `board`, `table` and `timeline` (the seeded task due today has a bar; the other two count as without a date).
   - Close a Season -> verify subtree becomes read-only (`locked`) -> Reopen -> verify it is editable again.
   - Notes autosave (`e2e/notes-autosave.spec.ts`, Section 6.8): typing shows "Saving…", then "Saved" with the field still focused and "5 words · 27 characters"; the text is in localStorage and in Preview after a reload.
   - Markdown notes (`e2e/notes-markdown.spec.ts`, Section 6.8): in a task with no notes, Write is open -> typing `# Trip plan`, a link, `- [ ] Pack bags`, Enter (continues the checklist), Enter twice (ends it), Ctrl/Cmd+B -> the textarea holds the expected markdown -> Preview shows an `<h3>`, the link with `target="_blank"` and `rel="noopener noreferrer"`, bold at weight 600 and two unticked boxes -> ticking one at once (no wait: the tick is `setChecked`, not merged with the Preview save) writes `- [x] Pack bags` to the stored workspace -> leaving and reopening the task opens on Preview with the box ticked -> Ctrl/Cmd+Z unticks it and Write shows the original text.
   - Close a Season with open tasks -> the "N open tasks remain" dialog: Cancel changes nothing; Move to Inbox moves them and offers "Close Season?" again -> Close succeeds (`e2e/season-close.spec.ts`). Unit: `src/effects/__tests__/inboxRequests.test.ts` (the effect moves the open tasks and clears the request, also one made before it started).
   - Empty states (`e2e/empty-states.spec.ts`, Section 6.6): trash the Inbox tasks and the Current Season's lists -> Inbox, Season, the Focus tile and all four Focus sections show Season's copy; a new list, a new task, the seeded *Completed* saved view and the Trash (tile and full view) show theirs; the new list's full-view empty state holds the `aria-hidden` mark (`[data-season-empty] svg`). Boot panel theme (`src/__tests__/bootTheme.test.ts`): `savedBackendTheme` reads `ui.theme` from a sync cache key, keeps `system`, ignores other keys, unknown values, broken JSON and unreadable storage; `bootThemeMode` prefers a saved dark/light and follows the device otherwise.
   - Server errors (`src/__tests__/errors.test.ts`, Section 7.5): `kindOfStatus`, `friendlyError` for each kind and for a non-`BackendError`, the backend calls' typed errors (failed answer, no answer, an account without a workspace), and `signIn`'s message for success, the server's refusal text, a 5xx / 400 / 404 and a network failure (resolves, never rejects). Refusal wording (`src/views/__tests__/actionResult.test.ts`): `refusalText` rewords `locked` / `readOnly`, keeps a type's own text and other reasons. Card-type tests assert each `ACTION_REFUSALS` reason.
   - Sign-out (`src/__tests__/signOut.test.ts`): the tool ends the session then reloads, fails without reloading (with the user's-words reason), is `ui`-only; the entries (palette, `container` menu, Me card toolbar); registration after boot.
   - Connected apps (`src/__tests__/connectedApps.test.ts`): the list with the session cookie, `null` on `404`, a throw on other failures; Disconnect's `DELETE`, a `404` counted as done, a failure rejecting; `appSource`; the client store.
   - Backend mode (`e2e-backend/sign-in-sync.spec.ts`, `playwright.backend.config.ts`: its own server on :4012 against `season_e2e`, Vite on :5175): sign up through the form -> the server's empty workspace is seeded -> `Alt+N` task syncs (it is in `GET …/document`) -> reload keeps it -> a second browser context signs in and finds it, with one Inbox; and `e2e-backend/me-card.spec.ts`: after sign-up the Me tile shows the signed-in name and email, its full view shows "Signed in as" and the email, zooming out to the root and opening the Me tile again shows it again, and Sign out in its toolbar returns to the sign-in screen; and `e2e-backend/connected-apps.spec.ts` (the config turns OAuth on, issuer the Vite origin): an MCP client registers, the signed-in user allows it on Season's consent page and the code is redeemed -> the Me card lists it under Connected apps with its dates -> Disconnect, Cancel keeps it -> Disconnect, confirm -> the toast, "No apps are connected.", its refresh token is refused and `GET /me/oauth-grants` is empty.
   - Configuration (`e2e/config.spec.ts`, Section 7.2): tiles are named by title alone (no outline numbers); Plus lists the built-ins as "Folder", "Saved view", "Note" next to Season's types; the workspace menu has no Layout group; docking two cards to the side shows both as dock tabs (no "Unknown type dock"). Specs locate tiles by title (`tile(page, "Inbox")`), the toolbar as "Item toolbar" and the card menu as "Item actions".
   - Keyboard shortcuts (`e2e/shortcuts.spec.ts`, Section 7.6): `?` on the root opens the Keyboard shortcuts card with Season's wording, Esc returns to the root, and the palette's "Keyboard shortcuts" opens it.
