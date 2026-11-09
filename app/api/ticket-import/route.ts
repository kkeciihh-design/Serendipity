import { businessRoute } from "@/lib/business-route";
import { RestoreGuardError } from "@/lib/business-guard";
import { appWriteAccessError } from "@/lib/access";
import { MAX_TICKET_IMAGE_BYTES, recognizeTicketImage, TicketImageError } from "@/lib/ticket-ocr-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const maxBody = Math.ceil(MAX_TICKET_IMAGE_BYTES * 4 / 3) + 2048;

export const POST = businessRoute(async function POST(request: Request) {
  const accessError = appWriteAccessError(request);
  if (accessError) return accessError;
  try {
    if (Number(request.headers.get("content-length")) > maxBody) throw new TicketImageError("图片超过 10MB。", 413);
    const reader = request.body?.getReader();
    if (!reader) throw new TicketImageError("请选择图片。");
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBody) { await reader.cancel(); throw new TicketImageError("图片超过 10MB。", 413); }
      chunks.push(value);
    }
    const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const prefix = typeof payload.image === "string" ? /^data:image\/(png|jpeg|webp);base64,/.exec(payload.image) : null;
    if (!prefix) {
      throw new TicketImageError("仅支持 PNG、JPEG、WebP 静态图片。");
    }
    const encoded = payload.image.slice(prefix[0].length);
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    // Check decoded size before validating a multi-megabyte string. A greedy
    // base64 regex can exhaust the engine's stack and turn this into a 400.
    if (Math.floor(encoded.length * 3 / 4) - padding > MAX_TICKET_IMAGE_BYTES) throw new TicketImageError("图片超过 10MB。", 413);
    const bytes = Buffer.from(encoded, "base64");
    if (!bytes.length || bytes.toString("base64") !== encoded) throw new TicketImageError("仅支持 PNG、JPEG、WebP 静态图片。");
    const mime = `image/${prefix[1]}`;
    const draft = await recognizeTicketImage(bytes, mime, request.signal);
    return Response.json({ draft }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof RestoreGuardError) throw error;
    return Response.json({ error: error instanceof TicketImageError ? error.message : "图片请求无法读取，请重新选择。" },
      { status: error instanceof TicketImageError ? error.status : 400, headers: { "Cache-Control": "no-store" } });
  }
});
