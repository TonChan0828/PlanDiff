"use client";

import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { differenceInMinutes, format, parseISO } from "date-fns";
import { jaMinimal as ja } from "@/lib/ui/ja-locale";
import { Play } from "lucide-react";
import {
  startTimerAction,
  stopTimerAction,
  updateRunningStartAction,
} from "@/lib/timer/actions";
import dynamic from "next/dynamic";
import { createAppEventAction } from "@/lib/calendar/actions";

// 編集系パネルは「開いたときだけ」描画されるため、初回ロードから外す(P6-3)
const AppEventPanel = dynamic(() =>
  import("@/components/app-event-panel").then((m) => m.AppEventPanel),
);
const EditStartPanel = dynamic(() =>
  import("@/components/edit-start-panel").then((m) => m.EditStartPanel),
);
import type { AppEventPanelValues } from "@/components/app-event-panel";
import { FreeTimerBar } from "@/components/free-timer-bar";
import { RunningTimerHero } from "@/components/running-timer-hero";
import { CALENDAR_MESSAGES as M } from "@/lib/calendar/messages";
import { formatDurationMinutes } from "@/lib/summary/format";
import { useNowMinuteMs } from "@/lib/time/use-now-minute";
import { TIMER_MESSAGES as T } from "@/lib/timer/messages";
import type { RunningEntry, TimeEntryItem } from "@/lib/timer/types";
import { TRACK_MESSAGES as TR } from "@/lib/track/messages";
import { buildPromotionDefaults } from "@/lib/track/promotion";
import {
  selectQuickStartEvents,
  type QuickStartEvent,
} from "@/lib/track/quick-start";
import { TrackHistoryFilters } from "@/components/track-history-filters";
import { searchHistory } from "@/lib/track/history-action";
import { filterHistory, historyRange } from "@/lib/track/history";
import { groupEntriesByDay } from "@/lib/track/entry-groups";

// 計測画面本体(P2-6)。カレンダーを経由しない計測の実施と当日実績の確認に絞る。
// タイマー操作はカレンダービュー(P2-2/P2-3)と同じ楽観的更新+Server Actionのパターン。
// フリー実績の「予定にする」昇格導線でコアループ(計画→記録→ギャップ)へ還流させる(FR-11)。

interface TrackViewProps {
  /** 表示範囲(今日を含む週±1週間)の予定。抽出はクライアントで行う */
  events: QuickStartEvent[];
  /** 表示範囲内の確定済み実績 */
  timeEntries: TimeEntryItem[];
  /** 実行中タイマー(サーバーで取得した初期状態) */
  runningEntry: RunningEntry | null;
  globalTimer?: boolean;
  history?: { from: string; to: string; entries: TimeEntryItem[] | null };
}

