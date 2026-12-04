import { updateOperation } from "@/lib/ai-diagnostics";
import { planningRoute } from "@/lib/planning-route";
import { RestoreGuardError } from "@/lib/business-guard";
import { NextResponse } from "next/server";
import { appWriteAccessError } from "@/lib/access";
import { withPlanningDeadline } from "@/lib/planning-deadline";
import { extractTripRequest, TripRequestExtractionError } from "@/lib/requirement-extraction";
import {
  TripRequestConflictError,
  TripRequestValidationError,
} from "@/lib/trip-request-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Two 300-second model calls plus validation and persistence (see planning-timeouts).
export const maxDuration = 660;

type RouteContext = {
  params: Promise<{ id: string }>;
};

function extractionErrorResponse(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return NextResponse.json({ error: "需求理解超过总超时预算，请重试。", category: "timeout" }, { status: 504 });
  }
  if (error instanceof Error && error.name === "AbortError") {
    return NextResponse.json({ error: "已取消需求理解。", category: "aborted" }, { status: 499 });
  }
  if (error instanceof TripRequestExtractionError) {
    const status =
      error.category === "configuration"
        ? 400
        : error.category === "invalid_output"
          ? 502
          : 502;
    return NextResponse.json({ error: error.message, category: error.category }, { status });
  }
  if (error instanceof TripRequestValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof TripRequestConflictError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }

  console.error("Trip request extraction failed", {
    name: error instanceof Error ? error.name : typeof error,
  });
  return NextResponse.json(
    { error: "AI 需求理解失败，当前需求没有被覆盖。" },
    { status: 500 },
  );
}

export const POST = planningRoute("request.extract.route", async function POST(request: Request, context: RouteContext) {
  const accessError = appWriteAccessError(request);
  if (accessError) return accessError;

  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      expectedRequestRevision?: unknown;
    };
    const expectedRequestRevision = body.expectedRequestRevision;
    if (
      typeof expectedRequestRevision !== "number" ||
      !Number.isInteger(expectedRequestRevision) ||
      expectedRequestRevision < 1
    ) {
      return NextResponse.json(
        { error: "请提供当前需求修订号。" },
        { status: 400 },
      );
    }

    updateOperation({ requestRevision: expectedRequestRevision });
    const tripRequest = await withPlanningDeadline(request.signal, "request.route", (signal, operationId) =>
      extractTripRequest(id, expectedRequestRevision, { signal, operationId }));
    return NextResponse.json({ request: tripRequest });
  } catch (error) {
    if (error instanceof RestoreGuardError) throw error;
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        { error: "请求格式不正确，请重新理解需求。" },
        { status: 400 },
      );
    }
    return extractionErrorResponse(error);
  }
});
