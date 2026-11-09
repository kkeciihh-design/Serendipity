import { hasAppAccess, unauthorizedResponse } from "@/lib/access";
import { readGalleryCandidatePhoto } from "@/lib/gallery-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ key: string }> }) {
  if (!hasAppAccess(request)) return unauthorizedResponse();
  const { key } = await params;
  const bytes = await readGalleryCandidatePhoto(key);
  if (!bytes) return new Response(null, { status: 404 });
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
}
