/**
 * The P1/P2 priority badge in Season's own views, styled as the shell's summary badge that
 * `season-task` publishes (src/card-types/task.ts `priorityBadge`), so a task's urgency looks the
 * same in a list row, the tree and a Focus section. P3 and P4 show nothing.
 */
export function PriorityBadge({ priority }: { readonly priority: number }) {
  if (priority !== 1 && priority !== 2) return null;
  const tone = priority === 1 ? "bg-destructive text-destructive-foreground" : "bg-chlorofil-warning text-background";
  return (
    <span
      className={`inline-flex h-4 min-w-[1rem] shrink-0 select-none items-center justify-center rounded-full px-1 text-[10px] font-semibold leading-none tabular-nums ${tone}`}
    >
      P{priority}
    </span>
  );
}
