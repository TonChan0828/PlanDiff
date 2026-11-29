"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { saveDraggedPlan } from "@/lib/calendar/plan-drag-service";
import type { PlanTimes } from "@/lib/calendar/plan-drag";

export async function dragPlanAction(
  id: string,
  before: PlanTimes,
  after: PlanTimes,
  scope: "one" | "following",
) {
  const result = await saveDraggedPlan(
    await createClient(),
    id,
    before,
    after,
    scope,
  );
  if (result === "ok") {
    revalidatePath("/calendar");
    revalidatePath("/track");
    revalidatePath("/summary");
  }
  return result;
}
