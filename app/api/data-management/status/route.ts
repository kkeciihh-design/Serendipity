import { hasAppAccess, unauthorizedResponse } from "@/lib/access";
import { getInstanceStatus } from "@/lib/instance-status";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  if (!hasAppAccess(request)) return unauthorizedResponse();
  return Response.json(await getInstanceStatus(), { headers: { "Cache-Control": "no-store" } });
}
