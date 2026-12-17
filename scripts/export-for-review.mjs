import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clearInterval, setInterval } from "node:timers";
import { URL, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright";
import sharp from "sharp";
import { readConfig } from "./desktop-runtime.mjs";
import { SOURCE_LIMIT_BYTES, UPLOAD_SOURCE_LIMIT_BYTES, REVIEW_RESOURCE_LIMITS, assertReviewImage, assertUploadFileLimit, collectSources, createRunDirectory, packReadingBatches, packReviewLogText, packSourceVolumes, planReviewBoard, planReviewSegments, planUploadPackage, selectTrip, shanghaiClock } from "./export-review-core.mjs";

import { review, reviewStep, prepareReviewDecorations, openReviewStudio, openReviewSample, openReviewSavedTrips, openReviewCandidates, observeReviewRuntimeLogs, prepareReviewRuntimeLogs, reviewMobileExportOptions, reviewPreparationAdvisories, reviewRuntimeLogs, visitReviewSample, visitReviewTimeline, selectReviewTab, planReviewViews, portablePageCaptures, checkReviewUI, openReviewRefinementPreview } from "./export-review-ui.mjs";

const root = path.resolve(import.meta.dirname, "..");
const execute = promisify(execFile);
const viewport = { width: 1440, height: 960 };
const columnWidth = 1080;
const columnGap = 24;
const boardBackground = { r: 245, g: 248, b: 247 };
const uploadFolder = "上传给AI（最多10个文件）";
const supplementaryFolder = "补充材料";
const boards = [
  {
    filename: "04-全站总览-1-首页与弹窗全长.jpg",
    keys: ["home-photo", "home-sketch", "saved-trips", "studio-dialog", "sample-dialog"],
    labels: ["首页 · 实景模式全长", "首页 · 素描模式全长", "已存旅程 · 右侧抽屉原态", "灵感造景弹窗 · 完全展开", "精选样本弹窗 · 全部日期与分栏展开"],
  },
  {
    filename: "05-全站总览-2-核心内页全长.jpg",
    keys: ["trips-list", "trip-detail", "trip-execution", "export-mobile", "export-pdf", "export-image", "export-text", "settings", "runtime"],
    labels: ["已存旅程 /trips 全长", "旅行详情 · 全部日期静态展开", "执行模式 /execute", ...portablePageCaptures.map((item) => item.title), "设置 · AI 与偏好", "运行状态 /runtime 全长"],
  },
  {
    filename: "06-全站总览-3-详情子面板全长.jpg",
    keys: ["plan-budget", "attraction-candidates", "restaurant-candidates"],
    labels: ["预算 Tab 全长", "景点详情与来源候选", "餐厅详情与来源候选"],
  },
  {
    filename: "07-全站总览-4-设置各分类.jpg",
    keys: ["settings", "settings-sources", "settings-gallery", "settings-data", "settings-logs"],
    labels: ["AI 与偏好", "地图与联网服务", "首页风景", "备份与密码", "运行日志 · 只读看板"],
  },
  {
    filename: "08-全站总览-5-地图与出行准备.jpg",
    keys: ["plan-map", "plan-checklist", "mobile-export-options", "trip-desktop-viewport", "refinement-desktop-preview"],
    labels: ["地图 Tab 全长", "行前准备 · 天气与清单全长", "手机 HTML · 日期与隐私设置（默认含离线地图）", "旅行详情 · 桌面首屏原态", "1440px 室内待确认 · 本地响应演示（未调用模型）"],
  },
  {
    filename: "09-全站总览-6-手机首屏原态.jpg",
    keys: ["home-mobile", "trip-mobile", "settings-mobile", "sample-mobile", "settings-logs-mobile", "refinement-mobile-preview"],
    labels: ["390px 首页首屏", "390px 旅行详情首屏", "390px 设置首屏", "390px 精选样本弹窗首屏", "390px 运行日志首屏", "390px 室内待确认 · 本地响应演示（未调用模型）"],
  },
];

function optionsFrom(argv) {
  const desktop = process.env.SERENDIPITY_REVIEW_DESKTOP ?? path.join(os.homedir(), "Desktop");
  const options = {
    output: process.env.SERENDIPITY_REVIEW_OUTPUT ?? path.join(desktop, "Serendipity 日常使用", "AAA"),
    config: process.env.SERENDIPITY_REVIEW_CONFIG ?? path.join(os.homedir(), "SerendipityData", "runtime", "launcher.json"),
    url: process.env.SERENDIPITY_SCREENSHOT_URL,
    sourcesOnly: false, noStart: false, checkUI: false, readingLimit: 80_000,
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === "--help") { options.help = true; continue; }
    if (flag === "--check-ui") { options.checkUI = true; continue; }
    if (flag === "--sources-only") { options.sourcesOnly = true; continue; }
    if (flag === "--no-start") { options.noStart = true; continue; }
    const field = { "--output": "output", "--config": "config", "--url": "url", "--reading-limit": "readingLimit" }[flag];
    if (!field || !argv[index + 1] || argv[index + 1].startsWith("--")) throw new Error(`无法识别参数或参数缺少值：${flag}；使用 --help 查看用法。`);
    options[field] = argv[++index];
  }
  if (options.checkUI && options.sourcesOnly) throw new Error("--check-ui 不能与 --sources-only 同时使用。");
  options.output = path.resolve(options.output);
  options.config = path.resolve(options.config);
  options.readingLimit = Number(options.readingLimit);
  if (!Number.isSafeInteger(options.readingLimit) || options.readingLimit < 4096 || options.readingLimit > SOURCE_LIMIT_BYTES) throw new Error("--reading-limit 必须是 4096～300000 的整数字节数。");
  return options;
}

function localURL(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("截图地址必须是本机应用根地址，例如 http://127.0.0.1:3004。");
  return url.origin;
}

async function resolveApplication(options, log) {
  if (options.url) return localURL(options.url);
  const config = readConfig(options.config);
  if ((await realpath(config.projectRoot)).toLowerCase() !== (await realpath(root)).toLowerCase()) throw new Error("桌面入口指向其他项目；请用 --config 指定本项目的入口配置。");
  if (options.noStart) {
    const state = JSON.parse(await readFile(path.join(config.runtimeDirectory, "service.json"), "utf8"));
    return localURL(state.url);
  }
  log("检查桌面应用与最新构建；源码有改动时会自动构建，请稍候……");
  const heartbeat = setInterval(() => log("正在等待应用完成启动或构建……"), 20_000);
  try {
    const { stdout } = await execute(config.nodePath, [path.join(root, "scripts", "desktop-control.mjs"), "start", "--config", options.config], {
      cwd: root, windowsHide: true, encoding: "utf8", timeout: 20 * 60_000, maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(stdout.trim());
    if (!result.ok || result.status !== "ready") throw new Error(result.message ?? "桌面应用未就绪。");
    if (result.warning) throw new Error(`最新构建未成功，已停止导出，避免截图与源码不一致。${result.warning}`);
    return localURL(result.url);
  } catch (error) {
    if (error.stdout) {
      let result;
      try { result = JSON.parse(error.stdout.trim()); } catch { /* Keep the original error when output is not JSON. */ }
      if (result?.message) throw new Error(result.message, { cause: error });
    }
    throw error;
  } finally { clearInterval(heartbeat); }
}

async function readJSON(url) {
  let response;
  try { response = await fetch(url, { headers: { accept: "application/json" }, signal: globalThis.AbortSignal.timeout(30_000), redirect: "error" }); }
  catch (error) { throw new Error(`无法连接本机应用 ${new URL(url).origin}，请检查运行状态后重试。`, { cause: error }); }
  if (!response.ok) throw new Error(`读取 ${new URL(url).pathname} 失败：HTTP ${response.status}。请检查应用运行状态。`);
  return response.json();
}

async function launchBrowser() {
  const options = { headless: true, timeout: 20_000 };
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH) return chromium.launch({ ...options, executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH });
  try { return await chromium.launch({ ...options, channel: "msedge" }); }
  catch (error) {
    if (!/executable|distribution|not found|doesn't exist/i.test(error.message)) throw error;
    return chromium.launch(options);
  }
}

async function settle(page) {
  await page.waitForFunction(() => document.fonts.status === "loaded", null, { timeout: 20_000 });
  await page.locator("[data-review-loading]:visible").first().waitFor({ state: "hidden", timeout: 45_000 });
  await Promise.all(page.frames().map(async (frame) => {
    try {
      await frame.evaluate(async () => {
        await Promise.race([
          Promise.all(Array.from(document.images).filter((image) => image.getBoundingClientRect().height > 0).map((image) => image.decode().catch(() => null))),
          new Promise((resolve) => setTimeout(resolve, 8000)),
        ]);
      });
    } catch (error) {
      if (!frame.isDetached()) throw error;
    }
  }));
  await page.waitForTimeout(350);
}

async function revealPage(page) {
  await page.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let y = 0;
    for (let step = 0; step < 600; step++) {
      const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
      globalThis.scrollTo(0, y);
      await sleep(50);
      if (y >= height - globalThis.innerHeight) break;
      y = Math.min(y + Math.floor(globalThis.innerHeight * 0.85), height - globalThis.innerHeight);
      if (step === 599) throw new Error("页面持续增长，无法确认完整高度。");
    }
    globalThis.scrollTo(0, 0);
  });
  await settle(page);
}

