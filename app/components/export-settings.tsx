"use client";

import { LoaderCircle } from "lucide-react";
import { formatDayDate } from "@/lib/trip-format";

type ExportSettingsProps = {
  dates: string[];
  date: string;
  onDateChange: (date: string) => void;
  hidePrivate: boolean;
  onHidePrivateChange: (hidden: boolean) => void;
  disabled: boolean;
  generating: boolean;
  generateLabel: string;
  onGenerate: () => void;
  reviewPrefix?: string;
};

export function ExportSettings({ dates, date, onDateChange, hidePrivate, onHidePrivateChange, disabled, generating, generateLabel, onGenerate, reviewPrefix }: ExportSettingsProps) {
  return <div className="mt-4 space-y-5">
    <fieldset disabled={disabled} className="min-w-0 space-y-4">
      <legend className="sr-only">导出选项</legend>
      <label className="grid gap-2 text-label text-ink-secondary">导出日期
        <select data-review={reviewPrefix ? `${reviewPrefix}-date` : undefined} value={date} onChange={event => onDateChange(event.target.value)} className="field-control w-full min-w-0 font-normal">
          <option value="all">全部日期</option>
          {dates.map((day, index) => <option key={day} value={day}>第 {index + 1} 天 · {formatDayDate(day)}</option>)}
        </select>
      </label>
      <label className="flex min-h-11 items-center gap-3 text-body text-ink">
        <input data-review={reviewPrefix ? `${reviewPrefix}-privacy` : undefined} type="checkbox" className="size-5 shrink-0 accent-accent" checked={hidePrivate} onChange={event => onHidePrivateChange(event.target.checked)} />
        隐藏住址与座位号
      </label>
    </fieldset>
    <button data-review={reviewPrefix ? `${reviewPrefix}-generate` : undefined} disabled={disabled} aria-busy={generating} onClick={onGenerate} className="app-primary-cta inline-flex min-h-12 w-full items-center justify-center gap-2 text-label">
      {generating && <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />}{generating ? "正在生成…" : generateLabel}
    </button>
  </div>;
}
