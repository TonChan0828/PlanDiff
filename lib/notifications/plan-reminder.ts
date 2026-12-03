import { createHash } from "node:crypto";
import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";
import { NOTIFICATION_MESSAGES as M } from "@/lib/notifications/messages";

export type ReminderKind = "start" | "end";
export type ReminderMode = "off" | ReminderKind | "both";

export const REMINDER_WINDOW_MS = 120_000;

export function isReminderMode(value: unknown): value is ReminderMode {
  return (
    value === "off" || value === "start" || value === "end" || value === "both"
  );
}

export function reminderKinds(mode: ReminderMode): ReminderKind[] {
  if (mode === "off") return [];
  return mode === "both" ? ["start", "end"] : [mode];
}

function localDate(date: Date, timezone: string): string {
  return format(new TZDate(date, timezone), "yyyy-MM-dd");
}

export function isReminderDue(
  scheduledAt: string,
  now: Date,
  timezone: string,
): boolean {
  const scheduled = new Date(scheduledAt);
  const age = now.getTime() - scheduled.getTime();
  return (
    age >= 0 &&
    age < REMINDER_WINDOW_MS &&
    localDate(scheduled, timezone) === localDate(now, timezone)
  );
}

export function buildPlanReminderPayload(input: {
  eventKey: string;
  targetKey: string;
  title: string;
  startAt: string;
  kind: ReminderKind;
  timezone: string;
}) {
  const date = localDate(new Date(input.startAt), input.timezone);
  const params = new URLSearchParams({
    view: "day",
    date,
    event: input.targetKey,
  });
  const eventHash = createHash("sha256")
    .update(input.eventKey)
    .digest("base64url");
  const title = Array.from(input.title.trim() || M.untitledEntry)
    .slice(0, 200)
    .join("");
  return {
    title: M.planReminderTitle,
    body: M.planReminderBody(title, input.kind),
    tag: `plan-${input.kind}-${eventHash}`,
    url: `/calendar?${params}`,
  };
}
