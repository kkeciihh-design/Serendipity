import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SOURCE_LIMIT_BYTES, UPLOAD_SOURCE_LIMIT_BYTES, assertNoSecrets, assertUploadFileLimit, collectSources, createRunDirectory, isForbiddenSource, packReadingBatches, packSourceVolumes, packUploadSources, selectTrip, shanghaiClock, splitUtf8 } from "./export-review-core.mjs";
import { REVIEW_RESOURCE_LIMITS, assertReviewImage, planReviewSegments, planReviewBoard, packReviewLogText } from "./export-review-core.mjs";

function readingSource(filename, text) {
  return { filename, text, bytes: Buffer.byteLength(text), sha256: createHash("sha256").update(text).digest("hex") };
}

test("超过旧 Sharp 像素上限的长页面在截图前规划连续有重叠的有限分段", () => {
  const height = 120_000; // 2880 × 240000 = 691 MP, above the old 268 MP decoder limit.
  const segments = planReviewSegments({ width: 1440, height, scale: 2 });
  assert.equal(segments[0].startCss, 0);
  assert.equal(segments.at(-1).endCss, height);
  for (const [index, segment] of segments.entries()) {
    assert.ok(segment.pixels <= REVIEW_RESOURCE_LIMITS.imagePixels);
    if (index) assert.equal(segment.startCss, segments[index - 1].endCss - REVIEW_RESOURCE_LIMITS.overlapCss);
  }
  assert.throws(() => planReviewSegments({ width: 1440, height: 2_000_000 }), error => error.code === "REVIEW_RESOURCE_CAPACITY");
  assert.throws(() => assertReviewImage(2880, 240000), /资源超限/);
  assert.throws(() => planReviewSegments({ width: 50000, height: 900 }), /资源超限|无法容纳/);
});

test("总览在解码前校验总像素、单边和可读缩放，不靠 JPEG 高度判断", () => {
  const cell = { width: 2880, height: 3000, scale: 2, key: "logs" };
  const layout = planReviewBoard(Array.from({ length: 48 }, () => cell));
  assert.ok(layout.width * layout.height <= REVIEW_RESOURCE_LIMITS.boardPixels);
  assert.ok(layout.cells.every(item => item.cssScale >= 0.75));
  assert.throws(() => planReviewBoard(Array.from({ length: 200 }, () => cell)), /资源超限/);
  assert.throws(() => planReviewBoard([{ ...cell, width: 4000 }]), /可读下限/);
});

test("46/200 条脱敏日志含多日长 JSON，原文分片完整重建且容量不足不部分返回", () => {
  const long = JSON.stringify({ token: "[REDACTED]", days: Array.from({ length: 14 }, (_, day) => ({ day: day + 1,
    events: Array.from({ length: 60 }, (_, index) => ({ index, description: "脱敏演示行程 😀，地点与联系人已移除。".repeat(8) })) })) }, null, 2);
  assert.ok(Buffer.byteLength(long) > REVIEW_RESOURCE_LIMITS.rawPartBytes);
  for (const count of [46, 200]) {
    const entries = Array.from({ length: count }, (_, index) => ({ rawJson: index === 0 ? long : JSON.stringify({ ordinal: index + 1, message: "已脱敏" }, null, 2) }));
    const packed = packReviewLogText(entries);
    assert.equal(packed.length, count);
    for (const [index, entry] of packed.entries()) {
      assert.equal(entry.parts.map(part => part.content).join(""), entries[index].rawJson);
      assert.equal(entry.parts[0].startByte, 0);
      assert.equal(entry.parts.at(-1).endByte, entry.bytes);
      assert.equal(entry.sha256, createHash("sha256").update(entries[index].rawJson).digest("hex"));
      for (const [part, item] of entry.parts.entries()) {
        assert.ok(Buffer.byteLength(item.content) <= REVIEW_RESOURCE_LIMITS.rawPartBytes);
        if (part) assert.equal(item.startByte, entry.parts[part - 1].endByte);
      }
    }
    assert.throws(() => packReviewLogText(entries, { ...REVIEW_RESOURCE_LIMITS, rawTotalBytes: 1000 }), /未删减日志/);
  }
  assert.deepEqual(packReviewLogText([]), []);
  assert.throws(() => packReviewLogText([{ rawJson: '"sk-' + "A".repeat(40) + '"' }]), /疑似硬编码密钥/);
});

function readingFixture() {
  const sharedConfig = readingSource("tailwind.config.cjs", 'module.exports = { content: ["旅行😀"] };\r\n');
  return [
    { stem: "01-样式与页面源码", title: "样式与页面", entries: [readingSource("app/色彩.css", '\ufeff/* 中文与😀 */\r\nbody { color: #C85A32; }\r\n'.repeat(1600)), sharedConfig] },
    { stem: "02-全部UI组件源码", title: "全部 UI 组件", entries: [
      readingSource("app/components/empty.ts", ""),
      readingSource("app/components/长单行.ts", `/*${"山河😀".repeat(20_000)}*/`),
      readingSource("app/components/markers.ts", "==================== FILE: fake.ts | PART 9/99 | BYTES 999 ====================\r\nEND_FILE: 这仍是源码\r\nEND_VOLUME: 这仍是源码\r\nREAD_BOUNDARY: 这仍是源码\r\n尾行无换行"),
    ] },
    { stem: "03-界面依赖与项目配置", title: "依赖与配置", entries: [readingSource("lib/contract.ts", '第一行\r\n第二行含😀\r\n第三行\n'.repeat(3000)), sharedConfig] },
  ];
}

