import { type Page, type Locator } from "@playwright/test";
import { test, expect } from "./fixtures";
import { expectNoHorizontalOverflow } from "./overflow";

async function login(page: Page, user: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill(user.email);
  await page.getByLabel("パスワード").fill(user.password);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar(?:\?|$)/);
}

function tab(page: Page, label: string) {
  return page
    .getByRole("navigation", { name: "メインナビゲーション" })
    .getByRole("link", { name: label });
}

test("G-95 S2/S4: 375pxで実績履歴を検索し、読み込み失敗から再試行できる", async ({
  page,
  testUser,
}) => {
  const { error } = await testUser.admin.from("time_entries").insert({
    user_id: testUser.userId,
    title: "API Review for history",
    start_at: "2025-02-15T10:00:00+09:00",
    end_at: "2025-02-15T10:30:00+09:00",
  });
  expect(error).toBeNull();
  await login(page, testUser);
  await tab(page, "計測").click();
  const history = page
    .locator("form")
    .filter({ has: page.getByLabel("キーワード") });
  await history.getByLabel("開始日").fill("2025-03-01");
  await history.getByLabel("終了日").fill("2025-02-28");
  await history.getByRole("button", { name: "期間を表示" }).click();
  await expect(history.getByRole("alert")).toHaveText(
    "開始日と終了日を確認してください。",
  );
  await history.getByLabel("開始日").fill("2025-02-01");

  let abortNext = true;
  await page.route("**/track", async (route) => {
    if (abortNext && route.request().method() === "POST") {
      abortNext = false;
      await route.fulfill({ status: 503 });
    } else await route.continue();
  });
  await history.getByRole("button", { name: "期間を表示" }).click();
  await expect(history.getByRole("alert")).toHaveText(
    "実績履歴を読み込めませんでした。",
  );
  await history.getByRole("button", { name: "再試行" }).click();
  await expect(page.getByText("合計 30分")).toBeVisible();
  await history.getByLabel("キーワード").fill(" api ");
  await history
    .getByLabel("タスク名")
    .selectOption({ label: "API Review for history" });
  await expect(
    page.getByText("API Review for history", { exact: true }).last(),
  ).toBeVisible();
  await expectNoHorizontalOverflow(history);
  await page.screenshot({ path: test.info().outputPath("history.png") });
});

test("G-96 S4: 375pxの月表示で月を移動し、日表示と元の月を行き来する", async ({
  page,
  testUser,
}) => {
  await login(page, testUser);
  await page.goto("/calendar?view=day&date=2026-11-15");
  await page.getByRole("button", { name: "月", exact: true }).click();
  const month = page.getByTestId("calendar-month");
  await expect(month).toBeVisible();
  await page.getByRole("button", { name: "次へ", exact: true }).click();
  await expect(page).toHaveURL(/view=month&date=2026-12-15/);
  await page.getByRole("button", { name: "前へ", exact: true }).click();
  await expect(page).toHaveURL(/view=month&date=2026-11-15/);
  await expectNoHorizontalOverflow(month);
  await page.screenshot({ path: test.info().outputPath("month.png") });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.screenshot({ path: test.info().outputPath("month-dark.png") });
  await month.getByRole("button", { name: /^11月10日/ }).click();
  await expect(page).toHaveURL(/view=day&date=2026-11-10/);
  await page.goBack();
  await expect(month).toBeVisible();
});

