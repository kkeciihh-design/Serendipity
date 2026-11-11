/** Shared cover with a photograph, masthead, heading and optional labels. */
import Image from "next/image";
import type { ReactNode } from "react";
import type { GalleryPhoto } from "@/lib/destination-gallery";

export type EditorialCoverProps = {
  /** The page masthead row (brand + actions). Rendered inside the band. */
  nav?: ReactNode;
  /** The small overline above the title. */
  kicker?: ReactNode;
  /** The page heading. Always real text. Render as <h1> unless the page already
   *  owns the document's h1, in which case it stays visually identical but is
   *  demoted so the page never carries two top-level headings. */
  title: ReactNode;
  /** Set when the page renders its own <h1> elsewhere (e.g. /trips keeps the
   *  focusable `#trips-title` heading its tests drive). The cover then shows the
   *  title as a <p> with the same styling instead of a second <h1>. */
  titleIsNotHeading?: boolean;
  /** One supporting sentence under the title. */
  note?: ReactNode;
  /** An optional quote, shown on at most two lines. */
  quote?: string;
  /** Attribution for `quote`. */
  quoteLabel?: string;
  /** Short label pills along the bottom of the cover. */
  tags?: string[];
  /** Secondary links or buttons in the masthead. */
  actions?: ReactNode;
  /** Overrides the cover photograph. Defaults to the active landscape. */
  photo?: GalleryPhoto;
};

export function EditorialCover({
  nav,
  kicker,
  title,
  titleIsNotHeading = false,
  note,
  quote,
  quoteLabel,
  tags,
  actions,
  photo,
}: EditorialCoverProps) {
  const TitleTag = titleIsNotHeading ? "p" : "h1";
  return (
    <header data-surface="stage" className="editorial-cover">
      {photo ? (
        <Image fill preload sizes="100vw" src={photo.src} alt="" className="object-cover" style={{ objectPosition: photo.position }} />
      ) : null}
      <div className="editorial-cover-scrim" aria-hidden="true" />

      <div className="editorial-cover-inner page-container">
        <div className="editorial-cover-masthead">
          <div className="flex min-w-0 flex-wrap items-center gap-3">{nav}</div>
          {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        </div>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <div className="min-w-0">
            {kicker ? <p className="editorial-cover-kicker">{kicker}</p> : null}
            <TitleTag className="editorial-cover-title">
              {title}
            </TitleTag>
            {note ? <p className="editorial-cover-note">{note}</p> : null}
            {quote ? (
              <p className="editorial-cover-quote" title={quote}>
                {quote}
                {quoteLabel ? <span className="ml-2 text-caption text-stage-fg-tertiary">{quoteLabel}</span> : null}
              </p>
            ) : null}
          </div>

          {tags?.length ? (
            <ul className="flex flex-wrap gap-2">
              {tags.map((tag, index) => (
                <li key={`${index}-${tag}`} className="editorial-cover-chip">
                  {tag}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      </div>
    </header>
  );
}
