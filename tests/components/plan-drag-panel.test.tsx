import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PlanDragPanel } from "@/components/plan-drag-panel";

it("ドラッグ後のクリックは保存も閉じる操作もせず、確認画面内で始めた操作は受け付ける", () => {
  const save = vi.fn();
  const close = vi.fn();
  render(
    <PlanDragPanel
      title="予定"
      times={{
        startAt: new Date(2026, 10, 30, 12).toISOString(),
        endAt: new Date(2026, 10, 30, 13).toISOString(),
      }}
      overlaps={[]}
      recurring={false}
      canSplit={false}
      pending={false}
      error={null}
      onSave={save}
      onClose={close}
    />,
  );
  const saveButton = screen.getByRole("button", { name: "変更を保存" });
  const backdrop = screen.getByRole("dialog").parentElement!;

  fireEvent.click(saveButton, { detail: 1 });
  fireEvent.click(backdrop, { detail: 1 });
  expect(save).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();

  fireEvent.pointerDown(saveButton);
  fireEvent.click(saveButton, { detail: 1 });
  fireEvent.click(saveButton, { detail: 0 });
  expect(save).toHaveBeenCalledTimes(2);

  fireEvent.pointerDown(backdrop);
  fireEvent.click(backdrop, { detail: 1 });
  expect(close).toHaveBeenCalledOnce();
});
