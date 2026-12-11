import { useEffect, useId, useRef, useState } from "react";
import { fromReact, useLayoutMount } from "@chlorofil-os/react";
import { isRefusal, type FullContext } from "@chlorofil-os/core";
import { CheckSquare, Plus, Users, X } from "lucide-react";
import { CHECKITEM_TYPE } from "../../card-types/checkitem";
import { TASK_STATUSES, type TaskPriority, type TaskStatus } from "../../card-types/shared";
import { MAX_DESCRIPTION_LENGTH, TASK_TYPE, type TaskData } from "../../card-types/task";
import { reportRefusal } from "../shared/actionResult";
import { localIsoWithOffset } from "../../localIso";
import { setTaskChecked } from "../../markdown/parse";
import { EMPTY, PRIORITY_LABELS, STATUS_LABELS, TASK_FULL_TEXT, UNKNOWN_PERSON } from "../../strings";
import { AddChildButton } from "../shared/AddChildButton";
import { EmptyHint } from "../shared/EmptyHint";
import { editLock } from "../shared/editLock";
import { DateField } from "../shared/DateField";
import { FIELD } from "../shared/fieldStyles";
import { LockedHint } from "../shared/LockedHint";
import { MarkdownEditor } from "../shared/MarkdownEditor";
import { BAD_INPUT, useDraft } from "../shared/useDraft";
import { parseTagInput } from "./tagInput";

interface PersonOption {
  readonly id: string;
  readonly name: string;
}

function isoToLocalDateInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const y = String(d.getFullYear()).padStart(4, "0");
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function localDateInputToIso(value: string, endOfDay: boolean): string | null {
  if (!value) return null;
  const parts = value.split("-").map(Number);
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (!y || !m || !d) return null;
  const dt = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999)
    : new Date(y, m - 1, d, 0, 0, 0, 0);
  return localIsoWithOffset(dt);
}

