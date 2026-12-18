"use client";

import Image from "next/image";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { Compass, Settings } from "lucide-react";
import { destinationGallery, mergeGallery, type GalleryDestination, type GalleryOverride } from "@/lib/destination-gallery";
import { GALLERY_EVENT } from "@/lib/gallery-events";
import { sampleTrips } from "@/lib/home-samples";
import { SampleTripCard } from "./sample-trip-card";
import { TripDraftForm, type TripDraftFormHandle } from "./trip-draft-form";
import { LandscapeSketch } from "./landscape-sketch";
import { TopoMapCanvas } from "./topo-map-canvas";
import { SavedTripsDrawer } from "./saved-trips-drawer";
import styles from "./home-redesign.module.css";

const GalleryStudio = dynamic(() => import("./gallery-studio").then(module => module.GalleryStudio), { loading: () => <span role="status" className="sr-only">正在打开风景库…</span> });

export type HomeAesthetic = "photo" | "sketch";
const STORAGE_KEY = "serendipity:home-gallery:v1";
type GalleryPreference = { mode: HomeAesthetic; destinationId: string };
type GalleryResponse = { places?: GalleryDestination[]; overrides?: Record<string, GalleryOverride> };
const defaultPreference: GalleryPreference = { mode: "photo", destinationId: "jiuzhaigou" };

function sliceCoordinates(coordinates: string) {
  // Saved fieldnotes can append labels such as “参考” or a season after the pair.
  const pair = coordinates.match(/(\d+(?:\.\d+)?°\s*[NS])\s*[·,，\s]+(\d+(?:\.\d+)?°\s*[EW])/i);
  return pair ? `${pair[1]} ${pair[2]}`.replace(/°\s+/g, "°") : "";
}

