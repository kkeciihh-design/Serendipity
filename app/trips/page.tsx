export const metadata = { title: "我的旅行 · Serendipity" };
import Link from "next/link";
import { FilePlus2, Settings } from "lucide-react";
import { requirePageAppAccess } from "@/lib/page-access";
import { listTrips } from "@/lib/trips";
import { readTripSummarySnapshot, tripSummaryDates, tripSummaryDays, tripSummaryTravelers } from "@/lib/trip-summary";
import { resolveDestination } from "@/lib/destination-inference";
import { parsePlanEvents, stopPreview } from "@/lib/stop-preview";
import { tripDisplayTitle } from "@/lib/trip-title";
import { pageCoverPhoto } from "@/lib/cover-destination";
import { listSavedDestinationCovers } from "@/lib/gallery-service";
import { coverPhotoForDestination } from "@/lib/cover-destination";
import { EditorialCover } from "@/app/components/editorial-cover";
import { TripCollection } from "./trip-collection";

export const dynamic = "force-dynamic";

export default async function TripsPage() {
  await requirePageAppAccess();
  const trips = await listTrips();
  const savedCovers = await listSavedDestinationCovers();
  const cards = trips.map((trip) => {
    const confirmed = trip.request?.confirmedRevision === trip.request?.requestRevision && Boolean(trip.request?.confirmedRequest);
    const plan = trip.currentPlanVersion;
    const snapshot = (confirmed ? readTripSummarySnapshot(trip.request?.confirmedRequest) : null)
      ?? readTripSummarySnapshot(plan?.requestSnapshot)
      ?? readTripSummarySnapshot(trip.request?.extractedRequest);
    const originalRequest = trip.request?.originalRequest ?? trip.originalRequest;
    const needsUpdate = Boolean(plan && (!plan.requirementUpToDate || plan.requestRevision !== trip.request?.requestRevision));
    // A stored placeholder must not hide a destination the traveller already named.
    const destination = resolveDestination(snapshot?.destination, originalRequest);
    const title = tripDisplayTitle({ title: trip.title, originalRequest, snapshot, destination });
    return {
      id: trip.id,
      // Pass the resolved destination so the title never degrades to 下一站.
      title,
      // The card's own headline: the destination-led display title when we have
      // one, else the stored title.
      tripTitle: title,
      originalQuote: originalRequest.replace(/\s+/g, " ").trim(),
      destination,
      coverPhoto: coverPhotoForDestination(destination, originalRequest, savedCovers),
      days: tripSummaryDays(snapshot),
      dates: tripSummaryDates(snapshot),
      travelers: tripSummaryTravelers(snapshot, confirmed || !plan ? originalRequest : undefined),
      status: plan ? needsUpdate ? "待重新规划" : "行程已排好" : confirmed ? "待规划" : trip.request?.extractedRequest ? "待补充信息" : "旅行灵感",
      statusTone: plan ? (needsUpdate ? "attention" : "ready") : "draft",
      isReady: Boolean(plan && !needsUpdate),
      versionNumber: plan?.versionNumber ?? null,
      stops: stopPreview(parsePlanEvents(plan?.events)),
    };
  });

  return (
    <main>
      <EditorialCover
        photo={pageCoverPhoto("trips")}
        title="我的旅行"
        // TripCollection renders the page's own focusable `#trips-title` <h1>
        // (trips.spec.ts drives it), so the cover repeats the words without
        // emitting a second top-level heading.
        titleIsNotHeading
        note="行程只存在这台电脑上。"
        nav={
          <>
            <Link className="inline-flex h-(--control-h-sm) items-center gap-1.5 rounded-full border border-stage-line bg-stage-fill px-3 text-small text-stage-fg hover:bg-stage-fill-hover" href="/">
              ← 返回首页
            </Link>
            <span className="hidden lg:inline text-caption text-stage-fg-tertiary">Serendipity · 个人旅行规划工作室</span>
          </>
        }
        actions={
          <>
            <Link className="inline-flex h-(--control-h-sm) items-center gap-1.5 rounded-full border border-stage-line bg-stage-fg px-3 text-small text-stage-bg hover:bg-stage-fg-secondary" href="/#trip-input">
              <FilePlus2 aria-hidden="true" size={14} />新建旅行
            </Link>
            <Link className="inline-flex h-(--control-h-sm) items-center gap-1.5 rounded-full border border-stage-line bg-stage-fill px-3 text-small text-stage-fg hover:bg-stage-fill-hover" href="/settings">
              <Settings aria-hidden="true" size={14} />个人设置
            </Link>
          </>
        }
      />

      <TripCollection trips={cards} />
    </main>
  );
}
