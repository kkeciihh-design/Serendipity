import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { review, clickReviewControl, selectReviewTab, visitReviewSample, openReviewCandidates, openReviewTransitDraft, openReviewTransferOrigin, openReviewBudgetAdoption, openReviewBudgetPolicy, openReviewActivityConditions, openReviewEvidence, openReviewRequestContingencies, openReviewWeatherGoals, reviewMobileExportOptions } from "./export-review-ui.mjs";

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

test("M6手机离线导出等待读取完成，按稳定标记收录且不生成文件", async () => {
  await fixture(`<section data-review="mobile-export-options" data-review-loading="mobile-export">
    <fieldset disabled><select aria-label="导出日期"><option>全部日期</option></select>
    <label>改名后的地图开关<input data-review="mobile-export-map" type="checkbox" checked onchange="document.body.dataset.changed='yes'"></label>
    <button data-review="mobile-export-generate" onclick="document.body.dataset.generated='yes'">改名后的生成入口</button></fieldset></section>
    <script>setTimeout(() => { document.querySelector('fieldset').disabled=false; document.querySelector('section').removeAttribute('data-review-loading'); }, 100)</script>`, async page => {
    const panel = await reviewMobileExportOptions(page);
    assert.equal(await panel.isVisible(), true);
    assert.equal(await review(panel, "mobile-export-map").isChecked(), true);
    assert.equal(await page.locator("body").getAttribute("data-changed"), null);
    assert.equal(await page.locator("body").getAttribute("data-generated"), null);
  });
});

for (const state of ["missing", "duplicate", "disabled"]) test(`M6手机导出 ${state} 地图开关明确失败`, async () => {
  const map = '<input data-review="mobile-export-map" type="checkbox">';
  await fixture(`<section data-review="mobile-export-options"><fieldset ${state === "disabled" ? "disabled" : ""}>
    <select aria-label="导出日期"><option>全部日期</option></select>
    ${state === "missing" ? "" : state === "duplicate" ? map + map : map}
    <button data-review="mobile-export-generate">生成</button></fieldset></section>`, async page => {
    await assert.rejects(reviewMobileExportOptions(page), /离线地图选项或生成入口/);
  });
});

test("M5活动环境与来源链按稳定入口收录，不确认或读取外网", async () => {
  await fixture(`<button id="plan-tab-timeline" aria-selected="true" aria-controls="plan-panel-timeline">每日安排</button>
    <section id="plan-panel-timeline"><div data-review="plan-days"><button aria-pressed="true">日期</button></div>
    <div data-review="plan-day-content"><button data-review="open-activity-conditions" onclick="document.querySelector('#editor').hidden=false">活动资料</button></div>
    <form id="editor" hidden onsubmit="event.preventDefault();document.body.dataset.saved='yes'"><fieldset data-review="activity-conditions"><legend>具体活动环境</legend><input type="checkbox"><input aria-label="台阶数"></fieldset>
    <button data-review="open-evidence" type="button" onclick="document.querySelector('aside').hidden=false">来源</button><button>保存</button></form></section>
    <aside data-review="evidence-drawer" hidden><label data-review="evidence-domain-choice">用户已选域名<input value="synthetic.example.org"></label>
    <details data-review="evidence-source-chain"><summary>候选链</summary><p>尚未查询</p></details><button onclick="document.body.dataset.queried='yes'">读取并核验</button></aside>`, async page => {
    const drawer = await openReviewEvidence(page);
    assert.equal(await drawer.isVisible(), true);
    assert.equal(await review(drawer, "evidence-source-chain").getAttribute("open"), "");
    assert.equal(await page.locator('input[type="checkbox"]').isChecked(), false);
    assert.equal(await page.locator("body").getAttribute("data-saved"), null);
    assert.equal(await page.locator("body").getAttribute("data-queried"), null);
  });
});

test("M5条件和目标空态仍收录，不点击天气刷新或生成", async () => {
  await fixture(`<button aria-expanded="false" aria-controls="trip-requirements-panel" onclick="this.setAttribute('aria-expanded','true');document.getElementById('trip-requirements-panel').hidden=false">需求</button>
    <section id="trip-requirements-panel" hidden><div data-review="request-contingencies">尚无条件</div></section>
    <button id="plan-tab-advisories" aria-selected="true" aria-controls="plan-panel-advisories">提醒</button><section id="plan-panel-advisories"><div data-review="advisory-conditions">条件待确定</div><button onclick="document.body.dataset.queried='yes'">刷新天气</button></section>
    <button id="plan-tab-replan" aria-selected="true" aria-controls="plan-panel-replan">替换</button><section id="plan-panel-replan"><div data-review="replan-goal">目标尚未选择</div><button onclick="document.body.dataset.generated='yes'">生成预览</button></section>`, async page => {
    assert.equal(await (await openReviewRequestContingencies(page)).isVisible(), true);
    assert.equal(await (await openReviewWeatherGoals(page)).isVisible(), true);
    assert.equal(await page.locator("body").getAttribute("data-queried"), null);
    assert.equal(await page.locator("body").getAttribute("data-generated"), null);
  });
});

