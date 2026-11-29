import { expect, it } from "vitest";
import { filterHistory, historyRange } from "@/lib/track/history";

const entry = (id: string, title: string, minutes: number) => ({
  id,
  title,
  googleEventId: null,
  startAt: "2026-11-01T00:00:00.000Z",
  endAt: new Date(Date.UTC(2026, 10, 1, 0, minutes)).toISOString(),
});

it("G-95 S1: キーワードとタスク名を両方満たす実績の合計", () => {
  const first = entry("1", "API 改修", 10);
  expect(
    filterHistory([first, entry("2", "API 調査", 30)], " api ", first.title),
  ).toEqual({
    entries: [first],
    minutes: 10,
  });
});

it("G-95 S2: 逆転期間を拒否し、空の合計は0分", () => {
  expect(historyRange("2026-11-02", "2026-11-01", new Date())).toBeNull();
  expect(filterHistory([], "", null)).toEqual({ entries: [], minutes: 0 });
});
