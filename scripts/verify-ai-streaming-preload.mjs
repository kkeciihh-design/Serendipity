// Opt-in measurement for the isolated live verification server only.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { assertTestDataPath } from "./test-data-safety.mjs";

const directory = process.env.SERENDIPITY_STREAM_VERIFICATION_DIR;
if (directory) {
  const root = assertTestDataPath(directory);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function measuredFetch(input, init) {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.pathname.endsWith("/responses") || init?.method !== "POST") return originalFetch(input, init);
    const startedAt = Date.now();
    const id = randomUUID();
    const metrics = { id, startedAt: new Date(startedAt).toISOString(), ttfbMs: null, firstTextMs: null,
      headersMs: null, elapsedMs: null, rawBytes: 0, completed: false, streamed: false, upstreamStatus: null, requestId: null };
    const metricsFile = path.join(root, `transport-${id}.json`);
    let rawFile;
    let closed = false;
    const finish = () => {
      if (closed) return;
      closed = true;
      if (rawFile !== undefined) fs.closeSync(rawFile);
      metrics.elapsedMs = Date.now() - startedAt;
      fs.writeFileSync(metricsFile, JSON.stringify(metrics, null, 2));
    };
    try {
      const response = await originalFetch(input, init);
      metrics.headersMs = Date.now() - startedAt;
      metrics.upstreamStatus = response.status;
      metrics.requestId = response.headers.get("x-request-id") ?? response.headers.get("request-id");
      metrics.streamed = /text\/event-stream/i.test(response.headers.get("content-type") ?? "");
      if (!response.body) { finish(); return response; }
      if (metrics.streamed) rawFile = fs.openSync(path.join(root, `transport-${id}.sse`), "wx");
      const reader = response.body.getReader();
      const decoder = new globalThis.TextDecoder();
      let buffered = "";
      return new globalThis.Response(new globalThis.ReadableStream({
        async pull(controller) {
          try {
            const { done, value } = await reader.read();
            if (done) { finish(); controller.close(); return; }
            metrics.ttfbMs ??= Date.now() - startedAt;
            metrics.rawBytes += value.byteLength;
            if (rawFile !== undefined) fs.writeSync(rawFile, value);
            buffered += decoder.decode(value, { stream: true });
            const events = buffered.split(/\r?\n\r?\n/);
            buffered = events.pop();
            for (const event of events) {
              const data = event.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trimStart()).join("\n");
              if (!data || data === "[DONE]") continue;
              try {
                const payload = JSON.parse(data);
                if (payload.type === "response.output_text.delta" && payload.delta) metrics.firstTextMs ??= Date.now() - startedAt;
                if (payload.type === "response.completed") metrics.completed = true;
              } catch { /* An invalid event is rejected by the application parser. */ }
            }
            controller.enqueue(value);
          } catch (error) { finish(); controller.error(error); }
        },
        cancel(reason) { finish(); return reader.cancel(reason); },
      }), { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) { finish(); throw error; }
  };
}
