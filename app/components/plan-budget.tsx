"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  BadgeCheck,
  Banknote,
  CircleAlert,
  Coins,
  PencilLine,
  Save,
  X,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  calculateBudgetSummary,
  costCategoryLabels,
  costCategoryOrder,
  costCertaintyLabels,
  costItemLineTotals,
  costItemQuantityDescription,
  costPaymentLabels,
  costUnitLabels,
  formatMoneyRange,
  formatMoneyValue,
  overspendStatusLabels,
  type CostPaymentStatus,
  type CostPricingUnit,
  type PlanCostItem,
} from "@/lib/budget";
import type { PlanVersionClient } from "./plan-overview";
import { useVersionedDraft } from "./use-versioned-draft";
import { travelBudgetCategories } from "@/lib/budget-presentation";
import { budgetAmountTotal, readBudgetPolicy, type BudgetAmount } from "@/lib/budget-policy";
import type { BudgetAdoptionPreview } from "@/lib/budget-adoption-service";
import styles from "./plan-workspace.module.css";

type CostDraft = {
  amountYuan: string;
  maxAmountYuan: string;
  unit: CostPricingUnit;
  quantity: string;
  nightCount: string;
  paymentStatus: CostPaymentStatus;
};

type Feedback = {
  tone: "error" | "info" | "success";
  message: string;
};

const pricingUnits: readonly CostPricingUnit[] = [
  "one_time",
  "per_person",
  "per_room_per_night",
  "per_night",
  "per_ticket",
];

const paymentStatuses: readonly CostPaymentStatus[] = [
  "not_paid",
  "paid",
  "refund_pending",
];

const categoryColors = { transport: "#2C5A73", accommodation: "#3F4773", meal: "#C85A32", ticket: "#1B4332", local_transport: "#7C907A", other: "#9E6B28" };
const pendingBadge = "inline-flex items-center rounded-full bg-[#FBF4E8] px-2.5 py-0.5 text-xs font-medium text-[#8C5A20]";

function centsToYuanInput(cents: number | null) {
  return cents === null ? "" : `${formatMoneyValue(cents)}`;
}

function createDraft(cost: PlanCostItem, tripNightCount: number): CostDraft {
  return {
    amountYuan: centsToYuanInput(cost.unitAmountCents),
    maxAmountYuan: centsToYuanInput(cost.unitAmountMaxCents),
    unit: cost.unit,
    quantity: cost.quantity === null ? "1" : `${cost.quantity}`,
    nightCount: String(cost.nightCount ?? (
      cost.unit === "per_room_per_night" || cost.unit === "per_night"
        ? Math.max(1, tripNightCount)
        : 1
    )),
    paymentStatus: cost.paymentStatus,
  };
}

function parseYuanToCents(value: string) {
  if (!value.trim()) {
    return null;
  }
  const yuan = Number(value);
  if (!Number.isFinite(yuan) || yuan < 0) {
    return Number.NaN;
  }
  return Math.round(yuan * 100);
}

const draftFieldLabels: Record<keyof CostDraft, string> = {
  amountYuan: "单价", maxAmountYuan: "区间上限", unit: "计价单位", quantity: "票数", nightCount: "计费晚数", paymentStatus: "支付状态",
};
const equalDraftField = (field: keyof CostDraft, left: string, right: string) => {
  if (field === "amountYuan" || field === "maxAmountYuan") {
    const a = parseYuanToCents(left); const b = parseYuanToCents(right);
    return Number.isNaN(a) || Number.isNaN(b) ? left === right : a === b;
  }
  if (field === "quantity" || field === "nightCount") return left.trim() && right.trim() ? Number(left) === Number(right) : left === right;
  return left === right;
};
const incomingDraftValue = (field: keyof CostDraft, value: string) => {
  if (field === "unit") return costUnitLabels[value as CostPricingUnit];
  if (field === "paymentStatus") return costPaymentLabels[value as CostPaymentStatus];
  return value || "（未知）";
};

async function readApiError(response: Response) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return (
    payload?.error ??
    `保存失败（HTTP ${response.status}）。当前计划保持不变，请稍后重试。`
  );
}

