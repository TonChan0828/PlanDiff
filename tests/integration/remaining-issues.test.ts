import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppEvent, updateAppEvent } from "@/lib/calendar/app-events";
import {
  createRecurringRule,
  fetchRecurringRules,
  materializeRecurringInstances,
  updateRecurringRule,
} from "@/lib/calendar/recurring";
import { saveDraggedPlan } from "@/lib/calendar/plan-drag-service";
import { fetchSyncedEventsInRange } from "@/lib/calendar/events";
import { fetchHistoryEntries, fetchRunningEntry } from "@/lib/timer/entries";
import { startTimer, stopTimer } from "@/lib/timer/service";
import {
  createAdminClient,
  createDbSql,
  createTestUser,
  deleteTestUser,
  type TestUser,
} from "./helpers";

const admin = createAdminClient();
const sql = createDbSql();
let owner: TestUser;
let stranger: TestUser;
const today = new Date().toISOString().slice(0, 10);
const tomorrowDate = new Date(`${today}T00:00:00Z`);
tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
const tomorrow = tomorrowDate.toISOString().slice(0, 10);
const yesterdayDate = new Date(`${today}T00:00:00Z`);
yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
const yesterday = yesterdayDate.toISOString().slice(0, 10);
const times = (day: string, hour = 9) => ({
  startAt: `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`,
  endAt: `${day}T${String(hour + 1).padStart(2, "0")}:00:00.000Z`,
});

const ruleInput = {
  pattern: "daily" as const,
  weekdays: null,
  startTime: "09:00",
  endTime: "10:00",
  timezone: "UTC",
  startsOn: yesterday,
  endsOn: null,
};
const range = {
  timeMin: `${yesterday}T00:00:00.000Z`,
  timeMax: `${tomorrow}T23:59:00.000Z`,
};

beforeAll(async () => {
  owner = await createTestUser(admin);
  stranger = await createTestUser(admin);
});

afterAll(async () => {
  if (owner) await deleteTestUser(admin, owner.id);
  if (stranger) await deleteTestUser(admin, stranger.id);
  await sql.end();
});

async function createRule(title: string, memo = "原文") {
  const input = { ...ruleInput, title, memo };
  expect(await createRecurringRule(owner.client, input)).toEqual({ ok: true });
  const created = (await fetchRecurringRules(owner.client)).find(
    (rule) => rule.title === title,
  )!;
  await materializeRecurringInstances(owner.client, new Date(), range);
  return { input, rule: created };
}

async function occurrence(ruleId: string, date: string) {
  return (await fetchSyncedEventsInRange(owner.client, range)).find(
    (event) => event.googleEventId === `rec:${ruleId}:${date}`,
  )!;
}

