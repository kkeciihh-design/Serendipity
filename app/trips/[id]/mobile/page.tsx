import { tripPageMetadata } from "@/lib/trip-page-metadata";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tripPageMetadata((await params).id, "手机一页版"); }
import { notFound } from "next/navigation";
import { requirePageAppAccess } from "@/lib/page-access";
import { getTrip } from "@/lib/trips";
import { getTripRequestRecord } from "@/lib/trip-request-service";
import { tripDisplayTitle } from "@/lib/trip-title";
import { coverPhotoForDestination } from "@/lib/cover-destination";
import { EditorialCover } from "@/app/components/editorial-cover";
import { TripExportNav, TripWorkshopNav } from "@/app/components/trip-export-nav";
import { MobileExportPanel } from "@/app/components/mobile-export-panel";

export const dynamic = "force-dynamic";

export default async function MobilePage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageAppAccess();
  const { id } = await params;
  const trip = await getTrip(id);
  if (!trip) notFound();
  const request = await getTripRequestRecord(id);
  const snapshot = request.confirmedRequest ?? request.extractedRequest;
  const displayTitle = tripDisplayTitle({ title: trip.title, originalRequest: request.originalRequest, snapshot });
  const photo = coverPhotoForDestination(snapshot?.destination, request.originalRequest);

  return (
    <main className="bg-canvas">
      <EditorialCover photo={photo} nav={<TripWorkshopNav tripId={id} />} kicker={displayTitle} title="手机一页版" note="存成一个网页文件，没网也能在手机上按天翻看。" />
      <div className="page-container py-6 sm:py-8">
        <TripExportNav tripId={id} current="mobile" />
        <MobileExportPanel tripId={id} />
      </div>
    </main>
  );
}
