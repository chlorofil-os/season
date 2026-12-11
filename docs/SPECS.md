# Season — Product & Functional Specifications

**App Name:** Season  
**Framework:** [ChloroFilOS](https://github.com/chlorofil-os/chlorofil) (`@chlorofil-os/core`, `@chlorofil-os/react`)  
**Version:** 0.1.0 (Draft)  
**Date:** 2026-12-01  

---

## 1. Vision & Purpose

**Season** is a calm, hierarchical, card-based todo and personal/team planning application built on the **ChloroFilOS** card framework.

Instead of forcing tasks into a flat list or a rigid two-level project/task hierarchy, Season treats every unit of work—a **Season** (time-boxed cycle), a **List** (area or project), a **Task**, a **Subtask**, a **Note**, or a **Saved View**—as a **Card** in a single unified tree. Users can zoom into any card to focus on it full-stage, zoom back out along a breadcrumb, switch layouts (`list`, `board`, `calendar`, `timeline`, `table`, `grid`), and drive the entire workspace through keyboard shortcuts, a command palette, or an integrated AI assistant.

---

## 2. Target Users & Use Cases

1. **Individual Planners (Local-First):** Organize daily todos, weekly sprints, and quarterly "Seasons" in the browser with zero server setup (`localStorage` persistence + full undo/audit history).
2. **Focus-Driven Makers:** Zoom into a single complex task to break it down into subtasks, notes, and checklists without visual clutter from the rest of the workspace.
3. **Small Teams (Optional Backend):** Share a Season or List workspace, assign tasks via `workspace.people.list`, and schedule due-date reminders via `workspace.notify`.

---

## 3. Core Concepts & Domain Model

Season maps its domain onto ChloroFilOS's card tree (`01-model`) and facts/query system (`04-facts-query`):

| Domain Concept | ChloroFilOS Representation | Purpose |
| --- | --- | --- |
| **Workspace** | Root `container` card (`id: "root"`) | Top-level home holding Seasons, Lists, Inbox, Focus views, Templates, Trash and, with a backend, the Me account card. |
| **Season (Cycle)** | Custom card type `season-cycle` | A time-boxed planning horizon (e.g., *Winter 2026*, *Q1 Launch*) with start/end dates, theme/goal, and completion rollups. Can be closed/locked (`locked(data)` when `phase` is `completed`) and holds its own archive bin (`archive: true`) for archiving its child cards. |
| **List / Project** | Custom card type `season-list` | A themed collection of tasks (e.g., *Inbox*, *Home*, *Work*) with automatic progress rollups (`doneCount / totalCount`). |
| **Task** | Custom card type `season-task` | An actionable item with status, priority, due date, scheduled date, effort, tags, and markdown notes (`description`). Can contain child subtasks, notes, files, or links. |
| **Checklist Item** | Custom leaf card type `season-checkitem` (`leaf: true`) | Lightweight inline checklist item inside a Task; no children, renders inline in parent views. |
| **Focus / Today Dashboard** | Custom card type `season-focus` (`readScope: "parent"`) holding four `season-focus-section` cards | Live dashboard whose sections show Overdue, Today, Upcoming, and High-Priority tasks across the workspace using `ctx.query` + `ctx.watch`. |
| **Me (account)** | Custom card type `season-me` (`singleton`, no children, no data) | Backend only. Shows the signed-in user's name and email and carries **Sign out** in its toolbar; each member sees themselves. |
| **Tool permissions** (prototype) | Custom card type `season-permissions` | Matrix of every tool × agent caller (`external`, `assistant`, `iframe`, `card`): offered or not, runs or asks, and stored approvals with grant / revoke (LLD §7.8). Prototype of a ChloroFilOS feature. |
| **Saved Views** | Built-in `query` card | User-saved filtered views (e.g., *"Blocked Tasks"*, *"Due This Week"*) rendered as list, board, calendar, or table. |
| **Notes / Links / Files** | Built-in `note`, `link`, `file` types | Rich context: notes and links attach to tasks, lists, or seasons; files attach to tasks and lists. |
| **Trash & Archives** | Built-in `trash` + `season-cycle` (`archive: true`) | Safe deletion with restore, and a per-season archive bin for its child cards. |
| **AI Assistant** | Built-in `assistant` card | Natural-language task triage, breakdown, rescheduling, and status summaries via the command registry. |

---

## 4. Functional Requirements

### 4.1 Task Management (`season-task`)

- **FR-1.1 Create & Quick-Add:** Users can create tasks inside any List, Season, or parent Task via the `+` button, `addChild`, or command palette (`workspace.card.create`). **Quick-add:** `Alt+N` anywhere (outside a text field) creates a task in the List, Season or Task on stage, or in the Inbox when the card on stage holds no tasks or is locked, then opens it with its title ready to type. The palette entry *Quick-add task* does the same without opening it.
- **FR-1.2 Task Properties:**
  - `title` (card meta title)
  - `status`: `"todo" | "in_progress" | "blocked" | "done" | "cancelled"` (default: `"todo"`)
  - `priority`: `1` (Urgent), `2` (High), `3` (Medium), `4` (Low) (default: `3`)
  - `dueAt`: Optional instant (RFC 3339 date-time with offset). A due *day* picked in the UI is stored as the user's local 23:59:59.999 on that day, with the local offset (so the stored value's date is the day picked).
  - `scheduledAt`: Optional instant (RFC 3339 date-time with offset; when the user plans to work on it). A picked day is stored as local 00:00:00.000, converted to an instant.
  - `effort`: Optional non-negative number (minutes or points)
  - `tags`: Array of non-empty lowercase tag strings (normalized on write)
  - `assigneeIds`: Array of user/principal IDs (populated via `workspace.people.list` when a backend is connected)
  - `description`: Notes as a markdown string (the GFM subset in LLD §6.8), at most 50,000 characters. Stored exactly as typed: people edit it in the task view (Write / Preview, a formatting toolbar, saved as they type once typing pauses for 1.5 s with a "Saving…" / "Saved" line and a word and character count, ticking a `- [ ]` box in Preview rewrites that line, undoable), search, the assistant and MCP clients read the same text through `describe()` (LLD §3.2), and the assistant and MCP clients write it with `setDescription` / `setChecked`. A locked or read-only task shows the rendered notes only.
  - `completedAt`: Optional instant (RFC 3339 date-time) set when transitioning to `"done"`
