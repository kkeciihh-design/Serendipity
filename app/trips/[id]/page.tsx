import { tripPageMetadata } from "@/lib/trip-page-metadata";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tripPageMetadata((await params).id, "行程"); }
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePageAppAccess } from "@/lib/page-access";
import { TripEditor } from "@/app/components/trip-editor";
import { getTrip } from "@/lib/trips";
import { getTripRequestRecord } from "@/lib/trip-request-service";
import { getPlanPageVersions } from "@/lib/plan-service";
import { listEvidenceFacts } from "@/lib/evidence-service";
import { tripDisplayTitle } from "@/lib/trip-title";
import { resolveDestination } from "@/lib/destination-inference";
import { coverPhotoForDestination } from "@/lib/cover-destination";
import { listSavedDestinationCovers } from "@/lib/gallery-service";
import { TripDeleteButton } from "../trip-delete-button";
import styles from "../trips.module.css";

export const dynamic = "force-dynamic";

type TripDetailPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ planVersion?: string; planningNotice?: string }>;
};

export default async function TripDetailPage({
  params,
  searchParams,
}: TripDetailPageProps) {
  await requirePageAppAccess();

  const { id } = await params;
  const { planVersion, planningNotice } = await searchParams;
  const trip = await getTrip(id);

  if (!trip) {
    notFound();
  }

  const request = await getTripRequestRecord(trip.id);
  const parsedPlanVersion = planVersion ? Number(planVersion) : null;
  const { plans, planHistory, selectedVersionNumber } = await getPlanPageVersions(trip.id, parsedPlanVersion);
  const plansWithEvidence = await Promise.all(plans.map(async (plan) => ({
    ...plan,
    evidenceFacts: await listEvidenceFacts(trip.id, [plan.id], plan.editRevision),
  })));
  const currentPlan = plans.find((plan) => plan.isCurrent) ?? plans[0];
  const confirmedSnapshot =
    request.confirmedRevision === request.requestRevision
      ? request.confirmedRequest
      : null;
  const summarySnapshot =
    confirmedSnapshot ?? currentPlan?.requestSnapshot ?? request.extractedRequest;
  const displayTitle = tripDisplayTitle({
    title: trip.title,
    originalRequest: request.originalRequest,
    snapshot: summarySnapshot,
    // Keep the detail title in step with the list card.
    destination: resolveDestination(summarySnapshot?.destination, request.originalRequest),
  });
  // Reuse a locally saved, source-bound photo; unknown entities stay neutral.
  const coverPhoto = coverPhotoForDestination(
    summarySnapshot?.destination ?? resolveDestination(null, request.originalRequest, ""),
    request.originalRequest,
    await listSavedDestinationCovers(),
  );

  return (
    // The cover-width contract shared with the editorial cover header: the nav
    // band and the editor header line up on the same 1260px column.
    <main className={`${styles.detailPage} detail-page`}>
      <div className={`${styles.detailContent} detail-content`}>
        <TripEditor
          coverPhoto={coverPhoto}
          navigation={
            <nav className="mb-4 flex flex-nowrap items-center justify-between gap-2 border-b border-white/15 pb-4 sm:gap-4" aria-label="旅行导航">
              <div className="flex min-w-0 items-center gap-4">
                <Link className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-white/12 px-3 py-1 text-xs font-medium text-white transition hover:bg-white/20 sm:px-4 sm:py-1.5 sm:text-sm" href="/trips">
                  ← 返回列表
                </Link>
                <span className="hidden truncate font-serif text-sm tracking-wide text-white/75 sm:inline">Serendipity · 个人旅行规划工作室</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
                <Link href="/" className="inline-flex items-center gap-2 whitespace-nowrap rounded-full bg-white/12 px-2.5 py-1.5 text-xs font-medium text-white backdrop-blur-md transition hover:bg-white/20 sm:px-4 sm:text-sm">返回首页</Link>
                <TripDeleteButton tripId={trip.id} tripTitle={displayTitle} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-white/12 px-2.5 py-1.5 text-xs font-medium text-white backdrop-blur-md transition hover:bg-white/20 sm:px-4 sm:text-sm" />
              </div>
            </nav>
          }
          key={trip.id}
          trip={{
            ...trip,
            createdAt: trip.createdAt.toISOString(),
            updatedAt: trip.updatedAt.toISOString(),
          }}
          request={request}
          plans={plansWithEvidence}
          planHistory={planHistory}
          selectedVersionNumber={selectedVersionNumber}
          planningNotice={typeof planningNotice === "string" ? planningNotice.slice(0, 600) : null}
        />
      </div>
    </main>
  );
}
