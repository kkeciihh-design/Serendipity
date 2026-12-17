import { tripPageMetadata } from "@/lib/trip-page-metadata";
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) { return tripPageMetadata((await params).id, ""); }
import Link from "next/link";
import { Ellipsis } from "lucide-react";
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
import editorStyles from "@/app/components/trip-editor.module.css";

export const dynamic = "force-dynamic";

type TripDetailPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ planVersion?: string; planningNotice?: string; view?: string; day?: string; event?: string }>;
};

export default async function TripDetailPage({
  params,
  searchParams,
}: TripDetailPageProps) {
  await requirePageAppAccess();

  const { id } = await params;
  const { planVersion, planningNotice, view = "", day = "", event = "" } = await searchParams;
  const initialSearch = new URLSearchParams({ view, day, event }).toString();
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
    <main>
        <TripEditor
          coverPhoto={coverPhoto}
          navigation={
            <nav className="flex flex-wrap items-center justify-between gap-3 border-b border-stage-line pb-3" aria-label="旅行导航">
              <div className="flex min-w-0 items-center gap-4">
                <Link className="relative inline-flex h-(--control-h-sm) shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-stage-line bg-stage-fill px-3 text-small text-stage-fg hover:bg-stage-fill-hover before:absolute before:-inset-1.5" href="/trips">
                  ← 已存旅程
                </Link>
                <span className="hidden truncate text-caption text-stage-fg-tertiary lg:inline">迹遇 · TraceMe</span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
                <Link href="/" className="relative inline-flex h-(--control-h-sm) items-center whitespace-nowrap px-2 text-small text-stage-fg-secondary hover:text-stage-fg before:absolute before:-inset-1.5">返回首页</Link>
                <details className={editorStyles.moreMenu}>
                  <summary aria-label="更多旅行操作"><Ellipsis aria-hidden="true" size={20} /><span className="text-caption">更多</span></summary>
                  <div className={editorStyles.moreOptions}>
                    <TripDeleteButton tripId={trip.id} tripTitle={displayTitle} className={editorStyles.detailDeleteAction} />
                  </div>
                </details>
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
          initialSearch={initialSearch}
          planningNotice={typeof planningNotice === "string" ? planningNotice.slice(0, 120) : null}
        />
    </main>
  );
}
