// P13-1 の通知・設定UIの日本語文言。将来のi18nを見据えてここに集約する(CLAUDE.md)

export const NOTIFICATION_MESSAGES = {
  // 通知そのもの
  staleTimerTitle: "計測しっぱなしかもしれません",
  untitledEntry: "(タイトルなし)",
  /** 例: 「設計レビュー」を 8月24日 21:30 から 13時間20分 計測中です */
  staleTimerBody: (title: string, startedAt: string, elapsed: string) =>
    `「${title}」を ${startedAt} から ${elapsed} 計測中です`,
  // public/sw.js にも同じ文言がある。変更するときは両方直すこと
  staleTimerFallbackBody: "計測しっぱなしの記録があります",

  planReminderTitle: "予定のお知らせ",
  planReminderBody: (title: string, kind: "start" | "end") =>
    kind === "start"
      ? `『${title}』の開始時間です`
      : `『${title}』の終了時間です`,
  planReminderSetting: "予定の開始・終了通知",
  planReminderModes: {
    off: "OFF",
    start: "開始のみ",
    end: "終了のみ",
    both: "両方",
  },
  planReminderDescription:
    "この設定はアカウント共通です。通知を有効にした端末に届きます。",
  planReminderSave: "保存",
  planReminderSaved: "通知設定を保存しました",
  planReminderSaveFailed:
    "通知設定を保存できませんでした。もう一度お試しください",
  planReminderUnavailable: "通知設定を読み込めませんでした",
  planReminderOpenTimer: "この予定の計測を開始",
  planReminderStopTimer: "この予定の計測を停止",

  // 設定画面
  sectionHeading: "通知",
  description:
    "12時間以上続いている計測を、翌朝にお知らせします。停止し忘れた記録に気づけます。",
  enableButton: "通知を有効にする",
  disableButton: "無効にする",
  enabledOnThisDevice: "この端末で有効",
  notEnabled: "この端末では無効",
  blocked:
    "ブラウザの設定で通知がブロックされています。サイトの設定から通知を許可してください",
  iosNeedsHomeScreen:
    "iPhone・iPadでは、ホーム画面に追加したPlanDiffからのみ通知を受け取れます。共有メニューの「ホーム画面に追加」を実行してから、もう一度お試しください",
  unsupported: "この環境では通知を利用できません",
  enableFailed: "通知の設定に失敗しました。時間をおいてもう一度お試しください",
  checkFailed: "通知の状態を確認できませんでした。もう一度確認してください",
  retryButton: "もう一度確認する",
  subscriptionLimit: "通知を登録できる端末は1アカウントあたり10台までです",
  disableFailed: "通知の解除に失敗しました。時間をおいてもう一度お試しください",
} as const;
