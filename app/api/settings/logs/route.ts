import { NextResponse } from "next/server";
import { getPrismaClient } from "@/lib/prisma";
import { hasSettingsSession } from "@/lib/access";
import { readRuntimeLogs, RuntimeLogQueryError } from "@/lib/runtime-log-reader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const prisma = await getPrismaClient();
  if (!hasSettingsSession(request)) return NextResponse.json({ error: "请先验证个人密码。" }, { status: 401, headers });
  try {
    const trips = await prisma.trip.findMany({ select: { id: true, title: true } });
    const titles = new Map(trips.map(trip => [trip.id, trip.title]));
    return NextResponse.json(await readRuntimeLogs(new URL(request.url).searchParams, titles), { headers });
  } catch (error) {
    return NextResponse.json({ error: error instanceof RuntimeLogQueryError ? error.message : "读取运行日志失败，请稍后刷新。" },
      { status: error instanceof RuntimeLogQueryError ? 400 : 503, headers });
  }
}
