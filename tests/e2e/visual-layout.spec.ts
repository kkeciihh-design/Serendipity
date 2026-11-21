import { test, expect } from "./fixtures";
import type { Locator } from "@playwright/test";

async function edges(locator: Locator, outer = false) {
  return locator.evaluate((element, outer) => {
    const box = element.getBoundingClientRect(), css = getComputedStyle(element);
    return { left: box.left + (outer ? 0 : parseFloat(css.paddingLeft)), right: box.right - (outer ? 0 : parseFloat(css.paddingRight)), width: box.width, top: box.top, bottom: box.bottom, height: box.height };
  }, outer);
}
function aligned(a: { left: number; right: number }, b: { left: number; right: number }) {
  expect(Math.abs(a.left - b.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(a.right - b.right)).toBeLessThanOrEqual(1);
}

test("bright mountain covers keep the complete two-line fieldnote and a balanced control dock", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto("/?gallery=sanqingshan&rotation=off");
  await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination", "sanqingshan");
  await page.evaluate(() => document.fonts.ready);
  for (const mode of ["photo", "sketch"] as const) {
    await page.getByRole("button", { name: mode === "photo" ? "实景" : "素描", exact: true }).click();
    const nameplate = page.getByTestId("destination-nameplate"), dock = page.locator(".home-gallery-dock");
    await expect(nameplate).toHaveCSS("border-width", "0px");
    await expect(nameplate).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const [a, b] = await Promise.all([edges(nameplate), edges(dock)]);
    expect(a.height).toBeLessThanOrEqual(90);
    expect(Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2)).toBeLessThanOrEqual(1);
    await expect(nameplate).toHaveCSS("backdrop-filter", "none");
    const note = page.locator(".home-place-note");
    await expect(note).toHaveText("巨蟒出山守望着云海，女神峰把暮色留在岩壁。沿高空栈道缓缓走过，看三清山在松影间展开。");
    await expect(note).toHaveCSS("-webkit-line-clamp", "2");
    const noteSize = await note.evaluate(element => ({ height: element.getBoundingClientRect().height, lineHeight: parseFloat(getComputedStyle(element).lineHeight) }));
    expect(noteSize.height).toBeGreaterThan(noteSize.lineHeight);
    expect(noteSize.height).toBeLessThanOrEqual(noteSize.lineHeight * 2 + 1);
    await expect(page.locator(".home-browse-link")).toHaveCount(0);
  }
  await page.getByRole("button", { name: "实景", exact: true }).click();
  await expect(page.getByTestId("sample-trip-card").first().locator("img")).toHaveAttribute("src", /west-lake-panorama/);
});

