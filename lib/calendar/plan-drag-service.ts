import "server-only";

import type { DragSaveResult, PlanTimes } from "@/lib/calendar/plan-drag";
import { isRecord, isTimestamp, isUuid } from "@/lib/security/input";
import { getSessionUser } from "@/lib/supabase/session-user";
import type { AppSupabaseClient } from "@/lib/supabase/types";

function validTimes(times: PlanTimes) {
  return (
    isRecord(times) &&
    isTimestamp(times.startAt) &&
    isTimestamp(times.endAt) &&
    Date.parse(times.endAt) > Date.parse(times.startAt)
  );
}

export async function saveDraggedPlan(
  client: AppSupabaseClient,
  id: string,
  before: PlanTimes,
  after: PlanTimes,
  scope: "one" | "following",
): Promise<DragSaveResult> {
  if (
    !isUuid(id) ||
    !validTimes(before) ||
    !validTimes(after) ||
    (scope !== "one" && scope !== "following")
  )
    return "invalid-time";
  if (!(await getSessionUser(client))) return "failed";

  if (scope === "following") {
    const { error, data } = await client.rpc("split_recurring_rule_for_drag", {
      p_event_id: id,
      p_expected_start: before.startAt,
      p_expected_end: before.endAt,
      p_new_start: after.startAt,
      p_new_end: after.endAt,
    });
    if (error) return "failed";
    return data === "ok" ||
      data === "paused" ||
      data === "exception" ||
      data === "linked" ||
      data === "edited" ||
      data === "stale" ||
      data === "invalid-time"
      ? data
      : "failed";
  }

  const { data, error } = await client
    .from("synced_events")
    .update({
      start_at: after.startAt,
      end_at: after.endAt,
      occurrence_edited: true,
      synced_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("source", "app")
    .eq("start_at", before.startAt)
    .eq("end_at", before.endAt)
    .select("id");
  if (error) return "failed";
  return data.length === 1 ? "ok" : "stale";
}
