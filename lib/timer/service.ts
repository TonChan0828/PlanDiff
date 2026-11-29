import "server-only";
import {
  isRecord,
  isIdentifier,
  isTimestamp,
  isUuid,
} from "@/lib/security/input";

import { nullableRpcArg, type AppSupabaseClient } from "@/lib/supabase/types";
import { getSessionUser } from "@/lib/supabase/session-user";

// タイマー操作のコアロジック(P2-2)。Server Actionから呼ぶ。
// 時刻はすべてDB側で決定し、UTCで保存する。
// 開始・停止は同一利用者のadvisory lockを取るRPCで直列化する。

export interface StartTimerInput {
  /** フリータイマー(P2-3)は null */
  googleEventId: string | null;
  /** 予定タイトルのスナップショット */
  title: string;
}

export type TimerResult = { ok: true } | { ok: false };

function normalizeTimerRpcErrorCode(error: unknown): string {
  if (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string" &&
    /^[A-Z0-9]{5}$/.test(error.code)
  ) {
    return error.code;
  }
  return "UNKNOWN";
}

function logTimerRpcFailure(
  operation: "start_timer" | "stop_timer",
  code: string,
): void {
  try {
    console.error("timer_rpc_failed", { operation, code });
  } catch {
    // 診断ログの失敗はRPC結果へ影響させず、再試行もしない。
  }
}

/** RPCのDBエラーや通信例外を、サービス層の失敗結果へ揃える */
async function callTimerRpc(
  client: AppSupabaseClient,
  name: "start_timer" | "stop_timer",
  args?: { p_title: string; p_google_event_id: string | null },
): Promise<TimerResult> {
  try {
    const { error } = args
      ? await client.rpc(name, {
          p_title: args.p_title,
          p_google_event_id: nullableRpcArg(args.p_google_event_id),
        })
      : await client.rpc(name);
    if (error) {
      logTimerRpcFailure(name, normalizeTimerRpcErrorCode(error));
      return { ok: false };
    }
    return { ok: true };
  } catch {
    logTimerRpcFailure(name, "UNKNOWN");
    return { ok: false };
  }
}

export async function startTimer(
  client: AppSupabaseClient,
  input: StartTimerInput,
): Promise<TimerResult> {
  if (
    !isRecord(input) ||
    typeof input.title !== "string" ||
    !(input.googleEventId === null || isIdentifier(input.googleEventId))
  )
    return { ok: false };
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }

  if (Array.from(input.title).length > 200) {
    const { data: event } = input.googleEventId
      ? await client
          .from("synced_events")
          .select("id")
          .eq("google_event_id", input.googleEventId)
          .eq("title", input.title)
          .limit(1)
          .maybeSingle()
      : { data: null };
    if (!event) {
      const { data: entry } = await client
        .from("time_entries")
        .select("id")
        .eq("title", input.title)
        .limit(1)
        .maybeSingle();
      if (!entry) return { ok: false };
    }
  }
  // 停止とINSERTはDBの1トランザクションで行う。INSERT失敗時に既存計測も維持される。
  return callTimerRpc(client, "start_timer", {
    p_title: input.title,
    p_google_event_id: input.googleEventId,
  });
}

/** 実行中エントリを停止して実績として確定する。実行中がなければ何もせず成功(冪等) */
export async function stopTimer(
  client: AppSupabaseClient,
  expectedEntryId?: string,
): Promise<TimerResult> {
  if (!(await getSessionUser(client))) {
    return { ok: false };
  }
  if (expectedEntryId === undefined) return callTimerRpc(client, "stop_timer");
  if (!isUuid(expectedEntryId)) return { ok: false };
  try {
    const { data, error } = await client.rpc("stop_timer_if_current", {
      p_entry_id: expectedEntryId,
    });
    return { ok: !error && data === true };
  } catch {
    return { ok: false };
  }
}

export interface UpdateTimeEntryInput {
  title: string;
  /** UTCのISO文字列 */
  startAt: string;
  /** UTCのISO文字列 */
  endAt: string;
}

// 確定済み実績(end_at IS NOT NULL)のみが対象。実行中エントリはガード条件で除外し、
// 停止前に直接書き換えられないようにする(P2-4)。RLSにより他人の行は対象にならない。

/** 確定済み実績のタイトル・開始/終了時刻を更新する。実行中エントリは対象外 */
export async function updateTimeEntry(
  client: AppSupabaseClient,
  id: string,
  input: UpdateTimeEntryInput,
): Promise<TimerResult> {
  if (
    !isIdentifier(id) ||
    !isRecord(input) ||
    typeof input.title !== "string" ||
    !isTimestamp(input.startAt) ||
    !isTimestamp(input.endAt) ||
    Date.parse(input.endAt) < Date.parse(input.startAt)
  )
    return { ok: false };
  if (Array.from(input.title).length > 200) {
    const { data: existing } = await client
      .from("time_entries")
      .select("title")
      .eq("id", id)
      .maybeSingle();
    if (!existing || existing.title !== input.title) return { ok: false };
  }
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  const { data, error } = await client
    .from("time_entries")
    .update({
      title: input.title,
      start_at: input.startAt,
      end_at: input.endAt,
    })
    .eq("id", id)
    .not("end_at", "is", null)
    .select("id");
  if (error || !data || data.length === 0) {
    return { ok: false };
  }
  return { ok: true };
}

// 時計ズレ許容: クライアントの「今」がサーバーよりわずかに進んでいても拒否しない(D-4)
const START_AT_FUTURE_TOLERANCE_MS = 60 * 1000;

/** 実行中エントリ(end_at IS NULL)の開始時刻を変更する。確定済み実績は対象外(D-4) */
export async function updateRunningStart(
  client: AppSupabaseClient,
  startAtIso: string,
): Promise<TimerResult> {
  if (!isTimestamp(startAtIso)) return { ok: false };
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  const startAtMs = Date.parse(startAtIso);
  if (
    Number.isNaN(startAtMs) ||
    startAtMs > Date.now() + START_AT_FUTURE_TOLERANCE_MS
  ) {
    return { ok: false };
  }
  const { data, error } = await client
    .from("time_entries")
    .update({ start_at: new Date(startAtMs).toISOString() })
    .is("end_at", null)
    .select("id");
  if (error || !data || data.length === 0) {
    return { ok: false };
  }
  return { ok: true };
}

/** 確定済み実績を削除する。実行中エントリは対象外 */
export async function deleteTimeEntry(
  client: AppSupabaseClient,
  id: string,
): Promise<TimerResult> {
  if (!isIdentifier(id)) return { ok: false };
  const sessionUser = await getSessionUser(client);
  if (!sessionUser) {
    return { ok: false };
  }
  const { data, error } = await client
    .from("time_entries")
    .delete()
    .eq("id", id)
    .not("end_at", "is", null)
    .select("id");
  if (error || !data || data.length === 0) {
    return { ok: false };
  }
  return { ok: true };
}
