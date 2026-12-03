import "server-only";
import { normalizePlanMemo } from "@/lib/calendar/memo";
import {
  isRecord,
  isDateOnly,
  isIdentifier,
  isUuid,
} from "@/lib/security/input";

import { isOccurrencePaused } from "@/lib/calendar/recurring-id";

import { TZDate } from "@date-fns/tz";
import { nullableRpcArg, type AppSupabaseClient } from "@/lib/supabase/types";
import { getSessionUser } from "@/lib/supabase/session-user";
import { fetchAllPages } from "@/lib/supabase/paged-fetch";
import { computeSyncRange, type SyncRange } from "@/lib/google/sync-range";
import {
  RECURRING_ID_PREFIX,
  parseRecurringEventId,
  type RecurringPattern,
  type RecurringRuleOrigin,
  type RecurringRuleSummary,
} from "@/lib/calendar/recurring-id";

// 定期予定(P5-1)の展開ロジック。仕様書: docs/specs/P5-1_定期予定.md
// expandOccurrences は純粋関数(DB非依存)。ルールのローカル時刻+IANAタイムゾーンから、
// 指定範囲内の発生(UTC開始/終了)を列挙する。
// ルールCRUD・実体化は synced_events に source='app'・
// google_event_id='rec:<ruleId>:<occurrenceDate>' で保存し、既存のタイマー/オーバーレイ/
// サマリーのロジックを無改修で機能させる(P2-5の app: プレフィックスと同じ設計)。
// RECURRING_ID_PREFIX・parseRecurringEventId・RecurringPattern はクライアントからも参照するため
// "server-only" を持たない lib/calendar/recurring-id.ts に定義されている(ここでは再エクスポートする)。

export { RECURRING_ID_PREFIX, parseRecurringEventId, type RecurringPattern };

export interface RecurringRuleInput {
  pattern: RecurringPattern;
  /** weekly のときのみ使用。0=日曜〜6=土曜(JSのDate#getDayと一致) */
  weekdays: number[] | null;
  /** "HH:mm" 形式。ルールのtimezoneにおけるローカル時刻 */
  startTime: string;
  /** "HH:mm" 形式。ルールのtimezoneにおけるローカル時刻 */
  endTime: string;
  /** IANAタイムゾーン名 */
  timezone: string;
  /** "YYYY-MM-DD" 形式 */
  startsOn: string;
  /** "YYYY-MM-DD" 形式。nullは無期限 */
  endsOn: string | null;
}

export interface Occurrence {
  /** ルールのtimezoneにおける発生日(YYYY-MM-DD) */
  occurrenceDate: string;
  /** UTCのISO文字列 */
  startAt: string;
  /** UTCのISO文字列 */
  endAt: string;
}

function parseTimeParts(time: string): [number, number] {
  const [hour, minute] = time.split(":").map(Number);
  return [hour ?? 0, minute ?? 0];
}

function parseDateOnlyParts(date: string): [number, number, number] {
  const [year, month, day] = date.split("-").map(Number);
  return [year ?? 0, (month ?? 1) - 1, day ?? 1];
}

