import { hasAppAccess, unauthorizedResponse } from "@/lib/access";
import { cleanGalleryCandidates, findDestinationCommonsPhotos, findGalleryDestination, unseenGalleryPhotos } from "@/lib/gallery-service";
import { destinationGallery } from "@/lib/destination-gallery";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!hasAppAccess(request)) return unauthorizedResponse();
  const { id } = await params;
  const place = await findGalleryDestination(id);
  if (!place) return Response.json({ error: "画境不存在" }, { status: 404 });
  const query = new URL(request.url).searchParams;
  const refresh = query.get("refresh") === "1";
  const offset = Math.min(10000, Math.max(0, Math.trunc(Number(query.get("offset")) || 0)));
  const queryVariant = Math.max(0, Math.trunc(Number(query.get("queryVariant")) || 0));
  const seenCandidateUrls = query.getAll("seen").slice(-60).map(url => url.slice(0, 1200));
  const curated = destinationGallery.find(item => item.id === id)?.photoCandidates ?? [];
  const commons = [...curated, ...(place.photoCandidates ?? [])].filter(photo => { try { return new URL(photo.source).hostname === "commons.wikimedia.org"; } catch { return false; } });
  const initial = await cleanGalleryCandidates(unseenGalleryPhotos(commons, seenCandidateUrls), request.signal);
  if (!refresh && initial.length) return Response.json({ candidates: initial.slice(0, 4) });
  const candidates = await findDestinationCommonsPhotos(place.name, { signal: request.signal, limit: 4, offset, queryVariant, seenCandidateUrls });
  return Response.json({ candidates: unseenGalleryPhotos([...candidates, ...initial], seenCandidateUrls).slice(0, 4) });
}
