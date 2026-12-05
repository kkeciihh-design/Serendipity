import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { review, prepareReviewDecorations, clickReviewControl, selectReviewTab, openReviewStudio, openReviewSample, openReviewSavedTrips, reviewSampleFooter, visitReviewSample, visitReviewTimeline, openReviewCandidates, planReviewViews, reviewMobileExportOptions, reviewPreparationAdvisories, settingsReviewViews, reviewRuntimeLogs } from "./export-review-ui.mjs";

let browser;
before(async () => {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : { channel: "msedge" }) });
});
after(async () => { await browser?.close(); });

async function fixture(html, check) {
  const page = await browser.newPage();
  try { await page.setContent(html); await check(page); }
  finally { await page.close(); }
}

test("室内待确认截图只注入预览，保留未勾选与禁用提交状态", async () => {
  const { openReviewRefinementPreview } = await import("./export-review-ui.mjs");
  const page = await browser.newPage();
  const requests = [];
  await page.route("http://127.0.0.1/**", route => {
    requests.push(route.request().url());
    return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<section data-review="refinement-dock"><form><input type="text"><button type="submit">调整</button></form></section><script>
      document.querySelector('form').onsubmit=async event=>{event.preventDefault();const response=await fetch('/api/trips/example/replan',{method:'POST',body:JSON.stringify({action:'preview',expectedRequestRevision:2})});const body=await response.json();document.querySelector('section').insertAdjacentHTML('beforeend','<section data-review="refinement-confirmation"><p>'+body.candidate.plan.events[0].title+'</p><input type="checkbox"><button disabled>确认并应用</button></section>')};
    </script>` });
  });
  try {
    await page.goto("http://127.0.0.1/");
    const result = await openReviewRefinementPreview(page, { tripId: "example", versionNumber: 1, events: [{ id: "activity", type: "activity", title: "原活动" }] });
    assert.match(await result.preview.innerText(), /审阅演示/);
    assert.deepEqual(requests, ["http://127.0.0.1/"]);
    await result.dispose();
  } finally { await page.close(); }
});

test("全长导出保留装饰背景且不推挤首页，功能浮层仍交给正常展开", async () => {
  await fixture(`<style>body{margin:0}main{position:relative;min-height:100vh}.backdrop{position:fixed;inset:-12px;pointer-events:none;overflow:hidden}.backdrop svg{width:100%;height:100%}button{position:fixed;bottom:0}</style><main><div class="backdrop" aria-hidden="true"><svg viewBox="0 0 1440 900"><path d="M0 200L1440 400" stroke="blue"/></svg></div><header><h1>旅行首页</h1></header><button>微调行程</button></main>`, async page => {
    const before = await page.locator("header").boundingBox();
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await prepareReviewDecorations(page);
    assert.deepEqual(await page.locator("header").boundingBox(), before);
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), height);
    assert.equal(await page.locator(".backdrop").evaluate(element => globalThis.getComputedStyle(element).position), "absolute");
    assert.equal(await page.locator("button").evaluate(element => globalThis.getComputedStyle(element).position), "fixed");
    assert.equal(await page.locator(".backdrop svg").isVisible(), true);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= globalThis.innerWidth), true);
  });
});

test("运行日志属于设置收录范围，等待只读面板加载结束", async () => {
  assert.deepEqual(settingsReviewViews, ["ai-service", "sources", "gallery", "data-management", "runtime-logs"]);
  await fixture(`<button id="tab-runtime-logs" role="tab" aria-selected="false" aria-controls="panel-runtime-logs" onclick="this.setAttribute('aria-selected','true');document.querySelector('section').hidden=false;setTimeout(()=>document.querySelector('[data-review]').removeAttribute('data-review-loading'),100)">运行日志</button><section id="panel-runtime-logs" hidden><div data-review="runtime-logs" data-review-loading="runtime-logs">暂无运行日志</div></section>`, async page => {
    const panel = await reviewRuntimeLogs(page);
    assert.equal(await panel.isVisible(), true);
    assert.equal(await panel.locator("[data-review-loading]").count(), 0);
  });
});

test("首页造景弹窗按稳定入口打开", async () => {
  await fixture(`<button data-review="open-studio" onclick="document.querySelector('dialog').showModal()">灵感造景</button><dialog data-review="studio-dialog">造景</dialog>`, async page => {
    assert.equal(await (await openReviewStudio(page)).isVisible(), true);
  });
});

test("已存旅程抽屉保留打开关系与原生 Esc 关闭", async () => {
  await fixture(`<button data-review="open-saved-trips" aria-controls="saved" aria-expanded="false" onclick="this.setAttribute('aria-expanded','true');document.querySelector('dialog').showModal()">收藏</button><dialog id="saved" data-review="saved-trips-dialog" onclose="document.querySelector('button').setAttribute('aria-expanded','false')">旅程</dialog>`, async page => {
    const dialog = await openReviewSavedTrips(page);
    assert.equal(await dialog.isVisible(), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  });
});

for (const clipped of [false, true]) test(`样本底部${clipped ? "遮挡须失败" : "留白可完整阅读"}`, async () => {
  await fixture(`<dialog open data-testid="sample-trip-dialog" style="position:relative;width:500px;height:300px;padding:0"><div data-review="sample-scroll" style="height:240px;overflow:auto"><div data-testid="sample-trip-details" style="padding-bottom:24px"><div style="height:500px">预算与准备</div><p style="margin:0;height:30px">最后一段说明</p></div></div><footer data-review="sample-planning-footer" style="height:60px;${clipped ? "position:absolute;bottom:50px;width:100%" : ""}">规划类似旅程</footer></dialog>`, async page => {
    if (clipped) await assert.rejects(reviewSampleFooter(page), /裁切/);
    else await reviewSampleFooter(page);
  });
});

test("旅行详情日期逐日访问且保持当前日期状态", async () => {
  await fixture(`<div data-review="plan-days">
    <button aria-pressed="true" onclick="document.querySelectorAll('[data-review=plan-days] button').forEach(button=>button.setAttribute('aria-pressed','false'));this.setAttribute('aria-pressed','true')">第一天</button>
    <button aria-pressed="false" onclick="document.querySelectorAll('[data-review=plan-days] button').forEach(button=>button.setAttribute('aria-pressed','false'));this.setAttribute('aria-pressed','true')">第二天</button>
  </div><div data-review="plan-day-content">日期内容</div>`, async page => {
    const visited = [];
    assert.deepEqual(await visitReviewTimeline(page, async () => {
      visited.push(await page.locator('[data-review="plan-days"] button[aria-pressed="true"]').innerText());
    }), { dayCount: 2 });
    assert.deepEqual(visited, ["第一天", "第二天"]);
  });
});

test("计划强校验只保留预算、地图和出发前清单", () => {
  assert.deepEqual(planReviewViews, ["budget", "map", "checklist"]);
});

test("行前准备收录合并后的天气提示卡片，包括无提醒空态", async () => {
  await fixture(`<section id="plan-panel-checklist"><section data-review="preparation-advisories" aria-label="天气与行前提示"><h4>天气与行前提示</h4><p>暂无需要特别留意的提醒。</p></section></section>`, async page => {
    const card = await reviewPreparationAdvisories(page.locator("#plan-panel-checklist"));
    assert.equal(await card.isVisible(), true);
  });
});

for (const count of [0, 2]) test(`行前提示卡片数量为 ${count} 时明确失败`, async () => {
  await fixture(`<section id="plan-panel-checklist">${'<section data-review="preparation-advisories">天气与提示</section>'.repeat(count)}</section>`, async page => {
    await assert.rejects(reviewPreparationAdvisories(page.locator("#plan-panel-checklist")), /缺少唯一的天气与行前提示/);
  });
});

test("设置页签按稳定面板关系打开设置面板", async () => {
  await fixture(`<button id="settings-tab-sources" aria-selected="false" aria-controls="panel-sources" onclick="this.setAttribute('aria-selected','true');document.getElementById('panel-sources').hidden=false">地图与联网服务</button><section id="panel-sources" hidden>设置面板</section>`, async page => {
    assert.equal(await (await selectReviewTab(page.locator("#settings-tab-sources"), "设置来源面板")).textContent(), "设置面板");
  });
});

for (const checked of [true, false]) test(`M6手机导出等待读取完成，只读日期与${checked ? "默认勾选" : "已有未勾选"}的隐私状态且不生成`, async () => {
  await fixture(`<section data-review="mobile-export-options" data-review-loading="mobile-export">
    <fieldset disabled><select data-review="mobile-export-date" aria-label="改名后的日期" onchange="document.body.dataset.changed='yes'"><option value="all">全部日期</option><option value="day-2" selected>第二天</option></select>
    <label>隐藏住址与座位号<input data-review="mobile-export-privacy" type="checkbox" ${checked ? "checked" : ""} onchange="document.body.dataset.changed='yes'"></label>
    <button data-review="mobile-export-generate" onclick="document.body.dataset.generated='yes'">改名后的生成入口</button></fieldset></section>
    <script>setTimeout(() => { document.querySelector('fieldset').disabled=false; document.querySelector('section').removeAttribute('data-review-loading'); }, 100)</script>`, async page => {
    const panel = await reviewMobileExportOptions(page);
    assert.equal(await panel.isVisible(), true);
    assert.equal(await review(panel, "mobile-export-date").inputValue(), "day-2");
    assert.equal(await review(panel, "mobile-export-privacy").isChecked(), checked);
    assert.equal(await panel.locator('input[type="checkbox"]').count(), 1);
    assert.equal(await page.locator("body").getAttribute("data-changed"), null);
    assert.equal(await page.locator("body").getAttribute("data-generated"), null);
  });
});

const mobileExportControls = {
  date: '<select data-review="mobile-export-date"><option>全部日期</option></select>',
  privacy: '<input data-review="mobile-export-privacy" type="checkbox" checked>',
  generate: '<button data-review="mobile-export-generate">生成</button>',
};

for (const control of Object.keys(mobileExportControls)) for (const state of ["missing", "duplicate", "disabled"]) test(`M6手机导出 ${state} ${control} 控件明确失败`, async () => {
  const controls = Object.entries(mobileExportControls).map(([name, html]) => name !== control ? html
    : state === "missing" ? "" : state === "duplicate" ? html + html : html.replace(" data-review", " disabled data-review")).join("");
  await fixture(`<section data-review="mobile-export-options">${controls}</section>`, async page => {
    await assert.rejects(reviewMobileExportOptions(page), /缺少.*日期、隐私开关或生成入口/);
  });
});

for (const [control, replacement] of [
  ["date", '<input data-review="mobile-export-date" value="全部日期">'],
  ["privacy", '<input data-review="mobile-export-privacy" type="text">'],
]) test(`M6手机导出 ${control} 控件类型错误时明确失败`, async () => {
  const controls = Object.entries(mobileExportControls).map(([name, html]) => name === control ? replacement : html).join("");
  await fixture(`<section data-review="mobile-export-options">${controls}</section>`, async page => {
    await assert.rejects(reviewMobileExportOptions(page), /日期、隐私开关或生成入口/);
  });
});

test("M6手机导出只允许一个隐私复选框，不再接受额外地图开关", async () => {
  await fixture(`<section data-review="mobile-export-options">${Object.values(mobileExportControls).join("")}<input type="checkbox" aria-label="离线地图"></section>`, async page => {
    await assert.rejects(reviewMobileExportOptions(page), /设置区只允许一个复选框/);
  });
});

for (const options of ["", '<option disabled selected>不可用日期</option>']) test(`M6手机导出日期${options ? "选中项禁用" : "无可选项"}时明确失败`, async () => {
  await fixture(`<section data-review="mobile-export-options"><select data-review="mobile-export-date">${options}</select>${mobileExportControls.privacy}${mobileExportControls.generate}</section>`, async page => {
    await assert.rejects(reviewMobileExportOptions(page), /导出日期没有可用的当前选项/);
  });
});

for (const kind of ["attraction", "restaurant"]) test(`${kind} 候选表单按稳定入口收录且不提交搜索`, async () => {
  await fixture(`<div data-review="plan-days"><button aria-pressed="true">第一天</button></div>
    <div data-review="plan-day-content"><button data-review="open-${kind}-candidates" onclick="document.querySelector('dialog').showModal()">改名后的详情</button></div>
    <dialog data-review="${kind}-candidates-dialog"><form data-review="candidate-search-form" onsubmit="event.preventDefault();document.body.dataset.submitted='true'"><input value="合成名称"><button>搜索</button></form></dialog>`, async page => {
    assert.equal(await (await openReviewCandidates(page, kind)).isVisible(), true);
    assert.equal(await page.locator("body").getAttribute("data-submitted"), null);
  });
});

test("缺少候选入口明确失败，不静默遗漏", async () => {
  await fixture('<div data-review="plan-days"><button aria-pressed="true">第一天</button></div><div data-review="plan-day-content"></div>', async page => {
    await assert.rejects(openReviewCandidates(page, "attraction"), /缺少 attraction/);
  });
});

test("文案和 CSS 改名、入口移入两层折叠区后仍能点击，只展开目标的祖先", async () => {
  await fixture(`<details id="unrelated"><summary>无关操作</summary><button>删除</button></details>
    <details id="outer"><summary>新位置</summary><section class="redesigned-shell">
    <details id="inner"><summary>更多</summary><button data-review="open-studio" class="renamed" onclick="this.dataset.clicked='yes'">改版后的名称</button></details>
    </section></details>`, async page => {
    await clickReviewControl(review(page, "open-studio"), "造景");
    assert.equal(await review(page, "open-studio").getAttribute("data-clicked"), "yes");
    assert.equal(await page.locator("#outer").getAttribute("open"), "");
    assert.equal(await page.locator("#inner").getAttribute("open"), "");
    assert.equal(await page.locator("#unrelated").getAttribute("open"), null);
  });
});

test("移入 aria-controls 声明的折叠菜单后可自动展开", async () => {
  await fixture(`<button aria-expanded="false" aria-controls="menu" onclick="this.setAttribute('aria-expanded','true');document.getElementById('menu').hidden=false">新菜单</button>
    <div id="menu" hidden><button data-review="open-studio" onclick="this.dataset.clicked='yes'">换个名称</button></div>`, async page => {
    await clickReviewControl(review(page, "open-studio"), "造景");
    assert.equal(await review(page, "open-studio").getAttribute("data-clicked"), "yes");
  });
});

test("页签改文案、内容增加包装层，仍按 aria-controls 找到正确面板", async () => {
  await fixture(`<button id="stable-tab" role="tab" aria-selected="false" aria-controls="stable-panel" onclick="this.setAttribute('aria-selected','true');document.getElementById('stable-panel').hidden=false">全新名称</button>
    <section><div id="stable-panel" role="tabpanel" hidden>内容</div></section>`, async page => {
    const panel = await selectReviewTab(page.locator("#stable-tab"), "预算");
    assert.equal(await panel.textContent(), "内容");
  });
});

test("原生 details 与 ARIA 菜单混合嵌套时按可见的外层入口依次展开", async () => {
  await fixture(`<button aria-expanded="false" aria-controls="outer" onclick="this.setAttribute('aria-expanded','true');document.getElementById('outer').hidden=false">外层</button>
    <section id="outer" hidden><details><summary>中层</summary>
    <button aria-expanded="false" aria-controls="inner" onclick="this.setAttribute('aria-expanded','true');document.getElementById('inner').hidden=false">内层</button>
    <section id="inner" hidden><details><summary>最后一层</summary><button data-review="open-studio" onclick="this.dataset.clicked='yes'">新名称</button></details></section>
    </details></section>`, async page => {
    await clickReviewControl(review(page, "open-studio"), "混合菜单中的造景");
    assert.equal(await review(page, "open-studio").getAttribute("data-clicked"), "yes");
  });
});

test("样本新增分栏、调换日期栏顺序和更改日期数，逐项覆盖而不固定三栏", async () => {
  const sections = Array.from({ length: 4 }, (_, index) => `<button role="tab" aria-selected="false" aria-controls="section-${index}" onclick="document.querySelectorAll('[data-review=sample-sections] button').forEach(e=>e.setAttribute('aria-selected','false'));this.setAttribute('aria-selected','true');document.querySelectorAll('[data-section]').forEach(e=>e.hidden=true);document.getElementById('section-${index}').hidden=false">新分栏${index}</button>`).join("");
  const days = Array.from({ length: 2 }, (_, index) => `<button role="tab" aria-selected="false" aria-controls="day-${index}" onclick="document.querySelectorAll('[data-review=sample-days] button').forEach(e=>e.setAttribute('aria-selected','false'));this.setAttribute('aria-selected','true');document.querySelectorAll('[data-day]').forEach(e=>e.hidden=true);document.getElementById('day-${index}').hidden=false">日期${index}</button>`).join("");
  const panels = Array.from({ length: 4 }, (_, index) => `<section id="section-${index}" data-section role="tabpanel" hidden>${index === 2 ? `<div data-review="sample-days">${days}</div><div id="day-0" data-day role="tabpanel" hidden>A</div><div id="day-1" data-day role="tabpanel" hidden>B</div>` : `内容${index}`}</section>`).join("");
  await fixture(`<button data-review="open-sample" onclick="document.querySelector('[data-testid=sample-trip-dialog]').hidden=false">打开样本</button><div data-testid="sample-trip-dialog" hidden><div data-review="sample-sections">${sections}</div><div>${panels}</div></div>`, async page => {
    const dialog = await openReviewSample(page);
    assert.equal(await dialog.isVisible(), true);
    const visited = [];
    const result = await visitReviewSample(page, async panel => visited.push(await panel.getAttribute("id")));
    assert.deepEqual(result, { sectionCount: 4, dayCount: 2, renderedSections: 5 });
    assert.deepEqual(visited, ["section-0", "section-1", "section-2", "section-2", "section-3"]);
  });
});

test("重复标记明确失败，不随便选择可能错误的操作", async () => {
  await fixture('<button data-review="open-studio">A</button><button data-review="open-studio">B</button>', async page => {
    await assert.rejects(clickReviewControl(review(page, "open-studio"), "造景入口"), error => error.code === "REVIEW_UI_INCOMPATIBLE" && error.step === "造景入口");
  });
});

test("标记删除或控件禁用时明确失败，保留无关菜单原态", async () => {
  await fixture('<details id="other"><summary>菜单</summary></details><button data-review="open-studio" disabled>不可用</button>', async page => {
    await assert.rejects(clickReviewControl(review(page, "missing"), "缺失入口"), error => error.code === "REVIEW_UI_INCOMPATIBLE" && error.step === "缺失入口");
    await assert.rejects(clickReviewControl(review(page, "open-studio"), "禁用入口"), error => error.code === "REVIEW_UI_INCOMPATIBLE" && error.step === "禁用入口");
    assert.equal(await page.locator("#other").getAttribute("open"), null);
  });
});
