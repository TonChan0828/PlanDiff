"use client";

import { format, parseISO } from "date-fns";
import { CALENDAR_MESSAGES as M } from "@/lib/calendar/messages";
import { OverlapWarning } from "@/components/overlap-warning";
import type { OverlapCandidate } from "@/lib/calendar/overlap";
import type { PlanTimes } from "@/lib/calendar/plan-drag";
import { useDialogFocus } from "@/lib/ui/use-dialog-focus";

export function planDragLabel(times: PlanTimes) {
  return `${format(parseISO(times.startAt), "M/d HH:mm")} 〜 ${format(parseISO(times.endAt), "M/d HH:mm")}`;
}

export function PlanDragPanel({
  title,
  times,
  overlaps,
  recurring,
  canSplit,
  pending,
  error,
  onSave,
  onClose,
}: {
  title: string;
  times: PlanTimes;
  overlaps: OverlapCandidate[];
  recurring: boolean;
  canSplit: boolean;
  pending: boolean;
  error: string | null;
  onSave: (scope: "one" | "following") => void;
  onClose: () => void;
}) {
  const dialogRef = useDialogFocus(onClose);
  return (
    <div
      className="fixed inset-0 z-30 flex items-end justify-center bg-black/40 sm:items-center sm:px-4"
      onClick={onClose}
    >
      <div
        ref={dialogRef as React.RefObject<HTMLDivElement>}
        role="dialog"
        aria-modal="true"
        aria-label={M.planDragHeading}
        tabIndex={-1}
        className="border-line bg-surface flex max-h-[90dvh] w-full max-w-sm flex-col gap-4 overflow-y-auto rounded-t-xl border p-5 sm:rounded-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="font-semibold">{M.planDragHeading}</h2>
        <p className="text-sm break-words">{title}</p>
        <p className="font-mono text-sm tabular-nums">{planDragLabel(times)}</p>
        <OverlapWarning overlaps={overlaps} />
        {error ? (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        ) : null}
        <button
          type="button"
          disabled={pending}
          onClick={() => onSave("one")}
          className="bg-brand text-brand-ink rounded-control min-h-11 px-3 text-sm font-semibold disabled:opacity-50"
        >
          {recurring ? M.planDragOne : M.planDragSave}
        </button>
        {recurring ? (
          <button
            type="button"
            disabled={pending || !canSplit}
            onClick={() => onSave("following")}
            className="border-line rounded-control min-h-11 border px-3 text-sm font-medium disabled:opacity-50"
          >
            {M.planDragFollowing}
          </button>
        ) : null}
        {recurring && !canSplit ? (
          <p className="text-ink-muted text-sm">{M.planDragInvalidSeries}</p>
        ) : null}
        <button
          type="button"
          disabled={pending}
          onClick={onClose}
          className="border-line rounded-control min-h-11 border px-3 text-sm"
        >
          {M.planDragCancel}
        </button>
      </div>
    </div>
  );
}
