// Stable review hooks are a UI contract, independent of CSS and translated copy.
// Only declared disclosures that contain the requested control may be opened.
import { setTimeout as delay } from "node:timers/promises";

const timeout = 6000;
export const review = (scope, name) => scope.locator(`[data-review=${JSON.stringify(name)}]`);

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

export const planReviewViews = ["budget", "transport", "accommodation", "replan", "map", "checklist", "advisories"];
export const settingsReviewViews = ["ai-service", "sources", "gallery", "data-management"];

export async function reviewMobileExportOptions(page) {
  return reviewStep("手机离线导出选项", async () => {
    const panel = review(page, "mobile-export-options");
    await revealReviewControl(panel, "手机离线导出选项");
    await page.locator('[data-review="mobile-export-options"][data-review-loading]').waitFor({ state: "hidden", timeout: 20_000 });
    const dates = panel.getByRole("combobox", { name: "导出日期", exact: true });
    const map = review(panel, "mobile-export-map");
    const generate = review(panel, "mobile-export-generate");
    if (await dates.count() !== 1 || await map.count() !== 1 || await generate.count() !== 1) throw new Error("缺少唯一的日期、离线地图选项或生成入口。");
    await dates.waitFor({ state: "visible", timeout });
    await map.waitFor({ state: "visible", timeout });
    await generate.waitFor({ state: "visible", timeout });
    if (await map.getAttribute("type") !== "checkbox" || !await dates.isEnabled() || !await map.isEnabled() || !await generate.isEnabled()) throw new Error("缺少可用的离线地图选项或生成入口。");
    // Inspect existing choices only; review must not generate or register a file.
    return panel;
  });
}

export async function openReviewBudgetAdoption(page) {
  return reviewStep("预算策略与独立采纳", async () => {
    const panel = await selectReviewTab(page.locator("#plan-tab-budget"), "计划预算");
    await revealReviewControl(review(panel, "budget-adoption"), "预算独立采纳");
    const check = review(review(panel, "budget-adoption"), "budget-check");
    await check.waitFor({ state: "visible", timeout });
    if (!(await check.isEnabled())) throw new Error("预算检查入口被禁用，不能判断采纳功能已收录。");
    return review(panel, "budget-adoption");
  });
}

export async function openReviewBudgetPolicy(page) {
  return reviewStep("需求预算目标与不可超过上限", async () => {
    const panel = page.locator("#trip-requirements-panel");
    const toggle = page.locator('[aria-controls="trip-requirements-panel"]');
    if (!(await panel.count()) || !(await panel.isVisible())) await clickReviewControl(toggle, "打开需求预算策略");
    await revealReviewControl(review(panel, "budget-policy"), "预算目标与不可超过上限");
    return review(panel, "budget-policy");
  });
}

export async function openReviewActivityConditions(page) {
  return reviewStep("活动环境与体力资料", async () => {
    await selectReviewTab(page.locator("#plan-tab-timeline"), "每日时间轴");
    const days = review(page, "plan-days").locator("button");
    await days.first().waitFor({ state: "attached", timeout });
    for (let index = 0; index < await days.count(); index++) {
      await clickReviewControl(days.nth(index), "活动所在日期");
      await waitReviewAttribute(days.nth(index), "aria-pressed", "true", "活动日期");
      const entry = review(review(page, "plan-day-content"), "open-activity-conditions").first();
      if (!await entry.count()) continue;
      await clickReviewControl(entry, "活动资料编辑入口");
      const fields = review(page, "activity-conditions");
      await revealReviewControl(fields, "活动环境与体力字段");
      return fields;
    }
    throw new Error("全部日期中缺少可查看活动环境的入口，请提供包含参观活动的审阅计划。");
  });
}

export async function openReviewEvidence(page) {
  return reviewStep("来源域名选择与候选链", async () => {
    await openReviewActivityConditions(page);
    await clickReviewControl(review(page, "open-evidence").first(), "活动来源");
    const drawer = review(page, "evidence-drawer");
    await drawer.waitFor({ state: "visible", timeout });
    await revealReviewControl(review(drawer, "evidence-domain-choice"), "对象绑定域名选择");
    const chain = review(drawer, "evidence-source-chain");
    await revealReviewControl(chain, "来源候选链与未查询状态");
    if (await chain.getAttribute("open") === null) await clickReviewControl(chain.locator("xpath=./summary"), "展开来源候选链");
    return drawer;
  });
}

export async function openReviewRequestContingencies(page) {
  return reviewStep("需求条件安排", async () => {
    const panel = page.locator("#trip-requirements-panel");
    if (!(await panel.count()) || !(await panel.isVisible())) await clickReviewControl(page.locator('[aria-controls="trip-requirements-panel"]'), "打开需求条件安排");
    await revealReviewControl(review(panel, "request-contingencies"), "条件日期与原话");
    return review(panel, "request-contingencies");
  });
}