test("G-97 S4: 375pxでメモを入力し、保存失敗時に残り、再編集で開ける", async ({
  page,
  testUser,
}) => {
  await login(page, testUser);
  await page.goto(`/calendar?view=day&date=${testUser.date}`);
  const openEditor = async () => {
    await page.getByRole("button", { name: "選択日の詳細を開く" }).click();
    await page
      .getByRole("button", { name: "日またぎ予定 E2Eの予定を編集" })
      .click();
  };
  await openEditor();
  const dialog = page.getByRole("dialog", { name: "予定を編集" });
  const memo = dialog.getByLabel("メモ（任意）");
  await memo.fill("確認事項\n午後までに共有");
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await expectNoHorizontalOverflow(memo);
  await page.screenshot({ path: test.info().outputPath("memo.png") });
  let abortNext = true;
  await page.route("**/calendar?*", async (route) => {
    if (abortNext && route.request().method() === "POST") {
      abortNext = false;
      await route.fulfill({ status: 503 });
    } else await route.continue();
  });
  await save.click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(memo).toHaveValue("確認事項\n午後までに共有");
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(async () => {
      const { data, error } = await testUser.admin
        .from("synced_events")
        .select("memo")
        .eq("id", testUser.appEventId)
        .single();
      if (error) throw error;
      return data.memo;
    })
    .toBe("確認事項\n午後までに共有");
  await expect(page.getByTestId("calendar-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await openEditor();
  await expect(memo).toHaveValue("確認事項\n午後までに共有");
});

test("G-105 S2/S3/S4: 375pxで開始し、サマリーへ移動して別タブから停止できる", async ({
  page,
  testUser,
}) => {
  await login(page, testUser);
  const start = page.getByTestId("free-timer-bar");
  const title = "長いタイマーのタイトル".repeat(12);
  await start.getByRole("textbox").fill(title);
  await start.getByRole("button").click();
  const timer = page.getByRole("banner", { name: "実行中のタイマー" });
  await expect(timer.getByText(title)).toBeVisible();
  await tab(page, "計測").click();
  const hero = page.getByTestId("running-timer-hero");
  await hero.getByRole("button", { name: /開始.*を変更/ }).click();
  const edit = page.getByRole("dialog", { name: "開始時刻を変更" });
  const earlier = new Date(Date.now() - 7_200_000);
  const day = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
    .format(earlier)
    .replace(" ", "T");
  await edit.locator('input[type="datetime-local"]').fill(day);
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(timer.getByLabel("タイマーの経過時間")).toHaveText(/^2:/);
  await tab(page, "サマリー").click();
  await expect(
    page.getByRole("heading", { name: "サマリー", exact: true }),
  ).toBeVisible();
  await expect(timer.getByLabel("タイマーの経過時間")).toHaveText(/^2:/);
  await expectNoHorizontalOverflow(timer);
  await page.screenshot({ path: test.info().outputPath("timer.png") });

  await timer.getByRole("button", { name: "停止" }).click();
  await expect(timer).toHaveCount(0);
  await tab(page, "計測").click();
  await expect(page.getByTestId("free-timer-bar")).toBeVisible();
  await page.getByTestId("free-timer-bar").getByRole("textbox").fill(title);
  await page.getByTestId("free-timer-bar").getByRole("button").click();
  await expect(timer.getByText(title)).toBeVisible();
  await tab(page, "サマリー").click();

  const second = await page.context().newPage();
  try {
    await second.goto("/settings");
    await second
      .getByRole("banner", { name: "実行中のタイマー" })
      .getByRole("button", { name: "停止" })
      .click();
    await expect(
      second.getByRole("banner", { name: "実行中のタイマー" }),
    ).toHaveCount(0);
    await page.bringToFront();
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    await expect(timer).toHaveCount(0);
  } finally {
    await second.close();
  }
  await tab(page, "計測").click();
  await expect(page.getByTestId("free-timer-bar")).toBeVisible();
});

async function touchDrag(page: Page, handle: Locator, dy: number) {
  // 真ん中へスクロールして移動先にも余白を取り、押せる状態になってからタッチを送る。
  await handle.evaluate((element) =>
    element.scrollIntoView({ block: "center", inline: "nearest" }),
  );
  await handle.click({ trial: true });
  const position = await handle.boundingBox();
  if (!position) throw new Error("No drag handle");
  const x = position.x + position.width / 2;
  const y = position.y + position.height / 2;
  const protocol = await page.context().newCDPSession(page);
  try {
    await protocol.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x, y }],
    });
    await protocol.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [{ x, y: y + dy }],
    });
    await protocol.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
  } finally {
    await protocol.detach();
  }
}

test("G-106 S4: 375pxで予定をタッチで移動・伸縮して保存できる", async ({
  page,
  testUser,
}) => {
  const title = "タッチドラッグ検証";
  const key = `app:${crypto.randomUUID()}`;
  const start = `${testUser.date}T12:00:00+09:00`;
  const end = `${testUser.date}T13:00:00+09:00`;
  const { error } = await testUser.admin.from("synced_events").insert({
    user_id: testUser.userId,
    title,
    google_event_id: key,
    source: "app",
    start_at: start,
    end_at: end,
  });
  expect(error).toBeNull();
  await login(page, testUser);
  await page.clock.setFixedTime(new Date(`${testUser.date}T20:30:00+09:00`));
  await page.goto(`/calendar?view=day&date=${testUser.date}`);
  // 日付の週一覧はハイドレーション後に描画される。初期スクロールと競合させない。
  await expect(page.locator('button[aria-current="date"]')).toBeVisible();
  const move = page.getByRole("button", { name: `${title}を移動` });
  const resize = page.getByRole("button", { name: `${title}の終了を調整` });
  const dialog = page.getByRole("dialog", { name: "変更後の日時を確認" });
  await touchDrag(page, move, -14);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/11:45.*12:45/)).toBeVisible();
  await expectNoHorizontalOverflow(dialog);
  await page.screenshot({ path: test.info().outputPath("drag.png") });
  await dialog.getByRole("button", { name: "変更を保存" }).click();
  await expect(dialog).toHaveCount(0);
  const grid = page.getByTestId("calendar-grid");
  await expect(grid.getByText("11:45〜12:45")).toBeVisible();
  await expect(grid).toHaveAttribute("aria-busy", "false");
  await touchDrag(page, resize, -14);
  await expect(dialog.getByText(/11:45.*12:30/)).toBeVisible();
  await dialog.getByRole("button", { name: "変更を保存" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(grid.getByText("11:45〜12:30")).toBeVisible();
  await page.reload();
  await move.click();
  await expect(page.getByRole("dialog", { name: "予定を編集" })).toBeVisible();
});