describe("残りの機能のDB結合", () => {
  it("G-95 S3: 履歴は期間・所有者・完了で絞り、1,000件を超えて取得する", async () => {
    const from = "2025-02-01T00:00:00.000Z";
    const to = "2025-03-01T00:00:00.000Z";
    await sql`insert into public.time_entries(user_id, title, start_at, end_at)
      select ${owner.id}, '検索', ${from}::timestamptz, ${from}::timestamptz + interval '1 minute'
      from generate_series(1, 1001)`;
    await sql`insert into public.time_entries(user_id, title, start_at, end_at) values
      (${owner.id}, '月末', '2025-02-28T23:59Z', '2025-03-01T00:01Z'),
      (${owner.id}, '翌月', ${to}, '2025-03-01T00:01Z'),
      (${owner.id}, '前月開始', '2025-01-31T23:59Z', ${from}),
      (${owner.id}, '実行中', ${from}, null),
      (${stranger.id}, '他人', ${from}, '2025-02-01T00:01Z')`;
    const result = await fetchHistoryEntries(owner.client, {
      timeMin: from,
      timeMax: to,
    });
    expect(result).toHaveLength(1002);
    expect(result.at(-1)?.title).toBe("月末");
    await sql`delete from public.time_entries where user_id = ${owner.id} and end_at is null`;
  });

  it("G-96 S3: 選択月の末日の予定と実績を取り出せる", async () => {
    const month = {
      timeMin: "2024-02-01T00:00:00Z",
      timeMax: "2024-03-01T00:00:00Z",
    };
    const input = {
      ...ruleInput,
      title: "月末ルール",
      startsOn: "2024-02-29",
      endsOn: "2024-02-29",
    };
    expect(await createRecurringRule(owner.client, input)).toEqual({
      ok: true,
    });
    await materializeRecurringInstances(
      owner.client,
      new Date(2024, 1, 1),
      month,
      undefined,
      { strict: true },
    );
    await sql`insert into public.time_entries(user_id,title,start_at,end_at)
      values (${owner.id}, '月末の実績', '2024-02-29T10:00Z', '2024-02-29T11:00Z')`;
    expect(
      (await fetchSyncedEventsInRange(owner.client, month)).map(
        (value) => value.title,
      ),
    ).toContain(input.title);
    expect(
      (await fetchHistoryEntries(owner.client, month)).map(
        (value) => value.title,
      ),
    ).toContain("月末の実績");
  });

  it("G-97 S2: 予定のメモを保存・消去し、他人による編集を拒否する", async () => {
    const input = {
      ...times(today),
      title: "メモのある単発予定",
      memo: " 行1\n行2 ",
    };
    expect(await createAppEvent(owner.client, input)).toEqual({ ok: true });
    const event = (await fetchSyncedEventsInRange(owner.client, range)).find(
      (entry) => entry.title === input.title,
    )!;
    expect(event.memo).toBe("行1\n行2");
    expect(
      await updateAppEvent(stranger.client, event.id, { ...input, memo: "" }),
    ).toEqual({ ok: false });
    expect(
      await updateAppEvent(owner.client, event.id, { ...input, memo: "" }),
    ).toEqual({ ok: true });
    expect(
      (await fetchSyncedEventsInRange(owner.client, range)).find(
        (entry) => entry.id === event.id,
      )?.memo,
    ).toBeUndefined();
  });

  it("G-97 S3: 回のメモ上書きは独立し、ルール更新後も過去分を保持する", async () => {
    const { rule, input } = await createRule("メモのある定期予定");
    const event = await occurrence(rule.id, today);
    expect(event.memo).toBe(input.memo);
    expect(
      await updateAppEvent(owner.client, event.id, {
        ...event,
        memo: "この回",
      }),
    ).toEqual({ ok: true });
    expect((await occurrence(rule.id, today)).memo).toBe("この回");
    const { error } = await owner.client.from("synced_events").upsert(
      {
        user_id: owner.id,
        source: "app",
        google_event_id: event.googleEventId,
        title: event.title,
        start_at: event.startAt,
        end_at: event.endAt,
        memo: input.memo,
        occurrence_edited: false,
      },
      { onConflict: "user_id,google_event_id" },
    );
    expect(error).toBeNull();
    expect((await occurrence(rule.id, today)).memo).toBe("この回");
    expect((await occurrence(rule.id, tomorrow)).memo).toBe(input.memo);
    expect(
      await updateRecurringRule(owner.client, rule.id, {
        ...input,
        memo: "新しいメモ",
      }),
    ).toEqual({ ok: true });
    await materializeRecurringInstances(
      owner.client,
      new Date(),
      range,
      undefined,
      { strict: true },
    );
    expect((await occurrence(rule.id, yesterday)).memo).toBe(input.memo);
    expect((await occurrence(rule.id, tomorrow)).memo).toBe("新しいメモ");
  });

  it("G-105 S2/S3: 表示していたタイマーだけを停止できる", async () => {
    expect(
      await startTimer(owner.client, {
        title: "旧タイマー",
        googleEventId: null,
      }),
    ).toEqual({ ok: true });
    const old = (await fetchRunningEntry(owner.client))!;
    expect(
      await startTimer(owner.client, {
        title: "新タイマー",
        googleEventId: null,
      }),
    ).toEqual({ ok: true });
    const current = (await fetchRunningEntry(owner.client))!;
    expect(await stopTimer(owner.client, old.id)).toEqual({ ok: false });
    expect(await stopTimer(stranger.client, current.id)).toEqual({ ok: false });
    expect(await stopTimer(owner.client, current.id)).toEqual({ ok: true });
    expect(await fetchRunningEntry(owner.client)).toBeNull();
  });

  it("G-106 S2: ドラッグ保存が時刻と所有者を確認し、メモを保つ", async () => {
    const event = (await fetchSyncedEventsInRange(owner.client, range)).find(
      (entry) => entry.title === "メモのある単発予定",
    )!;
    expect(
      await updateAppEvent(owner.client, event.id, { ...event, memo: "保持" }),
    ).toEqual({ ok: true });
    expect(
      await saveDraggedPlan(
        stranger.client,
        event.id,
        times(today),
        times(today, 11),
        "one",
      ),
    ).toBe("stale");
    expect(
      await saveDraggedPlan(
        owner.client,
        event.id,
        times(today),
        times(today, 11),
        "one",
      ),
    ).toBe("ok");
    expect(
      await saveDraggedPlan(
        owner.client,
        event.id,
        times(today),
        times(today, 12),
        "one",
      ),
    ).toBe("stale");
    expect(
      (await fetchSyncedEventsInRange(owner.client, range)).find(
        (entry) => entry.id === event.id,
      ),
    ).toMatchObject({ ...times(today, 11), memo: "保持" });
  });

  it("G-106 S3: 定期予定を分割し、過去の識別子・メモを持ち越す", async () => {
    const { rule } = await createRule("分割する定期予定");
    const event = await occurrence(rule.id, today);
    expect(
      await saveDraggedPlan(
        stranger.client,
        event.id,
        times(today),
        times(today, 11),
        "following",
      ),
    ).toBe("stale");
    expect(
      await saveDraggedPlan(
        owner.client,
        event.id,
        times(today),
        times(today, 11),
        "following",
      ),
    ).toBe("ok");
    await materializeRecurringInstances(owner.client, new Date(), range, [
      rule,
    ]);
    expect(await occurrence(rule.id, today)).toBeUndefined();
    await materializeRecurringInstances(
      owner.client,
      new Date(),
      range,
      undefined,
      { strict: true },
    );
    const next = (await fetchRecurringRules(owner.client)).find(
      (item) => item.title === rule.title && item.id !== rule.id,
    )!;
    expect(await occurrence(next.id, today)).toMatchObject({
      ...times(today, 11),
      memo: rule.memo,
    });
    expect(await occurrence(rule.id, yesterday)).toMatchObject(
      times(yesterday),
    );
  });

  it("G-106 S3: 1回だけの編集は識別子を保ち、以降の分割を拒否する", async () => {
    const { rule } = await createRule("個別編集を保護する定期予定");
    const future = await occurrence(rule.id, tomorrow);
    expect(
      await saveDraggedPlan(
        owner.client,
        future.id,
        times(tomorrow),
        times(tomorrow, 11),
        "one",
      ),
    ).toBe("ok");
    const unchanged = await occurrence(rule.id, today);
    expect(
      await saveDraggedPlan(
        owner.client,
        unchanged.id,
        times(today),
        times(today, 11),
        "following",
      ),
    ).toBe("edited");
    expect(await occurrence(rule.id, tomorrow)).toMatchObject({
      id: future.id,
      ...times(tomorrow, 11),
    });
  });

  it("G-106 S3: 曜日をまたぐ移動で平日の繰り返し条件もずれる", async () => {
    const customRange = {
      timeMin: "2025-02-01T00:00:00Z",
      timeMax: "2025-02-16T00:00:00Z",
    };
    const input = {
      ...ruleInput,
      title: "曜日をずらす予定",
      pattern: "weekdays" as const,
      startsOn: "2025-02-01",
      endsOn: "2025-02-08",
    };
    expect(await createRecurringRule(owner.client, input)).toEqual({
      ok: true,
    });
    await materializeRecurringInstances(
      owner.client,
      new Date(2025, 1, 3),
      customRange,
    );
    const original = (await fetchRecurringRules(owner.client)).find(
      (rule) => rule.title === input.title,
    )!;
    const before = times("2025-02-03");
    const after = times("2025-02-04");
    const event = (
      await fetchSyncedEventsInRange(owner.client, customRange)
    ).find((item) => item.googleEventId === `rec:${original.id}:2025-02-03`)!;
    expect(
      await saveDraggedPlan(owner.client, event.id, before, after, "following"),
    ).toBe("ok");
    const current = (await fetchRecurringRules(owner.client)).find(
      (rule) => rule.title === input.title && rule.id !== original.id,
    );
    expect(current).toMatchObject({
      pattern: "weekly",
      weekdays: [2, 3, 4, 5, 6],
      startsOn: "2025-02-04",
      endsOn: "2025-02-09",
    });
  });

  it("G-106 S3: 分割の書き込みに失敗すると、ルールと予定をまとめて戻す", async () => {
    const { rule } = await createRule("失敗を注入する定期予定");
    const event = await occurrence(rule.id, today);
    await sql`create function public.test_drag_split_rollback() returns trigger language plpgsql as $$
      begin if new.title = '失敗を注入する定期予定' then raise exception 'test split on insert'; end if; return new; end $$`;
    await sql`create trigger test_drag_split_rollback before insert on public.recurring_rules
      for each row execute function public.test_drag_split_rollback()`;
    try {
      expect(
        await saveDraggedPlan(
          owner.client,
          event.id,
          times(today),
          times(today, 11),
          "following",
        ),
      ).toBe("failed");
      expect(await occurrence(rule.id, today)).toMatchObject({
        id: event.id,
        ...times(today),
      });
      expect(
        (await fetchRecurringRules(owner.client)).filter(
          (item) => item.title === rule.title,
        ),
      ).toEqual([rule]);
    } finally {
      await sql`drop trigger test_drag_split_rollback on public.recurring_rules`;
      await sql`drop function public.test_drag_split_rollback()`;
    }
  });
});