function formatDateOnly(year: number, month: number, day: number): string {
  const mm = String(month + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return `${year}-${mm}-${dd}`;
}

function matchesPattern(rule: RecurringRuleInput, weekday: number): boolean {
  switch (rule.pattern) {
    case "daily":
      return true;
    case "weekdays":
      return weekday >= 1 && weekday <= 5;
    case "weekly":
      return (rule.weekdays ?? []).includes(weekday);
    default:
      return false;
  }
}

export function expandOccurrences(
  rule: RecurringRuleInput,
  rangeStartUtc: Date,
  rangeEndUtc: Date,
): Occurrence[] {
  const [startHour, startMinute] = parseTimeParts(rule.startTime);
  const [endHour, endMinute] = parseTimeParts(rule.endTime);
  const [startsYear, startsMonth, startsDay] = parseDateOnlyParts(
    rule.startsOn,
  );
  const endsOnParts = rule.endsOn ? parseDateOnlyParts(rule.endsOn) : null;

  const rangeStartMs = rangeStartUtc.getTime();
  const rangeEndMs = rangeEndUtc.getTime();

  // 走査範囲: 範囲境界をルールのtimezoneでの日付に変換し、TZ差を吸収するため前後1日分広げる。
  // 実際の重なり判定は各発生のUTC開始/終了で厳密に行うため、ここでの広げ幅は安全マージンでよい。
  const scanStart = new TZDate(rangeStartUtc, rule.timezone);
  scanStart.setDate(scanStart.getDate() - 1);
  const scanEnd = new TZDate(rangeEndUtc, rule.timezone);
  scanEnd.setDate(scanEnd.getDate() + 1);

  const startsOnAtMidnight = new TZDate(
    startsYear,
    startsMonth,
    startsDay,
    0,
    0,
    0,
    rule.timezone,
  );
  const endsOnAtMidnight = endsOnParts
    ? new TZDate(
        endsOnParts[0],
        endsOnParts[1],
        endsOnParts[2],
        0,
        0,
        0,
        rule.timezone,
      )
    : null;

  const occurrences: Occurrence[] = [];
  const cursor = new TZDate(
    scanStart.getFullYear(),
    scanStart.getMonth(),
    scanStart.getDate(),
    0,
    0,
    0,
    rule.timezone,
  );

  while (cursor.getTime() <= scanEnd.getTime()) {
    const cursorYear = cursor.getFullYear();
    const cursorMonth = cursor.getMonth();
    const cursorDay = cursor.getDate();

    const withinPeriod =
      cursor.getTime() >= startsOnAtMidnight.getTime() &&
      (!endsOnAtMidnight || cursor.getTime() <= endsOnAtMidnight.getTime());

    if (withinPeriod && matchesPattern(rule, cursor.getDay())) {
      const startAt = new TZDate(
        cursorYear,
        cursorMonth,
        cursorDay,
        startHour,
        startMinute,
        0,
        rule.timezone,
      );
      const endAt = new TZDate(
        cursorYear,
        cursorMonth,
        cursorDay,
        endHour,
        endMinute,
        0,
        rule.timezone,
      );

      if (startAt.getTime() < rangeEndMs && endAt.getTime() > rangeStartMs) {
        occurrences.push({
          occurrenceDate: formatDateOnly(cursorYear, cursorMonth, cursorDay),
          startAt: new Date(startAt.getTime()).toISOString(),
          endAt: new Date(endAt.getTime()).toISOString(),
        });
      }
    }

    cursor.setDate(cursor.getDate() + 1);
  }

  return occurrences;
}

// --- ルールCRUD(Server Actionから呼ぶ)。P2-5の app-events.ts と同じパターン ---

const MAX_TITLE_LENGTH = 200;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface RecurringRuleFormInput {
  title: string;
  memo?: string | null;
  pattern: RecurringPattern;
  weekdays: number[] | null;
  /** "HH:mm" 形式 */
  startTime: string;
  /** "HH:mm" 形式 */
  endTime: string;
  timezone: string;
  /** "YYYY-MM-DD" 形式 */
  startsOn: string;
  /** "YYYY-MM-DD" 形式。nullは無期限 */
  endsOn: string | null;
  /**
   * ルールの由来(P10-1)。省略時は 'manual'。
   * 作成時のみ使用し、更新(updateRecurringRule)では変更しない
   */
  origin?: RecurringRuleOrigin;
}

export type RecurringRuleResult = { ok: true } | { ok: false };

interface ValidatedRecurringRule {
  title: string;
  memo?: string | null;
  pattern: RecurringPattern;
  weekdays: number[] | null;
  startTime: string;
  endTime: string;
  timezone: string;
  startsOn: string;
  endsOn: string | null;
}

function isValidTimeZone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** ルール入力のサーバー側バリデーション。不合格は null(呼び出し側は書き込まない) */
export function validateRecurringRuleInput(
  input: RecurringRuleFormInput,
  unchangedTitle?: string,
): ValidatedRecurringRule | null {
  if (
    !isRecord(input) ||
    typeof input.title !== "string" ||
    !["daily", "weekly", "weekdays"].includes(input.pattern) ||
    typeof input.startTime !== "string" ||
    typeof input.endTime !== "string" ||
    typeof input.timezone !== "string" ||
    input.timezone.length > 100 ||
    !isDateOnly(input.startsOn) ||
    !(input.endsOn === null || isDateOnly(input.endsOn)) ||
    !(input.weekdays === null || Array.isArray(input.weekdays)) ||
    !(
      input.origin === undefined ||
      input.origin === "manual" ||
      input.origin === "suggestion"
    )
  )
    return null;
  const title =
    input.title === unchangedTitle ? input.title : input.title.trim();
  if (
    title.length === 0 ||
    (Array.from(title).length > MAX_TITLE_LENGTH && title !== unchangedTitle)
  ) {
    return null;
  }
  if (
    !TIME_PATTERN.test(input.startTime) ||
    !TIME_PATTERN.test(input.endTime)
  ) {
    return null;
  }
  if (input.startTime >= input.endTime) {
    return null;
  }
  if (!isValidTimeZone(input.timezone)) {
    return null;
  }
  if (!DATE_PATTERN.test(input.startsOn)) {
    return null;
  }
  if (input.endsOn !== null) {
    if (!DATE_PATTERN.test(input.endsOn) || input.endsOn < input.startsOn) {
      return null;
    }
  }
  if (
    input.weekdays !== null &&
    (input.weekdays.length > 7 ||
      input.weekdays.some(
        (day) => !Number.isInteger(day) || day < 0 || day > 6,
      ))
  )
    return null;
  let weekdays: number[] | null = null;
  if (input.pattern === "weekly") {
    const raw = input.weekdays ?? [];
    if (raw.length === 0 || raw.length > 7) {
      return null;
    }
    if (raw.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      return null;
    }
    if (new Set(raw).size !== raw.length) {
      return null;
    }
    weekdays = [...raw].sort((a, b) => a - b);
  }
  const memo = normalizePlanMemo(input.memo);
  if (input.memo !== undefined && memo === undefined) return null;
  return {
    title,
    ...(memo === undefined ? {} : { memo }),
    pattern: input.pattern,
    weekdays,
    startTime: input.startTime,
    endTime: input.endTime,
    timezone: input.timezone,
    startsOn: input.startsOn,
    endsOn: input.endsOn,
  };
}

function toRuleRow(validated: ValidatedRecurringRule) {
  return {
    title: validated.title,
    ...(validated.memo === undefined ? {} : { memo: validated.memo }),
    pattern: validated.pattern,
    weekdays: validated.weekdays,
    start_time: validated.startTime,
    end_time: validated.endTime,
    timezone: validated.timezone,
    starts_on: validated.startsOn,
    ends_on: validated.endsOn,
  };
}

/**
 * ルールのtimezoneでの「今日」の0時(UTC ISO)と日付文字列(YYYY-MM-DD)。
 * lib/calendar/rule-learning.ts(P10-1)からも「今日以降のみ再実体化」の判定に使うためexportする。
 */
export function todayBoundary(
  timezone: string,
  now: Date = new Date(),
): { utcThresholdIso: string; dateOnly: string } {
  const zonedNow = new TZDate(now, timezone);
  const year = zonedNow.getFullYear();
  const month = zonedNow.getMonth();
  const day = zonedNow.getDate();
  const startOfDay = new TZDate(year, month, day, 0, 0, 0, timezone);
  return {
    utcThresholdIso: new Date(startOfDay.getTime()).toISOString(),
    dateOnly: formatDateOnly(year, month, day),
  };
}

export async function createRecurringRule(
  client: AppSupabaseClient,
  input: RecurringRuleFormInput,
): Promise<RecurringRuleResult> {
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  const validated = validateRecurringRuleInput(input);
  if (!validated) {
    return { ok: false };
  }
  const { error } = await client.from("recurring_rules").insert({
    user_id: sessionUser.id,
    origin: input.origin ?? "manual",
    ...toRuleRow(validated),
  });
  return error ? { ok: false } : { ok: true };
}

export async function updateRecurringRule(
  client: AppSupabaseClient,
  ruleId: string,
  input: RecurringRuleFormInput,
): Promise<RecurringRuleResult> {
  if (!isUuid(ruleId)) return { ok: false };
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  let unchangedTitle: string | undefined;
  if (
    isRecord(input) &&
    typeof input.title === "string" &&
    Array.from(input.title).length > 200
  ) {
    const { data } = await client
      .from("recurring_rules")
      .select("title")
      .eq("id", ruleId)
      .maybeSingle();
    unchangedTitle = data?.title;
  }
  const validated = validateRecurringRuleInput(input, unchangedTitle);
  if (!validated) {
    return { ok: false };
  }
  // ルール更新と、今日以降の実体化済みインスタンス・例外の削除(再実体化でルールどおりに戻る。
  // 過去の行には触れない。仕様書P5-1)は1つのDB関数で確定する。
  // 別々のリクエストだと後段の削除が失敗しても成功を返し、古い予定が残るため(G-108)
  const { utcThresholdIso, dateOnly } = todayBoundary(validated.timezone);
  const row = toRuleRow(validated);
  const { data, error } = await client.rpc("update_recurring_rule", {
    p_rule_id: ruleId,
    p_title: row.title,
    p_pattern: row.pattern,
    p_weekdays: nullableRpcArg(row.weekdays),
    p_start_time: row.start_time,
    p_end_time: row.end_time,
    p_timezone: row.timezone,
    p_starts_on: row.starts_on,
    p_ends_on: nullableRpcArg(row.ends_on),
    p_threshold: utcThresholdIso,
    p_today: dateOnly,
    ...(row.memo === undefined
      ? {}
      : { p_set_memo: true, p_memo: nullableRpcArg(row.memo) }),
  });
  if (error || data !== true) {
    return { ok: false };
  }
  return { ok: true };
}

export async function deleteRecurringRule(
  client: AppSupabaseClient,
  ruleId: string,
): Promise<RecurringRuleResult> {
  if (!isIdentifier(ruleId)) return { ok: false };
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  const { data: ruleRows, error: ruleError } = await client
    .from("recurring_rules")
    .select("id, timezone")
    .eq("id", ruleId);
  if (ruleError || !ruleRows || ruleRows.length === 0) {
    return { ok: false };
  }
  const timezone = ruleRows[0]!.timezone as string;

  // 今日以降のインスタンスのみ削除する。過去のインスタンスは残す(計画していた事実を保持。仕様書P5-1)
  const { utcThresholdIso } = todayBoundary(timezone);
  const prefix = `${RECURRING_ID_PREFIX}${ruleId}:`;
  await client
    .from("synced_events")
    .delete()
    .eq("source", "app")
    .like("google_event_id", `${prefix}%`)
    .gte("start_at", utcThresholdIso);

  // recurring_exceptions は外部キーの on delete cascade で自動的に削除される
  const { error } = await client
    .from("recurring_rules")
    .delete()
    .eq("id", ruleId);
  return error ? { ok: false } : { ok: true };
}

export async function deleteRecurringOccurrence(
  client: AppSupabaseClient,
  eventId: string,
): Promise<RecurringRuleResult> {
  if (!isIdentifier(eventId)) return { ok: false };
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  const { data: rows, error: selectError } = await client
    .from("synced_events")
    .select("id, source, google_event_id")
    .eq("id", eventId);
  if (selectError || !rows || rows.length === 0) {
    return { ok: false };
  }
  const row = rows[0]!;
  if (row.source !== "app") {
    return { ok: false };
  }
  const parsed = parseRecurringEventId(row.google_event_id as string);
  if (!parsed) {
    return { ok: false };
  }

  // unique制約違反(登録済み)は成功扱い。それ以外のエラーのみ失敗として扱う
  const { error: insertError } = await client
    .from("recurring_exceptions")
    .insert({
      rule_id: parsed.ruleId,
      user_id: sessionUser.id,
      occurrence_date: parsed.occurrenceDate,
    });
  if (insertError) {
    if (insertError.code !== "23505") return { ok: false };
    const { data: existing, error } = await client
      .from("recurring_exceptions")
      .select("id")
      .eq("rule_id", parsed.ruleId)
      .eq("user_id", sessionUser.id)
      .eq("occurrence_date", parsed.occurrenceDate)
      .maybeSingle();
    if (error || !existing) return { ok: false };
  }

  const { data: deleted, error: deleteError } = await client
    .from("synced_events")
    .delete()
    .eq("id", eventId)
    .eq("source", "app")
    .select("id");
  if (deleteError || !deleted || deleted.length === 0) {
    return { ok: false };
  }
  return { ok: true };
}

// --- ルール一覧の取得(CalendarViewへpropsとして渡す。全体編集モードの初期値に使う) ---

interface RecurringRuleRow {
  id: string;
  title: string;
  memo?: string | null;
  pattern: RecurringPattern;
  weekdays: number[] | null;
  start_time: string;
  end_time: string;
  timezone: string;
  starts_on: string;
  ends_on: string | null;
  origin: RecurringRuleOrigin;
  auto_adjust_enabled: boolean;
  last_learned_at: string | null;
  recurring_rule_pauses?: { starts_on: string; ends_on: string | null }[];
}

const RULE_SELECT_COLUMNS =
  "id, title, memo, pattern, weekdays, start_time, end_time, timezone, starts_on, ends_on, origin, auto_adjust_enabled, last_learned_at, recurring_rule_pauses(starts_on, ends_on)";

/** DBの行をUI表示用の形(HH:mmに正規化)へ変換する */
function toRuleSummary(rule: RecurringRuleRow): RecurringRuleSummary {
  return {
    id: rule.id,
    title: rule.title,
    ...(rule.memo == null ? {} : { memo: rule.memo }),
    pattern: rule.pattern,
    weekdays: rule.weekdays,
    startTime: rule.start_time.slice(0, 5),
    endTime: rule.end_time.slice(0, 5),
    timezone: rule.timezone,
    startsOn: rule.starts_on,
    endsOn: rule.ends_on,
    origin: rule.origin,
    autoAdjustEnabled: rule.auto_adjust_enabled,
    lastLearnedAt: rule.last_learned_at,
    pauses: (rule.recurring_rule_pauses ?? []).map((pause) => ({
      startsOn: pause.starts_on,
      endsOn: pause.ends_on,
    })),
  };
}

/**
 * 本人の繰り返しルール一覧をUI表示用の形(HH:mmに正規化)で返す。
 * `/calendar` では materializeRecurringInstances の戻り値を使うため呼ばない(P6-1)。
 */
export async function fetchRecurringRules(
  client: AppSupabaseClient,
): Promise<RecurringRuleSummary[]> {
  const { data, error } = await client
    .from("recurring_rules")
    .select(RULE_SELECT_COLUMNS)
    .order("created_at", { ascending: true });
  if (error || !data) {
    return [];
  }
  return (data as unknown as RecurringRuleRow[]).map(toRuleSummary);
}

/** UTCのISO文字列を "yyyy-MM-dd"(UTC日付)へ。例外の期間フィルタ用 */
function toUtcDateString(iso: string, dayOffset: number): string {
  const date = new Date(iso);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.toISOString().slice(0, 10);
}

const RECURRING_EXCEPTIONS_ERROR =
  "繰り返し予定の削除例外を読み込めませんでした";

/** 保存前の定期予定を計算します。通知から使うときもユーザーを明示します。 */
export async function previewRecurringEvents(
  client: AppSupabaseClient,
  userId: string,
  range: SyncRange,
) {
  const rules = await fetchAllPages(
    (from, to) =>
      client
        .from("recurring_rules")
        .select(RULE_SELECT_COLUMNS)
        .eq("user_id", userId)
        .eq("recurring_rule_pauses.user_id", userId)
        .lte("starts_on", toUtcDateString(range.timeMax, 1))
        .or(`ends_on.is.null,ends_on.gte.${toUtcDateString(range.timeMin, -1)}`)
        .order("id")
        .range(from, to),
    "通知対象の繰り返し予定を読み込めませんでした",
  );
  return buildRecurringEventRows(
    client,
    userId,
    range,
    (rules as unknown as RecurringRuleRow[]).map(toRuleSummary),
  );
}

async function buildRecurringEventRows(
  client: AppSupabaseClient,
  userId: string,
  range: SyncRange,
  rules: RecurringRuleSummary[],
) {
  if (rules.length === 0) return [];
  const ruleIds = rules.map((rule) => rule.id);

  // 例外は全期間ではなく実体化範囲だけを取る(P6-1)。UNIQUE(rule_id, occurrence_date)が効く。
  // occurrence_date はルールのタイムゾーンの日付なので、UTC範囲との差を吸収するため前後1日を足す
  const exceptions = await fetchAllPages<{
    rule_id: string;
    occurrence_date: string;
  }>(
    (from, to) =>
      client
        .from("recurring_exceptions")
        .select("rule_id, occurrence_date")
        .eq("user_id", userId)
        .in("rule_id", ruleIds)
        .gte("occurrence_date", toUtcDateString(range.timeMin, -1))
        .lte("occurrence_date", toUtcDateString(range.timeMax, 1))
        .order("rule_id", { ascending: true })
        .order("occurrence_date", { ascending: true })
        .range(from, to),
    RECURRING_EXCEPTIONS_ERROR,
  );

  const exceptionsByRule = new Map<string, Set<string>>();
  for (const exception of exceptions) {
    const ruleId = exception.rule_id;
    const set = exceptionsByRule.get(ruleId) ?? new Set<string>();
    set.add(exception.occurrence_date);
    exceptionsByRule.set(ruleId, set);
  }

  const rangeStart = new Date(range.timeMin);
  const rangeEnd = new Date(range.timeMax);

  const rows: {
    user_id: string;
    source: "app";
    google_event_id: string;
    title: string;
    memo?: string;
    start_at: string;
    end_at: string;
  }[] = [];

  for (const rule of rules) {
    const ruleInput: RecurringRuleInput = {
      pattern: rule.pattern,
      weekdays: rule.weekdays,
      startTime: rule.startTime,
      endTime: rule.endTime,
      timezone: rule.timezone,
      startsOn: rule.startsOn,
      endsOn: rule.endsOn,
    };
    const occurrences = expandOccurrences(ruleInput, rangeStart, rangeEnd);
    const excluded = exceptionsByRule.get(rule.id) ?? new Set<string>();
    for (const occurrence of occurrences) {
      if (
        excluded.has(occurrence.occurrenceDate) ||
        isOccurrencePaused(rule, occurrence.occurrenceDate)
      ) {
        continue;
      }
      rows.push({
        user_id: userId,
        source: "app",
        google_event_id: `${RECURRING_ID_PREFIX}${rule.id}:${occurrence.occurrenceDate}`,
        title: rule.title,
        ...(rule.memo == null ? {} : { memo: rule.memo }),
        start_at: occurrence.startAt,
        end_at: occurrence.endAt,
      });
    }
  }

  return rows;
}

// --- 実体化(表示範囲の読み込み時に呼ぶ) ---

export interface MaterializeOptions {
  strict?: boolean;
  /**
   * 既存の行を上書きするルール(G-112)。既定は上書きしない(ignoreDuplicates)。
   * 自動調整の直後に、調整したルールの行を新しい値へそろえるために使う。
   */
  overwriteRuleIds?: string[];
  /**
   * 上書き対象にする**既存行の**開始時刻の下限。この時刻以降に始まる既存行だけを上書きする。
   * 自動調整の RPC(apply_recurring_rule_learning)が削除する範囲(既存行の start_at >= now)と
   * そろえるためで、新しく計算した行の時刻では判定しない。始まった回(個別編集した回を含む)は上書きしない。
   */
  overwriteFrom?: Date;
}

/**
 * 本人の繰り返しルールを表示範囲に展開し、
 * synced_events へ source='app' で冪等insertする(ON CONFLICT DO NOTHING)。
 * 既存行(個別編集済みの回を含む)は上書きしない。ただし `options.overwriteRuleIds` を指定したルールの、
 * 開始が `options.overwriteFrom` 以降の既存行だけは上書きする(G-112)。失敗してもページ全体は落とさない。
 *
 * 範囲は既定で「baseDateの週±1週間」。サマリーの任意期間表示(P5-9)では
 * 選択期間を `range` で明示して渡し、その期間ぶんも実体化する。
 *
 * 読み取ったルール一覧を返す(P6-1)。`/calendar` はこれを使うことで
 * fetchRecurringRules の重複クエリを避ける。
 *
 * `prefetchedRules` を渡すと `recurring_rules` の再読み込みをスキップし、
 * 渡された値をそのまま実体化に使う(P10-1)。学習補正の直後に同一リクエスト内で
 * 再実体化する際、Next.jsのfetchリクエストメモ化により直前と同一のSELECTが
 * 更新前の内容を返してしまう(既存の書き込みを拾えない)ことを避けるために必要。
 */
export async function materializeRecurringInstances(
  client: AppSupabaseClient,
  baseDate: Date,
  range: SyncRange = computeSyncRange(baseDate),
  prefetchedRules?: RecurringRuleSummary[],
  options?: MaterializeOptions,
): Promise<RecurringRuleSummary[]> {
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return [];
  }

  let summaries: RecurringRuleSummary[];
  if (prefetchedRules) {
    summaries = prefetchedRules;
  } else {
    const { data: rules, error: rulesError } = await client
      .from("recurring_rules")
      .select(RULE_SELECT_COLUMNS)
      // fetchRecurringRules と同じ並びにして、呼び出し側が戻り値をそのまま使えるようにする
      .order("created_at", { ascending: true });
    if (rulesError && options?.strict)
      throw new Error("繰り返し予定を読み込めませんでした");
    if (rulesError || !rules || rules.length === 0) {
      return [];
    }
    summaries = (rules as unknown as RecurringRuleRow[]).map(toRuleSummary);
  }
  if (summaries.length === 0) {
    return summaries;
  }

  let rows: Awaited<ReturnType<typeof buildRecurringEventRows>>;
  try {
    rows = await buildRecurringEventRows(
      client,
      sessionUser.id,
      range,
      summaries,
    );
  } catch (cause) {
    if (options?.strict) throw cause;
    console.error(RECURRING_EXCEPTIONS_ERROR);
    return summaries;
  }

  if (rows.length === 0) {
    return summaries;
  }

  // 実体化の失敗でページ全体を落とさない(既存分の表示は継続する)
  const upsertEvents = async (
    batch: typeof rows,
    ignoreDuplicates: boolean,
  ) => {
    const updates = ignoreDuplicates
      ? batch
      : batch.map((row) => ({ ...row, occurrence_edited: false }));
    const { error } = await client.from("synced_events").upsert(updates, {
      onConflict: "user_id,google_event_id",
      ignoreDuplicates,
    });
    if (error) {
      if (options?.strict)
        throw new Error("繰り返し予定の実体化に失敗しました");
      console.error("繰り返し予定の実体化に失敗しました", error);
    }
  };

  // 先に全行を挿入のみで書き、そのあとで上書き対象を確認する。順序を逆にしてはいけない:
  // 確認してから挿入するまでの間に、別リクエストが調整前の行を入れると、その行は上書き対象に入らず、
  // 挿入も重複として無視されて残る(G-112。CIの同時表示テストで発生)。
  // 先に挿入すれば全ての回に行が存在し、あとから届く古い挿入は無視されるため、確認の漏れがない。
  await upsertEvents(rows, true);

  // 上書きするのは、調整したルールの行のうち、DB にある**既存行**の開始が overwriteFrom 以降のものだけ。
  // 調整の RPC が削除する範囲と同じで、別リクエストが調整前のルールで入れ直した行がここに当たる。
  // 新しい行の時刻で判定しない理由: 開始済みの回や「この予定のみ」で個別編集した回を、ルールの値で
  // 消さないため(新しい時刻が now 以降でも、既存行が過去なら触らない)。
  const overwriteIds = await findOverwritableEventIds(client, rows, options);
  if (overwriteIds.size > 0) {
    await upsertEvents(
      rows.filter((row) => overwriteIds.has(row.google_event_id)),
      false,
    );
  }
  return summaries;
}