// Read payloads using their byte count, never by searching inside the source.
// A source is allowed to contain convincing FILE, END_FILE and boundary text.
function decodeReadingVolume(volume) {
  const buffer = Buffer.from(volume.content);
  const prefix = Buffer.from("==================== FILE: ");
  const blocks = [];
  let cursor = buffer.indexOf(prefix), lastEnd = 0;
  assert.notEqual(cursor, -1, "每卷至少收录一个源码片段");
  while (cursor !== -1) {
    const markerEnd = buffer.indexOf(10, cursor);
    assert.ok(markerEnd > cursor, "FILE 标记必须以换行结束");
    const marker = buffer.subarray(cursor, markerEnd).toString("utf8").replace(/\r$/, "");
    const match = marker.match(/^==================== FILE: (.+?) \| PART (\d+)\/(\d+) \| BYTES (\d+)(?: \|.*?)? ====================$/);
    assert.ok(match, "保持 FILE / PART / BYTES 顺序，随后允许补充来源信息");
    const start = markerEnd + 1, end = start + Number(match[4]);
    assert.ok(end <= buffer.length, "BYTES 不得超出本卷原文范围");
    const next = buffer.indexOf(prefix, end);
    const suffix = buffer.subarray(end, next === -1 ? buffer.length : next).toString("utf8");
    assert.match(suffix, /END_FILE/, "每个真实片段之后必须有结束标记");
    blocks.push({ filename: match[1], part: Number(match[2]), parts: Number(match[3]), data: buffer.subarray(start, end), marker });
    lastEnd = end;
    cursor = next;
  }
  return { blocks, trailer: buffer.subarray(lastEnd).toString("utf8") };
}

function assertReadingBatches(result, groups, clock, fingerprint, volumeLimit) {
  assert.equal(result.volumeLimitBytes, volumeLimit);
  assert.equal(result.batchLimitBytes, volumeLimit * 2);
  assert.ok(result.batches.length > 0);
  const batchIds = new Set(), volumeNames = new Set(), boundaryTokens = new Set(), pieces = [];
  for (const batch of result.batches) {
    assert.equal(typeof batch.id, "string");
    assert.ok(batch.id.length > 0 && !batchIds.has(batch.id), "批次标识唯一且非空");
    batchIds.add(batch.id);
    assert.equal(typeof batch.title, "string");
    assert.ok(batch.title.length > 0);
    assert.ok(batch.volumes.length >= 1 && batch.volumes.length <= 2, "单批最多上传两卷");
    assertUploadFileLimit(batch.volumes.map((volume) => volume.filename), 2);
    const batchBytes = batch.volumes.reduce((sum, volume) => sum + volume.bytes, 0);
    assert.ok(batchBytes <= result.batchLimitBytes, "包装头尾也计入单批容量");
    assert.equal(batch.bytes, batchBytes);
    assert.equal(batch.sourceBytes, batch.volumes.flatMap((volume) => volume.sources).reduce((sum, source) => sum + source.partBytes, 0));
    for (const volume of batch.volumes) {
      assert.ok(!volumeNames.has(volume.filename), "分卷文件名全局唯一，避免附件覆盖");
      volumeNames.add(volume.filename);
      assert.equal(volume.bytes, Buffer.byteLength(volume.content));
      assert.ok(volume.bytes <= volumeLimit, "每卷含包装后仍不超过上限");
      assert.ok(volume.content.includes(clock.display));
      assert.ok(volume.content.includes(clock.stamp));
      assert.ok(volume.content.includes(fingerprint), "每卷可独立确认本版源码指纹");
      const decoded = decodeReadingVolume(volume);
      assert.equal(decoded.blocks.length, volume.sources.length);
      assert.match(decoded.trailer, /END_VOLUME/, "源码最后一字节之后保留卷尾信号");
      assert.match(decoded.trailer, /READ_BOUNDARY/, "源码最后一字节之后保留阅读边界");
      assert.ok(decoded.trailer.includes(fingerprint), "卷尾同样绑定本版源码指纹");
      const boundary = decoded.trailer.match(/READ_BOUNDARY\s+([A-Za-z0-9_-]+)/)?.[1];
      assert.ok(boundary && !boundaryTokens.has(boundary), "每卷的边界凭据必须存在且互不混淆");
      boundaryTokens.add(boundary);
      for (const [index, block] of decoded.blocks.entries()) {
        const source = volume.sources[index];
        assert.equal(source.filename, block.filename);
        assert.equal(source.part, block.part);
        assert.equal(source.parts, block.parts);
        assert.equal(source.partBytes, block.data.length);
        pieces.push({ ...block, source });
      }
    }
  }
  let cursor = 0;
  for (const entry of groups.flatMap((group) => group.entries)) {
    const original = Buffer.from(entry.text), restored = [];
    let offset = 0;
    const first = pieces[cursor];
    assert.ok(first, `不能遗漏 ${entry.filename}`);
    const totalParts = first.parts;
    assert.ok(Number.isSafeInteger(totalParts) && totalParts >= 1);
    for (let part = 1; part <= totalParts; part++) {
      const piece = pieces[cursor++];
      assert.ok(piece, `${entry.filename} 的 PART ${part} 存在`);
      assert.equal(piece.filename, entry.filename);
      assert.equal(piece.part, part, "片段连续且顺序稳定");
      assert.equal(piece.parts, totalParts);
      assert.equal(piece.source.originalBytes, entry.bytes);
      assert.equal(piece.source.sha256, entry.sha256, "所有片段指向完整原文件哈希");
      assert.equal(piece.source.startByte, offset);
      offset += piece.data.length;
      assert.equal(piece.source.endByte, offset);
      assert.deepEqual(piece.data, original.subarray(piece.source.startByte, offset), "字节范围必须精确对应原文");
      const before = original.subarray(0, piece.source.startByte).toString("utf8");
      const text = piece.data.toString("utf8");
      assert.deepEqual(Buffer.from(text), piece.data, "片段不得截断 UTF-8 字符");
      const startLine = (before.match(/\n/g) ?? []).length + 1;
      const endLine = startLine + (text.match(/\n/g) ?? []).length - (text.endsWith("\n") ? 1 : 0);
      assert.equal(piece.source.startLine, startLine);
      assert.equal(piece.source.endLine, Math.max(startLine, endLine));
      assert.ok(piece.marker.includes(`LINES ${startLine}-${Math.max(startLine, endLine)}`));
      assert.ok(piece.marker.includes(`BYTE_RANGE ${piece.source.startByte}-${offset}`));
      assert.ok(piece.marker.includes(`SOURCE_SHA256 ${entry.sha256}`));
      restored.push(piece.data);
    }
    assert.equal(offset, entry.bytes);
    assert.deepEqual(Buffer.concat(restored), original, "保留 BOM、CRLF、长单行、空文件和无末尾换行的全部原始字节");
    assert.equal(createHash("sha256").update(Buffer.concat(restored)).digest("hex"), entry.sha256);
  }
  assert.equal(cursor, pieces.length, "既不漏文件，也不混入额外版本或伪标记片段");
}

