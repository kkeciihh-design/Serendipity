// Stable review hooks are a UI contract, independent of CSS and translated copy.
// Only declared disclosures that contain the requested control may be opened.
import { setTimeout as delay } from "node:timers/promises";

const timeout = 6000;
export const review = (scope, name) => scope.locator(`[data-review=${JSON.stringify(name)}]`);

// Browser-only fixture for screenshot coverage. Never send model/apply requests.
export async function openReviewRefinementPreview(page, plan) {
  const before = plan.events.find(event => event.type === "activity");
  if (!before) throw new Error("所选计划缺少活动，无法展示室内确认演示。");
  const after = { ...before, title: "城市博物馆室内展览（审阅演示）", locationName: "城市博物馆",
    exposure: "indoor", exposureSource: { kind: "model_suggested", quote: "审阅演示：展厅位于馆内，需用户核对实际开放区域。" } };
  const endpoint = `**/api/trips/${encodeURIComponent(plan.tripId)}/replan`;
  const actions = [];
  const handler = async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { canUndo: false, candidate: null } });
    const body = route.request().postDataJSON();
    actions.push(body.action);
    if (body.action !== "preview") return route.fulfill({ status: 409, json: { error: "审阅演示禁止提交计划。" } });
    return route.fulfill({ json: { candidate: {
      id: "review-indoor-preview", revision: 0, status: "preview", kind: "replan", reason: "审阅演示", goal: null,
      baseVersion: plan.versionNumber, editRevision: plan.editRevision ?? 0, requestRevision: body.expectedRequestRevision,
      goalReview: { status: "needs_confirmation", confirmationEventIds: [after.id], replacementEventIds: [after.id], warnings: ["这是界面审阅演示，未调用模型或改动旅行计划。"] },
      summary: { removed: [before.title], added: [after.title] }, changes: [{ eventId: after.id, before, after }],
      plan: { ...plan, events: plan.events.map(event => event.id === after.id ? after : event) },
      verifiedAt: new Date().toISOString(), validUntil: new Date(Date.now() + 3600_000).toISOString(),
    } } });
  };
  await page.route(endpoint, handler);
  try {
    const dock = review(page, "refinement-dock");
    await dock.getByRole("textbox").fill("下雨改室内");
    await dock.locator('button[type="submit"]').click();
    const preview = review(dock, "refinement-confirmation");
    await preview.waitFor({ state: "visible", timeout });
    if (actions.join() !== "preview" || await preview.getByRole("checkbox").isChecked() ||
        !await preview.getByRole("button", { name: "确认并应用", exact: true }).isDisabled()) {
      throw new Error("室内待确认演示未停在用户确认边界。");
    }
    return { preview, dispose: () => page.unroute(endpoint, handler) };
  } catch (error) { await page.unroute(endpoint, handler); throw error; }
}

// Full-page capture releases functional fixed controls into normal flow.
// Decorative backgrounds must stay out of flow or they displace the page.
export async function prepareReviewDecorations(page) {
  await page.locator('[aria-hidden="true"]').evaluateAll(elements => {
    for (const element of elements) {
      if (!(element instanceof globalThis.HTMLElement)) continue;
      const style = globalThis.getComputedStyle(element);
      if (style.position !== "fixed" || style.pointerEvents !== "none") continue;
      element.style.setProperty("position", "absolute", "important");
      element.style.setProperty("inset", "0", "important");
    }
  });
}

export async function reviewStep(name, operation) {
  try { return await operation(); }
  catch (cause) {
    if (cause.code === "REVIEW_UI_INCOMPATIBLE") throw cause;
    throw Object.assign(new Error(`界面兼容检查未通过：${name}。${cause.message.split("\n")[0]}`, { cause }), { code: "REVIEW_UI_INCOMPATIBLE", step: name });
  }
}

