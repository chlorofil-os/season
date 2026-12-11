# Season — High-Level Design (HLD)

**App Name:** Season  
**Framework:** ChloroFilOS (`@chlorofil-os/core`, `@chlorofil-os/react`)  
**Stack:** Vite, React 18, TypeScript, Tailwind CSS 3, `lucide-react`  
**Date:** 2026-12-01  

---

## 1. Architectural Overview

Season is a **host application** built on top of ChloroFilOS. Rather than reimplementing a tree store, undo stack, command palette, drag-and-drop, layout engines, or persistence adapters, Season:

1. Registers **7 domain card types** (`season-cycle`, `season-list`, `season-task`, `season-checkitem`, `season-focus`, `season-focus-section`, `season-me`) and the `season-permissions` prototype (LLD §7.8) with `@chlorofil-os/core` before boot.
2. Registers **pure domain helper functions** (`registerFunction`) for dynamic date queries (e.g., `season.today`, `season.daysFromNow`).
3. Mounts the **ChloroFilOS React Shell** (`mountChlorofil`) with Season's storage adapter, seed script, theme tokens, and built-in utility types (`container`, `note`, `link`, `query`, `templates`, `trash`, `assistant`, `activity`, `file`).

```mermaid
flowchart TB
    subgraph Host["Season Host App (Vite + React 18 + Tailwind 3)"]
        Entry["src/main.tsx (Boot & Mount)"]
        Types["src/card-types/* (Pure CardTypeDefs + Actions)"]
        Views["src/views/* (React Views via fromReact)"]
        Seed["src/seed.ts (Starter Workspace)"]
        Theme["src/index.css + tailwind.config.js"]
    end

    subgraph Framework["ChloroFilOS Packages"]
        ReactShell["@chlorofil-os/react (mountChlorofil, Shell, Layouts, fromReact)"]
        Core["@chlorofil-os/core (Tree Store, Command Registry, Facts/Query, Rollups, Undo/Audit)"]
        Storage["Storage Adapter (localStorage or HTTP L0-L5 Backend)"]
    end

    Entry --> Types
    Entry --> Seed
    Entry --> ReactShell
    Theme -->|"token overrides + chlorofilContent scan"| ReactShell
    Types --> Views
    Types --> Core
    ReactShell --> Core
    Core --> Storage
```

---

## 2. System Layers & Responsibilities

