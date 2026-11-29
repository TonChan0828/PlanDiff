import { addDays, addMonths, startOfMonth } from "date-fns";
import { toDateParam } from "@/lib/calendar/view-date";

type Interval = { startAt: string; endAt: string };
export type MonthActivity = { planMs: number; actualMs: number };

export function monthRange(anchor: Date) {
  const first = startOfMonth(anchor);
  return {
    timeMin: new Date(first.getTime()).toISOString(),
    timeMax: new Date(addMonths(first, 1).getTime()).toISOString(),
  };
}

export function computeMonth(
  anchor: Date,
  plans: Interval[],
  actuals: Interval[],
) {
  const days = new Map<string, MonthActivity>();
  const first = startOfMonth(anchor);
  const end = addMonths(first, 1);
  const dated = (items: Interval[]) =>
    items.map((item) => ({
      start: Date.parse(item.startAt),
      end: Date.parse(item.endAt),
    }));
  const planned = dated(plans);
  const completed = dated(actuals);
  for (let day = first; day < end; day = addDays(day, 1)) {
    const dayStart = day.getTime();
    const dayEnd = addDays(day, 1).getTime();
    const durationOnDay = (items: ReturnType<typeof dated>) =>
      items.reduce(
        (sum, item) =>
          sum +
          Math.max(
            0,
            Math.min(dayEnd, item.end) - Math.max(dayStart, item.start),
          ),
        0,
      );
    const planMs = durationOnDay(planned);
    const actualMs = durationOnDay(completed);
    if (planMs || actualMs) days.set(toDateParam(day), { planMs, actualMs });
  }
  return days;
}
