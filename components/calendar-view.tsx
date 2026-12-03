"use client";

import { NOTIFICATION_MESSAGES as N } from "@/lib/notifications/messages";
import { usePlanDrag } from "@/lib/calendar/use-plan-drag";
import { dragPlanAction } from "@/lib/calendar/plan-drag-action";
import { followingRuleTimes, type PlanTimes } from "@/lib/calendar/plan-drag";
import { findOverlappingEvents } from "@/lib/calendar/overlap";
import { PlanDragPanel, planDragLabel } from "@/components/plan-drag-panel";
import { monthRange } from "@/lib/calendar/month";
import { CalendarMonth } from "@/components/calendar-month";
import { formatDurationMinutes } from "@/lib/summary/format";

import {
  capLongEntries,
  type LongEntryDisplay,
} from "@/lib/calendar/long-entry";

import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";

// 編集系パネルは「開いたときだけ」描画されるため、初回ロードから外す(P6-3)。
// これらが引きずる DateTimeStepper も同時に遅延化される。
const AppEventPanel = dynamic(() =>
  import("@/components/app-event-panel").then((m) => m.AppEventPanel),
);
const EditEntryPanel = dynamic(() =>
  import("@/components/edit-entry-panel").then((m) => m.EditEntryPanel),
);
const EditStartPanel = dynamic(() =>
  import("@/components/edit-start-panel").then((m) => m.EditStartPanel),
);
const RecurringEditChoicePanel = dynamic(() =>
  import("@/components/recurring-edit-choice-panel").then(
    (m) => m.RecurringEditChoicePanel,
  ),
);
const RecurringRulePanel = dynamic(() =>
  import("@/components/recurring-rule-panel").then((m) => m.RecurringRulePanel),
);
import {
  differenceInMinutes,
  format,
  isSameDay,
  parseISO,
  startOfDay,
  startOfWeek,
  startOfMonth,
} from "date-fns";
import { jaMinimal as ja } from "@/lib/ui/ja-locale";
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Loader2,
  PanelRight,
  Play,
} from "lucide-react";
import {
  createAppEventAction,
  createRecurringRuleAction,
  deleteAppEventAction,
  deleteRecurringOccurrenceAction,
  deleteRecurringRuleAction,
  disableRuleLearningAction,
  updateAppEventAction,
  updateRecurringRuleAction,
} from "@/lib/calendar/actions";
import {
  deleteTimeEntryAction,
  startTimerAction,
  stopTimerAction,
  updateRunningStartAction,
  updateTimeEntryAction,
} from "@/lib/timer/actions";
import type {
  AppEventPanelValues,
  RecurringSubmitValues,
} from "@/components/app-event-panel";
import {
  CalendarContextPanel,
  type CalendarContextTab,
} from "@/components/calendar-context-panel";
import type {
  EditEntryPanelEntry,
  EditEntrySaveInput,
} from "@/components/edit-entry-panel";
import { FreeTimerBar } from "@/components/free-timer-bar";
import {
  GoogleConnectionBanner,
  type GoogleConnectionStatus,
} from "@/components/google-connection-banner";
import type { RecurringRulePanelValues } from "@/components/recurring-rule-panel";
import { RulePauseReview } from "@/components/rule-pause-review";
import { RuleAdjustmentBanner } from "@/components/rule-adjustment-banner";
import { RunningTimerBar } from "@/components/running-timer-bar";
import {
  hasEventOnDay,
  layoutDayEvents,
  type CalendarBlock,
  type CalendarBlockInput,
} from "@/lib/calendar/layout";
import { CALENDAR_MESSAGES as M } from "@/lib/calendar/messages";
import {
  isRecurringEventId,
  parseRecurringEventId,
  type RecurringRuleSummary,
  type RuleAdjustmentNotice,
  type RulePauseSuggestion,
} from "@/lib/calendar/recurring-id";
import {
  buildCalendarPath,
  parseDateParam,
  shiftDate,
  toDateParam,
  weekDaysOf,
  type CalendarViewMode,
} from "@/lib/calendar/view-date";
import { computeSyncRange } from "@/lib/google/sync-range";
import { useNowMinuteMs } from "@/lib/time/use-now-minute";
import { actualBlockInputs, type ActualBlockInput } from "@/lib/timer/blocks";
import {
  computeActualGaps,
  type ActualGapInfo,
  type ActualGapInput,
  type PlanEventForGap,
} from "@/lib/timer/gap";
import { TIMER_MESSAGES as T } from "@/lib/timer/messages";
import type { RunningEntry, TimeEntryItem } from "@/lib/timer/types";

// カレンダービュー本体(P2-1/P2-2)。日/週タイムライン+ナビゲーション+同期トリガ+タイマー操作。
// FR-06のオーバーレイ規約を先取りし、予定=左55%レーンに薄い塗り、実績=右45%レーンに濃い塗りで置く。
// 予定ブロックのタップでタイマーを開始/停止する(楽観的更新。確定はServer Action)。

export type CalendarViewEvent = CalendarBlockInput & {
  /** タイマー(time_entries)と紐づく予定キー(Google予定ID or "app:<uuid>") */
  googleEventId: string;
  /** 予定の由来。'app' はアプリ内作成(編集・削除可)。省略時は 'google' 扱い(P2-5) */
  source?: "google" | "app";
  memo?: string;
};

const HOUR_PX = 56; // 1時間の高さ(375pxの1画面に約8時間)
// 実績ブロック上の再計測ボタン(P5-4)は、描画高さがこれ未満(30分未満)だと
// タップ領域を確保できないため表示しない(コンテキストパネルが代替導線)
const RESTART_MIN_BLOCK_PX = 28;
const DAY_MINUTES = 24 * 60;
const PLAN_LANE_PERCENT = 55; // 予定レーン(左寄せ)の幅
const ACTUAL_LANE_PERCENT = 45; // 実績レーン(右寄せ)の幅
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function createEventInitial(selectedDate: Date | null): AppEventPanelValues {
  const current = new Date();
  const baseDay = selectedDate ?? startOfDay(current);
  const start = new Date(
    baseDay.getFullYear(),
    baseDay.getMonth(),
    baseDay.getDate(),
    Math.min(current.getHours() + 1, 22),
    0,
    0,
    0,
  );
  return {
    title: "",
    startAt: start.toISOString(),
    endAt: new Date(start.getTime() + 60 * 60 * 1000).toISOString(),
  };
}

interface CalendarViewProps {
  events: CalendarViewEvent[];
  /** 表示範囲内の確定済み実績 */
  timeEntries?: TimeEntryItem[];
  /** 実行中タイマー(サーバーで取得した初期状態) */
  runningEntry?: RunningEntry | null;
  viewParam?: string;
  dateParam?: string;
  reminderEventKey?: string;
  /** Googleカレンダー連携済みか(サーバーで取得した初期状態。任意連携のためfalseでも表示は継続する) */
  googleConnected?: boolean;
  /** Google連携機能が有効か(凍結フラグ。falseなら同期・更新ボタン・バナーを出さない。P2-5) */
  googleEnabled?: boolean;
  /** 本人の繰り返し予定ルール一覧(P5-1)。「繰り返し全体」編集モードの初期値に使う */
  recurringRules?: RecurringRuleSummary[];
  /** 実績からの予定提案(P5-2)の元データ(表示週開始前4週の完了実績) */
  /** null は実績の取得失敗(提案セクションを出さない) */
  suggestionEntries?: TimeEntryItem[] | null;
  /** 提案経由の定期予定の自動学習補正(P10-1)で今回のロードで変更があった分の通知 */
  ruleAdjustments?: RuleAdjustmentNotice[];
  pauseSuggestions?: RulePauseSuggestion[];
  reviewNow?: string;
  /** オンボーディング完了直後など、初回描画で予定作成パネルを開く */
  startCreating?: boolean;
  monthFailed?: boolean;
}

