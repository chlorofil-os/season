/**
 * Season's user-visible copy, in one place (LLD §6.6, §7.2).
 *
 * - `SHELL_STRINGS` overrides ChloroFilOS shell wording through the public `MountOptions.strings`
 *   (`Partial<ShellStrings>`), passed by `src/config.ts`. The shell merges it over its defaults
 *   shallowly (`{ ...defaults, ...strings }`), so every key left out keeps the framework text, and
 *   a nested map given here (`layoutSourceGroups`) replaces the default map whole: give every key.
 *   `typeNames` is a partial map by design. Each key is global to the mount: it applies to every
 *   card that shows that text, not to one card type.
 * - `EMPTY` is the copy Season's own views render (Focus sections, lists, Seasons, tasks).
 *
 * Copy rules: one short line, optionally a second with the next step; sentence case; no
 * exclamation marks or emoji; Season's nouns (Season, list, task, checklist, Inbox, Focus). Where
 * the framework says "card" for any node of the tree, Season says "item".
 */
import type { RefusalParams } from "@chlorofil-os/core";
import type { ShellStrings } from "@chlorofil-os/react";

/** "the next 7 days" / "the next day", for the Focus horizon (`horizonDays` >= 1). */
function nextDays(days: number): string {
  return days === 1 ? "the next day" : `the next ${days} days`;
}

export const EMPTY = {
  focusOverdue: "Nothing overdue. You're on track this Season.",
  focusToday: "Nothing due or scheduled today.",
  focusUpcoming: (days: number) => `Nothing due or scheduled in ${nextDays(days)}.`,
  focusHighPriority: "No P1 or P2 tasks open.",

  inbox: "Inbox zero.",
  inboxNext: "Capture a task with Add Task.",
  list: "This list has no tasks yet.",
  listNext: "Add a task to start filling it.",
  /** List and Season thumbnails and the list / Season summary text when they hold no tasks. */
  noTasks: "No tasks yet",

  season: "This Season has no lists yet.",
  seasonNext: "Add a list to plan it.",

  task: "No subtasks or checklist items yet.",
  taskNext: "Break this task down with Add Checklist Item or Add Subtask.",
} as const;

/** Task status names as the task view's Status select shows them (stored values stay the keys). */
export const STATUS_LABELS = {
  todo: "To do",
  in_progress: "In progress",
  blocked: "Blocked",
  done: "Done",
  cancelled: "Cancelled",
} as const;

/** Task priority names, as the task view's Priority select and the Table's Priority column show them. */
export const PRIORITY_LABELS = {
  1: "P1 — Urgent",
  2: "P2 — High",
  3: "P3 — Medium",
  4: "P4 — Low",
} as const;

/** Month abbreviations for the due day in a task's row text (src/card-types/task.ts). */
export const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** A task's row text (src/card-types/task.ts): the overdue state and the due-day prefix. */
export const TASK_ROW_TEXT = {
  overdue: "Overdue",
  due: "Due",
  subtasks: (done: number, total: number) => `${done}/${total} subtasks`,
} as const;

/** A task's card-menu entries (src/appCommands.ts `taskCommands`). */
export const TASK_COMMAND_TEXT = {
  complete: "Mark done",
  reopen: "Reopen",
} as const;

/** The task view's labels (src/views/task/TaskFull.tsx). */
export const TASK_FULL_TEXT = {
  notes: "Notes",
  notesPlaceholder: "Add details, links, or context…",
  tags: "Tags",
  noTags: "No tags",
  tagsPlaceholder: "Add tags, separated by commas",
  tagsMorePlaceholder: "Add tag…",
  removeTag: (tag: string) => `Remove tag ${tag}`,
  optional: "Optional",
  children: "Subtasks & Checklist",
} as const;

/** Format a count for copy ("50,000"); fixed locale so the text is the same on every device. */
const count = (n: number) => n.toLocaleString("en-US");

