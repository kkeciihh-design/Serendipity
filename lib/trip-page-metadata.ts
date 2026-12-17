import type { Metadata } from "next";
import { requirePageAppAccess } from "./page-access";
import { getTrip } from "./trips";
import { getTripRequestRecord } from "./trip-request-service";
import { tripDisplayTitle } from "./trip-title";

export async function tripPageMetadata(id: string, page: string): Promise<Metadata> {
  await requirePageAppAccess();
  const trip = await getTrip(id);
  if (!trip) return { title: { absolute: [page, "迹遇 · TraceMe"].filter(Boolean).join(" · ") } };
  const request = await getTripRequestRecord(id);
  const title = tripDisplayTitle({ title: trip.title, originalRequest: request.originalRequest,
    snapshot: request.confirmedRequest ?? request.extractedRequest });
  return { title: { absolute: [page, title, "迹遇 · TraceMe"].filter(Boolean).join(" · ") } };
}
