import { ArrowRight, Compass, LoaderCircle, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { businessFetch } from "@/lib/business-fetch";
import type { PlanningProgress } from "@/lib/planning-progress";
import { AUTO_PLANNING_STAGES, AutoPlanningError, autoPlanningRecoveryUrl, createTripWithPlan, type AutoPlanningStage } from "@/lib/trip-auto-planning";
import styles from "./trip-draft-form.module.css";
import homeStyles from "./home-redesign.module.css";

const MAX_DRAFT_LENGTH = 3000;
const exampleRequest = `想在 12 月去杭州慢住三天，从上海出发。两个人同行，喜欢湖边散步、江南园林和本地茶馆，希望每天留些空白，不要赶景点。`;
export type TripDraftFormHandle = { fillInspiration: (text: string) => void };

export function TripDraftForm({ ref, featuredPrompt = exampleRequest, onSavingChange }: { ref?: Ref<TripDraftFormHandle>; featuredPrompt?: string; onSavingChange?: (saving: boolean) => void }) {
  const router = useRouter();
  const [requestText, setRequestText] = useState("");
  const [previousDraft, setPreviousDraft] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [planningStage, setPlanningStage] = useState<AutoPlanningStage>("saving");
  const [planningElapsedSeconds, setPlanningElapsedSeconds] = useState(0);
  const [progressTripId, setProgressTripId] = useState<string | null>(null);
  const [backendProgress, setBackendProgress] = useState<PlanningProgress | null>(null);
  const [understoodSummary, setUnderstoodSummary] = useState<string | null>(null);
  const [savedTripId, setSavedTripId] = useState<string | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageNotice, setImageNotice] = useState("");
  const [imageBusy, setImageBusy] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [showLink, setShowLink] = useState(false);
  const savedOriginalRef = useRef<string | null>(null);
  const savedTripIdRef = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isSavingRef = useRef(false);
  const saveControllerRef = useRef<AbortController | null>(null);
  const isComposingRef = useRef(false);
  const planningStartedAtRef = useRef<number | null>(null);
  const characterCount = Array.from(requestText).length;
  const isOverLength = characterCount > MAX_DRAFT_LENGTH;
  const stageIndex = AUTO_PLANNING_STAGES.findIndex((stage) => stage.id === planningStage);

  useEffect(() => {
    if (!isSaving) return;
    const updateElapsed = () => setPlanningElapsedSeconds(Math.floor((Date.now() - (planningStartedAtRef.current ?? Date.now())) / 1000));
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [isSaving]);

  useEffect(() => {
    if (!isSaving || planningStage !== "planning" || !progressTripId) return;
    const controller = new AbortController();
    let active = true;
    const poll = async () => {
      try {
        const response = await businessFetch(`/api/trips/${encodeURIComponent(progressTripId)}/plans/progress`, {
          cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (!response.ok) return;
        const payload = await response.json() as { progress?: PlanningProgress | null };
        if (active && !controller.signal.aborted) setBackendProgress(payload.progress ?? null);
      } catch { /* A missed progress read does not interrupt planning. */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => { active = false; window.clearInterval(timer); controller.abort(); };
  }, [isSaving, planningStage, progressTripId]);

  useEffect(() => {
    const input = textareaRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = input.scrollHeight + "px";
  }, [requestText]);

  const fillInspiration = (text: string) => {
    if (isSavingRef.current) return;
    if (requestText !== text) setPreviousDraft(requestText);
    setRequestText(text);
    setErrorMessage(null);
    textareaRef.current?.focus();
  };
  useImperativeHandle(ref, () => ({ fillInspiration }));

  const readImage = async (file: File) => {
    if (!file.type.startsWith("image/")) { setImageNotice("请选择图片文件。"); return; }
    if (file.size > 10 * 1024 * 1024) { setImageNotice("图片不能超过 10MB。"); return; }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("读取失败"));
      reader.onerror = () => reject(new Error("图片无法读取。"));
      reader.readAsDataURL(file);
    }).catch(() => null);
    if (!dataUrl) { setImageNotice("图片无法读取，请重新选择。"); return; }
    setImagePreview(dataUrl);
    setImageNotice("图片只在本机临时预览。可提取车票中的行程信息，确认后再加入文字。");
    setImageBusy(true);
    try {
      const response = await businessFetch("/api/ticket-import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ image: dataUrl }) });
      const payload = await response.json() as { draft?: { segments?: Array<{ fields?: Record<string, string | number | null> }> }; error?: string };
      if (!response.ok) throw new Error(payload.error ?? "票面识别暂不可用。");
      const summaries = (payload.draft?.segments ?? []).map(({ fields }) => {
        if (!fields) return "";
        const parts = [fields.fromName && `从${fields.fromName}`, fields.toName && `到${fields.toName}`, fields.date && `日期 ${fields.date}`, fields.departureTime && `出发 ${fields.departureTime}`, fields.arrivalTime && `到达 ${fields.arrivalTime}`, fields.serviceNumber && `车次 ${fields.serviceNumber}`].filter(Boolean);
        return parts.join("，");
      }).filter(Boolean);
      if (!summaries.length) throw new Error("没有识别到明确的车次、站点或时刻。图片仍保留在预览中，你可以自行把想法写在下面。");
      setRequestText((current) => `${current}${current.trim() ? "\n" : ""}车票参考（请按实际情况核对）：${summaries.join("；")}`);
      setImageNotice("已提取票面中的行程线索；座位号、姓名和票价不会加入旅行描述。请核对文字后再显影。");
    } catch (error) { setImageNotice(error instanceof Error ? error.message : "图片识别暂不可用。你仍可以继续手动描述旅程。"); }
    finally { setImageBusy(false); }
  };
  const acceptFiles = (files: FileList | null) => { const file = files?.[0]; if (file) void readImage(file); };

  const submitDraft = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSavingRef.current) return;
    if (!requestText.trim()) { setErrorMessage("先写一句想去哪儿，再开始规划。"); textareaRef.current?.focus(); return; }
    if (isOverLength) { setErrorMessage(`写得有点长：现在 ${characterCount} 字，最多 ${MAX_DRAFT_LENGTH} 字。删减一些再开始规划，已写的内容不会丢。`); textareaRef.current?.focus(); return; }
    isSavingRef.current = true; setIsSaving(true); onSavingChange?.(true); setErrorMessage(null);
    const controller = new AbortController();
    saveControllerRef.current = controller;
    planningStartedAtRef.current = Date.now(); setPlanningElapsedSeconds(0); setProgressTripId(null); setBackendProgress(null); setUnderstoodSummary(null);
    try {
      const tripId = await createTripWithPlan({ originalRequest: requestText, fetcher: businessFetch, onStage: stage => { setPlanningStage(stage); if (stage === "planning") setBackendProgress(null); },
        signal: controller.signal,
        onTripId: tripId => { setProgressTripId(tripId); setSavedTripId(tripId); savedTripIdRef.current = tripId; savedOriginalRef.current = requestText; },
        onRequest: request => {
          const snapshot = request.extractedRequest ?? request.confirmedRequest;
          if (!snapshot) return;
          const days = snapshot.startDate && snapshot.endDate
            ? Math.max(1, Math.round((Date.parse(`${snapshot.endDate}T00:00:00Z`) - Date.parse(`${snapshot.startDate}T00:00:00Z`)) / 86_400_000) + 1)
            : null;
          setUnderstoodSummary([snapshot.destination, days ? `${days} 天` : null].filter(Boolean).join(" · ") || null);
        },
        existingTripId: savedOriginalRef.current === requestText ? savedTripIdRef.current ?? savedTripId ?? undefined : undefined });
      if (controller.signal.aborted) throw new DOMException("The request was aborted.", "AbortError");
      router.push(`/trips/${tripId}`);
    } catch (error) {
      if (controller.signal.aborted) setErrorMessage("已停止等待，旅行想法仍保留在这里；可以继续等待或稍后重试。");
      else if (error instanceof AutoPlanningError && error.tripId) {
        setSavedTripId(error.tripId); savedOriginalRef.current = requestText;
        savedTripIdRef.current = error.tripId;
        if (error.recoverInWorkspace) { router.push(autoPlanningRecoveryUrl(error.tripId, error.message)); return; }
      }
      else setErrorMessage(error instanceof Error ? error.message : "没能开始规划，你写的内容还在。稍后再试一次。");
      isSavingRef.current = false; setIsSaving(false); onSavingChange?.(false); saveControllerRef.current = null; textareaRef.current?.focus();
    }
  };
  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    if (isComposingRef.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault(); formRef.current?.requestSubmit();
  };
  const addLink = (event: React.FormEvent) => {
    event.preventDefault();
    const url = linkDraft.trim();
    try { const parsed = new URL(url); if (!/^https?:$/.test(parsed.protocol)) throw new Error(); }
    catch { setImageNotice("请粘贴以 http:// 或 https:// 开头的链接。"); return; }
    setRequestText((current) => `${current}${current.trim() ? "\n" : ""}参考链接（请规划时参考）：${url}`);
    setLinkDraft(""); setShowLink(false); setImageNotice("链接已加入描述。现有规划接口只接收文字，不会自动抓取网页内容，请补充你想参考的信息。");
    textareaRef.current?.focus();
  };
  const presets = ["慢慢走，不赶景点", "自然风景和在地小店", "留出午休与自由时间"];

  return <div className={`${styles.studio} ${homeStyles.cabin}`}>
    <form id="trip-input" ref={formRef} onSubmit={submitDraft} className={`${styles.card} ${homeStyles.cabinCard}`} data-testid="hero-composer" aria-label="新建旅行" aria-busy={isSaving} onPaste={(event) => { const pasted = Array.from(event.clipboardData.items).map(item => item.kind === "file" ? item.getAsFile() : null).find((file): file is File => Boolean(file?.type.startsWith("image/"))); if (pasted) { event.preventDefault(); void readImage(pasted); } }} onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); acceptFiles(event.dataTransfer.files); }}>
      <span className={homeStyles.focusCornerTopLeft} aria-hidden="true"/><span className={homeStyles.focusCornerTopRight} aria-hidden="true"/><span className={homeStyles.focusCornerBottomLeft} aria-hidden="true"/><span className={homeStyles.focusCornerBottomRight} aria-hidden="true"/>
      <div className={homeStyles.cabinMeta}><span><i/>AI JOURNEY VIEWFINDER</span><button type="button" className={homeStyles.cabinReady} aria-label="随手遇一处" onClick={() => fillInspiration(featuredPrompt)}><Compass size={13} aria-hidden="true"/>随手遇一处</button></div>
      <label className="sr-only" htmlFor="trip-request">开始一段新旅程</label>
      <textarea ref={textareaRef} id="trip-request" name="trip-request" data-testid="trip-request-input" value={requestText} onChange={(event) => { setRequestText(event.target.value); setErrorMessage(null); setPreviousDraft(null); }} onKeyDown={handleKeyDown} onCompositionStart={() => { isComposingRef.current = true; }} onCompositionEnd={() => { isComposingRef.current = false; }} readOnly={isSaving} rows={3} aria-describedby={`trip-request-hint trip-request-keyboard-hint${isSaving ? " trip-planning-progress" : ""}${errorMessage ? " trip-request-feedback" : ""}`} aria-invalid={isOverLength || (!requestText.trim() && Boolean(errorMessage))} className={`${styles.textarea} ${homeStyles.cabinTextarea}`} placeholder="说说想去哪里，想和谁一起，再留一句想要的旅行节奏。"/>
      {previousDraft !== null && <p role="status" className={styles.restoreNote}>已填入灵感 <button type="button" disabled={isSaving} onClick={() => { setRequestText(previousDraft); setPreviousDraft(null); textareaRef.current?.focus(); }}>还原</button></p>}
      {imagePreview && <div className={homeStyles.imagePreview}><Image src={imagePreview} alt="待确认的本地图片预览" width={56} height={56} unoptimized/><div><p>{imageBusy ? "正在本机提取票面线索…" : "图片预览"}</p><button type="button" onClick={() => { setImagePreview(null); setImageNotice(""); }}>移除图片</button></div></div>}
      {imageNotice && <p className={homeStyles.imageNotice} role="status">{imageNotice}</p>}
      <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label="选择图片" onChange={(event) => { acceptFiles(event.target.files); event.currentTarget.value = ""; }}/>
      <div className={homeStyles.actions}>
        <p id="trip-request-hint" className={`${styles.keyboardHint} ${homeStyles.hiddenHint}`}>使用设置中选择的 AI 服务规划；保存后可在已存旅程继续查看。</p>
        <span data-testid="trip-character-count" hidden aria-hidden="true">{characterCount} / {MAX_DRAFT_LENGTH}</span>
        <div className={homeStyles.cabinTools}>
          <button type="button" aria-label="添加或粘贴图片" onClick={() => fileInputRef.current?.click()}>＋ 图片<span className={homeStyles.pasteHint}> / Ctrl+V</span></button>
          <button type="button" onClick={() => setShowLink(value => !value)}>＋ 链接</button>
          <span id="trip-request-keyboard-hint">按 Enter 显影</span>
        </div>
        <button type="submit" disabled={isSaving} aria-busy={isSaving} className={`${styles.saveButton} ${homeStyles.developButton} app-primary-cta`} data-testid="create-trip-submit">{isSaving ? <><LoaderCircle aria-hidden="true" size={16} className={homeStyles.sweepIcon}/>正在显影…</> : <>显影旅程 <ArrowRight aria-hidden="true" size={17}/></>}</button>
      </div>
      {isSaving ? <div id="trip-planning-progress" className={`${styles.planningProgress} ${homeStyles.developing}`} role="status" aria-live="polite" data-testid="trip-planning-progress" data-stage={planningStage}><div><span className={homeStyles.developingSweep}/><strong>{planningStage === "planning" ? backendProgress?.label ?? AUTO_PLANNING_STAGES[stageIndex].label : AUTO_PLANNING_STAGES[stageIndex].label}</strong><span>{stageIndex + 1} / {AUTO_PLANNING_STAGES.length}</span></div><div className={styles.progressTrack} aria-hidden="true">{AUTO_PLANNING_STAGES.map((stage, index) => <span key={stage.id} data-active={index <= stageIndex}/>)}</div>{understoodSummary ? <p>已理解：{understoodSummary}</p> : planningStage === "planning" && backendProgress?.destination ? <p>目的地：{backendProgress.destination}{backendProgress.totalDays ? ` · ${backendProgress.totalDays} 天` : ""}</p> : <p>正在把风景、节奏与每日路线整理成一趟旅程。</p>}<p>已用时 {Math.floor(planningElapsedSeconds / 60)}:{String(planningElapsedSeconds % 60).padStart(2, "0")}</p><button type="button" className={styles.cancelWaiting} onClick={() => saveControllerRef.current?.abort()}>停止等待</button></div> : null}
      {errorMessage ? <div id="trip-request-feedback" role="alert" data-testid="trip-request-feedback" className={styles.feedback}><p>{errorMessage}{savedTripId ? <> <Link href={`/trips/${savedTripId}`}>打开刚保存的行程</Link></> : null}</p><button type="button" aria-label="关闭" onClick={() => setErrorMessage(null)}><X aria-hidden="true" size={16}/></button></div> : null}
    </form>
    {showLink && <form onSubmit={addLink} className={homeStyles.linkForm}><label htmlFor="trip-reference-url">参考链接</label><input id="trip-reference-url" type="url" value={linkDraft} onChange={(event) => setLinkDraft(event.target.value)} placeholder="https://…"/><button type="submit">加入描述</button><button type="button" aria-label="取消添加链接" onClick={() => setShowLink(false)}><X size={15}/></button></form>}
    <div className={homeStyles.promptRail} role="group" aria-label="轻量旅程灵感">{presets.map((prompt) => <button data-testid="quick-prompt" key={prompt} type="button" disabled={isSaving} onClick={() => fillInspiration(prompt)}>{prompt}</button>)}</div>
  </div>;
}
