"use client";

import type { FormEvent } from "react";
import { TIMER_MESSAGES as T } from "@/lib/timer/messages";
import { TRACK_MESSAGES as M } from "@/lib/track/messages";

const field =
  "bg-bg border-line rounded-control min-h-11 min-w-0 w-full border px-2 text-sm";
const label = "flex min-w-0 flex-col gap-1 text-xs font-medium";

export function TrackHistoryFilters({
  from,
  to,
  keyword,
  task,
  tasks,
  pending,
  error,
  onFrom,
  onTo,
  onKeyword,
  onTask,
  onSearch,
}: {
  from: string;
  to: string;
  keyword: string;
  task: string | null;
  tasks: string[];
  pending: boolean;
  error: "range" | "fetch" | null;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  onKeyword: (value: string) => void;
  onTask: (value: string | null) => void;
  onSearch: () => void;
}) {
  function submit(event: FormEvent) {
    event.preventDefault();
    onSearch();
  }

  return (
    <form
      onSubmit={submit}
      className="border-line bg-surface flex min-w-0 flex-col gap-3 rounded-lg border p-3"
    >
      <div className="grid min-w-0 grid-cols-2 gap-2">
        <label className={label}>
          {M.historyFrom}
          <input
            className={field}
            type="date"
            value={from}
            required
            disabled={pending}
            onChange={(event) => onFrom(event.target.value)}
          />
        </label>
        <label className={label}>
          {M.historyTo}
          <input
            className={field}
            type="date"
            value={to}
            required
            disabled={pending}
            onChange={(event) => onTo(event.target.value)}
          />
        </label>
        <label className={label}>
          {M.historyKeyword}
          <input
            className={field}
            type="search"
            value={keyword}
            onChange={(event) => onKeyword(event.target.value)}
          />
        </label>
        <label className={label}>
          {M.historyTask}
          <select
            className={field}
            value={task === null ? "" : JSON.stringify(task)}
            onChange={(event) =>
              onTask(
                tasks.find(
                  (title) => JSON.stringify(title) === event.target.value,
                ) ?? null,
              )
            }
          >
            <option value="">{M.historyAllTasks}</option>
            {tasks.map((title) => (
              <option key={title} value={JSON.stringify(title)}>
                {title || T.untitled}
              </option>
            ))}
          </select>
        </label>
      </div>
      {error ? (
        <p role="alert" className="text-danger text-sm">
          {error === "range" ? M.historyInvalidRange : M.historyFetchError}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="border-line rounded-control hover:bg-ink/5 min-h-11 self-start border px-3 text-sm font-medium disabled:opacity-50"
      >
        {pending
          ? M.historyLoading
          : error === "fetch"
            ? M.historyRetry
            : M.historySearch}
      </button>
    </form>
  );
}