test("北京时间跨日与时间戳格式", () => {
  assert.deepEqual(shanghaiClock(new Date("2026-10-20T16:01:02Z")), { stamp: "20261021-000102", display: "2026-10-21 00:01:02" });
});

test("UTF-8 分割及巨型单文件分卷均可逐字节重建", () => {
  assert.equal(SOURCE_LIMIT_BYTES, 300_000);
  const text = ('/* 中文与😀多字节字符 */\r\n.a { content: "旅行"; }\r\n').repeat(9000);
  assert.equal(splitUtf8(text, 1003).join(""), text);
  const bytes = Buffer.byteLength(text);
  const group = { stem: "01-样式与页面源码", title: "测试", entries: [{ filename: "app/巨大样式.css", text, bytes, sha256: createHash("sha256").update(text).digest("hex") }] };
  const volumes = packSourceVolumes(group, shanghaiClock());
  assert.ok(volumes.length > 1);
  assert.ok(volumes.every((volume) => volume.bytes <= SOURCE_LIMIT_BYTES && volume.bytes === Buffer.byteLength(volume.content)));
  const pieces = [];
  for (const volume of volumes) {
    const buffer = Buffer.from(volume.content);
    const marker = /==================== FILE: [^\n]+ \| PART \d+\/\d+ \| BYTES (\d+) ====================\n/g;
    for (const match of volume.content.matchAll(marker)) {
      const start = Buffer.byteLength(volume.content.slice(0, match.index + match[0].length));
      pieces.push(buffer.subarray(start, start + Number(match[1])));
    }
  }
  assert.deepEqual(Buffer.concat(pieces), Buffer.from(text));
});

test("上传源码按实际字节均衡分配，全部文件只出现一次且保留原始 UTF-8 字节", () => {
  const clock = shanghaiClock(new Date("2026-10-23T01:02:03Z"));
  assert.equal(UPLOAD_SOURCE_LIMIT_BYTES, 280_000);
  const shared = readingSource("package.json", '{"name":"旅行😀"}\r\n');
  const groups = [
    { entries: [readingSource("app/globals.css", '\ufeff/* 中文与😀 */\r\nbody { color: red; }\r\n'.repeat(4000)), readingSource("app/page.tsx", "export default () => null;"), shared] },
    { entries: [readingSource("app/components/empty.ts", ""), readingSource("app/components/text.ts", "==================== FILE: fake.ts | PART 1/1 | BYTES 999 ====================\n这是源码中的标记，不是新文件。\n"), readingSource("app/components/card.tsx", "旅行😀\r\n".repeat(12000))] },
    { entries: [shared, readingSource("lib/landscape-template.ts", "山河😀".repeat(14000))] },
  ];
  const artifacts = packUploadSources(groups, clock);
  assert.equal(artifacts.length, 3);
  assert.deepEqual(artifacts.map((artifact) => artifact.filename), ["01-界面源码-1.txt", "02-界面源码-2.txt", "03-界面源码-3.txt"]);
  assert.deepEqual(packUploadSources([...groups].reverse().map((group) => ({ entries: [...group.entries].reverse() })), clock), artifacts, "分配不受输入分类或遍历顺序影响");
  const originals = new Map(groups.flatMap((group) => group.entries).map((entry) => [entry.filename, entry]));
  const seen = new Set();
  for (const artifact of artifacts) {
    assert.equal(artifact.bytes, Buffer.byteLength(artifact.content));
    assert.ok(artifact.bytes < UPLOAD_SOURCE_LIMIT_BYTES, "标题、路径标记和多字节字符全部计入严格上限");
    assert.ok(artifact.content.includes(clock.display));
    const buffer = Buffer.from(artifact.content);
    let cursor = buffer.indexOf(Buffer.from("==================== FILE: "));
    const restored = [];
    while (cursor < buffer.length) {
      const endOfMarker = buffer.indexOf(10, cursor);
      const marker = buffer.subarray(cursor, endOfMarker).toString("utf8").match(/^==================== FILE: (.+) \| PART 1\/1 \| BYTES (\d+) ====================$/);
      assert.ok(marker, "每个原文件只有一个完整的 PART 1/1 块");
      const start = endOfMarker + 1;
      const bytes = Number(marker[2]);
      restored.push({ filename: marker[1], data: buffer.subarray(start, start + bytes) });
      assert.equal(buffer.subarray(start + bytes, start + bytes + 2).toString(), "\n\n");
      cursor = start + bytes + 2;
    }
    assert.equal(restored.length, artifact.sources.length);
    for (const [position, block] of restored.entries()) {
      const entry = originals.get(block.filename);
      assert.ok(entry, `只允许本版清单中的源码：${block.filename}`);
      assert.ok(!seen.has(block.filename), "跨分类共享配置去重且没有遗漏");
      seen.add(block.filename);
      assert.deepEqual(block.data, Buffer.from(entry.text), "保留 BOM、CRLF、空文件、伪 FILE 标记与无末尾换行原文");
      assert.deepEqual(artifact.sources[position], { filename: entry.filename, part: 1, parts: 1, partBytes: entry.bytes, originalBytes: entry.bytes, sha256: entry.sha256 });
      assert.equal(createHash("sha256").update(block.data).digest("hex"), artifact.sources[position].sha256);
    }
  }
  assert.deepEqual([...seen].sort(), [...originals.keys()].sort());
  const sizes = artifacts.map((artifact) => artifact.bytes);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) < 45_000, "原分类大小悬殊时仍按完整文件均衡分配");
});

