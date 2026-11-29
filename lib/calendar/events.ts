import "server-only";

import type { AppSupabaseClient } from "@/lib/supabase/types";
import {
  computeSyncRange,
  toRangeLiteral,
  type SyncRange,
} from "@/lib/google/sync-range";
import { fetchAllPages } from "@/lib/supabase/paged-fetch";

// page(Server Component)用の synced_events 読み取りヘルパー(P2-1)。
// 期間は既定で「基準日を含む週 ± 1週間」(FR-02と同じ)。RLSにより本人の行のみ返る。
// サマリーの任意期間表示(P5-9)のために任意期間を渡せる版も用意する。

export interface SyncedEvent {
  id: string;
  /** タイマー(P2-2)が time_entries と紐づける予定キー(Google予定ID or "app:<uuid>") */
  googleEventId: string;
  title: string;
  memo?: string;
  /** UTCのISO文字列 */
  startAt: string;
  /** UTCのISO文字列 */
  endAt: string;
  /** 予定の由来。'app' はアプリ内作成(編集・削除可。P2-5) */
  source: "google" | "app";
}

export async function fetchSyncedEvents(
  client: AppSupabaseClient,
  baseDate: Date,
): Promise<SyncedEvent[]> {
  return fetchSyncedEventsInRange(client, computeSyncRange(baseDate));
}

/** 任意期間の予定を取得する(P5-9)。期間と重なる予定を返す */
export async function fetchSyncedEventsInRange(
  client: AppSupabaseClient,
  range: SyncRange,
): Promise<SyncedEvent[]> {
  // PostgRESTのmax_rowsによる無言の切り捨てを避けるためページングで全件取得する(P6-0)。
  // 詳細(接続情報等)はユーザー向けに漏らさない
  const data = await fetchAllPages<Record<string, unknown>>(
    (from, to) =>
      client
        .from("synced_events")
        .select("id, google_event_id, title, memo, start_at, end_at, source")
        // 期間との重なりは範囲型の生成列で判定する。GiSTインデックスが効き、
        // 履歴全体をスキャンしなくなる(P6-2)
        .overlaps("span", toRangeLiteral(range))
        .order("start_at", { ascending: true })
        // start_at が同値の行があるとページ間で重複・欠落が起きるため、
        // 一意な id を第2ソートキーにして順序を確定させる(P6-0)
        .order("id", { ascending: true })
        .range(from, to),
    "予定の読み込みに失敗しました",
  );
  // Postgresの「+00:00」表記を「Z」のUTC ISOへ正規化して返す
  return data.map((row) => ({
    id: row.id as string,
    googleEventId: row.google_event_id as string,
    title: row.title as string,
    ...(typeof row.memo === "string" ? { memo: row.memo } : {}),
    startAt: new Date(row.start_at as string).toISOString(),
    endAt: new Date(row.end_at as string).toISOString(),
    source: row.source === "app" ? "app" : "google",
  }));
}
