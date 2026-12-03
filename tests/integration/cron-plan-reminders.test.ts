import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TZDate } from "@date-fns/tz";
import { format } from "date-fns";

const sendPush = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notifications/push", () => ({ sendPush }));

import { POST } from "@/app/api/cron/plan-reminders/route";
import {
  createAdminClient,
  createAnonClient,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from "./helpers";

const admin = createAdminClient();
const secret = "test-plan-reminder-secret";
let user: TestUser;

function cronRequest(token: string | null = secret) {
  return new Request("http://localhost/api/cron/plan-reminders", {
    method: "POST",
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

function testTimezone() {
  const hour = new Date().getUTCHours();
  return hour < 2 || hour >= 22 ? "Asia/Tokyo" : "UTC";
}

async function subscribe(timezone = testTimezone()) {
  const { data, error } = await admin
    .from("push_subscriptions")
    .insert({
      user_id: user.id,
      endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
      auth_key: "auth",
      p256dh_key: "p256dh",
      timezone,
    })
    .select("id")
    .single();
  if (error) throw error;
  return data.id as string;
}

async function addEvent(
  key: string,
  title: string,
  start: Date,
  end: Date,
  source = "app",
) {
  const { error } = await admin.from("synced_events").insert({
    user_id: user.id,
    source,
    google_event_id: key,
    title,
    start_at: start.toISOString(),
    end_at: end.toISOString(),
  });
  expect(error).toBeNull();
}

beforeEach(async () => {
  vi.stubEnv("PLAN_REMINDER_CRON_SECRET", secret);
  sendPush.mockReset().mockResolvedValue({ ok: true });
  user = await createTestUser(admin);
  const { data, error } = await user.client
    .from("profiles")
    .select("plan_reminder_mode")
    .eq("id", user.id)
    .single();
  expect(error).toBeNull();
  expect(data?.plan_reminder_mode).toBe("off");
  expect(
    (
      await user.client
        .from("profiles")
        .update({ plan_reminder_mode: "both" })
        .eq("id", user.id)
    ).error,
  ).toBeNull();
});

afterEach(async () => {
  vi.unstubAllEnvs();
  if (user) await deleteTestUser(admin, user.id);
});

describe("plan reminder cron", () => {
  it("S2: fans out to both subscriptions once, even with overlapping runs and a failed send", async () => {
    const timezone = testTimezone();
    const otherTimezone = timezone === "UTC" ? "Etc/GMT+1" : "Asia/Seoul";
    const [phone, desktop] = await Promise.all([
      subscribe(timezone),
      subscribe(otherTimezone),
    ]);
    sendPush.mockImplementation(async (subscription, payload) => ({
      ok: subscription.id !== desktop || !payload.tag.startsWith("plan-start-"),
      expired: false,
    }));
    const start = new Date(Date.now() - 15_000);
    const end = new Date(Date.now() - 5_000);
    await addEvent(`app:${crypto.randomUUID()}`, "単発予定", start, end);
    await addEvent("google-synced", "同期予定", start, end, "google");

    const responses = await Promise.all([
      POST(cronRequest()),
      POST(cronRequest()),
    ]);
    expect(responses.map(({ status }) => status)).toContain(503);
    expect((await POST(cronRequest())).status).toBe(200);
    expect(sendPush).toHaveBeenCalledTimes(8);
    for (const id of [phone, desktop]) {
      const { data, error } = await admin
        .from("plan_reminder_deliveries")
        .select("kind, outcome")
        .eq("subscription_id", id);
      expect(error).toBeNull();
      expect(data).toHaveLength(4);
      expect(
        data?.filter(({ outcome }) => outcome === "accepted"),
      ).toHaveLength(id === phone ? 4 : 2);
    }
  });

  it("S3: expands unseen recurring events and honors edits, pauses and deletion exceptions", async () => {
    const timezone = testTimezone();
    await subscribe(timezone);
    const minute = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    const date = format(new TZDate(minute, timezone), "yyyy-MM-dd");
    const start = format(new TZDate(minute, timezone), "HH:mm");
    const end = format(
      new TZDate(minute.getTime() + 30 * 60_000, timezone),
      "HH:mm",
    );
    const seed = async (title: string) => {
      const { data, error } = await admin
        .from("recurring_rules")
        .insert({
          user_id: user.id,
          title,
          start_time: start,
          end_time: end,
          timezone,
          starts_on: date,
          pattern: "daily",
        })
        .select("id")
        .single();
      if (error) throw error;
      return data.id as string;
    };
    const [unseen, movedAway, movedIntoWindow, paused, deleted] =
      await Promise.all([
        seed("画面未表示"),
        seed("未来へ移動"),
        seed("個別編集"),
        seed("休止予定"),
        seed("削除予定"),
      ]);
    const tomorrow = new Date(Date.now() + 86_400_000);
    const occurrenceKey = (id: string) => `rec:${id}:${date}`;
    await addEvent(
      occurrenceKey(movedAway),
      "未来へ移動",
      tomorrow,
      new Date(tomorrow.getTime() + 60_000),
    );
    await addEvent(
      occurrenceKey(movedIntoWindow),
      "編集後の予定名",
      new Date(Date.now() - 5000),
      tomorrow,
    );
    await addEvent(occurrenceKey(deleted), "削除予定", minute, tomorrow);
    expect(
      (
        await admin.from("recurring_rule_pauses").insert({
          rule_id: paused,
          user_id: user.id,
          starts_on: date,
        })
      ).error,
    ).toBeNull();
    expect(
      (
        await admin.from("recurring_exceptions").insert({
          rule_id: deleted,
          user_id: user.id,
          occurrence_date: date,
        })
      ).error,
    ).toBeNull();

    const response = await POST(cronRequest());
    expect(response.status).toBe(200);
    const bodies = sendPush.mock.calls.map(([, payload]) => payload.body);
    expect(bodies.sort()).toEqual([
      "『画面未表示』の開始時間です",
      "『編集後の予定名』の開始時間です",
    ]);
    const { data } = await admin
      .from("synced_events")
      .select("id")
      .eq("user_id", user.id)
      .eq("google_event_id", occurrenceKey(unseen));
    expect(data).toEqual([]);
  });

  it("S4: rejects unauthorized calls, skips unsubscribed users and removes expired subscriptions", async () => {
    expect((await POST(cronRequest(null))).status).toBe(401);
    expect((await POST(cronRequest("invalid"))).status).toBe(401);
    vi.stubEnv("PLAN_REMINDER_CRON_SECRET", "");
    expect((await POST(cronRequest())).status).toBe(401);
    vi.stubEnv("PLAN_REMINDER_CRON_SECRET", secret);
    expect(
      (await user.client.from("plan_reminder_deliveries").select()).error,
    ).not.toBeNull();
    expect(
      (await createAnonClient().from("plan_reminder_deliveries").select())
        .error,
    ).not.toBeNull();
    const start = new Date(Date.now() - 5_000);
    await addEvent(
      `app:${crypto.randomUUID()}`,
      "配信先の確認",
      start,
      new Date(Date.now() + 300_000),
    );
    expect((await POST(cronRequest())).status).toBe(200);
    expect(sendPush).not.toHaveBeenCalled();
    const expired = await subscribe();
    sendPush.mockResolvedValue({ ok: false, expired: true });
    expect((await POST(cronRequest())).status).toBe(200);
    expect(sendPush).toHaveBeenCalledTimes(1);
    expect(
      (await admin.from("push_subscriptions").select("id").eq("id", expired))
        .data,
    ).toEqual([]);
  });
});