export async function revealReviewControl(control, name) {
  return reviewStep(name, async () => {
    await control.waitFor({ state: "attached", timeout });
    const page = control.page();
    for (let attempt = 0; attempt < 12; attempt++) {
      if (await control.isVisible()) return control;
      let expanded = false;
      for (const details of await control.locator("xpath=ancestor::details[not(@open)]").all()) {
        const summary = details.locator("xpath=./summary");
        if (await summary.isVisible()) {
          await summary.click({ timeout });
          expanded = true;
          break;
        }
      }
      if (expanded) continue;
      const controlledIds = await control.evaluate(element => {
        // Work from the outermost ancestor in case disclosures are nested.
        const ancestors = [];
        for (let node = element; node; node = node.parentElement) if (node.id) ancestors.unshift(node.id);
        return ancestors.filter(id => Array.from(document.querySelectorAll('button[aria-expanded="false"][aria-controls]'))
          .some(button => button.getAttribute("aria-controls").split(/\s+/).includes(id)));
      });
      for (const id of controlledIds) {
        const disclosure = page.locator(`button[aria-expanded="false"][aria-controls~=${JSON.stringify(id)}]`);
        if (await disclosure.isVisible()) {
          await disclosure.click({ timeout });
          expanded = true;
          break;
        }
      }
      if (!expanded) break;
    }
    await control.waitFor({ state: "visible", timeout });
    return control;
  });
}

export async function clickReviewControl(control, name) {
  return reviewStep(name, async () => {
    await revealReviewControl(control, name);
    // Never force-click a hidden/disabled control or invoke application handlers.
    await control.click({ timeout });
  });
}

export async function waitReviewAttribute(control, attribute, value, name) {
  return reviewStep(name, async () => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (await control.getAttribute(attribute) === value) return;
      await delay(80);
    }
    throw new Error(`控件没有进入 ${attribute}=${value} 状态。`);
  });
}

export async function selectReviewTab(tab, name) {
  return reviewStep(name, async () => {
    await clickReviewControl(tab, name);
    await waitReviewAttribute(tab, "aria-selected", "true", name);
    const id = await tab.getAttribute("aria-controls");
    if (!id || /\s/.test(id)) throw new Error("页签缺少唯一的 aria-controls 目标。");
    const panel = tab.page().locator(`[id=${JSON.stringify(id)}]`);
    await panel.waitFor({ state: "visible", timeout });
    await panel.locator("[data-review-loading]:visible").first().waitFor({ state: "hidden", timeout: 45_000 });
    return panel;
  });
}

export async function openReviewStudio(page) {
  await clickReviewControl(review(page, "open-studio"), "首页 → 灵感造景入口 [data-review=open-studio]");
  const dialog = review(page, "studio-dialog");
  await reviewStep("灵感造景弹窗 [data-review=studio-dialog]", () => dialog.waitFor({ state: "visible", timeout }));
  return dialog;
}

export async function openReviewSample(page) {
  await clickReviewControl(review(page, "open-sample").first(), "首页 → 精选样本入口 [data-review=open-sample]");
  const dialog = page.getByTestId("sample-trip-dialog");
  await reviewStep("精选样本弹窗 [data-testid=sample-trip-dialog]", () => dialog.waitFor({ state: "visible", timeout }));
  return dialog;
}

export async function openReviewSavedTrips(page) {
  return reviewStep("首页 → 已存旅程抽屉", async () => {
    const trigger = review(page, "open-saved-trips");
    await clickReviewControl(trigger, "已存旅程入口");
    const dialog = review(page, "saved-trips-dialog");
    await dialog.waitFor({ state: "visible", timeout });
    if (await trigger.getAttribute("aria-controls") !== await dialog.getAttribute("id")) throw new Error("抽屉缺少对应的 aria-controls 关系。");
    await waitReviewAttribute(trigger, "aria-expanded", "true", "已存旅程展开状态");
    await dialog.locator("[data-review-loading]").waitFor({ state: "hidden", timeout: 30_000 });
    if (await dialog.getByRole("alert").count()) throw new Error("已存旅程读取失败。");
    return dialog;
  });
}

export async function reviewSampleFooter(page) {
  return reviewStep("样本滚动区末尾无遮挡", async () => {
    const dialog = page.getByTestId("sample-trip-dialog");
    const scroll = review(dialog, "sample-scroll");
    await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
    const note = dialog.getByTestId("sample-trip-details").locator(":scope > p").last();
    const [text, area, footer] = await Promise.all([note.boundingBox(), scroll.boundingBox(), review(dialog, "sample-planning-footer").boundingBox()]);
    if (!text || !area || !footer || text.y < area.y - 1 || text.y + text.height > Math.min(area.y + area.height, footer.y) + 1) throw new Error("最后一段说明被滚动区或底部操作栏裁切。");
  });
}

