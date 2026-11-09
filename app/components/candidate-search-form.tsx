"use client";

import { useState } from "react";
import type { CandidateSearchContext } from "@/lib/candidate-source";

export function CandidateSearchForm({ context, disabled, searching, onSearch }: {
  context: CandidateSearchContext; disabled: boolean; searching: boolean;
  onSearch: (input: { city: string; keywords: string }) => void;
}) {
  const [city, setCity] = useState(context.city);
  const [keywords, setKeywords] = useState(context.keywords);
  return <form data-review="candidate-search-form" aria-label="搜索来源候选" className="space-y-3 rounded-md border border-sand bg-white p-4" onSubmit={(event) => {
    event.preventDefault(); if (!disabled && city.trim() && keywords.trim()) onSearch({ city: city.trim(), keywords: keywords.trim() });
  }}>
    <p className="font-semibold">搜索其他地点</p>
    <p className="text-sm leading-6 text-graphite">填写具体景点、入口或门店名称后主动搜索。地图结果只提供地点依据，营业、菜单、票价与排队仍待确认。</p>
    <p className="text-sm leading-6 text-graphite">仅查询公共地点，使用设置中选定的地图来源。免费地点服务按 <a href="https://operations.osmfoundation.org/policies/nominatim/" target="_blank" rel="noopener noreferrer" className="text-sage underline">Nominatim 使用规则</a>串行请求（不超过每秒一次）并缓存；不是全量地点发现。</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-sm">所属城市或县区<input value={city} maxLength={100} disabled={disabled} onChange={(event) => setCity(event.target.value)} required className="mt-1 min-h-11 w-full rounded-md border border-sand px-3" /></label>
      <label className="text-sm">地点名称<input value={keywords} maxLength={120} disabled={disabled} onChange={(event) => setKeywords(event.target.value)} required className="mt-1 min-h-11 w-full rounded-md border border-sand px-3" /></label>
    </div>
    {context.ambiguous ? <p className="text-sm text-clay-ink">本项所属区域有歧义，请先在行程中明确所属段或地点。</p> : null}
    <button type="submit" disabled={disabled || context.ambiguous || !city.trim() || !keywords.trim()} className="min-h-11 rounded-md border border-sage px-3 font-semibold text-sage disabled:opacity-50">{searching ? "正在搜索来源候选…" : "搜索来源候选"}</button>
  </form>;
}