const expandCss = `
  html, body { height:auto !important; max-height:none !important; overflow:visible !important; }
  html { scroll-behavior:auto !important; }
  *, *::before, *::after { animation:none !important; transition:none !important; caret-color:transparent !important; }
  [data-review-static] { display:block; }
  [data-review="refinement-dock"] { position:static !important; transform:none !important; width:100% !important; margin:24px auto !important; }
  [data-review-static] [data-review="sample-sections"], [data-review-static] [data-review="sample-days"],
  [data-review-static] [data-review="sample-day-footer"] { display:none !important; }
  [data-review-static] > section + section { margin-top:32px; padding-top:24px; border-top:1px solid #D5E0DA; }
  body[data-review-dialog] { background:#F7F9FB !important; }
  body[data-review-dialog] dialog[open] {
    position:absolute !important; inset:0 auto auto 0 !important; width:100% !important;
    max-width:none !important; height:auto !important; min-height:0 !important; max-height:none !important;
    margin:0 !important; padding:28px 0 !important; overflow:visible !important;
    display:flex !important; align-items:flex-start !important; justify-content:center !important;
    background:transparent !important; box-sizing:border-box !important;
  }
  body[data-review-dialog] dialog[open]::backdrop { display:none !important; background:transparent !important; }
`;

async function freezeLayout(page, { dialog = false } = {}) {
  await page.addStyleTag({ content: expandCss });
  await prepareReviewDecorations(page);
  await page.evaluate((isDialog) => {
    const target = isDialog ? document.querySelector("dialog[open]") : document.body;
    if (!target) throw new Error("找不到已打开的弹窗。");
    if (isDialog) {
      document.body.dataset.reviewDialog = "true";
      let node = target;
      while (node && node !== document.body) {
        const parent = node.parentElement;
        for (const sibling of parent.children) {
          if (sibling !== node && sibling instanceof globalThis.HTMLElement && !["STYLE", "SCRIPT", "LINK"].includes(sibling.tagName)) sibling.style.setProperty("display", "none", "important");
        }
        if (parent !== document.body) {
          for (const [key, value] of Object.entries({ height: "auto", "max-height": "none", overflow: "visible", contain: "none", background: "transparent", "box-shadow": "none", border: "0" })) parent.style.setProperty(key, value, "important");
        }
        node = parent;
      }
    }
    for (const details of target.querySelectorAll("details")) {
      const menu = /(?:versionMenu|actionMenu|snapshot)/.test(details.className) || details.getAttribute("name") === "trip-plan-actions" || details.querySelector('[role="menu"]');
      details.open = !menu && !details.hasAttribute("data-review-technical-export");
    }
    for (const element of [target, ...target.querySelectorAll("*")]) {
      if (!(element instanceof globalThis.HTMLElement) || !element.getClientRects().length) continue;
      const style = globalThis.getComputedStyle(element);
      if (style.position === "sticky" || style.position === "fixed" && !element.classList.contains("leaflet-control")) element.style.setProperty("position", "static", "important");
      const scrolls = ["auto", "scroll"].includes(style.overflowY);
      // A clamped summary is intentional typography, not a scrolling panel.
      // Removing its overflow can paint extra lines over the cover's tags.
      const summary = style.textOverflow === "ellipsis" || Number.parseInt(style.webkitLineClamp, 10) > 0;
      const clipsContent = !summary && style.overflowY === "hidden" && element.scrollHeight > element.clientHeight + 3 && !element.querySelector("canvas, .leaflet-pane") && !/(?:cover|landscape|photo|map)/i.test(element.className);
      const modalShell = isDialog && (element === target.firstElementChild || /(?:^|\s)gallery-studio(?:\s|$)/.test(element.className));
      if (scrolls || clipsContent || modalShell) {
        for (const [key, value] of Object.entries({ height: "auto", "max-height": "none", "min-height": "0", overflow: "visible", contain: "none", "flex-shrink": "0" })) element.style.setProperty(key, value, "important");
      }
    }
    if (isDialog) target.style.setProperty("position", "absolute", "important");
    for (const input of target.querySelectorAll('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"]')) input.value = "";
  }, dialog);
  await revealPage(page);
}

async function geometry(page, isDialog = false) {
  return page.evaluate((dialog) => {
    const height = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight, globalThis.innerHeight);
    const target = dialog ? document.querySelector("dialog[open]") : document.querySelector("main");
    if (!target) throw new Error("页面主体不存在。");
    const rect = target.getBoundingClientRect();
    const scrolls = [];
    for (const element of target.querySelectorAll("*")) {
      if (!(element instanceof globalThis.HTMLElement) || !element.getClientRects().length) continue;
      const style = globalThis.getComputedStyle(element);
      if (["auto", "scroll"].includes(style.overflowY) && element.scrollHeight > element.clientHeight + 3) scrolls.push(element.tagName + "." + element.className);
    }
    return { documentHeight: height, documentWidth: document.documentElement.scrollWidth, viewportWidth: globalThis.innerWidth, contentBottom: Math.ceil(rect.bottom + globalThis.scrollY), internalScrollContainers: scrolls, horizontalOverflow: document.documentElement.scrollWidth > globalThis.innerWidth + 3 };
  }, isDialog);
}

async function imageReadiness(page) {
  const counts = await Promise.all(page.frames().map(async (frame) => {
    try {
      return await frame.evaluate(() => {
        const visible = Array.from(document.images).filter((image) => image.getBoundingClientRect().width > 0 && image.getBoundingClientRect().height > 0);
        return { pending: visible.filter((image) => !image.complete).length, failed: visible.filter((image) => image.complete && !image.naturalWidth).length };
      });
    } catch (error) {
      if (!frame.isDetached()) throw error;
      return { pending: 0, failed: 0 };
    }
  }));
  return counts.reduce((total, item) => ({ pending: total.pending + item.pending, failed: total.failed + item.failed }), { pending: 0, failed: 0 });
}

export async function capture(page, key, temporary, captures, log, { dialog = false, expected } = {}) {
  if (expected) await expected.waitFor({ state: "visible", timeout: 30_000 });
  await freezeLayout(page, { dialog });
  const before = await geometry(page, dialog);
  if (before.internalScrollContainers.length) throw new Error(`${key} 仍有内部纵向滚动区，已停止，避免裁底。`);
  if (before.horizontalOverflow) throw new Error(`${key} 存在横向溢出，已停止，避免缺失内容。`);
  if (before.contentBottom > before.documentHeight + 2) throw new Error(`${key} 页面高度未包含全部内容。`);
  return captureSegments(page, key, temporary, captures, log, { geometry: before, dialog });
}

export async function captureViewport(page, key, temporary, captures, log) {
  await settle(page);
  // Preserve the actual viewport, sticky elements, scroll limits and dialog
  // framing as a counterpart to the expanded documentation screenshots.
  await page.locator('input[type="password"]').evaluateAll((inputs) => inputs.forEach((input) => { input.value = ""; }));
  return captureSegments(page, key, temporary, captures, log, { viewportOnly: true });
}