export function CalendarView({
  events,
  timeEntries = [],
  runningEntry = null,
  viewParam,
  dateParam,
  reminderEventKey,
  googleConnected = true,
  googleEnabled = true,
  recurringRules = [],
  suggestionEntries = [],
  ruleAdjustments = [],
  pauseSuggestions = [],
  reviewNow,
  startCreating = false,
  monthFailed = false,
}: CalendarViewProps) {
  const router = useRouter();

  // 分単位の現在時刻を購読する(P8-1)。SSR時はnullで、
  // 「今日」や時刻位置に依存する描画はハイドレーション完了後に行う
  // (SSRのサーバーTZとクライアントTZの不一致を避けるため)
  const nowMinuteMs = useNowMinuteMs();
  const now = useMemo(
    () => (nowMinuteMs === null ? null : new Date(nowMinuteMs)),
    [nowMinuteMs],
  );
  // 分tickでは日付参照を変えず、日付またぎのときだけ更新する(P16-ui)。
  const todayMs = now ? startOfDay(now).getTime() : null;
  const today = useMemo(
    () => (todayMs === null ? null : new Date(todayMs)),
    [todayMs],
  );

  const view: CalendarViewMode =
    viewParam === "week" || viewParam === "month" ? viewParam : "day";
  // dateパラメータが妥当ならTZに依存せず確定する。省略・不正時はクライアントの「今日」。
  // 「dateなし=今日を見ている」ため、0時をまたぐと自動的に翌日へ切り替わる(P8-1)
  const explicitDate = useMemo(() => parseDateParam(dateParam), [dateParam]);
  const selectedDate = explicitDate ?? today;
  const [contextOpen, setContextOpen] = useState(false);
  const [contextTab, setContextTab] = useState<CalendarContextTab>("day");

  // ---- 表示の反映待ち(P12-1) ----
  // router.push / router.refresh は重い page.tsx を丸ごと再実行させるため数秒かかる。
  // その往復中を viewPending で表し、ナビ系ボタンの disabled とグリッドの減光に使う
  const [viewPending, startViewTransition] = useTransition();

  // update() の戻り値を await するのは、router.push/refresh が void を返す本番でも
  // React 19 の非同期トランジションとして扱わせ、RSCの再取得がコミットされるまで
  // viewPending を真に保つため。Server Action の失敗は各ハンドラの .catch が
  // ユーザー向けエラーとして表示するため、ここでは握らず素通しする
  const startViewUpdate = (update: () => void | Promise<unknown>) => {
    startViewTransition(async () => {
      await update();
    });
  };

  // ---- 同期(P1-2の挙動を維持): マウント時+表示週の変化+手動リフレッシュ ----
  // 凍結フラグOFF(googleEnabled=false)時は同期を一切行わない(P2-5)
  const [syncing, setSyncing] = useState(googleEnabled);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [syncNonce, setSyncNonce] = useState(0);
  // Google未連携/連携失効は強制遷移させず、バナー表示のみで通常描画を継続する(仕様書P1-3)
  const [connectionStatus, setConnectionStatus] = useState<
    GoogleConnectionStatus | "connected"
  >(googleConnected ? "connected" : "not_connected");
  const monthMode = view === "month";
  const weekKey = selectedDate
    ? toDateParam(
        monthMode
          ? startOfMonth(selectedDate)
          : startOfWeek(selectedDate, { weekStartsOn: 1 }),
      )
    : null;

  useEffect(() => {
    if (!googleEnabled || !weekKey) {
      return;
    }
    let cancelled = false;

    const applyFailure = () => {
      if (cancelled) {
        return;
      }
      setErrorMessage(M.syncError);
      setSyncing(false);
    };

    fetch("/api/calendar/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      // weekKey(その週の月曜)から表示週±1週間を計算する
      body: JSON.stringify(
        monthMode
          ? monthRange(parseDateParam(weekKey)!)
          : computeSyncRange(parseDateParam(weekKey)!),
      ),
    })
      .then(async (response) => {
        if (cancelled) {
          return;
        }
        if (response.ok) {
          setSyncing(false);
          setConnectionStatus("connected");
          router.refresh();
          return;
        }
        if (response.status === 401) {
          if (cancelled) {
            return;
          }
          const body = (await response.json().catch(() => null)) as {
            error?: string;
          } | null;
          setSyncing(false);
          setConnectionStatus(
            body?.error === "reauthorize" ? "reauthorize" : "not_connected",
          );
          return;
        }
        applyFailure();
      })
      .catch(applyFailure);

    return () => {
      cancelled = true;
    };
  }, [router, weekKey, syncNonce, googleEnabled, monthMode]);

  // ---- 日付またぎ(P8-1): 表示日が翌日へ動いたらサーバーデータを取り直す ----
  // props の events / timeEntries は前日基準の取得結果のまま。同一週内の日跨ぎでは
  // 上の同期effect(weekKey依存)が走らないため、ここで1日1回だけ refresh する
  const todayKey = today ? toDateParam(today) : null;
  const lastTodayKey = useRef<string | null>(null);
  useEffect(() => {
    if (todayKey === null) {
      return;
    }
    // 初回の null → 値 はハイドレーションなので取り直さない
    if (lastTodayKey.current === null) {
      lastTodayKey.current = todayKey;
      return;
    }
    if (lastTodayKey.current === todayKey) {
      return;
    }
    lastTodayKey.current = todayKey;
    router.refresh();
  }, [todayKey, router]);

  // ---- 初期スクロール: 8:00付近(今日で現在時刻が8時以降なら現在時刻−1時間) ----
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    const current = new Date();
    const targetHour = Math.max(current.getHours() - 1, 8);
    container.scrollTop = Math.min(targetHour, 16) * HOUR_PX;
  }, [view]);

  const handleNavigate = (direction: "prev" | "next") => {
    if (selectedDate) {
      startViewUpdate(() =>
        router.push(
          buildCalendarPath(
            view,
            shiftDate(view, selectedDate, direction),
            today,
          ),
        ),
      );
    }
  };
  const handleToday = () => {
    startViewUpdate(() =>
      router.push(buildCalendarPath(view, today ?? new Date(), today)),
    );
  };
  const handleViewChange = (mode: CalendarViewMode) => {
    if (selectedDate) {
      startViewUpdate(() =>
        router.push(buildCalendarPath(mode, selectedDate, today)),
      );
    }
  };
  const handleRefresh = () => {
    setSyncing(true);
    setErrorMessage(null);
    setSyncNonce((nonce) => nonce + 1);
  };

  // ---- タイマー(P2-2): 楽観的更新+Server Action。失敗時はロールバック ----
  const [running, setRunning] = useState<RunningEntry | null>(runningEntry);
  const [timerPending, setTimerPending] = useState(false);
  const [timerError, setTimerError] = useState<string | null>(null);

  // router.refresh 等でサーバー状態(props)が更新されたら追従する(render中の派生state調整パターン)
  const [prevRunningEntry, setPrevRunningEntry] = useState(runningEntry);
  if (prevRunningEntry !== runningEntry) {
    setPrevRunningEntry(runningEntry);
    setRunning(runningEntry);
  }

  const startTimerOptimistic = (
    googleEventId: string | null,
    title: string,
    optimisticId: string,
  ) => {
    if (timerPending) {
      return;
    }
    const previous = running;
    setTimerError(null);
    setTimerPending(true);
    // 楽観的更新(実IDと開始時刻はサーバー確定後に refresh で置き換わる)
    setRunning({
      id: optimisticId,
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

  const handleStartTimer = (event: CalendarViewEvent) => {
    startTimerOptimistic(
      event.googleEventId,
      event.title,
      `optimistic-${event.googleEventId}`,
    );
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

  const handleStartFreeTimer = (title: string) => {
    startTimerOptimistic(null, title, "optimistic-free");
  };

  // 実績からの再計測(P5-4): 元実績のスナップショット(googleEventId・title)で新規開始する
  const handleRestartEntry = (entry: {
    googleEventId: string | null;
    title: string;
  }) => {
    startTimerOptimistic(
      entry.googleEventId,
      entry.title,
      "optimistic-restart",
    );
  };

  const reminderEvent = reminderEventKey
    ? events.find(
        (event) =>
          event.id === reminderEventKey ||
          event.googleEventId === reminderEventKey,
      )
    : undefined;
  const reminderIsRunning =
    running?.googleEventId === reminderEvent?.googleEventId;

  const handleBlockTap = (event: CalendarViewEvent) => {
    if (running && running.googleEventId === event.googleEventId) {
      handleStopTimer();
    } else {
      handleStartTimer(event);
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

  // ---- アプリ内予定の作成・編集・削除(P2-5): 楽観的更新はせずServer Action成功後にrefresh ----
  type EventPanelState =
    | { mode: "create"; initial: AppEventPanelValues }
    | {
        mode: "edit";
        eventId: string;
        googleEventId: string;
        initial: AppEventPanelValues;
      }
    | {
        mode: "choice";
        eventId: string;
        googleEventId: string;
        initial: AppEventPanelValues;
        ruleId: string;
      }
    | { mode: "rule-edit"; ruleId: string };
  const [eventPanel, setEventPanel] = useState<EventPanelState | null>(null);
  const [eventPending, setEventPending] = useState(false);
  const [eventError, setEventError] = useState<string | null>(null);
  const autoCreateHandled = useRef(false);

  useEffect(() => {
    if (!startCreating || !selectedDate || autoCreateHandled.current) {
      return;
    }
    autoCreateHandled.current = true;
    setEventPanel({
      mode: "create",
      initial: createEventInitial(selectedDate),
    });
  }, [selectedDate, startCreating]);

  // 作成モードの初期値: 選択中の日付で「次の正時から1時間」(例: 14:23 → 15:00〜16:00)
  const handleOpenCreateEvent = () => {
    setEventError(null);
    setEventPanel({
      mode: "create",
      initial: createEventInitial(selectedDate),
    });
  };

  const handleOpenEditEvent = (event: CalendarViewEvent) => {
    if (viewPending) return;
    // モバイル一覧(z-30)が編集パネルを覆わないよう先に閉じる(P16-ui)。
    setContextOpen(false);
    setEventError(null);
    const initial: AppEventPanelValues = {
      title: event.title,
      memo: event.memo,
      startAt: event.startAt,
      endAt: event.endAt,
    };
    const parsed = isRecurringEventId(event.googleEventId)
      ? parseRecurringEventId(event.googleEventId)
      : null;
    if (parsed) {
      setEventPanel({
        mode: "choice",
        eventId: event.id,
        googleEventId: event.googleEventId,
        initial,
        ruleId: parsed.ruleId,
      });
      return;
    }
    setEventPanel({
      mode: "edit",
      eventId: event.id,
      googleEventId: event.googleEventId,
      initial,
    });
  };

  // 定期予定(P5-1): 「この予定のみ」→単発編集モードへ、「繰り返し全体」→ルール編集モードへ
  const handleChooseOccurrence = () => {
    if (!eventPanel || eventPanel.mode !== "choice") {
      return;
    }
    setEventPanel({
      mode: "edit",
      eventId: eventPanel.eventId,
      googleEventId: eventPanel.googleEventId,
      initial: eventPanel.initial,
    });
  };

  const handleChooseSeries = () => {
    if (!eventPanel || eventPanel.mode !== "choice") {
      return;
    }
    setEventPanel({ mode: "rule-edit", ruleId: eventPanel.ruleId });
  };

  const handleCloseEventPanel = () => {
    if (eventPending) {
      return;
    }
    setEventPanel(null);
    setEventError(null);
  };

  const handleSaveEvent = (values: AppEventPanelValues) => {
    if (
      !eventPanel ||
      eventPending ||
      (eventPanel.mode !== "create" && eventPanel.mode !== "edit")
    ) {
      return;
    }
    const failureMessage =
      eventPanel.mode === "create" ? M.eventCreateError : M.eventUpdateError;
    setEventPending(true);
    setEventError(null);
    const action =
      eventPanel.mode === "create"
        ? createAppEventAction(values)
        : updateAppEventAction(eventPanel.eventId, values);
    action
      .then((result) => {
        if (result.ok) {
          setEventPanel(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEventError(failureMessage);
        }
      })
      .catch(() => setEventError(failureMessage))
      .finally(() => setEventPending(false));
  };

  const handleDeleteEvent = () => {
    if (!eventPanel || eventPanel.mode !== "edit" || eventPending) {
      return;
    }
    setEventPending(true);
    setEventError(null);
    // rec: 予定(この回のみ削除)は例外記録+行削除、それ以外は従来どおりの削除(P5-1)
    const action = isRecurringEventId(eventPanel.googleEventId)
      ? deleteRecurringOccurrenceAction(eventPanel.eventId)
      : deleteAppEventAction(eventPanel.eventId);
    action
      .then((result) => {
        if (result.ok) {
          setEventPanel(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEventError(M.eventDeleteError);
        }
      })
      .catch(() => setEventError(M.eventDeleteError))
      .finally(() => setEventPending(false));
  };

  // 定期予定(P5-1): 作成時の繰り返しルール保存
  const handleSaveRecurringRule = (values: RecurringSubmitValues) => {
    if (!eventPanel || eventPanel.mode !== "create" || eventPending) {
      return;
    }
    setEventPending(true);
    setEventError(null);
    createRecurringRuleAction(values)
      .then((result) => {
        if (result.ok) {
          setEventPanel(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEventError(M.recurrenceCreateError);
        }
      })
      .catch(() => setEventError(M.recurrenceCreateError))
      .finally(() => setEventPending(false));
  };

  // 定期予定(P5-1): 「繰り返し全体」編集の保存・削除
  const handleSaveRuleEdit = (values: RecurringRulePanelValues) => {
    if (!eventPanel || eventPanel.mode !== "rule-edit" || eventPending) {
      return;
    }
    const rule = recurringRules.find((r) => r.id === eventPanel.ruleId);
    if (!rule) {
      return;
    }
    setEventPending(true);
    setEventError(null);
    updateRecurringRuleAction(rule.id, {
      title: values.title,
      ...(values.memo === undefined ? {} : { memo: values.memo }),
      pattern: values.pattern,
      weekdays: values.weekdays,
      startTime: values.startTime,
      endTime: values.endTime,
      timezone: rule.timezone,
      startsOn: rule.startsOn,
      endsOn: values.endsOn,
    })
      .then((result) => {
        if (result.ok) {
          setEventPanel(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEventError(M.recurrenceUpdateError);
        }
      })
      .catch(() => setEventError(M.recurrenceUpdateError))
      .finally(() => setEventPending(false));
  };

  const handleDeleteRule = () => {
    if (!eventPanel || eventPanel.mode !== "rule-edit" || eventPending) {
      return;
    }
    setEventPending(true);
    setEventError(null);
    deleteRecurringRuleAction(eventPanel.ruleId)
      .then((result) => {
        if (result.ok) {
          setEventPanel(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEventError(M.recurrenceDeleteError);
        }
      })
      .catch(() => setEventError(M.recurrenceDeleteError))
      .finally(() => setEventPending(false));
  };

  // 提案経由の定期予定の自動学習補正(P10-1): 停止トグル。パネル側で完結する結果だけ返す
  const handleDisableLearning = () => {
    if (!eventPanel || eventPanel.mode !== "rule-edit") {
      return Promise.resolve({ ok: false });
    }
    return disableRuleLearningAction(eventPanel.ruleId);
  };

  // ---- 実績の手動編集(P2-4): 確定済み実績のみ対象。楽観的更新はせずServer Action成功後にrefresh ----
  const [editingEntry, setEditingEntry] = useState<EditEntryPanelEntry | null>(
    null,
  );
  const [editPending, setEditPending] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const handleEditActual = (block: ActualBlockInput) => {
    if (!block.editable) {
      return;
    }
    setEditError(null);
    setEditingEntry({
      id: block.id,
      title: block.title,
      googleEventId: block.googleEventId,
      startAt: block.startAt,
      endAt: block.endAt,
    });
  };

  const handleEditTimeEntry = (entry: TimeEntryItem) => {
    setContextOpen(false);
    setEditError(null);
    setEditingEntry({
      id: entry.id,
      title: entry.title,
      googleEventId: entry.googleEventId,
      startAt: entry.startAt,
      endAt: entry.endAt,
    });
  };

  const handleCloseEdit = () => {
    if (editPending) {
      return;
    }
    setEditingEntry(null);
    setEditError(null);
  };

  const handleSaveEdit = (input: EditEntrySaveInput) => {
    if (!editingEntry || editPending) {
      return;
    }
    setEditPending(true);
    setEditError(null);
    updateTimeEntryAction(editingEntry.id, input)
      .then((result) => {
        if (result.ok) {
          setEditingEntry(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEditError(T.updateError);
        }
      })
      .catch(() => setEditError(T.updateError))
      .finally(() => setEditPending(false));
  };

  const handleDeleteEditing = () => {
    if (!editingEntry || editPending) {
      return;
    }
    setEditPending(true);
    setEditError(null);
    deleteTimeEntryAction(editingEntry.id)
      .then((result) => {
        if (result.ok) {
          setEditingEntry(null);
          startViewUpdate(() => router.refresh());
        } else {
          setEditError(T.deleteError);
        }
      })
      .catch(() => setEditError(T.deleteError))
      .finally(() => setEditPending(false));
  };

  // 実績レーンの入力(確定済み+実行中)。実行中ブロックは現在時刻に依存するためハイドレーション後のみ。
  // 基準は useNowMinuteMs が返す分単位の値。Date をそのまま使うとレンダーのたびに参照が変わり
  // DayColumn のメモ化が効かないため(ブロック高さの差は1分未満=1px未満。P6-3)
  const [draggedPlan, setDraggedPlan] = useState<{
    event: CalendarViewEvent;
    times: PlanTimes;
  } | null>(null);
  const [dragError, setDragError] = useState<string | null>(null);
  const [dragPending, setDragPending] = useState(false);
  const draggedRecurring = draggedPlan
    ? parseRecurringEventId(draggedPlan.event.googleEventId)
    : null;
  const draggedRule = draggedRecurring
    ? recurringRules.find((rule) => rule.id === draggedRecurring.ruleId)
    : null;

  function handlePlanDrop(event: CalendarViewEvent, times: PlanTimes) {
    setDraggedPlan({ event, times });
    setDragError(null);
  }

  async function handleSaveDrag(scope: "one" | "following") {
    if (!draggedPlan || dragPending) return;
    setDragError(null);
    setDragPending(true);
    try {
      const { event, times } = draggedPlan;
      const result = await dragPlanAction(
        event.id,
        { startAt: event.startAt, endAt: event.endAt },
        times,
        scope,
      );
      if (result === "ok") {
        setDraggedPlan(null);
        startViewUpdate(() => router.refresh());
      } else {
        const reasons = {
          paused: M.planDragPaused,
          exception: M.planDragException,
          linked: M.planDragLinked,
          edited: M.planDragEdited,
          stale: M.planDragStale,
          "invalid-time": M.planDragInvalidSeries,
          failed: M.planDragFailed,
        };
        setDragError(reasons[result]);
      }
    } catch {
      setDragError(M.planDragFailed);
    } finally {
      setDragPending(false);
    }
  }

  const actualInputs = useMemo(
    () =>
      actualBlockInputs(
        timeEntries,
        nowMinuteMs !== null ? running : null,
        nowMinuteMs !== null ? new Date(nowMinuteMs) : new Date(0),
      ),
    [timeEntries, running, nowMinuteMs],
  );

  const days = useMemo(
    () =>
      selectedDate
        ? view === "week"
          ? weekDaysOf(selectedDate)
          : [selectedDate]
        : [],
    [selectedDate, view],
  );
  const rangeLabel = selectedDate
    ? view === "week"
      ? `${format(days[0]!, "yyyy年M月d日", { locale: ja })}〜${format(days[6]!, "M月d日", { locale: ja })}`
      : format(
          selectedDate,
          view === "month" ? "yyyy年M月" : "yyyy年M月d日(E)",
          { locale: ja },
        )
    : "";
  // 判定のためだけに全日ぶんのレイアウト計算を実行して捨てないよう、
  // 重なり判定だけの軽量版を使う(P6-3)
  const rangeIsEmpty =
    days.length > 0 && days.every((day) => !hasEventOnDay(events, day));

  return (
    <div className="flex min-h-0 flex-1 gap-4">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label={M.navPrev}
                onClick={() => handleNavigate("prev")}
                disabled={viewPending}
                className="border-line hover:bg-ink/5 rounded-control inline-flex min-h-11 min-w-11 items-center justify-center border text-sm transition-colors disabled:opacity-50"
              >
                <ChevronLeft aria-hidden="true" className="h-5 w-5" />
              </button>
              <button
                type="button"
                onClick={handleToday}
                disabled={viewPending}
                className="border-line hover:bg-ink/5 rounded-control inline-flex min-h-11 items-center justify-center border px-3 text-sm font-medium transition-colors disabled:opacity-50"
              >
                {M.navToday}
              </button>
              <button
                type="button"
                aria-label={M.navNext}
                onClick={() => handleNavigate("next")}
                disabled={viewPending}
                className="border-line hover:bg-ink/5 rounded-control inline-flex min-h-11 min-w-11 items-center justify-center border text-sm transition-colors disabled:opacity-50"
              >
                <ChevronRight aria-hidden="true" className="h-5 w-5" />
              </button>
            </div>
            <div className="flex min-w-0 items-center gap-1.5">
              {viewPending ? (
                <>
                  <Loader2
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
                  />
                  <span role="status" aria-live="polite" className="sr-only">
                    {M.viewUpdatingLabel}
                  </span>
                </>
              ) : null}
              <p className="truncate font-mono text-sm font-medium tabular-nums">
                {rangeLabel}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            <div
              role="group"
              aria-label="表示切替"
              className="border-line flex overflow-hidden rounded-lg border"
            >
              {(["day", "week", "month"] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={view === mode}
                  onClick={() => handleViewChange(mode)}
                  disabled={viewPending}
                  className={`inline-flex min-h-11 items-center justify-center px-3.5 text-sm font-medium transition-colors disabled:opacity-50 ${
                    view === mode ? "bg-brand text-brand-ink" : "hover:bg-ink/5"
                  }`}
                >
                  {mode === "day"
                    ? M.viewDay
                    : mode === "week"
                      ? M.viewWeek
                      : M.viewMonth}
                </button>
              ))}
            </div>
            {googleEnabled ? (
              <button
                type="button"
                onClick={handleRefresh}
                disabled={syncing}
                className="border-line hover:bg-ink/5 rounded-control inline-flex min-h-11 items-center justify-center border px-3 text-sm font-medium transition-colors disabled:opacity-50"
              >
                {syncing ? M.syncing : M.refresh}
              </button>
            ) : null}
            {view !== "month" ? (
              <button
                type="button"
                aria-label={M.contextOpen}
                title={M.contextOpen}
                onClick={() => setContextOpen(true)}
                disabled={viewPending}
                className="border-line text-ink-muted hover:bg-ink/5 rounded-control inline-flex min-h-11 min-w-11 items-center justify-center border lg:hidden"
              >
                <PanelRight aria-hidden="true" className="h-5 w-5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={handleOpenCreateEvent}
              className="bg-brand text-brand-ink hover:bg-brand/90 rounded-control inline-flex min-h-11 items-center justify-center px-3.5 text-sm font-medium transition-colors"
            >
              <CalendarPlus aria-hidden="true" className="mr-1.5 h-4 w-4" />
              {M.eventAdd}
            </button>
          </div>
        </div>

        {errorMessage ? (
          <p
            role="alert"
            className="bg-danger/10 text-danger rounded-lg px-4 py-3 text-sm"
          >
            {errorMessage}
          </p>
        ) : null}

        {timerError ? (
          <p
            role="alert"
            className="bg-danger/10 text-danger rounded-lg px-4 py-3 text-sm"
          >
            {timerError}
          </p>
        ) : null}

        {googleEnabled && connectionStatus !== "connected" ? (
          <GoogleConnectionBanner status={connectionStatus} />
        ) : null}

        <RuleAdjustmentBanner notices={ruleAdjustments} />
        {reviewNow ? (
          <RulePauseReview
            suggestions={pauseSuggestions}
            rules={recurringRules}
            now={reviewNow}
          />
        ) : null}

        {view === "day" && reminderEvent ? (
          <section
            aria-label={N.planReminderTitle}
            className="border-line bg-surface flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3"
          >
            <p className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
              {reminderEvent.title}
            </p>
            <button
              type="button"
              disabled={timerPending}
              onClick={() => handleBlockTap(reminderEvent)}
              className="border-line hover:bg-ink/5 rounded-control min-h-11 border px-3 text-sm font-medium"
            >
              {reminderIsRunning
                ? N.planReminderStopTimer
                : N.planReminderOpenTimer}
            </button>
          </section>
        ) : null}

        {view === "day" && selectedDate && now ? (
          <WeekStrip
            selectedDate={selectedDate}
            today={now}
            pending={viewPending}
            onSelect={(day) =>
              startViewUpdate(() =>
                router.push(buildCalendarPath("day", day, today)),
              )
            }
          />
        ) : null}

        {view === "month" ? (
          selectedDate ? (
            <CalendarMonth
              selected={selectedDate}
              today={today}
              plans={events}
              actuals={timeEntries}
              failed={monthFailed}
              onRetry={() => startViewUpdate(() => router.refresh())}
              onSelect={(day) =>
                startViewUpdate(() =>
                  router.push(buildCalendarPath("day", day, today)),
                )
              }
            />
          ) : null
        ) : (
          <div
            ref={scrollRef}
            data-testid="calendar-grid"
            aria-busy={viewPending}
            // 反映待ちの間は古いデータが残るため、誤タップでタイマーが動かないよう操作を止める(P12-1)
            className={`border-line bg-surface relative min-h-64 flex-1 overflow-auto rounded-lg border transition-opacity duration-150 ${
              viewPending ? "pointer-events-none opacity-60" : ""
            }`}
          >
            {view === "week" && selectedDate ? (
              <div className="bg-surface sticky top-0 z-20 grid min-w-[52rem] grid-cols-[2.5rem_repeat(7,minmax(0,1fr))] gap-px border-b pr-1 xl:min-w-0">
                <div className="bg-surface sticky left-0" aria-hidden="true" />
                {days.map((day) => {
                  const isSelected = isSameDay(day, selectedDate);
                  const isToday = Boolean(now && isSameDay(day, now));
                  return (
                    <button
                      key={toDateParam(day)}
                      type="button"
                      data-week-day-header
                      aria-pressed={isSelected}
                      aria-current={isToday ? "date" : undefined}
                      aria-label={format(day, "M月d日(E)", { locale: ja })}
                      onClick={() =>
                        startViewUpdate(() =>
                          router.push(buildCalendarPath("week", day, today)),
                        )
                      }
                      disabled={viewPending}
                      className={`flex min-h-11 w-full flex-col items-center justify-center rounded-md border py-1 text-xs transition-colors disabled:opacity-50 ${
                        isSelected
                          ? "border-brand bg-brand text-brand-ink font-semibold"
                          : isToday
                            ? "border-brand/50 font-semibold"
                            : "text-ink-muted hover:bg-ink/5 border-transparent"
                      }`}
                    >
                      <span>{format(day, "E", { locale: ja })}</span>
                      <span className="font-mono tabular-nums">
                        {format(day, "d")}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
            {rangeIsEmpty ? (
              <div
                className={`pointer-events-none sticky left-12 z-10 flex h-0 w-fit flex-col gap-1 ${
                  view === "week" ? "top-14" : "top-3"
                }`}
              >
                <p className="text-ink-muted text-sm">{M.empty}</p>
                <p className="text-ink-muted text-sm">{M.emptyAddHint}</p>
              </div>
            ) : null}
            <div
              className={`grid ${
                view === "week"
                  ? "grid-cols-[2.5rem_repeat(7,minmax(0,1fr))]"
                  : "grid-cols-[2.5rem_minmax(0,1fr)]"
              } ${view === "week" ? "min-w-[52rem] xl:min-w-0" : ""}`}
              style={{ height: `${24 * HOUR_PX}px` }}
            >
              {/* 時間軸 */}
              <div
                className="bg-surface relative sticky left-0 z-10"
                aria-hidden="true"
              >
                {HOURS.map((hour) => (
                  <span
                    key={hour}
                    className="text-ink-muted absolute right-1 -translate-y-1/2 font-mono text-[10px] tabular-nums"
                    style={{ top: `${hour * HOUR_PX}px` }}
                  >
                    {hour === 0 ? "" : `${hour}:00`}
                  </span>
                ))}
              </div>
              {/* 日列 */}
              {days.length > 0 ? (
                days.map((day) => (
                  <DayColumn
                    key={toDateParam(day)}
                    day={day}
                    events={events}
                    actualInputs={actualInputs}
                    runningEventId={running?.googleEventId ?? null}
                    timerPending={timerPending}
                    onBlockTap={handleBlockTap}
                    onEditPlan={handleOpenEditEvent}
                    onMovePlan={handlePlanDrop}
                    onEditActual={handleEditActual}
                    onRestartActual={handleRestartEntry}
                    now={now}
                    showTime={view === "day"}
                  />
                ))
              ) : (
                <div className="border-line/60 relative border-l">
                  <HourLines />
                </div>
              )}
            </div>
          </div>
        )}

        {running ? (
          <RunningTimerBar
            entry={running}
            plan={events.find(
              (event) => event.googleEventId === running.googleEventId,
            )}
            onStop={handleStopTimer}
            stopping={timerPending}
            onEditStart={handleOpenEditStart}
          />
        ) : (
          <FreeTimerBar onStart={handleStartFreeTimer} pending={timerPending} />
        )}
      </section>

      {selectedDate && view !== "month" ? (
        <CalendarContextPanel
          open={contextOpen}
          tab={contextTab}
          selectedDate={selectedDate}
          events={events}
          timeEntries={timeEntries}
          recurringRules={recurringRules}
          suggestionEntries={suggestionEntries}
          viewDate={toDateParam(selectedDate)}
          onTabChange={setContextTab}
          onClose={() => setContextOpen(false)}
          onEditEvent={handleOpenEditEvent}
          onEditEntry={handleEditTimeEntry}
          onRestartEntry={handleRestartEntry}
        />
      ) : null}

      {running && editingStart ? (
        <EditStartPanel
          initialStartAt={running.startAt}
          onSave={handleSaveStart}
          onClose={handleCloseEditStart}
          pending={startPending}
          error={startError}
        />
      ) : null}

      {draggedPlan ? (
        <PlanDragPanel
          title={draggedPlan.event.title || M.untitled}
          times={draggedPlan.times}
          overlaps={findOverlappingEvents(
            events,
            draggedPlan.times,
            draggedPlan.event.id,
          )}
          recurring={draggedRecurring !== null}
          canSplit={Boolean(
            draggedRule &&
            followingRuleTimes(draggedPlan.times, draggedRule.timezone),
          )}
          pending={dragPending}
          error={dragError}
          onSave={handleSaveDrag}
          onClose={() => {
            if (!dragPending) setDraggedPlan(null);
          }}
        />
      ) : null}

      {eventPanel && eventPanel.mode === "choice" ? (
        <RecurringEditChoicePanel
          onChooseOccurrence={handleChooseOccurrence}
          onChooseSeries={handleChooseSeries}
          onClose={handleCloseEventPanel}
        />
      ) : null}

      {eventPanel &&
      (eventPanel.mode === "create" || eventPanel.mode === "edit") ? (
        <AppEventPanel
          key={eventPanel.mode === "edit" ? eventPanel.eventId : "create"}
          mode={eventPanel.mode}
          initial={eventPanel.initial}
          existingEvents={events}
          editingEventId={
            eventPanel.mode === "edit" ? eventPanel.eventId : undefined
          }
          onSave={handleSaveEvent}
          onSaveRecurring={
            eventPanel.mode === "create" ? handleSaveRecurringRule : undefined
          }
          onDelete={eventPanel.mode === "edit" ? handleDeleteEvent : undefined}
          onClose={handleCloseEventPanel}
          pending={eventPending}
          error={eventError}
        />
      ) : null}

      {eventPanel && eventPanel.mode === "rule-edit"
        ? (() => {
            const rule = recurringRules.find(
              (candidate) => candidate.id === eventPanel.ruleId,
            );
            if (!rule) {
              return null;
            }
            return (
              <RecurringRulePanel
                key={rule.id}
                initial={rule}
                existingEvents={events}
                onSave={handleSaveRuleEdit}
                onDelete={handleDeleteRule}
                onClose={handleCloseEventPanel}
                pending={eventPending}
                error={eventError}
                onDisableLearning={handleDisableLearning}
              />
            );
          })()
        : null}

      {editingEntry ? (
        <EditEntryPanel
          key={editingEntry.id}
          entry={editingEntry}
          planContext={planDiffContextFor(
            editingEntry.googleEventId,
            events,
            actualInputs,
          )}
          onSave={handleSaveEdit}
          onDelete={handleDeleteEditing}
          onClose={handleCloseEdit}
          pending={editPending}
          error={editError}
        />
      ) : null}
    </div>
  );
}

/** 編集中の実績が紐づく予定が画面のデータにあれば、ズレの表示に必要な情報を返す(G-98) */
function planDiffContextFor(
  googleEventId: string | null | undefined,
  events: CalendarViewEvent[],
  actuals: ActualBlockInput[],
) {
  const plan = googleEventId
    ? events.find((event) => event.googleEventId === googleEventId)
    : undefined;
  return plan ? { plan, actuals } : undefined;
}

function HourLines() {
  return (
    <>
      {HOURS.map((hour) => (
        <div
          key={hour}
          aria-hidden="true"
          className="absolute right-0 left-0 border-t"
          style={{
            top: `${hour * HOUR_PX}px`,
            borderColor: "var(--grid-hour)",
          }}
        />
      ))}
    </>
  );
}

// 方眼背景(D-2)。15分刻みの薄い水平線+垂直線で「方眼紙に時間を記録する」質感を出す。
// 水平ピッチは HOUR_PX/4(15分)、垂直は同じピッチの正方格子
const GRID_BACKGROUND_STYLE = {
  backgroundImage:
    "repeating-linear-gradient(to bottom, var(--grid) 0 1px, transparent 1px 14px)," +
    "repeating-linear-gradient(to right, var(--grid) 0 1px, transparent 1px 14px)",
} as const;

function WeekStrip({
  selectedDate,
  today,
  pending,
  onSelect,
}: {
  selectedDate: Date;
  today: Date;
  /** 表示の反映待ち中(P12-1)。連打と、遷移前の日付への誤タップを防ぐ */
  pending: boolean;
  onSelect: (day: Date) => void;
}) {
  return (
    <ul className="grid grid-cols-7 gap-1">
      {weekDaysOf(selectedDate).map((day) => {
        const isSelected = isSameDay(day, selectedDate);
        const isToday = isSameDay(day, today);
        return (
          <li key={toDateParam(day)}>
            <button
              type="button"
              aria-pressed={isSelected}
              aria-current={isToday ? "date" : undefined}
              aria-label={format(day, "M月d日(E)", { locale: ja })}
              onClick={() => onSelect(day)}
              disabled={pending}
              className={`flex min-h-11 w-full flex-col items-center justify-center rounded-lg border text-xs transition-colors disabled:opacity-50 ${
                isSelected
                  ? "border-brand bg-brand text-brand-ink font-semibold"
                  : isToday
                    ? "border-brand/50 font-semibold"
                    : "border-line text-ink-muted hover:bg-ink/5"
              }`}
            >
              <span>{format(day, "E", { locale: ja })}</span>
              <span className="font-mono tabular-nums">{format(day, "d")}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function DayColumn({
  day,
  events,
  actualInputs,
  runningEventId,
  timerPending,
  onBlockTap,
  onEditPlan,
  onMovePlan,
  onEditActual,
  onRestartActual,
  now,
  showTime,
}: {
  day: Date;
  events: CalendarViewEvent[];
  actualInputs: ActualBlockInput[];
  runningEventId: string | null;
  timerPending: boolean;
  onBlockTap: (event: CalendarViewEvent) => void;
  onEditPlan: (event: CalendarViewEvent) => void;
  onMovePlan: (event: CalendarViewEvent, times: PlanTimes) => void;
  onEditActual: (block: ActualBlockInput) => void;
  onRestartActual: (block: ActualBlockInput) => void;
  now: Date | null;
  showTime: boolean;
}) {
  // レイアウトとズレ計算は parseISO・sort・クラスタリングを含むため、
  // 親の任意のstate変更(パネル開閉・タブ切替など)で作り直さないようメモ化する(P6-3)。
  // now には依存させない(現在時刻ラインの位置だけが now を使う)
  const blocks = useMemo(() => layoutDayEvents(events, day), [events, day]);
  // 週表示(showTime=false)は長時間の実績を省略する(G-104)。列の割り当てより前に縮めないと、
  // ほかの実績が細い列に押し込まれたままになる。日表示は実際の長さのまま
  const actualBlocks = useMemo(
    () =>
      layoutDayEvents<ActualBlockInput & LongEntryDisplay>(
        showTime ? actualInputs : capLongEntries(actualInputs, day),
        day,
      ),
    [actualInputs, day, showTime],
  );

  const isToday = now ? isSameDay(day, now) : false;
  const nowPercent = now
    ? (differenceInMinutes(now, startOfDay(now)) / DAY_MINUTES) * 100
    : 0;

  // ズレ計算(P3-1)。紐づき判定はgoogleEventIdで行い、開始遅延・超過を求める
  const planByEventId = useMemo(
    () => new Map(blocks.map((block) => [block.googleEventId, block])),
    [blocks],
  );
  const gaps = useMemo(() => {
    const gapInputs: ActualGapInput[] = actualBlocks.map((block) => ({
      id: block.id,
      googleEventId: block.googleEventId,
      startAt: block.startAt,
      endAt: block.endAt,
    }));
    const planForGap: PlanEventForGap[] = blocks.map((block) => ({
      googleEventId: block.googleEventId,
      startAt: block.startAt,
      endAt: block.endAt,
    }));
    return computeActualGaps(gapInputs, planForGap);
  }, [actualBlocks, blocks]);

  return (
    <div
      data-plan-grid-day={toDateParam(day)}
      className="border-line/60 relative border-l"
      style={GRID_BACKGROUND_STYLE}
    >
      <HourLines />
      {/* 予定レーン(左55%) */}
      <ul
        className="absolute inset-y-0 left-0"
        style={{ width: `${PLAN_LANE_PERCENT}%` }}
      >
        {blocks.map((block) => (
          <PlanBlock
            key={block.id}
            block={block}
            showTime={showTime}
            isRunning={runningEventId === block.googleEventId}
            disabled={timerPending}
            onTap={onBlockTap}
            onEdit={onEditPlan}
            onDrop={onMovePlan}
          />
        ))}
      </ul>
      {/* 実績レーン(右45%)。濃い塗り。紐づく実績は同系色、フリー/割り込みは別色(P3-1) */}
      <ul
        className="absolute inset-y-0 right-0"
        style={{ width: `${ACTUAL_LANE_PERCENT}%` }}
      >
        {actualBlocks.map((block) => {
          const gap: ActualGapInfo = gaps.get(block.id) ?? {
            linked: false,
            startDelayMinutes: 0,
            overrunMinutes: 0,
          };
          const plan = block.googleEventId
            ? planByEventId.get(block.googleEventId)
            : undefined;
          // 省略したブロックの超過の斜線は、描いている下端まで(G-104)。続きの日の印には斜線を出さない
          const shownEndAt = block.layoutEndAt ?? block.endAt;
          const isContinuation = block.longEntry === "continuation";
          const delayBar =
            gap.startDelayMinutes > 0 && plan && !isContinuation
              ? gapBarStyle(day, plan.startAt, block.startAt)
              : null;
          const overrunBar =
            gap.overrunMinutes > 0 &&
            plan &&
            Date.parse(plan.endAt) < Date.parse(shownEndAt)
              ? gapBarStyle(day, plan.endAt, shownEndAt)
              : null;
          return (
            <Fragment key={block.id}>
              {delayBar ? <GapStripe testId="gap-delay" {...delayBar} /> : null}
              <ActualBlock
                block={block}
                gap={gap}
                showTime={showTime}
                onEdit={onEditActual}
                onRestart={onRestartActual}
              />
              {overrunBar ? (
                <GapStripe testId="gap-overrun" {...overrunBar} />
              ) : null}
            </Fragment>
          );
        })}
      </ul>
      {isToday && now ? (
        <div
          data-testid="current-time-line"
          aria-hidden="true"
          className="border-danger absolute right-0 left-0 border-t-2"
          style={{ top: `${nowPercent}%` }}
        >
          <span className="bg-danger absolute top-0 left-0.5 -translate-y-1/2 rounded px-1 py-px font-mono text-[9px] leading-tight font-bold text-white tabular-nums">
            {format(now, "HH:mm")}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** ブロックの時刻の表示。日をまたぐときは日付も出す。実行中は終了時刻がないため「記録中」とする */
function blockTimeLabel(startAt: string, endAt: string, running = false) {
  const start = parseISO(startAt);
  const end = parseISO(endAt);
  const pattern = isSameDay(start, end) ? "HH:mm" : "M/d HH:mm";
  return `${format(start, pattern)}〜${running ? T.recording : format(end, pattern)}`;
}

function PlanBlock({
  block,
  showTime,
  isRunning,
  disabled,
  onTap,
  onEdit,
  onDrop,
}: {
  block: CalendarBlock<CalendarViewEvent>;
  showTime: boolean;
  isRunning: boolean;
  disabled: boolean;
  onTap: (event: CalendarViewEvent) => void;
  onEdit: (event: CalendarViewEvent) => void;
  onDrop: (event: CalendarViewEvent, times: PlanTimes) => void;
}) {
  const widthPercent = 100 / block.columnCount;
  const timeLabel = `${format(parseISO(block.startAt), "HH:mm")}〜${format(parseISO(block.endAt), "HH:mm")}`;
  const tapLabel = isRunning
    ? T.stopLabel(block.title)
    : T.startLabel(block.title);
  const viewEvent: CalendarViewEvent = {
    id: block.id,
    googleEventId: block.googleEventId,
    title: block.title,
    startAt: block.startAt,
    endAt: block.endAt,
    source: block.source,
    memo: block.memo,
  };
  const editable = block.source === "app";
  const drag = usePlanDrag(viewEvent, HOUR_PX, (times) =>
    onDrop(viewEvent, times),
  );
  const canResize = (block.heightPercent * 24 * HOUR_PX) / 100 >= 36;
  const displayTitle = block.title || M.untitled;
  const handleClass =
    "border-plan-border bg-surface text-plan-text absolute right-0 z-[2] flex w-5 touch-none items-center justify-center border leading-none hover:bg-brand/15";
  return (
    <li
      className="absolute"
      onPointerMove={editable ? drag.move : undefined}
      onPointerUp={editable ? drag.end : undefined}
      onPointerCancel={editable ? drag.cancel : undefined}
      onLostPointerCapture={editable ? drag.cancel : undefined}
      onKeyDown={
        editable
          ? (event) => {
              if (event.key === "Escape") drag.cancel();
            }
          : undefined
      }
      style={{
        top: `${block.topPercent}%`,
        height: `${block.heightPercent}%`,
        left: `${block.column * widthPercent}%`,
        width: `calc(${widthPercent}% - 2px)`,
      }}
    >
      <button
        type="button"
        aria-label={tapLabel}
        aria-pressed={isRunning}
        // 週表示はブロックが小さくタイトルが省略されるため、全文と時刻を title で読めるようにする(G-99)
        title={
          showTime
            ? undefined
            : M.blockTooltip(
                block.title || M.untitled,
                blockTimeLabel(block.startAt, block.endAt),
                "",
              )
        }
        disabled={disabled}
        onPointerDown={
          editable
            ? (event) => {
                if (event.pointerType === "mouse") drag.begin(event, "move");
              }
            : undefined
        }
        onClick={() => {
          if (!drag.consumeClick()) onTap(viewEvent);
        }}
        className={`block h-full w-full overflow-hidden border px-1 py-0.5 text-left disabled:opacity-60 ${
          isRunning
            ? "border-brand bg-plan-fill border-2"
            : "border-plan-border bg-plan-fill hover:bg-brand/15"
        } ${editable ? "pr-5 select-none" : ""} ${block.clippedStart ? "" : "rounded-t-md"} ${
          block.clippedEnd ? "" : "rounded-b-md"
        }`}
      >
        {/* 週ビュー(時刻非表示)は列が狭いため1〜2行で省略する */}
        <p
          className={`text-plan-text text-xs leading-tight font-medium break-words ${
            showTime ? "" : "line-clamp-2"
          }`}
        >
          {isRecurringEventId(block.googleEventId) ? (
            <span aria-hidden="true" title={M.recurringMarkLabel}>
              {M.recurringMark}{" "}
            </span>
          ) : null}
          {block.title || M.untitled}
        </p>
        {isRunning ? (
          <p className="text-plan-text text-[10px] font-semibold">
            {T.recording}
          </p>
        ) : null}
        {showTime ? (
          <p className="text-plan-text/80 font-mono text-[10px] tabular-nums">
            {timeLabel}
          </p>
        ) : null}
      </button>
      {editable ? (
        <>
          {canResize && !block.clippedStart ? (
            <button
              type="button"
              disabled={disabled}
              aria-label={M.planDragStart(displayTitle)}
              title={M.planDragStart(displayTitle)}
              className={`${handleClass} top-0 h-3 cursor-ns-resize rounded-t-sm`}
              onPointerDown={(event) => drag.begin(event, "start")}
              onClick={() => {
                if (!drag.consumeClick()) onEdit(viewEvent);
              }}
            >
              <span aria-hidden>↕</span>
            </button>
          ) : null}
          <button
            type="button"
            disabled={disabled}
            aria-label={
              canResize
                ? M.planDragMove(displayTitle)
                : M.planDragAdjust(displayTitle)
            }
            title={M.planDragMove(displayTitle)}
            className={`${handleClass} cursor-move rounded-sm ${canResize ? "top-1/2 h-3.5 -translate-y-1/2" : "inset-y-0 overflow-hidden"}`}
            onPointerDown={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const position = (event.clientY - box.top) / box.height;
              const mode =
                !canResize && position < 0.33 && !block.clippedStart
                  ? "start"
                  : !canResize && position > 0.67 && !block.clippedEnd
                    ? "end"
                    : "move";
              drag.begin(event, mode);
            }}
            onClick={() => {
              if (!drag.consumeClick()) onEdit(viewEvent);
            }}
          >
            <span aria-hidden>⠿</span>
          </button>
          {canResize && !block.clippedEnd ? (
            <button
              type="button"
              disabled={disabled}
              aria-label={M.planDragEnd(displayTitle)}
              title={M.planDragEnd(displayTitle)}
              className={`${handleClass} bottom-0 h-3 cursor-ns-resize rounded-b-sm`}
              onPointerDown={(event) => drag.begin(event, "end")}
              onClick={() => {
                if (!drag.consumeClick()) onEdit(viewEvent);
              }}
            >
              <span aria-hidden>↕</span>
            </button>
          ) : null}
          {drag.preview ? (
            <span
              aria-hidden
              className="border-line bg-surface pointer-events-none fixed bottom-16 left-3 z-30 rounded-md border px-2 py-1 font-mono text-xs shadow"
            >
              {planDragLabel(drag.preview)}
            </span>
          ) : null}
        </>
      ) : null}
    </li>
  );
}

// 日の0時からの経過分(範囲外は0〜DAY_MINUTESにクランプ)
function minutesFromDayStart(iso: string, day: Date): number {
  return Math.min(
    Math.max(differenceInMinutes(parseISO(iso), startOfDay(day)), 0),
    DAY_MINUTES,
  );
}

/** ズレ装飾バーの位置(日基準の%)。予定時刻〜実績時刻の区間を表す */
function gapBarStyle(
  day: Date,
  fromIso: string,
  toIso: string,
): { topPercent: number; heightPercent: number } {
  const fromMinutes = minutesFromDayStart(fromIso, day);
  const toMinutes = minutesFromDayStart(toIso, day);
  return {
    topPercent: (fromMinutes / DAY_MINUTES) * 100,
    heightPercent: ((toMinutes - fromMinutes) / DAY_MINUTES) * 100,
  };
}

// ズレ(開始遅延・超過)を示す斜線ハッチ。ストライプ柄で色以外の手がかりも与える(ui-quality Skill)。
// 色はトークン(柿)に追随する(D-2)
function GapStripe({
  testId,
  topPercent,
  heightPercent,
}: {
  testId: string;
  topPercent: number;
  heightPercent: number;
}) {
  return (
    <li
      data-testid={testId}
      aria-hidden="true"
      className="border-interrupt/70 pointer-events-none absolute right-0 left-0 border-x"
      style={{
        top: `${topPercent}%`,
        height: `${Math.max(heightPercent, 0.5)}%`,
        backgroundImage:
          "repeating-linear-gradient(135deg, var(--hatch) 0px, var(--hatch) 4px, transparent 4px, transparent 8px)",
      }}
    />
  );
}

const BREAK_EDGE_STYLE = {
  background:
    "linear-gradient(135deg, var(--surface) 25%, transparent 25%) 0 0 / 8px 6px, linear-gradient(225deg, var(--surface) 25%, transparent 25%) 0 0 / 8px 6px",
};

function ActualBlock({
  block,
  gap,
  showTime,
  onEdit,
  onRestart,
}: {
  block: CalendarBlock<ActualBlockInput & LongEntryDisplay>;
  gap: ActualGapInfo;
  showTime: boolean;
  onEdit: (block: ActualBlockInput) => void;
  onRestart: (block: ActualBlockInput) => void;
}) {
  const widthPercent = 100 / block.columnCount;
  const positionStyle = {
    top: `${block.topPercent}%`,
    height: `${block.heightPercent}%`,
    left: `${block.column * widthPercent}%`,
    width: `calc(${widthPercent}% - 2px)`,
  };
  const roundedClassName = `${block.clippedStart ? "" : "rounded-t-md"} ${
    block.clippedEnd ? "" : "rounded-b-md"
  }`;
  // 紐づく実績は群青(予定と同系色)、フリー/割り込みは柿で区別する(FR-06/D-2)
  const colorClassName = gap.linked
    ? "border-brand bg-brand"
    : "border-interrupt bg-interrupt";
  const textColorClassName = "text-white";

  // 色だけに依存せずテキストでもズレ・紐づき状態を伝える(ui-quality Skill)
  const gapSuffix = !gap.linked
    ? `(${T.freeBadge})`
    : gap.startDelayMinutes > 0 && gap.overrunMinutes > 0
      ? `(${T.delayLabel(gap.startDelayMinutes)}、${T.overrunLabel(gap.overrunMinutes)})`
      : gap.startDelayMinutes > 0
        ? `(${T.delayLabel(gap.startDelayMinutes)})`
        : gap.overrunMinutes > 0
          ? `(${T.overrunLabel(gap.overrunMinutes)})`
          : "";

  // 週表示の title には、読み上げ(aria-label)と同じ差分・フリーの情報を含める(G-99)
  const tooltip = showTime
    ? undefined
    : M.blockTooltip(
        block.title || M.untitled,
        blockTimeLabel(block.startAt, block.endAt, !block.editable),
        gapSuffix,
      );

  const detailNode = showTime ? (
    <>
      {!gap.linked ? (
        <p className="text-[10px] font-semibold text-white/90">{T.freeBadge}</p>
      ) : null}
      {gap.startDelayMinutes > 0 ? (
        <p className="font-mono text-[10px] font-bold text-white/90 tabular-nums">
          {T.delayLabel(gap.startDelayMinutes)}
        </p>
      ) : null}
      {gap.overrunMinutes > 0 ? (
        <p className="font-mono text-[10px] font-bold text-white/90 tabular-nums">
          {T.overrunLabel(gap.overrunMinutes)}
        </p>
      ) : null}
    </>
  ) : null;

  // 省略したブロックは大部分が超過になり、後から描く斜線が文字に重なって読めない。
  // 文字を斜線より前に出し、ブロックと同じ色の下地を敷く(G-104)
  const longLabelClassName = `relative z-[1] box-decoration-clone rounded-sm px-0.5 ${
    gap.linked ? "bg-brand" : "bg-interrupt"
  }`;

  // 省略していることの文言。見える文字と読み上げ名で同じものを使う
  const longEntryText =
    block.longEntry === "head"
      ? T.longEntryOmitted(
          formatDurationMinutes(
            differenceInMinutes(parseISO(block.endAt), parseISO(block.startAt)),
          ),
        )
      : block.longEntry === "continuation"
        ? T.longEntryContinued
        : null;

  const titleNode =
    block.longEntry === "continuation" ? (
      <p className="text-[9px] leading-tight font-semibold break-words text-white">
        <span className={longLabelClassName}>{longEntryText}</span>
      </p>
    ) : (
      <>
        <p
          className={`line-clamp-2 text-xs leading-tight font-medium break-words ${textColorClassName}`}
        >
          {block.longEntry ? (
            <span className={longLabelClassName}>
              {block.title || M.untitled}
            </span>
          ) : (
            block.title || M.untitled
          )}
        </p>
        {block.longEntry === "head" ? (
          <>
            <p className="mt-0.5 text-[9px] leading-snug font-bold break-words text-white tabular-nums">
              <span className={longLabelClassName}>{longEntryText}</span>
            </p>
            {/* 下端の切れ目(ギザギザ)。高さが実際の長さではないことを形で示す */}
            <span
              data-testid="long-entry-break"
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 h-1.5"
              style={BREAK_EDGE_STYLE}
            />
          </>
        ) : null}
        {detailNode}
      </>
    );

  if (!block.editable) {
    return (
      <li
        data-testid="actual-block"
        title={tooltip}
        className={`absolute overflow-hidden border px-1 py-0.5 ${colorClassName} ${roundedClassName}`}
        style={positionStyle}
      >
        {tooltip ? (
          // 操作できないブロックの title は支援技術で読まれないことが多いため、同じ内容を読み上げ用に持つ。
          // 見えている省略表示は、二重に読まないよう読み上げから外す(G-99)
          <>
            <span className="sr-only">{tooltip}</span>
            <div aria-hidden="true">{titleNode}</div>
          </>
        ) : (
          titleNode
        )}
      </li>
    );
  }

  // 再計測(P5-4): ブロック全体は編集ボタンのため、入れ子を避けて兄弟要素として重ねる。
  // title は li に付け、重なる再計測ボタンの上でも同じ内容が出るようにする(G-99)
  // heightPercent由来の浮動小数点誤差(30分=27.999...px)を微小イプシロンで吸収する
  const blockPx = (block.heightPercent / 100) * 24 * HOUR_PX;
  // 続きの日の印は小さく、ボタンが文字に重なるため出さない(再計測は本体か「この日」の一覧から)
  const showRestart =
    blockPx >= RESTART_MIN_BLOCK_PX - 0.001 &&
    block.longEntry !== "continuation";

  return (
    <li
      data-testid="actual-block"
      title={tooltip}
      className="absolute"
      style={positionStyle}
    >
      <button
        type="button"
        // 省略表示は高さから長さが分からないため、省略の文言と実際の時刻を読み上げ名に含める(G-104)。
        // aria-label はボタン内の文字を置き換えるので、見える文言もここに入れる
        aria-label={`${T.editLabel(block.title)}${gapSuffix}${
          longEntryText
            ? ` ${longEntryText} ${blockTimeLabel(block.startAt, block.endAt)}`
            : ""
        }`}
        onClick={() => onEdit(block)}
        className={`block h-full w-full overflow-hidden border px-1 py-0.5 text-left ${colorClassName} ${roundedClassName}`}
      >
        {titleNode}
      </button>
      {showRestart ? (
        <button
          type="button"
          aria-label={T.restartLabel(block.title)}
          onClick={() => onRestart(block)}
          // z-[2]: 省略ブロックの前面に出した文字(z-[1])より手前に置き、押せるようにする
          className="absolute top-0.5 right-0.5 z-[2] inline-flex h-6 w-6 items-center justify-center rounded bg-white/25 text-white transition-colors hover:bg-white/40"
        >
          <Play aria-hidden="true" className="h-3 w-3" fill="currentColor" />
        </button>
      ) : null}
    </li>
  );
}
