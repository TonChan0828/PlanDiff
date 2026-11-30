import { expect, it } from "vitest";
import { normalizePlanMemo } from "@/lib/calendar/memo";

it("G-97 S1: 空白を除いて改行と1,000文字までを保持する", () => {
  expect(normalizePlanMemo(" \n ")).toBeNull();
  expect(normalizePlanMemo("  a\nb  ")).toBe("a\nb");
  expect(normalizePlanMemo("🗓".repeat(1000))).toHaveLength(2000);
  expect(normalizePlanMemo("a".repeat(1001))).toBeUndefined();
});
