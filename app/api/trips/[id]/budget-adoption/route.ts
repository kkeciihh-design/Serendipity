import { z } from "zod";
import { businessRoute } from "@/lib/business-route";
import { RestoreGuardError } from "@/lib/business-guard";
import { appWriteAccessError, hasAppAccess, unauthorizedResponse } from "@/lib/access";
import { BudgetAdoptionError, adoptBudget, previewBudgetAdoption } from "@/lib/budget-adoption-service";
import { PlanConflictError } from "@/lib/plan-service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };
const json = (payload: unknown, status = 200) => Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
function failure(error: unknown) {
  if (error instanceof RestoreGuardError) throw error;
  if (error instanceof BudgetAdoptionError) return json({ error: error.message }, error.status);
  if (error instanceof PlanConflictError) return json({ error: error.message }, 409);
  if (error instanceof z.ZodError || error instanceof SyntaxError) return json({ error: "预算请求格式不正确，请重新读取。" }, 400);
  if (error instanceof Error && error.name === "AbortError") return json({ error: "预算采纳已取消。" }, 499);
  return json({ error: "预算暂时无法保存，请重新检查当前计划。" }, 503);
}
export const GET = businessRoute(async function GET(request: Request, context: Context) {
  if (!hasAppAccess(request)) return unauthorizedResponse();
  try {
    const url = new URL(request.url);
    const version = z.coerce.number().int().min(1).parse(url.searchParams.get("planVersion"));
    const revisionText = url.searchParams.get("editRevision");
    if (revisionText === null) return json({ error: "请刷新页面获取编辑修订。" }, 409);
    const revision = z.coerce.number().int().min(0).parse(revisionText);
    return json(await previewBudgetAdoption((await context.params).id, version, revision));
  } catch (error) { return failure(error); }
});
export const POST = businessRoute(async function POST(request: Request, context: Context) {
  const denied = appWriteAccessError(request); if (denied) return denied;
  try {
    const raw = await request.text();
    if (raw.length > 6000) return json({ error: "预算请求过长。" }, 400);
    return json({ plan: await adoptBudget((await context.params).id, JSON.parse(raw), request.signal) });
  } catch (error) { return failure(error); }
});
