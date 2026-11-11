import { renderLongImageHtml } from "./long-image-html";
import { exportPrivacy } from "./export-privacy";
import { sortPlanEvents } from "./plan";
import { projectExportDays } from "./export-projection";
import { calculateBudgetSummary, costCategoryOrder, costCategoryLabels, costItemLineTotals, formatMoneyRange } from "./budget";
import { evidenceFieldLabels, evidenceStatusLabels } from "./evidence";
import { formatRedlineTime } from "./redlines";
import { type ExportSnapshot, type MobileExportOptions } from "./export-snapshot";
import type { PdfContentOptions } from "./pdf";

export async function renderPdfHtml(snapshot: ExportSnapshot, options: MobileExportOptions, content: PdfContentOptions) {
  const { plan } = snapshot, { text: t } = exportPrivacy(snapshot, options);
  const events = sortPlanEvents(plan.events);
  const { selectedEvents: selected } = projectExportDays(plan, options.dates);
  const label = (id: string) => { const e = events.find((v) => v.id === id); return e ? `${e.dayNumber}.${events.filter((v) => v.date === e.date).findIndex((v) => v.id === id) + 1}` : "已移除项目"; };
  const p = (s: string) => `<p>${t(s)}</p>`;
  const title = content.mode === "complete" ? "完整旅行手册" : "简化旅行资料（无地图）";
  const includeMap = content.mode === "complete" && options.includeMap !== false;
  // Notes copied into a checklist/reminder remain fully readable beside the
  // event. Use an explicit printed reference instead of repeating them twice.
  const referenceRepeatedNote = (note: string | null | undefined, eventId: string | null | undefined) => {
    const event = events.find((item) => item.id === eventId);
    return note && event?.note === note ? `详细说明见每日时间轴 ${label(event.id)}。` : note;
  };
  const printSnapshot: ExportSnapshot = { ...snapshot,
    checklist: { ...snapshot.checklist, items: snapshot.checklist.items.map((item) => ({ ...item, note: referenceRepeatedNote(item.note, item.eventId) ?? item.note })) },
    ...(snapshot.advisories ? { advisories: { ...snapshot.advisories, items: snapshot.advisories.items.map((item) => ({ ...item, reason: referenceRepeatedNote(item.reason, item.eventId) ?? item.reason })) } } : {}),
  };
  const recommendations = ([ ["activity", "景点推荐与已选安排"], ["meal", "餐厅推荐与已选安排"], ["accommodation", "住宿区域与入住安排"] ] as const).map(([type, heading]) => {
    const items = selected.filter((e) => e.type === type && (e.accommodationSelection || e.attractionSelection || e.restaurantSelection));
    if (!items.length) return "";
    return `<section class="chapter"><h2>${heading}</h2>${p("已保存的用户选择摘要；具体时间与说明见每日时间轴。")}${items.length ? items.map((e) => {
      const stay = e.accommodationSelection, choice = e.attractionSelection ?? e.restaurantSelection;
      return `<article class="recommendation"><h3>${t(`${label(e.id)} · ${e.locationName || e.title}`)}</h3>${p(stay ? `${stay.areaName} · ${stay.kind === "area" ? "住宿区域参考，非已订酒店" : "用户记录酒店，预订情况请核对"}。${stay.checkIn} 至 ${stay.checkOut}，${stay.roomCount} 间 / ${stay.nightCount} 晚；入住 ${stay.checkInFrom ?? "待确认"}，退房 ${stay.checkOutBy ?? "待确认"}，寄存 ${stay.luggageStorage === "available" ? "用户记录可用" : stay.luggageStorage === "unavailable" ? "不可用" : "待确认"}。${stay.conditionNote}` : choice ? "用户已从推荐入口选择，开放、预约、价格请以适用来源及本人确认结果为准。" : "尚未保存具体推荐选择，当前为计划安排。")}${p(`详情与交通见每日时间轴 ${label(e.id)}。`)}</article>`;
    }).join("") : p("所选安排已列在每日时间轴；出发前核对开放、预约与价格。")}</section>`;
  }).join("");
  const budget = calculateBudgetSummary(plan.costs, plan.requestSnapshot);
  const overviewCategoriesHtml = '<div class="budget-category-strip">' + budget.categories.map((category) =>
    p(costCategoryLabels[category.category] + "：" + formatMoneyRange(category.minTotalCents, category.maxTotalCents)
      + (category.unknownItemCount ? "，" + category.unknownItemCount + " 项金额未知" : ""))).join("") + "</div>";
  const eventOrder = new Map(events.map((event, index) => [event.id, index]));
  const orderedCosts = [...plan.costs].sort((left, right) =>
    (eventOrder.get(left.linkedEventId) ?? Number.MAX_SAFE_INTEGER) -
    (eventOrder.get(right.linkedEventId) ?? Number.MAX_SAFE_INTEGER) ||
    costCategoryOrder.indexOf(left.category) - costCategoryOrder.indexOf(right.category) ||
    left.id.localeCompare(right.id));
  const costDescription = (c: (typeof plan.costs)[number]) => {
    const certainty = c.certainty === "estimated" ? "估算" : c.certainty === "user_confirmed" ? "已确认" : "待确认";
    if (c.category === "accommodation") return `${costCategoryLabels[c.category]} · ${(c.nightCount ?? budget.factors.nightCount)}晚${certainty}`;
    if (c.unit === "per_person") return `${costCategoryLabels[c.category]} · ${(c.dinerCount ?? budget.factors.travelerCount)}人${certainty}`;
    if (c.unit === "per_ticket") return `${costCategoryLabels[c.category]} · ${(c.quantity ?? 1)}张${certainty}`;
    return `${costCategoryLabels[c.category]} · ${certainty}`;
  };
  const budgetHtml = `<section class="chapter"><h2>全程预算与费用明细</h2>${p(`全程已知费用合计 ${formatMoneyRange(budget.totalMinCents, budget.totalMaxCents)}；另有 ${budget.unknownItemCount} 项金额待确认。${options.dates ? "即使仅选部分日期，以下仍为全程口径。" : ""}`)}${p(`已支付已知下限 ${formatMoneyRange(budget.paidMinCents, budget.paidMinCents)}；退款待处理 ${budget.refundPendingItemCount} 项。未知金额不按零计算，取消活动不代表退款。`)}<div class="budget-category-strip">${budget.categories.map((c) => p(`${costCategoryLabels[c.category]}：${formatMoneyRange(c.minTotalCents, c.maxTotalCents)}；${c.unknownItemCount} 项金额待确认。`)).join("")}</div><div class="cost-grid">${orderedCosts.map((c) => {
    const total = costItemLineTotals(c, budget.factors), event = events.find((e) => e.id === c.linkedEventId);
    return `<article class="cost"><p><strong>${t(`${label(c.linkedEventId)} · ${event?.title ?? costCategoryLabels[c.category]}`)}</strong><span class="cost-amount">${t(formatMoneyRange(total.minCents, total.maxCents))}</span></p>${p(costDescription(c))}</article>`;
  }).join("")}</div></section>`;
  const sources = `<section class="chapter"><h2>资料来源与适用范围</h2>${p("编号与每日时间轴一致；来源状态仅对应导出时的资料。地图署名与照片许可附在对应图下。未列出的开放、价格、预约信息仍待确认。")}${snapshot.evidence.filter((f) => selected.some((e) => e.id === f.eventId)).map((f, i) => p(`来源 ${i + 1} · ${label(f.eventId)} · ${evidenceFieldLabels[f.field]}：${f.source}；${evidenceStatusLabels[f.status]}，获取 ${formatRedlineTime(f.retrievedAt)}。详细内容见对应时间轴。`)).join("")}${p("票面、座位、住宿条件、清单与完成状态来自用户记录；交通路线的来源及获取时间见相应时间轴，时间红线为程序按保存条件计算，估算不等于承诺。")}${p("地图按实际来源和所选日期预检；未生成地图的日期保留原因与访问顺序，未将原地点改标为其他来源。已绘制地图的署名见当日图下，不用于导航。中文字体 Noto Sans SC / SIL Open Font License 1.1。")}</section>`;
  return renderLongImageHtml(printSnapshot, options, { includeMap, includePhotos: content.includePhotos }, {
    kind: title, overviewTitle: "旅行总览", readHint: "按页码阅读每日访问顺序、时间轴及后续章节。",
    overviewCategoriesHtml, beforePreparationHtml: recommendations + budgetHtml, afterPreparationHtml: sources,
    headerHtml: '<div class="contents"><h2>随身目录</h2>' + p("旅行总览 / 时间红线 / 每日访问顺序与时间轴 / 全程预算 / 行前核对 / 来源") + "</div>",
    pdfMode: content.mode, styles: PDF_CSS, compactTimeline: true,
  });
}

