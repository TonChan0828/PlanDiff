export const MAX_PLAN_MEMO_LENGTH = 1_000;

/** 不正な値は undefined、空欄は null。絵文字も1文字として扱う。 */
export function normalizePlanMemo(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string" || value.includes("\0")) return undefined;
  const memo = value.trim();
  if (Array.from(memo).length > MAX_PLAN_MEMO_LENGTH) return undefined;
  return memo || null;
}