export async function visitReviewSample(page, visit = async () => {}) {
  return reviewStep("精选样本分栏和日期", async () => {
    const dialog = page.getByTestId("sample-trip-dialog");
    const tabs = review(dialog, "sample-sections").getByRole("tab");
    await tabs.first().waitFor({ state: "attached", timeout });
    const sectionCount = await tabs.count();
    let dayCount = 0, renderedSections = 0;
    for (let section = 0; section < sectionCount; section++) {
      const panel = await selectReviewTab(tabs.nth(section), `精选样本第 ${section + 1} 栏`);
      const days = review(panel, "sample-days").getByRole("tab");
      const count = await days.count();
      if (count) {
        dayCount += count;
        for (let day = 0; day < count; day++) {
          await selectReviewTab(days.nth(day), `精选样本第 ${day + 1} 天`);
          await visit(panel);
          renderedSections++;
        }
      } else { await visit(panel); renderedSections++; }
    }
    if (!dayCount) throw new Error("缺少 [data-review=sample-days] 日期内容。");
    return { dayCount, sectionCount, renderedSections };
  });
}

export async function visitReviewTimeline(page, visit = async () => {}) {
  return reviewStep("旅行详情日期和时间轴", async () => {
    const days = review(page, "plan-days").locator("button");
    await days.first().waitFor({ state: "attached", timeout });
    const dayCount = await days.count();
    for (let index = 0; index < dayCount; index++) {
      const day = days.nth(index);
      await clickReviewControl(day, `旅行详情第 ${index + 1} 天`);
      await waitReviewAttribute(day, "aria-pressed", "true", `旅行详情第 ${index + 1} 天`);
      const content = review(page, "plan-day-content");
      await content.waitFor({ state: "visible", timeout });
      await visit(content);
    }
    return { dayCount };
  });
}

export const planReviewViews = ["budget", "map", "checklist"];
export const portablePageCaptures = [
  { route: "mobile", key: "export-mobile", title: "手机离线一页版" },
  { route: "pdf", key: "export-pdf", title: "PDF 旅行手册" },
  { route: "image", key: "export-image", title: "旅行长图" },
  { route: "text", key: "export-text", title: "文字与 Markdown" },
];
export const settingsReviewViews = ["ai-service", "sources", "gallery", "data-management", "runtime-logs"];

export async function reviewRuntimeLogs(page) {
  return reviewStep("设置运行日志", async () => {
    const panel = await selectReviewTab(page.locator("#tab-runtime-logs"), "运行日志标签页");
    const board = review(panel, "runtime-logs");
    await board.waitFor({ state: "visible", timeout });
    await panel.locator('[data-review="runtime-logs"][data-review-loading]').waitFor({ state: "hidden", timeout: 20_000 });
    return panel;
  });
}

// Only the response already requested by the default page is observed. No
// pagination, refresh, search or additional log API request is performed.
export function observeReviewRuntimeLogs(page) {
  let response;
  page.on("response", incoming => {
    if (new URL(incoming.url()).pathname !== "/api/settings/logs") return;
    response = (async () => incoming.ok()
      ? { status: "ready", payload: await incoming.json() }
      : { status: "error", httpStatus: incoming.status() })().catch(() => ({ status: "error", reason: "日志响应不可读取" }));
  });
  page.on("requestfailed", request => {
    if (new URL(request.url()).pathname === "/api/settings/logs") response = Promise.resolve({ status: "error", reason: "日志网络请求失败" });
  });
  return { reset: () => { response = undefined; }, read: async () => {
    if (!response) throw new Error("默认日志页没有可核对的读取响应。");
    return response;
  } };
}

