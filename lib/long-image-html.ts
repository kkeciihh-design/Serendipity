import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { renderMobileHtml, MOBILE_HTML_CSP, type ExportDocumentLayout } from "./mobile-export";
import { renderGeographicMap } from "./export-map";
export { renderGeographicMap } from "./export-map";
import { exportPrivacy } from "./export-privacy";
import { projectExportDays } from "./export-projection";
import { projectExportMapCapability } from "./export-capability";
import { ExportError, type ExportSnapshot, type MobileExportOptions } from "./export-snapshot";
import type { ImageContentOptions } from "./long-image";
import attractions from "./attraction-assets.json";
import restaurants from "./restaurant-assets.json";

const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const assetImages = [...attractions.images, ...restaurants.images];
let fontCss: Promise<string> | undefined;
async function fonts() {
  // Locally bundled OFL fonts: no OS fallback or remote font race.
  fontCss ??= (async () => {
    const styles = await Promise.all([400, 600].map(async (weight) => {
      const cssFile = path.join(process.cwd(), `node_modules/@fontsource/noto-sans-sc/${weight}.css`);
      const css = await fs.readFile(cssFile, "utf8");
      const urls = [...new Set([...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]))];
      let result = css.replaceAll("font-display: swap", "font-display: block");
      for (const url of urls) {
        const data = await fs.readFile(path.resolve(path.dirname(cssFile), url.replaceAll(/['"]/g, "")));
        result = result.replaceAll(url, `data:font/woff2;base64,${data.toString("base64")}`);
      }
      return result;
    }));
    return styles.join("");
  })().catch(() => { fontCss = undefined; throw new ExportError("中文字体无法加载，请修复本机字体依赖后重试。", 503); });
  return fontCss;
}

export async function renderLongImageHtml(snapshot: ExportSnapshot, options: MobileExportOptions, content: ImageContentOptions, layout: ExportDocumentLayout = {}) {
  const dayVisualsHtml: Record<string, string> = {};
  const { privateIds, text: t } = exportPrivacy(snapshot, options);
  const { days } = projectExportDays(snapshot.plan, options.dates);
  const mapRequested = content.includeMap && options.includeMap !== false;
  // Resolve every selected day before loading font/photo resources. A provider's
  // browser capability does not authorize its use in an offline document.
  const mapCapabilities = projectExportMapCapability(snapshot, options, mapRequested);
  for (const { date, visits } of days) {
    const capability = mapCapabilities.days.find((day) => day.date === date)!;
    const publicVisits = visits.filter(({ event }) => !privateIds.has(event.id));
    let visual = capability.available
      ? renderGeographicMap(snapshot, options, date)
      : `<aside class="map map-unavailable"><h3>当日访问顺序（无地图）</h3><p>${t(capability.message)}</p>${publicVisits.length ? `<ol class="route-visits">${publicVisits.map(({ event, label }) => `<li><strong>${escape(label)}</strong> ${t(event.locationName ?? event.title)}</li>`).join("")}</ol>` : ""}</aside>`;
    if (content.includePhotos) {
      const chosen = new Set<string>();
      for (const { event } of visits.filter(({ event }) => !privateIds.has(event.id))) {
        const image = assetImages.find((a) => a.entryId === (event.attractionSelection?.catalogId ?? event.restaurantSelection?.catalogId) || a.entityName === event.locationName && a.city === snapshot.plan.requestSnapshot.destination?.replace(/市$/, ""));
        if (!image || chosen.has(image.id)) continue;
        chosen.add(image.id);
        if (!image.exportAllowed || !image.displayAllowed) throw new ExportError("所选照片不允许导出，请取消照片选项后重试。");
        if (!/^\/(attractions|restaurants)\/[a-z0-9-]+\.webp$/.test(image.url)) throw new ExportError("图片资源不在许可目录中。");
        try {
          const buffer = await fs.readFile(path.join(process.cwd(), "public", image.url));
          if (buffer.length > 500_000) throw new Error("size");
          const clean = await sharp(buffer, { limitInputPixels: 2_000_000 }).webp().toBuffer();
          visual += `<figure><img alt="${escape(image.entityName)}资料照片" src="data:image/webp;base64,${clean.toString("base64")}"><figcaption class="credit">${escape(image.entityName)} · ${escape(image.author)} · ${escape(image.license)}<br>${escape(image.sourceUrl)}<br>${escape(image.licenseUrl)}<br>${escape(image.modification)} 版面等比缩小；照片按原许可使用。</figcaption></figure>`;
        } catch { throw new ExportError("许可照片加载失败，请重试，或取消照片选项生成文字与地图长图。", 503); }
      }

    }
    dayVisualsHtml[date] = '<div class="visuals">' + visual + "</div>";
  }
  return renderMobileHtml(snapshot, options, {
    includeMap: false, staticDocument: true, kind: "旅行长图", readHint: "请按图片编号顺序阅读。",
    csp: MOBILE_HTML_CSP + "; img-src data:; font-src data:", dayVisualsHtml, ...layout,
    styles: (await fonts()) + (layout.pdfMode ? "" : LONG_CSS) + (layout.styles ?? ""),
  });
}

const LONG_CSS = `
:root{--ff-sans:"Noto Sans SC",sans-serif;--fs-h2:44px;--fs-h3:37px;--fs-title:32px;--fs-body:28px;--fs-small:24px;--fs-label:24px;--fs-caption:22px}
body{width:720px;line-height:1.65}header,main,footer{max-width:none;padding:24px 30px}header{padding-top:36px}main{padding-top:0;padding-bottom:0}.event{padding:18px;margin:12px 0}.event p{margin:6px 0}.credit{line-height:1.55;overflow-wrap:anywhere}figure{margin:20px 0}figure img{display:block;width:100%;max-height:300px;object-fit:contain;background:var(--bg-sunken)}svg{display:block;width:100%}.map{margin:16px 0}.sheet{width:720px;padding:24px 30px;background:var(--bg-canvas);display:flow-root}.sheet>header,.sheet>footer{padding:12px 0}.sheet>section{margin-bottom:24px}.part-label{font-size:var(--fs-caption);color:var(--fg-tertiary);border-bottom:1px solid var(--line-hairline);padding-bottom:12px;margin-bottom:20px}.part-end{font-size:var(--fs-caption);border-top:1px solid var(--line-hairline);margin-top:20px;padding-top:12px}details summary{min-height:0}section{margin-bottom:24px}`;