export async function captureSegments(page, key, temporary, captures, log, { geometry: before, dialog = false, viewportOnly = false } = {}) {
  const viewportSize = page.viewportSize();
  const scale = await page.evaluate(() => globalThis.devicePixelRatio);
  const viewportOrigin = await page.evaluate(() => ({ x: globalThis.scrollX, y: globalThis.scrollY }));
  const item = { key, viewport: viewportSize, representation: viewportOnly ? "actual-viewport" : "expanded-static-segments", geometry: before,
    viewportOrigin: viewportOnly ? viewportOrigin : undefined, status: "capturing", segments: [], images: { pending: 0, failed: 0 } };
  captures.set(key, item); // Kept in the failure report even if preflight fails.
  try {
    const planned = planReviewSegments({ width: viewportSize.width, height: viewportOnly ? viewportSize.height : before.documentHeight, scale, viewport: viewportOnly });
    const previousPixels = [...captures.values()].filter(value => value !== item).reduce((sum, value) => sum + value.segments.reduce((total, segment) => total + segment.pixels, 0), 0);
    if (previousPixels + planned.reduce((sum, segment) => sum + segment.pixels, 0) > REVIEW_RESOURCE_LIMITS.totalCapturePixels) throw Object.assign(new Error("本次全部截图超出总像素预算，未继续生成部分材料。"), { code: "REVIEW_RESOURCE_CAPACITY" });
    item.segments = planned.map(segment => ({ ...segment, startCss: segment.startCss + (viewportOnly ? viewportOrigin.y : 0),
      endCss: segment.endCss + (viewportOnly ? viewportOrigin.y : 0), status: "planned" }));
    for (const segment of item.segments) {
      try {
        const loading = await page.locator("[data-review-loading]:visible").count();
        segment.loading = { pendingControls: loading, fonts: await page.evaluate(() => document.fonts.status), images: await imageReadiness(page) };
        if (loading || segment.loading.fonts !== "loaded") throw new Error(`${key} 截图时仍在加载。`);
        assertReviewImage(segment.width, segment.height);
        segment.filename = path.join(temporary, `${key}-${String(segment.part).padStart(3, "0")}.png`);
        // fullPage supplies document coordinates for clip, never an unbounded
        // bitmap: every screenshot call has a preflighted clip rectangle.
        await page.screenshot({ path: segment.filename, ...(viewportOnly ? {} : { fullPage: true, clip: { x: 0, y: segment.startCss, width: viewportSize.width, height: segment.endCss - segment.startCss } }),
          animations: "disabled", scale: "device", timeout: 60_000 });
        const metadata = await sharp(segment.filename, { limitInputPixels: REVIEW_RESOURCE_LIMITS.imagePixels }).metadata();
        if (metadata.width !== segment.width || metadata.height !== segment.height) throw new Error(`${key} 第 ${segment.part} 段尺寸与预检不一致。`);
        if (!viewportOnly) {
          const after = await geometry(page, dialog);
          if (Math.abs(after.documentHeight - before.documentHeight) > 2 || after.documentWidth !== before.documentWidth) throw new Error(`${key} 截图时页面尺寸变化。`);
        }
        const pendingAfter = await page.locator("[data-review-loading]:visible").count();
        if (pendingAfter) throw new Error(`${key} 截图期间重新进入加载态。`);
        segment.loading.afterImages = await imageReadiness(page);
        item.images.pending = Math.max(item.images.pending, segment.loading.afterImages.pending);
        item.images.failed = Math.max(item.images.failed, segment.loading.afterImages.failed);
        segment.readability = { cssScale: scale, overlapCss: segment.overlapCss, horizontalOverflow: before?.horizontalOverflow ?? false, status: "native-resolution" };
        segment.status = "success";
      } catch (error) { segment.status = "failed"; segment.error = error.message; throw error; }
    }
    item.status = "success";
    log(`已截取 ${key}：${item.segments.length} 段，每段不超过 ${REVIEW_RESOURCE_LIMITS.imagePixels} 像素，范围完整`);
    return item;
  } catch (error) { item.status = "failed"; item.error = error.message; throw error; }
}

// Visit lazy React tabs/days before combining their rendered snapshots. This
// changes only the isolated screenshot page; it does not change project UI.
async function expandSample(page) {
  const sections = [];
  const result = await visitReviewSample(page, async panel => {
    await settle(page);
    sections.push(await panel.evaluate(element => element.outerHTML));
  });
  const dialog = page.getByTestId("sample-trip-dialog");
  await dialog.getByTestId("sample-trip-details").evaluate((content, fragments) => {
    const container = document.createElement("div");
    container.dataset.reviewStatic = "sample";
    for (const html of fragments) {
      const section = document.createElement("section");
      section.innerHTML = html;
      for (const element of section.querySelectorAll("[hidden]")) element.remove();
      container.append(section);
    }
    for (const panel of content.querySelectorAll('[role="tabpanel"]')) panel.style.display = "none";
    content.prepend(container);
  }, sections);
  await review(dialog, "sample-sections").evaluate(element => { element.style.display = "none"; });
  return result;
}

async function expandTimeline(page) {
  const fragments = [];
  const result = await visitReviewTimeline(page, async content => {
    await revealPage(page);
    fragments.push(await content.evaluate(element => element.innerHTML));
  });
  // Replace only the declared day content; its position and wrapper structure
  // can change independently. The live companion map remains beside it.
  await review(page, "plan-day-content").evaluate((content, copies) => {
    content.replaceChildren(...copies.map(html => {
      const section = document.createElement("section");
      section.style.marginBottom = "32px";
      section.innerHTML = html;
      return section;
    }));
  }, fragments);
  return result;
}

export async function preserveRuntimeLogs(page, response, key, directory, report, { expanded = true } = {}) {
  const snapshot = await prepareReviewRuntimeLogs(page, response, { expanded });
  const manifest = { ...snapshot, captureKey: key, technicalPlacement: "supplementary-only", rawStatus: "planned",
    entries: snapshot.entries.map(entry => ({ ordinal: entry.ordinal, bytes: Buffer.byteLength(entry.rawJson), status: "planned", parts: [] })) };
  (report.runtimeLogs ??= []).push(manifest);
  try {
    const packed = packReviewLogText(snapshot.entries);
    const folder = `${supplementaryFolder}/运行日志/${key}`;
    await mkdir(path.join(directory, folder), { recursive: true });
    for (const entry of packed) {
      const record = manifest.entries[entry.ordinal - 1];
      record.sha256 = entry.sha256;
      for (const part of entry.parts) {
        const filename = `${folder}/record-${String(entry.ordinal).padStart(3, "0")}-${String(part.part).padStart(3, "0")}.txt`;
        await writeFile(path.join(directory, filename), part.content, { encoding: "utf8", flag: "wx" });
        const bytes = Buffer.byteLength(part.content);
        report.artifacts.push({ filename, bytes, kind: "runtime-log-raw", sha256: createHash("sha256").update(part.content).digest("hex") });
        record.parts.push({ part: part.part, filename, startByte: part.startByte, endByte: part.endByte, bytes });
      }
      record.status = "success";
    }
    manifest.rawStatus = "success";
    return manifest;
  } catch (error) { manifest.rawStatus = "failed"; manifest.error = error.message; throw error; }
}

export async function mapRuntimeLogSummaries(page, capture, manifest) {
  const ranges = await review(page, "runtime-logs").locator("ol > li").evaluateAll(rows => rows.map(row => {
    const rect = row.getBoundingClientRect();
    return { startCss: Math.floor(rect.top + globalThis.scrollY), endCss: Math.ceil(rect.bottom + globalThis.scrollY) };
  }));
  if (ranges.length !== manifest.entryCount) throw new Error("日志摘要行数与默认页条数不一致。");
  manifest.entries.forEach((entry, index) => {
    if (capture.representation !== "actual-viewport" && (ranges[index].startCss < 0 || ranges[index].endCss > capture.segments.at(-1).endCss + 2)) throw new Error("日志摘要超出截图分段范围。");
    entry.summary = { ...ranges[index], captureKey: capture.key, parts: capture.segments.filter(segment => segment.startCss < ranges[index].endCss && segment.endCss > ranges[index].startCss).map(segment => segment.part),
      coverage: capture.representation === "actual-viewport" ? "viewport-intersection-only" : "complete" };
  });
}

