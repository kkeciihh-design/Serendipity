import { updateOperation } from "@/lib/ai-diagnostics";
import { planningRoute } from "@/lib/planning-route";
import { RestoreGuardError } from "@/lib/business-guard";
import { NextResponse } from "next/server";
import { appWriteAccessError } from "@/lib/access";
import { withPlanningDeadline } from "@/lib/planning-deadline";
import { tripDates } from "@/lib/plan";
import {
  PlanGenerationError,
  PlanGenerationInProgressError,
  generatePlanVersion,
} from "@/lib/plan-generation";
import {
  PlanConflictError,
  PlanValidationError,
  getPlanGenerationContext,
} from "@/lib/plan-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Product ceiling; the actual deadline below uses the confirmed trip length.
export const maxDuration = 1500;

type RouteContext = {
  params: Promise<{ id: string }>;
};

function generationErrorResponse(error: unknown) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return NextResponse.json({ error: "规划请求超过总超时预算，请重试。", category: "timeout" }, { status: 504 });
  }
  if (error instanceof Error && error.name === "AbortError") {
    return NextResponse.json({ error: "本次规划已取消，结果不会保存。", category: "aborted" }, { status: 499 });
  }
  if (error instanceof PlanGenerationInProgressError) {
    return NextResponse.json({ error: error.message, category: "generation_in_progress" }, { status: 409 });
  }
  if (error instanceof PlanGenerationError) {
    const status =
      error.category === "configuration"
        ? 400
        : error.category === "invalid_output"
          ? 502
          : 502;
    const message = error.category === "invalid_output"
      ? "行程资料已生成，但有少量内容暂时无法校验，尚未保存；请稍后重试。原有行程不会被覆盖。"
      : error.message;
    return NextResponse.json({ error: message, category: error.category }, { status });
  }
  if (error instanceof PlanValidationError) {
    return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof PlanConflictError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }

  console.error("Plan generation failed", {
    name: error instanceof Error ? error.name : typeof error,
  });
  return NextResponse.json(
    { error: "基础行程生成失败，已有计划没有被覆盖。" },
    { status: 500 },
  );
}

export const POST = planningRoute("plan.generate.route", async function POST(request: Request, context: RouteContext) {
  const accessError = appWriteAccessError(request);
  if (accessError) return accessError;

  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      expectedRequestRevision?: unknown;
      expectedPlanVersion?: unknown;
      expectedEditRevision?: unknown;
    };
    if (
      typeof body.expectedRequestRevision !== "number" ||
      !Number.isInteger(body.expectedRequestRevision) ||
      body.expectedRequestRevision < 1
    ) {
      return NextResponse.json(
        { error: "请提供当前需求修订号。" },
        { status: 400 },
      );
    }
    updateOperation({ requestRevision: body.expectedRequestRevision });
    if (
      body.expectedPlanVersion !== null &&
      (typeof body.expectedPlanVersion !== "number" ||
        !Number.isInteger(body.expectedPlanVersion) ||
        body.expectedPlanVersion < 1)
    ) {
      return NextResponse.json(
        { error: "请提供当前计划版本号；首次生成时使用 null。" },
        { status: 400 },
      );
    }

    updateOperation({ targetPlanVersion: (body.expectedPlanVersion ?? 0) + 1 });
    if (body.expectedEditRevision !== undefined && (typeof body.expectedEditRevision !== "number" || !Number.isInteger(body.expectedEditRevision) || body.expectedEditRevision < 0)) return NextResponse.json({ error: "编辑修订号不正确。" }, { status: 400 });
    request.signal.throwIfAborted();
    const capture = await getPlanGenerationContext(id, body.expectedRequestRevision);
    const plan = await withPlanningDeadline(request.signal, "plan.route", (signal, operationId) => generatePlanVersion({
      tripId: id,
      expectedRequestRevision: Number(body.expectedRequestRevision),
      expectedEditRevision: body.expectedEditRevision as number | undefined,
      expectedPlanVersion:
        body.expectedPlanVersion === null
          ? null
          : Number(body.expectedPlanVersion),
      abortSignal: signal,
      operationId,
    }), { days: tripDates(capture.requestSnapshot).length });
    return NextResponse.json({ plan });
  } catch (error) {
    if (error instanceof RestoreGuardError) throw error;
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        { error: "请求格式不正确，请重新生成计划。" },
        { status: 400 },
      );
    }
    return generationErrorResponse(error);
  }
});