/** The markdown notes editor (src/views/shared/MarkdownEditor.tsx, LLD §6.8). */
export const NOTES_EDITOR_TEXT = {
  tabs: "Notes mode",
  write: "Write",
  preview: "Preview",
  toolbar: "Formatting",
  bold: "Bold",
  italic: "Italic",
  heading: "Heading",
  bullet: "Bulleted list",
  numbered: "Numbered list",
  checklist: "Checklist",
  link: "Link",
  code: "Code",
  quote: "Quote",
  /** Tooltip suffix naming a key: "Bold (Ctrl+B)", "⌘B" on Apple devices. */
  withKey: (name: string, key: string, apple: boolean) => `${name} (${apple ? "⌘" : "Ctrl+"}${key})`,
  boldPlaceholder: "bold text",
  italicPlaceholder: "italic text",
  codePlaceholder: "code",
  linkLabelPlaceholder: "link text",
  linkUrlPlaceholder: "https://",
  emptyPreview: "Nothing to preview yet.",
  noNotes: "No notes.",
  nearLimit: (used: number, max: number) => `${count(used)} of ${count(max)} characters`,
  atLimit: (max: number) => `Notes are at the ${count(max)}-character limit.`,
  hint: "Markdown supported. Saves as you type.",
  /** The save indicator: an edit waiting to be saved, then saved. */
  saving: "Saving…",
  saved: "Saved",
  words: (n: number) => `${count(n)} ${n === 1 ? "word" : "words"}`,
  counts: (words: number, chars: number) =>
    `${count(words)} ${words === 1 ? "word" : "words"} · ${count(chars)} ${chars === 1 ? "character" : "characters"}`,
} as const;

/** The Season view's Close and Reopen dialogs (src/views/cycle/CycleFull.tsx, SPECS FR-2.2). */
export const CYCLE_CLOSE_TEXT = {
  openRemain: (n: number) => `${n} open ${n === 1 ? "task remains" : "tasks remain"}`,
  openRemainBody: "Move them to the Inbox to close this Season. Close is offered again once they have moved.",
  moveToInbox: "Move to Inbox",
  closeTitle: "Close Season?",
  closeBody: "Closing marks this Season completed and makes its subtree read-only.",
  close: "Close Season",
  reopenTitle: "Reopen Season?",
  reopenBody: "This will unlock the Season and its tasks for editing.",
  reopen: "Reopen",
} as const;

/**
 * Why a Season or task action refuses (the thrown reason in src/card-types/cycle.ts and task.ts).
 * The UI shows it as a toast (`reportRefusal`), and MCP clients and the assistant get it as the
 * refusal text, so a reason that is about an argument names it (`completedAt`).
 */
export const ACTION_REFUSALS = {
  activateNotPlanning: "Only a Season in planning can be activated.",
  alreadyClosed: "This Season is already closed.",
  openTasksRemain: (n: number) =>
    `${CYCLE_CLOSE_TEXT.openRemain(n)}. Finish or move ${n === 1 ? "it" : "them"} to the Inbox first.`,
  reopenNotClosed: "Only a closed Season can be reopened.",
  taskReopenNotFinished: "Only a done or cancelled task can be reopened.",
  completedAtRequired: "Give a completion time (completedAt) to mark a task done.",
  notesTooLong: (max: number) => `Notes can be at most ${count(max)} characters.`,
  notChecklistLine: (line: number) => `Line ${line} of the notes is not a checklist item.`,
  dateNeedsOffset: (field: string, value: string) =>
    `${field} must be a date-time with a UTC offset, like 2026-12-06T09:00:00+05:30 (got "${value}").`,
  startAfterDue: "scheduledAt must not be after dueAt.",
  noDateGiven: "Give scheduledAt, dueAt or both; to remove a date use clearDates.",
  rangeBackwards: "The range ends before it starts: give `to` on or after `from`.",
  nothingToSchedule: "Select at least one task to schedule.",
} as const;

/**
 * Framework refusals Season words itself, by refusal code (`ShellStrings.refusals`): the shell
 * uses them for its own toasts and `reportRefusal` for Season's views. A card type's own text and
 * every code left out keep their reason. In Season only a closed Season locks, so `locked` names it.
 */
export const REFUSALS = {
  locked: () => "This item is in a closed Season. Reopen the Season to change it.",
  readOnly: () => "You can only view this item.",
  alreadyInTrash: () => "This item is in the trash. Restore it to change it.",
  alreadyArchived: () => "This item is archived. Restore it to change it.",
} as const satisfies Readonly<Record<string, (params: RefusalParams) => string>>;

/**
 * What went wrong talking to the Season server, by kind (src/errors.ts `friendlyError`). Each is
 * the cause and the next step; a caller puts what failed in front ("Could not sign out. …").
 */
export const ERRORS = {
  offline: "Season cannot reach its server. Check your connection and try again.",
  unauthorized: "Your session has ended. Reload to sign in again.",
  forbidden: "Your account does not have access to this.",
  notFound: "Season could not find that on its server. Reload and try again.",
  server: "The Season server could not do that. Try again in a moment.",
  unknown: "Something went wrong. Try again.",
} as const;

/** An assignee id the workspace's people list does not name (a removed member, say). */
export const UNKNOWN_PERSON = "Unknown person";

