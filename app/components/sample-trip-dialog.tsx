"use client";

import { memo, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import Image from "next/image";
import { ArrowRight, BedDouble, Check, ChevronRight, Coffee, Luggage, MapPin, Route, TrainFront, Wallet, X } from "lucide-react";
import { samplePhotography } from "@/lib/destination-gallery";
import type { SampleTrip } from "@/lib/home-samples";
import { LandscapeSketch } from "./landscape-sketch";
import styles from "./sample-trip-dialog.module.css";

const sections = ["每日行程", "交通与住宿", "预算与准备"] as const;

const TripIntroduction = memo(function TripIntroduction({ trip, mode, titleId }: {
  trip: SampleTrip;
  mode: "photo" | "sketch";
  titleId: string;
}) {
  const photo = samplePhotography[trip.destination as keyof typeof samplePhotography];

  return <>
    <div className={styles.cover} data-testid="sample-trip-cover" data-aesthetic={mode}>
      <div className={styles.landscape} aria-hidden="true">
        {mode === "photo" && photo ? <Image src={photo.src} alt="" fill sizes="(max-width: 639px) 92px, 220px" className={styles.photo} style={{ objectPosition: photo.position }} /> : <LandscapeSketch name={trip.destination} scene={trip.destinationLatin.toLowerCase()} crop="card" className={styles.sketch} />}
      </div>
      <div className={styles.coverText}>
        <p className={styles.eyebrow}>{trip.duration}</p>
        <h2 id={titleId}>{trip.title}</h2>
        <p className={styles.subtitle}>{trip.style}</p>
      </div>
    </div>

    <dl className={styles.overview}>
      {trip.overview.map((item) => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}
    </dl>
  </>;
});

function moveTabFocus(event: KeyboardEvent<HTMLDivElement>) {
  const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const current = tabs.indexOf(event.target as HTMLButtonElement);
  if (current < 0) return;
  let next: number;
  switch (event.key) {
    case "ArrowRight": case "ArrowDown": next = (current + 1) % tabs.length; break;
    case "ArrowLeft": case "ArrowUp": next = (current - 1 + tabs.length) % tabs.length; break;
    case "Home": next = 0; break;
    case "End": next = tabs.length - 1; break;
    default: return;
  }
  event.preventDefault();
  tabs[next].focus();
  tabs[next].click();
}

function keepFocusInDialog(event: KeyboardEvent<HTMLDialogElement>) {
  if (event.key !== "Tab") return;
  const targets = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), [href], [tabindex="0"]'))
    .filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
  const first = targets[0];
  const last = targets[targets.length - 1];
  if (!first || !last) return;
  if (event.shiftKey && (document.activeElement === first || !event.currentTarget.contains(document.activeElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export function SampleTripDialog({ trip, mode, onClose, onStartPlanning }: {
  trip: SampleTrip;
  mode: "photo" | "sketch";
  onClose: () => void;
  onStartPlanning: () => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const [section, setSection] = useState(0);
  const [dayIndex, setDayIndex] = useState(0);
  const [compact, setCompact] = useState(() => typeof window !== "undefined" && window.matchMedia("(width < 40rem)").matches);

  useEffect(() => {
    const query = window.matchMedia("(width < 40rem)");
    const update = () => setCompact(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    return () => {
      dialog.close();
      opener?.focus({ preventScroll: true });
    };
  }, []);

  function scrollToContent() {
    if (scrollRef.current && contentRef.current) {
      scrollRef.current.scrollTo({ top: contentRef.current.offsetTop - (tabsRef.current?.offsetHeight ?? 0), behavior: "instant" });
    }
  }

  function chooseSection(index: number) {
    tabsRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus({ preventScroll: true });
    setSection(index);
    scrollToContent();
  }

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Native dialog has onCancel and a close button; this handler manages its focus trap.
    <dialog
      ref={dialogRef}
      className={styles.mask}
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-note`}
      data-testid="sample-trip-dialog"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={keepFocusInDialog}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className={styles.dialog}>
      <button type="button" className={styles.close} aria-label="关闭完整规划" onClick={onClose}><X size={20} strokeWidth={1.5} aria-hidden="true" /></button>

      <div ref={scrollRef} className={styles.scrollArea} data-review="sample-scroll">
        <TripIntroduction trip={trip} mode={mode} titleId={`${id}-title`} />

        <div data-review="sample-sections" ref={tabsRef} className={styles.sectionTabs} role="tablist" tabIndex={-1} aria-label="规划内容" onKeyDown={moveTabFocus}>
          {sections.map((label, index) => {
            const Icon = [Route, BedDouble, Wallet][index];
            return <button key={label} type="button" role="tab" id={`${id}-section-${index}`} aria-controls={`${id}-panel-${index}`} aria-selected={section === index} tabIndex={section === index ? 0 : -1} onClick={() => chooseSection(index)}><Icon size={15} strokeWidth={1.5} aria-hidden="true" />{label}</button>;
          })}
        </div>

        <div ref={contentRef} className={styles.content} data-testid="sample-trip-details">
          {/* Keep tab targets mounted, but only build the currently visible content. */}
          <div role="tabpanel" id={`${id}-panel-0`} aria-labelledby={`${id}-section-0`} hidden={section !== 0} tabIndex={0}>
            {section === 0 ? <>
            <div data-review="sample-days" className={styles.dayTabs} role="tablist" tabIndex={-1} aria-label="选择行程日期" onKeyDown={moveTabFocus}>
              {trip.days.map((item, index) => <button key={item.day} type="button" role="tab" id={`${id}-day-${index}`} aria-controls={`${id}-day-panel-${index}`} aria-label={`${item.day} ${item.title}`} aria-selected={dayIndex === index} tabIndex={dayIndex === index ? 0 : -1} onClick={() => setDayIndex(index)}>{item.day}</button>)}
            </div>
            {trip.days.map((item, index) => <div key={item.day} role="tabpanel" id={`${id}-day-panel-${index}`} aria-labelledby={`${id}-day-${index}`} hidden={dayIndex !== index} tabIndex={0}>
              {dayIndex === index ? <>
              <div className={styles.dayIntro}>
                <div><h3>{item.title}</h3></div>
              </div>
              <details className={styles.dayContext} open={!compact}>
                <summary>今天怎么走</summary>
                <p className={styles.route}><MapPin size={15} aria-hidden="true" />{item.route}</p>
                <p className={styles.rhythm}>{item.rhythm}</p>
              </details>
              <ol className={styles.timeline} aria-label={`${trip.destination}${item.day}的安排`}>
                {item.stops.map((stop) => <li key={`${stop.time}-${stop.title}`}>
                  <span className={styles.time}>{stop.time}</span>
                  <div className={styles.stop}><h4>{stop.title}</h4><p>{stop.detail}</p>{stop.transfer ? <details className={styles.transferDetails} open={!compact}><summary><ArrowRight size={12} aria-hidden="true" />怎么过去</summary><p className={styles.transfer}>{stop.transfer}</p></details> : null}</div>
                </li>)}
              </ol>
              <div className={styles.dayNotes}>
                <div><Coffee size={17} strokeWidth={1.5} aria-hidden="true" /><div><h4>吃什么</h4><p>{item.meals}</p></div></div>
                <div><BedDouble size={17} strokeWidth={1.5} aria-hidden="true" /><div><h4>{index === trip.days.length - 1 ? "行李与返程" : "今晚住哪里"}</h4><p>{item.stay}</p></div></div>
              </div>
              </> : null}
            </div>)}
            <div data-review="sample-day-footer" className={styles.dayFooter}>
              <button type="button" onClick={() => { if (dayIndex < trip.days.length - 1) { setDayIndex(dayIndex + 1); scrollToContent(); } else chooseSection(1); }}>{dayIndex < trip.days.length - 1 ? `看${trip.days[dayIndex + 1].day}` : "看看交通与住宿"}<ChevronRight size={15} aria-hidden="true" /></button>
            </div>
            </> : null}
          </div>

          <div role="tabpanel" id={`${id}-panel-1`} aria-labelledby={`${id}-section-1`} hidden={section !== 1} tabIndex={0}>
            {section === 1 ? <>
            
            <div className={styles.logisticsGrid}>
              <section className={styles.infoCard}><TrainFront size={20} strokeWidth={1.4} aria-hidden="true" /><h4>抵达建议</h4><p>{trip.arrival}</p></section>
              <section className={styles.infoCard}><Route size={20} strokeWidth={1.4} aria-hidden="true" /><h4>交通接驳</h4><p>{trip.transport}</p></section>
              <section className={styles.infoCard}><BedDouble size={20} strokeWidth={1.4} aria-hidden="true" /><h4>住宿建议</h4><strong>{trip.stay.area}</strong><p>{trip.stay.reason}</p><p className={styles.secondary}>{trip.stay.tip}</p></section>
              <section className={styles.infoCard}><Luggage className={styles.iconMd} strokeWidth={1.4} aria-hidden="true" /><h4>返程安排</h4><p>{trip.departure}</p></section>
            </div>
            <section className={styles.ticketNote}><h4>出发前确认门票</h4><p>{trip.tickets}</p></section>
            </> : null}
          </div>

          <div role="tabpanel" id={`${id}-panel-2`} aria-labelledby={`${id}-section-2`} hidden={section !== 2} tabIndex={0}>
            {section === 2 ? <>
            <section aria-labelledby={`${id}-budget`}>
              <div className={styles.budgetHeading}><div><h3 id={`${id}-budget`} className={styles.sectionTitle}>预算参考</h3></div><p className={styles.budgetTotal}>{trip.budget.total}<span> / 人</span></p></div>
              <p className={styles.budgetBasis}>{trip.budget.basis}</p>
              <dl className={styles.budgetList}>{trip.budget.items.map((item) => <div key={item.label}><dt>{item.label}<span>{item.note}</span></dt><dd>{item.amount}</dd></div>)}</dl>
            </section>
            <div className={styles.preparationGrid}>
              <section><h3 className={styles.sectionTitle}>行前清单</h3><ul className={styles.packing}>{trip.packing.map((item) => <li key={item}><Check size={14} aria-hidden="true" /><span>{item}</span></li>)}</ul></section>
              <section><h3 className={styles.sectionTitle}>天气与备选</h3><div className={styles.alternatives}>{trip.alternatives.map((item) => <div key={item.title}><h4>{item.title}</h4><p>{item.detail}</p></div>)}</div></section>
            </div>
            </> : null}
          </div>
          <p id={`${id}-note`} className={styles.sampleNote}>时间和花费只是参考，出发前按当季开放时间和车次再调整。</p>
        </div>
      </div>
      <footer className={styles.planningFooter} data-review="sample-planning-footer">
        <p>把这份样本的需求填进首页输入框，改几句就能开始。</p>
        <button type="button" className={`${styles.planButton} ${styles["app-primary-cta"]} app-primary-cta`} onClick={onStartPlanning}>规划类似旅程</button>
      </footer>
      </div>
    </dialog>
  );
}