export function TrackView({
  events,
  timeEntries,
  runningEntry,
  history,
  globalTimer = false,
}: TrackViewProps) {
  const router = useRouter();

  // 分単位の現在時刻を購読する(P8-2)。SSR時はnullで、
  // 「今日」「進行中」の判定を含む描画はハイドレーション完了後に行う
  // (SSRのサーバーTZとクライアントTZの不一致を避けるため)。
  // データ取得範囲(表示週±1週間)はサーバー側で広く取っているため、
  // 日付が変わってもこの値の更新だけで正しく絞り込める(router.refreshは不要)
  const nowMinuteMs = useNowMinuteMs();
  const now = useMemo(
    () => (nowMinuteMs === null ? null : new Date(nowMinuteMs)),
    [nowMinuteMs],
  );

  // ---- タイマー: 楽観的更新+Server Action。失敗時はロールバック(P2-2と同パターン) ----
  const [running, setRunning] = useState<RunningEntry | null>(runningEntry);
  const [timerPending, setTimerPending] = useState(false);
  const [timerError, setTimerError] = useState<string | null>(null);

  // router.refresh 等でサーバー状態(props)が更新されたら追従する(render中の派生state調整パターン)
  const [prevRunningEntry, setPrevRunningEntry] = useState(runningEntry);
  if (prevRunningEntry !== runningEntry) {
    setPrevRunningEntry(runningEntry);
    setRunning(runningEntry);
  }

  const startTimer = (googleEventId: string | null, title: string) => {
    if (timerPending) {
      return;
    }
    const previous = running;
    setTimerError(null);
    setTimerPending(true);
    // 楽観的更新(実IDと開始時刻はサーバー確定後に refresh で置き換わる)
    setRunning({
      id: `optimistic-${googleEventId ?? "free"}`,
      title,
      googleEventId,
      startAt: new Date().toISOString(),
    });
    startTimerAction({ googleEventId, title })
      .then((result) => {
        if (result.ok) {
          router.refresh();
        } else {
          setRunning(previous);
          setTimerError(T.startError);
        }
      })
      .catch(() => {
        setRunning(previous);
        setTimerError(T.startError);
      })
      .finally(() => setTimerPending(false));
  };

  const handleStopTimer = () => {
    if (timerPending || !running) {
      return;
    }
    const previous = running;
    setTimerError(null);
    setTimerPending(true);
    setRunning(null);
    stopTimerAction()
      .then((result) => {
        if (result.ok) {
          router.refresh();
        } else {
          setRunning(previous);
          setTimerError(T.stopError);
        }
      })
      .catch(() => {
        setRunning(previous);
        setTimerError(T.stopError);
      })
      .finally(() => setTimerPending(false));
  };

  const handleQuickStartTap = (event: QuickStartEvent) => {
    if (running && running.googleEventId === event.googleEventId) {
      handleStopTimer();
    } else {
      startTimer(event.googleEventId, event.title);
    }
  };

  // ---- 開始時刻変更(D-4): 実行中エントリのstart_atをその場で修正する ----
  const [editingStart, setEditingStart] = useState(false);
  const [startPending, setStartPending] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const handleOpenEditStart = () => {
    setStartError(null);
    setEditingStart(true);
  };

  const handleCloseEditStart = () => {
    if (startPending) {
      return;
    }
    setEditingStart(false);
    setStartError(null);
  };

  const handleSaveStart = (startAtIso: string) => {
    if (startPending) {
      return;
    }
    setStartPending(true);
    setStartError(null);
    updateRunningStartAction(startAtIso)
      .then((result) => {
        if (result.ok) {
          setEditingStart(false);
          router.refresh();
        } else {
          setStartError(T.editStartError);
        }
      })
      .catch(() => setStartError(T.editStartError))
      .finally(() => setStartPending(false));
  };

  // ---- 昇格導線: フリー実績 → アプリ内予定の作成(P2-5のパネル・Server Actionを再利用) ----
  const [promotionInitial, setPromotionInitial] =
    useState<AppEventPanelValues | null>(null);
  const [promotionPending, setPromotionPending] = useState(false);
  const [promotionError, setPromotionError] = useState<string | null>(null);

  const handleOpenPromotion = (entry: TimeEntryItem) => {
    setPromotionError(null);
    setPromotionInitial(buildPromotionDefaults(entry));
  };

  const handleClosePromotion = () => {
    if (promotionPending) {
      return;
    }
    setPromotionInitial(null);
    setPromotionError(null);
  };

  const handleSavePromotion = (values: AppEventPanelValues) => {
    if (promotionPending) {
      return;
    }
    setPromotionPending(true);
    setPromotionError(null);
    createAppEventAction(values)
      .then((result) => {
        if (result.ok) {
          setPromotionInitial(null);
          router.refresh();
        } else {
          setPromotionError(M.eventCreateError);
        }
      })
      .catch(() => setPromotionError(M.eventCreateError))
      .finally(() => setPromotionPending(false));
  };

  const quickStartEvents = now ? selectQuickStartEvents(events, now) : [];
  const [historyDates, setHistoryDates] = useState<{
    from: string;
    to: string;
  } | null>(null);
  const [search, setSearch] = useState<{
    from: string;
    to: string;
    entries: TimeEntryItem[] | null;
  } | null>(null);
  const [keyword, setKeyword] = useState("");
  const [task, setTask] = useState<string | null>(null);
  const [historyPending, setHistoryPending] = useState(false);
  const [searchError, setSearchError] = useState<"range" | "fetch" | null>(
    null,
  );
  const dates = historyDates ?? history;
  const historyEntries = search
    ? search.entries
    : history
      ? history.entries
      : timeEntries;
  const historyError =
    searchError ??
    (historyEntries === null && !historyPending ? "fetch" : null);
  const tasks = useMemo(
    () =>
      [...new Set((historyEntries ?? []).map((entry) => entry.title))].sort(
        (a, b) => a.localeCompare(b, "ja"),
      ),
    [historyEntries],
  );
  const selectedTask = task !== null && tasks.includes(task) ? task : null;
  const filtered = useMemo(
    () => filterHistory(historyEntries ?? [], keyword, selectedTask),
    [historyEntries, keyword, selectedTask],
  );
  const entryGroups = now
    ? groupEntriesByDay(filtered.entries, now, !history)
    : [];

  const refreshAppliedSearch = useEffectEvent(async () => {
    if (!search?.entries || historyPending) return;
    const { from, to } = search;
    try {
      const result = await searchHistory(from, to);
      setSearch((current) =>
        current === search
          ? { from, to, entries: result.ok ? result.entries : null }
          : current,
      );
    } catch {
      setSearch((current) =>
        current === search ? { from, to, entries: null } : current,
      );
    }
  });
  const initialEntries = history?.entries;
  const previousInitialEntries = useRef(initialEntries);
  useEffect(() => {
    if (previousInitialEntries.current === initialEntries) return;
    previousInitialEntries.current = initialEntries;
    void refreshAppliedSearch();
  }, [initialEntries]);

  async function handleHistorySearch() {
    if (!dates || historyPending) return;
    if (!historyRange(dates.from, dates.to, new Date())) {
      setSearchError("range");
      return;
    }
    setHistoryPending(true);
    setSearchError(null);
    try {
      const result = await searchHistory(dates.from, dates.to);
      setSearch({
        from: dates.from,
        to: dates.to,
        entries: result.ok ? result.entries : null,
      });
      if (!result.ok) setSearchError("fetch");
    } catch {
      setSearch({ from: dates.from, to: dates.to, entries: null });
      setSearchError("fetch");
    } finally {
      setHistoryPending(false);
    }
  }

  return (
    <section className="grid gap-6 lg:grid-cols-[minmax(0,1.05fr)_minmax(20rem,0.95fr)] lg:items-start">
      {timerError ? (
        <p
          role="alert"
          className="bg-danger/10 text-danger rounded-lg px-4 py-3 text-sm lg:col-span-2"
        >
          {timerError}
        </p>
      ) : null}

      <div className="flex min-w-0 flex-col gap-6">
        {running ? (
          <RunningTimerHero
            entry={running}
            plan={events.find(
              (event) => event.googleEventId === running.googleEventId,
            )}
            onStop={globalTimer ? undefined : handleStopTimer}
            stopping={timerPending}
            onEditStart={handleOpenEditStart}
          />
        ) : (
          <FreeTimerBar
            onStart={(title) => startTimer(null, title)}
            pending={timerPending}
          />
        )}

        {quickStartEvents.length > 0 ? (
          <div className="flex flex-col gap-2">
            <h2 className="text-ink-muted text-sm font-semibold">
              {TR.quickStartHeading}
            </h2>
            <ul
              aria-label={TR.quickStartHeading}
              className="flex flex-col gap-2"
            >
              {quickStartEvents.map((event) => {
                const isRunning =
                  running?.googleEventId === event.googleEventId;
                const isOngoing =
                  now !== null &&
                  parseISO(event.startAt).getTime() <= now.getTime();
                return (
                  <li key={event.id}>
                    <button
                      type="button"
                      aria-label={
                        isRunning
                          ? T.stopLabel(event.title)
                          : T.startLabel(event.title)
                      }
                      aria-pressed={isRunning}
                      disabled={timerPending}
                      onClick={() => handleQuickStartTap(event)}
                      className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border px-4 py-2 text-left transition-colors disabled:opacity-60 ${
                        isRunning
                          ? "border-brand bg-plan-fill border-2"
                          : "border-plan-border bg-plan-fill hover:bg-brand/15"
                      }`}
                    >
                      <span className="min-w-0">
                        <span className="text-plan-text block truncate text-sm font-medium">
                          {event.title || M.untitled}
                        </span>
                        <span className="text-plan-text/80 block font-mono text-xs tabular-nums">
                          {format(parseISO(event.startAt), "HH:mm")}〜
                          {format(parseISO(event.endAt), "HH:mm")}
                        </span>
                      </span>
                      <span className="text-plan-text shrink-0 text-xs font-semibold">
                        {isRunning
                          ? T.recording
                          : isOngoing
                            ? TR.ongoingBadge
                            : null}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-ink-muted text-sm font-semibold">
            {TR.historyHeading}
          </h2>
          <Link
            href="/calendar"
            className="text-ink-muted hover:text-ink inline-flex min-h-11 items-center text-xs underline underline-offset-2"
          >
            {TR.editHint}
          </Link>
        </div>
        {history && dates ? (
          <TrackHistoryFilters
            from={dates.from}
            to={dates.to}
            keyword={keyword}
            task={selectedTask}
            tasks={tasks}
            error={historyError}
            pending={historyPending}
            onFrom={(from) => setHistoryDates({ from, to: dates.to })}
            onTo={(to) => setHistoryDates({ from: dates.from, to })}
            onKeyword={setKeyword}
            onTask={setTask}
            onSearch={handleHistorySearch}
          />
        ) : null}
        {history &&
        historyEntries !== null &&
        !historyPending &&
        !historyError ? (
          <p
            role="status"
            className="text-ink text-sm font-semibold tabular-nums"
          >
            {TR.historyTotal(formatDurationMinutes(filtered.minutes))}
          </p>
        ) : null}
        {historyError || historyPending ? null : now !== null &&
          entryGroups.length === 0 ? (
          <p className="border-line text-ink-muted rounded-lg border border-dashed px-4 py-6 text-center text-sm">
            {TR.emptyEntries}
          </p>
        ) : (
          entryGroups.map((group) => {
            // 当日は「今日」、過去日は日本語の日付ラベル(例: 7/19(土))
            const dayLabel = group.isToday
              ? TR.todayLabel
              : format(group.date, "M/d(E)", { locale: ja });
            return (
              <div key={group.key} className="flex flex-col gap-2">
                <h3 className="text-ink-muted text-xs font-semibold tabular-nums">
                  {dayLabel}
                </h3>
                <ul aria-label={dayLabel} className="flex flex-col gap-2">
                  {group.entries.map((entry) => {
                    const linked = entry.googleEventId !== null;
                    const minutes = differenceInMinutes(
                      parseISO(entry.endAt),
                      parseISO(entry.startAt),
                    );
                    return (
                      <li
                        key={entry.id}
                        className="border-line bg-surface flex items-center justify-between gap-3 rounded-lg border px-4 py-3"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">
                            {entry.title || M.untitled}
                          </p>
                          <p className="text-ink-muted font-mono text-xs tabular-nums">
                            {format(parseISO(entry.startAt), "HH:mm")}〜
                            {format(parseISO(entry.endAt), "HH:mm")}(
                            {formatDurationMinutes(minutes)})・
                            {linked ? TR.linkedBadge : TR.freeBadge}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          {!linked ? (
                            <button
                              type="button"
                              aria-label={TR.promoteLabel(entry.title)}
                              onClick={() => handleOpenPromotion(entry)}
                              className="border-line hover:bg-ink/5 rounded-control inline-flex min-h-11 items-center justify-center border px-4 text-sm font-medium transition-colors"
                            >
                              {TR.promote}
                            </button>
                          ) : null}
                          {/* 再計測(P5-4): 元実績のスナップショットで新規タイマーを開始する */}
                          <button
                            type="button"
                            aria-label={T.restartLabel(entry.title)}
                            onClick={() =>
                              startTimer(entry.googleEventId, entry.title)
                            }
                            className="border-line text-ink-muted hover:bg-ink/5 inline-flex h-11 w-11 items-center justify-center rounded-lg border transition-colors"
                          >
                            <Play aria-hidden="true" className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })
        )}
      </div>

      {running && editingStart ? (
        <EditStartPanel
          initialStartAt={running.startAt}
          onSave={handleSaveStart}
          onClose={handleCloseEditStart}
          pending={startPending}
          error={startError}
        />
      ) : null}

      {promotionInitial ? (
        <AppEventPanel
          mode="create"
          initial={promotionInitial}
          existingEvents={events}
          onSave={handleSavePromotion}
          onClose={handleClosePromotion}
          pending={promotionPending}
          error={promotionError}
        />
      ) : null}
    </section>
  );
}