/** Under a Focus section that lists one query page, not every match (src/views/focus/focusSections.ts). */
export const FOCUS_MORE = {
  of: (shown: number, total: number) => `Showing the first ${shown} of ${total}.`,
  unknown: (shown: number) => `Showing the first ${shown}; there are more.`,
} as const;

/** Focus sections (src/card-types/focusSection.ts, src/views/focusSection/, LLD §6.2). */
export const FOCUS_SECTION_TEXT = {
  titles: { overdue: "Overdue", today: "Today", highPriority: "High Priority" },
  upcomingTitle: (days: number) => (days === 1 ? "Tomorrow" : `Next ${days} Days`),
  /** A section row's date: due, or (Next N Days, when that put it there) scheduled. */
  due: "Due",
  scheduled: "Scheduled",
  /** The section's summary line, also its kind's name in the Kind select. */
  summaries: {
    overdue: () => "Overdue tasks",
    today: () => "Due or scheduled today",
    upcoming: (days: number) => `Due or scheduled in ${nextDays(days)}`,
    highPriority: () => "Open P1 and P2 tasks",
  },
  kind: "Shows",
  horizon: "Days ahead",
  showCompletedToday: "Show completed today",
  /** The empty Focus: no sections yet (workspaces seeded before sections were cards). */
  noSections: "Focus has no sections.",
  addDefaults: "Add the default sections",
  /** Under a section tile's titles: how many more it holds (`"12+"` when a query was cut). */
  more: (n: number | string) => `+${n} more`,
} as const;

/** The Me card (src/card-types/me.ts, src/views/me/, LLD §7.4). */
export const ME_TEXT = {
  title: "Me",
  signedInAs: "Signed in as",
  signOutHint: "To sign out, use the Sign out button (the log-out icon) in this card's toolbar.",
  local: "Not signed in",
  localBody: "This workspace is stored on this device only.",
} as const;

/** The Me card's Connected apps section (src/views/me/ConnectedApps.tsx, LLD §7.4). */
export const CONNECTED_APPS = {
  title: "Connected apps",
  intro: "Apps you allowed to use Season on your behalf, such as an AI assistant connected over MCP. They can read and change what you can.",
  loading: "Loading connected apps…",
  none: "No apps are connected.",
  failed: "Connected apps could not be loaded.",
  retry: "Try again",
  connected: (day: string) => `Connected ${day}`,
  lastUsed: (day: string) => `last used ${day}`,
  neverUsed: "not used yet",
  disconnect: "Disconnect",
  disconnectLabel: (name: string) => `Disconnect ${name}`,
  confirm: (name: string) => `Disconnect ${name}? It loses access at once and must be allowed again to reconnect.`,
  cancel: "Cancel",
  disconnected: (name: string) => `${name} is disconnected.`,
  /** `reason`: `friendlyError` of the failure (src/errors.ts). */
  disconnectFailed: (name: string, reason: string) => `${name} could not be disconnected. ${reason}`,
} as const;

/** The sign-in screen (src/signin/SignIn.tsx), shown only with a backend. */
export const SIGN_IN = {
  title: "Sign in to Season",
  signupTitle: "Create your Season account",
  name: "Name",
  email: "Email",
  password: "Password",
  submit: "Sign in",
  signupSubmit: "Create account",
  oidc: (provider: string) => `Sign in with ${provider}`,
  toSignup: "No account yet? Create one",
  toLogin: "Have an account? Sign in",
} as const;

/** The panel shown when Season cannot start (src/signin/BootFailed.tsx, LLD §7). */
export const BOOT = {
  title: "Season could not start",
  /** The desktop app's message; the web app's is `friendlyError` of the failure. */
  desktopFailed: "Season could not open its local database.",
  retry: "Reload",
} as const;

/** Sign-out in backend mode (the palette and folder-menu entry, src/signOut.ts). */
export const SIGN_OUT = {
  label: "Sign out",
  /** `reason`: `friendlyError` of the failure (src/errors.ts). */
  failed: (reason: string) => `Could not sign out. ${reason}`,
} as const;

/** Quick-add (`Alt+N` and the palette entry, src/quickAdd.ts). */
export const QUICK_ADD = {
  /** Title of a quick-added task; it opens in rename mode, so the user replaces it at once. */
  newTaskTitle: "New task",
  paletteLabel: "Quick-add task",
  refused: "Could not add a task here.",
} as const;

/**
 * Season names for every card type the user can meet (Plus menu, "Add {type}", the switcher, the
 * saved-view type picker, Settings → Type). Built-ins otherwise show their framework labels
 * ("Card", "Filtered view"); Season's own types repeat their `label` here so all names sit in one
 * place. The shell lower-cases them inside "Add {type}".
 */
