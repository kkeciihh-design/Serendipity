"use client";

import { AlertCircle, ArrowRight, LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { businessFetch } from "@/lib/business-fetch";
import { AUTO_PLANNING_STAGES, AutoPlanningError, autoPlanningRecoveryUrl, createTripWithPlan, type AutoPlanningStage } from "@/lib/trip-auto-planning";
import styles from "./trip-draft-form.module.css";

const MAX_DRAFT_LENGTH = 3000;
const exampleRequest = `我想在 11 月中旬去杭州玩两天，从上海出发。
两个人预算 1500 元，喜欢自然风景和老街，不想每天赶太多景点。
第二天下午要返程，最好留出买特产和走到车站的时间。`;
const quickPrompts = [
  "12 月初去成都玩三天，两个人，预算 3000 元",
  "周末去杭州住一晚，想绕西湖安静走走",
  "青岛三天两晚看海，喜欢老建筑和海鲜",
];

export type TripDraftFormHandle = { fillInspiration: (text: string) => void };

export function TripDraftForm({ ref }: { ref?: Ref<TripDraftFormHandle> }) {
  const router = useRouter();
  const [requestText, setRequestText] = useState("");
  const [previousDraft, setPreviousDraft] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [planningStage, setPlanningStage] = useState<AutoPlanningStage>("saving");
  const [savedTripId, setSavedTripId] = useState<string | null>(null);
  const savedOriginalRef = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isSavingRef = useRef(false);
  const isComposingRef = useRef(false);
  const characterCount = Array.from(requestText).length;
  const isOverLength = characterCount > MAX_DRAFT_LENGTH;
  const stageIndex = AUTO_PLANNING_STAGES.findIndex((stage) => stage.id === planningStage);

  useEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [requestText]);

  const submitDraft = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSavingRef.current) return;
    if (!requestText.trim()) {
      setErrorMessage("先写一句想去哪儿，再开始规划。");
      textareaRef.current?.focus();
      return;
    }
    if (isOverLength) {
      setErrorMessage(
        `写得有点长：现在 ${characterCount} 字，最多 ${MAX_DRAFT_LENGTH} 字。删减一些再开始规划，已写的内容不会丢。`,
      );
      textareaRef.current?.focus();
      return;
    }

    isSavingRef.current = true;
    setIsSaving(true);
    setErrorMessage(null);
    try {
      const tripId = await createTripWithPlan({
        originalRequest: requestText,
        fetcher: businessFetch,
        onStage: setPlanningStage,
        existingTripId: savedOriginalRef.current === requestText ? savedTripId ?? undefined : undefined,
      });
      // Keep the submission locked until navigation completes.
      router.push(`/trips/${tripId}`);
    } catch (error) {
      if (error instanceof AutoPlanningError && error.tripId) {
        setSavedTripId(error.tripId);
        savedOriginalRef.current = requestText;
        if (error.recoverInWorkspace) {
          router.push(autoPlanningRecoveryUrl(error.tripId, error.message));
          return;
        }
      }
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "没能开始规划，你写的内容还在。稍后再试一次。",
      );
      isSavingRef.current = false;
      setIsSaving(false);
      textareaRef.current?.focus();
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    // Some IMEs clear isComposing on the final Enter but still report 229.
    if (isComposingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    formRef.current?.requestSubmit();
  };

  const fillInspiration = (text: string) => {
    if (isSavingRef.current) return;
    if (requestText !== text) setPreviousDraft(requestText);
    setRequestText(text);
    setErrorMessage(null);
    textareaRef.current?.focus();
  };

  // Gallery prompts share the same validation reset and save lock as the
  // existing inspiration buttons. Changing scenery never remounts this form.
  useImperativeHandle(ref, () => ({ fillInspiration }));

  return (
    <div id="trip-input" className={styles.studio}>
      <form ref={formRef} onSubmit={submitDraft} className={styles.card} data-testid="hero-composer" aria-label="新建旅行" aria-busy={isSaving}>
        <div className={styles.inner}>
          <div className={styles.header}>
            <label htmlFor="trip-request" className={styles.label}>
              开始一段新旅程
            </label>
            <button type="button" onClick={() => fillInspiration(exampleRequest)} disabled={isSaving} className={styles.exampleButton}>
              填入灵感示例
            </button>
          </div>
          <textarea
            ref={textareaRef}
            id="trip-request"
            name="trip-request"
            data-testid="trip-request-input"
            value={requestText}
            onChange={(event) => { setRequestText(event.target.value); setErrorMessage(null); setPreviousDraft(null); }}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => { isComposingRef.current = true; }}
            onCompositionEnd={() => { isComposingRef.current = false; }}
            readOnly={isSaving}
            rows={2}
            aria-describedby={`trip-request-hint${isSaving ? " trip-planning-progress" : ""}${errorMessage ? " trip-request-feedback" : ""}`}
            aria-invalid={isOverLength || (!requestText.trim() && Boolean(errorMessage))}
            className={styles.textarea}
            placeholder="想去哪儿、玩几天、和谁去、预算多少，写一句就行。"
          />
          {previousDraft !== null && <p role="status" className={styles.restoreNote}>
            已填入灵感
            <button type="button" disabled={isSaving} onClick={() => { setRequestText(previousDraft); setPreviousDraft(null); textareaRef.current?.focus(); }}>还原</button>
          </p>}
          <div className={styles.actions}>
            <p id="trip-request-hint" className={styles.keyboardHint}>
              <span>按 Enter 开始规划，Shift + Enter 换行</span><span>行程只存在这台电脑上，规划时会用你在设置里选的 AI 服务。</span>
            </p>
            <span className={`${styles.counter} ${isOverLength ? styles.overLength : ""}`} data-testid="trip-character-count" aria-label={`已输入 ${characterCount} 字，最多 ${MAX_DRAFT_LENGTH} 字`}>
              {characterCount} / {MAX_DRAFT_LENGTH}
            </span>
            <button type="submit" disabled={isSaving} aria-busy={isSaving} className={`${styles.saveButton} app-primary-cta`} data-testid="create-trip-submit">
              {isSaving ? <><LoaderCircle aria-hidden="true" size={16} className="animate-spin" />正在规划…</> : <>{savedTripId && savedOriginalRef.current === requestText ? "继续规划" : "开始规划"}<ArrowRight aria-hidden="true" size={16} /></>}
            </button>
          </div>
          {isSaving ? (
            <div id="trip-planning-progress" className={styles.planningProgress} role="status" aria-live="polite" data-testid="trip-planning-progress" data-stage={planningStage}>
              <div><span>{AUTO_PLANNING_STAGES[stageIndex].label}</span><span>{stageIndex + 1} / {AUTO_PLANNING_STAGES.length}</span></div>
              <div className={styles.progressTrack} aria-hidden="true">{AUTO_PLANNING_STAGES.map((stage, index) => <span key={stage.id} data-active={index <= stageIndex} />)}</div>
              <p>会排出逐日行程，日期和偏好之后都能改。</p>
            </div>
          ) : null}
          {errorMessage ? (
            <div id="trip-request-feedback" role="alert" data-testid="trip-request-feedback" className={styles.feedback}>
              <AlertCircle aria-hidden="true" size={18} />
              <p>{errorMessage}{savedTripId ? <> <Link href={`/trips/${savedTripId}`}>打开刚保存的行程</Link></> : null}</p>
              <button type="button" aria-label="关闭" onClick={() => setErrorMessage(null)}><X aria-hidden="true" size={16} /></button>
            </div>
          ) : null}
        </div>
      </form>

      <div className={styles.quickPrompts} role="group" aria-label="灵感示例">
        {quickPrompts.map((prompt) => (
          <button key={prompt} type="button" disabled={isSaving} onClick={() => fillInspiration(prompt)} className={styles.prompt} data-testid="quick-prompt">
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
}
