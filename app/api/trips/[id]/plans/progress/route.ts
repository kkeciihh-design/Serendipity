import { hasAppAccess, unauthorizedResponse } from "@/lib/access";
import { readPlanningProgress } from "@/lib/planning-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: RouteContext) {
  if (!hasAppAccess(request)) return unauthorizedResponse();
  const { id } = await context.params;
  return Response.json({ progress: readPlanningProgress(id) }, { headers: { "Cache-Control": "no-store" } });
}
