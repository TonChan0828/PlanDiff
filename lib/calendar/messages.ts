// カレンダー画面のUI文言(日本語)。将来のi18nを見据えてここに集約する(CLAUDE.md)

export const CALENDAR_MESSAGES = {
  heading: "カレンダー",
  signOut: "ログアウト",
  loggedInSuffix: "さんとしてログイン中です。",
  refresh: "更新",
  syncing: "同期中…",
  // 表示の再取得中(P12-1)。Google同期(syncing)とは別の状態なので文言を分ける
  viewUpdatingLabel: "表示を更新しています",
  syncError: "同期に失敗しました。時間をおいてもう一度お試しください",
  empty: "予定がありません",
  untitled: "(タイトルなし)",
  // G-99: 週表示の省略されたブロックを、マウスを重ねて全文と時刻で読むための title
  blockTooltip: (title: string, timeLabel: string, suffix: string) =>
    `${title} ${timeLabel}${suffix}`,
  navPrev: "前へ",
  navNext: "次へ",
  navToday: "今日",
  viewDay: "日",
  viewWeek: "週",
  viewMonth: "月",
  planDragHeading: "変更後の日時を確認",
  planDragAdjust: (title: string) => `${title}の時刻を調整`,
  planDragMove: (title: string) => `${title}を移動`,
  planDragStart: (title: string) => `${title}の開始を調整`,
  planDragEnd: (title: string) => `${title}の終了を調整`,
  planDragSave: "変更を保存",
  planDragOne: "この回だけ",
  planDragFollowing: "この回と以降",
  planDragCancel: "キャンセル",
  planDragPaused: "以降の回に休止の設定があるため、まとめて変更できません。",
  planDragException: "以降の回に削除した回があるため、まとめて変更できません。",
  planDragLinked: "以降の回に紐づく実績があるため、まとめて変更できません。",
  planDragEdited: "以降の回に個別編集があるため、まとめて変更できません。",
  planDragInvalidSeries: "日をまたぐ変更はこの回だけに適用できます。",
  planDragStale:
    "この予定はすでに変更されています。画面を更新してからやり直してください。",
  planDragFailed: "予定を更新できませんでした。もう一度お試しください。",
  monthHeading: "月の予定と実績",
  monthError: "月の予定と実績を読み込めませんでした。",
  monthRetry: "再試行",
  monthPlanMark: "予",
  monthActualMark: "実",
  monthDayLabel: (
    date: string,
    plan: boolean,
    actual: boolean,
    diff: string | null,
  ) =>
    [
      date,
      plan ? "予定あり" : "予定なし",
      actual ? "実績あり" : "実績なし",
      diff === null ? "" : `時間差 ${diff}`,
    ]
      .filter(Boolean)
      .join("、"),
  settingsLink: "設定",
  googleNotConnectedBanner:
    "Googleカレンダーが未接続です。接続すると予定と実績のギャップが見えるようになります。",
  googleReauthorizeBanner:
    "Googleカレンダーとの連携の有効期限が切れています。設定から再接続してください。",
  googleConnectSettingsLink: "設定でGoogleカレンダーを接続する",
  // アプリ内予定(P2-5)
  eventAdd: "予定を追加",
  eventCreateTitle: "予定を追加",
  eventEditTitle: "予定を編集",
  eventMemoField: "メモ（任意）",
  eventMemoTooLong: "メモは1,000文字以内で入力してください。",
  eventTitleField: "タイトル",
  // G-94: 予定の重なりの警告
  overlapHeading: "ほかの予定と時間が重なっています(保存はできます)",
  overlapItem: (timeLabel: string, title: string) => `${timeLabel} ${title}`,
  overlapMore: (count: number) => `ほか ${count}件`,
  eventStartField: "開始時刻",
  eventEndField: "終了時刻",
  eventTitleRequired: "タイトルを入力してください",
  eventRequiredDateTime: "開始・終了時刻を入力してください",
  eventInvalidRange: "終了時刻は開始時刻より後にしてください",
  eventCreateError: "予定の作成に失敗しました",
  eventUpdateError: "予定の更新に失敗しました",
  eventDeleteError: "予定の削除に失敗しました",
  eventDeleteConfirm: "この予定を削除しますか?",
  eventDeleteConfirmYes: "削除する",
  eventEditLabel: (title: string) => `${title || "(タイトルなし)"}の予定を編集`,
  emptyAddHint: "「予定を追加」ボタンから計画を作成できます",
  contextHeading: "選択日の詳細",
  contextOpen: "選択日の詳細を開く",
  contextClose: "選択日の詳細を閉じる",
  contextDayTab: "この日",
  contextSuggestionTab: "提案",
  contextPlansHeading: "予定",
  contextActualsHeading: "実績",
  contextPlansEmpty: "この日の予定はありません",
  contextActualsEmpty: "この日の実績はありません",
  contextReadOnly: "読取専用",
  // 定期予定(P5-1)
  recurrenceField: "繰り返し",
  recurrenceNone: "なし",
  recurrenceDaily: "毎日",
  recurrenceWeekly: "毎週",
  recurrenceWeekdays: "平日",
  recurrenceWeekdaysField: "繰り返す曜日",
  recurrenceEndDateField: "終了日(任意)",
  recurrenceWeekdaysRequired: "繰り返す曜日を選択してください",
  recurrenceSameDayRequired: "繰り返し予定は同じ日の時間帯で入力してください",
  recurrenceEndDateInvalid: "繰り返しの終了日は開始日以降にしてください",
  recurrenceCreateError: "繰り返し予定の作成に失敗しました",
  recurrenceUpdateError: "繰り返し予定の更新に失敗しました",
  recurrenceDeleteError: "繰り返し予定の削除に失敗しました",
  recurringMark: "⟳",
  recurringMarkLabel: "繰り返し予定",
  recurringEditChoiceTitle: "編集する範囲を選んでください",
  recurringEditChoiceOccurrence: "この予定のみ",
  recurringEditChoiceSeries: "繰り返し全体",
  recurringEditWarning: "今日以降の個別の変更は失われます",
  recurringDeleteConfirm:
    "この繰り返し予定をすべて削除しますか?過去の予定は残ります。",
  recurringDeleteConfirmYes: "削除する",
  recurrenceStartTimeField: "開始時刻",
  recurrenceEndTimeField: "終了時刻",
  weekdayLabels: [
    "日",
    "月",
    "火",
    "水",
    "木",
    "金",
    "土",
  ] as readonly string[],
  weekdayAriaLabel: (label: string) => `${label}曜日`,
  // 実績からの予定提案(P5-2 / P5-7でまとめ提案に拡張)
  suggestionHeading: "実績からの提案",
  // pattern別のカード見出しラベル。daily=毎日 / weekdays=毎週平日 / weekly=毎週◯・◯曜
  suggestionPatternLabel: (
    pattern: "weekly" | "weekdays" | "daily",
    weekdays: readonly number[],
    weekdayLabels: readonly string[],
  ) =>
    pattern === "daily"
      ? "毎日"
      : pattern === "weekdays"
        ? "毎週平日"
        : `毎週${weekdays.map((w) => weekdayLabels[w] ?? "").join("・")}曜`,
  suggestionDescription: (
    patternLabel: string,
    startTime: string,
    durationLabel: string,
    count: number,
  ) =>
    `${patternLabel} ${startTime}頃・約${durationLabel}(直近4週で${count}回)`,
  suggestionEmptyTitle: "いまは提案がありません",
  suggestionEmptyDescription: (
    weeks: number,
    windowLabel: string,
    count: number,
  ) =>
    `表示している週より前の${weeks}週間で、同じ名前の作業を同じ曜日の近い時刻(開始の差が${windowLabel}以内)に${count}週以上記録していると、これからの日時の予定として提案します。同じ日に同じ名前の予定がある作業や、その曜日の繰り返し予定を登録済みの作業(休止中・終了したものを含む)は表示しません。`,
  suggestionAddThisWeek: "この週に追加",
  suggestionMakeWeekly: "毎週にする",
  suggestionDismissLabel: (title: string) => `${title}の提案を閉じる`,
  suggestionAddError: "予定の追加に失敗しました",
  suggestionMakeWeeklyError: "繰り返し予定の作成に失敗しました",
  // 提案経由の定期予定の自動学習補正(P10-1)
  pauseSuggestionsHeading: "記録が途絶えた予定",
  pauseSuggestion: (count: number) =>
    `直近${count}回の予定に記録がありません。休止しますか？`,
  pauseLastRecorded: (date: string) => `最後の記録：${date}`,
  pauseNoRecords: "この予定に紐づく記録はありません",
  pauseRecordHint:
    "予定に紐づく記録を確認しています。記録を忘れている場合は継続してください。",
  pauseAction: "休止する",
  pauseSnoozeAction: "14日後に再確認",
  pausedRulesHeading: "休止中の予定",
  // G-93: 同じ名前の予定を区別するための表示。schedule は「毎日 22:00〜22:30」の形
  pauseSchedule: (patternLabel: string, startTime: string, endTime: string) =>
    `${patternLabel} ${startTime}〜${endTime}`,
  pauseStartedOn: (date: string) => `休止開始: ${date}`,
  pauseStartsOnFuture: (date: string) => `休止開始予定: ${date}`,
  pauseStartsTomorrow:
    "翌日から予定の表示を休止します。過去の予定・実績は残ります。",
  pauseResumeAction: "翌日から再開する",
  pauseActive: "今後の予定の表示を休止しています。過去の予定・実績は残ります。",
  pauseRuleEnded:
    "終了日を過ぎた予定です。再開するには終了日を編集してください。",
  pauseResumeScheduled: "翌日から再開予定です",
  pauseError: "予定の変更を保存できませんでした。もう一度お試しください。",
  pausePending: "保存中…",
  pauseRetry: "再試行",
  ruleAdjustmentReason: (count: number) =>
    `直近6週間の実績${count}回分をもとに調整`,
  ruleLearningStopToggle: "自動調整を止める",
  ruleLearningStopHint: "実績にあわせて開始時刻・所要時間を自動調整しています",
  ruleLearningStopError: "自動調整の停止に失敗しました",
  ruleAdjustmentNotice: (
    title: string,
    previousStartTime: string,
    newStartTime: string,
    previousDurationLabel: string,
    newDurationLabel: string,
  ) =>
    `『${title}』を実績にあわせて調整しました(開始 ${previousStartTime}→${newStartTime}・所要 ${previousDurationLabel}→${newDurationLabel})`,
} as const;