async function captureScreenshots(browser, baseURL, selection, temporary, log, directory, report, captures) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, locale: "zh-CN", timezoneId: "Asia/Shanghai", reducedMotion: "reduce", colorScheme: "light" });
  context.setDefaultTimeout(30_000);
  const page = await context.newPage();
  const logs = observeReviewRuntimeLogs(page);
  const notes = [];
  try {
    const open = async (route) => reviewStep(`打开页面 ${route}`, async () => {
      const target = new URL(route, baseURL);
      const previous = new URL(page.url());
      if (previous.origin === target.origin && previous.pathname === target.pathname && previous.search === target.search && previous.hash !== target.hash) {
        // A hash-only navigation returns no HTTP response and keeps our
        // export-only styles. Start a fresh document for each settings panel.
        await page.goto("about:blank");
      }
      const response = await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 60_000 });
      if (!response?.ok()) throw new Error(`打开 ${route} 失败：HTTP ${response?.status() ?? "无响应"}`);
      const actual = new URL(page.url());
      if (actual.pathname !== new URL(route, baseURL).pathname) throw new Error(`${route} 被重定向到 ${actual.pathname}，已停止，避免截图内容错误。`);
      await page.locator("main").first().waitFor({ state: "visible" });
      await settle(page);
    });
    const home = async (mode = "photo") => {
      await open(`/?mode=${mode}`);
      await page.locator(`[data-testid="home-gallery"][data-aesthetic="${mode}"]`).waitFor({ state: "visible" });
    };
    await home();
    const heroSource = await page.locator('[data-testid="hero-landscape"] img').evaluate(async (img) => {
      await img.decode();
      if (!img.complete || !img.naturalWidth) throw new Error("首页实景照片未正确加载，已停止截图。");
      return img.currentSrc;
    });
    // naturalWidth can be density-corrected after hydration changes srcset.
    // Verify the actual downloaded bitmap's pixel dimensions as well.
    const heroResponse = await context.request.get(heroSource);
    if (!heroResponse.ok() || (await sharp(await heroResponse.body()).metadata()).width < 1280) throw new Error("首页摄影源文件未达到高清尺寸，已停止截图。");
    await capture(page, "home-photo", temporary, captures, log);
    await home("sketch");
    const sliceScenes = await page.locator('[data-testid="home-gallery"] [data-aesthetic="sketch"] svg[data-landscape-archetype]').evaluateAll((items) => items.map((svg) => svg.getAttribute("data-landscape-archetype")));
    if (sliceScenes.length !== 4 || sliceScenes.some(scene => !scene)) throw new Error("首页四张地形切片未正确加载，已停止截图。");
    await capture(page, "home-sketch", temporary, captures, log);
    await home("photo");
    await openReviewSavedTrips(page);
    await captureViewport(page, "saved-trips", temporary, captures, log);
    await home("sketch");
    const studio = await openReviewStudio(page);
    await capture(page, "studio-dialog", temporary, captures, log, { dialog: true, expected: studio });
    await home("sketch");
    await openReviewSample(page);
    const sample = await expandSample(page);
    const sampleCapture = await capture(page, "sample-dialog", temporary, captures, log, { dialog: true });
    sampleCapture.expansion = sample;
    await open("/trips");
    await capture(page, "trips-list", temporary, captures, log, { expected: page.locator("#trips-title") });
    const detail = `/trips/${encodeURIComponent(selection.trip.id)}`;
    await open(detail);
    await page.locator('[data-testid="compact-trip-header"]').waitFor({ state: "visible" });
    await page.locator("#plan-panel-timeline").waitFor({ state: "visible" });
    const timeline = await expandTimeline(page);
    const timelineCapture = await capture(page, "trip-detail", temporary, captures, log);
    timelineCapture.expansion = timeline;
    for (const kind of ["attraction", "restaurant"]) {
      await open(detail);
      const dialog = await openReviewCandidates(page, kind);
      await capture(page, `${kind}-candidates`, temporary, captures, log, { dialog: true, expected: dialog });
    }
    await open("/settings");
    await page.locator("#panel-ai-service").waitFor({ state: "visible" });
    await capture(page, "settings", temporary, captures, log, { expected: page.locator("#panel-ai-service") });
    for (const [hash, key] of [["sources", "settings-sources"], ["gallery", "settings-gallery"], ["data-management", "settings-data"], ["runtime-logs", "settings-logs"]]) {
      logs.reset();
      await open(`/settings#${hash}`);
      await page.locator(`#panel-${hash}`).waitFor({ state: "visible" });
      if (hash === "runtime-logs") await reviewRuntimeLogs(page);
      const logManifest = hash === "runtime-logs" ? await preserveRuntimeLogs(page, await logs.read(), key, directory, report) : null;
      const captured = await capture(page, key, temporary, captures, log, { expected: page.locator(`#panel-${hash}`) });
      if (logManifest) await mapRuntimeLogSummaries(page, captured, logManifest);
    }
    await open("/runtime");
    await capture(page, "runtime", temporary, captures, log, { expected: page.locator("main") });
    for (const view of planReviewViews) {
      // Fresh navigation prevents export-only DOM changes from affecting React.
      await open(detail);
      const panel = await selectReviewTab(page.locator(`#plan-tab-${view}`), `计划视图 ${view}`);
      if (view === "checklist") await reviewPreparationAdvisories(panel);
      await capture(page, `plan-${view}`, temporary, captures, log, { expected: panel });
    }
    await open(`${detail}/mobile`);
    const mobileExportOptions = await reviewMobileExportOptions(page);
    await capture(page, "mobile-export-options", temporary, captures, log, { expected: mobileExportOptions });
    for (const { route, key } of portablePageCaptures) {
      await open(`${detail}/${route}`);
      const settings = page.getByRole("region", { name: "导出设置", exact: true });
      await settings.waitFor({ state: "visible", timeout: 30_000 });
      await settings.locator('[aria-busy="false"],:scope[aria-busy="false"]').first().waitFor({ state: "attached", timeout: 30_000 });
      await page.getByRole("region", { name: "预览", exact: true }).getByText("成品预览", { exact: true }).waitFor({ state: "visible", timeout: 30_000 });
      await capture(page, key, temporary, captures, log, { expected: page.locator("main") });
    }
    await open(`${detail}/execute`);
    await page.locator('[data-testid="execution-clock"]').waitFor({ state: "visible", timeout: 20_000 });
    await capture(page, "trip-execution", temporary, captures, log, { expected: page.locator("main") });
    await open(detail);
    await captureViewport(page, "trip-desktop-viewport", temporary, captures, log);
    const desktopPreview = await openReviewRefinementPreview(page, selection.plan);
    try { await captureViewport(page, "refinement-desktop-preview", temporary, captures, log); }
    finally { await desktopPreview.dispose(); }
    await page.setViewportSize({ width: 390, height: 844 });
    await home();
    await captureViewport(page, "home-mobile", temporary, captures, log);
    await openReviewSample(page);
    await captureViewport(page, "sample-mobile", temporary, captures, log);
    await open(detail);
    await captureViewport(page, "trip-mobile", temporary, captures, log);
    const mobilePreview = await openReviewRefinementPreview(page, selection.plan);
    try { await captureViewport(page, "refinement-mobile-preview", temporary, captures, log); }
    finally { await mobilePreview.dispose(); }
    await open("/settings");
    await page.locator("#panel-ai-service").waitFor({ state: "visible" });
    await captureViewport(page, "settings-mobile", temporary, captures, log);
    logs.reset();
    await open("/settings#runtime-logs");
    await reviewRuntimeLogs(page);
    const mobileLogs = await preserveRuntimeLogs(page, await logs.read(), "settings-logs-mobile", directory, report, { expanded: false });
    const mobileCapture = await captureViewport(page, "settings-logs-mobile", temporary, captures, log);
    await mapRuntimeLogSummaries(page, mobileCapture, mobileLogs);
    notes.push("运行日志仅覆盖每次打开时默认日期的第一页（最多 200 条）；桌面摘要全部展开、技术原文仅在补充材料，手机保留首屏。日期、分页未访问范围、原文字节及摘要分段见导出报告 runtimeLogs。");
    notes.push("手机 HTML 设置收录日期、隐藏住址与座位号开关和生成入口；离线地图默认包含。兼容检查只读日期与隐私勾选状态，不改变选项、不生成文件。");
    notes.push("室内待确认截图使用浏览器内标注的演示响应，仅验证真实组件呈现；未调用模型、未提交计划，不计为真实模型验收。强校验入口范围不变。");
    notes.push("全长截图会静态展开日期与折叠内容；首屏原态截图保留真实布局与弹窗边界。时间轴伴随地图保留最后一天。截图包含所选旅行内容，分享前请核对私人地址与备注。");
    return { captures, notes };
  } finally { await context.close(); }
}