- **FR-1.3 Task Actions (Command Registry):**
  - `complete`: Marks task `"done"`, sets `completedAt` (required argument; every caller passes the current time), records audit entry (undoable).
  - `reopen`: Reverts `"done"` / `"cancelled"` back to `"todo"`, clears `completedAt`.
  - `setStatus`: Transitions task to any valid status.
  - `setPriority`: Updates priority (`1`–`4`).
  - `reschedule`: Sets `dueAt` and/or `scheduledAt` (date-times with offset; clearing is `clearDates`, which confirms for the assistant and other agents). An app-level reminder-sync effect updates or cancels the scheduled reminder (`workspace.notify` / `workspace.notify.cancel`) when `dueAt` changes or is cleared, or when the task is completed, cancelled or deleted. This holds whichever entry point made the change (full view, thumbnail, batch, palette, assistant, sync). There is no separate reminder toggle: a reminder exists exactly when the task is active and has a future `dueAt` (in a shared workspace, only when it also has an assignee).
  - `assign`: Updates `assigneeIds` on the task.
  - `setTags` / `addTag`: Normalizes and updates `tags` on the task.
  - `setDescription`: Replaces the markdown notes (at most 50,000 characters). `setChecked`: ticks or clears one `- [ ]` item of the notes by its line. Both are how agents edit notes; each is one undoable step.
  - `batchComplete` / `batchSetStatus`: Multi-select batch actions in list/board/table views.
  - `batchSchedule`: Spreads the selected tasks over a date range (`from`..`to`), setting each one's `scheduledAt` and `dueAt`.
- **FR-1.4 Overdue Detection (`wakeAt` / `onWake`):**
  - Tasks with a `dueAt` in the future and `status` not in `["done", "cancelled"]` set `Summary.wakeAt = dueAt`.
  - When `env.now >= dueAt` (compared as instants, not as strings), ChloroFilOS automatically recomputes the summary so `facts["season.overdue"]` flips to `true` and the tile tone updates to warning/danger.

