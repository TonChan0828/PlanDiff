import { addDays, startOfDay, subDays } from "date-fns";
import { parseDateParam, toDateParam } from "@/lib/calendar/view-date";
import { isDateOnly } from "@/lib/security/input";
import type { TimeEntryItem } from "@/lib/timer/types";

export function defaultHistoryDates(now: Date) {
  return { from: toDateParam(subDays(now, 29)), to: toDateParam(now) };
}

export function historyRange(from: unknown, to: unknown, reference: Date) {
  if (!isDateOnly(from) || !isDateOnly(to) || from > to) return null;
  const first = parseDateParam(from, reference);
  const last = parseDateParam(to, reference);
  if (!first || !last) return null;
  return {
    timeMin: new Date(startOfDay(first).getTime()).toISOString(),
    timeMax: new Date(addDays(last, 1).getTime()).toISOString(),
  };
}

export function filterHistory(
  entries: TimeEntryItem[],
  keyword: string,
  task: string | null,
) {
  const query = keyword.trim().toLowerCase();
  const filtered = entries.filter(
    (entry) =>
      (task === null || entry.title === task) &&
      entry.title.toLowerCase().includes(query),
  );
  const milliseconds = filtered.reduce(
    (sum, entry) => sum + Date.parse(entry.endAt) - Date.parse(entry.startAt),
    0,
  );
  return { entries: filtered, minutes: Math.floor(milliseconds / 60_000) };
}
