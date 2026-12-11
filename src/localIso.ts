/**
 * `date` as an ISO date-time with the local UTC offset (`2026-12-05T23:59:59.999-08:00`): the same
 * instant as `toISOString()`, but its first ten characters are the user's local day. Stored task dates
 * use it so `season.dueDay` (the Table's Due column, LLD §6.2) can read the day without a timezone.
 */
export function localIsoWithOffset(date: Date): string {
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? "+" : "-";
  const abs = Math.abs(offset);
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}
