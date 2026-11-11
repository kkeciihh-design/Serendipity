"use client";
import Link from "next/link";
import { CalendarDays, ListChecks, Map, MoreHorizontal, Wallet } from "lucide-react";
const links = [["timeline", "行程", CalendarDays], ["map", "地图", Map], ["checklist", "清单", ListChecks], ["budget", "预算", Wallet], ["more", "更多", MoreHorizontal]] as const;
export function TripBottomNav({ tripId, active, onSelect }: { tripId: string; active?: string; onSelect?: (view: typeof links[number][0]) => void }) {
  const selected = active && !links.some(([view]) => view === active) ? "more" : active;
  return <nav aria-label="行程视图" className="glass-light fixed inset-x-0 bottom-0 z-(--z-sticky) border-t border-line-hairline pb-[env(safe-area-inset-bottom)] sm:hidden">
    <div className="mx-auto grid max-w-lg grid-cols-5">{links.map(([view, label, Icon]) => {
      const style = "relative flex min-h-(--bottom-nav-h) flex-col items-center justify-center gap-0.5 text-caption font-medium text-ink-tertiary transition-colors active:bg-pressed aria-[current=page]:text-accent aria-[current=page]:before:absolute aria-[current=page]:before:inset-x-1/3 aria-[current=page]:before:top-0 aria-[current=page]:before:h-0.5 aria-[current=page]:before:rounded-full aria-[current=page]:before:bg-accent";
      const content = <><Icon aria-hidden="true" className="size-5" />{label}</>;
      return onSelect ? <button key={view} type="button" className={style} aria-current={selected === view ? "page" : undefined} onClick={() => onSelect(view)}>{content}</button>
        : <Link key={view} className={style} href={`/trips/${tripId}?view=${view}#plan-views`}>{content}</Link>;
    })}</div>
  </nav>;
}