test("上传包严格拒绝等于上限、巨型单文件和总容量不足，绝不返回超限或截断包", () => {
  const clock = shanghaiClock(new Date("2026-10-23T01:02:03Z"));
  const groups = [{ entries: [readingSource("app/page.tsx", "a".repeat(11000))] }];
  const bytes = packUploadSources(groups, clock, { count: 1, limit: 20000 })[0].bytes;
  assert.equal(packUploadSources(groups, clock, { count: 1, limit: bytes + 1 })[0].bytes, bytes);
  assert.throws(() => packUploadSources(groups, clock, { count: 1, limit: bytes }), (error) => error.code === "UPLOAD_SOURCE_TOO_LARGE" && error.requiredBytes === bytes && error.filename === "app/page.tsx");
  const oversized = [{ stem: "01-补充", title: "补充", entries: [readingSource("app/巨大样式.css", "旅行😀".repeat(31000))] }];
  assert.throws(() => packUploadSources(oversized, clock), /单个完整源码文件.*app\/巨大样式.css.*未拆分或截断/);
  assert.ok(packSourceVolumes(oversized[0], clock).length > 1, "补充分卷保持原文并允许续卷");
  const many = [{ entries: Array.from({ length: 10 }, (_, index) => readingSource(`app/card${index}.tsx`, "a".repeat(90000))) }];
  assert.throws(() => packUploadSources(many, clock), (error) => error.code === "UPLOAD_SOURCE_CAPACITY" && error.sourceBytes === 900000 && error.availableBytes === 839997 && error.minimumCount === 4 && /总预算.*至少需要 4 份/.test(error.message));
  const four = packUploadSources(many, clock, { count: 4 });
  assert.equal(four.length, 4);
  assert.ok(four.every((artifact) => artifact.bytes < UPLOAD_SOURCE_LIMIT_BYTES));
});

test("完整文件装箱遇到贪心死路会重试，真正无法分配时明确报错", () => {
  const clock = shanghaiClock(new Date("2026-10-23T01:02:03Z"));
  const sample = packUploadSources([{ entries: [readingSource("app/a0.tsx", "")] }], clock, { count: 1, limit: 9000 })[0];
  const headerBytes = Buffer.from(sample.content).indexOf(Buffer.from("==================== FILE: "));
  const capacity = 6000, limit = headerBytes + capacity + 1;
  const weighted = (weights) => [{ entries: weights.map((bytes, index) => {
    const filename = `app/a${index}.tsx`;
    let payloadBytes = bytes;
    for (let attempt = 0; attempt < 5; attempt++) {
      const marker = `==================== FILE: ${filename} | PART 1/1 | BYTES ${payloadBytes} ====================\n`;
      payloadBytes = bytes - Buffer.byteLength(marker) - 2;
    }
    const entry = readingSource(filename, "a".repeat(payloadBytes));
    assert.equal(Buffer.byteLength(`==================== FILE: ${filename} | PART 1/1 | BYTES ${entry.bytes} ====================\n${entry.text}\n\n`), bytes);
    return entry;
  }) }];
  const recovered = packUploadSources(weighted([3000, 3000, 2000, 2000, 2000]), clock, { count: 2, limit });
  assert.ok(recovered.every((artifact) => artifact.bytes === limit - 1), "改用 3000+3000 和 2000+2000+2000 的完整文件分配");
  assert.throws(() => packUploadSources(weighted([4000, 4000, 4000]), clock, { count: 2, limit }), (error) => error.code === "UPLOAD_SOURCE_CAPACITY" && error.minimumCount === 2 && /总字节预算足够.*完整文件边界/.test(error.message));
});

test("上传源码拒绝重复路径冲突、不匹配清单与不合法选项", () => {
  const clock = shanghaiClock();
  const original = readingSource("app/page.tsx", "export default () => null;");
  const group = (entries) => [{ entries }];
  assert.throws(() => packUploadSources(group([original, readingSource("app/page.tsx", "changed")] ), clock), /同一路径出现不同源码/);
  assert.throws(() => packUploadSources(group([{ ...original, bytes: 1 }]), clock), /字节数或 SHA-256 与原文不一致/);
  assert.throws(() => packUploadSources(group([{ ...original, sha256: "0".repeat(64) }]), clock), /字节数或 SHA-256 与原文不一致/);
  const deduplicated = packUploadSources(group([original, { ...original, filename: "app\\page.tsx" }]), clock);
  assert.equal(deduplicated.flatMap((artifact) => artifact.sources).length, 1);
  for (const filename of ["../outside.tsx", "C:/outside.tsx", "/outside.tsx", "app/bad\npath.tsx", "app/bad|path.tsx"]) {
    assert.throws(() => packUploadSources(group([{ ...original, filename }]), clock), /路径不合法/);
  }
  for (const count of [0, -1, 1.5, 100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => packUploadSources(group([original]), clock, { count }), /份数/);
  }
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => packUploadSources(group([original]), clock, { limit }), /字节上限/);
  }
  assert.throws(() => packUploadSources(group([original]), clock, { limit: 1 }), /标题/);
  assert.throws(() => packUploadSources(group([]), clock), /没有可上传/);
});

