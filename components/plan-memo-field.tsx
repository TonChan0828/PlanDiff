import { CALENDAR_MESSAGES as M } from "@/lib/calendar/messages";

export function PlanMemoField({
  value,
  onChange,
  pending,
}: {
  value: string;
  onChange: (value: string) => void;
  pending: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1 text-sm">
      <span>{M.eventMemoField}</span>
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={pending}
        rows={2}
        className="border-line bg-surface min-h-11 min-w-0 resize-y rounded-lg border px-3 py-2 text-sm disabled:opacity-50"
      />
    </label>
  );
}
