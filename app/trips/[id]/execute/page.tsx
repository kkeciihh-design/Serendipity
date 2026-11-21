import Link from "next/link";
import { tripPageMetadata } from "@/lib/trip-page-metadata";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tripPageMetadata((await params).id, "旅途中"); }
import { notFound } from "next/navigation";
import { requirePageAppAccess } from "@/lib/page-access";
import { getTrip } from "@/lib/trips";
import { getTripRequestRecord } from "@/lib/trip-request-service";
import { tripDisplayTitle } from "@/lib/trip-title";
import { coverPhotoForDestination } from "@/lib/cover-destination";
import { EditorialCover } from "@/app/components/editorial-cover";
import { TripWorkshopNav } from "@/app/components/trip-export-nav";
import { ExecutionPanel } from "@/app/components/execution-panel";

export const dynamic = "force-dynamic";

export default async function ExecutePage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageAppAccess();
  const { id } = await params;
  const trip = await getTrip(id);
  if (!trip) notFound();
  const request = await getTripRequestRecord(id);
  const snapshot = request.confirmedRequest ?? request.extractedRequest;
  const displayTitle = tripDisplayTitle({ title: trip.title, originalRequest: request.originalRequest, snapshot });
  const photo = coverPhotoForDestination(snapshot?.destination, request.originalRequest);

  return (
    <main className="bg-canvas pb-16 max-sm:pb-28">
      <EditorialCover photo={photo} nav={<TripWorkshopNav tripId={id} execution />} kicker={displayTitle} title="旅途中" note="一步一步走，下一站和返程时间都在这里。" />
      <div className="mx-auto max-w-narrow space-y-6 px-(--gutter) py-6 md:py-8">
        {trip.currentPlanVersionId ? <ExecutionPanel tripId={id} /> : <div className="rounded-lg bg-sunken px-4 py-6 text-center"><p className="text-small text-ink-secondary">这趟旅行还没有计划。先回到行程生成计划，再来这里。</p><Link className="app-primary-cta mt-4 inline-flex h-(--control-h-md) items-center justify-center gap-2 px-4 text-label max-md:h-(--touch-min)" href={`/trips/${id}`}>回到行程</Link></div>}
      </div>
    </main>
  );
}