export async function openReviewWeatherGoals(page) {
  return reviewStep("天气条件与替换目标", async () => {
    const advisoryPanel = await selectReviewTab(page.locator("#plan-tab-advisories"), "行程提醒");
    await revealReviewControl(review(advisoryPanel, "advisory-conditions"), "天气条件状态");
    const replanPanel = await selectReviewTab(page.locator("#plan-tab-replan"), "重规划目标");
    await revealReviewControl(review(replanPanel, "replan-goal"), "结构化替换目标");
    // Reading the form must never query weather, generate a candidate or apply it.
    return review(replanPanel, "replan-goal");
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

export async function openReviewTransitDraft(page) {
  return reviewStep("公交分享文字与人工回退", async () => {
    const panel = await selectReviewTab(page.locator("#plan-tab-map"), "计划地图");
    const days = review(panel, "map-days");
    await days.waitFor({ state: "visible", timeout });
    const values = await days.locator("option").evaluateAll(options => options.map(option => option.value));
    for (const value of values) {
      await days.selectOption(value, { timeout });
      const modes = review(panel, "route-mode");
      for (let index = 0; index < await modes.count(); index++) {
        const mode = modes.nth(index);
        if (!await mode.isEnabled()) continue;
        await mode.selectOption("public_transit", { timeout });
        const form = review(mode.locator("xpath=ancestor::article[1]"), "manual-transit-form");
        await form.waitFor({ state: "visible", timeout });
        const share = review(form, "transit-share-text");
        await share.waitFor({ state: "visible", timeout });
        if (!await share.isEnabled()) continue;
        // This is an explicit local parser action. Never submit the form, fetch
        // the pasted URL, or turn the fixture into a confirmed route.
        await share.fill("审阅示例，非真实线路：地铁2号线，约45分钟，票价6元", { timeout });
        await clickReviewControl(review(form, "parse-transit-draft"), "解析公交草稿");
        await review(form, "transit-draft-result").waitFor({ state: "visible", timeout });
        if (await form.locator('input[type="checkbox"]').isChecked()) throw new Error("解析草稿不应自动勾选确认。");
        return form;
      }
    }
    throw new Error("全部日期中缺少可编辑公交分享草稿入口；请提供含合法邻边的审阅计划。");
  });
}

export async function openReviewTransferOrigin(page) {
  return reviewStep("人工接驳起点关联", async () => {
    const panel = await selectReviewTab(page.locator("#plan-tab-transport"), "门到门交通");
    const directions = review(panel, "transport-directions").locator("button");
    await directions.first().waitFor({ state: "visible", timeout });
    for (let index = 0; index < await directions.count(); index++) {
      await clickReviewControl(directions.nth(index), "交通方向");
      const edit = review(panel, "open-ticket-edit").filter({ visible: true }).first();
      const create = review(panel, "open-ticket-create").filter({ visible: true }).first();
      const entry = await edit.count() ? edit : create;
      if (!await entry.count() || !await entry.isEnabled()) continue;
      await clickReviewControl(entry, "票据接驳资料");
      const editor = review(panel, "ticket-editor").filter({ visible: true });
      await revealReviewControl(review(editor, "transfer-origin-binding"), "接驳起点关联");
      return editor;
    }
    throw new Error("缺少可编辑的人工接驳起点关联入口。");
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
      await check(`${width}px 精选样本全部分栏与日期`, async () => { await open("/?mode=sketch&rotation=off"); await openReviewSample(page); await visitReviewSample(page); });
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
      await selectReviewTab(page.locator(`#plan-tab-${view}`), `计划视图 ${view}`);
    });
    await check("旅行详情 / 预算策略与独立采纳", async () => { await open(detail); await openReviewBudgetAdoption(page); await openReviewBudgetPolicy(page); });
    await check("旅行详情 / 活动环境与体力", async () => { await open(detail); await openReviewActivityConditions(page); });
    await check("旅行详情 / 来源域名与候选链", async () => { await open(detail); await openReviewEvidence(page); });
    await check("旅行详情 / 条件安排与天气替换目标", async () => { await open(detail); await openReviewRequestContingencies(page); await openReviewWeatherGoals(page); });
    await check("旅行详情 / 公交分享草稿与人工回退", async () => { await open(detail); await openReviewTransitDraft(page); });
    await check("旅行详情 / 人工接驳起点关联", async () => { await open(detail); await openReviewTransferOrigin(page); });
    for (const view of settingsReviewViews) await check(`设置 / ${view}`, async () => {
      await open(`/settings#${view}`);
      await page.locator(`#panel-${view}`).waitFor({ state: "visible", timeout });
    });
    for (const route of ["/trips", "/runtime"]) await check(route, () => open(route));
  } finally { await context.close(); }
  const failed = checks.filter(item => item.status === "failed");
  log(`界面兼容检查：${checks.length - failed.length}/${checks.length} 项通过。`);
  if (failed.length) throw Object.assign(new Error(`界面改版后有 ${failed.length} 项导出入口不兼容：\n${failed.map(item => `- ${item.name}：${item.message}`).join("\n")}\n请查看本次导出报告中的 uiChecks；不要把未完成材料当作完整审阅包。`), { code: "REVIEW_UI_INCOMPATIBLE", uiChecks: checks });
  return checks;
}
