"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  BadgeCheck,
  ChevronUp,
  CircleAlert,
  CircleHelp,
  PencilLine,
  RotateCcw,
  Save,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
  type CostPaymentStatus,
  type CostPricingUnit,
  type PlanCostItem,
} from "@/lib/budget";
import { presentBudgetSummary, presentCostAmounts } from "@/lib/budget-presentation";
import type { PlanVersionClient } from "./plan-overview";
import { useVersionedDraft } from "./use-versioned-draft";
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

const pendingBadge = "inline-flex h-(--chip-h) items-center rounded-full bg-warning-bg px-2.5 text-label text-warning";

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
  amountYuan: "单价", maxAmountYuan: "最高价", unit: "计价方式", quantity: "票数", nightCount: "晚数", paymentStatus: "支付状态",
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
  return value || "没填";
};

async function readApiError(response: Response, fallback: string) {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
  } | null;
  return (
    payload?.error ??
    fallback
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
  const [errors, setErrors] = useState<Partial<Record<"amountYuan" | "maxAmountYuan" | "quantity" | "nightCount", string>>>({});
  useEffect(() => {
    if (feedback && feedback.tone === "success") {
      const timeout = setTimeout(() => setFeedback(null), 3000);
      return () => clearTimeout(timeout);
    }
  }, [feedback]);

  const summary = useMemo(
    () => calculateBudgetSummary(plan.costs, plan.requestSnapshot),
    [plan.costs, plan.requestSnapshot],
  );
  const chartCategories = summary.categories.filter((category) => category.maxTotalCents > 0);
  const presentation = presentBudgetSummary(summary);
  const paid = presentCostAmounts(plan.costs.filter((cost) => cost.paymentStatus === "paid"), summary.factors);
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
    const nextErrors: Partial<Record<"amountYuan" | "maxAmountYuan" | "quantity" | "nightCount", string>> = {};
    if (Number.isNaN(unitAmountCents)) nextErrors.amountYuan = "填 0 或以上的数字，最多两位小数";
    if (Number.isNaN(unitAmountMaxCents)) nextErrors.maxAmountYuan = "填 0 或以上的数字，最多两位小数";
    if (quantity !== null && (!Number.isInteger(quantity) || quantity < 1)) nextErrors.quantity = "票数填 1 以上的整数";
    if (nightCount !== undefined && (!Number.isInteger(nightCount) || nightCount < 1 || nightCount > summary.factors.nightCount)) nextErrors.nightCount = `晚数填 1 到 ${summary.factors.nightCount} 之间的整数`;
    setErrors(nextErrors);
    setFeedback(null);
    const firstKey = Object.keys(nextErrors)[0];
    if (firstKey) {
      document.getElementById(`cost-${firstKey}`)?.focus();
      return;
    }

    setIsSaving(true);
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
        throw new Error(await readApiError(response, "没能保存这笔费用，预算没有改动。稍后再试一次。"));
      }

      const payload = (await response.json()) as { plan: PlanVersionClient };
      const savedCost = payload.plan.costs.find((item) => item.id === selectedCost.id);
      if (savedCost) acknowledgeSaved(savedCost.id, createDraft(savedCost, summary.factors.nightCount), `${payload.plan.id}:${payload.plan.editRevision ?? 0}`);
      onSaved(payload.plan);
      setFeedback({
        tone: "success",
        message: payload.plan.mutationStatus === "unchanged" ? "金额没有变化，不用再保存。" : `已保存，存为第 ${payload.plan.versionNumber} 版。`,
      });
    } catch (error) {
      setFeedback({
        tone: "error",
        message:
          error instanceof Error
            ? error.message
            : "没能保存这笔费用，预算没有改动。稍后再试一次。",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const costEditor = selectedCost && draft ? (
    <section aria-labelledby="plan-cost-edit-title" className="grid gap-4 px-3 pb-4 pt-1">
      <div className="flex items-center justify-between gap-2">
        <h5 id="plan-cost-edit-title" className="text-label font-semibold text-ink-secondary">
          修改这笔费用<span className="sr-only">：{eventsById.get(selectedCost.linkedEventId)?.title ?? "这项安排已删除"}</span>
        </h5>
        <button type="button" onClick={() => { setSelectedCostId(null); setFeedback(null); setErrors({}); }} className="inline-flex h-(--control-h-sm) items-center gap-1 rounded-lg px-2.5 text-label text-ink-secondary hover:bg-hover active:bg-pressed">
          <ChevronUp aria-hidden="true" className="size-(--icon-sm)" />收起
        </button>
      </div>
      {!canEdit ? <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-small">
        <dt className="text-ink-tertiary">单价</dt><dd className="text-ink tabular-nums">{selectedCost.unitAmountCents === null ? "没填" : formatMoneyRange(selectedCost.unitAmountCents, null)}</dd>
        <dt className="text-ink-tertiary">最高</dt><dd className="text-ink tabular-nums">{selectedCost.unitAmountMaxCents === null ? "没填" : formatMoneyRange(selectedCost.unitAmountMaxCents, null)}</dd>
        <dt className="text-ink-tertiary">计价方式</dt><dd className="text-ink tabular-nums">{costUnitLabels[selectedCost.unit]}</dd>
        <dt className="text-ink-tertiary">{selectedCost.unit === "per_room_per_night" || selectedCost.unit === "per_night" ? "晚数" : "票数"}</dt><dd className="text-ink tabular-nums">{selectedCost.unit === "per_room_per_night" || selectedCost.unit === "per_night" ? selectedCost.nightCount ?? Math.max(1, summary.factors.nightCount) : selectedCost.quantity === null ? "没填" : selectedCost.quantity}</dd>
        <dt className="text-ink-tertiary">付款情况</dt><dd className="text-ink tabular-nums">{costPaymentLabels[selectedCost.paymentStatus]}</dd>
      </dl> : <>
        {conflicts.length > 0 ? <div role="alert" className="rounded-lg border border-warning-line bg-warning-bg px-4 py-3 text-small text-warning">
          <p className="flex gap-2"><TriangleAlert aria-hidden="true" className="size-(--icon-sm) shrink-0" /><span>这期间{conflicts.map((field) => draftFieldLabels[field]).join("、")}在别处改过了。你填的还在，核对后再保存；想用新的值就点「恢复原值」。</span></p>
          <ul className="mt-2 grid list-disc gap-1 pl-5">{conflicts.map((field) => <li key={field}>新的{draftFieldLabels[field]}：{sourceDraft ? incomingDraftValue(field, sourceDraft[field]) : "没填"}</li>)}</ul>
        </div> : null}
        <form onSubmit={saveCost} className="grid gap-4">
          <div>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-2">
              <label className="grid min-w-0 text-label text-ink-secondary">
                单价（元）
                <input id="cost-amountYuan" type="number" min={0} step="0.01" inputMode="decimal" value={draft.amountYuan} disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.amountYuan)} aria-describedby={errors.amountYuan ? "cost-amount-hint cost-amountYuan-error" : "cost-amount-hint"}
                  onChange={(event) => { setDraft({ ...draft, amountYuan: event.target.value }); setErrors({}); }} className="field-control mt-1 min-w-0" />
                {errors.amountYuan ? <p id="cost-amountYuan-error" className="mt-1 text-caption text-danger">{errors.amountYuan}</p> : null}
              </label>
              <span className="pb-3 text-ink-tertiary">–</span>
              <label className="grid min-w-0 text-label text-ink-secondary">
                最高（元，可选）
                <input id="cost-maxAmountYuan" type="number" min={0} step="0.01" inputMode="decimal" value={draft.maxAmountYuan} disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.maxAmountYuan)} aria-describedby={errors.maxAmountYuan ? "cost-amount-hint cost-maxAmountYuan-error" : "cost-amount-hint"}
                  onChange={(event) => { setDraft({ ...draft, maxAmountYuan: event.target.value }); setErrors({}); }} className="field-control mt-1 min-w-0" />
                {errors.maxAmountYuan ? <p id="cost-maxAmountYuan-error" className="mt-1 text-caption text-danger">{errors.maxAmountYuan}</p> : null}
              </label>
            </div>
            <p id="cost-amount-hint" className="mt-1 text-caption text-ink-tertiary">不知道就留空，不会按 0 元算。</p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="grid min-w-0 content-start text-label text-ink-secondary">
              计价方式
              <select value={draft.unit} disabled={fieldsDisabled} onChange={(event) => { setDraft({ ...draft, unit: event.target.value as CostPricingUnit }); setErrors({}); }} className="field-control mt-1 min-w-0">
                {pricingUnits.map((unit) => <option key={unit} value={unit}>{costUnitLabels[unit]}</option>)}
              </select>
            </label>
            {draft.unit === "per_ticket" ? <label className="grid min-w-0 content-start text-label text-ink-secondary">
              票数
              <input id="cost-quantity" type="number" min={1} step={1} value={draft.quantity} disabled={fieldsDisabled}
                aria-invalid={Boolean(errors.quantity)} aria-describedby={errors.quantity ? "cost-quantity-error" : undefined}
                onChange={(event) => { setDraft({ ...draft, quantity: event.target.value }); setErrors({}); }} className="field-control mt-1 min-w-0" />
              {errors.quantity ? <p id="cost-quantity-error" className="mt-1 text-caption text-danger">{errors.quantity}</p> : null}
            </label> : null}
            {draft.unit === "per_room_per_night" || draft.unit === "per_night" ? <div>
              <label className="grid min-w-0 text-label text-ink-secondary">
                住几晚
                <input id="cost-nightCount" type="number" min={1} max={summary.factors.nightCount} step={1} value={draft.nightCount} disabled={fieldsDisabled}
                  aria-invalid={Boolean(errors.nightCount)} aria-describedby={errors.nightCount ? "cost-nightCount-hint cost-nightCount-error" : "cost-nightCount-hint"}
                  onChange={(event) => { setDraft({ ...draft, nightCount: event.target.value }); setErrors({}); }} className="field-control mt-1 min-w-0" />
              </label>
              {errors.nightCount ? <p id="cost-nightCount-error" className="mt-1 text-caption text-danger">{errors.nightCount}</p> : null}
              <p id="cost-nightCount-hint" className="mt-1 text-caption text-ink-tertiary">这一笔包含几晚就填几；每晚单独记账的填 1。</p>
              {selectedCost.nightCount === undefined && (selectedCost.unit === "per_room_per_night" || selectedCost.unit === "per_night") ? <p className="mt-1 rounded-lg border border-warning-line bg-warning-bg px-3 py-2 text-small text-warning">这笔是旧记录，原来按全程 {summary.factors.nightCount} 晚算。核对实际住了几晚再确认，旧版本里的金额不受影响。</p> : null}
            </div> : null}
          </div>
          <fieldset disabled={fieldsDisabled} className="grid gap-1.5 border-0 p-0">
            <legend className="mb-1.5 text-label text-ink-secondary">付款情况</legend>
            <div className="inline-flex w-fit flex-wrap rounded-full bg-sunken p-1">
              {paymentStatuses.map((status) => <label key={status} className="relative inline-flex h-(--control-h-sm) cursor-pointer items-center rounded-full px-4 text-label text-ink-secondary transition-colors duration-(--dur-fast) has-[:checked]:bg-surface has-[:checked]:text-ink has-[:checked]:shadow-elev-1 has-[:focus-visible]:shadow-ring-focus has-[:disabled]:cursor-not-allowed has-[:disabled]:text-ink-disabled after:absolute after:-inset-1.5">
                <input type="radio" name={`cost-payment-${selectedCost.id}`} value={status} checked={draft.paymentStatus === status} onChange={() => setDraft({ ...draft, paymentStatus: status })} className="sr-only" />
                {costPaymentLabels[status]}
              </label>)}
            </div>
          </fieldset>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div aria-live="polite" className="mr-auto min-w-0">{feedback ? <p className={feedback.tone === "error" ? "text-small text-danger" : feedback.tone === "success" ? "text-small text-success" : "text-small text-ink-secondary"}>{feedback.message}</p> : null}</div>
            <button type="button" onClick={() => { resetDraft(); setFeedback(null); setErrors({}); }} disabled={isSaving} className="btn-secondary"><RotateCcw aria-hidden="true" className="size-(--icon-sm)" />恢复原值</button>
            <button type="submit" disabled={fieldsDisabled} aria-busy={isSaving} className="app-primary-cta inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label font-semibold focus-visible:shadow-ring-focus"><Save aria-hidden="true" className="size-(--icon-sm)" />{isSaving ? "正在保存…" : "确认金额"}</button>
          </div>
        </form>
      </>}
    </section>
  ) : null;

  return (
    <div className="mt-3 grid min-w-0 items-start gap-6 lg:grid-cols-12">
      {!canEdit ? <p className="lg:col-span-12 flex items-center gap-2 rounded-lg bg-info-bg px-4 py-3 text-small text-info">这是旧版本，只能查看。</p> : null}
      <div className="min-w-0 space-y-6 lg:col-span-5">
        <section aria-labelledby="plan-budget-summary-title" className="rounded-xl border border-line bg-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 id="plan-budget-summary-title" className="text-label text-ink-secondary">{presentation.total.label}</h3>
            <span className={`inline-flex min-h-(--chip-h) items-center gap-1.5 rounded-full px-2.5 py-1 text-label ${
              presentation.comparison.tone === "danger"
                ? "bg-danger-bg text-danger"
                : presentation.comparison.tone === "warning"
                  ? "bg-warning-bg text-warning"
                  : presentation.comparison.tone === "neutral"
                    ? "bg-sunken text-ink-secondary"
                    : "bg-success-bg text-success"
            }`}>
              {presentation.comparison.tone === "success" ? <BadgeCheck aria-hidden="true" className="size-4 shrink-0" /> : presentation.comparison.tone === "neutral" ? <CircleHelp aria-hidden="true" className="size-4 shrink-0" /> : <CircleAlert aria-hidden="true" className="size-4 shrink-0" />}
              {presentation.comparison.status === "unknown_amounts" ? "预算待核对" : presentation.comparison.label}
            </span>
          </div>
          {plan.costs.length === 0 ? <p className="mt-2 text-title text-ink-secondary">还没有费用</p> : <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-h1 font-semibold text-ink tabular-nums">
            <span>{presentation.total.amountText}</span>
            {summary.totalMinCents !== summary.totalMaxCents ? <span className="whitespace-nowrap text-body font-medium text-ink-secondary">（区间）</span> : null}
          </p>}
          {presentation.total.state === "unknown" ? <p className="mt-2 text-small text-ink-secondary">共 {summary.unknownItemCount} 项需要核对</p>
            : presentation.total.detail ? <p className="mt-2 text-small text-ink-secondary">{presentation.total.detail}</p> : null}
          {presentation.comparison.tone === "neutral" && presentation.comparison.status !== "unknown_amounts" ? <p className="mt-2 text-small text-ink-secondary">{presentation.comparison.description}</p> : null}
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-small sm:grid-cols-4">
            <div><dt className="text-caption text-ink-tertiary">{presentation.total.state === "partial" ? "已知人均" : "人均"}</dt><dd className="text-body text-ink tabular-nums">{presentation.perPerson.amountText}</dd></div>
            <div><dt className="text-caption text-ink-tertiary">人数</dt><dd className="text-body text-ink tabular-nums">{summary.factors.travelerCount} 人</dd></div>
            <div><dt className="text-caption text-ink-tertiary">房间</dt><dd className="text-body text-ink tabular-nums">{plan.costs.some((cost) => cost.roomCount !== undefined) ? "按每笔住宿计" : `按 ${summary.factors.roomCount} 间房估算`}</dd></div>
            <div><dt className="text-caption text-ink-tertiary">晚数</dt><dd className="text-body text-ink tabular-nums">{summary.factors.nightCount} 晚</dd></div>
            <div><dt className="text-caption text-ink-tertiary">总预算</dt><dd className="text-body text-ink tabular-nums">{summary.budgetTargetCents === null ? "还没定预算" : formatMoneyRange(summary.budgetTargetCents, summary.budgetTargetCents)}</dd></div>
            <div className="col-span-2"><dt className="text-caption text-ink-tertiary">已付</dt><dd className="text-body text-ink tabular-nums">{paid.state === "empty" ? "暂无已付记录" : paid.text}</dd></div>
          </dl>
          {plan.costs.length > 0 && chartCategories.length > 0 ? <div className={styles.budgetBar} aria-hidden="true" data-testid="budget-category-bar">{chartCategories.map((category) => <span key={category.category} className="budget-category-swatch" data-category={category.category} style={{ flex: category.maxTotalCents }} />)}</div> : null}
          {summary.pendingItemCount > 0 && summary.unknownItemCount === 0 ? <span className={`mt-3 ${pendingBadge}`}>{summary.pendingItemCount} 笔待确认</span> : null}
        </section>

        {plan.costs.length > 0 ? <section aria-labelledby="plan-budget-categories-title" className="rounded-xl border border-line bg-surface p-6">
          <h3 id="plan-budget-categories-title" className="text-title font-semibold text-ink">各类花费</h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3">
            {presentation.categories.map((category) => (
              <div key={category.category} className="min-w-0">
                <dt className="flex flex-wrap items-center gap-2 text-small font-semibold text-ink">
                  <span aria-hidden="true" className="budget-category-swatch size-2 shrink-0 rounded-full" data-category={category.category} />
                  {costCategoryLabels[category.category]}
                  <span className="font-normal text-ink-tertiary">{category.itemCount} 笔</span>
                </dt>
                <dd className="mt-2 text-body font-semibold text-ink tabular-nums">{category.amount.valueText}
                  {category.amount.detail ? <span className="mt-1 block text-caption font-normal text-ink-secondary">{category.amount.detail}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        </section> : null}

      </div>
      <div className="min-w-0 space-y-5 lg:col-span-7">
        <section aria-labelledby="plan-budget-items-title" className="rounded-xl border border-line bg-surface p-6">
          <h3 id="plan-budget-items-title" className="text-title font-semibold text-ink">费用明细</h3>
          {plan.costs.length === 0 ? <p className="mt-3 text-small text-ink-secondary">还没有费用记录。行程排好后，这里会列出每一笔花费。</p> : <div className="mt-3 space-y-4">
            {costCategoryOrder
              .map((category) => ({
                category,
                costs: plan.costs.filter((cost) => cost.category === category),
                subtotal: presentation.categories.find((item) => item.category === category)!,
              }))
              .filter((group) => group.costs.length > 0)
              .map((group) => (
                <div key={group.category}>
                  <h4 className="flex flex-wrap items-center justify-between gap-2 pt-6 pb-2 text-title font-semibold text-ink">
                    <span className="flex items-center gap-2"><span aria-hidden="true" className="budget-category-swatch h-4 w-1 rounded-full" data-category={group.category} />{costCategoryLabels[group.category]}</span>
                    <span className="ml-auto text-body text-right text-ink-secondary tabular-nums">{group.subtotal.amount.valueText}
                      {group.subtotal.amount.detail ? <span className="block text-caption font-normal">{group.subtotal.amount.detail}</span> : null}
                    </span>
                  </h4>
                  <ul className="budget-cost-list mt-1 divide-y divide-line-hairline" data-testid="budget-cost-list">
                    {group.costs.map((cost) => {
                      const linkedEvent = eventsById.get(cost.linkedEventId);
                      const line = costItemLineTotals(cost, summary.factors);
                      return (
                        <li key={cost.id} className="min-w-0 has-[[aria-expanded=true]]:rounded-lg has-[[aria-expanded=true]]:bg-selected">
                          <button type="button" onClick={() => { setSelectedCostId(selectedCostId === cost.id ? null : cost.id); setFeedback(null); setErrors({}); }} aria-expanded={selectedCostId === cost.id} className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 rounded-lg px-3 py-3 text-left transition-colors duration-(--dur-fast) ease-(--ease-standard) hover:bg-hover active:bg-pressed aria-expanded:bg-transparent focus-visible:shadow-ring-focus">
                            <span className="group flex min-w-0 items-center gap-2 break-words text-body font-medium text-ink"><span className="min-w-0">{linkedEvent?.title ?? "原安排费用"}</span><PencilLine aria-hidden="true" className="size-3.5 shrink-0 text-ink-tertiary transition-colors group-hover:text-accent" /><span className="sr-only">点按编辑费用</span></span>
                            <span className="text-body font-semibold text-ink tabular-nums text-right">{formatMoneyRange(line.minCents, line.maxCents)}</span>
                            <span className="text-small text-ink-tertiary tabular-nums">{cost.unit !== "one_time" ? <>
                              {cost.unitAmountCents === null ? <span className={pendingBadge}>没填金额</span> : <>{formatMoneyRange(cost.unitAmountCents, cost.unitAmountMaxCents)}/{cost.unit === "per_person" ? "人" : cost.unit === "per_room_per_night" ? "间·晚" : cost.unit === "per_night" ? "晚" : "张"}</>}
                              {" × "}{costItemQuantityDescription(cost, summary.factors)}
                            </> : null}</span>
                            <span className="flex flex-wrap justify-end gap-2">
                              {cost.certainty !== "estimated" ? <span className={pendingBadge}>{costCertaintyLabels[cost.certainty]}</span> : cost.certainty === "estimated" ? <span className="rounded-full bg-sunken px-2.5 py-1 text-caption text-ink-secondary">参考估算</span> : null}
                              {cost.paymentStatus !== "not_paid" ? <span className={pendingBadge}>{costPaymentLabels[cost.paymentStatus]}</span> : null}
                            </span>
                            {cost.note ? <span title={cost.note} className={`col-span-2 mt-1 line-clamp-1 text-caption ${cost.eventRemoved ? "text-warning" : "text-ink-secondary"}`}>{cost.note}</span> : null}
                          </button>
                          {selectedCostId === cost.id ? costEditor : null}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
          </div>}
        </section>
      </div>
    </div>
  );
}