function TaskFull({ ctx }: { readonly ctx: FullContext<TaskData> }) {
  const { data } = ctx;
  const { locked, readOnly, disabled, hint } = editLock(ctx);
  const notesLabelId = useId();
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagsLabelId = useId();
  const [people, setPeople] = useState<readonly PersonOption[]>([]);
  // useLayoutMount keeps the children's list mounted across ctx updates (see ListFull).
  const childrenRef = useLayoutMount(ctx, { source: "children", layout: "list" });

  useEffect(() => {
    let active = true;
    void ctx
      .call("workspace.people.list", {})
      .then((res) => {
        if (!active || isRefusal(res) || !res || typeof res !== "object") return;
        // workspace.people.list resolves to { items: [{ id, name }] } (notifyTools in the framework).
        const raw = (res as { readonly items?: unknown }).items;
        if (!Array.isArray(raw)) return;
        const parsed: PersonOption[] = [];
        for (const p of raw) {
          if (p && typeof p === "object" && typeof (p as { id?: unknown }).id === "string") {
            const id = (p as { id: string }).id;
            const name =
              typeof (p as { name?: unknown }).name === "string"
                ? (p as { name: string }).name
                : id;
            parsed.push({ id, name });
          }
        }
        setPeople(parsed);
      })
      .catch(() => {
        // Local-only mode: workspace.people.list is not registered
      });
    return () => {
      active = false;
    };
  }, [ctx]);


  const handleStatusChange = (status: TaskStatus) => {
    reportRefusal(ctx, ctx.callAction("setStatus", {
      status,
      ...(status === "done" ? { completedAt: new Date().toISOString() } : {}),
    }));
  };

  const handlePriorityChange = (priority: TaskPriority) => {
    reportRefusal(ctx, ctx.callAction("setPriority", { priority }));
  };

  // Date pickers hand over a complete local day (DateField); null is a deliberate clear.
  const handleDueSave = (day: string | null) => {
    const dueAt = localDateInputToIso(day ?? "", true);
    reportRefusal(ctx, dueAt === null ? ctx.callAction("clearDates", { fields: ["dueAt"] }) : ctx.callAction("reschedule", { dueAt }));
  };

  const handleScheduledSave = (day: string | null) => {
    const scheduledAt = localDateInputToIso(day ?? "", false);
    reportRefusal(
      ctx,
      scheduledAt === null ? ctx.callAction("clearDates", { fields: ["scheduledAt"] }) : ctx.callAction("reschedule", { scheduledAt }),
    );
  };

  // Effort saves on blur / Enter / unmount, one write per edit; an invalid entry is dropped.
  const effort = useDraft(data.effort === null ? "" : String(data.effort), (raw) => {
    if (raw === BAD_INPUT) return;
    if (raw.trim() === "") {
      reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, effort: null })));
      return;
    }
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) {
      reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, effort: n })));
    }
  });

  // One setTags call per commit, so "a, b, c" is a single undo step.
  const tagDraft = useDraft("", (text) => {
    const added = parseTagInput(text);
    if (added.length === 0) return;
    reportRefusal(ctx, ctx.callAction("setTags", { tags: [...data.tags, ...added] }));
  });
  const tagInput = tagDraft.value;
  const commitTagInput = () => tagDraft.commit();

  const handleTagKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      commitTagInput();
    } else if (e.key === "Backspace" && tagInput === "" && data.tags.length > 0) {
      e.preventDefault();
      handleRemoveTag(data.tags[data.tags.length - 1]!);
    } else if (e.key === "Escape" && tagInput !== "") {
      e.preventDefault();
      e.stopPropagation();
      tagDraft.revert();
    }
  };

  const handleRemoveTag = (tag: string) => {
    reportRefusal(ctx, ctx.callAction("setTags", { tags: data.tags.filter((t) => t !== tag) }));
  };

  const handleToggleAssignee = (personId: string) => {
    const exists = data.assigneeIds.includes(personId);
    const next = exists
      ? data.assigneeIds.filter((id) => id !== personId)
      : [...data.assigneeIds, personId];
    reportRefusal(ctx, ctx.callAction("assign", { assigneeIds: next }));
  };

  // Notes save 1.5 s after typing stops, and on blur, Ctrl/Cmd+Enter or unmount (MarkdownEditor's
  // draft). A refused write closes the edit, so the field shows the stored text again.
  const saveNotes = (description: string) =>
    reportRefusal(ctx, ctx.setData((prev) => ({ ...prev, description }))) === true;

  // A box ticked in Preview flips that one line of the stored notes through `setChecked`: a card
  // action, so it is its own undo step even right after a notes save (setData writes coalesce).
  const toggleNotesTask = (line: number, checked: boolean) => {
    if (setTaskChecked(data.description, line, checked) === data.description) return;
    reportRefusal(ctx, ctx.callAction("setChecked", { line, checked }));
  };

  return (
    <div className="grid w-full min-w-0 items-start gap-6 p-4 sm:p-6 2xl:grid-cols-2">
      {locked && (
        <div className="2xl:col-span-2">
          <LockedHint />
        </div>
      )}
      {/* Details on the left; on a wide stage (2xl) the subtasks and checklist sit beside them. */}
      <div className="min-w-0 space-y-6">
      <div className="grid grid-cols-1 gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Status
          <select
            disabled={disabled}
            title={hint}
            value={data.status}
            onChange={(e) => handleStatusChange(e.target.value as TaskStatus)}
            className={FIELD}
          >
            {TASK_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Priority
          <select
            disabled={disabled}
            title={hint}
            value={data.priority}
            onChange={(e) => handlePriorityChange(Number(e.target.value) as TaskPriority)}
            className={FIELD}
          >
            {([1, 2, 3, 4] as const).map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABELS[p]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Due Date
          <DateField
            disabled={disabled}
            title={hint}
            value={isoToLocalDateInput(data.dueAt)}
            onSave={handleDueSave}
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Scheduled
          <DateField
            disabled={disabled}
            title={hint}
            value={isoToLocalDateInput(data.scheduledAt)}
            onSave={handleScheduledSave}
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Effort (mins / pts)
          <input
            type="number"
            min={0}
            disabled={disabled}
            title={hint}
            value={effort.value === BAD_INPUT ? "" : effort.value}
            onChange={(e) => effort.set(e.target.validity.badInput ? BAD_INPUT : e.target.value)}
            onBlur={() => effort.commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                effort.commit();
              } else if (e.key === "Escape" && effort.value !== String(data.effort ?? "")) {
                e.preventDefault();
                e.stopPropagation();
                effort.revert();
              }
            }}
            onWheel={(e) => e.currentTarget.blur()}
            placeholder={TASK_FULL_TEXT.optional}
            className={FIELD}
          />
        </label>

        {/* A div, not a label: a label would forward clicks on "Tags" to the first chip's remove button. */}
        <div className="flex flex-col gap-1 text-xs font-medium text-muted-foreground sm:col-span-2 lg:col-span-3">
          <span id={tagsLabelId}>{TASK_FULL_TEXT.tags}</span>
          {/* One field box like the inputs beside it: chips and the text input share it. */}
          <div
            title={hint}
            onMouseDown={(e) => {
              // Clicks on the box's empty space go to the text input; chips' buttons keep theirs.
              if (e.target === e.currentTarget) {
                e.preventDefault();
                tagInputRef.current?.focus();
              }
            }}
            className={`flex min-h-[34px] flex-wrap items-center gap-1 rounded border bg-background px-1.5 py-1 text-sm text-foreground focus-within:ring-1 focus-within:ring-ring ${
              locked ? "cursor-not-allowed opacity-60" : ""
            }`}
          >
            {data.tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 rounded-full bg-primary/15 py-0.5 pl-2 pr-1 text-xs font-medium text-primary"
              >
                <span className="opacity-60">#</span>
                {tag}
                {!readOnly && (
                  <button
                    type="button"
                    disabled={locked}
                    title={locked ? hint : TASK_FULL_TEXT.removeTag(tag)}
                    onClick={() => handleRemoveTag(tag)}
                    className="rounded-full p-0.5 hover:bg-primary/20 hover:text-destructive disabled:pointer-events-none disabled:opacity-50"
                    aria-label={TASK_FULL_TEXT.removeTag(tag)}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
            {!readOnly && (
              <input
                type="text"
                disabled={locked}
                value={tagInput}
                onChange={(e) => tagDraft.set(e.target.value)}
                onKeyDown={handleTagKeyDown}
                onBlur={commitTagInput}
                placeholder={data.tags.length === 0 ? TASK_FULL_TEXT.tagsPlaceholder : TASK_FULL_TEXT.tagsMorePlaceholder}
                ref={tagInputRef}
                aria-labelledby={tagsLabelId}
                className="min-w-[8rem] flex-1 bg-transparent px-1 py-0.5 text-sm outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
              />
            )}
            {readOnly && data.tags.length === 0 && (
              <span className="px-1 text-muted-foreground">{TASK_FULL_TEXT.noTags}</span>
            )}
          </div>
        </div>

        {(people.length > 0 || data.assigneeIds.length > 0) && (
          <div className="flex flex-col gap-1 text-xs font-medium text-muted-foreground sm:col-span-2 lg:col-span-4">
            <span className="inline-flex items-center gap-1">
              <Users className="h-3.5 w-3.5" />
              Assignees
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {people.map((person) => {
                const assigned = data.assigneeIds.includes(person.id);
                return (
                  <button
                    key={person.id}
                    type="button"
                    disabled={disabled}
                    title={hint}
                    onClick={() => handleToggleAssignee(person.id)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                      assigned
                        ? "border-primary bg-primary text-primary-foreground"
                        : "bg-background text-foreground hover:bg-accent"
                    }`}
                  >
                    {person.name}
                  </button>
                );
              })}
              {data.assigneeIds
                .filter((id) => !people.some((p) => p.id === id))
                .map((id) => (
                  <button
                    key={id}
                    type="button"
                    disabled={disabled}
                    title={hint ?? id}
                    onClick={() => handleToggleAssignee(id)}
                    className="rounded-full border border-primary bg-primary px-2.5 py-0.5 text-xs text-primary-foreground disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {UNKNOWN_PERSON}
                  </button>
                ))}
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <span id={notesLabelId} className="text-xs font-medium text-muted-foreground">
          {TASK_FULL_TEXT.notes}
        </span>
        <MarkdownEditor
          stored={data.description}
          onSave={saveNotes}
          onToggleTask={toggleNotesTask}
          disabled={disabled}
          hint={hint}
          labelId={notesLabelId}
          placeholder={TASK_FULL_TEXT.notesPlaceholder}
          maxLength={MAX_DESCRIPTION_LENGTH}
        />
      </div>
      </div>

      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{TASK_FULL_TEXT.children}</h2>
          {!readOnly && (
            <div className="flex flex-wrap items-center gap-2">
              <AddChildButton
                ctx={ctx}
                type={CHECKITEM_TYPE}
                label="Add Checklist Item"
                inputLabel="New checklist item title"
                icon={<CheckSquare className="h-3.5 w-3.5" />}
                disabled={locked}
                title={hint}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded border px-2.5 py-1 text-xs hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
              />
              <AddChildButton
                ctx={ctx}
                type={TASK_TYPE}
                label="Add Subtask"
                inputLabel="New subtask title"
                icon={<Plus className="h-3.5 w-3.5" />}
                disabled={locked}
                title={hint}
                className="inline-flex items-center gap-1 whitespace-nowrap rounded border px-2.5 py-1 text-xs hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
              />
            </div>
          )}
        </div>
        {ctx.meta.childCount === 0 && (
          <EmptyHint text={EMPTY.task} next={EMPTY.taskNext} showNext={!locked && !readOnly} />
        )}
        <div ref={childrenRef} className="min-h-[40px]" />
      </div>
    </div>
  );
}

export default fromReact(TaskFull);