test("390px trip navigation keeps every action on one line without overlap or page overflow", async ({ page, request }) => {
  const response = await request.post("/api/trips", { data: { originalRequest: "去杭州西湖散步，核验手机导航布局。" } });
  expect(response.ok()).toBeTruthy();
  const { trip } = await response.json();
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/trips/${trip.id}`);
    await page.evaluate(() => document.fonts.ready);
    const navigation = page.getByRole("navigation", { name: "旅行导航", exact: true });
    await expect(navigation.getByText("Serendipity", { exact: true })).toBeHidden();
    const actions = [navigation.getByRole("link", { name: "← 我的旅行", exact: true }), navigation.getByRole("link", { name: "返回首页", exact: true }), navigation.getByTestId("trip-detail-delete")];
    const boxes = [];
    for (const action of actions) {
      await expect(action).toBeVisible();
      const textLines = await action.evaluate(element => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), lines = [];
        while (walker.nextNode()) {
          const node = walker.currentNode, content = node.textContent ?? "", trimmed = content.trim();
          if (!trimmed) continue;
          const range = document.createRange(), start = content.indexOf(trimmed);
          range.setStart(node, start); range.setEnd(node, start + trimmed.length);
          lines.push(range.getClientRects().length);
        }
        return lines;
      });
      expect(textLines.length).toBeGreaterThan(0);
      expect(textLines.every(count => count === 1)).toBeTruthy();
      const box = await edges(action, true);
      expect(box.left).toBeGreaterThanOrEqual(20);
      expect(box.right).toBeLessThanOrEqual(370);
      boxes.push(box);
    }
    for (let first = 0; first < boxes.length; first++) {
      for (let second = first + 1; second < boxes.length; second++) {
        const a = boxes[first], b = boxes[second];
        const sharedWidth = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const sharedHeight = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        expect(sharedWidth <= 0 || sharedHeight <= 0).toBeTruthy();
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally { await request.delete(`/api/trips/${trip.id}`); }
});

test("390px sample dialogs show the first complete stop immediately and the second after scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?rotation=off");
  await page.evaluate(() => document.fonts.ready);
  for (const title of ["杭州两日轻松漫步", "成都五日美食与周边", "青岛三日海岸线"]) {
    await page.getByRole("button", { name: `查看完整规划：${title}`, exact: true }).click();
    const dialog = page.getByRole("dialog", { name: title, exact: true });
    await expect(dialog).toBeVisible();
    const mask = await edges(dialog, true);
    expect(mask.width).toBe(await page.evaluate(() => document.documentElement.getBoundingClientRect().width));
    expect(mask.height).toBe(844);
    const close = await edges(dialog.getByRole("button", { name: "关闭完整规划", exact: true }), true);
    expect(close.width).toBeGreaterThanOrEqual(44);
    expect(close.height).toBeGreaterThanOrEqual(44);
    const scroller = dialog.locator('[class*="scrollArea"]');
    expect(await scroller.evaluate(element => element.scrollTop)).toBe(0);
    const visibleArea = await edges(scroller, true);
    const stops = dialog.getByRole("tabpanel", { name: /^Day 1\b/ }).getByRole("listitem");
    for (let index = 0; index < 2; index++) {
      const stop = stops.nth(index);
      if (index > 0) await stop.scrollIntoViewIfNeeded();
      const box = await edges(stop, true);
      expect(box.top).toBeGreaterThanOrEqual(visibleArea.top);
      expect(box.bottom).toBeLessThanOrEqual(visibleArea.bottom);
      await expect(stop).toBeInViewport({ ratio: 1 });
      const prose = stop.locator("p").first();
      await expect(prose).toHaveCSS("font-size", "15px");
      expect(await prose.evaluate(element => element.scrollHeight <= element.clientHeight)).toBeTruthy();
    }
    const context = dialog.locator('[class*="dayContext"]').first();
    await expect(context).not.toHaveAttribute("open", "");
    expect((await edges(context.locator("summary"), true)).height).toBeGreaterThanOrEqual(44);
    await context.locator("summary").click();
    await expect(context.locator("p").first()).toBeVisible();
    const sections = dialog.getByRole("tablist", { name: "规划内容", exact: true });
    const budget = sections.getByRole("tab", { name: "预算与准备", exact: true });
    await budget.click();
    await expect(budget).toHaveAttribute("aria-selected", "true");
    const budgetBox = await edges(budget, true);
    expect(budgetBox.right).toBeLessThanOrEqual(close.left);
    await sections.getByRole("tab", { name: "交通与住宿", exact: true }).click();
    await budget.click();
    await expect(dialog.getByRole("heading", { name: "预算参考", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "关闭完整规划", exact: true }).click();
    await expect(dialog).not.toBeVisible();
  }
});

test("all four inner pages share the same desktop and mobile content edges", async ({ page, request }) => {
  const response = await request.post("/api/trips", { data: { originalRequest: "去杭州西湖慢慢散步，界面对齐核验。" } });
  const { trip } = await response.json();
  try {
    for (const width of [1440, 1920, 700, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto("/?rotation=off");
      const homeContainer = page.getByTestId("home-gallery").locator(".home-navigation");
      await expect(homeContainer).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const home = await edges(homeContainer);
      let reference: { left: number; right: number } | undefined;
      for (const [url, content] of [["/settings", ".settings-container.page-container"], ["/runtime", ".runtime-container"], ["/trips", 'section[aria-labelledby="trips-title"]'], [`/trips/${trip.id}`, '[class*="editorShell"]']] as const) {
        await page.goto(url);
        const cover = page.locator(url.startsWith("/trips/") ? ".trip-cover-inner" : ".editorial-cover-inner");
        await expect(cover).toBeVisible();
        await expect(page.locator(content)).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const head = await edges(cover), body = await edges(page.locator(content));
        if (url === "/settings") {
          const { viewport, gutter, pageWidth } = await page.evaluate(() => {
            const css = getComputedStyle(document.documentElement);
            return { viewport: document.documentElement.clientWidth, gutter: parseFloat(css.getPropertyValue("--gutter")), pageWidth: parseFloat(css.getPropertyValue("--w-page")) };
          });
          const expectedWidth = Math.min(viewport - 2 * gutter, pageWidth);
          expect(body.width).toBe(expectedWidth);
          expect(body.left).toBe((viewport - expectedWidth) / 2);
          expect(body.right).toBe((viewport + expectedWidth) / 2);
        }
        aligned(head, body);
        expect(body.left).toBe(home.left);
        expect(body.right).toBe(home.right);
        if (reference) aligned(reference, head);
        reference = head;
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
  } finally { await request.delete(`/api/trips/${trip.id}`); }
});

test("settings cards stack, model input remains usable, and primary actions align right", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/settings");
  await page.evaluate(() => document.fonts.ready);
  const ai = page.locator(".settings-ai"), prompts = page.locator(".settings-prompts");
  const [a, b] = await Promise.all([edges(ai), edges(prompts)]);
  expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(1);
  aligned(a, b);
  const rowGap = await page.locator(".settings-panel-ai-service").evaluate(element => parseFloat(getComputedStyle(element).rowGap));
  expect(b.top).toBeGreaterThan(a.bottom);
  expect(Math.abs(b.top - a.bottom - rowGap)).toBeLessThanOrEqual(1);

  const connectionFields = ai.locator(".settings-connection-fields");
  const gridColumns = await connectionFields.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(" ").length);
  expect(gridColumns).toBe(1);
  const orderedFields = [
    ai.getByLabel("连接方式", { exact: true }),
    ai.getByLabel("服务地址", { exact: true }),
    ai.getByLabel("密钥", { exact: true }),
    ai.getByLabel("模型", { exact: true }),
  ];
  const fieldBoxes = await Promise.all(orderedFields.map(field => edges(field, true)));
  for (let index = 1; index < fieldBoxes.length; index++) {
    expect(fieldBoxes[index].top).toBeGreaterThan(fieldBoxes[index - 1].bottom);
    expect(Math.abs(fieldBoxes[index].left - fieldBoxes[0].left)).toBeLessThanOrEqual(1);
  }
  const modelInput = ai.locator("#ai-model");
  const modelRow = connectionFields.locator(".settings-field-row").filter({ has: modelInput });
  const fetchModels = modelRow.getByRole("button", { name: "获取模型列表", exact: true });
  const [modelBox, fetchBox, modelRowBox] = await Promise.all([
    edges(modelInput, true), edges(fetchModels, true), edges(modelRow, true),
  ]);
  expect(modelBox.width).toBeGreaterThan(600);
  expect(modelBox.width).toBeGreaterThan(fetchBox.width);
  expect(Math.abs(modelBox.height - 44)).toBeLessThanOrEqual(1);
  expect(Math.abs(fetchBox.height - 44)).toBeLessThanOrEqual(1);
  expect(Math.abs(modelBox.bottom - fetchBox.bottom)).toBeLessThanOrEqual(1);
  expect(Math.abs(modelBox.left - modelRowBox.left)).toBeLessThanOrEqual(1);
  expect(modelBox.right).toBeLessThan(fetchBox.left);
  expect(Math.abs(fetchBox.right - modelRowBox.right)).toBeLessThanOrEqual(1);

  for (const card of [ai, prompts]) {
    await expect(card).toHaveCSS("border-top-width", "0px");
    const shadow = await card.evaluate(element => {
      const probe = document.createElement("div");
      probe.style.boxShadow = "var(--elev-1)";
      element.append(probe);
      const expected = getComputedStyle(probe).boxShadow;
      probe.remove();
      return { actual: getComputedStyle(element).boxShadow, expected };
    });
    expect(shadow.actual).not.toBe("none");
    expect(shadow.actual).toBe(shadow.expected);
    const actions = card.locator(".settings-card-actions");
    await expect(actions.locator("button").nth(1)).toHaveClass(/app-primary-cta/);
    const first = await edges(actions.locator("button").first(), true), primary = await edges(actions.locator("button").nth(1), true);
    expect(first.right).toBeLessThan(primary.left);
    expect(Math.abs((first.top + first.bottom) / 2 - (primary.top + primary.bottom) / 2)).toBeLessThanOrEqual(1);
    const actionBox = await edges(actions, true), cardBox = await edges(card, true);
    expect(first.left).toBeGreaterThanOrEqual(actionBox.left);
    expect(Math.abs(primary.right - actionBox.right)).toBeLessThanOrEqual(1);
    const fields = await edges(card.locator(".settings-connection-fields, .settings-prompt-fields"), true);
    const actionMargin = await actions.evaluate(element => parseFloat(getComputedStyle(element).marginTop));
    expect(actionMargin).toBe(24);
    expect(Math.abs(actionBox.top - fields.bottom - actionMargin)).toBeLessThanOrEqual(1);
    const cardInset = await card.evaluate(element => {
      const css = getComputedStyle(element);
      return parseFloat(css.paddingBottom) + parseFloat(css.borderBottomWidth);
    });
    expect(Math.abs(cardBox.bottom - actionBox.bottom - cardInset)).toBeLessThanOrEqual(1);
  }
  await expect(prompts.getByText(/版本\s*\d/)).toHaveCount(0);
  await expect(page.getByTestId("prompt-readiness")).toHaveText(/^(?:已自定义|使用默认)$/);
  await expect(page.getByTestId("prompt-readiness")).toHaveAttribute("data-revision", /\d+/);
  await expect(ai.locator(".settings-card-actions button").first()).toHaveText("测试连接");
  await expect(prompts.locator(".settings-card-actions button").first()).toHaveText("恢复默认");
});

test("settings source cards align at the top and weather ends after its content", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/settings#sources");
  const map = page.getByRole("region", { name: "地图服务设置", exact: true });
  const weather = page.getByRole("region", { name: "天气服务设置", exact: true });
  await expect(weather).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const [mapBox, weatherBox, weatherEnd] = await Promise.all([edges(map, true), edges(weather, true), edges(weather.locator(".source-details"), true)]);
  expect(Math.abs(mapBox.top - weatherBox.top)).toBeLessThanOrEqual(1);
  expect(weatherBox.bottom - weatherEnd.bottom).toBeLessThanOrEqual(30);
  const modules = await edges(page.locator(".settings-panel-sources"), true);
  aligned(modules, await edges(page.locator(".settings-search"), true));
});

test("runtime cards stretch to equal row heights with visible storage status pills", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/runtime");
  for (const row of [".runtime-row-top", ".runtime-row-bottom"]) {
    const cards = page.locator(`${row} > section`), a = await edges(cards.nth(0)), b = await edges(cards.nth(1));
    expect(Math.abs(a.top - b.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(a.bottom - b.bottom)).toBeLessThanOrEqual(1);
  }
  await expect(page.getByLabel("数据与备份状态").locator("li")).toHaveCount(2);
  await expect(page.getByLabel("数据与备份状态")).toContainText("JSON 完整快照");
});

test("West Lake tuning preview, randomize button and verified candidates share both edges", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/settings#gallery");
  await page.getByRole("button", { name: "编辑风景：西湖", exact: true }).click();
  const editor = page.locator(".studio-editor");
  await expect(editor.getByText("来自开源图库，看不中可以换一批。", { exact: true })).toBeVisible();
  await expect(editor.getByRole("button", { name: "换一批", exact: true })).toBeEnabled();
  for (const width of [1440, 1920, 700, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    const preview = await edges(editor.locator(".studio-editor-preview"));
    const fields = await edges(editor.locator(".studio-editor-fields"));
    for (const selector of [".studio-randomize", ".studio-sliders", ".studio-candidates"]) aligned(fields, await edges(editor.locator(selector), true));
    const frames = editor.locator(".studio-editor-preview figure > div");
    const first = await edges(frames.first(), true), last = await edges(frames.last(), true);
    expect(Math.abs(first.width - last.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(first.height - last.height)).toBeLessThanOrEqual(1);
    aligned(preview, { left: first.left, right: last.right });
    if (width >= 768) {
      aligned(preview, first);
      aligned(preview, last);
      expect(last.top).toBeGreaterThan(first.bottom);
    } else {
      expect(Math.abs(first.top - last.top)).toBeLessThanOrEqual(1);
      expect(last.left).toBeGreaterThan(first.right);
    }
    for (const frame of await frames.all()) aligned(await edges(frame, true), await edges(frame.locator("img, svg"), true));
  }
  const pictures = editor.locator(".studio-candidates img");
  expect(await pictures.count()).toBeGreaterThanOrEqual(1);
  for (const img of await pictures.all()) {
    expect(await img.getAttribute("src")).toMatch(/^\/(?:images\/gallery\/|api\/gallery\/candidate-photo\/)/);
    await expect.poll(() => img.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(await img.getAttribute("alt")).not.toMatch(/luyken|bucklin|gamble|zhyin1986|black.and.white|solar|timestamp/i);
  }
});