const PDF_CSS = `
:root{--bg-canvas:#FFFFFF;--bg-sunken:#FFFFFF;--accent-soft:#FFFFFF;--accent-line:#B5CCBE;--line-hairline:#DFE0DF;--line-default:#C8CAC9;--warning-bg:#FFFFFF;--info-bg:#FFFFFF;--success-bg:#FFFFFF;--stage-bg:var(--bg-surface);--stage-fg:var(--fg-primary);--stage-fg-secondary:var(--fg-secondary);--stage-fg-tertiary:var(--fg-tertiary);--stage-line:var(--line-default);--stage-line-strong:var(--line-default);--stage-fill:var(--bg-surface);--ff-sans:"Noto Sans SC",sans-serif;--fs-h2:20pt;--fs-h3:14pt;--fs-title:11pt;--fs-body:10pt;--fs-small:8.5pt;--fs-label:8.5pt;--fs-caption:7.5pt}
#preparation li{list-style:none;display:block}
@page{size:A4 portrait;margin:14mm 16mm 16mm}html{scroll-padding:0}body{width:178mm;line-height:1.5}header,main,footer{padding:0;margin:0;max-width:none}header{padding:10.5pt 13.5pt 9pt;border-top:3pt solid var(--accent)}h1{line-height:1.25;margin:5.25pt 0 6.75pt}h2{margin:0 0 6pt}h2 span{display:inline;margin-left:6pt}h3{margin:3pt 0}
.document-kind{display:inline-block;margin:0;padding:2.25pt 6pt;border-radius:749.25pt;background:var(--accent);color:var(--bg-surface);font-size:var(--fs-small)}.cover-meta{gap:3pt;margin-bottom:5.25pt}.cover-meta>span{padding:1.5pt 5.25pt;color:var(--fg-secondary)}.deadline-pill{margin:0 4.5pt 3.75pt 0;padding:2.25pt 6pt}
.day-route{margin:0 0 5.25pt;padding:4.5pt 6pt}.day-route>p{letter-spacing:.08em}.day-route>div{gap:3pt;margin-top:2.25pt}.event,.redline,.recommendation,.cost,.advisory,.source{border-radius:3.75pt;padding:6pt 7.5pt;margin:0 0 5.25pt}.event,.recommendation,.cost,.advisory,.source{border:.75pt solid var(--line-hairline)}.budget-category-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3pt 9pt;margin:4.5pt 0 6pt;padding:4.5pt 6pt;border-radius:3.75pt;border:.75pt solid var(--line-default)}.budget-category-strip p{margin:0}
.cost-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:4.5pt 10.5pt;align-items:stretch}.cost-grid>div{display:flex;flex-direction:column;min-width:0}.cost-grid .cost{flex:1;break-inside:avoid;margin:0 0 3.75pt;padding:3.75pt 5.25pt}.cost-grid .cost-amount{float:none;display:block;margin:.75pt 0}.advisory{padding:4.5pt 6pt;margin-bottom:3.75pt;line-height:1.35}.advisory h3,.advisory p{margin:1.5pt 0}#preparation{line-height:1.4}#preparation li{margin:2.25pt 0;padding:3.75pt 6pt;border-bottom:.75pt solid var(--line-hairline);border-radius:2.25pt;break-inside:avoid}.cost{padding:3.75pt 6pt;margin-bottom:3pt}.cost p{margin:1.5pt 0}.cost-amount{float:right;font-weight:var(--fw-semibold);color:var(--accent);margin-left:7.5pt}.event p,p{margin:2.25pt 0}.number{border:.5pt solid var(--accent-line)}.notice,.warning{padding:3.75pt 6pt}.next{padding-top:3pt}.contents{margin-top:6.75pt;padding-top:5.25pt;border-top:.75pt solid var(--line-default)}.contents h2{font-size:var(--fs-title);margin:0}
.credit{line-height:1.55;overflow-wrap:anywhere}figure{margin:0 0 5.25pt}figure img{display:block;width:100%;max-height:112.5pt;object-fit:contain;background:var(--bg-sunken)}.map{margin:0 0 6pt;padding:5.25pt 6pt;border:.75pt solid var(--line-hairline);border-radius:3.75pt}.map h3{margin-top:0}.map-legend,.map .credit{line-height:1.35}.weather{padding:3.75pt 5.25pt}li{margin:2.25pt 0}details summary{padding:2.25pt 0;min-height:0}section{margin:0}
.pdf-page{width:178mm;height:266mm;position:relative;break-after:page;padding:8mm 0 9mm}.pdf-page:last-child{break-after:auto}.pdf-content{height:100%;display:flow-root}.pdf-header,.pdf-footer{position:absolute;left:0;right:0;font-size:var(--fs-caption);color:var(--fg-tertiary)}.pdf-header{top:0;border-bottom:.75pt solid var(--line-default);padding-bottom:3pt}.pdf-footer{bottom:0;border-top:.75pt solid var(--line-default);padding-top:3pt;display:flex;justify-content:space-between}.continuation{font-size:var(--fs-small);color:var(--fg-tertiary)}.pdf-content>section{margin-bottom:5.25pt}.pdf-content>*{max-width:100%}p,li{orphans:3;widows:3}footer{border:0;padding:2.25pt 0;line-height:1.4}footer p{margin:1.5pt 0}ul{padding-left:13.5pt}.event-head p{margin:0}
`;
