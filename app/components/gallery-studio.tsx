"use client";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ImagePlus, Plus, RefreshCw, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { destinationGallery, mergeGallery, type GalleryDestination, type GalleryOverride, type GalleryPhoto } from "@/lib/destination-gallery";
import { inferLandscape, inferSceneArchetype, landscapeCelestials, landscapeMotifs, landscapeTextures, landscapePaletteIds, landscapePaletteLabels, landscapePalettes, landscapeSceneLabels, landscapeScenes, type LandscapePaletteId, type LandscapeParameters, type LandscapeScene } from "@/lib/landscape-template";
import { LandscapeSketch } from "./landscape-sketch";
import { GALLERY_EVENT } from "@/lib/gallery-events";
export { GALLERY_EVENT } from "@/lib/gallery-events";
type StudioView = "photo" | "sketch";
type GalleryPayload = { places?: GalleryDestination[]; overrides?: Record<string, GalleryOverride> };

function availableMode(place: GalleryDestination, mode: StudioView): StudioView {
  return place.photoKind === "atmosphere" && mode === "photo" ? "sketch" : mode;
}

function isStale(place: GalleryDestination) {
  return !!place.custom && (!place.visual?.scene || /把天光轻轻托起|华山路|华山医院|1914|creative.?park/i.test(`${place.note} ${decodeURI(place.photo.source)}`));
}

function readPhotoFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function GalleryStudio({ places, onApply, embedded = false, dialogOnly = false, onOpenChange }: { places: readonly GalleryDestination[]; onApply?: (place: GalleryDestination, mode: "photo" | "sketch") => void; embedded?: boolean; dialogOnly?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState(dialogOnly), [name, setName] = useState(""), [preference, setPreference] = useState(""), [photo, setPhoto] = useState<string>(), [photoName, setPhotoName] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [result, setResult] = useState<GalleryDestination | null>(null), [removing, setRemoving] = useState("");
  const [view, setView] = useState<StudioView>("photo");
  const [editing, setEditing] = useState<GalleryDestination | null>(null), [editVisual, setEditVisual] = useState<LandscapeParameters | null>(null);
  const [editPhoto, setEditPhoto] = useState<string>(), [editPhotoName, setEditPhotoName] = useState(""), [selectedCandidate, setSelectedCandidate] = useState<GalleryPhoto | null>(null);
  const [candidates, setCandidates] = useState<GalleryPhoto[]>([]), [candidateBusy, setCandidateBusy] = useState(false), [editorBusy, setEditorBusy] = useState(false);
  const [editorError, setEditorError] = useState(""), [notice, setNotice] = useState(""), [repairing, setRepairing] = useState("");
  const [savedCheck, setSavedCheck] = useState<{ place: GalleryDestination; time: string } | null>(null), [checkingSaved, setCheckingSaved] = useState(false);
  const savedRead = useRef(0);
  const dialogRef = useRef<HTMLDialogElement>(null), inputRef = useRef<HTMLInputElement>(null), editorRef = useRef<HTMLElement>(null), controller = useRef<AbortController | null>(null), photoRead = useRef(0), editorPhotoRead = useRef(0), candidateRead = useRef(0), candidateOffset = useRef(0), queryVariant = useRef(0), seenCandidateUrls = useRef(new Set<string>());
  useEffect(() => { if (!open) return; const dialog = dialogRef.current; const opener = document.activeElement as HTMLElement; dialog?.showModal(); inputRef.current?.focus(); return () => { dialog?.close(); opener?.focus(); }; }, [open]);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); mutation.current?.abort(); }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4200);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => { if (open && editing) { editorRef.current?.scrollIntoView({ block: "start" }); editorRef.current?.focus({ preventScroll: true }); } }, [open, editing]);
  const show = (value: boolean) => { savedRead.current++; setCheckingSaved(false); setSavedCheck(null); if (value) { setResult(null); setEditing(null); setError(""); setNotice(""); } else { candidateRead.current++; editorPhotoRead.current++; setEditing(null); setCandidates([]); } setOpen(value); onOpenChange?.(value); };
  const close = () => { if (editorBusy || repairing) return; controller.current?.abort(); setBusy(false); show(false); };
  async function selectPhoto(file?: File) {
    const version = ++photoRead.current; setError(""); setPhoto(undefined); setPhotoName("");
    if (!file) return;
    if (file.size > 5_000_000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setError("请选择 5 MB 以内的 JPEG、PNG 或 WebP 照片。"); return; }
    try { const data = await readPhotoFile(file); if (version === photoRead.current) { setPhoto(data); setPhotoName(file.name); } }
    catch { setError("照片读取失败，请重新选择。"); }
  }
  async function selectEditorPhoto(file?: File) {
    const version = ++editorPhotoRead.current;
    setEditorError(""); setEditPhoto(""); setEditPhotoName(""); setSelectedCandidate(null);
    if (!file) return;
    if (file.size > 5_000_000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setEditorError("请选择 5 MB 以内的 JPEG、PNG 或 WebP 照片。"); return; }
    try { const data = await readPhotoFile(file); if (version === editorPhotoRead.current) { setEditPhoto(data); setEditPhotoName(file.name); } }
    catch { setEditorError("照片读取失败，请重新选择。"); }
  }
  async function generate(event: React.SubmitEvent) {
    event.preventDefault(); if (busy || !name.trim()) return;
    setBusy(true); setError(""); setResult(null); const abort = new AbortController(); controller.current = abort;
    try {
      const response = await fetch("/api/gallery", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, preference, photo }), signal: abort.signal });
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "画境未能保存，请重试。");
      setResult(data.place); onApply?.(data.place, availableMode(data.place, view)); window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { if (!abort.signal.aborted) setError(error instanceof Error ? error.message : "生成失败，请重试。"); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  async function remove(place: GalleryDestination) {
    if (removing) return; setRemoving(place.id); setError("");
    try { const response = await fetch(`/api/gallery/${place.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" } }); if (!response.ok) throw new Error("移除失败，请稍后重试。"); if (result?.id === place.id) setResult(null); if (editing?.id === place.id) setEditing(null); window.dispatchEvent(new Event(GALLERY_EVENT)); }
    catch (error) { setError(error instanceof Error ? error.message : "移除失败"); } finally { setRemoving(""); }
  }
  function apply(place: GalleryDestination, mode: StudioView = view) {
    if (mode !== "photo" && mode !== "sketch") return;
    const nextMode = availableMode(place, mode);
    if (onApply) onApply(place, nextMode);
    if (embedded) window.location.assign(`/?gallery=${encodeURIComponent(place.id)}&mode=${nextMode}`);
    else show(false);
  }
  async function loadCandidates(place: GalleryDestination, refresh = false) {
    const version = ++candidateRead.current; setCandidateBusy(true); setEditorError("");
    if (refresh) { candidateOffset.current += 12; queryVariant.current += 1; }
    const query = new URLSearchParams({ offset: String(candidateOffset.current), queryVariant: String(queryVariant.current) });
    if (refresh) { query.set("refresh", "1"); [...seenCandidateUrls.current].slice(-40).forEach(url => query.append("seen", url)); }
    try {
      const response = await fetch(`/api/gallery/${encodeURIComponent(place.id)}/candidates?${query}`);
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "候选图加载失败");
      if (version === candidateRead.current) {
        if (refresh && !data.candidates?.length) setEditorError("暂时没有更多新实景，已保留当前候选。可继续探索其他地标或上传照片。");
        else { const fresh = (data.candidates ?? []).slice(0, 4) as GalleryPhoto[]; setCandidates(fresh); fresh.forEach(photo => { seenCandidateUrls.current.add(photo.src); seenCandidateUrls.current.add(photo.source); if (photo.thumb) seenCandidateUrls.current.add(photo.thumb); }); }
      }
    } catch (error) { if (version === candidateRead.current) setEditorError(error instanceof Error ? error.message : "候选图加载失败"); }
    finally { if (version === candidateRead.current) setCandidateBusy(false); }
  }
  function openEditor(place: GalleryDestination) {
    savedRead.current++; setCheckingSaved(false);
    setSavedCheck(null);
    if (!open) show(true);
    const visual = place.visual ?? inferLandscape(place.name);
    setEditing(place); setEditVisual({ ...visual, scene: inferSceneArchetype(place.name, visual) }); setEditPhoto(""); setEditPhotoName(""); setSelectedCandidate(null);
    candidateOffset.current = 0; queryVariant.current = 0; seenCandidateUrls.current = new Set((place.photoCandidates ?? []).slice(0, 4).flatMap(photo => [photo.src, photo.source, ...(photo.thumb ? [photo.thumb] : [])])); editorPhotoRead.current++;
    setCandidates((place.photoCandidates ?? []).slice(0, 4)); setEditorError(""); setNotice(""); void loadCandidates(place);
  }
  async function writeGallery(url: string, options: RequestInit) {
    const abort = new AbortController();
    mutation.current = abort;
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(45_000)]);
    try {
      const response = await fetch(url, { ...options, signal });
      const data = await response.json() as { place: GalleryDestination; error?: string };
      if (!response.ok) throw new Error(data.error ?? "画面未能保存，请重试。");
      return data;
    } catch (error) {
      if (signal.aborted) throw new Error("已停止等待，保存结果尚不确定。草稿已保留；请先核对画廊中的已保存结果再重试。", { cause: error });
      throw error;
    } finally { if (mutation.current === abort) mutation.current = null; }
  }
  async function checkSaved() {
    if (!editing || checkingSaved) return;
    const version = ++savedRead.current;
    setCheckingSaved(true);
    try {
      const response = await fetch("/api/gallery", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("暂时无法核对，请稍后重试。当前草稿仍保留。");
      const data = await response.json() as GalleryPayload;
      if (version !== savedRead.current) return;
      const place = mergeGallery(data.places ?? [], data.overrides).find(place => place.id === editing.id);
      if (!place) throw new Error("未找到已保存画面，当前草稿仍保留。");
      setSavedCheck({ place, time: new Date().toLocaleTimeString("zh-CN", { hour12: false }) });
      window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { if (version === savedRead.current) setEditorError(error instanceof Error ? error.message : "核对失败，当前草稿仍保留。"); }
    finally { if (version === savedRead.current) setCheckingSaved(false); }
  }
  async function saveEditor() {
    if (!editing || !editVisual || editorBusy || mutation.current) return;
    setEditorBusy(true); setEditorError("");
    try {
      const body: { visual: LandscapeParameters; photo?: string; photoCandidate?: GalleryPhoto } = { visual: editVisual };
      if (editPhoto) body.photo = editPhoto;
      else if (selectedCandidate) body.photoCandidate = { ...selectedCandidate, thumb: undefined };
      const data = await writeGallery(`/api/gallery/${encodeURIComponent(editing.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (result?.id === editing.id) setResult(data.place);
      setEditing(null); setNotice(`已保存「${editing.name}」的画面。`); window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { setEditorError(error instanceof Error ? error.message : "调校未能保存"); }
    finally { setEditorBusy(false); }
  }
  async function repair(place: GalleryDestination) {
    if (repairing || mutation.current) return; setRepairing(place.id); setEditorError(""); setError("");
    try {
      const data = await writeGallery(`/api/gallery/${encodeURIComponent(place.id)}/refresh`, { method: "POST", headers: { "Content-Type":"application/json" }, body:"{}" });
      if (editing?.id === place.id) openEditor(data.place);
      if (result?.id === place.id) setResult(data.place);
      setNotice(data.place.generationNotice || `已重新寻找「${place.name}」的实景与构图。`); window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { const message = error instanceof Error ? error.message : "重绘失败"; setEditorError(message); setError(message); }
    finally { setRepairing(""); }
  }
  const albums = <div className="gallery-albums">{places.map(place => <article key={place.id} className="gallery-album" data-place={place.name}>
    <button type="button" className={`gallery-thumbnail gallery-thumbnail-${view}`} aria-label={`展示画境：${place.name}`} onClick={() => apply(place)}>
      {view === "photo" && <Image src={place.photo.src} alt={place.photo.alt} fill unoptimized sizes="220px" />}
      {view === "sketch" && <LandscapeSketch scene={place.id} parameters={place.visual} name={place.name} fit="meet" />}
      <span>{place.name}<ArrowUpRight size={12} /></span>
    </button>
    <div><span>{place.custom ? "自定义" : place.region}{isStale(place) && <em className="gallery-stale">待修</em>}</span><span className="gallery-album-actions">
      <button type="button" className="gallery-tune" aria-label={`编辑画面：${place.name}`} onClick={() => openEditor(place)}><SlidersHorizontal size={11} />编辑画面</button>
      {place.custom && <button type="button" disabled={!!removing} aria-label={`移除画境：${place.name}`} onClick={() => void remove(place)}><X size={11}/>{removing === place.id ? "移除中" : "移除"}</button>}
    </span></div>
  </article>)}</div>;
  const viewbar = <div className="studio-gallery-toolbar"><div className="studio-view-switch" role="group" aria-label="画廊视图">
    {(["photo", "sketch"] as const).map(item => <button key={item} type="button" aria-pressed={view === item} onClick={() => setView(item)}><span aria-hidden="true">{item === "photo" ? "📷" : "✒️"}</span>{item === "photo" ? "实景画卷" : "东方素描"}</button>)}
  </div><span>点击画面设为首页背景；点击「编辑画面」调整实景与素描</span></div>;
  return <>
    {embedded ? <section id="gallery-collection" className="dashboard-card"><div className="gallery-section-heading"><div><h2 className="sr-only">山河壁纸画廊</h2><p>{places.length} 幅山河画境 · 实景与东方素描</p></div><button className="studio-primary" onClick={() => show(true)}><Plus size={14}/>灵感造景</button></div>{notice && <p className="gallery-notice" role="status">{notice}</p>}{error && <p role="alert">{error}</p>}{viewbar}{albums}</section> : !dialogOnly ? <button type="button" className="home-next-landscape home-studio-trigger" aria-label="灵感造景：一句向往，自成画境" title="灵感造景" onClick={() => show(true)}><Plus size={13}/>造景</button> : null}
    {/* Native dialog handles Escape through onCancel; backdrop click is optional. */}
    {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
    {open && <dialog data-review="studio-dialog" ref={dialogRef} className="gallery-studio-mask fixed inset-0 z-50 m-0 h-dvh max-h-none w-screen max-w-none overflow-hidden bg-transparent p-0" aria-labelledby={editing ? "gallery-editor-title" : "gallery-studio-title"} onCancel={event => { event.preventDefault(); if (!busy && !editorBusy) close(); }}
      onClick={event => { if (event.target === event.currentTarget && !busy && !editorBusy) close(); }}>
      <div className="gallery-studio">
      <div className="studio-scroll">
      <header className="studio-header"><div><p className="studio-eyebrow">A PLACE IN YOUR IMAGINATION</p><h2 id="gallery-studio-title">一句向往，自成画境</h2><p>写下一个名字，让山河在眼前展开。</p></div><button type="button" onClick={close} aria-label="关闭灵感造景"><X size={19}/></button></header>
      <div className="studio-body">{!result && !editing && <form onSubmit={generate}>
        <label className="studio-label" htmlFor="landscape-name">向往的景点<span>只需一个名字</span></label><input ref={inputRef} id="landscape-name" required maxLength={60} placeholder="例如：长白山天池、苏州拙政园" value={name} disabled={busy} onChange={e=>setName(e.target.value)}/>
        <label className="studio-label" htmlFor="landscape-preference">一句偏好<span>可选</span></label><input id="landscape-preference" maxLength={240} placeholder="清晨薄雾、秋日暖阳，或你喜欢的颜色" value={preference} disabled={busy} onChange={e=>setPreference(e.target.value)}/>
        <label className="studio-upload"><ImagePlus size={18}/><span>{photoName || "带上自己的一张照片"}<small>可选 · JPEG / PNG / WebP · 5 MB 以内</small></span><input aria-label="上传画境照片" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>void selectPhoto(e.target.files?.[0])}/></label>
        {photo && <button type="button" className="studio-text-button" disabled={busy} onClick={()=>{ photoRead.current++; setPhoto(undefined); setPhotoName(""); }}>移除所选照片</button>}
        <button className="studio-generate bg-[#1B362A] text-white hover:bg-[#12261D] disabled:bg-[#1B362A] disabled:text-white/75" type="submit" disabled={busy || !name.trim()}><Sparkles size={16}/>{busy ? "正在生成介绍并准备图片…" : "生成我的画境"}</button>
        <p className="studio-footnote">写一段风物志，选一张实景，再绘一幅自己的山水。</p>
      </form>}
      <div aria-live="polite">{error && <p role="alert" className="studio-error">{error}</p>}{notice && <p className="gallery-notice" role="status">{notice}</p>}{result && <section className="studio-result"><p className="studio-eyebrow">已收藏 · {result.generation === "ai" ? "AI 风物志" : "本地风物志"} · {result.photoKind === "atmosphere" ? "光影意象（非实拍）" : result.photoKind === "upload" ? "本地照片" : "多源开源摄影"}</p>{result.generationNotice && <p className="studio-footnote">{result.generationNotice}</p>}<h3>{result.name}<span>{result.region} · {result.season}</span></h3><p>{result.note}</p><div className="studio-preview-pair"><figure><div><Image src={result.photo.src} alt={result.photo.alt} fill unoptimized sizes="340px" /></div><figcaption>{result.photoKind === "atmosphere" ? "光影意象" : "实景画卷"}</figcaption></figure><figure><div><LandscapeSketch scene={result.id} parameters={result.visual} name={result.name}/></div><figcaption>东方素描</figcaption></figure></div><button className="studio-text-button" type="button" onClick={() => apply(result, "photo")}>前往首页欣赏 →</button></section>}</div>
      {result && !editing && <button className="studio-text-button" type="button" onClick={()=>openEditor(result)}><SlidersHorizontal size={14}/>编辑画面</button>}
      {editing && editVisual && <section ref={editorRef} tabIndex={-1} className="studio-editor" aria-label={`编辑画面：${editing.name}`}>
        <div className="studio-editor-head"><div><p className="studio-eyebrow">FINE-TUNE THE LANDSCAPE</p><h3 id="gallery-editor-title">调校「{editing.name}」</h3><p>把山势、光色与风物调成心中的样子。</p></div><button type="button" aria-label="关闭调校" disabled={editorBusy || !!repairing} onClick={()=>{ candidateRead.current++; editorPhotoRead.current++; setEditing(null); }}><X size={17}/></button></div>
        {editorError && <p role="alert" className="studio-error">{editorError}</p>}
        {editorError && <button type="button" className="studio-text-button" disabled={checkingSaved || editorBusy || !!repairing} onClick={() => void checkSaved()}>{checkingSaved ? "正在核对…" : "核对已保存结果"}</button>}
        {savedCheck && <details open className="studio-saved-check"><summary className="min-h-11 cursor-pointer">已保存画面 · 读取于 {savedCheck.time}</summary><p role="status">下面是读取时的结果，当前编辑草稿保持不变。若刚停止等待，可稍后再次核对。</p><div className="studio-preview-pair"><figure><div><Image src={savedCheck.place.photo.src} alt={savedCheck.place.photo.alt} fill unoptimized sizes="340px" /></div><figcaption>已保存实景</figcaption></figure><figure><div><LandscapeSketch scene={savedCheck.place.id} parameters={savedCheck.place.visual} name={savedCheck.place.name}/></div><figcaption>已保存素描</figcaption></figure></div></details>}
        {(editorBusy || repairing) && <p role="status" className="studio-footnote">正在保存画面。<button type="button" className="studio-text-button" onClick={() => mutation.current?.abort()}>停止等待并保留草稿</button></p>}
        <fieldset className="studio-editable" disabled={editorBusy || !!repairing}>
        <div className="studio-editor-preview">
          <figure><div>{(editPhoto || selectedCandidate || editing.photo) ? <img src={editPhoto || selectedCandidate?.thumb || selectedCandidate?.src || editing.photo.src} alt={selectedCandidate?.alt ?? editing.photo.alt} /> : null}</div><figcaption>{editPhoto ? `本地照片 · ${editPhotoName}` : selectedCandidate ? "新选实景" : "当前实景"}</figcaption></figure>
          <figure><div><LandscapeSketch scene={editing.id} parameters={editVisual} name={editing.name}/></div><figcaption>东方素描</figcaption></figure>
        </div>
        <button className="studio-randomize" type="button" onClick={()=>setEditVisual(current=>current ? { ...current, seed: crypto.getRandomValues(new Uint32Array(1))[0], ridge: Math.round(Math.random()*100), sunX: 100+Math.round(Math.random()*1400) } : current)}>随机调整构图</button>
        <div className="studio-editor-fields">
          <fieldset><legend>01 · 画境基底</legend><div className="studio-chips">{landscapeScenes.map(scene => <button key={scene} type="button" aria-pressed={(editVisual.scene ?? editing.visual?.scene) === scene} onClick={()=>setEditVisual(current=>current ? { ...current, scene: scene as LandscapeScene } : current)}>{landscapeSceneLabels[scene]}</button>)}</div></fieldset>
          <fieldset><legend>02 · 设色研墨</legend><div className="studio-chips">{landscapePaletteIds.map(palette => <button key={palette} type="button" aria-pressed={editVisual.palette === palette} onClick={()=>setEditVisual(current=>current ? { ...current, palette: palette as LandscapePaletteId } : current)}><i style={{background: landscapePalettes[palette].wash}} />{landscapePaletteLabels[palette]}</button>)}</div></fieldset>
          <fieldset><legend>03 · 点景风物</legend><div className="studio-chips">{landscapeMotifs.map(motif => <button key={motif} type="button" aria-pressed={editVisual.motif === motif} onClick={()=>setEditVisual(current=>current ? { ...current, motif } : current)}><span aria-hidden="true">{{pine:"🌲",boat:"⛵",bridge:"🌉",pavilion:"⛩️",pagoda:"🛕",village:"🏘️",lighthouse:"🗼",snowpeak:"🏔️"}[motif]}</span>{{pine:"悬崖奇松",boat:"烟波孤舟",bridge:"江南石桥",pavilion:"临崖古亭",pagoda:"远山古塔",village:"黛瓦村落",lighthouse:"海岸灯塔",snowpeak:"远方雪顶"}[motif]}</button>)}</div></fieldset>
          <fieldset><legend>04 · 天象与气韵</legend><div className="studio-chips">{landscapeCelestials.map(celestial => <button key={celestial} type="button" aria-pressed={editVisual.celestial === celestial} onClick={()=>setEditVisual(current=>current ? { ...current, celestial } : current)}>{celestial === "sun" ? "初日" : celestial === "moon" ? "弦月" : "云海"}</button>)}</div></fieldset>
        </div>

          <div className="studio-sliders"><label>山势起伏 <output>{editVisual.ridge}%</output><input aria-label="山势起伏" type="range" min="0" max="100" value={editVisual.ridge} onChange={event=>setEditVisual(current=>current ? { ...current, ridge:Number(event.target.value) } : current)}/></label><label>日月方位 <span>东 ←→ 西</span><input aria-label="日月方位" type="range" min="100" max="1500" value={editVisual.sunX} onChange={event=>setEditVisual(current=>current ? { ...current, sunX:Number(event.target.value) } : current)}/></label></div>
          <fieldset><legend>水纹与留白</legend><div className="studio-chips">{landscapeTextures.map(texture => <button key={texture} type="button" aria-pressed={editVisual.texture === texture} onClick={()=>setEditVisual(current=>current ? { ...current, texture } : current)}>{{water:"水波倒影",cloud:"云海流岚",dunes:"沙脊纹理"}[texture]}</button>)}</div></fieldset>
        <div className="studio-candidate-head"><div><strong>实景候选</strong><span>多源开源风光 · 精选图库 / Openverse / Commons</span></div><button type="button" disabled={candidateBusy} onClick={()=>void loadCandidates(editing, true)}><RefreshCw size={12} className={candidateBusy ? "is-spinning" : ""}/>{candidateBusy ? "寻找中" : "换一批"}</button></div>
        <div className="studio-candidates">{candidates.map(candidate => <button key={candidate.src} type="button" className={selectedCandidate?.src === candidate.src ? "is-selected" : ""} aria-label={`选择候选图：${candidate.alt ?? editing.name}`} aria-pressed={selectedCandidate?.src === candidate.src} onClick={()=>{ setSelectedCandidate(candidate); setEditPhoto(""); setEditPhotoName(""); }}><img src={candidate.thumb ?? candidate.src} alt={candidate.alt ?? `${editing.name} 候选实景`} />{selectedCandidate?.src === candidate.src && <Check size={15}/>}<span>{candidate.author}</span></button>)}{!candidates.length && <p>{candidateBusy ? "正在寻找合适的实景…" : "暂无可用的实景候选，可保留当前照片或上传本地照片。"}</p>}</div>
        <div className="studio-editor-actions">
          <label className="studio-upload studio-upload-compact"><ImagePlus size={16}/><span>{editPhotoName || "上传本地照片"}<small>JPEG / PNG / WebP · 5 MB 以内</small></span><input aria-label="上传调校照片" type="file" accept="image/jpeg,image/png,image/webp" disabled={editorBusy} onChange={e=>void selectEditorPhoto(e.target.files?.[0])}/></label>
          <button type="button" className="studio-text-button" disabled={editorBusy || !!repairing} onClick={()=>void repair(editing)}><RefreshCw size={12} className={repairing === editing.id ? "is-spinning" : ""}/>{repairing === editing.id ? "重新生成中…" : "重新生成实景与风物志"}</button>
          <button type="button" className="studio-primary" disabled={editorBusy || !!repairing} onClick={()=>void saveEditor()}>{editorBusy ? "保存中…" : "保存画面"}</button>
        </div>
        </fieldset>
      </section>}
      <details className="studio-collection" open={!result && !editing}><summary>翻阅山河画廊 <span>{places.length} 幅</span></summary>{viewbar}{albums}</details></div>
      </div>
      </div>
    </dialog>}
  </>;
}

export function SettingsGallery() {
  const [places, setPlaces] = useState<readonly GalleryDestination[]>(destinationGallery);
  const refresh = () => { void fetch("/api/gallery").then(r=>r.ok ? r.json() : null).then((data: GalleryPayload | null)=>{ if(data?.places) setPlaces(mergeGallery(data.places, data.overrides)); }).catch(()=>{}); };
  useEffect(()=>{ refresh(); window.addEventListener(GALLERY_EVENT, refresh); return ()=>window.removeEventListener(GALLERY_EVENT, refresh); }, []);
  return <div className="settings-gallery"><GalleryStudio places={places} embedded/></div>;
}