async function renderLabels(browser, temporary, labels, clock) {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1200 }, deviceScaleFactor: 1 });
  try {
    const escape = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      *{margin:0;box-sizing:border-box}body{font-family:"Microsoft YaHei",sans-serif;color:#1e2b24}
      .label{width:1080px;height:112px;padding:16px 24px;background:#EBF1EE;border-bottom:2px solid #D5E0DA}
      h2{font-size:18px;line-height:1.35;font-weight:600;margin-bottom:6px}p{font-size:13px;color:#6d7a6d}
    </style>${labels.map((label, index) => `<div class="label" id="label-${index}"><h2>${String(index + 1).padStart(2, "0")}  ${escape(label)}</h2><p>生成时间 ${clock.display}（北京时间） · ${clock.stamp}</p></div>`).join("")}`);
    await settle(page);
    const files = [];
    for (let index = 0; index < labels.length; index++) {
      const filename = path.join(temporary, `label-${index}.png`);
      const box = await page.locator(`#label-${index}`).boundingBox();
      assertReviewImage(Math.ceil(box.width), Math.ceil(box.height));
      if (await page.locator(`#label-${index}`).evaluate(element => element.scrollHeight > element.clientHeight)) throw new Error("总览分段标题溢出，未裁切标签。");
      await page.locator(`#label-${index}`).screenshot({ path: filename });
      files.push(filename);
    }
    return files;
  } finally { await page.close(); }
}

export function planOverviewBoards(captures, boards) {
  const cells = boards.flatMap(board => board.keys.flatMap((key, index) => {
    const item = captures.get(key);
    if (!item || item.status !== "success") throw new Error(`缺少完整截图 ${key}，无法生成总览。`);
    return item.segments.map(segment => ({ ...segment, key, label: `${board.labels[index]} · ${segment.part}/${item.segments.length} · y ${segment.startCss}–${segment.endCss}` }));
  }));
  // Balance complete cells across the existing image attachment slots.
  const bins = boards.map(board => ({ filename: board.filename, cells: [] }));
  for (const cell of cells) {
    const options = bins.map(bin => {
      try { return { bin, layout: planReviewBoard([...bin.cells, cell]) }; }
      catch (error) { if (error.code !== "REVIEW_RESOURCE_CAPACITY") throw error; return null; }
    }).filter(Boolean).sort((a, b) => a.layout.width * a.layout.height - b.layout.width * b.layout.height || a.bin.cells.length - b.bin.cells.length);
    if (!options.length) throw Object.assign(new Error(`十附件中的 ${boards.length} 张总览无法容纳全部 ${cells.length} 段可读截图。每图上限 ${REVIEW_RESOURCE_LIMITS.boardPixels} 像素；补充原图完整保留，未删页面、日志或源码。`), { code: "REVIEW_RESOURCE_CAPACITY", details: { cells: cells.length, boards: boards.length, limits: REVIEW_RESOURCE_LIMITS } });
    options[0].bin.cells.push(cell);
  }
  return bins.map(bin => ({ ...bin, layout: planReviewBoard(bin.cells), keys: bin.cells.map(cell => cell.key), labels: bin.cells.map(cell => cell.label) }));
}

export async function buildBoard(browser, captures, board, temporary, outputDirectory, clock) {
  const layout = planReviewBoard(board.cells); // Preflight before labels/decoding.
  const labelFiles = await renderLabels(browser, temporary, board.labels, clock);
  const composite = [];
  for (const [index, cell] of layout.cells.entries()) {
    assertReviewImage(columnWidth, cell.scaledHeight);
    const resized = path.join(temporary, `board-cell-${index}.png`);
    await sharp(cell.filename, { limitInputPixels: REVIEW_RESOURCE_LIMITS.imagePixels })
      .resize({ width: columnWidth, kernel: "lanczos3" }).png().toFile(resized);
    composite.push({ input: labelFiles[index], left: cell.left, top: cell.top }, { input: resized, left: cell.left, top: cell.top + REVIEW_RESOURCE_LIMITS.labelHeight });
  }
  const filename = path.join(outputDirectory, board.filename);
  await sharp({ create: { width: layout.width, height: layout.height, channels: 3, background: boardBackground }, limitInputPixels: REVIEW_RESOURCE_LIMITS.boardPixels })
    .composite(composite).jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true }).toFile(filename);
  return { filename: board.filename, bytes: (await stat(filename)).size, width: layout.width, height: layout.height, columnWidth, columnGap, gridColumns: layout.columns, gridRows: layout.rows,
    cells: layout.cells.map(({ filename: source, ...cell }) => ({ ...cell, source: path.basename(source) })) };
}

export async function preserveCaptures(captures, directory, report) {
  // Publish every planned/failed range before file I/O, so a disk or decoder
  // failure cannot erase later pages from the failure manifest.
  const records = [...captures.values()].map(item => ({ ...item, tiles: [], segments: item.segments.map(({ filename, ...metadata }) => ({ ...metadata, temporaryFilename: filename && metadata.status === "success" ? path.relative(directory, filename).replaceAll(path.sep, "/") : undefined })) }));
  report.captures.push(...records);
  try {
    const imageDirectory = path.join(directory, supplementaryFolder, "页面截图");
    await mkdir(imageDirectory, { recursive: true });
    for (const item of captures.values()) {
      const record = records.find(record => record.key === item.key);
      for (const segment of item.segments) {
        const temporaryFilename = segment.filename;
        const saved = record.segments.find(saved => saved.part === segment.part);
        if (segment.status !== "success") continue;
        assertReviewImage(segment.width, segment.height);
        const filename = `${supplementaryFolder}/页面截图/${item.key}-${String(segment.part).padStart(3, "0")}.png`;
        await copyFile(temporaryFilename, path.join(directory, filename));
        saved.filename = filename;
        report.artifacts.push({ filename, bytes: (await stat(path.join(directory, filename))).size, width: segment.width, height: segment.height, kind: "capture-segment" });
        const reading = `${supplementaryFolder}/页面截图/${item.key}-${String(segment.part).padStart(3, "0")}-阅读.png`;
        const readingWidth = Math.min(item.viewport.width, segment.width);
        const readingHeight = Math.round(segment.height * readingWidth / segment.width);
        assertReviewImage(readingWidth, readingHeight);
        await sharp(temporaryFilename, { limitInputPixels: REVIEW_RESOURCE_LIMITS.imagePixels }).resize({ width: readingWidth }).png().toFile(path.join(directory, reading));
        saved.reading = { filename: reading, width: readingWidth, height: readingHeight, cssScale: readingWidth / item.viewport.width };
        record.tiles.push(reading);
        report.artifacts.push({ filename: reading, bytes: (await stat(path.join(directory, reading))).size, kind: "capture-reading-segment" });
        delete saved.temporaryFilename;
      }
      if (item.images.pending || item.images.failed) report.notes.push(`${item.key} 有 ${item.images.pending} 张仍在加载、${item.images.failed} 张未能加载的图片（含联网地图瓦片），请结合原图判断。`);
    }
  } catch (error) { report.preservationError = error.message; throw error; }
}

