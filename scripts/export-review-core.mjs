import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Use the stricter decimal definition so both 300 KB and 300 KiB limits pass.
export const SOURCE_LIMIT_BYTES = 300_000;
// Upload attachments use a separate, strict UTF-8 byte budget, including wrappers.
export const UPLOAD_SOURCE_LIMIT_BYTES = 280_000;

// Bounds apply before allocation, at capture, decode, resize AND composite.
// 2x capture preserves small UI text; no giant intermediate bitmap is created.
export const REVIEW_RESOURCE_LIMITS = Object.freeze({
  imagePixels: 24_000_000, imageDimension: 16_000, segmentCssHeight: 1500,
  overlapCss: 80, maxSegments: 400, totalCapturePixels: 1_200_000_000,
  boardPixels: 80_000_000, boardDimension: 30_000, boardColumnWidth: 1080,
  boardGap: 24, labelHeight: 112, minOverviewScale: 0.75,
  rawPartBytes: 80_000, rawTotalBytes: 32_000_000,
});

function resourceError(message, details = {}) {
  return Object.assign(new Error(message), { code: "REVIEW_RESOURCE_CAPACITY", details });
}

export function assertReviewImage(width, height, { pixels = REVIEW_RESOURCE_LIMITS.imagePixels, dimension = REVIEW_RESOURCE_LIMITS.imageDimension } = {}) {
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)
    || width > dimension || height > dimension || width * height > pixels) {
    throw resourceError(`图像资源超限：${width} × ${height}；上限 ${pixels} 像素、单边 ${dimension}。未创建或缩小裁掉内容。`, { width, height, pixels, dimension });
  }
}

export function planReviewSegments({ width, height, scale = 2, viewport = false }, limits = REVIEW_RESOURCE_LIMITS) {
  if (![width, height, scale].every(value => Number.isSafeInteger(value) && value > 0)) throw resourceError("截图尺寸或倍率不合法。");
  const segmentHeight = viewport ? height : Math.min(limits.segmentCssHeight,
    Math.floor(limits.imageDimension / scale), Math.floor(limits.imagePixels / (width * scale * scale)));
  if (segmentHeight <= limits.overlapCss) throw resourceError("截图宽度无法容纳可读分段。", { width, height, scale });
  const segments = [];
  let totalPixels = 0;
  for (let start = 0; start < height;) {
    const end = Math.min(height, start + segmentHeight);
    const pixels = width * scale * (end - start) * scale;
    assertReviewImage(width * scale, (end - start) * scale, { pixels: limits.imagePixels, dimension: limits.imageDimension });
    totalPixels += pixels;
    if (segments.length >= limits.maxSegments || totalPixels > limits.totalCapturePixels) {
      throw resourceError("完整页面超过截图分段/总像素预算；未截取部分页面。", { width, height, totalPixels, maxSegments: limits.maxSegments });
    }
    segments.push({ part: segments.length + 1, startCss: start, endCss: end, width: width * scale, height: (end - start) * scale,
      scale, pixels, overlapCss: start ? limits.overlapCss : 0 });
    if (end === height) break;
    start = end - limits.overlapCss;
  }
  return segments;
}

// Every source segment becomes a labelled cell, never a reconstructed tall PNG.
// If the fixed number of upload boards cannot hold these cells at readable scale,
// fail with the complete supplementary captures still available.
export function planReviewBoard(cells, limits = REVIEW_RESOURCE_LIMITS) {
  if (!cells.length) throw resourceError("总览缺少截图分段。");
  const columns = Math.min(4, cells.length);
  const scaled = cells.map(cell => {
    assertReviewImage(cell.width, cell.height, { pixels: limits.imagePixels, dimension: limits.imageDimension });
    const cssWidth = cell.width / cell.scale;
    const cssScale = limits.boardColumnWidth / cssWidth;
    if (cssScale < limits.minOverviewScale) throw resourceError("总览文字缩放低于可读下限。", { key: cell.key, cssScale });
    return { ...cell, cssScale, scaledHeight: Math.round(cell.height * limits.boardColumnWidth / cell.width) };
  });
  let height = 0;
  for (let index = 0; index < scaled.length; index += columns) {
    const row = scaled.slice(index, index + columns);
    for (const [column, cell] of row.entries()) Object.assign(cell, { left: column * (limits.boardColumnWidth + limits.boardGap), top: height });
    height += limits.labelHeight + Math.max(...row.map(cell => cell.scaledHeight)) + limits.boardGap;
  }
  height -= limits.boardGap;
  const width = columns * limits.boardColumnWidth + (columns - 1) * limits.boardGap;
  assertReviewImage(width, height, { pixels: limits.boardPixels, dimension: limits.boardDimension });
  return { width, height, columns, rows: Math.ceil(cells.length / columns), cells: scaled };
}