### 4.2 Lists (`season-list`) & Seasons (`season-cycle`)

- **FR-2.1 Progress Rollups:** Both `season-list` and `season-cycle` aggregate descendant `season-task` facts:
  - Total tasks, completed tasks, in-progress tasks, overdue tasks, completion percentage, and total/completed effort.
  - Summary text displays concise progress (e.g., `"8/12 done · 2 overdue"`).
- **FR-2.2 Season Lifecycle (`season-cycle`):**
  - A Season has `startDate`, `endDate` (local calendar days, unset until chosen), `goal`, and `phase` (`"planning" | "active" | "completed"`). `activate` is allowed only from `planning`.
  - Closing a Season (`close` action) sets `phase: "completed"`, which activates `locked(data)` making the Season and its subtree read-only to preserve historical integrity. `close` is refused while open tasks (todo, in progress, blocked) remain, and the refusal states how many. The caller passes that count from the Season's own rollup facts, since a card action cannot see the cards inside it, so the refusal guards every caller that reads the facts (the Season view, the assistant, MCP clients). The Season view's refusal dialog offers *Move to Inbox*, which moves them (as does *Move open tasks to Inbox* in the Season toolbar, card menu and palette); Close is then offered again.
  - Reopening a Season (`reopen` action, with confirmation, allowed only from `completed`) unlocks it. With a backend, only editors and owners can reopen (viewers are read-only); locally there is one user.
- **FR-2.3 Multiple Layouts:**
  - Lists and Seasons support ChloroFilOS's built-in layouts:
    - **List** (default for Lists): Compact rows. A task's row shows its title, a priority badge while the task is open (`P1` in the danger tone, `P2` in the warning tone; none for P3 and P4), and the line `<status or Overdue> · Due 16 Jun · n/m subtasks` (the due day only while the task is open, with the year when it is not the current year; the subtask count only when it has subtasks). The task is ticked from its row menu: **Mark done** on an open task, **Reopen** on a done or cancelled one (also in the command palette). A status checkbox on the row itself is pending a ChloroFilOS API: a ChloroFilOS list row draws a type's own view only for `leaf` types, and a task has children.
    - **Board** (Kanban): Columns grouped by `season.statusLabel` (`To do`, `In progress`, `Blocked`, `Done`, `Cancelled`). Dragging a card to another column changes its status; the Done column accepts no drops (completion goes through the checkbox or *Complete*, which record `completedAt`).
    - **Calendar**: Tasks plotted by `season.dueAt`. ChloroFilOS's calendar takes a single date field, so scheduled dates (`season.scheduledAt`) show in Focus, the timeline and the task views, not on the calendar.
    - **Timeline**: One bar per task from its scheduled date to its due date (`season.startAt` → `season.dueAt`). A task with only one of the two dates shows as a one-day bar; tasks with neither are counted as *without a date*.
    - **Table**: Sortable columns (`Title`, `Status`, `Priority`, `Due`, `Effort`). Status, Priority and Due show readable values (`In progress`, `P2 — High`, the due day), not stored ones.
    - **Grid / Tiles**: Visual overview of child cards with progress bars.

### 4.3 Focus & Smart Views (`season-focus`)

- **FR-3.1 Today & Upcoming:** A `season-focus` card placed at the root (top level only, never inside a Season) holds one section card per group. Each section queries all `season-task` cards in the root, or in the folder Focus sits in. The groups are:
  - **Overdue** (`season.overdue == true`)
  - **Today** (`scheduledAt` or `dueAt` is today)
  - **Next 7 Days**
  - **High Priority / Urgent** (`priority <= 2`)
- **FR-3.1a Sections are cards:** Each section is a `season-focus-section` child card that holds its kind (Overdue, Today, Upcoming or High Priority), *Show completed today* for Today, and the days ahead (1–90) for Upcoming. Its tile shows the count and as many task titles as fit, plus "+N more". Its full view lists every task and lets the user change what the section shows. A Focus with no sections shows "Focus has no sections." and an *Add the default sections* button.
- **FR-3.2 Live Updates:** Uses `ctx.watch` so completing or rescheduling a task immediately updates Focus counters and lists.
- **FR-3.3 Click-to-Zoom:** Clicking any task in Focus navigates directly to that task (`ctx.navigate(cardId)`).