async function writeReadingBatches(directory, groups, clock, report, limit) {
  const reading = packReadingBatches(groups, clock, report.sourceFingerprint, limit);
  const root = `${supplementaryFolder}/分批审阅`;
  const record = async (filename, content, kind, extra = {}) => {
    await writeFile(path.join(directory, filename), content, { encoding: "utf8", flag: "wx" });
    report.artifacts.push({ filename, bytes: Buffer.byteLength(content), kind, ...extra });
  };
  report.readingVolumeLimitBytes = reading.volumeLimitBytes;
  report.readingBatchLimitBytes = reading.batchLimitBytes;
  report.readingBatches = [];
  for (const batch of reading.batches) {
    const folder = `${root}/${batch.id}`;
    await mkdir(path.join(directory, folder), { recursive: true });
    for (const volume of batch.volumes) await record(`${folder}/${volume.filename}`, volume.content, "reading-source", { sources: volume.sources });
    const scope = batch.volumes.map((volume) => `- ${volume.filename}（含包装 ${volume.bytes} 字节）`).join("\n");
    const task = `# ${batch.title}\n\n批次：${batch.id}\n生成时间：${clock.display}（北京时间）\n源码指纹：${report.sourceFingerprint}\n\n本批上传本文件、01-读取清单.txt 和下列源码卷，共 ${batch.volumes.length + 2} 个附件。请在新会话中审阅，暂不上传其他批次和总览大图。每批最多两卷、每卷不超过 ${reading.volumeLimitBytes} 字节只是体积预算，不能保证适合所有模型的上下文。读不完时，先改为一次只传一卷；仍不够可用 --reading-limit 40000 重新导出。\n\n${scope}\n\n请执行：\n1. 只依据本批实际读取的本版源码。不得用旧版附件、旧会话记忆或“交叉印证”替代本版未读部分；跨批依赖未提供时列为待补，不能据此断言功能不存在。\n2. 按读取清单逐个 FILE/PART 审阅，保留路径、原文件行号及 UTF-8 字节范围。拆开的原文件只有全部 PART 读完才可称文件已完整读取。长单行可能跨 PART，不能把行号覆盖误认为整行完整。\n3. 填写每项实际状态（已读/部分/未读/无法读取）、最后实际读取位置及缺失范围。卷尾 END_VOLUME/READ_BOUNDARY 仅可帮助发现边界缺失；看到尾标记不证明中间未遗漏或语义已理解。不要为满足要求而宣称“100%”。\n4. 对已读内容提出有证据的问题，注明源码路径、行号或字节范围；区分静态发现与需要运行验证的推测。本批不含 API 路由和测试，不能声称测试通过或完成后端审计。\n5. 返回一份可保存的简短回执：源码指纹、批次 ID、逐项读取状态、实际看到的卷尾标记、未读/缺失范围、问题及待补依赖。已读状态与已审阅结论分别说明；读不完时也返回回执，不能沿用旧版本已读声明。\n`;
    await record(`${folder}/00-本批审阅任务.txt`, task, "reading-guide");
    const entries = batch.volumes.flatMap((volume) => volume.sources.map((source) => `| ${volume.filename} | ${source.filename} | ${source.part}/${source.parts} | ${source.startLine}-${source.endLine} | [${source.startByte}, ${source.endByte}) / ${source.originalBytes} | 未确认 | 未审阅 | |`));
    const checklist = `# ${batch.id} 本版读取清单\n\n源码指纹：${report.sourceFingerprint}\n所有状态初始为“未确认”；这是待填写的清单，不是 AI 已读取的证明。字节范围为原文件 UTF-8，0 基、前含后不含。每个原文件的 SHA256 见源码 FILE 标记。\n\n| 所在卷 | 原文件 | PART | 原文件行范围 | 原文件字节范围 / 总字节 | 实际读取状态 | 审阅状态 | 最后实际读取位置与缺失范围 |\n| --- | --- | --- | --- | --- | --- | --- | --- |\n${entries.join("\n")}\n`;
    await record(`${folder}/01-读取清单.txt`, checklist, "reading-checklist");
    assertUploadFileLimit(["00-本批审阅任务.txt", "01-读取清单.txt", ...batch.volumes.map((volume) => volume.filename)]);
    report.readingBatches.push({ id: batch.id, title: batch.title, directory: folder, bytes: batch.bytes, sourceBytes: batch.sourceBytes, volumes: batch.volumes.map((volume) => volume.filename) });
  }
  const method = `# 解决 AI 审阅附件只读前半的问题\n\n生成时间：${clock.display}（北京时间）\n源码指纹：${report.sourceFingerprint}\n本版共 ${report.sourceFiles.length} 个唯一原文件，分为 ${reading.batches.length} 批。本目录保留完整依赖源码，主上传包仅包含界面与视觉源码；完整归档不等于 AI 已完整读取。\n\n使用方法：\n1. 原 10 文件包适合先看总览和按需查阅。需要追踪全量源码读取时，改用本目录，不要同时上传所有批次。\n2. 每个 source-XX 文件夹是一批：在一个新会话中，只上传该文件夹内全部文件（任务说明、未填写的读取清单、1～2 卷源码），让审阅者按任务说明返回回执。不断往同一长会话追加全部批次，仍可能再次超出上下文。\n3. 每批审完，把回执另存为本批“审阅回执.txt”。清单初始全为未确认，导出器不能替 AI 勾选已读。未读部分必须补读本版；不得以旧版本“交叉印证”代替。不同源码指纹的已读状态不可混合。\n4. 每卷不超过 ${reading.volumeLimitBytes} 字节，每批源码附件合计不超过 ${reading.batchLimitBytes} 字节（包含包装），不是 token 数或上下文容量承诺。仍截断时一次只传一卷；也可执行 npm run export:review -- --sources-only --reading-limit 40000 生成更小的源码批次。\n5. 最后只汇总各批回执与问题清单，无需把全部源码重新塞入汇总会话。跨批疑点应补传本版相关 FILE/PART。只有所有原文件的全部 PART 都有已读回执，才可以报告源码读取覆盖完整；这仍不等于代码无缺陷或运行验证通过。\n\n批次索引（每批状态待人工核对）：\n${report.readingBatches.map((batch) => `- ${batch.id} | ${batch.title} | ${batch.volumes.length} 卷 | 附件正文 ${batch.bytes} 字节 | ${batch.directory} | 未确认`).join("\n")}\n`;
  await record(`${root}/00-分批审阅方法.txt`, method, "reading-index");
}

