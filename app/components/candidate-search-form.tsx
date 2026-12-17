"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import type { CandidateSearchContext } from "@/lib/candidate-source";
import Link from "next/link";

export function CandidateSearchForm({ context, disabled, searching, onSearch }: {
  context: CandidateSearchContext; disabled: boolean; searching: boolean;
  onSearch: (input: { city: string; keywords: string }) => void;
}) {
  const [city, setCity] = useState(context.city);
  const [keywords, setKeywords] = useState(context.keywords);
  const amapUrl = `https://www.amap.com/search?query=${encodeURIComponent(`${city.trim()} ${keywords.trim()}`.trim())}`;
  return <form data-review="candidate-search-form" aria-label="搜索来源候选" className="space-y-3 rounded-lg border border-line bg-surface p-4" onSubmit={(event) => {
    event.preventDefault(); if (!disabled && city.trim() && keywords.trim()) onSearch({ city: city.trim(), keywords: keywords.trim() });
  }}>
    <p className="font-semibold">搜索其他地点</p>
    <p className="text-sm leading-6 text-ink-secondary">搜索公开地点和店名。营业时间、预约、菜单与票价，请临行前再核对。</p>
    <details className="group text-sm text-ink-tertiary">
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-2 [&::-webkit-details-marker]:hidden">关于地点搜索<ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" /></summary>
      <p className="leading-6">搜索会使用所选地图服务。若选择开放地点服务，查询会适当间隔并缓存结果。地点结果用于辅助核对，并非完整目录。</p>
      <p className="mt-1 leading-6">部分地点服务的<a href="https://operations.osmfoundation.org/policies/nominatim/" target="_blank" rel="noopener noreferrer" className="text-accent underline">使用说明</a>。</p>
    </details>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">所属城市或县区<input value={city} maxLength={100} disabled={disabled} onChange={(event) => setCity(event.target.value)} required className="field-control mt-1" /></label>
      <label className="text-sm">地点名称<input value={keywords} maxLength={120} disabled={disabled} onChange={(event) => setKeywords(event.target.value)} required className="field-control mt-1" /></label>
    </div>
    {context.ambiguous ? <p className="text-sm text-danger">本项所属区域有歧义，请先在行程中明确所属段或地点。</p> : null}
    <button type="submit" disabled={disabled || context.ambiguous || !city.trim() || !keywords.trim()} className="btn-secondary min-h-11">{searching ? "正在搜索来源候选…" : "搜索来源候选"}</button>
    <div className="space-y-1 rounded-lg bg-sunken p-3 text-sm text-ink-secondary">
      <p>免费地图目录覆盖有限，可能暂未收录小店或连接较慢。也可以<a href={amapUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline">在高德地图网页版搜索「{keywords.trim() || "该地点"}」</a>查看地图信息。</p>
      <p>搜店不是必经步骤，你可以直接在时间轴编辑名称与备注。</p>
      <Link href="/settings#sources" className="inline-flex min-h-9 items-center text-accent underline">去设置地图服务（免费高德地图 Key）</Link>
    </div>
  </form>;
}
