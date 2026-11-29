"use client";

import { useRef, useState, type PointerEvent } from "react";
import { differenceInCalendarDays } from "date-fns";
import {
  changePlanTimes,
  type DragMode,
  type PlanTimes,
} from "@/lib/calendar/plan-drag";
import { parseDateParam } from "@/lib/calendar/view-date";

type DragSession = {
  pointer: number;
  mode: DragMode;
  x: number;
  y: number;
  column: HTMLElement;
  columnTop: number;
  handle: HTMLButtonElement;
  moved: boolean;
};

export function usePlanDrag(
  original: PlanTimes,
  hourPx: number,
  onDrop: (value: PlanTimes) => void,
) {
  const session = useRef<DragSession | null>(null);
  const swallowClick = useRef(false);
  const [preview, setPreview] = useState<PlanTimes | null>(null);

  function begin(event: PointerEvent<HTMLButtonElement>, mode: DragMode) {
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      !event.currentTarget.setPointerCapture
    )
      return;
    const column = event.currentTarget.closest<HTMLElement>(
      "[data-plan-grid-day]",
    );
    if (!column) return;
    swallowClick.current = false;
    session.current = {
      pointer: event.pointerId,
      mode,
      x: event.clientX,
      y: event.clientY,
      column,
      columnTop: column.getBoundingClientRect().top,
      handle: event.currentTarget,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function getProposed(event: PointerEvent, drag: DragSession) {
    const target = document
      .elementFromPoint(event.clientX, event.clientY)
      ?.closest<HTMLElement>("[data-plan-grid-day]");
    if (!target || target.parentElement !== drag.column.parentElement)
      return null;
    const day = parseDateParam(drag.column.dataset.planGridDay);
    const destination = parseDateParam(target.dataset.planGridDay);
    if (!day || !destination) return null;
    const columnShift =
      drag.column.getBoundingClientRect().top - drag.columnTop;
    return changePlanTimes(
      original,
      drag.mode,
      drag.mode === "move" ? differenceInCalendarDays(destination, day) : 0,
      ((event.clientY - drag.y - columnShift) * 60) / hourPx,
    );
  }

  function move(event: PointerEvent) {
    const drag = session.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (
      !drag.moved &&
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6
    )
      return;
    drag.moved = true;
    setPreview(getProposed(event, drag));
  }

  function cancel() {
    const drag = session.current;
    if (!drag) return;
    swallowClick.current = drag.moved;
    session.current = null;
    setPreview(null);
    if (drag.handle.hasPointerCapture(drag.pointer))
      drag.handle.releasePointerCapture(drag.pointer);
  }

  function end(event: PointerEvent) {
    const drag = session.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    const times = drag.moved ? getProposed(event, drag) : null;
    cancel();
    if (
      times &&
      (times.startAt !== original.startAt || times.endAt !== original.endAt)
    )
      onDrop(times);
  }

  function consumeClick() {
    const result = swallowClick.current;
    swallowClick.current = false;
    return result;
  }

  return { begin, move, end, cancel, consumeClick, preview };
}
