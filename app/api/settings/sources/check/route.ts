import { hasSettingsSession, hasValidCsrf, unauthorizedResponse } from "@/lib/access";
import { z } from "zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const targets = {
  osm: "https://tile.openstreetmap.org/0/0/0.png",
  nominatim: "https://nominatim.openstreetmap.org/status.php?format=json",
  osrm: "https://router.project-osrm.org/route/v1/driving/120.15,30.24;120.16,30.25?overview=false",
  weather: "https://api.open-meteo.com/v1/forecast?latitude=30.24&longitude=120.15&current=temperature_2m&forecast_days=1",
  commons: "https://commons.wikimedia.org/w/api.php?action=query&format=json&meta=siteinfo",
};
const inputSchema = z.object({ source: z.enum(["osm", "nominatim", "osrm", "weather", "commons"]) });
export async function POST(request: Request) {
  if (!hasSettingsSession(request) || !hasValidCsrf(request)) return unauthorizedResponse();
  const parsed = inputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "请选择有效服务" }, { status: 400 });
  const start = performance.now();
  try {
    const response = await fetch(targets[parsed.data.source], { signal: AbortSignal.any([request.signal, AbortSignal.timeout(12000)]), cache: "no-store", headers: { "User-Agent": "Serendipity/1.0 (personal travel workbench; connectivity check)" } });
    if (!response.ok) throw new Error("连接暂时不畅，请稍后重试。");
    if (parsed.data.source === "osm") {
      if (!(response.headers.get("content-type") ?? "").startsWith("image/")) throw new Error("地图服务响应异常，请稍后重试。");
      await response.arrayBuffer();
    } else {
      const data = await response.json();
      if ((parsed.data.source === "osrm" && data.code !== "Ok") || (parsed.data.source === "weather" && !data.current) || (parsed.data.source === "commons" && !data.query) || (parsed.data.source === "nominatim" && data.status !== 0)) throw new Error("服务响应异常，请稍后重试。");
    }
    return Response.json({ ok: true, elapsedMs: Math.round(performance.now() - start) }, { headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ ok: false, error: "连接暂时不畅，请稍后重试。", elapsedMs: Math.round(performance.now() - start) }, { status: 503 }); }
}
