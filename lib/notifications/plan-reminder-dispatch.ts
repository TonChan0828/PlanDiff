import "server-only";

import { previewRecurringEvents } from "@/lib/calendar/recurring";
import {
  buildPlanReminderPayload,
  isReminderDue,
  isReminderMode,
  REMINDER_WINDOW_MS,
  reminderKinds,
  type ReminderKind,
} from "@/lib/notifications/plan-reminder";
import { sendPush } from "@/lib/notifications/push";
import { resolveTimezone } from "@/lib/notifications/stale-timer";
import {
  deletePushSubscriptionById,
  listPushSubscriptions,
  type PushSubscriptionRecord,
} from "@/lib/notifications/store";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllPages } from "@/lib/supabase/paged-fetch";

type EventRow = {
  id?: string;
  google_event_id: string;
  title: string;
  start_at: string;
  end_at: string;
};
type Account = { user_id: string; mode: string };
type Summary = {
  accepted: number;
  failed: number;
  expired: number;
  skipped: number;
};
type Candidate = { event: EventRow; kind: ReminderKind };
type Bounds = { after: string; through: string };
type Admin = ReturnType<typeof createAdminClient>;

const timeColumn = { start: "start_at", end: "end_at" } as const;

function* batches<T>(items: T[], size: number) {
  for (let start = 0; start < items.length; start += size) {
    yield items.slice(start, start + size);
  }
}

async function listCandidates(
  db: Admin,
  userId: string,
  kinds: ReminderKind[],
  bounds: Bounds,
): Promise<Candidate[]> {
  const [saved, recurring] = await Promise.all([
    Promise.all(
      kinds.map(async (kind) => {
        const column = timeColumn[kind];
        return fetchAllPages<EventRow>(
          (from, to) =>
            db
              .from("synced_events")
              .select("id,google_event_id,title,start_at,end_at")
              .eq("user_id", userId)
              .gt(column, bounds.after)
              .lte(column, bounds.through)
              .order(column)
              .order("id")
              .range(from, to),
          "通知対象の保存済み予定を読み込めませんでした",
        );
      }),
    ),
    previewRecurringEvents(db, userId, {
      timeMin: bounds.after,
      // The recurrence helper uses an exclusive upper bound.
      timeMax: new Date(Date.parse(bounds.through) + 1).toISOString(),
    }),
  ]);

  const events = new Map(
    saved.flat().map((event) => [event.google_event_id, event]),
  );
  const missing = recurring.filter(
    (event) =>
      !events.has(event.google_event_id) &&
      kinds.some((kind) => isInWindow(event[timeColumn[kind]], bounds)),
  );
  // A saved occurrence may have been moved entirely out of the notification window.
  for (const batch of batches(missing, 100)) {
    const { data, error } = await db
      .from("synced_events")
      .select("google_event_id")
      .eq("user_id", userId)
      .in(
        "google_event_id",
        batch.map((event) => event.google_event_id),
      );
    if (error) throw new Error("個別編集した予定を確認できませんでした");
    const savedKeys = new Set(data.map((event) => event.google_event_id));
    for (const event of batch) {
      if (!savedKeys.has(event.google_event_id)) {
        events.set(event.google_event_id, event);
      }
    }
  }

  return [...events.values()].flatMap((event) =>
    kinds
      .filter((kind) => isInWindow(event[timeColumn[kind]], bounds))
      .map((kind) => ({ event, kind })),
  );
}

function isInWindow(at: string, bounds: Bounds): boolean {
  const time = Date.parse(at);
  return time > Date.parse(bounds.after) && time <= Date.parse(bounds.through);
}

async function deliver(
  db: Admin,
  userId: string,
  subscription: PushSubscriptionRecord,
  { event, kind }: Candidate,
): Promise<keyof Summary> {
  const scheduledAt = event[timeColumn[kind]];
  const timezone = resolveTimezone(subscription.timezone);
  if (!isReminderDue(scheduledAt, new Date(), timezone)) return "skipped";

  const payload = buildPlanReminderPayload({
    eventKey: event.google_event_id,
    targetKey: event.id ?? event.google_event_id,
    title: event.title,
    startAt: event.start_at,
    timezone,
    kind,
  });
  const { data: claimed, error: claimError } = await db.rpc(
    "claim_plan_reminder",
    {
      p_user_id: userId,
      p_subscription_id: subscription.id,
      p_event_key: event.google_event_id,
      p_kind: kind,
      p_scheduled_at: scheduledAt,
      p_virtual: event.id === undefined,
    },
  );
  if (claimError) throw new Error("予定通知の送信を確保できませんでした");
  if (!claimed) return "skipped";

  const ttl = Math.max(
    0,
    Math.floor(
      (Date.parse(scheduledAt) + REMINDER_WINDOW_MS - Date.now()) / 1000,
    ),
  );
  const result = await sendPush(subscription, payload, ttl);
  const outcome = result.ok
    ? "accepted"
    : result.expired
      ? "expired"
      : "failed";
  const { error } = await db
    .from("plan_reminder_deliveries")
    .update({ outcome })
    .eq("subscription_id", subscription.id)
    .eq("event_key", event.google_event_id)
    .eq("kind", kind);
  if (outcome === "expired") await deletePushSubscriptionById(subscription.id);
  if (error) throw new Error("予定通知の結果を保存できませんでした");
  return outcome;
}

async function dispatchAccount(
  db: Admin,
  account: Account,
  bounds: Bounds,
  summary: Summary,
) {
  if (!isReminderMode(account.mode)) return;
  const userId = account.user_id;
  const candidates = await listCandidates(
    db,
    userId,
    reminderKinds(account.mode),
    bounds,
  );
  if (candidates.length === 0) return;
  const subscriptions = await listPushSubscriptions(userId);
  const expired = new Set<string>();
  for (const candidate of candidates) {
    await Promise.all(
      subscriptions
        .filter(({ id }) => !expired.has(id))
        .map(async (subscription) => {
          try {
            const outcome = await deliver(db, userId, subscription, candidate);
            summary[outcome]++;
            if (outcome === "expired") expired.add(subscription.id);
          } catch {
            summary.failed++;
            console.error("notifications.plan_reminder.delivery_failed");
          }
        }),
    );
  }
}

export async function dispatchPlanReminders(now: Date): Promise<Summary> {
  const db = createAdminClient();
  const bounds = {
    after: new Date(now.getTime() - REMINDER_WINDOW_MS).toISOString(),
    through: now.toISOString(),
  };
  const accounts = await fetchAllPages<Account>(
    (from, to) =>
      db
        .rpc("list_plan_reminder_accounts", {
          p_after: bounds.after,
          p_through: bounds.through,
        })
        .order("user_id")
        .range(from, to),
    "通知対象のアカウントを読み込めませんでした",
  );
  const summary: Summary = { accepted: 0, failed: 0, expired: 0, skipped: 0 };
  for (const batch of batches(accounts, 8)) {
    await Promise.all(
      batch.map(async (account) => {
        try {
          await dispatchAccount(db, account, bounds, summary);
        } catch {
          summary.failed++;
          console.error("notifications.plan_reminder.account_failed");
        }
      }),
    );
  }
  return summary;
}
