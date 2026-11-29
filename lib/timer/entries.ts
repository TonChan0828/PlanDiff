import "server-only";
import { cache } from "react";

import type { AppSupabaseClient } from "@/lib/supabase/types";
import { addDays, startOfWeek, subDays } from "date-fns";
import {
  computeSyncRange,
  toRangeLiteral,
  type SyncRange,
} from "@/lib/google/sync-range";
import { fetchAllPages } from "@/lib/supabase/paged-fetch";
import type { RunningEntry, TimeEntryItem } from "@/lib/timer/types";

// page(Server Component)用の time_entries 読み取りヘルパー(P2-2)。
// RLSにより本人の行のみ返る。

/** 確定済み実績(end_at NOT NULL)を「基準日を含む週 ± 1週間」で取得する */
export async function fetchTimeEntries(
  client: AppSupabaseClient,
  baseDate: Date,
): Promise<TimeEntryItem[]> {
  return fetchTimeEntriesInRange(client, computeSyncRange(baseDate));
}

/** 任意期間の確定済み実績を取得する(P5-9)。期間と重なる実績を返す */
export async function fetchTimeEntriesInRange(
  client: AppSupabaseClient,
  range: SyncRange,
): Promise<TimeEntryItem[]> {
  return fetchCompletedEntries(client, range, false);
}

/** 履歴は期間と重なる実績ではなく、期間内に開始した実績だけを対象にする。 */
export async function fetchHistoryEntries(
  client: AppSupabaseClient,
  range: SyncRange,
): Promise<TimeEntryItem[]> {
  return fetchCompletedEntries(client, range, true);
}

async function fetchCompletedEntries(
  client: AppSupabaseClient,
  range: SyncRange,
  startWithinRange: boolean,
): Promise<TimeEntryItem[]> {
  // PostgRESTのmax_rowsによる無言の切り捨てを避けるためページングで全件取得する(P6-0)。
  // 詳細(接続情報等)はユーザー向けに漏らさない
  const data = await fetchAllPages<Record<string, unknown>>((from, to) => {
    const query = client
      .from("time_entries")
      .select("id, title, google_event_id, start_at, end_at")
      .not("end_at", "is", null);
    if (startWithinRange) {
      query.gte("start_at", range.timeMin).lt("start_at", range.timeMax);
    } else {
      query.overlaps("span", toRangeLiteral(range));
    }
    // 開始時刻が同じ行のページ間での順序を固定する。
    return query
      .order("start_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);
  }, "実績の読み込みに失敗しました");
  // Postgresの「+00:00」表記を「Z」のUTC ISOへ正規化して返す
  return data.map((row) => ({
    id: row.id as string,
    title: row.title as string,
    googleEventId: (row.google_event_id as string | null) ?? null,
    startAt: new Date(row.start_at as string).toISOString(),
    endAt: new Date(row.end_at as string).toISOString(),
  }));
}

/**
 * 実績からの予定提案(P5-2)の元データ。完了済み実績を
 * 「基準日を含む週の開始 − 4週間 − 1日」〜「週の開始 + 1日」で取得する。
 * 週境界の厳密なフィルタはクライアントの computeSuggestions がローカルTZで行うため、
 * ここでの±1日はTZ差を吸収するバッファ(computeSyncRange と同じ考え方)。
 * 取得失敗時は null を返し、提案セクションを出さないだけに留める(カレンダー本体を妨げない)。
 * 空配列にしないのは、「条件に合う実績がない」の説明(G-92)を、取得の失敗でも出してしまわないため。
 */
export async function fetchSuggestionSourceEntries(
  client: AppSupabaseClient,
  baseDate: Date,
): Promise<TimeEntryItem[] | null> {
  const weekStart = startOfWeek(baseDate, { weekStartsOn: 1 });
  const timeMin = addDays(weekStart, -29).toISOString();
  const timeMax = addDays(weekStart, 1).toISOString();
  const { data, error } = await client
    .from("time_entries")
    .select("id, title, google_event_id, start_at, end_at")
    .not("end_at", "is", null)
    .gte("start_at", timeMin)
    .lt("start_at", timeMax)
    .order("start_at", { ascending: true });
  if (error) {
    return null;
  }
  return (data ?? []).map((row) => ({
    id: row.id as string,
    title: row.title as string,
    googleEventId: (row.google_event_id as string | null) ?? null,
    startAt: new Date(row.start_at as string).toISOString(),
    endAt: new Date(row.end_at as string).toISOString(),
  }));
}

/**
 * 提案経由の定期予定の自動学習補正(P10-1)の元データ。現在時刻を基準に、
 * rule-learning.ts の ADJUSTMENT_LOOKBACK_DAYS(42)+TZバッファ1日ぶんの完了実績を取得する。
 * 表示中の週(baseDate)に関係なく「今」を基準にする点が
 * fetchSuggestionSourceEntries(P5-2、baseDate基準)と異なる。
 * 取得失敗時は空配列を返し、学習補正を行わないだけに留める(カレンダー本体を妨げない)。
 */
export async function fetchRuleLearningEntries(
  client: AppSupabaseClient,
  now: Date,
): Promise<TimeEntryItem[]> {
  const timeMin = subDays(now, 43).toISOString();
  const timeMax = addDays(now, 1).toISOString();
  const { data, error } = await client
    .from("time_entries")
    .select("id, title, google_event_id, start_at, end_at")
    .not("end_at", "is", null)
    .gte("start_at", timeMin)
    .lt("start_at", timeMax)
    .order("start_at", { ascending: true });
  if (error) {
    return [];
  }
  return (data ?? []).map((row) => ({
    id: row.id as string,
    title: row.title as string,
    googleEventId: (row.google_event_id as string | null) ?? null,
    startAt: new Date(row.start_at as string).toISOString(),
    endAt: new Date(row.end_at as string).toISOString(),
  }));
}

/** 実行中タイマー(end_at IS NULL)。期間に関係なく最大1件(partial unique indexで保証) */
export const fetchRunningEntry = cache(async function fetchRunningEntry(
  client: AppSupabaseClient,
): Promise<RunningEntry | null> {
  const { data, error } = await client
    .from("time_entries")
    .select("id, title, google_event_id, start_at")
    .is("end_at", null)
    .maybeSingle();
  if (error) {
    throw new Error("実行中タイマーの読み込みに失敗しました");
  }
  if (!data) {
    return null;
  }
  return {
    id: data.id as string,
    title: data.title as string,
    googleEventId: (data.google_event_id as string | null) ?? null,
    startAt: new Date(data.start_at as string).toISOString(),
  };
});
