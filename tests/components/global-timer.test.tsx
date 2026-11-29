import { act, fireEvent, render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import { GlobalTimer } from "@/components/global-timer";

const mocks = vi.hoisted(() => ({ stop: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/lib/timer/actions", () => ({ stopTimerAction: mocks.stop }));

it("G-105 S1: タイマーなしでは非表示。停止失敗では作業を再表示する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 10, 29, 12));
  try {
    let resolve!: (value: { ok: false }) => void;
    mocks.stop.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const { rerender } = render(<GlobalTimer entry={null} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(
      <GlobalTimer
        entry={{
          id: "1",
          title: "作業",
          googleEventId: null,
          startAt: new Date(2026, 10, 29, 11).toISOString(),
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(mocks.stop).toHaveBeenCalledOnce();
    await act(async () => {
      resolve({ ok: false });
    });
    expect(screen.getByRole("button", { name: "停止" })).toBeEnabled();
    expect(screen.getByText("作業")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});