export const TYPE_NAMES = {
  container: "Folder",
  query: "Saved view",
  templates: "Templates",
  trash: "Trash",
  note: "Note",
  link: "Link",
  assistant: "Assistant",
  "season-task": "Task",
  "season-checkitem": "Checklist item",
  "season-list": "List",
  "season-cycle": "Season",
  "season-focus": "Focus",
  "season-focus-section": "Focus section",
  "season-me": "Me",
  "season-permissions": "Tool permissions",
} as const satisfies Record<string, string>;

/**
 * ChloroFilOS shell wording in Season's words. Only texts a local-only Season user can reach are
 * here; neutral framework texts (history, notifications, settings lists) and texts of types or
 * options Season turns off (app, file, activity, debug, multi-workspace, share, card IDs, the
 * layout switch) keep their defaults.
 */
export const SHELL_STRINGS = {
  // Empty states (LLD §6.6).
  /** Root stage with no cards (the root is titled "Season" by the seed). */
  workspaceEmpty: "Season is empty. Add a Season or a list to start planning.",
  /** Any other empty container (a folder, Templates) and an empty tabs layout. */
  containerEmpty: "Nothing here yet. Add a task, list or saved view.",
  /** Saved view (`query` card) with no matches. */
  queryNone: "No tasks match this view.",
  /** Trash tile and full view; the full view adds the body line. */
  trashEmpty: "Trash is empty.",
  trashEmptyBody: "Deleted tasks and lists land here and stay {n} days.",
  trashEmptyBodyOne: "Deleted tasks and lists land here and stay 1 day.",
  /** Assistant card before the first message. */
  assistantEmpty:
    "Ask about your Seasons, lists and tasks, or ask for changes. Every change can be undone.",
  /** Ctrl/Cmd+K switcher: no query yet, and a title search with no match. */
  searchHint: "Type to search tasks, lists and Seasons.",
  noTitleMatches: "No tasks, lists or commands match.",

  // Type names (LLD §7.2).
  typeNames: TYPE_NAMES,

  // "Card" → "item": title bar, card menu, switcher, panel, pickers.
  /** Plus button where no single child type applies. */
  addCard: "Add item",
  /** Title bar's ⋯ button and the toolbar group around it (accessible names). */
  cardActions: "Item actions",
  cardToolbar: "Item toolbar",
  /** Title field (accessible name). */
  titleLabel: "Title",
  /** Ctrl/Cmd+K switcher. */
  jumpPlaceholder: "Jump to an item…",
  /** Switcher section and the navigation panel's tree section. */
  cardsSection: "Items",
  cardsIn: "Items in {title}",
  /** Breadcrumb (accessible name). */
  cardPath: "Path",
  /** Tile preview counts. */
  childCount: "{n} items",
  childCountOne: "1 item",
  /** Move / copy / link pickers. */
  pickerList: "Items",
  pickerFilter: "Filter items",
  linkPickerTitle: "Link to an existing item",
  linkExisting: "Link to existing item…",
  /** Selection and bulk actions. */
  bulkActions: "Selected items",
  bulkMenuOf: "Actions for {n} selected items",
  moveManyTitle: "Move {n} items to…",
  copyManyTitle: "Copy {n} items to…",
  /** Toasts. */
  movedMany: "Moved {n} items to {parent}",
  copied: "Copied {n} items",
  copiedOne: "Copied 1 item",
  trashedMany: "Moved {n} items to the trash",
  archivedMany: "Archived {n} items",

  // Delete, trash and links.
  deleteTitle: "Delete item?",
  deleteBody: "Delete '{title}' and {n} items inside it?",
  deleteBodyOne: "Delete '{title}' and 1 item inside it?",
  deletePermanentlyBody: "Delete '{title}' and {n} items inside it? This cannot be undone.",
  deletePermanentlyBodyOne: "Delete '{title}' and 1 item inside it? This cannot be undone.",
  deleteLinks: "{n} links will point to nothing.",
  deleteLinksOne: "1 link will point to nothing.",
  retentionLabel: "Keep deleted items for",
  linkLabel: "Link",
  linkNote: "This link opens the item only in a browser profile that has this Season workspace.",
  linkBrokenBody: "The item this link pointed to has been deleted.",
  inTrashBody: "The item this link points to is in the trash.",

  // Saved views (`query` cards).
  queryIn: "Items in {title}",
  queryMatches: "{n} matching items",
  queryMatchesOne: "1 matching item",
  queryTypes: "Types",

  // Container layout settings (Templates and folders).
  /** Full map: the merge is shallow. */
  layoutSourceGroups: { fact: "Facts", meta: "Item", field: "Fields" },
  layoutTabsNewTab: "New item button",

  // Settings view, errors, history, import.
  settingsChildren: "Items inside",
  settingsLinks: "Links to this item",
  unknownTypeBody:
    "Season has no item type “{type}”. Its data is kept as it is; you can still rename, move or delete it.",
  invalidDataBody:
    "This item’s data does not fit its type ({type}). It is shown below as stored; nothing has been changed.",
  resetDataTitle: "Reset this item’s data?",
  renderFailed: "This item failed to display",
  reload: "Reload",
  notFound: "Item not found",
  historySubtree: "Include the items inside",
  importBody: "Replace the current workspace ({n} items) with the imported one ({m} items)?",

  // The Keyboard shortcuts card (`?`, Ctrl/Cmd+/, the workspace menu and the palette open it;
  // LLD §7.6). `shortcutLabels` is a nested map, so every key is given.
  shortcutLabels: {
    togglePanel: "Show or hide the navigation panel",
    switcher: "Jump to an item or run a command",
    clearSelection: "Clear the selection",
    closePanel: "Close the navigation panel overlay",
    zoomOut: "Zoom out one level",
    parent: "Go to the parent item",
    previousSibling: "Previous item at this level",
    nextSibling: "Next item at this level",
    back: "Back",
    forward: "Forward",
    undo: "Undo the last change on this device",
    redo: "Redo the change you just undid",
    duplicate: "Duplicate the focused item",
    moveBefore: "Move the focused item before the previous one",
    moveAfter: "Move the focused item after the next one",
    shortcuts: "Show keyboard shortcuts",
  },
  shortcutOpenCard: "Open the focused item",
  shortcutCardMenu: "Open the item menu",
  shortcutReorderPins: "Reorder pinned items",

  // Refusals the shell toasts (also `reportRefusal`'s).
  refusals: REFUSALS,
} as const satisfies Partial<ShellStrings>;