export async function prepareReviewRuntimeLogs(page, response, { expanded = true } = {}) {
  const board = review(page, "runtime-logs");
  if (await board.count() !== 1 || await board.getAttribute("data-review-loading") !== null) throw new Error("运行日志未完成加载或看板不唯一。");
  const raw = await board.locator('pre[aria-label="已脱敏的原始日志"]').allTextContents();
  if (response.status === "error") {
    if (raw.length || !await board.locator('[role="alert"]').isVisible()) throw new Error("运行日志错误态与读取响应不一致。");
    return { state: "error", httpStatus: response.httpStatus, entryCount: 0, entries: [], coverage: "default-page-only", unvisited: "日志读取失败，无法确定日期与分页范围" };
  }
  const data = response.payload;
  if (!data || !Array.isArray(data.entries) || !Array.isArray(data.dates) || data.dates.some(date => typeof date !== "string")
    || !["ready", "no-logs", "date-missing"].includes(data.status) || raw.length !== data.entries.length
    || data.entries.some((entry, index) => typeof entry.rawJson !== "string" || entry.rawJson !== raw[index])
    || ![data.total, data.matched, data.offset, data.limit, data.skippedLines].every(value => Number.isSafeInteger(value) && value >= 0)
    || data.offset !== 0 || data.limit !== 200 || data.entries.length > data.limit
    || data.matched > data.total || data.entries.length !== Math.min(data.matched, data.limit)
    || data.hasMore !== (data.entries.length < data.matched)) throw new Error("默认日志页的原文、条数或分页范围无法核对。");
  await board.evaluate((element, shouldExpand) => {
    for (const pre of element.querySelectorAll('pre[aria-label="已脱敏的原始日志"]')) {
      const technical = pre.closest("details");
      if (!technical || !technical.parentElement.closest("details")) throw new Error("日志技术明细缺少分层结构。");
      technical.dataset.reviewTechnicalExport = "true";
      technical.open = false;
      pre.textContent = "脱敏技术原文另存补充材料；位置与字节范围见导出报告。";
      technical.parentElement.closest("details").open = shouldExpand;
    }
  }, expanded);
  return { state: data.status, date: data.date, dates: data.dates, total: data.total, matched: data.matched,
    offset: data.offset, limit: data.limit, hasMore: data.hasMore, skippedLines: data.skippedLines,
    entryCount: data.entries.length, startOrdinal: data.entries.length ? 1 : 0, endOrdinal: data.entries.length,
    coverage: "default-page-only", summary: expanded ? "all-default-page-summaries" : "actual-viewport",
    unvisited: { otherDates: data.dates.filter(date => date !== data.date), remainingMatched: Math.max(0, data.matched - data.entries.length), nextOffset: data.hasMore ? data.limit : null },
    entries: data.entries.map((entry, index) => ({ ordinal: index + 1, rawJson: entry.rawJson })) };
}

export async function reviewPreparationAdvisories(panel) {
  return reviewStep("行前天气与提示", async () => {
    const card = review(panel, "preparation-advisories");
    if (await card.count() !== 1) throw new Error("缺少唯一的天气与行前提示卡片。");
    await card.waitFor({ state: "visible", timeout });
    return card;
  });
}

export async function reviewMobileExportOptions(page) {
  return reviewStep("手机离线导出选项", async () => {
    const panel = review(page, "mobile-export-options");
    await revealReviewControl(panel, "手机离线导出选项");
    await page.locator('[data-review="mobile-export-options"][data-review-loading]').waitFor({ state: "hidden", timeout: 20_000 });
    const dates = review(panel, "mobile-export-date");
    const privacy = review(panel, "mobile-export-privacy");
    const generate = review(panel, "mobile-export-generate");
    if (await dates.count() !== 1 || await privacy.count() !== 1 || await generate.count() !== 1 || await panel.locator('input[type="checkbox"]').count() !== 1) throw new Error("缺少唯一的日期、隐私开关或生成入口；设置区只允许一个复选框。");
    await dates.waitFor({ state: "visible", timeout });
    await privacy.waitFor({ state: "visible", timeout });
    await generate.waitFor({ state: "visible", timeout });
    if (!await dates.evaluate(element => element.tagName === "SELECT") || await privacy.getAttribute("type") !== "checkbox" || !await dates.isEnabled() || !await privacy.isEnabled() || !await generate.isEnabled()) throw new Error("缺少可用的日期、隐私开关或生成入口。");
    const selectedDate = dates.locator("option:checked");
    if (await selectedDate.count() !== 1 || !await selectedDate.isEnabled()) throw new Error("导出日期没有可用的当前选项。");
    // Inspect the current date and privacy state only; never change choices or generate/register a file.
    await dates.inputValue();
    await privacy.isChecked();
    return panel;
  });
}

