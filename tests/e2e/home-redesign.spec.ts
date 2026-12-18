import { expect, test } from "./fixtures";
import { useUnavailableAI } from "./workspace-helpers";

test.beforeEach(async ({ page }) => useUnavailableAI(page));

test("桌面 1440 与 1280 的灵感切片不遮挡取景框，窄屏降级为横向灵感条", async ({ page }) => {
  const browserErrors: string[] = [];
  const capsuleRail = page.getByRole("group", { name: "轻量旅程灵感" });
  page.on("pageerror", error => browserErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") browserErrors.push(message.text()); });
  for (const width of [1440, 1280, 1200, 1150, 1100, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.goto("/?rotation=off&mode=photo");
    await expect(page.locator('[data-review="open-studio"]')).toHaveText("首页风景");
    const input = page.getByTestId("trip-request-input");
    const submit = page.getByTestId("create-trip-submit");
    await expect(input).toBeVisible();
    await expect(submit).toBeVisible();
    if (width >= 1100) {
      const center = await input.boundingBox();
      const slices = page.locator('[aria-label="灵感风景切片"] article');
      await expect(slices).toHaveCount(4);
      for (let index = 0; index < await slices.count(); index++) {
        const slice = await slices.nth(index).boundingBox();
        expect(slice).not.toBeNull();
        expect(center).not.toBeNull();
        expect(slice!.x, `slice ${index + 1} is inside the left edge at ${width}px`).toBeGreaterThanOrEqual(0);
        expect(slice!.x + slice!.width, `slice ${index + 1} is inside the right edge at ${width}px`).toBeLessThanOrEqual(width);
        const overlaps = slice!.x < center!.x + center!.width && slice!.x + slice!.width > center!.x
          && slice!.y < center!.y + center!.height && slice!.y + slice!.height > center!.y;
        expect(overlaps, `slice ${index + 1} overlaps the viewfinder at ${width}px`).toBe(false);
      }
    } else {
      await expect(page.locator('[aria-label="灵感风景切片"] article')).toHaveCount(4);
      await expect(page.locator('[data-testid="hero-landscape"]')).toBeVisible();
      const box = await input.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    if (width === 390) {
      await expect(page.locator(".brand span")).toBeHidden();
      await expect(page.locator(".pasteHint")).toBeHidden();
      const quickPromptLayout = await capsuleRail.evaluate(element => {
        const buttons = [...element.querySelectorAll("button")];
        const tops = buttons.map(button => button.getBoundingClientRect().top);
        return {
          oneRow: Math.max(...tops) - Math.min(...tops) <= 1,
          scrollbarWidth: getComputedStyle(element).scrollbarWidth,
          overflowX: getComputedStyle(element).overflowX,
        };
      });
      expect(quickPromptLayout).toEqual({ oneRow: true, scrollbarWidth: "none", overflowX: "auto" });
    }
    const dimensions = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.documentElement.scrollWidth, viewportHeight: window.innerHeight, documentHeight: document.documentElement.scrollHeight }));
    expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width);
    if (width === 1440) expect(dimensions.documentHeight).toBeLessThanOrEqual(dimensions.viewportHeight);
    const captions = page.getByTestId("home-slice-caption");
    await expect(captions).toHaveCount(4);
    for (let index = 0; index < await captions.count(); index++) {
      await expect(captions.nth(index)).toHaveCSS("display", "flex");
      await expect(captions.nth(index)).toHaveCSS("justify-content", "space-between");
      await expect(captions.nth(index)).toHaveCSS("align-items", "center");
      await expect(captions.nth(index)).toHaveCSS("white-space", "nowrap");
      await expect(captions.nth(index).locator(":scope > span")).toHaveText(/^\d+\.\d+°[NS] \d+\.\d+°[EW]$/);
    }
    await expect(page.getByTestId("home-slice-beacons").locator("g")).toHaveCount(4);
    const sampleLinks = page.locator('[aria-label="示范旅程"]');
    const sampleBox = await sampleLinks.boundingBox();
    const capsuleBox = await capsuleRail.boundingBox();
    expect(sampleBox).not.toBeNull();
    expect(capsuleBox).not.toBeNull();
    expect(sampleBox!.y).toBeGreaterThanOrEqual(capsuleBox!.y + capsuleBox!.height);
    if (width === 1440) {
      const visibleBounds = { height: 900, selectors: ["[data-testid=hero-composer]", "[aria-label='示范旅程']", "[aria-label='灵感风景切片'] article"] };
      for (const selector of visibleBounds.selectors) {
        const elements = page.locator(selector);
        for (let index = 0; index < await elements.count(); index++) {
          const box = await elements.nth(index).boundingBox();
          expect(box, selector).not.toBeNull();
          expect(box!.y, selector).toBeGreaterThanOrEqual(0);
          expect(box!.y + box!.height, selector).toBeLessThanOrEqual(visibleBounds.height);
        }
      }
    }
  }
  expect(browserErrors).toEqual([]);
});