/** The Tool permissions card (LLD §7.8): plain-language copy for people, not tool jargon. */
export const PERMISSIONS = {
  intro:
    "Choose what AI assistants and connected apps may do in this workspace. Anything that changes your work asks you first, unless you allow it here. Every change they make can be undone.",
  callers: {
    external: "Browser AI",
    assistant: "Built-in assistant",
    iframe: "Embedded apps",
    card: "Card add-ons",
  },
  callerHints: {
    external: "AI tools in your browser that use this page, such as an assistant panel or extension",
    assistant: "The assistant inside Season",
    iframe: "Apps embedded in a card",
    card: "Small helpers built into cards",
  },
  allCallers: "Everyone",
  show: "Show",
  changesOnly: "Only actions that change things",
  action: "Action",
  effect: "What it does",
  kinds: { read: "Only looks", write: "Makes changes", destructive: "Can remove or overwrite" },
  cells: {
    hidden: "Not available",
    auto: "Allowed",
    ask: "Asks you",
    askAlways: "Always asks you",
    policy: "Allowed by the app",
    session: "Allowed this session",
    always: "Always allowed",
  },
  cellHints: {
    hidden: "This helper can't use this action.",
    auto: "Runs without asking. Looking at your work, or changes this helper is trusted to make.",
    ask: "You'll be asked each time. You can allow it for now or for good.",
    askAlways: "Removes or overwrites things, so you'll always be asked first.",
    policy: "Season allows this by default.",
    session: "Allowed until you close or reload this tab.",
    always: "Allowed on this device until you change it.",
  },
  allowSession: "Allow this session",
  allowAlways: "Always allow",
  askAgain: "Ask me again",
  summary: (asked: number, total: number) =>
    asked === 0 ? `${total} actions` : `${total} actions · asks you before ${asked}`,
  loading: "Loading…",
  tile: "What assistants and apps may do",
  groups: {
    find: "Finding things",
    items: "Adding and organising items",
    trash: "Trash and archive",
    history: "History and undo",
    templates: "Templates",
    notices: "Reminders and notices",
    people: "People",
    navigation: "Moving around the workspace",
    transfer: "Import and export",
    other: "Other",
  } as Record<string, string>,
  typeGroups: {
    "season-task": "Tasks",
    "season-cycle": "Seasons",
    "season-list": "Lists",
    "season-checkitem": "Checklists",
    note: "Notes",
    link: "Links",
    app: "Embedded apps",
  } as Record<string, string>,
} as const;