/** 上書きの対象にする既存行の google_event_id を求める。対象がなければ空集合(DBへ問い合わせない) */
async function findOverwritableEventIds(
  client: AppSupabaseClient,
  rows: { google_event_id: string }[],
  options: MaterializeOptions | undefined,
): Promise<Set<string>> {
  const overwriteFrom = options?.overwriteFrom;
  const ruleIds = new Set(options?.overwriteRuleIds ?? []);
  if (!overwriteFrom || ruleIds.size === 0) {
    return new Set();
  }
  const candidateIds = rows
    .map((row) => row.google_event_id)
    .filter((id) => ruleIds.has(parseRecurringEventId(id)?.ruleId ?? ""));
  if (candidateIds.length === 0) {
    return new Set();
  }
  const { data, error } = await client
    .from("synced_events")
    .select("google_event_id, occurrence_edited")
    .eq("source", "app")
    .in("google_event_id", candidateIds)
    .gte("start_at", overwriteFrom.toISOString());
  if (error || !data) {
    // 既存行を確認できないときは上書きしない(個別編集を消すより、古い時刻が残るほうがよい)
    console.error("上書き対象の既存の定期予定を確認できませんでした", error);
    return new Set();
  }
  return new Set(
    data
      .filter((row) => !row.occurrence_edited)
      .map((row) => row.google_event_id),
  );
}
