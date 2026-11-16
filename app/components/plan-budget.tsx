"use client";
import { businessFetch } from "@/lib/business-fetch";

import {
  BadgeCheck,
  Banknote,
  CircleAlert,
  CircleHelp,
  LoaderCircle,
  PencilLine,
  RefreshCw,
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
  const [adoption, setAdoption] = useState<BudgetAdoptionPreview | null>(null);
  const [adoptionBusy, setAdoptionBusy] = useState(false);
  const [adoptionMessage, setAdoptionMessage] = useState("");
  const [adoptionTone, setAdoptionTone] = useState<"success" | "error">("success");
  const policy = readBudgetPolicy(plan.requestSnapshot);
  const showAmount = (amount: BudgetAmount | null) => {
    if (!amount) return "还没定";
    const total = budgetAmountTotal(amount, plan.requestSnapshot.travelerCount);
    return amount.scope === "per_person"
      ? `人均 ¥${formatMoneyValue(amount.amountCents)}，${total === null ? "人数定了再算总数" : `一共 ¥${formatMoneyValue(total)}`}`
      : `一共 ¥${formatMoneyValue(amount.amountCents)}`;
  };
  const currentAdoption = adoption?.capture.planId === plan.id && adoption.capture.expectedEditRevision === plan.editRevision ? adoption : null;
  const checkBudget = async () => {
    setAdoptionBusy(true); setAdoptionMessage(""); setAdoption(null);
    try {
      const response = await businessFetch(`/api/trips/${tripId}/budget-adoption?planVersion=${plan.versionNumber}&editRevision=${plan.editRevision}`);
      if (!response.ok) throw new Error(await readApiError(response, "没能核对最新预算，行程没有改动。稍后再试一次。"));
      setAdoption(await response.json() as BudgetAdoptionPreview);
    } catch (error) { setAdoptionTone("error"); setAdoptionMessage(error instanceof Error ? error.message : "暂时没能核对预算，稍后再试。"); }
    finally { setAdoptionBusy(false); }
  };
  const applyBudget = async () => {
    if (!currentAdoption?.canApply) return;
    setAdoptionBusy(true); setAdoptionMessage("");
    try {
      const response = await businessFetch(`/api/trips/${tripId}/budget-adoption`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(currentAdoption.capture) });
      if (!response.ok) throw new Error(await readApiError(response, "没能更新预算，行程没有改动。稍后再试一次。"));
      const { plan: saved } = await response.json() as { plan: PlanVersionClient };
      onSaved(saved); setAdoption(null);
      setAdoptionTone("success");
      setAdoptionMessage(`已按第 ${saved.requestRevision} 次修改的需求更新预算，存为第 ${saved.versionNumber} 版；行程安排和已确认的事项都没动。`);
    } catch (error) { setAdoption(null); setAdoptionTone("error"); setAdoptionMessage(error instanceof Error ? error.message : "没能更新预算，行程没有改动。重新核对一次再试。"); }
    finally { setAdoptionBusy(false); }
  };

  const summary = useMemo(
    () => calculateBudgetSummary(plan.costs, plan.requestSnapshot),
    [plan.costs, plan.requestSnapshot],
  );
  const chartCategories = summary.categories.filter((category) => category.maxTotalCents > 0);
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
        throw new Error(await readApiError(response, `保存失败（HTTP ${response.status}）。当前计划保持不变，请稍后重试。`));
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
      {!canEdit ? <p className="lg:col-span-12 flex items-center gap-2 rounded-lg bg-info-bg px-4 py-3 text-small text-info">这是旧版本，只能查看。</p> : null}
      <div className="min-w-0 space-y-6 lg:col-span-5">
        <section aria-labelledby="plan-budget-summary-title" className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-3">
            <h3 id="plan-budget-summary-title" className="text-label text-ink-secondary">预计花费</h3>
            <span className={`inline-flex h-(--chip-h) items-center gap-1.5 rounded-full px-2.5 text-label ${
              summary.overspendStatus === "confirmed"
                ? "bg-danger-bg text-danger"
                : summary.overspendStatus === "possible"
                  ? "bg-warning-bg text-warning"
                  : summary.overspendStatus === "unknown_amounts"
                    ? "bg-info-bg text-info"
                    : "bg-success-bg text-success"
            }`}>
              {summary.overspendStatus === "none" ? <BadgeCheck aria-hidden="true" className="size-4" /> : summary.overspendStatus === "unknown_amounts" ? <CircleHelp aria-hidden="true" className="size-4" /> : <CircleAlert aria-hidden="true" className="size-4" />}
              {overspendStatusLabels[summary.overspendStatus]}
            </span>
          </div>
          {plan.costs.length === 0 ? <p className="mt-2 text-title text-ink-secondary">还没有费用</p> : <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-h1 font-semibold text-ink tabular-nums">
            <span className="whitespace-nowrap">{totalRange}</span>
            {summary.totalMinCents !== summary.totalMaxCents ? <span className="whitespace-nowrap text-body font-medium text-ink-secondary">（区间）</span> : null}
          </p>}
          <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-small sm:grid-cols-4">
            <div><dt className="text-caption text-ink-tertiary">人均</dt><dd className="text-body text-ink tabular-nums">{perPersonRange ?? "人数未定"}</dd></div>
            <div><dt className="text-caption text-ink-tertiary">人数</dt><dd className="text-body text-ink tabular-nums">{summary.factors.travelerCount} 人</dd></div>
            <div><dt className="text-caption text-ink-tertiary">房间</dt><dd className="text-body text-ink tabular-nums">{plan.costs.some((cost) => cost.roomCount !== undefined) ? "房间按每笔住宿计" : `按 ${summary.factors.roomCount} 间房估算`}</dd></div>
            <div><dt className="text-caption text-ink-tertiary">晚数</dt><dd className="text-body text-ink tabular-nums">{summary.factors.nightCount} 晚</dd></div>
            <div><dt className="text-caption text-ink-tertiary">总预算</dt><dd className="text-body text-ink tabular-nums">{summary.budgetTargetCents === null ? "还没定预算" : formatMoneyRange(summary.budgetTargetCents, summary.budgetTargetCents)}</dd></div>
            <div><dt className="text-caption text-ink-tertiary">已付</dt><dd className="text-body text-ink tabular-nums">{formatMoneyRange(summary.paidMinCents, summary.paidMinCents)}</dd></div>
          </dl>
          {plan.costs.length > 0 && chartCategories.length > 0 ? <div className={styles.budgetBar} aria-hidden="true" data-testid="budget-category-bar">{chartCategories.map((category) => <span key={category.category} className="budget-category-swatch" data-category={category.category} style={{ flex: category.maxTotalCents }} />)}</div> : null}
          {summary.pendingItemCount > 0 ? <span className={`mt-3 ${pendingBadge}`}>{summary.pendingItemCount} 笔待确认</span> : null}
          <p className="mt-2 text-small text-ink-secondary">
            {summary.unknownItemCount > 0 && <a href="#plan-budget-items-title" className="mr-3 font-medium text-warning underline underline-offset-3">{summary.unknownItemCount} 笔还没填金额，去补上</a>}
            点一笔费用，就能改金额和付款状态。
          </p>
        </section>

        {plan.costs.length > 0 ? <section aria-labelledby="plan-budget-categories-title" className="rounded-xl border border-line bg-surface p-6">
          <h3 id="plan-budget-categories-title" className="text-title font-semibold text-ink">各类花费</h3>
          <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3">
            {summary.categories.map((category) => (
              <div key={category.category} className="min-w-0">
                <dt className="flex flex-wrap items-center gap-2 text-small font-semibold text-ink">
                  <span aria-hidden="true" className="budget-category-swatch size-2 shrink-0 rounded-full" data-category={category.category} />
                  {costCategoryLabels[category.category]}
                  <span className="font-normal text-ink-tertiary">{category.itemCount} 笔</span>
                </dt>
                <dd className="mt-2 text-body font-semibold text-ink tabular-nums">{formatMoneyRange(category.minTotalCents, category.maxTotalCents)}</dd>
                {category.unknownItemCount > 0 ? <dd className="mt-2 text-caption text-warning">{category.unknownItemCount} 笔没填金额</dd> : null}
              </div>
            ))}
          </dl>
        </section> : null}

        <section data-review="budget-adoption" aria-labelledby="plan-budget-policy-title" aria-busy={adoptionBusy || isSaving} className="rounded-xl border border-line bg-surface p-6">
          <div className="flex items-center justify-between gap-3">
            <h3 id="plan-budget-policy-title" className="text-title font-semibold text-ink">这一版的预算</h3>
            {canEdit ? <button type="button" data-review="budget-check" disabled={adoptionBusy || isSaving} onClick={checkBudget} className="inline-flex h-(--control-h-sm) items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-label text-ink hover:bg-hover active:bg-pressed focus-visible:shadow-ring-focus disabled:bg-sunken disabled:text-ink-disabled">
              {adoptionBusy ? <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <RefreshCw aria-hidden="true" className="size-4" />}
              {adoptionBusy ? "正在核对…" : "核对最新预算"}
            </button> : null}
          </div>
          <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 text-body">
            <dt className="text-ink-secondary">计划花费：</dt>
            <dd className="text-ink tabular-nums">{showAmount(policy.target)}{policy.target && policy.target.source.quote ? <span className="mt-1 block text-caption text-ink-tertiary">你说过：「{policy.target.source.quote}」</span> : null}</dd>
            <dt className="text-ink-secondary">最多不超过：</dt>
            <dd className="text-ink tabular-nums">{showAmount(policy.hardLimit)}{policy.hardLimit && policy.hardLimit.source.quote ? <span className="mt-1 block text-caption text-ink-tertiary">你说过：「{policy.hardLimit.source.quote}」</span> : null}</dd>
          </dl>
          <p className="mt-3 text-caption text-ink-tertiary">按第 {plan.requestRevision} 次修改的需求</p>
          {policy.legacyConflicts?.length ? <p className="mt-3 rounded-lg bg-danger-bg px-4 py-3 text-small text-danger">之前定的上限和现在的说法对不上，去需求里确认一下。</p> : null}
          {currentAdoption ? <div className="mt-4 space-y-3 rounded-lg bg-sunken p-4 text-small">
            {currentAdoption.diff.budgetChanged ? <>
              <p className="text-label text-ink">第 {currentAdoption.capture.expectedRequestRevision} 次修改后的预算</p>
              <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-3 text-body">
                <dt className="text-ink-secondary">计划花费：</dt><dd className="text-ink tabular-nums">{showAmount(policy.target)} <span className="text-ink-tertiary">→</span> <span className="font-semibold">{showAmount(currentAdoption.after.target)}</span></dd>
                <dt className="text-ink-secondary">最多不超过：</dt><dd className="text-ink tabular-nums">{showAmount(policy.hardLimit)} <span className="text-ink-tertiary">→</span> <span className="font-semibold">{showAmount(currentAdoption.after.hardLimit)}</span></dd>
              </dl>
            </> : <p>预算没有变化，不用更新。</p>}
            {currentAdoption.errors.map((error) => <p key={error} className="text-small text-danger">{error}</p>)}
            {currentAdoption.summary.unknownItemCount ? <p className="text-small text-warning">还有 {currentAdoption.summary.unknownItemCount} 笔费用没填金额，最后会不会超出上限还说不准。</p> : null}
            {currentAdoption.diff.budgetChanged ? <div className="flex justify-end gap-2 pt-1"><button type="button" disabled={adoptionBusy || !currentAdoption.canApply} onClick={applyBudget} className="inline-flex h-(--control-h-md) items-center rounded-lg bg-accent px-4 text-label text-accent-fg hover:bg-accent-hover active:bg-accent-active focus-visible:shadow-ring-focus disabled:bg-sunken disabled:text-ink-disabled">只更新预算</button></div> : null}
          </div> : null}
          {adoptionMessage ? <p role={adoptionTone === "error" ? "alert" : "status"} className={adoptionTone === "error" ? "mt-2 rounded-lg bg-danger-bg px-4 py-3 text-small text-danger" : "mt-2 text-small text-success"}>{adoptionMessage}</p> : null}
        </section>
      </div>
      <div className="min-w-0 space-y-5 lg:col-span-7">
        <section aria-labelledby="plan-budget-items-title" className="rounded-xl border border-line bg-surface p-6">
          <h3 id="plan-budget-items-title" className="text-title font-semibold text-ink">费用明细</h3>
          {plan.costs.length === 0 ? <p className="mt-3 text-small text-ink-secondary">还没有费用记录。行程排好后，这里会列出每一笔花费。</p> : <div className="mt-3 space-y-4">
            {costCategoryOrder
              .map((category) => ({
                category,
                costs: plan.costs.filter((cost) => cost.category === category),
                subtotal: summary.categories.find((item) => item.category === category)!,
              }))
              .filter((group) => group.costs.length > 0)
              .map((group) => (
                <div key={group.category}>
                  <h4 className="flex flex-wrap items-center justify-between gap-2 pt-6 pb-2 text-title font-semibold text-ink">
                    <span className="flex items-center gap-2"><span aria-hidden="true" className="budget-category-swatch h-4 w-1 rounded-full" data-category={group.category} />{costCategoryLabels[group.category]}</span>
                    <span className="ml-auto text-body text-right text-ink-secondary tabular-nums">{formatMoneyRange(group.subtotal.minTotalCents, group.subtotal.maxTotalCents)}{group.subtotal.unknownItemCount > 0 && <span className={`ml-2 ${pendingBadge}`}>{group.subtotal.unknownItemCount} 笔没填金额</span>}</span>
                  </h4>
                  <ul className="budget-cost-list mt-1 divide-y divide-line-hairline" data-testid="budget-cost-list">
                    {group.costs.map((cost) => {
                      const linkedEvent = eventsById.get(cost.linkedEventId);
                      const line = costItemLineTotals(cost, summary.factors);
                      return (
                        <li key={cost.id} className="min-w-0">
                          <button type="button" onClick={() => setSelectedCostId(selectedCostId === cost.id ? null : cost.id)} aria-expanded={selectedCostId === cost.id} className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1 rounded-lg px-3 py-3 text-left transition-colors duration-(--dur-fast) ease-(--ease-standard) hover:bg-hover active:bg-pressed aria-expanded:bg-selected focus-visible:shadow-ring-focus">
                            <span className="break-words text-body font-medium text-ink">{linkedEvent?.title ?? "这项安排已删除"}{cost.eventRemoved ? <span className="ml-2 text-caption text-warning">安排已删除，费用还在</span> : null}</span>
                            <span className="text-body font-semibold text-ink tabular-nums text-right">{formatMoneyRange(line.minCents, line.maxCents)}</span>
                            <span className="text-small text-ink-tertiary tabular-nums">{cost.unit !== "one_time" ? <>
                              {cost.unitAmountCents === null ? <span className={pendingBadge}>没填金额</span> : <>{formatMoneyRange(cost.unitAmountCents, cost.unitAmountMaxCents)}/{cost.unit === "per_person" ? "人" : cost.unit === "per_room_per_night" ? "间·晚" : cost.unit === "per_night" ? "晚" : "张"}</>}
                              {" × "}{costItemQuantityDescription(cost, summary.factors)}
                            </> : null}</span>
                            <span className="flex flex-wrap justify-end gap-2">
                              {cost.certainty !== "estimated" ? <span className={pendingBadge}>{costCertaintyLabels[cost.certainty]}</span> : null}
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
        {summary.removedEventItemCount > 0 ? <p className="flex items-start gap-2 text-small text-ink-secondary"><Banknote aria-hidden="true" className="mt-1 size-4 shrink-0 text-accent" />{summary.removedEventItemCount} 笔费用对应的安排已删除，金额仍算在合计里；已付的钱记得自己去退。</p> : null}
      </div>
    </div>
  );
}
