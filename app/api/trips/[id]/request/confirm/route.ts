import { timedRuntimeStep, updateOperation } from "@/lib/ai-diagnostics";
import { planningRoute } from "@/lib/planning-route";
import { RestoreGuardError } from "@/lib/business-guard";
import { NextResponse } from "next/server";
import { appWriteAccessError } from "@/lib/access";
import {
  TripRequestConflictError,
  TripRequestValidationError,
  confirmRequest,
} from "@/lib/trip-request-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = {
  params: Promise<{ id: string }>;
};

function confirmErrorResponse(error: unknown) {
  if (error instanceof TripRequestValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof TripRequestConflictError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }

  console.error("Trip request confirmation failed", {
    name: error instanceof Error ? error.name : typeof error,
  });
  return NextResponse.json(
    { error: "需求确认失败，请稍后重试。" },
    { status: 500 },
  );
}

export const POST = planningRoute("request.confirm", async function POST(request: Request, context: RouteContext) {
  const accessError = appWriteAccessError(request);
  if (accessError) return accessError;

  try {
    const { id } = await context.params;
    const body = await request.json();
    updateOperation({ requestRevision: body?.expectedRequestRevision });
    const tripRequest = await timedRuntimeStep("request.confirm.save", () => confirmRequest(id, body), saved => ({ requestRevision: saved.requestRevision }));
    return NextResponse.json({ request: tripRequest });
  } catch (error) {
    if (error instanceof RestoreGuardError) throw error;
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        { error: "请求格式不正确，请重新确认。" },
        { status: 400 },
      );
    }
    return confirmErrorResponse(error);
  }
});
