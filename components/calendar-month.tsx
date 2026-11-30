"use client";

import {
  addDays,
  addMonths,
  format,
  isSameDay,
  isSameMonth,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import { useMemo } from "react";
import { CALENDAR_MESSAGES as M } from "@/lib/calendar/messages";
import { computeMonth } from "@/lib/calendar/month";
import { toDateParam } from "@/lib/calendar/view-date";
import { formatSignedDurationMinutes } from "@/lib/summary/format";
import { jaMinimal } from "@/lib/ui/ja-locale";

type Interval = { startAt: string; endAt: string };

export function CalendarMonth({
  selected,
  today,
  plans,
  actuals,
  failed,
  onSelect,
  onRetry,
}: {
  selected: Date;
  today: Date | null;
  plans: Interval[];
  actuals: Interval[];
  failed: boolean;
  onSelect: (day: Date) => void;
  onRetry: () => void;
}) {
  const activity = useMemo(
    () => computeMonth(selected, plans, actuals),
    [selected, plans, actuals],
  );
  const first = startOfMonth(selected);
  const next = addMonths(first, 1);
  const weekStart = startOfWeek(first, { weekStartsOn: 1 });

  if (failed) {
    return (
      <div className="border-line bg-surface rounded-lg border p-4">
        <p role="alert" className="text-danger text-sm">
          {M.monthError}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="border-line rounded-control mt-2 min-h-11 border px-3 text-sm"
        >
          {M.monthRetry}
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label={M.monthHeading}
      className="border-line bg-surface min-w-0 overflow-auto rounded-lg border"
      data-testid="calendar-month"
    >
      <div
        aria-hidden
        className="text-ink-muted grid grid-cols-7 py-2 text-center text-xs font-medium"
      >
        {[1, 2, 3, 4, 5, 6, 0].map((weekday) => (
          <span key={weekday}>{M.weekdayLabels[weekday]}</span>
        ))}
      </div>
      <div className="border-line bg-line grid grid-cols-7 gap-px border-t">
        {Array.from({ length: 42 }, (_, offset) => addDays(weekStart, offset))
          .filter((day) => startOfWeek(day, { weekStartsOn: 1 }) < next)
          .map((day) => {
            const key = toDateParam(day);
            if (!isSameMonth(day, first))
              return (
                <div aria-hidden key={key} className="bg-paper min-h-14" />
              );
            const item = activity.get(key);
            const plan = Boolean(item?.planMs);
            const actual = Boolean(item?.actualMs);
            const diffMinutes =
              item && plan && actual
                ? Math.round((item.actualMs - item.planMs) / 60_000)
                : null;
            const diff =
              diffMinutes === null
                ? null
                : formatSignedDurationMinutes(diffMinutes);
            const dayLabel = format(day, "M月d日(E)", { locale: jaMinimal });
            return (
              <button
                key={key}
                type="button"
                onClick={() => onSelect(day)}
                aria-current={
                  today && isSameDay(day, today) ? "date" : undefined
                }
                aria-label={M.monthDayLabel(dayLabel, plan, actual, diff)}
                className="bg-surface hover:bg-brand/10 aria-[current=date]:bg-brand/10 flex min-h-14 min-w-0 flex-col items-center gap-px px-0.5 py-1 text-xs"
              >
                <span className="font-semibold tabular-nums">
                  {day.getDate()}
                </span>
                <span aria-hidden className="flex gap-px text-[10px]">
                  {plan ? (
                    <span className="bg-plan-fill text-plan-text rounded px-0.5">
                      {M.monthPlanMark}
                    </span>
                  ) : null}
                  {actual ? (
                    <span className="bg-brand/15 text-ink rounded px-0.5">
                      {M.monthActualMark}
                    </span>
                  ) : null}
                </span>
                {diff ? (
                  <span
                    aria-hidden
                    className="text-ink-muted w-full truncate text-[10px] tabular-nums"
                    title={diff}
                  >
                    {diffMinutes! > 0 ? "+" : diffMinutes! < 0 ? "−" : ""}
                    {Math.abs(diffMinutes!)}分
                  </span>
                ) : null}
              </button>
            );
          })}
      </div>
    </section>
  );
}