export function HomeGallery() {
  // SSR and the first client render must match, even with saved preferences.
  const [preference, setPreference] = useState(defaultPreference);
  const [places, setPlaces] = useState<readonly GalleryDestination[]>(destinationGallery);
  const [studioOpen, setStudioOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [hoveredPlace, setHoveredPlace] = useState<string | null>(null);
  const interacted = useRef(false);
  const formRef = useRef<TripDraftFormHandle>(null);
  const { mode } = preference;
  const destinationIndex = Math.max(0, places.findIndex(place => place.id === preference.destinationId && (mode !== "photo" || place.photoKind !== "atmosphere")));
  const destination = places[destinationIndex];
  const featuredPlaces = [destination, ...places.filter(place => place.id !== destination.id && place.photoKind !== "atmosphere")].slice(0, 4);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    let selected = defaultPreference;
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      const candidate = saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Record<string, unknown> : {};
      selected = {
        mode: candidate.mode === "sketch" ? "sketch" : "photo",
        destinationId: typeof candidate.destinationId === "string" ? candidate.destinationId : "jiuzhaigou",
      };
    } catch {
      // Private browsing or invalid local data must never prevent planning.
    }
    let active = true;
    const restore = (data: GalleryResponse | null) => {
      if (!active) return;
      const all = mergeGallery(data?.places ?? [], data?.overrides);
      setPlaces(all);
      if (interacted.current) return;
      const queryMode = query.get("mode");
      const mode = queryMode === "sketch" || queryMode === "photo" ? queryMode : selected.mode;
      const initialId = query.get("gallery") ?? selected.destinationId;
      const index = Math.max(0, all.findIndex(place => place.id === initialId && (mode !== "photo" || place.photoKind !== "atmosphere")));
      const next = { ...selected, mode, destinationId: all[index].id };
      setPreference(next);
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Preference remains available in memory. */ }
    };
    void fetch("/api/gallery").then(response => response.ok ? response.json() : null).then(restore).catch(() => restore(null));
    return () => { active = false; };
  }, []);

  const refreshGallery = () => {
    void fetch("/api/gallery").then(response => response.ok ? response.json() : null)
      .then((data: GalleryResponse | null) => { if (data) setPlaces(mergeGallery(data.places ?? [], data.overrides)); })
      .catch(() => {});
  };
  useEffect(() => {
    window.addEventListener(GALLERY_EVENT, refreshGallery);
    return () => window.removeEventListener(GALLERY_EVENT, refreshGallery);
  }, []);

  const choose = (next: GalleryPreference) => {
    interacted.current = true;
    if (next.mode === "photo" && places.find(place => place.id === next.destinationId)?.photoKind === "atmosphere") {
      next = { ...next, destinationId: defaultPreference.destinationId };
    }
    setPreference(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Memory-only mode is still fully usable. */ }
  };

  return (
    <main className={`editorial-home ${styles.home}`} data-testid="home-gallery" data-aesthetic={mode} data-destination={destination.id}>
      <TopoMapCanvas active={Boolean(hoveredPlace)} destinationId={hoveredPlace ?? destination.id} sliceDestinationIds={featuredPlaces.map(place => place.id)} />
      <section className={styles.stage} aria-labelledby="home-title" data-surface="stage" onPointerLeave={() => setHoveredPlace(null)}>
        <header className={styles.topNav}>
          <Link href="/" className={styles.brand} aria-label="迹遇 TraceMe 首页"><strong>迹遇</strong><span>TraceMe</span></Link>
          <nav className={styles.navActions} aria-label="主导航">
            <SavedTripsDrawer triggerClassName={styles.navSummary} />
            <Link href="/settings" className={styles.navLink} aria-label="偏好设置"><Settings size={14} aria-hidden="true"/>偏好设置</Link>
            <button type="button" data-review="open-studio" aria-haspopup="dialog" className={`${styles.navLink} ${styles.studioButton}`} onClick={() => setStudioOpen(true)}><Compass size={14} aria-hidden="true"/>首页风景</button>
          </nav>
        </header>
        <div className={styles.stageContent}>
          <p className={styles.eyebrow}><i aria-hidden="true"/> TRACE YOUR NEXT JOURNEY</p>
          <h1 id="home-title" className={styles.headline}><span>从一句向往出发，</span><span>显影一趟笃定的旅程。</span></h1>
          <p className={`${styles.lede} home-cover-description`}>山海、街巷与自在的节奏，都可以从一句话开始。</p>
          <TripDraftForm ref={formRef} featuredPrompt={destination.prompt} onSavingChange={setIsSaving}/>
          <div id="featured-samples" className={styles.sampleLinks} aria-label="示范旅程">
            <span className={styles.sampleLinksLead}>或先翻看示范旅程：</span>
            {sampleTrips.map((trip, index) => <span className={styles.sampleLinkItem} key={trip.destination}>
              {index > 0 && <span className={styles.sampleLinkSeparator} aria-hidden="true">·</span>}
              <SampleTripCard trip={trip} mode={mode} onStartPlanning={() => formRef.current?.fillInspiration(trip.planningRequest)} disabled={isSaving}/>
            </span>)}
          </div>
          <div className={styles.sliceLayer} aria-label="灵感风景切片">
            {featuredPlaces.map((place, index) => <article key={place.id} className={styles.slice} onPointerEnter={() => setHoveredPlace(place.id)} onPointerLeave={() => setHoveredPlace(null)}>
              <button type="button" disabled={isSaving} onClick={() => formRef.current?.fillInspiration(place.prompt)} data-destination={place.id} aria-label={`把${place.name}的灵感带入取景框`}>
                {mode === "photo" ? (
                  <div data-testid={index === 0 ? "hero-landscape" : undefined} data-aesthetic={mode} data-destination={place.id}>
                    <Image src={place.photo.src} alt={index === 0 ? place.photo.alt : ""} width={index === 0 ? 1920 : 480} height={index === 0 ? 1100 : 250} sizes={index === 0 ? "100vw" : "(max-width: 1100px) 150px, 246px"} preload={index === 0} unoptimized={place.custom || place.photo.src.startsWith("/api/gallery/")} onError={event => { event.currentTarget.dataset.failed = ""; }}/>
                  </div>
                ) : (
                  <div data-testid={index === 0 ? "hero-landscape" : undefined} data-aesthetic={mode} data-destination={place.id}>
                    <LandscapeSketch scene={place.id} parameters={place.visual} name={place.name} className={styles.sliceSketch}/>
                  </div>
                )}
                <span className={styles.sliceLabel} data-testid="home-slice-caption"><strong>{place.name} · {place.region.split(" · ")[0]}</strong><span>{sliceCoordinates(place.coordinates)}</span></span>
              </button>
            </article>)}
          </div>
        </div>
        {studioOpen && <GalleryStudio places={places} dialogOnly onOpenChange={setStudioOpen} onApply={(place, nextMode) => {
          setPlaces(current => current.some(item => item.id === place.id) ? current : [...current, place]);
          choose({ ...preference, mode: nextMode, destinationId: place.id });
        }}/>}
      </section>
    </main>
  );
}
