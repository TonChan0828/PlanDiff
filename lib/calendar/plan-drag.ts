import {
  addDays,
  addMinutes,
  differenceInMilliseconds,
  format,
  isSameDay,
  parseISO,
} from "date-fns";
import { TZDate } from "@date-fns/tz";

export type PlanTimes = { startAt: string; endAt: string };
export type DragMode = "move" | "start" | "end";
export type DragSaveResult =
  | "ok"
  | "stale"
  | "paused"
  | "exception"
  | "linked"
  | "edited"
  | "invalid-time"
  | "failed";

const STEP = 15;
const STEP_MS = STEP * 60_000;

function snap(date: Date) {
  const minutes =
    date.getMinutes() +
    date.getSeconds() / 60 +
    date.getMilliseconds() / 60_000;
  const rounded = addMinutes(
    date,
    Math.round(minutes / STEP) * STEP - date.getMinutes(),
  );
  rounded.setSeconds(0, 0);
  return rounded;
}

export function changePlanTimes(
  plan: PlanTimes,
  mode: DragMode,
  days: number,
  minutes: number,
): PlanTimes {
  if (days === 0 && Math.abs(minutes) < STEP / 2) return plan;
  const start = parseISO(plan.startAt);
  const end = parseISO(plan.endAt);
  const boundary = mode === "end" ? end : start;
  const next = snap(addMinutes(addDays(boundary, days), minutes));
  if (mode === "move") {
    return {
      startAt: next.toISOString(),
      endAt: new Date(
        next.getTime() + differenceInMilliseconds(end, start),
      ).toISOString(),
    };
  }
  if (mode === "start") {
    const limit = snap(addMinutes(end, -STEP)).getTime();
    const snappedLimit =
      limit > end.getTime() - STEP_MS ? limit - STEP_MS : limit;
    return {
      ...plan,
      startAt: new Date(Math.min(next.getTime(), snappedLimit)).toISOString(),
    };
  }
  const limit = snap(addMinutes(start, STEP)).getTime();
  const snappedLimit =
    limit < start.getTime() + STEP_MS ? limit + STEP_MS : limit;
  return {
    ...plan,
    endAt: new Date(Math.max(next.getTime(), snappedLimit)).toISOString(),
  };
}

export function followingRuleTimes(times: PlanTimes, timezone: string) {
  const start = new TZDate(times.startAt, timezone);
  const end = new TZDate(times.endAt, timezone);
  return isSameDay(start, end) && end > start
    ? {
        startsOn: format(start, "yyyy-MM-dd"),
        startTime: format(start, "HH:mm"),
        endTime: format(end, "HH:mm"),
      }
    : null;
}
