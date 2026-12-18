import type { RouteLeg, RouteMode } from "@/lib/routes";
import { chinaDateTimeInput, formatRouteFare, safeReferenceUrl } from "@/lib/transit-reference";

export const routeModeLabels: Record<RouteMode, string> = {
  walking: "步行",
  public_transit: "地铁/公交",
  driving: "驾车/打车",
};
export function routeModeDisplay(route: Pick<RouteLeg, "mode"> & { illustrative?: boolean }) {
  return route.illustrative ? "动线示意（路线待查）" : routeModeLabels[route.mode];
}
const statusLabels: Record<RouteLeg["status"], string> = {
  verified: "已核实",
  estimated: "估算",
  pending_confirmation: "待确认",
  unavailable: "暂无可用路线",
};
function durationLabel(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60 ? `${minutes % 60} 分钟` : ""}`.trim();
}
function distanceLabel(meters: number) {
  return meters >= 1_000 ? `${(meters / 1_000).toFixed(meters >= 10_000 ? 0 : 1)} 公里` : `${meters} 米`;
}
export function RouteSummary({ route, selectionChanged = false, compact = false }: { route: RouteLeg & { illustrative?: boolean }; selectionChanged?: boolean; compact?: boolean }) {
  if (route.illustrative) return <div className="mt-3 rounded-lg bg-sunken p-3 text-sm leading-6 text-ink-secondary"><p className="font-semibold text-ink">{routeModeDisplay(route)}</p><p>这条线仅连接行程节点，未查询路线，不表示步行、距离或耗时。</p></div>;
  const reference = route.manualReference;
  const stale = Boolean(reference?.requiresReconfirmation || selectionChanged);
  const sourceUrl = safeReferenceUrl(reference?.sourceUrl);
  const unavailable = reference?.availability === "no_service" || route.status === "unavailable";
  const status = reference
    ? stale ? "人工参考 · 需重新核实" : unavailable ? "人工记录：无路线／停运 · 待确认" : reference.availability === "unknown" ? "人工记录：信息不足 · 待确认" : "人工参考 · 待确认"
    : stale ? "原路线 · 需重新查询" : statusLabels[route.status];
  const fare = reference?.fareCents !== undefined ? reference.fareCents : route.cost.minCents;
  const fareLabel = !reference && route.cost.minCents !== route.cost.maxCents && route.cost.minCents !== null && route.cost.maxCents !== null
    ? `${formatRouteFare(route.cost.minCents)}–${formatRouteFare(route.cost.maxCents)}`
    : formatRouteFare(fare);
  const referenceSeconds = reference?.durationMinutes ? reference.durationMinutes * 60 : null;
  const seconds = reference ? referenceSeconds : route.durationSeconds;
  return <div className="mt-3 min-w-0 break-words rounded-lg bg-surface p-3 text-sm leading-6">
    <p className="font-semibold text-ink">{routeModeDisplay(route)}｜{status}{!unavailable && seconds !== null ? `｜${stale ? "原参考耗时 " : ""}${durationLabel(seconds)}` : ""}{!reference && !compact && !unavailable && route.distanceMeters !== null && route.distanceMeters > 0 ? `｜${distanceLabel(route.distanceMeters)}` : ""}</p>
    <p className="text-ink-secondary">{stale ? "原记录适用" : "适用"}：{reference?.date ?? route.date} {reference?.departureTime ?? route.departureTime}（北京时间）{!reference && !unavailable ? `｜有效时刻 ${route.validFromTime}–${route.validUntilTime}` : ""}</p>
    {!unavailable ? <p className="text-ink-secondary">{!stale && route.arrivalDate && route.arrivalTime ? `参考到达 ${route.arrivalDate} ${route.arrivalTime}｜` : ""}{seconds === null ? "耗时未知｜" : ""}{stale ? "原记录" : ""}{route.mode === "public_transit" ? reference?.fareBasis === "total" ? "整组总票价" : "每人票价" : "费用"}：{fareLabel}</p> : <p className="text-ink-secondary">{stale ? "原记录显示无路线或停运，请按新日期与时刻重新查阅。" : "该时刻记录为无路线或停运，实际运营情况仍需确认。"}</p>}
    {reference ? <>
      <p className="text-ink-secondary">人工录入参考，不支持自动查询未来班次；更换日期、地点或时刻后须重新查阅。</p>
      <p className="text-ink-secondary">来源：{reference.sourceName}{sourceUrl ? <> · <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="text-accent underline">查看来源</a></> : null}｜查阅于 {chinaDateTimeInput(reference.checkedAt).replace("T", " ")}（北京时间）</p>
    </> : <>
      <p className="text-ink-secondary">{route.scheduleBasis}</p>
      <p className="text-ink-secondary">{route.futureQueryCapability ? "支持按未来时刻查询" : "缺少未来时刻能力，结果仅适用于本次出发时刻"}｜来源：{route.source}</p>
      {!compact && route.candidateRecheck.status !== "not_applicable" ? <p className="text-ink-secondary">候选复核：{route.candidateRecheck.attempts} 轮｜{route.candidateRecheck.reason}</p> : null}
    </>}
    {route.conflict ? <p className="font-medium text-danger">{route.conflict}</p> : null}
    {reference ? <details className="mt-2"><summary className="cursor-pointer text-accent">查看人工记录</summary><p className="mt-2 whitespace-pre-wrap text-ink-secondary">{reference.instructions}</p></details> : route.steps.length ? <details className="mt-2"><summary className="cursor-pointer text-accent">查看路线步骤</summary><ol className="mt-2 space-y-1 text-ink-secondary">{route.steps.map((step, index) => <li key={`${route.id}-${index}`}>{index + 1}. {step.instruction}{step.durationSeconds ? `｜${durationLabel(step.durationSeconds)}` : ""}{step.line ? `｜${step.line}` : ""}{step.departureTime ? `｜${step.departureTime} 上车` : ""}{step.arrivalTime ? `｜${step.arrivalTime} 下车` : ""}</li>)}</ol></details> : <p className="mt-2 text-ink-secondary">没有可用步骤。</p>}
    {reference?.draftSource ? <details className="mt-2"><summary className="cursor-pointer text-accent">查看分享原文</summary><p className="mt-2 whitespace-pre-wrap text-ink-secondary">{reference.draftSource.rawText}</p></details> : null}
  </div>;
}
