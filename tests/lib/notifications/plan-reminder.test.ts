import { describe, expect, it } from "vitest";
import {
  buildPlanReminderPayload,
  isReminderDue,
  reminderKinds,
} from "@/lib/notifications/plan-reminder";

describe("S1: plan reminder timing", () => {
  it("selects the four modes", () => {
    expect(reminderKinds("off")).toEqual([]);
    expect(reminderKinds("start")).toEqual(["start"]);
    expect(reminderKinds("end")).toEqual(["end"]);
    expect(reminderKinds("both")).toEqual(["start", "end"]);
  });

  it("includes now and excludes future, two-minute-old and prior-local-day times", () => {
    const now = new Date("2026-12-03T15:00:30Z");
    expect(isReminderDue(now.toISOString(), now, "Asia/Tokyo")).toBe(true);
    expect(isReminderDue("2026-12-03T15:00:31Z", now, "Asia/Tokyo")).toBe(
      false,
    );
    expect(isReminderDue("2026-12-03T14:58:30Z", now, "UTC")).toBe(false);
    expect(isReminderDue("2026-12-03T14:59:59Z", now, "Asia/Tokyo")).toBe(
      false,
    );
    expect(isReminderDue("2026-12-03T14:59:59Z", now, "UTC")).toBe(true);
  });

  it("links a cross-midnight end to the calendar day on which the event began", () => {
    const payload = buildPlanReminderPayload({
      eventKey: "app:event&key",
      targetKey: "app:event&key",
      title: "作業",
      startAt: "2026-12-03T14:00:00Z",
      kind: "end",
      timezone: "Asia/Tokyo",
    });
    expect(payload.body).toBe("『作業』の終了時間です");
    expect(payload.url).toBe(
      "/calendar?view=day&date=2026-12-03&event=app%3Aevent%26key",
    );
    expect(payload.tag).toContain("end");
  });
});
