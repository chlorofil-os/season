import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Bold, Code, Heading, Italic, Link, List, ListOrdered, ListTodo, TextQuote } from "lucide-react";
import {
  applyEdit,
  continueList,
  insertCode,
  insertLink,
  toggleLineFormat,
  wrapInline,
  type Edit,
  type Selection,
} from "../../markdown/edit";
import { countWords } from "../../markdown/count";
import { Markdown } from "../../markdown/Markdown";
import { NOTES_EDITOR_TEXT as T } from "../../strings";
import { useDraft } from "./useDraft";

type Mode = "write" | "preview";

/** The save indicator: nothing yet, an edit waiting to be saved, or the last edit saved. */
type SaveState = "idle" | "pending" | "saved";

/** How long typing must pause before the draft is saved (ChloroFilOS merges setData writes < 1 s apart). */
export const AUTOSAVE_IDLE_MS = 1_500;

/** Whether the device is an Apple one, for the tooltip key names (as ChloroFilOS's own key map). */
function isApple(): boolean {
  if (typeof navigator === "undefined") return false;
  const hinted = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform;
  if (hinted) return /^(macos|ios)$/i.test(hinted);
  return /\b(macintosh|mac os x|iphone|ipad|ipod)\b/i.test(navigator.userAgent);
}

/** Where the "near the limit" count starts showing, as a share of `maxLength`. */
const NEAR_LIMIT = 0.9;

/**
 * Markdown notes field (LLD §6.8): Write / Preview tabs, a formatting toolbar, Ctrl/Cmd+B / I / K,
 * Enter continuing a list, Ctrl/Cmd+Enter saving. The text is a draft (`useDraft`) saved through
 * `onSave` once typing pauses for `AUTOSAVE_IDLE_MS` (the edit stays open), and on blur,
 * Ctrl/Cmd+Enter or unmount as every Season text field (LLD §6.7). `onSave` returns whether it
 * wrote; the footer says "Saving…" while an edit waits and "Saved" once written, politely announced,
 * next to the word and character count.
 *
 * It opens on Preview when there is text, on Write when there is none. A disabled field (locked or
 * read-only) shows Preview only, without tabs or toolbar, and its task boxes cannot be ticked.
 * In Preview a task box calls `onToggleTask` with the item's source line and new state.
 */
