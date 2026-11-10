import { tripPageMetadata } from "@/lib/trip-page-metadata";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tripPageMetadata((await params).id, "旅行执行"); }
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
      <EditorialCover photo={photo} nav={<TripWorkshopNav tripId={id} execution />} title="旅行执行模式" note={<>按每天的安排从容出发，随时核对下一站与返程时间。<span className="mt-1 block text-sm text-stage-fg-secondary">{displayTitle}</span></>} />
      <div className="mx-auto max-w-narrow px-(--gutter) py-6 md:py-8">
        {trip.currentPlanVersionId ? <ExecutionPanel tripId={id} /> : <p className="mt-6 rounded-lg bg-sunken px-4 py-6 text-center text-small text-ink-secondary">还没有旅行计划。返回旅行确认需求并生成计划后即可开始。</p>}
      </div>
    </main>
  );
}