| Layer | Owner | Responsibilities |
| --- | --- | --- |
| **Shell & Chrome** | `@chlorofil-os/react` | Stage, breadcrumb, navigation panel (Pinned, Recent, Tree), Quick Switcher (`Ctrl/Cmd+K`), Card Menu, Drag & Drop, Multi-select, Toast notifications, Dialogs (`confirm`, `pick`). |
| **Layouts** | `@chlorofil-os/react` | Renders child cards in `list`, `grid`, `board`, `calendar`, `timeline`, `table`, and `icons` modes using card summaries & facts. Season's Lists and Seasons offer `list`, `board`, `calendar` (by `season.dueAt`), `timeline` (`season.startAt` → `season.dueAt`), `table` and `grid`. |
| **Core Engine** | `@chlorofil-os/core` | Immutable card tree reducer, `CardTypeDef` registry, MCP-shaped Command Registry (`workspace.*`, `card.*`), audit log & undo, memoized fact rollups, `ctx.query`/`ctx.watch`, `wakeAt` scheduler. |
| **Domain Logic** | `Season` (`src/card-types/`) | Pure TypeScript schemas, validation (`isValid`), fact extraction & rollups (`summarize`), text indexing (`describe`: a facts line plus the task's markdown notes), and undoable `cardAction` / `batchAction` handlers. |
| **Domain Views** | `Season` (`src/views/`) | React components wrapped with `fromReact` for `thumbnail` (tile) and `full` (stage) sizes, communicating exclusively via `ctx`. |
| **Theme** | `Season` (`src/index.css`, `tailwind.config.js`) | Overrides the framework's `:root` / `.dark` tokens with the seasonal accent (`--season-accent` → `--primary`, `--ring`); ChloroFilOS toggles `.dark` on `<html>`. The Tailwind build scans the framework's files (`chlorofilContent`) so the shell's own classes are generated ([LLD.md](LLD.md) §6.5). |
| **Persistence** | `@chlorofil-os/core` | Default `localStorage` (`season:workspace`, `season:audit`). Swappable for a ChloroFilOS L0–L5 backend via `MountOptions.backend`. |

---

## 3. Card Tree & Hierarchy Model

Season enforces clean structural boundaries using ChloroFilOS placement rules (`acceptsChildren` / `allowedParents`):

**Naming.** Card type keys are `season-task`, `season-checkitem`, `season-list`, `season-cycle`, `season-focus`, `season-focus-section`, `season-me`: ChloroFilOS rejects a type key that does not match `/^[a-z][a-z0-9-]{0,39}$/` (`core/registry.ts` `registerCardType`), so a dot is not allowed there. Fact keys (`season.status`, …) and function names (`season.today`, …) keep the dotted `season.` prefix, which their rules allow. Action tools are named `card.<type>.<action>` (e.g. `card.season-task.complete`) and must match `/^[A-Za-z0-9_.-]{1,60}$/` (`core/commands.ts`). Action schemas use only ChloroFilOS's JSON Schema 2020-12 subset (no `if`/`then`, `$ref`, `anyOf`, `allOf`).

```mermaid
flowchart TD
    Root["root (container)"]
    Focus["Focus (season-focus) [readScope: parent]"]
    Sec["Overdue, Today, Next 7 Days, High Priority (season-focus-section) [readScope: ancestor container]"]
    Inbox["Inbox (season-list)"]
    Cycle["Winter 2026 (season-cycle) [archive: true]"]
    Views["High Priority, Completed (query) [readScope: parent]"]
    Templates["Templates (templates)"]
    Assistant["Assistant (assistant)"]
    Trash["Trash (trash)"]
    Me["Me (season-me) [singleton]"]

    Root --> Focus
    Root --> Inbox
    Root --> Cycle
    Root --> Views
    Root --> Templates
    Root --> Assistant
    Root --> Trash
    Root --> Me

    Focus --> Sec

    Cycle --> WorkList["Work (season-list)"]
    Cycle --> PersonalList["Personal (season-list)"]

    WorkList --> Task1["Ship v1 Spec (season-task)"]
    Task1 --> Subtask1["Review HLD (season-task)"]
    Task1 --> Check1["Check diagrams (season-checkitem, leaf)"]
    Task1 --> Note1["Design Notes (note)"]
    Inbox --> Task2["Buy coffee (season-task)"]
```

### Placement Rules Summary

- `season-focus`: Dashboard card, top level only (under `root` or a folder, never inside a `season-cycle`), with `readScope: "parent"`. Accepts only `season-focus-section`, which is also its `defaultChildType`.
- `season-focus-section`: Leaf card (`acceptsChildren: false`), `allowedParents: ["season-focus"]`, with `readScope: { ancestor: "container" }`: it queries the root or the folder its Focus sits in, not its parent.
- `season-me`: Account card (`acceptsChildren: false`, `allowedParents: ["container"]`, `singleton: true`): the root or a folder, one per workspace. Backend workspaces only; local and desktop have none. It holds no data: its views show the viewer's own session (LLD §7.4).
- `season-cycle`: Accepts `season-list`, `season-task`, `query`, `note`, `link`. Supports `archive: true` (holds its own archive bin).
- `season-list`: Accepts `season-task`, `note`, `link`, `query`, `file`.
- `season-task`: Accepts `season-task` (subtasks), `season-checkitem` (inline checklist), `note`, `link`, `file`.
- `season-checkitem`: `leaf: true` (no children; rendered inside parent `season-task` view and excluded from navigation tree rows).

---

## 4. Facts, Rollups & Query Architecture

ChloroFilOS views never read another card's private `data` directly; they read **Facts** published in `Summary.facts` and **Meta** fields.

```mermaid
sequenceDiagram
    participant User
    participant TaskView as season-task (FullView)
    participant Registry as Command Registry
    participant Core as Core Store & Rollup Engine
    participant ListView as season-list (FullView)
    participant FocusView as season-focus-section (ctx.watch)

    User->>TaskView: Clicks "Complete"
    TaskView->>Registry: callAction("complete", { completedAt })
    Registry->>Core: Validate schema & run pure action
    Core->>Core: Update task data & recompute task summary/facts
    Core->>Core: Propagate rollup to parent season-list & season-cycle
    Core-->>TaskView: update(ctx) with status="done"
    Core-->>ListView: update(ctx) with new doneCount/totalCount
    Core-->>FocusView: ctx.watch listener fires with updated query result
```

### Fact Namespace (`season.*`)

- **Task facts:** `season.status`, `season.priority`, `season.dueAt`, `season.scheduledAt`, `season.startAt` (the scheduled date, else the due date: the timeline's start), `season.completedAt` (date facts normalized to UTC `toISOString()` form so queries order them as strings), `season.statusLabel`, `season.priorityLabel` (`P1 — Urgent` … `P4 — Low`, `PRIORITY_LABELS`) and `season.dueDay` (the stored `dueAt`'s own calendar day, `YYYY-MM-DD`, or `null`): display facts the Board and Table read, since ChloroFilOS shows a fact's value as stored, `season.effort` (`null` when unset), `season.tags`, `season.assigneeIds`, `season.overdue`, `season.totalCount`, `season.doneCount`, `season.inProgressCount`, `season.blockedCount`, `season.overdueCount`, `season.effortTotal`, `season.effortDone`.
- **Rollup facts (on `season-list` & `season-cycle`):** `season.totalCount`, `season.doneCount`, `season.inProgressCount`, `season.blockedCount`, `season.overdueCount`, `season.effortTotal`, `season.effortDone`, `season.completionPct`. Cancelled tasks count toward none of them.
- **Other facts:** `season.inbox` (`season-list`), `season.phase`, `season.startDate`, `season.endDate` (`season-cycle`), `season.done` (`season-checkitem`). Thumbnails read these instead of `data`.

---

## 5. Command Registry & AI Assistant Integration

Every domain mutation is exposed as a `cardAction` or `batchAction`, automatically registering tools in ChloroFilOS's MCP-shaped registry:

- `card.season-task.complete` / `card.season-task.reopen` / `card.season-task.batchComplete` / `card.season-task.batchSetStatus`
- `card.season-task.setStatus` / `card.season-task.setPriority` / `card.season-task.reschedule` / `card.season-task.clearDates` / `card.season-task.batchSchedule`
- `card.season-task.assign` / `card.season-task.setTags` / `card.season-task.addTag` / `card.season-task.dropStatus` (board lane drop)
- `card.season-task.setDescription` / `card.season-task.setChecked` (write the markdown notes, tick one checklist line: the notes write path for the assistant and MCP clients)
- `card.season-checkitem.toggle`
- `card.season-cycle.activate` / `card.season-cycle.close` / `card.season-cycle.reopen`

Because the built-in `assistant` card operates exclusively through the Command Registry, the AI assistant can triage inbox tasks, break down a task into subtasks, reschedule overdue items, or summarize a Season—with every change validated, audited, and undoable by the user.

---

## 6. Time, Reminders & Notifications

1. **Overdue Detection (Client-Side Pure):**
   - `season-task`'s `summarize(data, children, env)` compares `Date.parse(data.dueAt)` against `Date.parse(env.now)` (stored dates are RFC 3339 instants with any offset; `env.now` is a UTC ISO string).
   - If not done/cancelled and `dueAt > env.now`, it returns `wakeAt` (the `dueAt` instant in UTC `toISOString()` form).
   - When `env.now` reaches `wakeAt`, ChloroFilOS automatically re-runs `summarize`, flipping `season.overdue` to `true` and updating the tile tone. `wakeAt` never raises a notification.
2. **Scheduled Reminders (Optional Backend Provision):**
   - An app-level reminder-sync effect (`src/effects/reminderSync.ts`, [LLD.md](LLD.md) §6.4) subscribes to the workspace store. It diffs `season-task` facts and calls `workspace.notify` (`key: "due:" + cardId`) or `workspace.notify.cancel`, so every entry point is covered (views, batch, palette, assistant, remote sync), not only the full view.
   - Exactly one notifier per environment: with a backend, only backend delivery (the desktop shows delivered notifications as OS notifications); desktop without a backend, only the Electron Main-process timer; web without a backend, none (in-app overdue only).
   - Recipients are the assignees; an unassigned task goes to the single member of a one-member workspace and gets no server reminder in a shared workspace. Only a client whose user is a recipient sends `workspace.notify`; any client may send the keyed, idempotent cancel.
   - With a backend, the server also cancels pending reminders on writes that complete, cancel or un-due a task ([BACKEND.md](BACKEND.md) §4.4).

---

## 7. Security, Locking & Persistence

- **Season Locking:** When `season-cycle.data.phase === "completed"`, `locked(data)` returns `true`, and the type declares `lockSubtree: true`. ChloroFilOS enforces read-only protection on the Season and its entire subtree for all callers (`ui`, `assistant`, `external`). The cycle's `reopen` action is declared `whileLocked: true`, the framework's one way to run an action on a locked card, so a closed Season can be reopened. `close` is refused while open tasks remain.
- **Persistence:**
  - **Phase 1 (MVP):** `createLocalStorageAdapter("season:workspace")` + `createLocalAuditStorage("season:audit")`.
  - **Phase 2 (Sync & Collaboration):** Configure `MountOptions.backend` pointing to the Season L0–L5 server ([BACKEND.md](BACKEND.md)) for real-time sync, multi-user grants, file attachments (`file` cards), and push reminders.
  - **Desktop Shell:** Electron wrapper ([DESKTOP.md](DESKTOP.md)) using a local SQLite `StorageAdapter` when no backend is configured. With a backend, ChloroFilOS's own sync engine drives L2/L3 on desktop as on the web.