test("M5没有活动入口时明确失败，不省略环境资料截图", async () => {
  await fixture('<button id="plan-tab-timeline" aria-selected="true" aria-controls="plan-panel-timeline">时间轴</button><section id="plan-panel-timeline"><div data-review="plan-days"><button aria-pressed="true">第一天</button></div><div data-review="plan-day-content"></div></section>', async page => {
    await assert.rejects(openReviewActivityConditions(page), /缺少可查看活动环境的入口/);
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

test("公交草稿按稳定入口解析但不确认或提交，保留手工回退", async () => {
  await fixture(`<button id="plan-tab-map" aria-selected="true" aria-controls="plan-panel-map">改名后的地图</button>
    <section id="plan-panel-map"><select data-review="map-days"><option value="1">第一天</option><option value="2">第二天</option></select>
    <article><select data-review="route-mode"><option value="walking">步行</option><option value="public_transit">公交</option></select>
    <form data-review="manual-transit-form" onsubmit="event.preventDefault();document.body.dataset.submitted='true'">
    <textarea data-review="transit-share-text"></textarea><button type="button" data-review="parse-transit-draft" onclick="document.querySelector('[data-review=transit-draft-result]').hidden=false">解析</button>
    <div data-review="transit-draft-result" hidden>草稿</div><textarea aria-label="手工步骤"></textarea><input type="checkbox"><button>保存</button></form></article></section>`, async page => {
    const form = await openReviewTransitDraft(page);
    assert.equal(await review(form, "transit-draft-result").isVisible(), true);
    assert.match(await review(form, "transit-share-text").inputValue(), /非真实线路/);
    assert.equal(await form.locator('input[type="checkbox"]').isChecked(), false);
    assert.equal(await page.locator("body").getAttribute("data-submitted"), null);
  });
});

test("缺少公交分享入口明确失败，不跳过该截图", async () => {
  await fixture('<button id="plan-tab-map" aria-selected="true" aria-controls="plan-panel-map">地图</button><section id="plan-panel-map"><select data-review="map-days"><option value="1">第一天</option></select></section>', async page => {
    await assert.rejects(openReviewTransitDraft(page), /缺少可编辑公交分享草稿入口/);
  });
});

for (const entry of ["open-ticket-edit", "open-ticket-create"]) test(`接驳起点关联从 ${entry} 打开并展开原生details，不保存`, async () => {
  await fixture(`<button id="plan-tab-transport" aria-selected="true" aria-controls="plan-panel-transport">交通</button>
    <section id="plan-panel-transport"><div data-review="transport-directions"><button>去程</button></div>
    <button data-review="${entry}" onclick="document.querySelector('[data-review=ticket-editor]').hidden=false">填写资料</button>
    <section data-review="ticket-editor" hidden><form onsubmit="event.preventDefault();document.body.dataset.submitted='true'"><details><summary>改名后的接驳资料</summary><select data-review="transfer-origin-binding"><option>独立集合点</option><option>跟随活动</option></select></details><button>保存</button></form></section></section>`, async page => {
    const editor = await openReviewTransferOrigin(page);
    assert.equal(await review(editor, "transfer-origin-binding").isVisible(), true);
    assert.equal(await page.locator("body").getAttribute("data-submitted"), null);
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

test("预算策略与独立采纳保留稳定入口，不自动提交或同步上限", async () => {
  await fixture(`<button id="plan-tab-budget" aria-selected="false" aria-controls="plan-panel-budget" onclick="this.setAttribute('aria-selected','true');document.getElementById('plan-panel-budget').hidden=false">改名后的预算</button>
    <section id="plan-panel-budget" hidden>
      <section data-review="budget-policy"><p>目标与不可超过上限</p><button type="button" data-action="keep-separate">保留独立上限</button></section>
      <section data-review="budget-adoption"><p>当前预算口径</p><button type="button" data-review="budget-check" onclick="document.body.dataset.checked='yes'">改名后的预算检查</button><button type="button" disabled>只采纳预算，保留行程</button></section>
    </section>`, async page => {
    const panel = await openReviewBudgetAdoption(page);
    assert.equal(await review(panel, "budget-policy").count(), 0);
    assert.equal(await panel.isVisible(), true);
    assert.equal(await page.locator("[data-action=keep-separate]").getAttribute("data-clicked"), null);
    assert.equal(await page.locator("body").getAttribute("data-checked"), null);
  });
});

test("需求折叠区内的预算策略可按 aria-controls 打开", async () => {
  await fixture(`<button aria-expanded="false" aria-controls="trip-requirements-panel" onclick="this.setAttribute('aria-expanded','true');document.getElementById('trip-requirements-panel').hidden=false">修改需求</button><section id="trip-requirements-panel" hidden><section data-review="budget-policy">预算目标和不可超过上限</section></section>`, async page => {
    const policy = await openReviewBudgetPolicy(page);
    assert.equal(await policy.isVisible(), true);
  });
});

test("缺少预算独立采纳入口明确失败，不静默跳过该覆盖", async () => {
  await fixture(`<button id="plan-tab-budget" aria-selected="false" aria-controls="plan-panel-budget" onclick="this.setAttribute('aria-selected','true');document.getElementById('plan-panel-budget').hidden=false">预算</button><section id="plan-panel-budget" hidden><p>预算内容</p></section>`, async page => {
    await assert.rejects(openReviewBudgetAdoption(page), /budget-adoption|预算独立采纳/);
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
  await fixture(`<div data-testid="sample-trip-dialog"><div data-review="sample-sections">${sections}</div><div>${panels}</div></div>`, async page => {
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