### 4.4 Seeded Starter Workspace

On first boot (empty storage), Season seeds a clean, immediately usable workspace. A local workspace is seeded once: if the user later deletes every card, the next boot does not re-seed it. A backend workspace, which the server provisions empty, is seeded when its root has no cards. A backend workspace also gets a **Me** card: it is seeded with the workspace, and added at the next boot to a workspace that has none (a Me card in the Trash counts as present, so one the user deleted stays deleted until the Trash is emptied). Local and desktop workspaces never have one.

The workspace root is renamed from the framework default ("ChloroFilOS Workspace") to **Season**, so the sidebar and breadcrumb show the app's name. Its top-level cards are:

1. **Focus** (`season-focus`) — Dashboard with four sections (Overdue, Today, Next 7 Days, High Priority; `season-focus-section` children)
2. **Inbox** (`season-list`, marked `inbox: true`; ChloroFilOS generates card ids, so it is found by that flag) — Quick capture list with 2–3 onboarding tasks (fallback to the first `season-list`, then `root`, if deleted)
3. **Current Season** (`season-cycle`) — Active cycle with sample Lists (*Personal*, *Work*) and sample Tasks
4. **High Priority** (`query` saved view: open tasks of priority 1 or 2)
5. **Completed** (`query` saved view: done tasks, newest first). Both saved views sit directly under the root: a saved view reads inside its parent, so only there does it see every task.
6. **Templates** (`templates` card with a *Weekly Review* and *Feature Task* template)
7. **Assistant** (`assistant` card for natural-language planning)
8. **Trash** (`trash` card)
9. **Me** (`season-me`, backend workspaces only) — the signed-in account: name, email and Sign out

### 4.5 Accessibility, Keyboard & Shell

- **FR-5.1 Keyboard-First:** Inherits ChloroFilOS's `Ctrl/Cmd+K` quick switcher, `Ctrl/Cmd+Z` undo, arrow navigation, and card menu (`Shift+F10`). `?` (outside a text field), `Ctrl/Cmd+/` and the palette's *Keyboard shortcuts* open ChloroFilOS's Keyboard shortcuts card, worded in Season's terms (LLD §7.8); Season's own keys (`Alt+N`, the notes keys) are not listed there yet (needs a ChloroFilOS API).
- **FR-5.2 Theming:** Supports Light and Dark themes via ChloroFilOS's CSS custom properties (`--chlorofil-*` + shadcn/ui tokens) with a calm, seasonal accent palette. Season defines one accent, `--season-accent` (evergreen), with a light and a dark value, and maps the shadcn `--primary` and `--ring` tokens onto it, so primary buttons, selected controls, focus rings and progress bars carry the accent in both themes. Status colours (overdue, blocked, priority) stay semantic. The theme follows ChloroFilOS's theme setting (dark by default, light, or system); token details are in [LLD.md](LLD.md) §6.5. The sign-in screen and the boot-failure panel, shown before ChloroFilOS applies the theme, use the setting this browser last cached, else the device's.
- **FR-5.3 Offline & Local-First:** Works 100% offline in the browser with `localStorage` by default; optional backend sync via ChloroFilOS's L0–L5 HTTP/AsyncAPI contract.

---

## 5. Non-Functional Requirements

- **NFR-1 Performance:** Summary computation (`summarize`) and query evaluation must remain pure and fast (< 16ms frame budget for typical workspaces of 500–2,000 cards).
- **NFR-2 Data Integrity:** All card `data` validated by strict type guards (`isValid`) on create, `setData`, import, and sync.
- **NFR-3 Undoability & Auditability:** Every state mutation flows through ChloroFilOS's command registry (`card.season-*` and `workspace.*`).
- **NFR-4 Modularity:** Card type definitions (`defaultData`, `isValid`, `summarize`, `describe`, `actions`) are pure TypeScript with zero DOM/React dependencies, cleanly separated from React UI views.
