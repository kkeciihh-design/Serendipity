import Link from "next/link";
import { ArrowLeft, BookOpen, FileText, ImageIcon, Smartphone } from "lucide-react";

export const tripExportFormats = [
  ["mobile", "手机离线一页版", Smartphone, "没网也能随手翻看"],
  ["pdf", "PDF 旅行手册", BookOpen, "适合打印与存档"],
  ["image", "旅行长图", ImageIcon, "存进相册随时翻"],
  ["text", "文字与 Markdown", FileText, "复制到备忘录或分享"],
] as const;

export function TripExportNav({ tripId, current }: { tripId: string; current?: (typeof tripExportFormats)[number][0] }) {
  return (
    <nav aria-label="导出格式" className="grid grid-cols-2 gap-1 rounded-xl border border-line-hairline bg-sunken p-1 sm:inline-grid sm:auto-cols-max sm:grid-flow-col sm:grid-cols-none">
      {tripExportFormats.map(([format, label, Icon]) => (
        <Link key={format} href={`/trips/${tripId}/${format}`} aria-current={format === current ? "page" : undefined}
          className="inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-small text-ink-secondary transition-colors hover:bg-hover hover:text-ink active:bg-pressed aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-elev-1 sm:px-4 sm:text-label">
          <Icon aria-hidden="true" className="size-4 shrink-0" />{label}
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
