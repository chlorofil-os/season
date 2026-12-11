# Season

A hierarchical, card-based todo and planning app built on the
[ChloroFilOS](https://github.com/chlorofil-os/chlorofil) card framework
(`@chlorofil-os/core`, `@chlorofil-os/react`).

Work is organised as cards inside cards: **Seasons** (time-boxed cycles) hold **Lists**, lists hold **Tasks**,
tasks hold subtasks and **Checklist items**. A **Focus** dashboard pulls Overdue, Today, Next 7 days and High
Priority tasks from across the workspace.

![Season workspace: Focus, Inbox, Current Season, the High Priority and Completed saved views, Templates](docs/screenshots/workspace.png)

| Focus | Inbox as a board | Task |
| --- | --- | --- |
| ![Focus dashboard with Overdue, Today, Next 7 Days and High Priority](docs/screenshots/focus.png) | ![Inbox list in board layout, one lane per status](docs/screenshots/inbox-board.png) | ![Task view with status, priority, dates, effort, tags, notes and checklist](docs/screenshots/task.png) |

## Status

**Phase 1 — local web app: done.** Runs entirely in the browser and keeps the workspace in `localStorage`.

- Card types `season-task`, `season-checkitem`, `season-list`, `season-cycle`, `season-focus`, `season-focus-section`.
- List / board / table / calendar / timeline / grid layouts, Focus views, saved queries and templates.
- Closing a Season locks everything inside it; controls are disabled and refused edits show a toast.
- Quick-add a task with `Alt+N` (into the list, Season or task on stage, else the Inbox).
- Undo for every change (Ctrl/Cmd+Z), local-timezone and DST-safe dates, reminder sync effect.
- A starter workspace is seeded on first run.

**Backend — built** (`server/`, [docs/BACKEND.md](docs/BACKEND.md)): the ChloroFilOS L0–L5 contract over PostgreSQL with
accounts (email + password, OIDC), sharing, blobs, notifications with due-date reminders, and an assistant stub. Build the
app with `VITE_SEASON_BACKEND_URL=/api` to use it; without it the app stays local-only. A **Me** card shows who is signed in and has **Sign out** in its toolbar; Sign out is also in the command palette and the root card's menu.

**Desktop — built, local-only** (`electron/`, [docs/DESKTOP.md](docs/DESKTOP.md)): Electron with the workspace in SQLite, a tray
badge, main-process due-date reminders, a global quick-add shortcut (`Ctrl/Cmd+Shift+Space`) and `season://card/<id>`
links. Not yet: desktop with the backend, local file attachments, signing and auto-update.

## Requirements

- **Node.js >= 24.18** (required by `@chlorofil-os/*`) and npm.
- For E2E tests: Playwright's Chromium (`npx playwright install --with-deps chromium`).

## Getting started

In the lab these run in a dev CT or a Gitea runner, never in WSL.

```sh
npm ci
npm run dev          # Vite dev server on http://localhost:5173
```

To reset the app to the starter workspace, clear the `season:workspace` key in the browser's `localStorage`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server with hot reload |
| `npm run build` | Type-check (`tsc`) and build to `dist/` |
| `npm run preview` | Serve the production build |
| `npm test` | Unit and integration tests (Vitest) |
| `npm run test:watch` | Vitest in watch mode |
| `npm run e2e` | Playwright E2E tests; reuses a dev server on :5173 or starts one |
| `npx playwright test -c playwright.backend.config.ts` | E2E in backend mode (own server on :4012 against `season_e2e`, Vite on :5175) |
| `npm run release` | Server release bundle (web app + backend + deploy files) → `release/`; install with `deploy/install.sh` ([deploy/README.md](deploy/README.md)) |
| `npm run desktop` / `desktop:dev` / `desktop:dist` | Run the desktop app (built / against the dev server) / build installers into `release/` |
| `npx playwright test -c playwright.desktop.config.ts` | Desktop E2E through Playwright's Electron support (`xvfb-run -a` on headless Linux) |
| `SEASON_EMAIL=… SEASON_PASSWORD=… npm run seed:perf -- --url https://host/api` | Fill a backend workspace with generated Seasons, lists, tasks, subtasks and checklist items for performance testing (`scripts/perf-seed.ts`; options and defaults at its top). Same counts, `--seed` and `--date`: a second run creates nothing new |
| `node scripts/screenshots.mjs` | Regenerate the README screenshots from a fresh workspace (dev server must be running) |

## Project layout

```
src/
  main.tsx            Registers functions and card types, mounts ChloroFilOS, starts effects
  config.ts           Season's fixed ChloroFilOS configuration (every mount option)
  strings.ts          All user-visible copy: empty states, type names, shell wording
  seed.ts             Starter workspace (root titled "Season")
  appCommands.ts      App-level commands (e.g. move open tasks to Inbox)
  quickAdd.ts         Alt+N quick-add and its palette entry
  card-types/         Pure CardTypeDefs: schemas, isValid, summarize, actions (no DOM/React)
  functions/          Pure date functions (season.today, season.daysFromNow, ...)
  effects/            Reminder sync (store subscriber + pure diff)
  views/              React views per card type (thumbnail + full) and shared view helpers
  index.css           Tailwind + Season's full theme token set (light and dark)
e2e/                  Playwright specs (e2e-backend/, e2e-desktop/: backend and desktop modes)
electron/             Desktop main process, preload, SQLite store, reminders
server/               Backend (its own package.json)
scripts/              Dev scripts (README screenshots)
docs/                 Design docs (see below); docs/screenshots/ holds the README images
```

## Configuration

Season does not rely on ChloroFilOS defaults or its base theme:

- [`src/config.ts`](src/config.ts) sets every `mountChlorofil` option explicitly (`SEASON_CONFIG`); `main.tsx`
  only passes it. LLD §7.2 explains each value.
- [`src/strings.ts`](src/strings.ts) holds all copy: Season's empty states, the type names and the shell wording.
- [`src/index.css`](src/index.css) declares the full light and dark token set, and
  [`tailwind.config.js`](tailwind.config.js) maps it to utilities (no ChloroFilOS preset or `theme.css`, LLD §6.5).

### Customizing without code

Each knob below is a value in one of those files; no view or card-type code changes.

- **Wording:** `SHELL_STRINGS` in `src/strings.ts` (any `ShellStrings` key; nested maps must be given whole).
- **Type names:** `TYPE_NAMES` (`strings.typeNames`), e.g. `container: "Folder"`.
- **Colours and radius:** the `:root` / `.dark` tokens in `src/index.css` (`--season-accent`, `--background`, `--radius`, …).
- **Shell layout:** `layout` (`default`, `userCanChange`).
- **Card chrome:** `chrome` (`numbers`, `cardIds`, `cardIdLine`, `crumbTrail`, `openGlyph`, drag opacities).
- **Tiles:** `tiles` (`column`/`row`/`gap`, `maxCols`/`maxRows`, `presets` labels and sizes, `resize`, `packing`).
- **Motion:** `motionScale` (0 turns shell motion off).
- **Date locale:** `locale` (unset: the browser's).
- **Confirmation policy:** `confirm.allow` (tools the assistant may run without asking).
- **Feature flags:** `flags` (`external.webmcp`, `iframe.appTools`, `assistant.a2ui`, `assistant.htmlApps`).
- **Built-in types:** `builtInTypes` and `SEASON_BUILT_IN_TYPES` (held at `true` until ChloroFilOS exports its dock type).
- **Bottom dock:** `dock.bottom`.

## Design docs

The docs in `docs/` are authoritative. Read them before changing behaviour, and keep them in sync with the code.

- [SPECS.md](docs/SPECS.md): product and functional requirements, domain model, seeded workspace
- [HLD.md](docs/HLD.md): architecture, card hierarchy, fact namespace, command registry, naming rules
- [LLD.md](docs/LLD.md): schemas, card-type logic, actions, date functions, views, effects, test plan
- [BACKEND.md](docs/BACKEND.md): L0–L5 backend (`server/`)
- [DESKTOP.md](docs/DESKTOP.md): Electron shell (`electron/`, local-only)

Contributor and agent rules are in [AGENTS.md](AGENTS.md) and `.agents/rules/`. The key rules:

- Card-type logic stays pure.
- Every mutation goes through the command registry.
- Views read other cards only through `season.*` facts.
- Card type keys use dashes (`season-task`): ChloroFilOS rejects dots in type keys. Fact and function names keep
  their dots (`season.status`, `season.today`).