export function PlanBudget({
  tripId,
  plan,
  onSaved,
}: {
  tripId: string;
  plan: PlanVersionClient;
  onSaved: (plan: PlanVersionClient) => void;
}) {
  const [selectedCostId, setSelectedCostId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [adoption, setAdoption] = useState<BudgetAdoptionPreview | null>(null);
  const [adoptionBusy, setAdoptionBusy] = useState(false);
  const [adoptionMessage, setAdoptionMessage] = useState("");
  const policy = readBudgetPolicy(plan.requestSnapshot);
  const showAmount = (amount: BudgetAmount | null) => {
    if (!amount) return "未设置";
    const total = budgetAmountTotal(amount, plan.requestSnapshot.travelerCount);
    return `${formatMoneyValue(amount.amountCents)} 元（${amount.scope === "per_person" ? "人均" : "全程"}；全团 ${total === null ? "待确认人数" : `${formatMoneyValue(total)} 元`}）`;
  };
  const currentAdoption = adoption?.capture.planId === plan.id && adoption.capture.expectedEditRevision === plan.editRevision ? adoption : null;
  const checkBudget = async () => {
    setAdoptionBusy(true); setAdoptionMessage(""); setAdoption(null);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/budget-adoption?planVersion=${plan.versionNumber}&editRevision=${plan.editRevision}`);
      if (!response.ok) throw new Error(await readApiError(response));
      setAdoption(await response.json() as BudgetAdoptionPreview);
    } catch (error) { setAdoptionMessage(error instanceof Error ? error.message : "预算暂时无法检查。"); }
    finally { setAdoptionBusy(false); }
  };
  const applyBudget = async () => {
    if (!currentAdoption?.canApply) return;
    setAdoptionBusy(true); setAdoptionMessage("");
    try {
      const response = await businessFetch(`/api/trips/${tripId}/budget-adoption`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(currentAdoption.capture) });
      if (!response.ok) throw new Error(await readApiError(response));
      const { plan: saved } = await response.json() as { plan: PlanVersionClient };
      onSaved(saved); setAdoption(null);
      setAdoptionMessage(`已保存计划版本 ${saved.versionNumber}，采纳需求修订 ${saved.requestRevision} 的预算。原行程及确认事实已保留。`);
    } catch (error) { setAdoption(null); setAdoptionMessage(error instanceof Error ? error.message : "预算采纳失败，请重新检查。"); }
    finally { setAdoptionBusy(false); }
  };

  const summary = useMemo(
    () => calculateBudgetSummary(plan.costs, plan.requestSnapshot),
    [plan.costs, plan.requestSnapshot],
  );
  const categories = travelBudgetCategories(summary);
  const chartCategories = categories.filter((category) => category.maxTotalCents > 0);
  const eventsById = useMemo(
    () => new Map(plan.events.map((event) => [event.id, event])),
    [plan.events],
  );

  const selectedCost = plan.costs.find((cost) => cost.id === selectedCostId);
  const sourceDraft = useMemo(() => selectedCost ? createDraft(selectedCost, summary.factors.nightCount) : null, [selectedCost, summary.factors.nightCount]);
  const { draft, setDraft, resetDraft, acknowledgeSaved, conflicts } = useVersionedDraft({
    scope: tripId, version: `${plan.id}:${plan.editRevision ?? 0}`, itemId: selectedCostId, source: sourceDraft, equal: equalDraftField,
  });
  const canEdit = plan.isCurrent;
  const fieldsDisabled = !canEdit || isSaving;

  const saveCost = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEdit || !selectedCost || !draft) {
      return;
    }

    const unitAmountCents = parseYuanToCents(draft.amountYuan);
    const unitAmountMaxCents = parseYuanToCents(draft.maxAmountYuan);
    const quantity =
      draft.unit === "per_ticket" ? Number(draft.quantity) : null;
    const nightCount = draft.unit === "per_room_per_night" || draft.unit === "per_night"
      ? Number(draft.nightCount)
      : undefined;
    if (
      Number.isNaN(unitAmountCents) ||
      Number.isNaN(unitAmountMaxCents) ||
      (quantity !== null && (!Number.isInteger(quantity) || quantity < 1)) ||
      (nightCount !== undefined && (!Number.isInteger(nightCount) || nightCount < 1 || nightCount > summary.factors.nightCount))
    ) {
      setFeedback({
        tone: "error",
        message: `金额需为不小于 0 的数字；票数需为正整数，计费晚数需为 1 至 ${summary.factors.nightCount} 的整数，且不能超出实际入住覆盖。`,
      });
      return;
    }

    setIsSaving(true);
    setFeedback({ tone: "info", message: "正在保存费用修改..." });
    try {
      const response = await businessFetch(
        `/api/trips/${tripId}/plans/${plan.versionNumber}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "cost",
            expectedEditRevision: plan.editRevision ?? 0,
            costEdit: {
              costId: selectedCost.id,
              unit: draft.unit,
              unitAmountCents,
              unitAmountMaxCents,
              quantity,
              nightCount,
              paymentStatus: draft.paymentStatus,
            },
          }),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response));
      }

      const payload = (await response.json()) as { plan: PlanVersionClient };
      const savedCost = payload.plan.costs.find((item) => item.id === selectedCost.id);
      if (savedCost) acknowledgeSaved(savedCost.id, createDraft(savedCost, summary.factors.nightCount), `${payload.plan.id}:${payload.plan.editRevision ?? 0}`);
      onSaved(payload.plan);
      setFeedback({
        tone: "success",
        message: payload.plan.mutationStatus === "unchanged" ? "费用与当前记录相同，无需重复保存。" : `计划版本 ${payload.plan.versionNumber} 已保存；费用沿用本计划的需求快照。`,
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "保存失败。当前计划保持不变，请稍后重试。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const totalRange = formatMoneyRange(
    summary.totalMinCents,
    summary.totalMaxCents,
  );
  const perPersonRange =
    summary.perPersonMinCents === null
      ? null
      : formatMoneyRange(summary.perPersonMinCents, summary.perPersonMaxCents);
  const costEditor = selectedCost && draft ? (
    <section
          aria-labelledby="plan-cost-edit-title"
          className="mt-3 min-w-0 rounded-xl border border-sand/80 bg-[#FAF7F2] p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3
              id="plan-cost-edit-title"
              className="flex min-w-0 items-center gap-2 text-lg font-semibold text-charcoal"
            >
              <PencilLine aria-hidden="true" className="size-5 shrink-0 text-sage" />
              确认费用：{eventsById.get(selectedCost.linkedEventId)?.title ?? "已移除的安排"}
            </h3>
            <button
              type="button"
              onClick={() => {
                setSelectedCostId(null);
                setFeedback(null);
              }}
              className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 text-sm font-medium text-sage hover:bg-white/70"
            >
              <X aria-hidden="true" className="size-4" />
              收起
            </button>
          </div>

          {conflicts.length > 0 ? <div role="alert" className="mt-4 rounded-md bg-clay-soft px-4 py-3 text-sm leading-6 text-clay-ink">
            <p>新版本也修改了{conflicts.map((field) => draftFieldLabels[field]).join("、")}。你的未保存输入已保留，请核对后保存；选择“恢复原值”可采用新版本的值。</p>
            <ul className="mt-2">{conflicts.map((field) => <li key={field}>新版{draftFieldLabels[field]}：{sourceDraft ? incomingDraftValue(field, sourceDraft[field]) : "（未知）"}</li>)}</ul>
          </div> : null}
          <form onSubmit={saveCost} className="mt-4 grid gap-4 sm:grid-cols-2">
            <label className="block text-sm font-medium text-charcoal">
              单价（元，留空表示未知）
              <input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={draft.amountYuan}
                disabled={fieldsDisabled}
                onChange={(event) =>
                  setDraft({ ...draft, amountYuan: event.target.value })
                }
                className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              />
            </label>
            <label className="block text-sm font-medium text-charcoal">
              区间上限（元，可选）
              <input
                type="number"
                min={0}
                step="0.01"
                inputMode="decimal"
                value={draft.maxAmountYuan}
                disabled={fieldsDisabled}
                onChange={(event) =>
                  setDraft({ ...draft, maxAmountYuan: event.target.value })
                }
                className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              />
            </label>
            <label className="block text-sm font-medium text-charcoal">
              计价单位
              <select
                value={draft.unit}
                disabled={fieldsDisabled}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    unit: event.target.value as CostPricingUnit,
                  })
                }
                className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              >
                {pricingUnits.map((unit) => (
                  <option key={unit} value={unit}>
                    {costUnitLabels[unit]}
                  </option>
                ))}
              </select>
            </label>
            {draft.unit === "per_ticket" ? <label className="block text-sm font-medium text-charcoal">
              票数（按票计价时填写）
              <input
                type="number"
                min={1}
                step={1}
                value={draft.quantity}
                disabled={fieldsDisabled || draft.unit !== "per_ticket"}
                onChange={(event) =>
                  setDraft({ ...draft, quantity: event.target.value })
                }
                className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
              />
            </label> : null}

            {draft.unit === "per_room_per_night" || draft.unit === "per_night" ? (
              <label className="block text-sm font-medium text-charcoal">
                这笔住宿的计费晚数
                <input
                  type="number"
                  min={1}
                  max={summary.factors.nightCount}
                  step={1}
                  value={draft.nightCount}
                  disabled={fieldsDisabled}
                  onChange={(event) => setDraft({ ...draft, nightCount: event.target.value })}
                  className="mt-2 min-h-12 w-full rounded-md border border-sand bg-white px-4 py-3 text-base text-charcoal focus:border-sage focus:outline-none disabled:bg-graphite/10"
                />
                <span className="mt-1 block text-sm font-normal text-graphite">
                  每天单独记录的住宿填 1；同一笔覆盖多晚时填写实际晚数，其他住宿不要重复记录这些晚数。
                </span>
                {selectedCost.nightCount === undefined && (selectedCost.unit === "per_room_per_night" || selectedCost.unit === "per_night") ? (
                  <span className="mt-1 block text-sm font-normal text-clay-ink">
                    这笔旧费用原按全程 {summary.factors.nightCount} 晚计算，请核对实际覆盖晚数后确认。历史版本的金额会保留。
                  </span>
                ) : null}
              </label>
            ) : null}

            <fieldset
              disabled={fieldsDisabled}
              className="rounded-md border border-sand bg-white p-3"
            >
              <legend className="px-1 text-sm font-medium text-charcoal">
                支付状态
              </legend>
              <div className="flex flex-wrap gap-4">
                {paymentStatuses.map((status) => (
                  <label
                    key={status}
                    className="inline-flex min-h-11 items-center gap-2 text-sm text-charcoal"
                  >
                    <input
                      type="radio"
                      name={`cost-payment-${selectedCost.id}`}
                      value={status}
                      checked={draft.paymentStatus === status}
                      onChange={() =>
                        setDraft({ ...draft, paymentStatus: status })
                      }
                      className="size-5 text-sage"
                    />
                    {costPaymentLabels[status]}
                  </label>
                ))}
              </div>
            </fieldset>

            <p className="self-end rounded-md bg-white px-4 py-3 text-sm leading-6 text-graphite">
              保存已知金额会把确定程度记为“已确认”；留空单价表示金额未知，不会当作 0 元。
            </p>

            <div className="flex flex-col gap-3 sm:col-span-2 sm:flex-row sm:flex-wrap">
              <button
                type="submit"
                disabled={fieldsDisabled}
                className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-md bg-sage px-5 py-3 text-base font-semibold text-white transition-colors hover:bg-focus disabled:cursor-not-allowed disabled:bg-graphite/70 sm:flex-none"
              >
                <Save aria-hidden="true" className="size-5" />
                {isSaving ? "正在保存..." : "确认金额"}
              </button>
              <button
                type="button"
                onClick={() => {
                  resetDraft();
                  setFeedback(null);
                }}
                disabled={isSaving}
                className="inline-flex min-h-12 flex-1 items-center justify-center gap-2 rounded-md border border-charcoal/20 bg-white px-5 py-3 text-base font-medium text-charcoal transition-colors hover:border-charcoal disabled:cursor-not-allowed disabled:opacity-70 sm:flex-none"
              >
                <X aria-hidden="true" className="size-5" />
                恢复原值
              </button>
            </div>
          </form>

          <p
            aria-live="polite"
            className={`mt-3 min-h-11 rounded-md px-4 py-3 text-sm leading-6 ${
              feedback?.tone === "error"
                ? "bg-clay-soft text-clay-ink"
                : feedback?.tone === "success"
                  ? "bg-sage-soft text-sage"
                  : "bg-white text-graphite"
            }`}
          >
            {feedback?.message ??
              (canEdit
                ? "保存后将更新旅行预算。"
                : "历史版本只读。")}
          </p>
        </section>
  ) : null;


  return (
    <div className="mt-3 grid min-w-0 items-start gap-6 lg:grid-cols-12">
      <div className="min-w-0 space-y-5 lg:col-span-5 lg:sticky lg:top-5">
      <section
        aria-labelledby="plan-budget-summary-title"
        className="rounded-2xl border border-sand bg-white p-5 shadow-sm"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3
              id="plan-budget-summary-title"
              className="flex items-center gap-2 text-lg font-semibold text-charcoal"
            >
              <Coins aria-hidden="true" className="size-5 shrink-0 text-sage" />
              已知费用预计
            </h3>
            <p className="mt-3 flex flex-wrap items-baseline gap-x-2 font-serif text-3xl font-semibold leading-tight text-sage sm:text-4xl">
              <span className="whitespace-nowrap">{totalRange}</span>
              {summary.totalMinCents !== summary.totalMaxCents ? <span className="whitespace-nowrap text-base font-medium text-graphite">（区间）</span> : null}
            </p>
            <p className="mt-1 text-sm leading-6 text-graphite">
              人均 {perPersonRange ?? "待确认"}｜
              {summary.factors.travelerCount} 人｜
              {plan.costs.some((cost) => cost.roomCount !== undefined) ? "房数按各笔住宿" : `${summary.factors.roomCount} 间房（默认）`}｜
              {summary.factors.nightCount} 晚
            </p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-2">
            <span
              className={`inline-flex min-h-11 items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${
                summary.overspendStatus === "confirmed"
                  ? "bg-clay-ink text-white"
                  : summary.overspendStatus === "possible"
                    ? "bg-clay-soft text-clay-ink"
                    : "bg-sage-soft text-sage"
              }`}
            >
              {summary.overspendStatus === "confirmed" ? (
                <CircleAlert aria-hidden="true" className="size-4" />
              ) : (
                <BadgeCheck aria-hidden="true" className="size-4" />
              )}
              {overspendStatusLabels[summary.overspendStatus]}
            </span>
            <span className="text-sm text-graphite">
              {summary.budgetTargetCents === null
                ? "预算目标未确认"
                : `全团预算目标 ${formatMoneyRange(summary.budgetTargetCents, summary.budgetTargetCents)}`}
            </span>
          </div>
        </div>
        {chartCategories.length ? <div className={styles.budgetBar} aria-hidden="true" data-testid="budget-category-bar">{chartCategories.map((category) => <span key={category.category} data-category={category.category} style={{ flex: category.maxTotalCents }} />)}</div> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <span className="rounded-full border border-[#CCDCCF] bg-[#EDF3EB] px-3.5 py-1.5 text-sm font-semibold text-sage">
            已知合计 {totalRange}
          </span>
          <span className="rounded-full border border-[#D5CBB8] bg-[#F2ECE1] px-3.5 py-1.5 text-sm font-semibold text-[#2C3831]">
            已支付金额 {formatMoneyRange(summary.paidMinCents, summary.paidMinCents)}
          </span>
          <span className="rounded-full border border-[#E8C892] bg-[#FBF4E8] px-3.5 py-1.5 text-sm font-semibold text-[#8C5A20]">
            已标记待核实 {summary.pendingItemCount} 项
          </span>
        </div>
        <p className="mt-2 text-sm leading-6 text-graphite">
          {summary.unknownItemCount > 0 && <a href="#plan-budget-items-title" className="mr-3 inline-flex min-h-11 items-center font-semibold text-clay-ink underline">补全 {summary.unknownItemCount} 项未知金额</a>}
          点击任意费用可修改金额与支付状态。住宿按实际房数和晚数计费。
        </p>
      </section>

      <section data-review="budget-adoption" aria-labelledby="plan-budget-policy-title" className="rounded-2xl border border-sand bg-white p-5 shadow-sm">
        <h3 id="plan-budget-policy-title" className="text-lg font-semibold text-charcoal">本版预算口径</h3>
        <p className="mt-2 text-sm leading-6">目标：{showAmount(policy.target)}</p>
        <p className="text-sm leading-6">不可超过：{showAmount(policy.hardLimit)}</p>
        <p className="mt-2 text-xs leading-5 text-graphite">目标出处：{policy.target?.source.quote ?? "无"}；上限出处：{policy.hardLimit?.source.quote ?? "无"}。采用需求修订 {plan.requestRevision}。</p>
        {policy.legacyConflicts?.length ? <p role="alert" className="mt-2 text-sm text-clay-ink">旧上限存在冲突，请在需求区明确核对。</p> : null}
        {canEdit ? <button type="button" data-review="budget-check" disabled={adoptionBusy || isSaving} onClick={checkBudget} className="mt-3 min-h-11 rounded-md border border-sand px-4 py-2 text-sm disabled:opacity-50">{adoptionBusy ? "正在核对预算…" : "检查最新预算"}</button> : <p className="mt-2 text-sm text-graphite">历史版本保留当时预算。</p>}
        {currentAdoption ? <div className="mt-3 rounded-md bg-shell p-3 text-sm leading-6">
          <p>最新已确认需求修订 {currentAdoption.capture.expectedRequestRevision}</p>
          <p>新目标：{showAmount(currentAdoption.after.target)}</p><p>新上限：{showAmount(currentAdoption.after.hardLimit)}</p>
          {!currentAdoption.diff.budgetChanged ? <p>预算口径没有变化。</p> : null}
          {currentAdoption.errors.map((error) => <p key={error} className="text-clay-ink">{error}</p>)}
          {currentAdoption.summary.unknownItemCount ? <p>仍有 {currentAdoption.summary.unknownItemCount} 项费用未知，不能保证最终总额不超上限。</p> : null}
          <button type="button" disabled={adoptionBusy || !currentAdoption.canApply} onClick={applyBudget} className="mt-2 min-h-11 rounded-md bg-sage px-4 py-2 text-white disabled:opacity-50">只采纳预算，保留行程</button>
        </div> : null}
        <p role="status" className="mt-2 text-sm leading-6 text-graphite">{adoptionMessage}</p>
      </section>

      <section aria-labelledby="plan-budget-categories-title" className="rounded-2xl border border-sand bg-white p-5 shadow-sm">
        <h3 id="plan-budget-categories-title" className="text-lg font-semibold text-charcoal">分类汇总</h3>
        <dl className="mt-3 grid grid-cols-2 gap-3">
          {summary.categories.map((category) => (
            <div key={category.category} className="min-w-0 rounded-xl border border-sand bg-[#FFFDF9] p-3.5">
              <dt className="flex flex-wrap items-center gap-2 text-sm font-semibold text-charcoal">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: categoryColors[category.category] }} />
                {costCategoryLabels[category.category]}
                <span className="font-normal text-graphite">{category.itemCount} 项</span>
              </dt>
              <dd className="mt-2 text-base font-semibold text-charcoal">{formatMoneyRange(category.minTotalCents, category.maxTotalCents)}</dd>
              {category.unknownItemCount > 0 ? <dd className={`mt-2 ${pendingBadge}`}>{category.unknownItemCount} 项金额待确认</dd> : null}
            </div>
          ))}
        </dl>
      </section>
      </div>
      <div className="min-w-0 space-y-5 lg:col-span-7">
      <section aria-labelledby="plan-budget-items-title" className="rounded-2xl border border-[#E4DDD0] bg-white p-5 shadow-sm">
        <h3
          id="plan-budget-items-title"
          className="text-lg font-semibold text-charcoal"
        >
          费用明细
        </h3>
        <div className="mt-3 space-y-4">
          {costCategoryOrder
            .map((category) => ({
              category,
              costs: plan.costs.filter((cost) => cost.category === category),
              subtotal: summary.categories.find((item) => item.category === category)!,
            }))
            .filter((group) => group.costs.length > 0)
            .map((group) => (
              <div key={group.category}>
                <h4 className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#F0F6F3] px-3 py-2.5 text-sm font-semibold text-sage">
                  <span className="flex items-center gap-2"><span aria-hidden="true" className="h-5 w-1 rounded-full" style={{ backgroundColor: categoryColors[group.category] }} />{costCategoryLabels[group.category]}</span>
                  <span className="ml-auto text-right">{formatMoneyRange(group.subtotal.minTotalCents, group.subtotal.maxTotalCents)}{group.subtotal.unknownItemCount > 0 && <span className={`ml-2 ${pendingBadge}`}>{group.subtotal.unknownItemCount} 项金额未知</span>}</span>
                </h4>
                <ul className="budget-cost-list mt-2 grid min-w-0 gap-2" data-testid="budget-cost-list">
                  {group.costs.map((cost) => {
                    const linkedEvent = eventsById.get(cost.linkedEventId);
                    const line = costItemLineTotals(
                      cost,
                      summary.factors,
                    );
                    return (
                      <li key={cost.id} className="min-w-0">
                        <button
                          type="button"
                          onClick={() => setSelectedCostId(selectedCostId === cost.id ? null : cost.id)}
                          aria-expanded={selectedCostId === cost.id}
                          className={`grid w-full min-w-0 gap-2 rounded-xl border px-3.5 py-2.5 text-left shadow-sm transition sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center ${
                            selectedCostId === cost.id
                              ? "border-sage bg-sage-soft"
                              : "border-sand/80 bg-white hover:border-sage"
                          }`}
                        >
                          <span className="min-w-0">
                            <span className="block break-words text-base font-semibold text-charcoal">
                              {linkedEvent?.title ?? "已移除的安排"}
                              {cost.eventRemoved ? "（安排已移除，费用保留）" : ""}
                            </span>
                            <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-graphite">
                              {cost.unit === "one_time" ? <span className="font-medium text-charcoal">{formatMoneyRange(line.minCents, line.maxCents)}</span> : <>
                              <span>
                                {cost.unitAmountCents === null
                                  ? <span className={pendingBadge}>金额待确认</span>
                                  : `${formatMoneyRange(
                                      cost.unitAmountCents,
                                      cost.unitAmountMaxCents,
                                    )}/${costUnitLabels[cost.unit]}`}
                              </span>
                              <span>
                                × {costItemQuantityDescription(cost, summary.factors)}
                              </span>
                              <span>
                                ={" "}
                                {formatMoneyRange(line.minCents, line.maxCents)}
                              </span>
                              </>}
                            </span>
                            {cost.note ? <span title={cost.note} className={`mt-1 line-clamp-1 text-xs leading-5 ${cost.eventRemoved ? "text-clay-ink" : "text-graphite"}`}>{cost.note}</span> : null}
                          </span>
                          <span className={cost.certainty === "pending_confirmation" ? `${pendingBadge} sm:justify-self-end` : "inline-flex min-h-9 items-center gap-2 rounded-md bg-[#F2ECE1] px-3 text-sm text-graphite sm:justify-self-end"}>
                            {costCertaintyLabels[cost.certainty]}｜
                            {costPaymentLabels[cost.paymentStatus]}
                          </span>
                        </button>
                        {selectedCostId === cost.id ? costEditor : null}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
        </div>
      </section>

      {!canEdit ? (
        <p className="inline-flex min-h-9 items-center gap-2 rounded-md bg-clay-soft px-3 text-sm text-clay-ink">
          <CircleAlert aria-hidden="true" className="size-4" />
          历史版本费用只读
        </p>
      ) : null}
      {summary.removedEventItemCount > 0 ? (
        <p className="flex items-start gap-2 text-sm leading-6 text-graphite">
          <Banknote aria-hidden="true" className="mt-1 size-4 shrink-0 text-sage" />
          {summary.removedEventItemCount} 项费用关联的安排已移除；取消安排不等于退款，
          金额和支付状态继续保留在合计中。
        </p>
      ) : null}
      </div>
    </div>
  );
}
