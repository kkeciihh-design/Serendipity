import { tripPageMetadata } from "@/lib/trip-page-metadata";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tripPageMetadata((await params).id, "PDF 旅行手册"); }
import { notFound } from "next/navigation";
import { requirePageAppAccess } from "@/lib/page-access";
import { getTrip } from "@/lib/trips";
import { getTripRequestRecord } from "@/lib/trip-request-service";
import { tripDisplayTitle } from "@/lib/trip-title";
import { resolveDestination } from "@/lib/destination-inference";
import { coverPhotoForDestination } from "@/lib/cover-destination";
import { EditorialCover } from "@/app/components/editorial-cover";
import { TripExportNav, TripWorkshopNav } from "@/app/components/trip-export-nav";
import { PdfPanel } from "@/app/components/pdf-panel";

export const dynamic = "force-dynamic";

export default async function PdfPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePageAppAccess();
  const { id } = await params;
  const trip = await getTrip(id);
  if (!trip) notFound();
  const request = await getTripRequestRecord(id);
  const snapshot = request.confirmedRequest ?? request.extractedRequest;
  const destination = resolveDestination(snapshot?.destination, request.originalRequest, "");
  const displayTitle = tripDisplayTitle({ title: trip.title, originalRequest: request.originalRequest, snapshot, destination });
  const photo = coverPhotoForDestination(snapshot?.destination, request.originalRequest);

  return (
    <main className="bg-canvas">
      <EditorialCover photo={photo} nav={<TripWorkshopNav tripId={id} />} kicker={displayTitle} title="PDF 旅行手册" />
      <div className="page-container py-6 sm:py-8">
        <TripExportNav tripId={id} current="pdf" />
        <PdfPanel tripId={id} destination={destination} tripTitle={displayTitle} />
      </div>
    </main>
  );
}