export async function openReviewCandidates(page, kind) {
  if (!["attraction", "restaurant"].includes(kind)) throw new Error("Unsupported candidate review kind.");
  return reviewStep(`${kind} 来源候选入口`, async () => {
    const days = review(page, "plan-days").locator("button");
    await days.first().waitFor({ state: "attached", timeout });
    for (let index = 0; index < await days.count(); index++) {
      await clickReviewControl(days.nth(index), `候选所在第 ${index + 1} 天`);
      await waitReviewAttribute(days.nth(index), "aria-pressed", "true", "候选日期");
      const controls = review(review(page, "plan-day-content"), `open-${kind}-candidates`);
      if (!await controls.count()) continue;
      await clickReviewControl(controls.first(), `${kind} 详情`);
      const dialog = review(page, `${kind}-candidates-dialog`);
      await dialog.waitFor({ state: "visible", timeout });
      await review(dialog, "candidate-search-form").waitFor({ state: "visible", timeout });
      if (await dialog.locator("[data-review-loading]").count()) throw new Error("候选资料仍在加载，不能视为完整内容。");
      return dialog;
    }
    throw new Error(`全部日期中缺少 ${kind} 来源候选入口。`);
  });
}

export async function checkReviewUI(browser, baseURL, selection, log = () => {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: "zh-CN", reducedMotion: "reduce" });
  const page = await context.newPage();
  const checks = [];
  const check = async (name, operation) => {
    try { await operation(); checks.push({ name, status: "passed" }); }
    catch (error) { checks.push({ name, status: "failed", message: error.message.split("\n")[0] }); }
  };
  const open = async route => {
    // Fresh documents prevent hash navigation and previous dialogs affecting checks.
    await page.goto("about:blank");
    const response = await page.goto(new URL(route, baseURL).href, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (!response?.ok() || new URL(page.url()).pathname !== new URL(route, baseURL).pathname) throw new Error(`页面 ${route} 未正常打开。`);
    // Streaming may briefly include both a loading shell and the resolved main.
    // This is only a document readiness check; action hooks remain strict.
    await page.locator("main").first().waitFor({ state: "visible", timeout });
  };
  const detail = `/trips/${encodeURIComponent(selection.trip.id)}`;
  try {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 960 });
      await check(`${width}px 首页与灵感造景`, async () => { await open("/?mode=sketch&rotation=off"); await openReviewStudio(page); });
      await check(`${width}px 精选样本全部分栏与日期`, async () => { await open("/?mode=sketch&rotation=off"); await openReviewSample(page); await visitReviewSample(page); await reviewSampleFooter(page); });
      await check(`${width}px 已存旅程抽屉`, async () => {
        await open("/?mode=sketch&rotation=off");
        const dialog = await openReviewSavedTrips(page);
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden", timeout });
        await waitReviewAttribute(review(page, "open-saved-trips"), "aria-expanded", "false", "抽屉关闭状态");
      });
    }
    await page.setViewportSize({ width: 1440, height: 960 });
    for (const width of [1440, 390]) await check(`${width}px 手机离线导出选项`, async () => {
      await page.setViewportSize({ width, height: 960 });
      await open(`${detail}/mobile`); await reviewMobileExportOptions(page);
    });
    await page.setViewportSize({ width: 1440, height: 960 });
    await check("旅行详情全部日期", async () => { await open(detail); await visitReviewTimeline(page); });
    for (const kind of ["attraction", "restaurant"]) await check(`旅行详情 / ${kind} 来源候选`, async () => {
      await open(detail); await openReviewCandidates(page, kind);
    });
    for (const view of planReviewViews) await check(`旅行详情 / ${view}`, async () => {
      await open(detail);
      const panel = await selectReviewTab(page.locator(`#plan-tab-${view}`), `计划视图 ${view}`);
      if (view === "checklist") await reviewPreparationAdvisories(panel);
    });
    for (const view of settingsReviewViews) await check(`设置 / ${view}`, async () => {
      await open(`/settings#${view}`);
      await page.locator(`#panel-${view}`).waitFor({ state: "visible", timeout });
      if (view === "runtime-logs") await reviewRuntimeLogs(page);
    });
    for (const route of ["/trips", "/runtime"]) await check(route, () => open(route));
  } finally { await context.close(); }
  const failed = checks.filter(item => item.status === "failed");
  log(`界面兼容检查：${checks.length - failed.length}/${checks.length} 项通过。`);
  if (failed.length) throw Object.assign(new Error(`界面改版后有 ${failed.length} 项导出入口不兼容：\n${failed.map(item => `- ${item.name}：${item.message}`).join("\n")}\n请查看本次导出报告中的 uiChecks；不要把未完成材料当作完整审阅包。`), { code: "REVIEW_UI_INCOMPATIBLE", uiChecks: checks });
  return checks;
}
