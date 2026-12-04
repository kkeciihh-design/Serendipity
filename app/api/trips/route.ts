import { timedRuntimeStep } from "@/lib/ai-diagnostics";
import { planningRoute } from "@/lib/planning-route";
import { businessRoute } from "@/lib/business-route";
import { RestoreGuardError } from "@/lib/business-guard";
import { NextResponse } from "next/server";
import {
  TripValidationError,
  createTrip,
  listTrips,
} from "@/lib/trips";
import { hasAppAccess, unauthorizedResponse, appWriteAccessError } from "@/lib/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function tripErrorResponse(error: unknown, fallbackStatus: number) {
  if (error instanceof TripValidationError) {
    return NextResponse.json(
      { error: error.message },
      { status: 400 },
    );
  }

  console.error("Trip list/create failed", {
    name: error instanceof Error ? error.name : typeof error,
  });

  return NextResponse.json(
    {
      error:
        fallbackStatus === 500
          ? "保存失败：数据库暂时不可写。你输入的内容没有丢，请稍后重试。"
          : "读取旅行列表失败，请稍后重试。",
    },
    { status: fallbackStatus },
  );
}

export const GET = businessRoute(async function GET(request: Request) {
  if (!hasAppAccess(request)) {
    return unauthorizedResponse();
  }

  try {
    const trips = await listTrips();
    return NextResponse.json({ trips });
  } catch (error) {
    if (error instanceof RestoreGuardError) throw error;
    return tripErrorResponse(error, 503);
  }
});

export const POST = planningRoute("trip.create", async function POST(request: Request) {
  const accessError = appWriteAccessError(request);
  if (accessError) return accessError;

  try {
    const body = await request.json();
    const trip = await timedRuntimeStep("trip.create.save", () => createTrip(body), saved => ({ tripId: saved.id, requestRevision: saved.request?.requestRevision }));
    return NextResponse.json({ trip }, { status: 201 });
  } catch (error) {
    if (error instanceof RestoreGuardError) throw error;
    if (error instanceof SyntaxError) {
      return NextResponse.json(
        { error: "请求格式不正确，请重新提交。" },
        { status: 400 },
      );
    }
    return tripErrorResponse(error, 500);
  }
});
