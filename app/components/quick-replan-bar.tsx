"use client";

import { ChevronUp, LoaderCircle, RotateCcw, Sparkles } from "lucide-react";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { businessFetch } from "@/lib/business-fetch";
import type { ReplanCandidateView } from "@/lib/replan-service";
import type { PlanRequestState, PlanVersionClient } from "./plan-overview";
import styles from "./quick-replan-bar.module.css";

export type QuickReplanBarProps = {
  tripId: string;
  plan: PlanVersionClient;
  requestState: PlanRequestState;
  onSaved: (plan: PlanVersionClient) => void;
  disabled?: boolean;
};

type ReplanResponse = {
  candidate?: ReplanCandidateView;
  outcome?: string;
  plan?: PlanVersionClient;
  canUndo?: boolean;
  error?: string;
  clarificationRequired?: boolean;
  requirementChange?: boolean;
};
type Busy = "preview" | "undo" | "apply" | "cancel" | null;

function needsConfirmation(candidate: ReplanCandidateView) {
  return candidate.goalReview?.status === "needs_confirmation" || !!candidate.goalReview?.confirmationEventIds.length;
}

const presets = [
  { label: "节奏松一点", reason: "节奏松一点，减少赶路和密集安排，多留休息时间" },
  { label: "下雨改室内", reason: "下雨改室内" },
  { label: "加当地小吃", reason: "多安排当地小吃和老字号" },
  { label: "预算省一点", reason: "预算省一点，优先安排更实惠的体验和餐饮" },
];

async function readResponse(response: Response): Promise<ReplanResponse> {
  const body = await response.json().catch(() => null) as ReplanResponse | null;
  if (!response.ok) {
    const detail = typeof body?.error === "string" ? body.error : "暂时没能完成调整，请稍后再试。";
    if (response.status === 409) throw new Error(`${detail} 请刷新当前行程后再试。`);
    if (response.status === 423) throw new Error(`${detail} 请等当前操作完成后再试。`);
    if (body?.requirementChange) throw new Error(`${detail} 请先保存并确认旅行需求。`);
    if (body?.clarificationRequired) throw new Error(`${detail} 请在输入框补充具体日期或活动。`);
    throw new Error(detail);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("调整结果格式不完整，请刷新当前行程后再试。");
  }
  return body;
}

function candidateIssue(candidate: ReplanCandidateView | undefined, props: QuickReplanBarProps, kind: "replan" | "undo"): string | null {
  if (!candidate || !candidate.id || !Number.isInteger(candidate.revision) || candidate.revision < 0) {
    return "没有收到有效的调整方案，请重新提交。";
  }
  if (candidate.status !== "preview" || candidate.kind !== kind) {
    return "这份调整方案已失效或已处理，请刷新当前行程后再试。";
  }
  if (candidate.baseVersion !== props.plan.versionNumber || candidate.editRevision !== (props.plan.editRevision ?? 0) ||
      candidate.requestRevision !== props.requestState.requestRevision || candidate.plan?.tripId !== props.tripId) {
    return "行程或需求版本已变化，请刷新当前行程后再试。";
  }
  const validation = candidate.plan.validationResults;
  if (!validation || !Array.isArray(validation.errors)) {
    return "调整方案缺少完整的行程校验，暂时无法应用。";
  }
  if (validation.errors.length) return `这次调整存在冲突：${validation.errors.slice(0, 2).join("；")}`;
  if (validation.status === "invalid") return "这次调整未通过行程校验，请换一种调整方式。";
  const validUntil = Date.parse(candidate.validUntil);
  if (!Number.isFinite(validUntil) || Date.now() >= validUntil) return "这份调整方案的可行时间已过，请重新提交。";
  return null;
}

type Feedback = { tone: "error" | "success" | "neutral"; text: string };

function replanScope(props: QuickReplanBarProps) {
  return JSON.stringify([props.tripId, props.plan.id, props.plan.versionNumber, props.plan.editRevision ?? 0, props.plan.isCurrent,
    props.requestState.requestRevision, props.requestState.confirmed, props.requestState.hasUnsavedEdits, !!props.disabled]);
}

export function QuickReplanBar(props: QuickReplanBarProps) {
  const scope = replanScope(props);
  const [feedback, setFeedback] = useState<(Feedback & { scope: string }) | null>(null);
  // Keep save feedback across the request lifetime reset, only for the saved plan.
  const reportFeedback = (next: Feedback | null, savedPlan?: PlanVersionClient) => {
    setFeedback(next ? { ...next, scope: savedPlan ? replanScope({ ...props, plan: savedPlan }) : scope } : null);
  };
  // A new plan/request gets its own request lifetime and cannot receive an old result.
  return <QuickReplanBarContent key={scope} {...props}
    feedback={feedback?.scope === scope ? feedback : null} onFeedback={reportFeedback} />;
}