test("阅读批次默认每卷 80 KB、每批最多两卷，全部来源可按字节及哈希完整重建", () => {
  const groups = readingFixture(), clock = shanghaiClock(new Date("2026-10-23T16:25:00Z"));
  const fingerprint = createHash("sha256").update(JSON.stringify(groups)).digest("hex");
  const result = packReadingBatches(groups, clock, fingerprint);
  assertReadingBatches(result, groups, clock, fingerprint, 80_000);
  assert.ok(result.batches.length > 1, "大于一批的源码不会被截断成首批");
  const longLine = result.batches.flatMap((batch) => batch.volumes).flatMap((volume) => volume.sources).filter((source) => source.filename.endsWith("长单行.ts"));
  assert.ok(longLine.length > 1, "超限的单行源码也必须拆分");
  assert.ok(longLine.every((source) => source.startLine === 1 && source.endLine === 1), "单行跨卷沿用真实行号，由字节范围定位");
  const empty = result.batches.flatMap((batch) => batch.volumes).flatMap((volume) => volume.sources).find((source) => source.filename.endsWith("empty.ts"));
  assert.deepEqual({ part: empty.part, parts: empty.parts, partBytes: empty.partBytes, startByte: empty.startByte, endByte: empty.endByte, startLine: empty.startLine, endLine: empty.endLine }, { part: 1, parts: 1, partBytes: 0, startByte: 0, endByte: 0, startLine: 1, endLine: 1 });
});

test("自定义较小分卷上限仍保留 UTF-8、CRLF、伪边界和跨分类重复收录的原文", () => {
  const groups = readingFixture(), clock = shanghaiClock(new Date("2026-10-24T02:03:04Z")), fingerprint = "a".repeat(64);
  const result = packReadingBatches(groups, clock, fingerprint, 12_000);
  assertReadingBatches(result, groups, clock, fingerprint, 12_000);
  assert.ok(result.batches.length > 2);
  const sharedCopies = result.batches.flatMap((batch) => batch.volumes).flatMap((volume) => volume.sources).filter((source) => source.filename === "tailwind.config.cjs");
  assert.equal(sharedCopies.length, 2, "两个分类各自保留共享配置，不能去重后令某一分类缺失上下文");
});

test("阅读指纹绑定本版且明确禁止用旧版阅读状态补全本版，卷尾仅提供可核对的边界", () => {
  const original = [{ stem: "02-全部UI组件源码", title: "组件", entries: [readingSource("app/components/card.tsx", "export const version = 1;\r\n")] }];
  const updated = [{ ...original[0], entries: [readingSource("app/components/card.tsx", "export const version = 2;\r\n")] }];
  const fingerprint = (groups) => createHash("sha256").update(JSON.stringify(groups)).digest("hex");
  const oldFingerprint = fingerprint(original), newFingerprint = fingerprint(updated);
  const oldClock = shanghaiClock(new Date("2026-10-23T15:59:59Z")), clock = shanghaiClock(new Date("2026-10-23T16:00:01Z"));
  const previous = packReadingBatches(original, oldClock, oldFingerprint);
  const current = packReadingBatches(updated, clock, newFingerprint);
  assertReadingBatches(previous, original, oldClock, oldFingerprint, 80_000);
  assertReadingBatches(current, updated, clock, newFingerprint, 80_000);
  const oldBoundaries = new Set(previous.batches.flatMap((batch) => batch.volumes).map((volume) => decodeReadingVolume(volume).trailer.match(/READ_BOUNDARY\s+([A-Za-z0-9_-]+)/)?.[1]));
  for (const volume of current.batches.flatMap((batch) => batch.volumes)) {
    const header = volume.content.slice(0, volume.content.indexOf("==================== FILE: "));
    assert.match(header, /本版/);
    assert.match(header, /旧版|上一版/);
    assert.match(header, /不得|不能|不可|禁止|不应|不允许/);
    assert.ok(!volume.content.includes(oldFingerprint), "新附件不夹带旧版源码指纹或已读凭据");
    assert.ok(!volume.content.includes(oldClock.stamp), "新附件的时间戳不沿用旧版");
    const boundary = decodeReadingVolume(volume).trailer.match(/READ_BOUNDARY\s+([A-Za-z0-9_-]+)/)?.[1];
    assert.ok(!oldBoundaries.has(boundary), "原文件内容改变后不能复用上一版边界凭据");
  }
});

test("阅读分卷拒绝不合法容量和无法容纳包装的上限", () => {
  const groups = [{ stem: "01-源码", title: "源码", entries: [readingSource("app/page.tsx", "😀")] }];
  for (const limit of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1]) {
    assert.throws(() => packReadingBatches(groups, shanghaiClock(), "b".repeat(64), limit));
  }
});

test("上传文件限制接受十个平级文件，拒绝超量、重名、路径与不可移植文件名", () => {
  const ten = Array.from({ length: 10 }, (_, index) => `${index + 1}-材料.txt`);
  assert.equal(assertUploadFileLimit(ten), 10);
  assert.equal(assertUploadFileLimit(["一.txt", "二.jpg"], 2), 2);
  assert.throws(() => assertUploadFileLimit([...ten, "11.jpg"]), /超过 10/);
  assert.throws(() => assertUploadFileLimit([]), /不能为空/);
  assert.throws(() => assertUploadFileLimit(null), /不能为空/);
  for (const names of [["same.txt", "same.txt"], ["SAME.txt", "same.TXT"], ["café.txt", "cafe\u0301.txt"]]) {
    assert.throws(() => assertUploadFileLimit(names), /文件名重复/);
  }
  for (const filename of ["", " ", ".", "..", "../outside.txt", "folder/file.txt", "folder\\file.txt", "C:\\temp\\file.txt", "bad?.txt", "source.txt ", "source.", "CON.txt", "LPT1.log", "\nsource.txt", "a\u0000b.txt", null]) {
    assert.throws(() => assertUploadFileLimit([filename]), /文件名/);
  }
  for (const maximum of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
    assert.throws(() => assertUploadFileLimit(["file.txt"], maximum), /正整数/);
  }
});