export function MarkdownEditor({
  stored,
  onSave,
  onToggleTask,
  disabled,
  hint,
  labelId,
  placeholder,
  maxLength,
}: {
  readonly stored: string;
  readonly onSave: (next: string) => boolean;
  readonly onToggleTask: (line: number, checked: boolean) => void;
  readonly disabled: boolean;
  /** Why the field is disabled (tooltip), when locked. */
  readonly hint: string | undefined;
  /** Id of the element that names the field (the "Notes" caption). */
  readonly labelId: string;
  readonly placeholder: string;
  readonly maxLength: number;
}) {
  const [saveState, setSaveState] = useState<SaveState>("idle");
  // A refused save closes the edit (as commit does), so an autosave refusal does not leave unstored
  // text on screen to be refused again on blur.
  const draft = useDraft(stored, (next) => {
    const wrote = onSave(next);
    setSaveState(wrote ? "saved" : "idle");
    if (!wrote) draft.revert();
  });
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [mode, setMode] = useState<Mode>(() => (stored.trim() === "" ? "write" : "preview"));
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<Selection | null>(null);
  const focusWrite = useRef(false);
  const writeTabId = useId();
  const previewTabId = useId();
  const panelId = useId();
  const [apple] = useState(isApple);
  const words = useMemo(() => countWords(draft.value), [draft.value]);

  useEffect(() => () => clearTimeout(idleTimer.current), []);

  useLayoutEffect(() => {
    const sel = pendingSelection.current;
    const el = areaRef.current;
    if (focusWrite.current && el) {
      focusWrite.current = false;
      el.focus();
    }
    if (sel && el) {
      pendingSelection.current = null;
      el.setSelectionRange(sel.start, sel.end);
    }
  });

  if (disabled) {
    return (
      <div role="group" aria-labelledby={labelId} title={hint} className="rounded-lg border bg-card p-3">
        {stored.trim() === "" ? (
          <p className="text-sm text-muted-foreground">{T.noNotes}</p>
        ) : (
          <Markdown source={stored} disabledHint={hint} />
        )}
      </div>
    );
  }

  /** An edit was typed: it waits (Saving…) and is saved once typing pauses for AUTOSAVE_IDLE_MS. */
  const edited = (next: string) => {
    draft.set(next);
    setSaveState("pending");
    clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      if (!draft.flush()) setSaveState((state) => (state === "pending" ? "saved" : state));
    }, AUTOSAVE_IDLE_MS);
  };

  /** Saves and closes the edit now (blur, Ctrl/Cmd+Enter, Preview). */
  const commit = () => {
    clearTimeout(idleTimer.current);
    draft.commit();
    setSaveState((state) => (state === "pending" ? "saved" : state));
  };

  /** Applies `edit` as one native edit, so the textarea's own undo can take it back. */
  const apply = (makeEdit: (text: string, sel: Selection) => Edit | null) => {
    const el = areaRef.current;
    if (!el) return false;
    const before = el.value;
    const edit = makeEdit(before, { start: el.selectionStart, end: el.selectionEnd });
    if (!edit) return false;
    el.focus();
    el.setSelectionRange(edit.from, edit.to);
    let native = false;
    if (edit.from !== edit.to || edit.insert !== "") {
      try {
        native =
          edit.insert === ""
            ? document.execCommand("delete")
            : document.execCommand("insertText", false, edit.insert);
      } catch {
        native = false;
      }
    } else native = true;
    if (native) {
      el.setSelectionRange(edit.select.start, edit.select.end);
    } else {
      pendingSelection.current = edit.select;
      edited(applyEdit(before, edit));
    }
    return true;
  };

  const bold = () => apply((t, s) => wrapInline(t, s, "**", T.boldPlaceholder));
  const italic = () => apply((t, s) => wrapInline(t, s, "*", T.italicPlaceholder));
  const link = () => apply((t, s) => insertLink(t, s, T.linkLabelPlaceholder, T.linkUrlPlaceholder));

  const tools: readonly { name: string; key?: string; icon: ReactNode; run: () => void }[] = [
    { name: T.bold, key: "B", icon: <Bold />, run: bold },
    { name: T.italic, key: "I", icon: <Italic />, run: italic },
    { name: T.heading, icon: <Heading />, run: () => apply((t, s) => toggleLineFormat(t, s, "heading")) },
    { name: T.bullet, icon: <List />, run: () => apply((t, s) => toggleLineFormat(t, s, "bullet")) },
    { name: T.numbered, icon: <ListOrdered />, run: () => apply((t, s) => toggleLineFormat(t, s, "numbered")) },
    { name: T.checklist, icon: <ListTodo />, run: () => apply((t, s) => toggleLineFormat(t, s, "task")) },
    { name: T.link, key: "K", icon: <Link />, run: link },
    { name: T.code, icon: <Code />, run: () => apply((t, s) => insertCode(t, s, T.codePlaceholder)) },
    { name: T.quote, icon: <TextQuote />, run: () => apply((t, s) => toggleLineFormat(t, s, "quote")) },
  ];

  const SHORTCUTS: Readonly<Record<string, (() => boolean) | undefined>> = { b: bold, i: italic, k: link };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "Enter") {
      e.preventDefault();
      commit();
      return;
    }
    if (mod && !e.altKey && !e.shiftKey) {
      // preventDefault also keeps Ctrl/Cmd+K from opening the shell's switcher.
      const run = SHORTCUTS[e.key.toLowerCase()];
      if (run) {
        e.preventDefault();
        run();
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.altKey && !e.nativeEvent.isComposing) {
      if (apply(continueList)) e.preventDefault();
    }
  };

  const showPreview = () => {
    commit();
    setMode("preview");
  };

  const length = draft.value.length;
  const near = length >= maxLength * NEAR_LIMIT;
  const tab = (value: Mode, id: string, label: string, onSelect: () => void) => (
    <button
      type="button"
      role="tab"
      id={id}
      aria-selected={mode === value}
      aria-controls={panelId}
      tabIndex={mode === value ? 0 : -1}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          if (mode === "write") showPreview();
          else setMode("write");
          document.getElementById(mode === "write" ? previewTabId : writeTabId)?.focus();
        }
      }}
      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
        mode === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div role="group" aria-labelledby={labelId} className="rounded-lg border bg-card focus-within:ring-1 focus-within:ring-ring">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-2 py-1.5">
        <div role="tablist" aria-label={T.tabs} className="flex items-center gap-0.5 rounded-md bg-muted p-0.5">
          {tab("write", writeTabId, T.write, () => {
            focusWrite.current = mode !== "write";
            setMode("write");
          })}
          {tab("preview", previewTabId, T.preview, showPreview)}
        </div>
        {mode === "write" && (
          <div role="toolbar" aria-label={T.toolbar} className="flex flex-wrap items-center gap-0.5">
            {tools.map((tool) => (
              <button
                key={tool.name}
                type="button"
                aria-label={tool.name}
                title={tool.key ? T.withKey(tool.name, tool.key, apple) : tool.name}
                // Keep the textarea's focus and selection: a blur would save the draft on every click.
                onMouseDown={(e) => e.preventDefault()}
                onClick={tool.run}
                className="inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring [&>svg]:h-4 [&>svg]:w-4"
              >
                {tool.icon}
              </button>
            ))}
          </div>
        )}
      </div>

      <div role="tabpanel" id={panelId} aria-labelledby={mode === "write" ? writeTabId : previewTabId}>
      {mode === "write" ? (
        <textarea
          ref={areaRef}
          aria-labelledby={labelId}
          value={draft.value}
          onChange={(e) => edited(e.target.value)}
          onBlur={commit}
          onKeyDown={onKeyDown}
          maxLength={maxLength}
          rows={8}
          placeholder={placeholder}
          className="block min-h-[10rem] w-full resize-y rounded-b-lg bg-transparent p-3 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
      ) : (
        <div className="min-h-[5rem] p-3">
          {draft.value.trim() === "" ? (
            <p className="text-sm text-muted-foreground">{T.emptyPreview}</p>
          ) : (
            <Markdown source={draft.value} onToggleTask={onToggleTask} />
          )}
        </div>
      )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t px-3 py-1.5 text-xs text-muted-foreground">
        <span>{mode === "write" ? T.hint : ""}</span>
        <span className="flex flex-wrap items-center gap-x-3">
          <span role="status" aria-live="polite" data-notes-save={saveState}>
            {saveState === "pending" ? T.saving : saveState === "saved" ? T.saved : ""}
          </span>
          {length >= maxLength ? (
            <span aria-live="polite" className="font-medium text-destructive">
              {T.atLimit(maxLength)}
            </span>
          ) : near ? (
            <span aria-live="polite">
              {T.words(words)} · {T.nearLimit(length, maxLength)}
            </span>
          ) : (
            length > 0 && <span data-notes-count="">{T.counts(words, length)}</span>
          )}
        </span>
      </div>
    </div>
  );
}
