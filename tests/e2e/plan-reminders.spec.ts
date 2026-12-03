import { test, expect } from "./fixtures";
import { expectNoHorizontalOverflow } from "./overflow";

test("S5: 375pxで予定通知設定を保存し、通知URLから対象の予定を開く", async ({
  page,
  testUser,
}) => {
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill(testUser.email);
  await page.getByLabel("パスワード").fill(testUser.password);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/calendar(?:\?|$)/);

  await page.goto("/settings");
  const mode = page.getByRole("combobox", { name: "予定の開始・終了通知" });
  await expect(mode).toHaveValue("off");
  for (const value of ["start", "end", "both", "off"]) {
    await mode.selectOption(value);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect
      .poll(async () => {
        const { data, error } = await testUser.admin
          .from("profiles")
          .select("plan_reminder_mode")
          .eq("id", testUser.userId)
          .single();
        expect(error).toBeNull();
        return data?.plan_reminder_mode;
      })
      .toBe(value);
    await expect(page.getByText("通知設定を保存しました")).toBeVisible();
    await page.reload();
    await expect(mode).toHaveValue(value);
  }
  const notificationSettings = page.locator("section").filter({ has: mode });
  await expectNoHorizontalOverflow(mode);
  await notificationSettings.screenshot({
    path: test.info().outputPath("notification-settings.png"),
  });

  await page.emulateMedia({ colorScheme: "dark" });
  await expectNoHorizontalOverflow(mode);
  await notificationSettings.screenshot({
    path: test.info().outputPath("notification-settings-dark.png"),
  });

  const time = `${testUser.date}T10:00:00+09:00`;
  const eventKey = `app:${crypto.randomUUID()}`;
  const { data: event, error } = await testUser.admin
    .from("synced_events")
    .insert({
      user_id: testUser.userId,
      source: "app",
      google_event_id: eventKey,
      title: "通知の動作確認",
      start_at: time,
      end_at: `${testUser.date}T10:30:00+09:00`,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const params = new URLSearchParams({
    view: "day",
    date: testUser.date,
    event: event?.id ?? "",
  });
  await page.goto(`/calendar?${params}`);
  const target = page.getByRole("region", { name: "予定のお知らせ" });
  await expect(target.getByText("通知の動作確認")).toBeVisible();
  const startButton = target.getByRole("button", {
    name: "この予定の計測を開始",
  });
  await expectNoHorizontalOverflow(startButton);
  await startButton.click();
  await expect(
    target.getByRole("button", { name: "この予定の計測を停止" }),
  ).toBeVisible();
  await expect
    .poll(async () => {
      const { data } = await testUser.admin
        .from("time_entries")
        .select("id")
        .eq("user_id", testUser.userId)
        .eq("google_event_id", eventKey)
        .is("end_at", null);
      return data?.length;
    })
    .toBe(1);

  params.set("event", "app:deleted");
  await page.goto(`/calendar?${params}`);
  await expect(target).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "選択日の詳細を開く" }),
  ).toBeVisible();
});