export function packReviewLogText(entries, limits = REVIEW_RESOURCE_LIMITS) {
  const totalBytes = entries.reduce((sum, entry) => sum + Buffer.byteLength(entry.rawJson), 0);
  if (totalBytes > limits.rawTotalBytes) throw resourceError("默认页脱敏技术原文超过补充材料预算；未删减日志。", { totalBytes, limit: limits.rawTotalBytes });
  return entries.map((entry, index) => {
    assertNoSecrets(entry.rawJson, `运行日志第 ${index + 1} 条`);
    let startByte = 0;
    const parts = splitUtf8(entry.rawJson, limits.rawPartBytes).map((content, part) => {
      const start = startByte;
      startByte += Buffer.byteLength(content);
      return { part: part + 1, content, startByte: start, endByte: startByte };
    });
    return { ordinal: index + 1, bytes: startByte, sha256: createHash("sha256").update(entry.rawJson).digest("hex"), parts };
  });
}

export function shanghaiClock(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type) => parts.find((part) => part.type === type).value;
  const day = `${pick("year")}${pick("month")}${pick("day")}`;
  const time = `${pick("hour")}${pick("minute")}${pick("second")}`;
  return { stamp: `${day}-${time}`, display: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)} ${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4)}` };
}

export async function createRunDirectory(outputRoot) {
  await mkdir(outputRoot, { recursive: true });
  for (;;) {
    const clock = shanghaiClock();
    const directory = path.join(outputRoot, clock.stamp);
    try {
      // Exclusive creation prevents simultaneous clicks from mixing two runs.
      await mkdir(directory);
      return { directory, clock };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      await delay(150);
    }
  }
}

export function isForbiddenSource(filename) {
  const name = filename.replaceAll("\\", "/");
  return /(^|\/)(?:app\/api|node_modules|\.git|\.next[^/]*|tests?|__tests__|__mocks__|test-data|test-results|output|outputs)(\/|$)/i.test(name)
    || /(^|\/)(?:\.env[^/]*|security\.key|service\.json|.*\.(?:key|pem|p12|db|sqlite))$/i.test(name)
    || /(^|\/)(?:test[-_.]|.*\.(?:test|spec)\.)/i.test(name);
}

// Supplementary material keeps the historical dependency walk.  Upload
// material uses the explicit basename set below instead, so imports cannot
// pull a database/service module or a static JSON catalogue into the review
// attachments.
const libraryNames = /^(?:(?:card-texture|cover-destination|destination-gallery|gallery-service|gallery-filter|home-samples|landscape-template|landscape-drawing|route-illustration|export-browser|export-preparation|export-advisories|export-map|export-privacy|mobile-export|text-export|pdf(?:-html|-renderer|-export)?|long-image(?:-html|-renderer|-export)?)\.[cm]?[jt]sx?|gallery-candidates\.json)$/i;

const uploadLibraryNames = new Set([
  "destination-gallery", "cover-destination", "home-samples", "landscape-drawing", "landscape-template",
  "gallery-filter", "card-texture", "timeline-presentation", "budget-presentation", "plan-overview",
  "trip-summary", "trip-title", "destination-inference", "route-illustration", "daily-focus",
  "mobile-export", "long-image-html", "pdf-html", "text-export",
  "export-advisories", "export-map", "export-preparation", "export-privacy", "export-snapshot",
  "map-link", "route-day", "route-origin", "trip-format", "travel-clock", "stop-preview",
  "plan-view-state", "gallery-events", "instance-status-client", "business-fetch", "content-sanitizer",
]);

const uploadLibraryFile = /\.[cm]?[jt]sx?$/i;
const publicBuildConfig = /^(?:package\.json|next\.config\.[cm]?[jt]s|postcss\.config\.[cm]?[jt]s|tailwind\.config\.[cm]?[jt]s|tsconfig\.json)$/i;

async function walk(root, directory = root) {
  const files = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return files;
    throw error;
  }
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    const relative = path.relative(root, absolute).replaceAll(path.sep, "/");
    if (isForbiddenSource(relative) || entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) files.push(...await walk(root, absolute));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
}

export async function collectSources(projectRoot, { scope = "supplementary" } = {}) {
  if (scope !== "supplementary" && scope !== "upload") throw new Error(`未知源码收集范围：${scope}`);
  const root = await realpath(projectRoot);
  const rootEntries = await readdir(root, { withFileTypes: true });
  const app = await walk(root, path.join(root, "app"));
  const library = await walk(root, path.join(root, "lib"));
  const typeFiles = rootEntries.some((entry) => entry.isDirectory() && entry.name === "types") ? await walk(root, path.join(root, "types")) : [];
  const appModules = app.filter((name) => scope === "upload" ? /\.tsx$/i.test(name) : /\.[cm]?[jt]sx?$/.test(name));
  const styles = [
    ...rootEntries.filter((entry) => entry.isFile() && (/\.css$/i.test(entry.name) || scope === "supplementary" && /^tailwind\.config\.[cm]?[jt]s$/i.test(entry.name))).map((entry) => entry.name),
    ...app.filter((name) => /\.css$/i.test(name)),
    ...appModules.filter((name) => /(?:^|\/)(?:page|layout|template|loading|error|global-error|not-found)\.[cm]?[jt]sx?$/.test(name)),
  ];
  const compare = (left, right) => left.localeCompare(right, "en");
  const components = appModules.filter((name) => !styles.includes(name)).sort(compare);
  let support;
  if (scope === "upload") {
    // The upload set is deliberately closed: app source is selected by file
    // kind, visual helpers by basename, and build configuration by filename.
    // Do not read imports here; in particular, never follow imports to lib
    // services, proxy code, database adapters, or JSON catalogues.
    const clientHooks = [];
    for (const filename of app.filter((name) => /(?:^|\/)use(?:-[^/]+|[A-Z][^/]*)\.ts$/.test(name))) {
      const text = await readFile(path.join(root, filename), "utf8");
      const firstStatement = text.replace(/^\uFEFF/, "").replace(/^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/, "");
      if (/^(["'])use client\1(?:\s|;|$)/.test(firstStatement)) clientHooks.push(filename);
    }
    const visual = library.filter((name) => /^lib\/[^/]+$/i.test(name)
      && uploadLibraryFile.test(name)
      && uploadLibraryNames.has(path.posix.basename(name).replace(/\.[cm]?[jt]sx?$/i, "")));
    support = new Set([...visual, ...rootEntries
      .filter((entry) => entry.isFile() && publicBuildConfig.test(entry.name))
      .map((entry) => entry.name)]);
    // Client hooks are UI source, while ordinary app .ts files are commonly
    // route handlers or server helpers and stay excluded.
    components.push(...clientHooks);
  } else {
    const available = new Set([...app, ...library, ...typeFiles]);
    support = new Set(library.filter((name) => libraryNames.test(path.posix.basename(name)) || /(?:^|\/)(?:export-location|route-illustration)\//i.test(name) && /\.(?:[cm]?[jt]sx?|css)$/.test(name)));
    // Include local dependency context so a reviewer can follow props, schemas
    // and formatters instead of inferring behavior from missing imports.
    const pending = [...app.filter((name) => /\.[cm]?[jt]sx?$/.test(name)), ...support];
    const visited = new Set();
    while (pending.length) {
      const filename = pending.pop();
      if (visited.has(filename)) continue;
      visited.add(filename);
      const text = await readFile(path.join(root, filename), "utf8");
      for (const match of text.matchAll(/(?:from\s*|import\s*\(\s*|require\s*\(\s*|import\s*)["']([^"']+)["']/g)) {
        const specifier = match[1];
        const base = specifier.startsWith("@/") ? specifier.slice(2) : specifier.startsWith(".") ? path.posix.join(path.posix.dirname(filename), specifier) : null;
        if (!base) continue;
        const dependency = [base, ...[".ts", ".tsx", ".mjs", ".js", ".json", "/index.ts", "/index.tsx"].map((suffix) => base + suffix)].find((name) => available.has(name));
        if (dependency) {
          if (/^(?:lib|types)\//.test(dependency)) support.add(dependency);
          pending.push(dependency);
        }
      }
    }
    for (const entry of rootEntries) {
      if (entry.isFile() && publicBuildConfig.test(entry.name)) support.add(entry.name);
    }
  }
  const groups = [
    { stem: "01-样式与页面源码", title: "Serendipity 样式与页面源码", files: styles },
    { stem: "02-全部UI组件源码", title: "Serendipity 全部 UI 组件源码（含设置与旅行页）", files: components },
    { stem: "03-界面依赖与项目配置", title: "Serendipity 界面依赖、数据契约、画廊与导出模板、项目配置", files: [...support] },
  ];
  for (const group of groups) {
    group.files = [...new Set(group.files)].filter((name) => !isForbiddenSource(name)).sort(compare);
    if (group.files.length === 0) throw new Error(`未找到${group.title}，已停止导出。`);
    group.entries = [];
    for (const filename of group.files) {
      const absolute = await realpath(path.join(root, filename));
      const resolved = path.relative(root, absolute);
      if (resolved === ".." || resolved.startsWith(`..${path.sep}`) || path.isAbsolute(resolved)) throw new Error(`源码链接超出项目范围：${filename}`);
      const text = await readFile(absolute, "utf8");
      assertNoSecrets(text, filename);
      group.entries.push({ filename, text, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") });
    }
  }
  return groups;
}

export function assertNoSecrets(text, filename) {
  const signatures = [
    /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/,
    /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}/,
    /\b(?:AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/,
    /["']?(?:api[_-]?key|client[_-]?secret|access[_-]?token)["']?\s*[:=]\s*["'][A-Za-z0-9_+/-]{24,}["']/i,
  ];
  if (signatures.some((pattern) => pattern.test(text))) throw new Error(`检测到疑似硬编码密钥，已停止导出：${filename}（密钥内容未写入报告）`);
}

export function splitUtf8(text, limit) {
  const input = Buffer.from(text);
  const chunks = [];
  for (let start = 0; start < input.length;) {
    let end = Math.min(start + limit, input.length);
    if (end < input.length) {
      while (end > start && (input[end] & 0xc0) === 0x80) end--;
      const newline = input.lastIndexOf(10, end - 1);
      if (newline >= start + limit * 0.7) end = newline + 1;
    }
    if (end <= start) throw new Error("分卷空间不足，无法保留完整 UTF-8 字符。");
    chunks.push(input.subarray(start, end).toString("utf8"));
    start = end;
  }
  return chunks.length ? chunks : [""];
}

export function packSourceVolumes(group, clock, limit = SOURCE_LIMIT_BYTES) {
  const header = `${group.title}\n生成时间: ${clock.display}（北京时间）\n生成时间戳: ${clock.stamp}\n说明: 原始源码；超限自动续卷。FILE 标记记录文件路径，PART 标记记录同一文件的连续片段。排除后端路由、测试、运行时环境文件与密钥。\n\n`;
  const headerBytes = Buffer.byteLength(header);
  const volumes = [];
  let content = header;
  let sources = [];
  const flush = () => {
    if (sources.length === 0) return;
    const index = volumes.length;
    const filename = `${group.stem}${index === 0 ? "" : index === 1 ? "-续" : `-续${index}`}.txt`;
    volumes.push({ filename, content, bytes: Buffer.byteLength(content), sources });
    content = header;
    sources = [];
  };
  for (const entry of group.entries) {
    const budget = limit - headerBytes - Buffer.byteLength(entry.filename) - 180;
    if (budget < 4) throw new Error("文件名或分卷标题超过体积上限。");
    const chunks = splitUtf8(entry.text, budget);
    chunks.forEach((chunk, index) => {
      const marker = `==================== FILE: ${entry.filename} | PART ${index + 1}/${chunks.length} | BYTES ${Buffer.byteLength(chunk)} ====================\n`;
      const block = `${marker}${chunk}\n\n`;
      if (Buffer.byteLength(content) + Buffer.byteLength(block) > limit) flush();
      content += block;
      sources.push({ filename: entry.filename, part: index + 1, parts: chunks.length, partBytes: Buffer.byteLength(chunk), originalBytes: entry.bytes, sha256: entry.sha256 });
    });
  }
  flush();
  if (volumes.some((volume) => volume.bytes > limit)) throw new Error("源码分卷超过体积限制。");
  return volumes;
}

export function packUploadSources(groups, clock, { count = 3, limit = UPLOAD_SOURCE_LIMIT_BYTES } = {}) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 99) throw new Error("上传源码份数必须是 1～99 的整数。");
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("上传源码字节上限必须是正整数。");
  const compare = (left, right) => left < right ? -1 : left > right ? 1 : 0;
  const header = `Serendipity 界面与视觉源码\n生成时间: ${clock.display}（北京时间）\n生成时间戳: ${clock.stamp}\n说明: 入选源码按完整文件边界均衡分配，保持原文，不删节、不摘要。FILE 记录原路径，BYTES 记录随后原始源码的 UTF-8 字节数，每个文件均为 PART 1/1。每份含标题与标记严格小于 ${limit} 字节；收录清单见 00-审阅说明.txt。\n\n`;
  const headerBytes = Buffer.byteLength(header);
  const capacity = limit - 1 - headerBytes;
  if (capacity < 1) throw new Error(`上传源码标题占 ${headerBytes} 字节，无法满足严格小于 ${limit} 字节的上限。`);
  const unique = new Map();
  for (const entry of groups.flatMap((group) => group.entries)) {
    if (typeof entry.filename !== "string" || typeof entry.text !== "string") throw new Error("上传源码必须具有文件路径与原始文本。");
    const filename = path.posix.normalize(entry.filename.replaceAll("\\", "/")).normalize("NFC");
    if (!filename || filename === "." || filename === ".." || filename.startsWith("../") || path.posix.isAbsolute(filename)
      || /[|:]/u.test(filename) || [...filename].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) throw new Error(`上传源码文件路径不合法：${entry.filename}`);
    const bytes = Buffer.byteLength(entry.text);
    const sha256 = createHash("sha256").update(entry.text).digest("hex");
    if (entry.bytes !== undefined && entry.bytes !== bytes || entry.sha256 !== undefined && entry.sha256 !== sha256) {
      throw new Error(`上传源码字节数或 SHA-256 与原文不一致：${filename}`);
    }
    const previous = unique.get(filename);
    if (previous) {
      if (previous.text !== entry.text || previous.sha256 !== sha256) throw new Error(`同一路径出现不同源码，已停止导出：${filename}`);
      continue;
    }
    const marker = `==================== FILE: ${filename} | PART 1/1 | BYTES ${bytes} ====================\n`;
    const block = `${marker}${entry.text}\n\n`;
    unique.set(filename, { filename, text: entry.text, bytes, sha256, block, blockBytes: Buffer.byteLength(block) });
  }
  if (!unique.size) throw new Error("没有可上传的前端与视觉源码。");
  const entries = [...unique.values()].sort((left, right) => right.blockBytes - left.blockBytes || compare(left.filename, right.filename));
  const sourceBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const blockBytes = entries.reduce((sum, entry) => sum + entry.blockBytes, 0);
  const minimumCount = Math.ceil(blockBytes / capacity);
  const capacityError = (reason) => Object.assign(new Error(`${reason}原文共 ${sourceBytes} 字节，含文件标记共 ${blockBytes} 字节；${count} 份含标题需 ${blockBytes + count * headerBytes} 字节，总预算 ${count * (limit - 1)} 字节（每份严格小于 ${limit}）。按总字节至少需要 ${minimumCount} 份，完整文件边界还可能需要更多；建议尝试 ${Math.max(count + 1, minimumCount)} 份或调整收录范围。未生成截断或超限的上传源码。`), {
    code: "UPLOAD_SOURCE_CAPACITY", sourceBytes, blockBytes, requiredBytes: blockBytes + count * headerBytes,
    availableBytes: count * (limit - 1), count, limit, minimumCount, suggestedCount: Math.max(count + 1, minimumCount),
  });
  const oversized = entries.find((entry) => entry.blockBytes > capacity);
  if (oversized) {
    throw Object.assign(new Error(`单个完整源码文件无法装入上传附件：${oversized.filename}，原文 ${oversized.bytes} 字节，含标题与标记 ${oversized.blockBytes + headerBytes} 字节，要求严格小于 ${limit} 字节。请提高单份上限或调整收录范围；增加份数无法容纳此完整文件。未拆分或截断原文。`), {
      code: "UPLOAD_SOURCE_TOO_LARGE", filename: oversized.filename, requiredBytes: oversized.blockBytes + headerBytes, limit,
    });
  }
  if (minimumCount > count) throw capacityError("上传源码总容量不足。");
  const emptyBins = () => Array.from({ length: count }, (_, index) => ({ index, bytes: 0, entries: [] }));
  let bins = emptyBins();
  let greedyFits = true;
  for (const entry of entries) {
    const bin = bins.filter((item) => item.bytes + entry.blockBytes <= capacity)
      .sort((left, right) => left.bytes - right.bytes || left.index - right.index)[0];
    if (!bin) { greedyFits = false; break; }
    bin.entries.push(entry);
    bin.bytes += entry.blockBytes;
  }
  if (!greedyFits) {
    // Largest-first usually balances well. Retry alternate placements when its
    // locally lightest choice blocks a feasible whole-file partition.
    bins = emptyBins();
    const seen = new Set();
    let attempts = 0, exhausted = false;
    const assign = (position) => {
      if (position === entries.length) return true;
      if (++attempts > 250_000) { exhausted = true; return false; }
      const state = `${position}:${bins.map((bin) => bin.bytes).sort((left, right) => left - right).join(",")}`;
      if (seen.has(state)) return false;
      seen.add(state);
      const entry = entries[position];
      let lastLoad = -1;
      for (const bin of [...bins].sort((left, right) => left.bytes - right.bytes || left.index - right.index)) {
        if (bin.bytes === lastLoad || bin.bytes + entry.blockBytes > capacity) continue;
        lastLoad = bin.bytes;
        bin.entries.push(entry);
        bin.bytes += entry.blockBytes;
        if (assign(position + 1)) return true;
        bin.bytes -= entry.blockBytes;
        bin.entries.pop();
        if (exhausted) break;
      }
      return false;
    };
    if (!assign(0)) throw capacityError(exhausted ? "已达到分配搜索预算，未找到符合完整文件边界的分配。" : "总字节预算足够，但无法在完整文件边界内分配。");
  }
  const volumes = bins.map((bin) => {
    const selected = bin.entries.sort((left, right) => compare(left.filename, right.filename));
    const content = header + selected.map((entry) => entry.block).join("");
    return {
      filename: `${String(bin.index + 1).padStart(2, "0")}-界面源码-${bin.index + 1}.txt`, content, bytes: Buffer.byteLength(content),
      sources: selected.map((entry) => ({ filename: entry.filename, part: 1, parts: 1, partBytes: entry.bytes, originalBytes: entry.bytes, sha256: entry.sha256 })),
    };
  });
  assertUploadFileLimit(volumes.map((volume) => volume.filename), count);
  if (volumes.some((volume) => volume.bytes >= limit)) throw new Error("上传源码附件超过严格字节上限，已停止导出。");
  return volumes;
}

// A size budget helps a reviewer make bounded passes; it is not a promise
// about a provider's context window or about what a model actually read.
export function packReadingBatches(groups, clock, sourceFingerprint, volumeLimit = 80_000) {
  if (!Number.isSafeInteger(volumeLimit) || volumeLimit < 4096) throw new Error("审阅分卷上限必须是至少 4096 的整数字节数。");
  const batches = [];
  for (const group of groups) {
    const header = `${group.title}\n生成时间: ${clock.display}（北京时间）\n生成时间戳: ${clock.stamp}\n源码指纹: ${sourceFingerprint}\n说明: 本版原始源码，不得用旧版内容补读。按 FILE/PART/BYTES 读取；LINES 为原文件行号，BYTE_RANGE 为原文件 UTF-8 字节范围（0 基、前含后不含）。长单行可跨片段，行号相同不代表整行完整，须结合字节范围。END_FILE 与 END_VOLUME 仅标明边界，不证明 AI 已完整读取或理解。\n\n`;
    const footerBudget = Buffer.byteLength(group.stem) + 240;
    const volumes = [];
    let content = header;
    let sources = [];
    const flush = () => {
      if (!sources.length) return;
      const filename = `${group.stem}-卷${String(volumes.length + 1).padStart(3, "0")}.txt`;
      const boundary = createHash("sha256").update(sourceFingerprint + filename + content).digest("hex").slice(0, 20);
      const complete = `${content}==================== END_VOLUME: ${filename} | READ_BOUNDARY ${boundary} | SOURCE_FINGERPRINT ${sourceFingerprint} ====================\n`;
      const bytes = Buffer.byteLength(complete);
      if (bytes > volumeLimit) throw new Error("审阅小分卷超过体积上限。");
      volumes.push({ filename, content: complete, bytes, sources });
      content = header;
      sources = [];
    };
    for (const entry of group.entries) {
      const budget = volumeLimit - Buffer.byteLength(header) - footerBudget - Buffer.byteLength(entry.filename) * 3 - 1000;
      if (budget < 4) throw new Error("文件名或标题超过审阅小分卷上限。");
      const chunks = splitUtf8(entry.text, budget);
      let startLine = 1;
      let startByte = 0;
      for (const [index, chunk] of chunks.entries()) {
        const newlines = (chunk.match(/\n/g) ?? []).length;
        const endLine = Math.max(startLine, startLine + newlines - (chunk.endsWith("\n") ? 1 : 0));
        const partBytes = Buffer.byteLength(chunk);
        const endByte = startByte + partBytes;
        const marker = `==================== FILE: ${entry.filename} | PART ${index + 1}/${chunks.length} | BYTES ${partBytes} | LINES ${startLine}-${endLine} | BYTE_RANGE ${startByte}-${endByte} | SOURCE_SHA256 ${entry.sha256} ====================\n`;
        const block = `${marker}${chunk}\n==================== END_FILE: ${entry.filename} | PART ${index + 1}/${chunks.length} | END_LINE ${endLine} ====================\n\n`;
        if (Buffer.byteLength(content) + Buffer.byteLength(block) + footerBudget > volumeLimit) flush();
        content += block;
        sources.push({ filename: entry.filename, part: index + 1, parts: chunks.length, startLine, endLine, startByte, endByte, partBytes, originalBytes: entry.bytes, sha256: entry.sha256 });
        startLine += newlines;
        startByte = endByte;
      }
    }
    flush();
    assertUploadFileLimit(volumes.map((volume) => volume.filename), Math.max(1, volumes.length));
    for (let index = 0; index < volumes.length; index += 2) {
      const selected = volumes.slice(index, index + 2);
      const id = `source-${String(batches.length + 1).padStart(2, "0")}`;
      const sourceBytes = selected.flatMap((volume) => volume.sources).reduce((total, source) => total + source.partBytes, 0);
      batches.push({ id, title: `${group.title} · 第 ${index / 2 + 1} 批`, bytes: selected.reduce((total, volume) => total + volume.bytes, 0), sourceBytes, volumes: selected });
    }
  }
  return { volumeLimitBytes: volumeLimit, batchLimitBytes: volumeLimit * 2, batches };
}

export function assertUploadFileLimit(filenames, maximum = 10) {
  if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error("上传文件数量上限必须是正整数。");
  if (!Array.isArray(filenames) || filenames.length === 0) throw new Error("上传材料不能为空。");
  if (filenames.length > maximum) throw new Error(`上传材料共 ${filenames.length} 个文件，超过 ${maximum} 个文件的上限。`);
  const names = new Set();
  for (const filename of filenames) {
    if (typeof filename !== "string" || filename.length === 0 || filename.trim() !== filename
      || /[<>:"/\\|?*]/u.test(filename) || [...filename].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
      || /[. ]$/u.test(filename)
      || /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(filename)) {
      throw new Error("上传材料必须使用非空、平级且可跨平台读取的文件名。");
    }
    const normalized = filename.normalize("NFC").toLowerCase();
    if (names.has(normalized)) throw new Error(`上传材料文件名重复：${filename}`);
    names.add(normalized);
  }
  return filenames.length;
}

export function planUploadPackage(groups, clock, overviewBoards) {
  if (!Array.isArray(overviewBoards) || overviewBoards.length !== 6
    || overviewBoards.some((board) => !Array.isArray(board.keys) || !board.keys.length
      || !Array.isArray(board.labels) || board.keys.length !== board.labels.length)) {
    throw new Error("完整审阅包必须提供六组总览画面及对应标签。");
  }
  let lastError;
  for (let count = 3; count <= 8; count++) {
    let sources;
    try {
      sources = packUploadSources(groups, clock, { count });
    } catch (error) {
      if (error.code !== "UPLOAD_SOURCE_CAPACITY") throw error;
      lastError = error;
      continue;
    }
    const overviewCount = 9 - count;
    const cells = overviewBoards.flatMap((board) => board.keys.map((key, index) => ({ key, label: board.labels[index] })));
    if (cells.length < overviewCount) throw new Error("总览画面不足，无法保持十个有效上传附件。");
    let offset = 0;
    const boards = Array.from({ length: overviewCount }, (_, index) => {
      const length = Math.floor(cells.length / overviewCount) + (index < cells.length % overviewCount ? 1 : 0);
      const selected = cells.slice(offset, offset + length);
      offset += length;
      return {
        filename: `${String(count + index + 1).padStart(2, "0")}-全站总览-${index + 1}.jpg`,
        keys: selected.map((cell) => cell.key), labels: selected.map((cell) => cell.label),
      };
    });
    assertUploadFileLimit(["00-审阅说明.txt", ...sources.map((source) => source.filename), ...boards.map((board) => board.filename)]);
    return { sources, boards };
  }
  throw Object.assign(new Error(`无法在十个附件内保留全部源码和总览画面：最多可安排八份源码和一张总览，源码仍无法按完整文件边界装入。${lastError?.message ?? ""}`), { code: "UPLOAD_PACKAGE_CAPACITY", cause: lastError });
}

export async function selectTrip(baseURL, readJSON) {
  const payload = await readJSON(`${baseURL}/api/trips`);
  if (!Array.isArray(payload.trips)) throw new Error("旅行列表格式不正确，无法选择有效计划。");
  const trips = payload.trips.filter((trip) => typeof trip.id === "string" && trip.currentPlanVersion)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0) || a.id.localeCompare(b.id));
  for (const trip of trips) {
    const result = await readJSON(`${baseURL}/api/trips/${encodeURIComponent(trip.id)}/plans`);
    const currentId = trip.currentPlanVersionId ?? trip.currentPlanVersion.id;
    const plan = result.plans?.find((item) => item.isCurrent && (!currentId || item.id === currentId));
    if (plan && Array.isArray(plan.events) && plan.events.length > 0) return { trip, plan };
  }
  throw new Error("没有含有效日程的当前旅行计划。请先在应用中保存一个旅行计划，再重新导出；未生成空白截图。");
}