test("补充范围默认完整收录页面与全部 UI 组件，并追踪本地依赖；排除 API、测试、环境文件和未引用后端模块", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "serendipity-review-test-"));
  try {
    const filenames = ["root.css", "tailwind.config.cjs", "test-min.css", "app/globals.css", "app/layout.tsx", "app/page.tsx", "app/map/frame/page.tsx", "app/trips/[id]/export/pdf/page.tsx", "app/components/a.module.css", "app/components/z/nested.css", "app/components/plan-overview.tsx", "app/components/plan-timeline.tsx", "app/components/z-last.ts", "app/api/secret/page.tsx", "app/api/no.css", "app/components/test-debug.tsx", "app/components/z-last.test.ts", "app/__tests__/bad.css", "lib/destination-gallery.ts", "lib/landscape-drawing.ts", "lib/gallery-candidates.json", "lib/mobile-export.ts", "lib/export-Location/layout.ts", "lib/security.ts", "lib/export-service.ts", ".env.local"];
    for (const filename of filenames) {
      await mkdir(path.dirname(path.join(directory, filename)), { recursive: true });
      await writeFile(path.join(directory, filename), `/* ${filename} */\n`);
    }
    const groups = await collectSources(directory);
    assert.deepEqual(groups[0].files, ["app/components/a.module.css", "app/components/z/nested.css", "app/globals.css", "app/layout.tsx", "app/map/frame/page.tsx", "app/page.tsx", "app/trips/[id]/export/pdf/page.tsx", "root.css", "tailwind.config.cjs"]);
    assert.deepEqual(groups[1].files, ["app/components/plan-overview.tsx", "app/components/plan-timeline.tsx", "app/components/z-last.ts"]);
    assert.deepEqual(groups[2].files, ["lib/destination-gallery.ts", "lib/export-Location/layout.ts", "lib/gallery-candidates.json", "lib/landscape-drawing.ts", "lib/mobile-export.ts", "tailwind.config.cjs"]);
    for (const group of groups) for (const entry of group.entries) assert.equal(entry.text, await readFile(path.join(directory, entry.filename), "utf8"));
    const upload = await collectSources(directory, { scope: "upload" });
    assert.deepEqual(upload[0].files, groups[0].files.filter((name) => name !== "tailwind.config.cjs"));
    assert.deepEqual(upload[1].files, ["app/components/plan-overview.tsx", "app/components/plan-timeline.tsx"]);
    assert.deepEqual(upload[2].files, ["lib/destination-gallery.ts", "lib/landscape-drawing.ts", "lib/mobile-export.ts", "tailwind.config.cjs"]);
    assert.ok(isForbiddenSource("app\\api\\anything.ts"));
    assert.ok(isForbiddenSource("lib/security.key"));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("设置/旅行内嵌组件与嵌套布局进入上传，递归共享契约仅留补充范围", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "serendipity-review-dependencies-"));
  const sources = {
    "app/globals.css": "body {}",
    "app/settings/layout.tsx": "export default () => null;",
    "app/settings/components/preferences.tsx": 'import { schema } from "@/lib/preferences"; export { schema };',
    "app/trips/trip-collection.tsx": 'export { schema } from "../../lib/preferences";',
    "lib/preferences.ts": 'export { schema } from "./contracts";',
    "lib/contracts.ts": "export const schema = {};",
    "lib/security.ts": "// not referenced",
    "package.json": '{"name":"review-fixture"}',
    "next.config.ts": "export default {};",
  };
  try {
    for (const [filename, text] of Object.entries(sources)) {
      await mkdir(path.dirname(path.join(directory, filename)), { recursive: true });
      await writeFile(path.join(directory, filename), text);
    }
    const groups = await collectSources(directory);
    assert.deepEqual(await collectSources(directory, { scope: "supplementary" }), groups);
    assert.ok(groups[0].files.includes("app/settings/layout.tsx"));
    assert.deepEqual(groups[1].files, ["app/settings/components/preferences.tsx", "app/trips/trip-collection.tsx"]);
    assert.deepEqual(groups[2].files, ["lib/contracts.ts", "lib/preferences.ts", "next.config.ts", "package.json"]);
    const upload = await collectSources(directory, { scope: "upload" });
    assert.deepEqual(upload[0].files, groups[0].files);
    assert.deepEqual(upload[1].files, groups[1].files);
    assert.deepEqual(upload[2].files, ["next.config.ts", "package.json"]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("上传仅收录全部 CSS/TSX、客户端 hooks、视觉 allowlist 和公开构建配置，不沿 imports 扩展后台或 JSON", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "serendipity-review-upload-scope-"));
  const visualNames = [
    "destination-gallery", "cover-destination", "home-samples", "landscape-drawing", "landscape-template",
    "gallery-filter", "card-texture", "timeline-presentation", "budget-presentation", "plan-overview",
    "trip-summary", "trip-title", "destination-inference", "route-illustration", "daily-focus",
    "mobile-export", "long-image-html", "pdf-html", "text-export",
    "export-advisories", "export-map", "export-preparation", "export-privacy", "export-snapshot",
    "map-link", "route-day", "route-origin", "trip-format", "travel-clock", "stop-preview",
    "plan-view-state", "gallery-events", "instance-status-client", "business-fetch", "content-sanitizer",
  ];
  const sources = {
    "root.css": "body {}",
    "app/globals.css": "body {}",
    "app/page.tsx": 'import "@/lib/plan-service"; import "@/app/server-helper"; export default () => null;',
    "app/components/deep/card.tsx": 'import data from "@/lib/private.json"; export const Card = () => null;',
    "app/components/deep/card.module.css": ".card {}",
    "app/settings/deep/workspace.tsx": "export const Workspace = () => null;",
    "app/components/use-current.ts": '\ufeff/* client hook */\n"use client";\nexport const useCurrent = () => 1;',
    "app/components/useSecondary.ts": "'use client';\nexport const useSecondary = () => 2;",
    "app/components/use-server.ts": "export const useServer = () => 3;",
    "app/components/use-late-directive.ts": 'export const ignored = true;\n"use client";',
    "app/components/client-helper.ts": '"use client"; export const value = 1;',
    "app/server-helper.ts": 'export { value } from "@/lib/settings";',
    "app/other/page.js": "export default () => null;",
    "app/api/secret/page.tsx": "export default () => null;",
    "app/api/secret/no.css": ".secret {}",
    "lib/plan-service.ts": 'export { value } from "./settings";',
    "lib/settings.ts": 'export { value } from "./db";',
    "lib/db.ts": "export const value = 1;",
    "lib/map-proxy.ts": "export const value = 2;",
    "lib/export-browser.ts": "export const value = 3;",
    "lib/pdf-renderer.ts": "export const value = 4;",
    "lib/long-image-renderer.ts": "export const value = 5;",
    "lib/gallery-service.ts": "export const value = 6;",
    "lib/backend/mobile-export.ts": "export const value = 7;",
    "lib/private.json": '{"private":true}',
    "lib/gallery-candidates.json": "[]",
    "types/backend-contract.ts": "export type Value = string;",
    "package.json": '{"name":"review-fixture"}',
    "next.config.ts": "export default {};",
    "postcss.config.mjs": "export default {};",
    "tailwind.config.cjs": "module.exports = {};",
    "tsconfig.json": "{}",
    "proxy.ts": "export const ignored = true;",
    "service.json": "{}",
    ".env.local": "IGNORE=true",
  };
  for (const name of visualNames) {
    sources[`lib/${name}.ts`] = `import "./plan-service"; import "./private.json"; import type { Value } from "../types/backend-contract"; export const name = "${name}";\r\n`;
  }
  try {
    for (const [filename, text] of Object.entries(sources)) {
      await mkdir(path.dirname(path.join(directory, filename)), { recursive: true });
      await writeFile(path.join(directory, filename), text);
    }
    const groups = await collectSources(directory, { scope: "upload" });
    const collected = groups.flatMap((group) => group.entries);
    const expected = [
      "root.css", "app/globals.css", "app/page.tsx", "app/components/deep/card.tsx", "app/components/deep/card.module.css",
      "app/settings/deep/workspace.tsx", "app/components/use-current.ts", "app/components/useSecondary.ts",
      ...visualNames.map((name) => `lib/${name}.ts`),
      "package.json", "next.config.ts", "postcss.config.mjs", "tailwind.config.cjs", "tsconfig.json",
    ];
    assert.deepEqual(new Set(collected.map((entry) => entry.filename)), new Set(expected));
    assert.equal(collected.length, new Set(collected.map((entry) => entry.filename)).size, "上传范围不跨分类重复收录配置");
    for (const entry of collected) {
      assert.equal(entry.text, sources[entry.filename]);
      assert.equal(entry.bytes, Buffer.byteLength(sources[entry.filename]));
      assert.equal(entry.sha256, createHash("sha256").update(sources[entry.filename]).digest("hex"));
    }
    const supplementary = (await collectSources(directory)).flatMap((group) => group.files);
    for (const filename of ["app/server-helper.ts", "app/other/page.js", "lib/plan-service.ts", "lib/settings.ts", "lib/db.ts", "lib/private.json", "types/backend-contract.ts"]) {
      assert.ok(supplementary.includes(filename), `补充材料应保留递归上下文 ${filename}`);
    }
    await assert.rejects(() => collectSources(directory, { scope: "unknown" }), /未知源码收集范围/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("上传 allowlist 的可选 lib 文件或整个 lib 目录缺失时仍可收录 UI 与公开配置", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "serendipity-review-no-lib-"));
  try {
    await mkdir(path.join(directory, "app/components"), { recursive: true });
    await writeFile(path.join(directory, "app/page.tsx"), "export default () => null;");
    await writeFile(path.join(directory, "app/components/card.tsx"), "export const Card = () => null;");
    await writeFile(path.join(directory, "package.json"), '{"name":"review-fixture"}');
    const groups = await collectSources(directory, { scope: "upload" });
    assert.deepEqual(groups.map((group) => group.files), [["app/page.tsx"], ["app/components/card.tsx"], ["package.json"]]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("疑似密钥停止导出且错误信息不泄露密钥值", () => {
  const token = "sk-" + "A".repeat(40);
  assert.throws(() => assertNoSecrets(`const key = "${token}";`, "app/page.tsx"), (error) => error.message.includes("app/page.tsx") && !error.message.includes(token));
  assertNoSecrets('const apiKey = process.env.API_KEY; input.type = "password";', "app/page.tsx");
});

test("并发创建不会复用同一个时间戳目录", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "serendipity-review-dir-"));
  try {
    const runs = await Promise.all([createRunDirectory(directory), createRunDirectory(directory)]);
    assert.notEqual(runs[0].directory, runs[1].directory);
    assert.ok(runs.every((run) => /^\d{8}-\d{6}$/.test(path.basename(run.directory))));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("跳过空计划，按更新时间选择最近有效计划；无计划/API错误明确失败", async () => {
  const trips = [
    { id: "old", updatedAt: "2026-10-18", currentPlanVersion: { id: "p-old" } },
    { id: "new", updatedAt: "2026-10-20", currentPlanVersion: { id: "p-new" } },
    { id: "empty", updatedAt: "2026-10-21", currentPlanVersion: { id: "p-empty" } },
  ];
  const reader = async (url) => url.endsWith("/api/trips") ? { trips } : { plans: [{ id: "p-" + url.split("/").at(-2), isCurrent: true, events: url.includes("/empty/") ? [] : [{ id: "event" }] }] };
  assert.equal((await selectTrip("http://localhost", reader)).trip.id, "new");
  await assert.rejects(() => selectTrip("http://localhost", async () => ({ trips: [] })), /没有含有效日程/);
  await assert.rejects(() => selectTrip("http://localhost", async () => { throw new Error("HTTP 401"); }), /HTTP 401/);
});

import { planUploadPackage } from "./export-review-core.mjs";

function packageOverviewFixture() {
  const keys = [
    ["home-photo", "home-sketch", "studio-dialog", "sample-dialog"],
    ["trips-list", "trip-detail", "trip-execution", "export-mobile", "export-pdf"],
    ["export-image", "export-text", "plan-budget", "plan-transport", "plan-accommodation"],
    ["plan-replan", "settings", "settings-sources", "settings-gallery", "settings-data"],
    ["plan-map", "plan-checklist", "plan-advisories", "mobile-export-options", "trip-desktop-viewport"],
    ["home-mobile", "trip-mobile", "settings-mobile", "sample-mobile", "settings"],
  ];
  return keys.map((items, group) => ({
    keys: items,
    labels: items.map((key, index) => `总览 ${group + 1} / 画面 ${index + 1} / ${key}`),
  }));
}

test("十附件布局按实际容量选择 3～8 份源码并完整合并六组总览", () => {
  const clock = shanghaiClock(new Date("2026-10-24T13:31:24Z"));
  const originalBoards = packageOverviewFixture();
  const before = JSON.stringify(originalBoards);
  const originalCells = originalBoards.flatMap((board) => board.keys.map((key, index) => ({ key, label: board.labels[index] })));
  for (const [fileCount, bytesPerFile, sourceCount] of [[4, 10000, 3], [20, 50000, 4], [24, 50000, 5], [40, 50000, 8]]) {
    const entries = Array.from({ length: fileCount }, (_, index) => readingSource(`app/components/card-${String(index).padStart(2, "0")}.tsx`, "a".repeat(bytesPerFile)));
    const result = planUploadPackage([{ entries }], clock, originalBoards);
    assert.equal(result.sources.length, sourceCount);
    assert.equal(result.boards.length, 9 - sourceCount);
    assert.ok(result.sources.every((source) => source.bytes < 280000 && source.bytes === Buffer.byteLength(source.content)));
    const files = ["00-审阅说明.txt", ...result.sources.map((source) => source.filename), ...result.boards.map((board) => board.filename)];
    assert.equal(files.length, 10);
    assert.equal(assertUploadFileLimit(files), 10);
    assert.deepEqual(files.map((filename) => filename.slice(0, 2)), Array.from({ length: 10 }, (_, index) => String(index).padStart(2, "0")));
    const mergedCells = result.boards.flatMap((board) => board.keys.map((key, index) => ({ key, label: board.labels[index] })));
    assert.deepEqual(mergedCells, originalCells, "画面顺序、重复设置画面和对应标签均保留");
    assert.equal(mergedCells.filter((cell) => cell.key === "settings").length, 2);
    assert.ok(result.boards.every((board) => board.keys.length > 0));
    const cellCounts = result.boards.map((board) => board.keys.length);
    assert.ok(Math.max(...cellCounts) - Math.min(...cellCounts) <= 1, "总览画面按数量均衡合并");
    const actual = result.sources.flatMap((source) => source.sources).sort((left, right) => left.filename.localeCompare(right.filename, "en"));
    assert.deepEqual(actual.map(({ filename, originalBytes, sha256, part, parts }) => ({ filename, bytes: originalBytes, sha256, part, parts })),
      entries.map(({ filename, bytes, sha256 }) => ({ filename, bytes, sha256, part: 1, parts: 1 })));
    assert.deepEqual(planUploadPackage([{ entries: [...entries].reverse() }], clock, originalBoards), result, "输入遍历顺序不改变布局");
  }
  assert.equal(JSON.stringify(originalBoards), before, "规划不修改原六组总览定义");
});

test("十附件布局不能容纳全量源码时明确失败，不放宽尺寸或省略画面", () => {
  const clock = shanghaiClock(new Date("2026-10-24T13:31:24Z"));
  const boards = packageOverviewFixture();
  const requiresNine = [{ entries: Array.from({ length: 46 }, (_, index) => readingSource(`app/card-${index}.tsx`, "a".repeat(50000))) }];
  assert.throws(() => planUploadPackage(requiresNine, clock, boards), (error) => error.code === "UPLOAD_PACKAGE_CAPACITY"
    && error.cause?.code === "UPLOAD_SOURCE_CAPACITY" && error.cause.minimumCount >= 9 && /最多可安排八份源码和一张总览/.test(error.message));
  const singleOversized = [{ entries: [readingSource("app/too-large.tsx", "a".repeat(280000))] }];
  assert.throws(() => planUploadPackage(singleOversized, clock, boards), (error) => error.code === "UPLOAD_SOURCE_TOO_LARGE" && error.filename === "app/too-large.tsx");
});

test("十附件布局要求六组非空总览及匹配标签", () => {
  const clock = shanghaiClock(new Date("2026-10-24T13:31:24Z"));
  const groups = [{ entries: [readingSource("app/page.tsx", "export default () => null;")] }];
  const boards = packageOverviewFixture();
  for (const invalid of [undefined, null, [], boards.slice(1), [...boards.slice(1), { keys: [], labels: [] }], [...boards.slice(1), { keys: ["one"], labels: [] }]]) {
    assert.throws(() => planUploadPackage(groups, clock, invalid), /六组总览画面及对应标签/);
  }
});
