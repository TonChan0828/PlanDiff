import { describe, expect, it } from "vitest";
import { computeMonth, monthRange } from "@/lib/calendar/month";
import { changePlanTimes, followingRuleTimes } from "@/lib/calendar/plan-drag";
import { TZDate } from "@date-fns/tz";

const local = (day: number, hour: number, minute = 0) =>
  new Date(2026, 10, day, hour, minute).toISOString();

describe("G-96 月表示", () => {
  it("S1: 予定と実績が両方ある日の差だけを計算する", () => {
    const days = computeMonth(
      new Date(2026, 10, 1),
      [{ startAt: local(1, 9), endAt: local(1, 10) }],
      [{ startAt: local(1, 9), endAt: local(1, 11) }],
    );
    expect(days.get("2026-11-01")).toEqual({
      planMs: 3_600_000,
      actualMs: 7_200_000,
    });
    expect(days.has("2026-11-02")).toBe(false);
  });

  it("S2: 利用者のTZで、うるう年の月末をまたぐ実績を分割する", () => {
    const month = new TZDate(2024, 1, 1, "Asia/Tokyo");
    const activity = [
      { startAt: "2024-02-29T14:30:00Z", endAt: "2024-02-29T15:30:00Z" },
    ];
    expect(monthRange(month).timeMax).toBe("2024-02-29T15:00:00.000Z");
    expect(computeMonth(month, [], activity).get("2024-02-29")?.actualMs).toBe(
      1_800_000,
    );
  });
});

describe("G-106 ドラッグ", () => {
  const plan = { startAt: local(1, 23, 30), endAt: local(2, 0, 30) };

  it("S1: 週の別の列に移動しても長さと日またぎを保つ", () => {
    expect(changePlanTimes(plan, "move", 1, 10)).toEqual({
      startAt: local(2, 23, 45),
      endAt: local(3, 0, 45),
    });
  });

  it("S1: 伸縮は実際の開始・終了を調整し、最短15分を保つ", () => {
    expect(changePlanTimes(plan, "start", 0, 120)?.startAt).toBe(
      local(2, 0, 15),
    );
    expect(changePlanTimes(plan, "end", 0, -120)?.endAt).toBe(local(1, 23, 45));
    expect(changePlanTimes(plan, "move", 0, 0)).toEqual(plan);
  });

  it("S1: 定期予定の変更をルールのタイムゾーンに戻す", () => {
    expect(
      followingRuleTimes(
        {
          startAt: "2026-11-02T01:00:00.000Z",
          endAt: "2026-11-02T02:00:00.000Z",
        },
        "Asia/Tokyo",
      ),
    ).toEqual({ startsOn: "2026-11-02", startTime: "10:00", endTime: "11:00" });
  });
});
