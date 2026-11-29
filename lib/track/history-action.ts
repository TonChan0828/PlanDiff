"use server";

import { createClient } from "@/lib/supabase/server";
import { getSessionUser } from "@/lib/supabase/session-user";
import { readTimezoneCookie } from "@/lib/time/timezone-cookie.server";
import { resolveNowInTimezone } from "@/lib/time/now-in-timezone";
import { fetchHistoryEntries } from "@/lib/timer/entries";
import { historyRange } from "@/lib/track/history";
import type { TimeEntryItem } from "@/lib/timer/types";

export async function searchHistory(
  from: string,
  to: string,
): Promise<{ ok: true; entries: TimeEntryItem[] } | { ok: false }> {
  const range = historyRange(
    from,
    to,
    resolveNowInTimezone(await readTimezoneCookie()),
  );
  if (!range) return { ok: false };
  try {
    const client = await createClient();
    if (!(await getSessionUser(client))) return { ok: false };
    return { ok: true, entries: await fetchHistoryEntries(client, range) };
  } catch {
    return { ok: false };
  }
}
