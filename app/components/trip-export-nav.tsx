import Link from "next/link";
import { ArrowLeft, BookOpen, FileText, ImageIcon, Smartphone } from "lucide-react";

const formats = [
  ["mobile", "手机一页版", Smartphone],
  ["pdf", "PDF 旅行手册", BookOpen],
  ["image", "旅行长图", ImageIcon],
  ["text", "文字导出", FileText],
] as const;

export function TripExportNav({ tripId, current }: { tripId: string; current?: (typeof formats)[number][0] }) {
  return (
    <nav aria-label="导出格式" className="grid grid-cols-2 gap-1 rounded-xl border border-line-hairline bg-sunken p-1 sm:inline-grid sm:auto-cols-max sm:grid-flow-col sm:grid-cols-none">
      {formats.map(([format, label, Icon]) => (
        <Link key={format} href={`/trips/${tripId}/${format}`} aria-current={format === current ? "page" : undefined}
          className="inline-flex h-10 items-center justify-center gap-2 rounded-lg px-4 text-label text-ink-secondary transition-colors hover:bg-hover hover:text-ink active:bg-pressed aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-elev-1">
          <Icon aria-hidden="true" className="size-4" />{label}
        </Link>
      ))}
    </nav>
  );
}

export function TripWorkshopNav({ tripId }: { tripId: string; execution?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Link href={`/trips/${tripId}`} className="editorial-cover-chip">
        <ArrowLeft aria-hidden="true" className="size-4" />返回行程
      </Link>
      <span className="hidden font-serif text-title sm:inline">迹遇 · TraceMe</span>
    </div>
  );
}
