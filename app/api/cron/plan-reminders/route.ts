import { timingSafeEqual } from "node:crypto";
import { dispatchPlanReminders } from "@/lib/notifications/plan-reminder-dispatch";

export const runtime = "nodejs";
export const maxDuration = 50;

const headers = { "Cache-Control": "no-store" };

function isAuthorized(request: Request): boolean {
  const secret = process.env.PLAN_REMINDER_CRON_SECRET;
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function POST(request: Request): Promise<Response> {
  if (!isAuthorized(request)) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers });
  }

  try {
    const summary = await dispatchPlanReminders(new Date());
    if (summary.failed > 0)
      console.error("notifications.plan_reminder.partial_failure", summary);
    return Response.json(summary, {
      status: summary.failed > 0 ? 503 : 200,
      headers,
    });
  } catch {
    console.error("notifications.plan_reminder.dispatch_failed");
    return Response.json(
      { error: "dispatch_failed" },
      { status: 503, headers },
    );
  }
}
