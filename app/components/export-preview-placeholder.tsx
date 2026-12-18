import { CalendarDays, MapPinned, ShieldCheck, Sparkles } from "lucide-react";

export type PreviewKind = "mobile" | "pdf" | "image" | "text";
const content: Record<PreviewKind, { title: string; first: string; second: string; details: string[] }> = {
  mobile: { title: "手机离线一页版", first: "DAY 01 · 行程安排", second: "地点、路线与出行提醒", details: ["按天翻看，离线可读", "地图、地址与行程在一页"] },
  pdf: { title: "PDF 旅行手册", first: "每日安排", second: "地点、路线与出行提醒", details: ["适合打印与留档", "每天一页，清晰易查"] },
  image: { title: "旅行长图", first: "DAY 01 · 动线示意", second: "每日安排与出行备忘", details: ["分日保存到相册", "分享时一眼看懂行程"] },
  text: { title: "旅行文字", first: "09:00　查看当日安排", second: "12:00　当地特色一餐", details: ["纯文本或 Markdown", "方便复制和临时修改"] },
};

export function exportPreviewLabels(destination?: string | null, tripTitle?: string | null) {
  const city = destination?.trim() || "你的旅程";
  const title = tripTitle?.trim() || "";
  const neutralFallback = /^(?:下一站|目的地待补充)(?:\s*·|$)/.test(title);
  return {
    destination: city,
    tripTitle: title && !neutralFallback ? title : city,
    dailyTitle: `${city} · 每日安排`,
    travelNote: `${city} · 出行备忘`,
    localMeal: destination?.trim() ? `${city} · 当地特色一餐` : "当地特色一餐",
  };
}

export function ExportPreviewPlaceholder({ kind, destination, tripTitle }: { kind: PreviewKind; destination?: string | null; tripTitle?: string | null }) {
  const item = content[kind], labels = exportPreviewLabels(destination, tripTitle);
  return <div className="mt-5 rounded-2xl border border-line-hairline bg-gradient-to-br from-surface via-surface to-accent-soft/45 p-5 sm:p-7">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><p className="text-caption uppercase tracking-[.16em] text-ink-tertiary">成品预览</p><h3 className="mt-1 font-serif text-title text-ink">{item.title}</h3></div>
      <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line-hairline bg-surface/80 px-3 text-caption text-ink-secondary"><Sparkles aria-hidden="true" className="size-3.5 text-accent" />生成后即可查看</span>
    </div>
    {kind === "mobile" ? <div className="mx-auto mt-6 w-48 rounded-[2rem] border-[5px] border-slate-800 bg-white p-2 shadow-xl">
      <div className="mx-auto mb-3 h-1 w-12 rounded-full bg-slate-300" /><div className="rounded-3xl bg-gradient-to-br from-sky-100 to-emerald-50 p-3"><p className="text-[10px] text-slate-500">{labels.dailyTitle}</p><p className="mt-1 font-serif text-sm text-slate-800">{labels.tripTitle}</p></div>
      {[item.first, item.second].map((line) => <div key={line} className="mt-3 rounded-xl border border-slate-100 p-3"><span className="text-[9px] text-sky-700">行程安排</span><p className="mt-1 text-[10px] text-slate-700">{line}</p></div>)}
      <div className="mt-3 flex items-center gap-1 rounded-xl bg-slate-50 p-2 text-[9px] text-slate-500"><MapPinned aria-hidden="true" className="size-3" />随身地图与地点</div>
    </div> : kind === "pdf" ? <div className="mx-auto mt-6 grid max-w-md grid-cols-2 gap-2 rounded-xl bg-slate-200 p-3 shadow-lg sm:gap-3 sm:p-4">
      {[item.first, item.second].map((line, index) => <div key={line} className="aspect-[.72] rounded-md bg-white p-3 shadow-sm sm:p-4"><p className="text-[9px] tracking-[.14em] text-sky-700">{index === 0 ? labels.dailyTitle : labels.travelNote}</p><p className="mt-5 font-serif text-xs leading-5 text-slate-800 sm:text-sm">{index === 0 ? labels.tripTitle : line}</p><div className="mt-3 space-y-2">{[1, 2, 3].map((n) => <span key={n} className="block h-1 rounded bg-slate-100" />)}</div></div>)}
    </div> : kind === "image" ? <div className="mx-auto mt-6 max-w-[280px] overflow-hidden rounded-2xl border border-white bg-white shadow-xl">
      <div className="bg-gradient-to-b from-sky-200 via-teal-100 to-amber-50 px-5 pb-7 pt-6"><p className="text-[9px] uppercase tracking-[.18em] text-sky-900/60">{labels.dailyTitle}</p><p className="mt-1 font-serif text-lg text-slate-800">{labels.tripTitle}</p><div className="mt-7 space-y-3">{[item.first, item.second].map((line) => <p key={line} className="rounded-lg bg-white/70 px-3 py-2 text-[10px] text-slate-700">{line}</p>)}</div></div>
    </div> : <div className="mx-auto mt-6 max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-lg sm:p-6">
      <div className="flex items-center gap-2 border-b border-slate-100 pb-3"><CalendarDays aria-hidden="true" className="size-4 text-sky-700" /><span className="font-serif text-sm text-slate-800">{labels.travelNote}</span></div><div className="mt-4 space-y-3 font-mono text-[10px] leading-5 text-slate-600 sm:text-xs">{[item.first, labels.localMeal, "出行与预约信息请在出发前核对"].map((line) => <p key={line} className="border-b border-dashed border-slate-100 pb-2">{line}</p>)}</div>
    </div>}
    <ul className="mx-auto mt-5 grid max-w-lg gap-2 sm:grid-cols-2">{item.details.map((detail) => <li key={detail} className="flex items-center gap-2 rounded-lg bg-white/70 px-3 py-2 text-small text-ink-secondary"><ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-accent" />{detail}</li>)}</ul>
  </div>;
}