async function writeReviewGuide(directory, report) {
  const uploadSources = report.artifacts.filter((item) => item.kind === "upload-source");
  const uploadOverviews = report.artifacts.filter((item) => item.kind === "upload-overview");
  const uploadCount = uploadSources.length + uploadOverviews.length + 1;
  const overviewBoards = report.uploadOverviewBoards ?? [];
  const guide = `# Serendipity 界面审阅材料\n\n生成时间：${report.generatedAtBeijing}（北京时间）\n上传源码指纹：${report.uploadSourceFingerprint}\n补充材料源码指纹：${report.sourceFingerprint}\n\n` +
    `上传方法：选择「${uploadFolder}」文件夹内全部 ${uploadCount} 个文件（包括本说明），即可在最多 10 个附件的限制内完成上传。无需追加本地索引、报告、日志或补充分卷，也无需上传压缩包。\n\n` +
    (report.captures.length ? `本包包含 ${uploadSources.length} 份完整源码 TXT、${uploadOverviews.length} 张总览 JPG 和 1 份审阅说明 TXT，共 ${uploadCount} 个附件。源码附件按完整文件边界均衡装箱，每份严格小于 ${report.uploadSourceLimitBytes} 字节。总览图保留全部 ${report.captures.length} 个页面画面，按 ${uploadOverviews.length} 张 JPG 合并排版；先看总览图了解页面关系，再按下方截图 key 对照页面源码。细读较小文字时，可从「补充材料/页面截图」选择原始 PNG 或阅读分段，在后续对话中补充。补充材料内的 00-材料索引.html 可在本机浏览器中逐图查看。\n\n` : `本次仅导出 ${uploadSources.length} 份完整源码与本说明，共 ${uploadCount} 个文件，未包含截图。完整界面审阅请使用默认导出模式。\n\n`) +
    `上传版源码来自全部 app CSS/TSX、客户端视觉钩子、界面展示与导出模板相关 lib 文件及公开构建配置；不递归带入服务层、数据库、网络代理或静态 JSON。源码保持原文，不删减、不摘要。按 FILE 路径读取源码，PART 1/1 表示完整文件，BYTES 表示原始源码字节数。上传包共 ${report.uploadSourceFiles.length} 个唯一源码文件，补充材料另含 ${report.sourceFiles.length} 个完整源码文件。文件完整导出不代表 AI 已完整读取。\n\n` +
    `若 AI 只能读到前半卷，请改用「补充材料/分批审阅」：共 ${report.readingBatches.length} 批，每卷≤${report.readingVolumeLimitBytes} 字节，每批1～2卷，附本版源码指纹、逐文件/分片/行号/字节范围读取清单和卷尾边界标记。每批使用新会话，不要一次上传所有批次；按说明返回读取回执后再汇总。小分卷不能保证完整读取，仍截断时继续减小。未读内容必须补读本版，不得用旧版“交叉印证”代替。原≤300000字节分卷仍保留在「补充材料/源码分卷」。\n\n` +
    `审阅范围：视觉、响应式布局、前端交互与可访问性实现。材料不包含 API 路由、单元/E2E 测试、环境文件、数据库或运行时密钥，不能据此判断后端安全和业务正确性。静态截图不能验证点击、键盘及网络错误行为。\n\n` +
    `截图中「expanded-static-segments」会展开日期与普通折叠区域，按 CSS y 连续分段；运行日志仅展开默认页全部摘要，技术原文只在补充材料/运行日志，绝不进入总览图。日期、默认页范围、未访问日期/后续页及逐条原文字节范围见导出报告.json 的 runtimeLogs；「actual-viewport」保留桌面/390px 手机真实首屏与滚动边界。密码输入框已清空，旅行内容仍取自所选计划，分享前请查看地址、姓名、联系方式与备注。\n\n` +
    `请先确认是否已读取全部源码附件${report.captures.length ? `和 ${uploadOverviews.length} 张总览` : ""}，再按严重程度提出可复现问题，注明页面/截图 key、源码 FILE 路径和建议；区分静态证据与需要运行验证的推测。对于无法读取或因上下文限制未读完的附件，请明确标注，不要声称已审阅。\n\n## 上传源码\n\n` +
    uploadSources.map((item) => `- ${path.basename(item.filename)}（${item.bytes} 字节；${item.sources.length} 个完整原文件）`).join("\n") +
    `\n\n## 上传源码收录清单\n\n` + uploadSources.map((item) => `### ${path.basename(item.filename)} · ${item.bytes} 字节\n\n${item.sources.map((source) => `- ${source.filename}（原文 ${source.originalBytes} 字节，SHA256 ${source.sha256}）`).join("\n")}`).join("\n\n") +
    `\n\n## 总览图内容\n\n` + (report.captures.length ? overviewBoards.map((board) => `- ${board.filename}\n${board.keys.map((key, index) => `  ${index + 1}. ${board.labels[index]} · ${key}`).join("\n")}`).join("\n") : "本次未导出截图。") +
    `\n\n## 截图索引\n\n` + report.captures.map((item) => `- ${item.key} · ${item.representation} · ${item.viewport.width}px · ${item.segments.map(segment => `${segment.filename} [${segment.startCss},${segment.endCss})`).join("；")}（${item.tiles.length} 个阅读分段）`).join("\n") +
    `\n\n## 本次说明\n\n${report.notes.map((note) => `- ${note}`).join("\n") || "- 本次仅导出源码，未包含截图。"}\n`;
  const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const relativeHref = (filename) => encodeURI(path.posix.relative(supplementaryFolder, filename));
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Serendipity 审阅索引</title><style>body{max-width:1200px;margin:32px auto;padding:0 20px;background:#F5F8F7;color:#263C30;font:16px/1.7 system-ui}img{display:block;max-width:100%;height:auto}section{margin:32px 0;padding:20px;background:#FFFFFF;border:1px solid #D5E0DA;border-radius:12px}a{color:#2E5A44}li{margin:6px 0}</style><h1>Serendipity 界面审阅索引</h1><p>${escape(report.generatedAtBeijing)} · 默认上传材料：<a href="${relativeHref(`${uploadFolder}/00-审阅说明.txt`)}">${escape(uploadFolder)}</a>，共 ${uploadCount} 个文件。此索引及下列原图留作本机细读，无需全部上传。</p><p>先读 <a href="00-审阅说明.md">审阅说明</a> 与 <a href="../导出报告.json">完整 manifest（含日志原文位置及范围）</a>；点击图片打开原图。长图可按阅读分段逐页审阅。</p>${report.captures.map((item) => `<section><h2>${escape(item.key)}</h2><p>${escape(item.representation)} · ${item.viewport.width}px</p><p>${item.tiles.map((tile, index) => `<a href="${relativeHref(tile)}">分段 ${index + 1}</a>`).join(" · ")}</p>${item.segments.map(segment => `<p>第 ${segment.part} 段 CSS y [${segment.startCss}, ${segment.endCss})</p><a href="${relativeHref(segment.filename)}"><img loading="lazy" src="${relativeHref(segment.reading.filename)}" alt="${escape(item.key)} 第 ${segment.part} 段"></a>`).join("")}</section>`).join("")}</html>`;
  for (const [filename, content, kind] of [[`${uploadFolder}/00-审阅说明.txt`, guide, "upload-guide"], [`${supplementaryFolder}/00-审阅说明.md`, guide, "local-guide"], [`${supplementaryFolder}/00-材料索引.html`, html, "local-index"]]) {
    await writeFile(path.join(directory, filename), content, { encoding: "utf8", flag: "wx" });
    report.artifacts.push({ filename, bytes: Buffer.byteLength(content), kind });
  }
}

async function cleanupTemporary(temporary, directory) {
  const checked = await realpath(temporary);
  if (path.dirname(checked) !== await realpath(directory) || path.basename(checked) !== ".导出临时文件") throw new Error("临时目录位置变化，已保留供核对。");
  await rm(checked, { recursive: true, force: true });
}

export async function main(argv = process.argv.slice(2)) {
  const options = optionsFrom(argv);
  if (options.help) {
    console.log("用法: npm run export:review -- [--output 输出父目录] [--config 桌面入口配置] [--url 本机地址] [--no-start] [--sources-only] [--check-ui] [--reading-limit 字节数]\n默认: 检查或启动最新桌面版本 → 自动检查页面兼容性 → 上传文件夹恰好 10 个文件（1 份说明 + 自动计算份数的完整源码 TXT + 合并排版的总览 JPG）。\n每份上传源码含标题和标记严格小于 280000 字节，按完整文件边界均衡分配；全部总览画面保留。无法满足上限时明确失败，不截断、不遗漏源码。\n补充材料另存完整依赖源码、逐文件读取清单与分批审阅包（默认每卷≤80000字节、每批1～2卷）、独立 PNG、阅读分段及本机索引。\n--check-ui 只检查桌面/手机入口及各视图，写入报告，不生成上传材料；--sources-only 仅导出所需源码份数与说明，不包含截图；--url 使用已运行的本机实例，不自动启动或构建；--reading-limit 可设 4096～300000，仍截断时可改用 40000。");
    return;
  }
  const { directory, clock } = await createRunDirectory(options.output);
  const reportPath = path.join(directory, "导出报告.json");
  const logPath = path.join(directory, "导出日志.log");
  const temporary = path.join(directory, ".导出临时文件");
  const uploadDirectory = path.join(directory, uploadFolder);
  const supplementaryDirectory = path.join(directory, supplementaryFolder);
  const messages = [];
  const log = (message) => { const line = `[${shanghaiClock().display} 北京时间] ${message}`; messages.push(line); console.log(line); };
  const report = { formatVersion: 4, resourceLimits: REVIEW_RESOURCE_LIMITS, runtimeLogs: [], status: "running", mode: options.checkUI ? "ui-check" : options.sourcesOnly ? "sources-only" : "full", generatedAtBeijing: clock.display, outputDirectory: directory, uploadDirectory, supplementaryDirectory, uploadFileLimit: 10, sourceLimitBytes: SOURCE_LIMIT_BYTES, uploadSourceLimitBytes: UPLOAD_SOURCE_LIMIT_BYTES, artifacts: [], captures: [], notes: [] };
  let browser;
  const captures = new Map();
  try {
    await writeFile(reportPath, JSON.stringify(report, null, 2), "utf8");
    if (options.checkUI) {
      const baseURL = await resolveApplication(options, log);
      const selection = await selectTrip(baseURL, readJSON);
      browser = await launchBrowser();
      report.baseURL = baseURL;
      report.uiChecks = await checkReviewUI(browser, baseURL, selection, log);
      report.status = "success";
      report.uploadFileCount = 0;
      log(`界面兼容检查通过，未生成上传材料。报告：${reportPath}`);
      return;
    }
    await mkdir(uploadDirectory);
    await mkdir(path.join(supplementaryDirectory, "源码分卷"), { recursive: true });
    log(`输出目录：${directory}`);
    const [sourceGroups, uploadGroups] = await Promise.all([collectSources(root), collectSources(root, { scope: "upload" })]);
    const manifest = (groups) => [...new Map(groups.flatMap((group) => group.entries).map((entry) => [entry.filename, { filename: entry.filename, bytes: entry.bytes, sha256: entry.sha256 }])).values()].sort((a, b) => a.filename.localeCompare(b.filename, "en"));
    report.sourceFiles = manifest(sourceGroups);
    report.sourceFingerprint = createHash("sha256").update(JSON.stringify(report.sourceFiles)).digest("hex");
    report.uploadSourceFiles = manifest(uploadGroups);
    report.uploadSourceFingerprint = createHash("sha256").update(JSON.stringify(report.uploadSourceFiles)).digest("hex");
    const uploadPlan = planUploadPackage(uploadGroups, clock, boards);
    report.uploadSourceCount = uploadPlan.sources.length;
    report.uploadOverviewBoards = options.sourcesOnly ? [] : uploadPlan.boards;
    const packedManifest = uploadPlan.sources.flatMap((bundle) => bundle.sources).map((source) => ({ filename: source.filename, bytes: source.originalBytes, sha256: source.sha256 })).sort((a, b) => a.filename.localeCompare(b.filename, "en"));
    if (JSON.stringify(packedManifest) !== JSON.stringify(report.uploadSourceFiles)) throw new Error("上传源码覆盖清单不一致，已停止导出。");
    log(`上传方案：${uploadPlan.sources.length} 份源码（每份严格小于 ${UPLOAD_SOURCE_LIMIT_BYTES} 字节）${options.sourcesOnly ? "，本次不含截图" : ` + ${uploadPlan.boards.length} 张完整总览 + 1 份说明，合计 10 个附件`}`);
    for (const group of sourceGroups) {
      for (const volume of packSourceVolumes(group, clock)) {
        const filename = `${supplementaryFolder}/源码分卷/${volume.filename}`;
        await writeFile(path.join(directory, filename), volume.content, { encoding: "utf8", flag: "wx" });
        report.artifacts.push({ filename, bytes: volume.bytes, sources: volume.sources, kind: "source-volume" });
        log(`源码 ${volume.filename}：${volume.bytes} 字节`);
      }
    }
    for (const bundle of uploadPlan.sources) {
      const filename = `${uploadFolder}/${bundle.filename}`;
      await writeFile(path.join(directory, filename), bundle.content, { encoding: "utf8", flag: "wx" });
      report.artifacts.push({ filename, bytes: bundle.bytes, sha256: createHash("sha256").update(bundle.content).digest("hex"), sources: bundle.sources, kind: "upload-source" });
      log(`上传源码 ${bundle.filename}：${bundle.bytes} 字节（${bundle.sources.length} 个完整原文件）`);
    }
    await writeReadingBatches(directory, sourceGroups, clock, report, options.readingLimit);
    log(`分批审阅：${report.readingBatches.length} 批，每卷≤${report.readingVolumeLimitBytes}字节，每批1～2卷，读取状态均待确认`);
    if (!options.sourcesOnly) {
      const baseURL = await resolveApplication(options, log);
      report.baseURL = baseURL;
      if (options.url || options.noStart) report.notes.push("本次显式使用已运行实例，未自动构建；分享前核对实例与当前源码版本。");
      log(`实际应用地址：${baseURL}`);
      const selection = await selectTrip(baseURL, readJSON);
      report.selectedTrip = { id: selection.trip.id, updatedAt: selection.trip.updatedAt, planId: selection.plan.id, version: selection.plan.versionNumber };
      log(`选中最近有效旅行计划：${selection.trip.id}，版本 ${selection.plan.versionNumber}`);
      await mkdir(temporary);
      browser = await launchBrowser();
      report.uiChecks = await checkReviewUI(browser, baseURL, selection, log);
      const { notes } = await captureScreenshots(browser, baseURL, selection, temporary, log, directory, report, captures);
      report.notes.push(...notes);
      await preserveCaptures(captures, directory, report);
      const overviewPlan = planOverviewBoards(captures, uploadPlan.boards);
      report.uploadOverviewBoards = overviewPlan.map(({ filename, keys, labels }) => ({ filename, keys, labels }));
      for (const board of overviewPlan) {
        const artifact = await buildBoard(browser, captures, board, temporary, uploadDirectory, clock);
        artifact.filename = `${uploadFolder}/${artifact.filename}`;
        artifact.kind = "upload-overview";
        report.artifacts.push(artifact);
        log(`总览 ${artifact.filename}：${artifact.width} × ${artifact.height}，${artifact.bytes} 字节`);
      }
      if (new Set(uploadPlan.boards.flatMap((board) => board.keys)).size !== captures.size) throw new Error("截图数量不完整。");
    }
    await writeReviewGuide(directory, report);
    for (const artifact of report.artifacts) {
      const data = await readFile(path.join(directory, artifact.filename));
      if (data.length !== artifact.bytes || artifact.kind === "source-volume" && data.length > SOURCE_LIMIT_BYTES
        || artifact.kind === "upload-source" && data.length >= UPLOAD_SOURCE_LIMIT_BYTES
        || artifact.kind === "reading-source" && data.length > report.readingVolumeLimitBytes) throw new Error(`文件校验失败：${artifact.filename}`);
      const sha256 = createHash("sha256").update(data).digest("hex");
      if (artifact.sha256 && artifact.sha256 !== sha256) throw new Error(`文件内容与原始打包结果不一致：${artifact.filename}`);
      artifact.sha256 = sha256;
    }
    const uploadEntries = await readdir(uploadDirectory, { withFileTypes: true });
    if (uploadEntries.some((entry) => !entry.isFile())) throw new Error("上传文件夹内存在子目录或链接，已停止导出。");
    assertUploadFileLimit(uploadEntries.map((entry) => entry.name), report.uploadFileLimit);
    report.uploadFiles = report.artifacts.filter((artifact) => artifact.kind?.startsWith("upload-"));
    const expectedUploadCount = options.sourcesOnly ? 1 + uploadPlan.sources.length : 10;
    if (report.uploadFiles.length !== expectedUploadCount || uploadEntries.length !== expectedUploadCount || uploadEntries.some((entry) => !report.uploadFiles.some((artifact) => artifact.filename === `${uploadFolder}/${entry.name}`))) throw new Error("上传文件数量或清单不一致，已停止导出。");
    report.uploadFileCount = report.uploadFiles.length;
    const [latestSources, latestUpload] = await Promise.all([collectSources(root), collectSources(root, { scope: "upload" })]);
    const fingerprint = (groups) => createHash("sha256").update(JSON.stringify(manifest(groups))).digest("hex");
    if (fingerprint(latestSources) !== report.sourceFingerprint || fingerprint(latestUpload) !== report.uploadSourceFingerprint) throw new Error("导出期间源码发生变化（新增、删除或编辑）。请先保存编辑，再重新导出。");
    report.status = "success";
    report.uploadReady = true;
    log(`导出完成：默认上传 ${report.uploadFileCount} 个文件，位于 ${uploadDirectory}；原图、小分卷和阅读索引另存补充材料。`);
  } catch (error) {
    report.status = "failed";
    report.error = error.message;
    if (error.details) report.resourceFailure = error.details;
    if (!report.captures.length && captures.size) {
      await preserveCaptures(captures, directory, report).catch(preserveError => { report.preservationError = preserveError.message; });
    }
    report.uploadReady = false;
    report.uploadFileCount = 0;
    // Never present an incomplete source/image set as an uploadable package.
    const failedFolder = path.join(supplementaryDirectory, "未完成上传材料-请勿上传");
    await rename(uploadDirectory, failedFolder).then(() => {
      report.incompleteUploadDirectory = failedFolder;
      for (const artifact of report.artifacts) if (artifact.filename.startsWith(uploadFolder + "/")) artifact.filename = supplementaryFolder + "/未完成上传材料-请勿上传/" + artifact.filename.slice(uploadFolder.length + 1);
    }).catch(moveError => { if (moveError.code !== "ENOENT") report.incompleteUploadMoveError = moveError.message; });
    if (error.uiChecks) report.uiChecks = error.uiChecks;
    if (error.code) report.errorCode = error.code;
    log(`导出失败：${error.message}`);
    throw Object.assign(new Error(`${error.message}\n详情见：${reportPath}`, { cause: error }), { outputDirectory: directory });
  } finally {
    if (browser) await browser.close().catch(() => null);
    if (report.preservationError) report.retainedTemporaryDirectory = temporary;
    else await cleanupTemporary(temporary, directory).catch((error) => {
      if (error.code !== "ENOENT") log(`临时文件清理未完成：${error.message}`);
    });
    report.finishedAt = new Date().toISOString();
    const staging = `${reportPath}.tmp`;
    await writeFile(staging, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await rename(staging, reportPath);
    await writeFile(logPath, `${messages.join("\n")}\n`, "utf8");
    console.log(`[result] ${JSON.stringify({ status: report.status, outputDirectory: directory, uploadDirectory, uploadFileCount: report.uploadFileCount, supplementaryDirectory, artifacts: report.artifacts.map(({ filename, bytes, kind }) => ({ filename, bytes, kind })) })}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