test("四张悬浮切片均将对应地点灵感带入取景框", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/?rotation=off&mode=photo");
  const input = page.getByTestId("trip-request-input");
  const original = "我想从上海出发，去一处安静的山里";
  await input.fill(original);
  const slices = page.locator('[aria-label="灵感风景切片"] article button');
  const destinations = [/九寨沟/, /杭州|西湖/, /桂林|漓江/, /宏村/];
  await expect(slices).toHaveCount(4);
  for (let index = 0; index < destinations.length; index++) {
    const previous = await input.inputValue();
    await slices.nth(index).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(destinations[index]);
    const note = page.getByRole("status").filter({ hasText: "已填入灵感" });
    await expect(note).toHaveCSS("color", "rgb(100, 116, 139)");
    const restore = note.getByRole("button", { name: "还原", exact: true });
    await expect(restore).toHaveCSS("color", "rgb(14, 165, 233)");
    await restore.click();
    await expect(input).toHaveValue(previous);
    await expect(note).toHaveCount(0);
  }
});

test("切片坐标过滤保存资料中的参考标签与季节文字", async ({ page }) => {
  await page.route("**/api/gallery", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    await route.fulfill({ json: { ...payload, overrides: { ...payload.overrides, jiuzhaigou: {
      ...payload.overrides?.jiuzhaigou, region: "四川省 · 阿坝", coordinates: "33.22° N · 103.90° E · 参考 · 秋日", prompt: "九寨沟坐标清理回归测试",
    } } } });
  });
  await page.goto("/?mode=photo&gallery=jiuzhaigou");
  const caption = page.getByTestId("home-slice-caption").first();
  await expect(caption.locator("strong")).toHaveText("九寨沟 · 四川省");
  await page.getByRole("button", { name: "把九寨沟的灵感带入取景框", exact: true }).click();
  await expect(page.getByTestId("trip-request-input")).toHaveValue("九寨沟坐标清理回归测试");
  await expect(caption.locator(":scope > span")).toHaveText("33.22°N 103.90°E");
  await expect(caption).not.toContainText(/参考|秋日/);
});

test("Ctrl+V 贴图调用现有本机车票识别，用户确认文字后再显影", async ({ page }) => {
  const imageRequests: Array<{ image?: string }> = [];
  let tripCreateRequests = 0;
  await page.route("**/api/ticket-import", async route => {
    imageRequests.push(route.request().postDataJSON() as { image?: string });
    await route.fulfill({ json: { draft: { documentKind: "ticket", segments: [{ fields: { fromName: "上海", toName: "杭州", date: "2026-12-18", departureTime: "08:00", arrivalTime: "10:00", serviceNumber: "G7312" } }] } } });
  });
  page.on("request", request => { if (request.method() === "POST" && new URL(request.url()).pathname === "/api/trips") tripCreateRequests++; });
  await page.goto("/");
  const input = page.getByTestId("trip-request-input");
  await page.evaluate(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), value => value.charCodeAt(0))], "ticket.png", { type: "image/png" }));
    document.querySelector<HTMLTextAreaElement>("#trip-request")!.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, clipboardData: transfer }));
  });
  await expect.poll(() => imageRequests.length).toBe(1);
  expect(imageRequests[0].image).toMatch(/^data:image\/png;base64,/);
  await expect(input).toHaveValue(/从上海，到杭州/);
  await expect(page.getByText(/座位号、姓名和票价不会加入旅行描述/)).toBeVisible();
  expect(tripCreateRequests).toBe(0);
});

test("取消首页等待会保留原话并暂时禁用示范和风景入口", async ({ page }) => {
  let releaseRequest!: () => void;
  const requestGate = new Promise<void>(resolve => { releaseRequest = resolve; });
  await page.route("**/api/trips/*/request/extract", async route => {
    await requestGate;
    try { await route.continue(); } catch { /* The browser may already have aborted the request. */ }
  });
  const original = "下周末想去泉州慢慢走三天，保留这句原话。";
  try {
    await page.goto("/");
    const input = page.getByTestId("trip-request-input");
    await input.fill(original);
    await page.getByTestId("create-trip-submit").click();
    await expect(page.getByTestId("trip-planning-progress")).toHaveAttribute("data-stage", "understanding");
    await expect(page.locator('[data-review="open-sample"]').first()).toBeDisabled();
    await expect(page.locator('[aria-label="灵感风景切片"] button').first()).toBeDisabled();
    await page.getByTestId("trip-planning-progress").getByRole("button", { name: "停止等待" }).click();
    await expect(page.getByTestId("trip-request-feedback")).toContainText("已停止等待");
    await expect(input).toHaveValue(original);
    await expect(page.getByTestId("create-trip-submit")).toBeEnabled();
  } finally {
    releaseRequest();
    await page.unroute("**/api/trips/*/request/extract");
  }
});

test("参考链接明确告知未抓取网页正文并加入原始想法", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("trip-request-input").fill("想去杭州慢慢走");
  await page.getByRole("button", { name: "＋ 链接" }).click();
  await page.getByLabel("参考链接").fill("https://example.com/guide");
  await page.getByRole("button", { name: "加入描述" }).click();
  await expect(page.getByTestId("trip-request-input")).toHaveValue(/https:\/\/example\.com\/guide/);
  await expect(page.getByText(/不会自动抓取网页内容/)).toBeVisible();
});