function QuickReplanBarContent(props: QuickReplanBarProps & {
  feedback: Feedback | null;
  onFeedback: (feedback: Feedback | null, savedPlan?: PlanVersionClient) => void;
}) {
  const { tripId, plan, requestState, onSaved, feedback, onFeedback: setFeedback, disabled = false } = props;
  const [reason, setReason] = useState("");
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState<ReplanCandidateView | null>(null);
  const [checked, setChecked] = useState<string[]>([]);
  const [previewElapsedSeconds, setPreviewElapsedSeconds] = useState(0);
  const dock = useRef<HTMLElement>(null);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const stateRead = useRef<AbortController | null>(null);
  const previewStartedAt = useRef<number | null>(null);
  const userCancelled = useRef(false);
  const input = useRef<HTMLInputElement | null>(null);
  const expandButton = useRef<HTMLButtonElement | null>(null);
  const inputId = useId();
  const feedbackId = useId();
  const presetsId = useId();
  const confirmationId = useId();
  const endpoint = `/api/trips/${encodeURIComponent(tripId)}/replan`;
  const ready = plan.isCurrent && requestState.confirmed && !requestState.hasUnsavedEdits;
  const unavailable = disabled || !ready || busy !== null;
  const reportReadError = useEffectEvent((text: string) => setFeedback({ tone: "error", text }));

  useEffect(() => {
    if (busy !== "preview" || previewStartedAt.current === null) return;
    const update = () => setPreviewElapsedSeconds(Math.floor((Date.now() - previewStartedAt.current!) / 1000));
    update();
    const interval = window.setInterval(update, 1000);
    return () => window.clearInterval(interval);
  }, [busy]);

  useLayoutEffect(() => {
    const element = dock.current;
    const workspace = element?.closest<HTMLElement>('[aria-label="行程总览"]');
    if (!element || !workspace) return;
    const observer = new ResizeObserver(() => {
      workspace.style.setProperty("--refinement-space", `${element.offsetHeight + 48}px`);
    });
    observer.observe(element);
    return () => { observer.disconnect(); workspace.style.removeProperty("--refinement-space"); };
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      stateRead.current?.abort();
      stateRead.current = null;
      active.current?.abort();
      active.current = null;
    };
  }, []);

  useEffect(() => {
    const readController = new AbortController();
    stateRead.current = readController;
    const timer = window.setTimeout(() => readController.abort(), 15_000);
    if (ready && !disabled && busy === null) {
      void (async () => {
        try {
          const response = await businessFetch(endpoint, { cache: "no-store", signal: readController.signal });
          const body = await readResponse(response);
          // GET may contain an old preview. Only a new user submission can apply one.
          if (mounted.current && !readController.signal.aborted) setCanUndo(body.canUndo === true);
        } catch (error) {
          if (mounted.current && stateRead.current === readController && !active.current) {
            reportReadError(readController.signal.aborted
              ? "读取撤销状态超时，仍可提交新的调整。"
              : error instanceof Error ? error.message : "没能读取撤销状态，稍后再试。");
          }
        } finally {
          window.clearTimeout(timer);
          if (stateRead.current === readController) stateRead.current = null;
        }
      })();
    } else {
      window.clearTimeout(timer);
      stateRead.current = null;
    }
    return () => {
      if (stateRead.current === readController) stateRead.current = null;
      window.clearTimeout(timer);
      readController.abort();
    };
  }, [busy, disabled, endpoint, ready]);

  async function submit(action: Exclude<Busy, null>) {
    // The ref closes the gap before React renders disabled controls.
    if (active.current || unavailable || (action === "undo" && !canUndo)) return;
    const text = reason.trim();
    if (action === "preview" && text.length < 2) {
      setFeedback({ tone: "error", text: "请至少写两个字，说说这次想怎么调整。" });
      input.current?.focus();
      return;
    }
    if ((action === "apply" || action === "cancel") && !pending) return;
    const confirmations = pending?.goalReview?.confirmationEventIds ?? [];
    if (action === "apply" && (!confirmations.length || confirmations.some(id => !checked.includes(id)))) return;
    const controller = new AbortController();
    active.current = controller;
    userCancelled.current = false;
    if (action === "preview") { previewStartedAt.current = Date.now(); setPreviewElapsedSeconds(0); }
    setBusy(action);
    setFeedback(null);
    let timedOut = false;
    let applying = false;
    let timer: number | undefined;
    const stillActive = () => mounted.current && active.current === controller && !controller.signal.aborted;
    const post = async (payload: object, timeout: number) => {
      if (!stillActive()) throw new DOMException("Cancelled", "AbortError");
      timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, timeout);
      try {
        const response = await businessFetch(endpoint, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload), signal: controller.signal,
        });
        return await readResponse(response);
      } finally {
        window.clearTimeout(timer);
      }
    };
    try {
      // Replacing a preview explicitly retires it before requesting another one.
      if (pending && action !== "apply") {
        await post({ action: "cancel", candidateId: pending.id, expectedCandidateRevision: pending.revision }, 15_000);
        if (!stillActive()) return;
        setPending(null);
        setChecked([]);
        if (action === "cancel") return;
      }
      const initial = action === "apply" ? { candidate: pending! } : await post({
        action, ...(action === "preview" ? { reason: text } : {}),
        expectedPlanVersion: plan.versionNumber,
        expectedEditRevision: plan.editRevision ?? 0,
        expectedRequestRevision: requestState.requestRevision,
      }, action === "preview" ? 245_000 : 110_000);
      if (!stillActive()) return;
      const candidate = initial.candidate;
      const issue = candidateIssue(candidate, props, action === "undo" ? "undo" : "replan");
      if (issue) throw new Error(issue);
      if (!candidate) throw new Error("没有收到调整方案，请重新提交。");
      if (action !== "apply" && needsConfirmation(candidate)) {
        setPending(candidate);
        setChecked([]);
        setExpanded(false);
        return;
      }
      applying = true;
      setBusy(action === "undo" ? "undo" : "apply");
      const result = await post({
        action: "apply", candidateId: candidate.id, expectedCandidateRevision: candidate.revision,
        exposureConfirmations: action === "apply" ? checked.filter(id => confirmations.includes(id)) : [],
      }, 70_000);
      if (!stillActive()) return;
      if (result.outcome === "applied") {
        if (!result.plan || result.plan.tripId !== tripId || !result.plan.id) {
          throw new Error("保存结果不完整，请刷新当前行程核对最新版本。");
        }
        setCanUndo(true);
        setPending(null);
        setChecked([]);
        setReason("");
        setFeedback({ tone: "success", text: action === "undo" ? "已撤销上次调整。" : "行程已微调。" }, result.plan);
        onSaved(result.plan);
        return;
      }
      if (result.outcome === "review_required") {
        const reviewIssue = candidateIssue(result.candidate, props, action === "undo" ? "undo" : "replan");
        if (reviewIssue) throw new Error(reviewIssue);
        if (result.candidate && needsConfirmation(result.candidate)) {
          setPending(result.candidate);
          setChecked([]);
          setFeedback({ tone: "error", text: "方案已更新，本次未保存。请重新逐项核对室内活动。" });
          return;
        }
        setPending(null);
        setChecked([]);
        const changes = result.candidate ? [
          ...result.candidate.summary.removed.slice(0, 2).map((name) => `移除${name}`),
          ...result.candidate.summary.added.slice(0, 2).map((name) => `新增${name}`),
        ].slice(0, 3).join("；") : "";
        throw new Error(`行程资料在应用前发生变化，本次未保存。${changes ? `新方案：${changes}。` : ""}请重新提交一句微调后再试。`);
      }
      throw new Error("未能确认调整已保存，请刷新当前行程核对。");
    } catch (error) {
      if (!mounted.current || active.current !== controller) return;
      setFeedback(userCancelled.current ? { tone: "neutral", text: "已取消本次微调，当前行程没有改变。" } : { tone: "error", text: timedOut
        ? applying ? "保存等待超时，结果尚未确认，请刷新当前行程核对后再试。" : "生成调整方案超时，请稍后再试。"
        : error instanceof TypeError ? applying ? "网络连接中断，请刷新当前行程核对是否保存。" : "网络连接失败，请稍后再试。"
        : error instanceof Error ? error.message : "没能完成调整，请稍后再试。" });
    } finally {
      window.clearTimeout(timer);
      if (mounted.current && active.current === controller) { active.current = null; setBusy(null); }
    }
  }

  const hint = !plan.isCurrent ? "这是历史版本，回到当前行程后才能微调。"
    : !requestState.confirmed || requestState.hasUnsavedEdits ? "先保存并确认旅行需求，再来微调行程。" : null;
  // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape from a focused child collapses this disclosure region.
  return <section ref={dock} className={styles.bar} data-review="refinement-dock" data-expanded={expanded} aria-label="AI 微调行程" aria-busy={busy !== null}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false); }}
    onKeyDown={event => { if (event.key === "Escape") { setExpanded(false); expandButton.current?.focus(); } }}>
    <form className={styles.form} onSubmit={(event) => { event.preventDefault(); void submit("preview"); }}>
      <label className="sr-only" htmlFor={inputId}>跟 AI 说一句怎么调</label>
      <div className={styles.inputWrap}>
        <Sparkles size={18} aria-hidden="true" className={styles.inputIcon} />
        <input ref={input} id={inputId} type="text" value={reason} maxLength={600} disabled={unavailable}
          onFocus={() => setExpanded(true)}
          onChange={(event) => setReason(event.target.value)}
          placeholder="说一句微调想法…"
          aria-describedby={feedback || hint ? feedbackId : undefined} className={styles.input} />
      </div>
      <button ref={expandButton} type="button" className={styles.expand} aria-label="快捷微调" aria-expanded={expanded} aria-controls={presetsId} onClick={() => setExpanded(value => !value)}><ChevronUp size={15} aria-hidden="true" /><span>快捷微调</span></button>
      {canUndo && <button type="button" disabled={unavailable} className={styles.undo} aria-label="撤销上次调整" title="撤销上次调整" onClick={() => { void submit("undo"); }}><RotateCcw size={16} aria-hidden="true" /></button>}
      <button type="submit" disabled={unavailable || reason.trim().length < 2} className={styles.submit}>
        {busy ? <LoaderCircle size={16} aria-hidden="true" className={styles.spinner} /> : <Sparkles size={16} aria-hidden="true" />}
        {busy === "undo" ? "正在撤销…" : busy ? "正在微调…" : "微调行程"}
      </button>
      {busy === "preview" ? <button type="button" className={styles.preset} onClick={() => { userCancelled.current = true; active.current?.abort(); }}>取消</button> : null}
    </form>
    {busy === "preview" ? <p className={styles.feedback} role="status" aria-live="polite">AI 正在调整方案… 已用时 {Math.floor(previewElapsedSeconds / 60)}:{String(previewElapsedSeconds % 60).padStart(2, "0")}</p> : null}
    <div id={presetsId} className={styles.footer} hidden={!expanded}>
      <div className={styles.presets} aria-label="常用调整">
        {presets.map((preset) => <button type="button" key={preset.label} disabled={unavailable}
          className={styles.preset} onClick={() => { setReason(preset.reason); setFeedback(null); input.current?.focus(); }}>
          {preset.label}
        </button>)}
      </div>
    </div>
    {pending && <section className={styles.confirmation} data-review="refinement-confirmation" aria-labelledby={confirmationId}>
      <h3 id={confirmationId}>室内替换待确认</h3>
      <div className={styles.confirmationScroll}>
        <p>室内环境仍是建议，请逐项核对后确认。</p>
        {pending.goalReview?.warnings.map((warning, index) => <p key={index}>{warning}</p>)}
        <div className={styles.summary} aria-label="改动概览">
          {!!pending.summary.removed.length && <p>替换前：{pending.summary.removed.join("、")}</p>}
          {!!pending.summary.added.length && <p>调整后：{pending.summary.added.join("、")}</p>}
        </div>
        {pending.goalReview?.confirmationEventIds.map(eventId => {
          const event = pending.plan.events.find(item => item.id === eventId);
          const before = pending.changes.find(change => change.eventId === eventId)?.before;
          return <label key={eventId} className={styles.confirmationItem}>
            <input type="checkbox" checked={checked.includes(eventId)} disabled={unavailable || !event}
              onChange={change => setChecked(previous => change.target.checked ? [...previous, eventId] : previous.filter(id => id !== eventId))} />
            <span>
              <strong>{event?.title ?? "活动信息缺失，请重新生成方案"}</strong>
              {event && <><span>{event.date} {event.startTime}–{event.endTime} · {event.locationName}</span>
                {before && <span>原活动：{before.title}</span>}
                <span>建议依据：{event.exposureSource?.quote || "暂无具体依据，请自行核对活动环境。"}</span>
                <span>我已核对，此活动为室内活动</span></>}
            </span>
          </label>;
        })}
      </div>
      <div className={styles.confirmationActions}>
        <button type="button" className={styles.preset} disabled={unavailable} onClick={() => { void submit("cancel"); }}>放弃这次方案</button>
        <button type="button" className={styles.submit}
          disabled={unavailable || !pending.goalReview?.confirmationEventIds.length || pending.goalReview.confirmationEventIds.some(id => !checked.includes(id))}
          onClick={() => { void submit("apply"); }}>确认并应用</button>
      </div>
    </section>}
    {(feedback || hint) && <p id={feedbackId} className={`${styles.feedback} ${feedback?.tone === "error" ? styles.error : feedback?.tone === "success" ? styles.success : ""}`}
      role={feedback?.tone === "error" ? "alert" : "status"}>{feedback?.text ?? hint}</p>}
  </section>;
}
