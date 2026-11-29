import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CalendarMonth } from "@/components/calendar-month";

it("G-96 S3: 取得に失敗した月は空の月と区別し、再試行できる", () => {
  const retry = vi.fn();
  render(
    <CalendarMonth
      selected={new Date(2026, 10, 29)}
      today={null}
      plans={[]}
      actuals={[]}
      failed
      onRetry={retry}
      onSelect={vi.fn()}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(
    "月の予定と実績を読み込めませんでした。",
  );
  expect(screen.queryByTestId("calendar-month")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "再試行" }));
  expect(retry).toHaveBeenCalledOnce();
});
