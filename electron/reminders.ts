/**
 * Local-only due-date reminders (DESKTOP.md §3.2): one timer per task in the main process, so the
 * OS notification fires on time even when the window is hidden. The renderer's reminder-sync
 * effect schedules and cancels them (and re-sends every reminder at each start).
 */
export interface Reminder {
  readonly cardId: string;
  readonly dueAt: string;
  readonly title: string;
}

/** Node keeps timers up to 2^31-1 ms; a later reminder re-arms. */
const MAX_TIMER_MS = 2_147_483_647;

export class Reminders {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly fire: (r: Reminder) => void;

  constructor(fire: (r: Reminder) => void) {
    this.fire = fire;
  }

  schedule(r: Reminder): void {
    this.cancel(r.cardId);
    const at = Date.parse(r.dueAt);
    if (Number.isNaN(at) || at <= Date.now()) return;
    const arm = () => {
      const wait = at - Date.now();
      if (wait <= 0) {
        this.timers.delete(r.cardId);
        this.fire(r);
        return;
      }
      this.timers.set(r.cardId, setTimeout(arm, Math.min(wait, MAX_TIMER_MS)));
    };
    arm();
  }

  cancel(cardId: string): void {
    const t = this.timers.get(cardId);
    if (t) clearTimeout(t);
    this.timers.delete(cardId);
  }

  pending(): string[] {
    return [...this.timers.keys()];
  }

  clear(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}

/** Whether `value` is a reminder the renderer may schedule. */
export function isReminder(value: unknown): value is Reminder {
  const r = value as Reminder;
  return (
    !!r &&
    typeof r.cardId === "string" &&
    r.cardId.length > 0 &&
    r.cardId.length <= 64 &&
    typeof r.dueAt === "string" &&
    !Number.isNaN(Date.parse(r.dueAt)) &&
    typeof r.title === "string" &&
    r.title.length <= 1000
  );
}
