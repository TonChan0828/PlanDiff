"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { stopTimerAction } from "@/lib/timer/actions";
import { formatElapsed } from "@/lib/timer/elapsed";
import { TIMER_MESSAGES as M } from "@/lib/timer/messages";
import type { RunningEntry } from "@/lib/timer/types";
import { useNowSeconds } from "@/lib/timer/use-now-seconds";

export function GlobalTimer({ entry }: { entry: RunningEntry | null }) {
  const router = useRouter();
  const [stopping, setStopping] = useState(false);
  const [stopped, setStopped] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const current = entry && entry.id !== stopped ? entry : null;

  useEffect(() => {
    const refreshVisibleTab = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    document.addEventListener("visibilitychange", refreshVisibleTab);
    return () =>
      document.removeEventListener("visibilitychange", refreshVisibleTab);
  }, [router]);

  async function stop(id: string) {
    if (stopping) return;
    setStopping(true);
    setStopped(id);
    setError(false);
    try {
      const result = await stopTimerAction(id);
      if (!result.ok) {
        setStopped(null);
        setError(true);
      }
      router.refresh();
    } catch {
      setStopped(null);
      setError(true);
    } finally {
      setStopping(false);
    }
  }

  if (!current && !stopping && !error) return null;
  return (
    <header
      aria-label={M.globalTimerHeading}
      className="border-line bg-surface flex min-w-0 flex-col border-b px-3"
    >
      {current ? (
        <div className="flex min-w-0 items-center gap-2 py-1">
          <span
            className="bg-interrupt h-2 w-2 shrink-0 rounded-full"
            aria-hidden
          />
          <span
            className="min-w-0 flex-1 truncate text-sm font-semibold"
            title={current.title}
          >
            {current.title || M.untitled}
          </span>
          <GlobalElapsed startAt={current.startAt} />
          <button
            type="button"
            disabled={stopping}
            onClick={() => stop(current.id)}
            className="bg-danger hover:bg-danger/90 rounded-control min-h-11 min-w-11 shrink-0 px-3 text-sm font-semibold text-white"
          >
            {M.stop}
          </button>
        </div>
      ) : null}
      {stopping ? (
        <span role="status" className="sr-only">
          {M.globalTimerStopping}
        </span>
      ) : null}
      {error ? (
        <p role="alert" className="text-danger py-2 text-sm">
          {M.stopError}
        </p>
      ) : null}
    </header>
  );
}

function GlobalElapsed({ startAt }: { startAt: string }) {
  const now = useNowSeconds();
  return (
    <span
      role="timer"
      aria-label={M.globalTimerElapsed}
      className="shrink-0 font-mono text-sm tabular-nums"
    >
      {now === null ? "0:00:00" : formatElapsed(startAt, new Date(now * 1000))}
    </span>
  );
}
