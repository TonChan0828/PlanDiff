"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getSessionUser } from "@/lib/supabase/session-user";
import {
  deleteTimeEntry,
  startTimer,
  stopTimer,
  updateRunningStart,
  updateTimeEntry,
  type StartTimerInput,
  type TimerResult,
  type UpdateTimeEntryInput,
} from "@/lib/timer/service";

// タイマー操作のServer Action(P2-2)。認証確認 → service → revalidate。
// Google APIは使わない。DB書き込みはここ(サーバー)のみ。

export async function startTimerAction(
  input: StartTimerInput,
): Promise<TimerResult> {
  const supabase = await createClient();
  const sessionUser = await getSessionUser(supabase);
  if (!sessionUser) {
    redirect("/login");
  }
  const result = await startTimer(supabase, input);
  if (result.ok) {
    revalidatePath("/calendar");
    revalidatePath("/track");
  }
  return result;
}

export async function stopTimerAction(
  expectedEntryId?: string,
): Promise<TimerResult> {
  const supabase = await createClient();
  const sessionUser = await getSessionUser(supabase);
  if (!sessionUser) {
    redirect("/login");
  }
  const result =
    expectedEntryId === undefined
      ? await stopTimer(supabase)
      : await stopTimer(supabase, expectedEntryId);
  if (result.ok) {
    revalidatePath("/calendar");
    revalidatePath("/track");
  }
  return result;
}

export async function updateTimeEntryAction(
  id: string,
  input: UpdateTimeEntryInput,
): Promise<TimerResult> {
  const supabase = await createClient();
  const sessionUser = await getSessionUser(supabase);
  if (!sessionUser) {
    redirect("/login");
  }
  const result = await updateTimeEntry(supabase, id, input);
  if (result.ok) {
    revalidatePath("/calendar");
    revalidatePath("/track");
  }
  return result;
}

/** 実行中タイマーの開始時刻を変更する(D-4)。実行中がなければ ok:false */
export async function updateRunningStartAction(
  startAtIso: string,
): Promise<TimerResult> {
  const supabase = await createClient();
  const sessionUser = await getSessionUser(supabase);
  if (!sessionUser) {
    redirect("/login");
  }
  const result = await updateRunningStart(supabase, startAtIso);
  if (result.ok) {
    revalidatePath("/calendar");
    revalidatePath("/track");
  }
  return result;
}

export async function deleteTimeEntryAction(id: string): Promise<TimerResult> {
  const supabase = await createClient();
  const sessionUser = await getSessionUser(supabase);
  if (!sessionUser) {
    redirect("/login");
  }
  const result = await deleteTimeEntry(supabase, id);
  if (result.ok) {
    revalidatePath("/calendar");
    revalidatePath("/track");
  }
  return result;
}
