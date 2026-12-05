"use client";
import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import { Check, ImagePlus, LoaderCircle, Plus, RefreshCw, SlidersHorizontal, Sparkles, X } from "lucide-react";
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
  const dialogRef = useRef<HTMLDialogElement>(null), inputRef = useRef<HTMLInputElement>(null), editorRef = useRef<HTMLElement>(null), resultRef = useRef<HTMLHeadingElement>(null), controller = useRef<AbortController | null>(null), photoRead = useRef(0), editorPhotoRead = useRef(0), candidateRead = useRef(0), candidateOffset = useRef(0), queryVariant = useRef(0), seenCandidateUrls = useRef(new Set<string>());
  useEffect(() => { if (!open) return; const dialog = dialogRef.current; const opener = document.activeElement as HTMLElement; dialog?.showModal(); if (matchMedia("(width >= 48rem)").matches) inputRef.current?.focus(); return () => { dialog?.close(); opener?.focus(); }; }, [open]);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => () => { controller.current?.abort(); mutation.current?.abort(); }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => { if (open && editing) { editorRef.current?.scrollIntoView({ block: "start" }); editorRef.current?.focus({ preventScroll: true }); } }, [open, editing]);
  useEffect(() => { if (open && result) resultRef.current!.focus(); }, [open, result]);
  const show = (value: boolean) => { savedRead.current++; setCheckingSaved(false); setSavedCheck(null); if (value) { setResult(null); setEditing(null); setError(""); setNotice(""); } else { candidateRead.current++; editorPhotoRead.current++; setEditing(null); setCandidates([]); } setOpen(value); onOpenChange?.(value); };
  const requestClose = () => { if (editorBusy || repairing) return; controller.current?.abort(); setBusy(false); show(false); };
  async function selectPhoto(file?: File) {
    const version = ++photoRead.current; setError(""); setPhoto(undefined); setPhotoName("");
    if (!file) return;
    if (file.size > 5_000_000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setError("这张照片用不了，换一张 5 MB 以内的 JPEG、PNG 或 WebP。"); return; }
    try { const data = await readPhotoFile(file); if (version === photoRead.current) { setPhoto(data); setPhotoName(file.name); } }
    catch { setError("没能读取这张照片，换一张试试。"); }
  }
  async function selectEditorPhoto(file?: File) {
    const version = ++editorPhotoRead.current;
    setEditorError(""); setEditPhoto(""); setEditPhotoName(""); setSelectedCandidate(null);
    if (!file) return;
    if (file.size > 5_000_000 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) { setEditorError("这张照片用不了，换一张 5 MB 以内的 JPEG、PNG 或 WebP。"); return; }
    try { const data = await readPhotoFile(file); if (version === editorPhotoRead.current) { setEditPhoto(data); setEditPhotoName(file.name); } }
    catch { setEditorError("没能读取这张照片，换一张试试。"); }
  }
  async function generate(event: React.SubmitEvent) {
    event.preventDefault(); if (busy || !name.trim()) return;
    setBusy(true); setError(""); setResult(null); const abort = new AbortController(); controller.current = abort;
    try {
      const response = await fetch("/api/gallery", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, preference, photo }), signal: abort.signal });
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "没能保存这处风景，填的内容还在，再试一次。");
      setResult(data.place); onApply?.(data.place, availableMode(data.place, view)); window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { if (!abort.signal.aborted) setError(error instanceof Error ? error.message : "没能生成这处风景，填的内容还在，再试一次。"); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  async function remove(place: GalleryDestination) {
    if (removing) return; setRemoving(place.id); setError("");
    try { const response = await fetch(`/api/gallery/${place.id}`, { method: "DELETE", headers: { "Content-Type": "application/json" } }); if (!response.ok) throw new Error("没能移除这处风景，它还在风景库里，稍后再试。"); if (result?.id === place.id) setResult(null); if (editing?.id === place.id) setEditing(null); window.dispatchEvent(new Event(GALLERY_EVENT)); }
    catch (error) { setError(error instanceof Error ? error.message : "没能移除这处风景，它还在风景库里，稍后再试。"); } finally { setRemoving(""); }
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
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "没能找到实景照片，当前照片没有变。稍后再试，或上传一张。");
      if (version === candidateRead.current) {
        if (refresh && !data.candidates?.length) setEditorError("暂时没有新的实景照片了，这几张还在。也可以上传自己的照片。");
        else { const fresh = (data.candidates ?? []).slice(0, 4) as GalleryPhoto[]; setCandidates(fresh); fresh.forEach(photo => { seenCandidateUrls.current.add(photo.src); seenCandidateUrls.current.add(photo.source); if (photo.thumb) seenCandidateUrls.current.add(photo.thumb); }); }
      }
    } catch (error) { if (version === candidateRead.current) setEditorError(error instanceof Error ? error.message : "没能找到实景照片，当前照片没有变。稍后再试，或上传一张。"); }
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
      if (!response.ok) throw new Error(data.error ?? "没能保存修改，草稿还在，再试一次。");
      return data;
    } catch (error) {
      if (signal.aborted) throw new Error("已停止等待，不确定有没有存上。草稿还在，先看看已保存的内容再决定。", { cause: error });
      throw error;
    } finally { if (mutation.current === abort) mutation.current = null; }
  }
  async function checkSaved() {
    if (!editing || checkingSaved) return;
    const version = ++savedRead.current;
    setCheckingSaved(true);
    try {
      const response = await fetch("/api/gallery", { cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("暂时看不到已保存的内容，草稿还在，稍后再试。");
      const data = await response.json() as GalleryPayload;
      if (version !== savedRead.current) return;
      const place = mergeGallery(data.places ?? [], data.overrides).find(place => place.id === editing.id);
      if (!place) throw new Error("没有找到已保存的内容，草稿还在。");
      setSavedCheck({ place, time: new Date().toLocaleTimeString("zh-CN", { hour12: false }) });
      window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { if (version === savedRead.current) setEditorError(error instanceof Error ? error.message : "没能打开已保存的内容，草稿还在，稍后再试。"); }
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
      setEditing(null); setNotice(`已保存「${editing.name}」`); window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { setEditorError(error instanceof Error ? error.message : "没能保存修改，草稿还在，再试一次。"); }
    finally { setEditorBusy(false); }
  }
  async function repair(place: GalleryDestination) {
    if (repairing || mutation.current) return; setRepairing(place.id); setEditorError(""); setError("");
    try {
      const data = await writeGallery(`/api/gallery/${encodeURIComponent(place.id)}/refresh`, { method: "POST", headers: { "Content-Type":"application/json" }, body:"{}" });
      if (editing?.id === place.id) openEditor(data.place);
      if (result?.id === place.id) setResult(data.place);
      setNotice(data.place.generationNotice || `已重新生成「${place.name}」`); window.dispatchEvent(new Event(GALLERY_EVENT));
    } catch (error) { const message = error instanceof Error ? error.message : "没能重新生成，原来的风景没有变，稍后再试。"; setEditorError(message); setError(message); }
    finally { setRepairing(""); }
  }
  const albums = <div className="gallery-albums">{places.map(place => <article key={place.id} className="gallery-album" data-place={place.name}>
    <button type="button" className={`gallery-thumbnail gallery-thumbnail-${view}`} aria-label={embedded ? `设为首页风景并回到首页：${place.name}` : `设为首页风景：${place.name}`} onClick={() => apply(place)}>
      {view === "photo" && <Image src={place.photo.src} alt={place.photo.alt} fill unoptimized sizes="220px" />}
      {view === "sketch" && <LandscapeSketch scene={place.id} parameters={place.visual} name={place.name} fit="meet" />}
      <span>{place.name}</span>
    </button>
    <div><span>{place.custom ? "我添加的" : place.region}{isStale(place) && <em className="gallery-stale">建议重新生成</em>}</span><span className="gallery-album-actions">
      <button type="button" className="gallery-tune" aria-label={`编辑风景：${place.name}`} onClick={() => openEditor(place)}><SlidersHorizontal />编辑</button>
      {place.custom && <button type="button" disabled={!!removing} aria-label={`移除风景：${place.name}`} onClick={() => void remove(place)}><X/>{removing === place.id ? "正在移除…" : "移除"}</button>}
    </span></div>
  </article>)}</div>;
  const viewbar = <div className="studio-gallery-toolbar"><div className="studio-view-switch" role="group" aria-label="风景样式">
    {(["photo", "sketch"] as const).map(item => <button key={item} type="button" aria-pressed={view === item} onClick={() => setView(item)}>{item === "photo" ? "实景" : "素描"}</button>)}
  </div><span>{embedded ? "点一张，换上它并回到首页。" : "点一张，设为首页风景。"}</span></div>;
  return <>
    {embedded ? <section id="gallery-collection" className="dashboard-card"><div className="gallery-section-heading"><div><p>共 {places.length} 处，每处都有实景和素描。</p></div><button className="app-primary-cta" onClick={() => show(true)}><Plus/>新建风景</button></div>{notice && <p className="gallery-notice" role="status">{notice}</p>}{error && <p className="studio-error" role="alert">{error}</p>}{viewbar}{albums}</section> : null}
    {/* Native dialog handles Escape through onCancel; backdrop click is optional. */}
    {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
    {open && <dialog data-review="studio-dialog" ref={dialogRef} className="gallery-studio-mask fixed inset-0 z-50 m-0 h-dvh max-h-none w-full max-w-none overflow-hidden bg-transparent p-0" aria-labelledby={editing ? "gallery-editor-title" : "gallery-studio-title"} onCancel={event => { event.preventDefault(); requestClose(); }}
      onClick={event => { if (event.target === event.currentTarget) requestClose(); }}>
      <div className="gallery-studio">
      <header className="studio-header" data-surface="stage"><div><h2 id={editing ? "gallery-editor-title" : "gallery-studio-title"}>{editing ? `编辑「${editing.name.trim()}」` : "新建一处风景"}</h2>{!result && !editing && <p>写下地名，配好介绍、实景和素描。</p>}</div><button type="button" onClick={requestClose} disabled={editorBusy || !!repairing} aria-label="关闭"><X/></button></header>
      <div className="studio-scroll">
      <div className="studio-body">{!result && !editing && <form onSubmit={generate} aria-busy={busy}>
        <div><label className="studio-label" htmlFor="landscape-name">地点名称</label><input ref={inputRef} id="landscape-name" required maxLength={60} placeholder="例如：长白山天池、苏州拙政园" value={name} disabled={busy} onChange={e=>setName(e.target.value)}/></div>
        <div><label className="studio-label" htmlFor="landscape-preference">偏好<span>可选</span></label><input id="landscape-preference" maxLength={240} placeholder="清晨薄雾、秋日暖阳，或你喜欢的颜色" value={preference} disabled={busy} onChange={e=>setPreference(e.target.value)}/></div>
        <label className="studio-upload"><ImagePlus/><span>{photoName || "上传自己的照片"}<small>可选，JPEG、PNG 或 WebP，5 MB 以内</small></span><input aria-label="上传照片" type="file" accept="image/jpeg,image/png,image/webp" disabled={busy} onChange={e=>void selectPhoto(e.target.files?.[0])}/></label>
        {photo && <button type="button" className="studio-text-button" disabled={busy} onClick={()=>{ photoRead.current++; setPhoto(undefined); setPhotoName(""); }}>移除所选照片</button>}
        <button className="studio-generate app-primary-cta" type="submit" disabled={busy}>{busy ? <LoaderCircle className="animate-spin"/> : <Sparkles/>}{busy ? "正在生成介绍并准备图片…" : "生成这处风景"}</button>
      </form>}
      {error && <p role="alert" className="studio-error">{error}</p>}{notice && <p className="gallery-notice" role="status">{notice}</p>}{result && <section className="studio-result"><p className="studio-eyebrow">已加入风景库</p>{result.photoKind === "atmosphere" && <p>没找到实拍照片，这张是示意图。</p>}{result.generationNotice && <p className="studio-footnote">{result.generationNotice}</p>}<h3 ref={resultRef} tabIndex={-1}>{result.name}<span>{result.region} · {result.season}</span></h3><p>{result.note}</p><div className="studio-preview-pair"><figure><div><Image src={result.photo.src} alt={result.photo.alt} fill unoptimized sizes="340px" /></div><figcaption>{result.photoKind === "atmosphere" ? "示意图" : "实景"}</figcaption></figure><figure><div><LandscapeSketch scene={result.id} parameters={result.visual} name={result.name}/></div><figcaption>素描</figcaption></figure></div><div className="studio-result-actions"><button className="studio-primary app-primary-cta" type="button" onClick={() => apply(result)}>回首页看看</button>{!editing && <button className="studio-text-button" type="button" onClick={()=>openEditor(result)}><SlidersHorizontal/>编辑这处风景</button>}</div></section>}
      {editing && editVisual && <section ref={editorRef} tabIndex={-1} className="studio-editor" aria-label={`编辑风景：${editing.name}`}>
        <button type="button" className="studio-text-button" aria-label="返回风景库" disabled={editorBusy || !!repairing} onClick={()=>{ candidateRead.current++; editorPhotoRead.current++; setEditing(null); }}>返回风景库</button><p className="studio-footnote">改完保存后才会生效。</p>
        {editorError && <p role="alert" className="studio-error">{editorError}</p>}
        {editorError && <button type="button" className="studio-text-button" disabled={checkingSaved || editorBusy || !!repairing} onClick={() => void checkSaved()}>{checkingSaved ? "正在读取…" : "看看已保存的内容"}</button>}
        {savedCheck && <details open className="studio-saved-check"><summary>{savedCheck.time} 读到的已保存内容</summary><p role="status">这是已保存的样子，草稿没有变。刚停止等待的话，稍后再看一次。</p><div className="studio-preview-pair"><figure><div><Image src={savedCheck.place.photo.src} alt={savedCheck.place.photo.alt} fill unoptimized sizes="340px" /></div><figcaption>实景</figcaption></figure><figure><div><LandscapeSketch scene={savedCheck.place.id} parameters={savedCheck.place.visual} name={savedCheck.place.name}/></div><figcaption>素描</figcaption></figure></div></details>}
        {(editorBusy || repairing) && <p role="status" className="studio-footnote">正在保存…<button type="button" className="studio-text-button" onClick={() => mutation.current?.abort()}>停止等待</button></p>}
        <fieldset className="studio-editable" disabled={editorBusy || !!repairing}>
        <div className="studio-editor-preview">
          <figure><div>{(editPhoto || selectedCandidate || editing.photo) ? <Image fill unoptimized sizes="340px" src={editPhoto || selectedCandidate?.thumb || selectedCandidate?.src || editing.photo.src} alt={selectedCandidate?.alt ?? editing.photo.alt} /> : null}</div><figcaption>{editPhoto ? `你上传的照片：${editPhotoName}` : selectedCandidate ? "新选的实景" : "当前实景"}</figcaption></figure>
          <figure><div><LandscapeSketch scene={editing.id} parameters={editVisual} name={editing.name}/></div><figcaption>素描</figcaption></figure>
        </div>
        <div className="studio-editor-fields">
        <button className="studio-randomize" type="button" onClick={()=>setEditVisual(current=>current ? { ...current, seed: crypto.getRandomValues(new Uint32Array(1))[0], ridge: Math.round(Math.random()*100), sunX: 100+Math.round(Math.random()*1400) } : current)}>随机换个构图</button>
          <fieldset><legend>地貌</legend><div className="studio-chips">{landscapeScenes.map(scene => <button key={scene} type="button" aria-pressed={(editVisual.scene ?? editing.visual?.scene) === scene} onClick={()=>setEditVisual(current=>current ? { ...current, scene: scene as LandscapeScene } : current)}>{landscapeSceneLabels[scene]}</button>)}</div></fieldset>
          <fieldset><legend>配色</legend><div className="studio-chips">{landscapePaletteIds.map(palette => <button key={palette} type="button" aria-pressed={editVisual.palette === palette} onClick={()=>setEditVisual(current=>current ? { ...current, palette: palette as LandscapePaletteId } : current)}><i style={{background: landscapePalettes[palette].wash}} />{landscapePaletteLabels[palette]}</button>)}</div></fieldset>
          <fieldset><legend>点缀</legend><div className="studio-chips">{landscapeMotifs.map(motif => <button key={motif} type="button" aria-pressed={editVisual.motif === motif} onClick={()=>setEditVisual(current=>current ? { ...current, motif } : current)}>{{pine:"松树",boat:"小船",bridge:"石桥",pavilion:"亭子",pagoda:"古塔",village:"村落",lighthouse:"灯塔",snowpeak:"雪山"}[motif]}</button>)}</div></fieldset>
          <fieldset><legend>天空</legend><div className="studio-chips">{landscapeCelestials.map(celestial => <button key={celestial} type="button" aria-pressed={editVisual.celestial === celestial} onClick={()=>setEditVisual(current=>current ? { ...current, celestial } : current)}>{celestial === "sun" ? "太阳" : celestial === "moon" ? "月亮" : "云"}</button>)}</div></fieldset>

          <div className="studio-sliders"><label>山势高低 <output>{editVisual.ridge}%</output><input aria-label="山势高低" type="range" min="0" max="100" value={editVisual.ridge} onChange={event=>setEditVisual(current=>current ? { ...current, ridge:Number(event.target.value) } : current)}/></label><label>日月位置 <span>靠左 ←→ 靠右</span><input aria-label="日月位置" type="range" min="100" max="1500" value={editVisual.sunX} onChange={event=>setEditVisual(current=>current ? { ...current, sunX:Number(event.target.value) } : current)}/></label></div>
          <fieldset><legend>地面纹理</legend><div className="studio-chips">{landscapeTextures.map(texture => <button key={texture} type="button" aria-pressed={editVisual.texture === texture} onClick={()=>setEditVisual(current=>current ? { ...current, texture } : current)}>{{water:"水波",cloud:"雾气",dunes:"沙丘"}[texture]}</button>)}</div></fieldset>
        <div className="studio-candidate-head"><div><strong>实景照片</strong><span>来自开源图库，看不中可以换一批。</span></div><button type="button" disabled={candidateBusy} onClick={()=>void loadCandidates(editing, true)}><RefreshCw className={candidateBusy ? "is-spinning" : ""}/>{candidateBusy ? "正在找…" : "换一批"}</button></div>
        <div className="studio-candidates">{candidates.map(candidate => <button key={candidate.src} type="button" className={selectedCandidate?.src === candidate.src ? "is-selected" : ""} aria-label={`选这张照片：${candidate.alt ?? editing.name}`} aria-pressed={selectedCandidate?.src === candidate.src} onClick={()=>{ setSelectedCandidate(candidate); setEditPhoto(""); setEditPhotoName(""); }}><Image fill unoptimized sizes="(max-width: 48rem) 50vw, 180px" src={candidate.thumb ?? candidate.src} alt={candidate.alt ?? `${editing.name}的实景照片`} />{selectedCandidate?.src === candidate.src && <Check/>}<span>{candidate.author}</span></button>)}{!candidates.length && <p>{candidateBusy ? "正在找合适的实景照片…" : "暂时没找到实景照片。可以保留现在这张，或上传一张。"}</p>}</div>
        </div>
        <div className="studio-editor-actions">
          <label className="studio-upload studio-upload-compact"><ImagePlus/><span>{editPhotoName || "上传照片"}<small>JPEG、PNG 或 WebP，5 MB 以内</small></span><input aria-label="上传照片" type="file" accept="image/jpeg,image/png,image/webp" disabled={editorBusy} onChange={e=>void selectEditorPhoto(e.target.files?.[0])}/></label>
          <button type="button" className="studio-text-button" disabled={editorBusy || !!repairing} onClick={()=>void repair(editing)}><RefreshCw className={repairing === editing.id ? "is-spinning" : ""}/>{repairing === editing.id ? "正在重新生成…" : "重新生成照片和介绍"}</button>
          <button type="button" className="studio-primary app-primary-cta" disabled={editorBusy || !!repairing} onClick={()=>void saveEditor()}>{editorBusy ? "正在保存…" : "保存修改"}</button>
        </div>
        </fieldset>
      </section>}
      <details className="studio-collection" open={!result && !editing}><summary>风景库 <span>共 {places.length} 处</span></summary>{viewbar}{albums}</details></div>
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
