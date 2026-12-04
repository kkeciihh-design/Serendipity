import fs from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { database as db } from "./database";
import { planFixture, requestFixture } from "../helpers/plan-fixtures";
import { derivePlanCosts } from "../../lib/budget";
import { preparePlanForStorage, validatePlan } from "../../lib/plan";

const output = path.resolve("output/batch-seven");

async function inspectLayout(page: Page) {
  return page.evaluate(() => {
    const visible = (node: Element) => {
      const box = node.getBoundingClientRect(), css = getComputedStyle(node);
      return box.width > 0 && box.height > 0 && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && css.visibility === "visible" && css.display !== "none";
    };
    const actions = [...document.querySelectorAll("button, a.btn-primary, a.btn-secondary, nav a, summary")].filter(visible);
    const wrapped: string[] = [], overlaps: string[] = [];
    for (const action of actions) {
      // Export history rows deliberately contain a timestamp and a separate descriptive subtitle.
      if (action.closest('[aria-labelledby$="-history"]')) continue;
      const walker = document.createTreeWalker(action, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.textContent?.trim() || !node.parentElement || !visible(node.parentElement) || getComputedStyle(node.parentElement).position === "absolute") continue;
        const range = document.createRange(); range.selectNodeContents(node);
        if (range.getClientRects().length > 1) wrapped.push(action.textContent?.trim() ?? "");
      }
    }
    const inViewport = actions.filter(action => { const b = action.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight; });
    for (let i = 0; i < inViewport.length; i++) for (let j = i + 1; j < inViewport.length; j++) {
      const a = inViewport[i], b = inViewport[j];
      if (a.contains(b) || b.contains(a)) continue;
      const fixed = (element: Element): boolean => getComputedStyle(element).position === "fixed" || Boolean(element.parentElement && fixed(element.parentElement));
      // Scrollable content can pass behind the fixed bottom navigation; its own buttons must stay separate.
      if (fixed(a) !== fixed(b)) continue;
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1) overlaps.push((a.textContent?.trim() || a.getAttribute("aria-label")) + " / " + (b.textContent?.trim() || b.getAttribute("aria-label")));
    }
    const context = document.createElement("canvas").getContext("2d")!;
    function rgba(value: string) {
      context.clearRect(0, 0, 1, 1); context.fillStyle = value; context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].map((value, index) => index === 3 ? value / 255 : value);
    }
    function blend(fg: number[], bg: number[]) { return [0, 1, 2].map(i => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1); }
    function luminance(color: number[]) {
      return color.slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    }
    const lowContrast: { text: string; ratio: number; required: number }[] = [];
    let checkedText = 0, imageBackedText = 0;
    for (const element of document.querySelectorAll("body *")) {
      if (!visible(element) || element.closest("[disabled], [aria-disabled=true], .sr-only, svg, iframe, option")) continue;
      const text = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.textContent?.trim()).join(" ").trim();
      if (!text) continue;
      const parents: Element[] = []; let parent: Element | null = element;
      while (parent) { parents.unshift(parent); parent = parent.parentElement; }
      if (parents.some(node => getComputedStyle(node).backgroundImage !== "none") || element.closest('[data-surface="stage"], .hero-landscape, .editorial-cover, .trip-cover')) { imageBackedText++; continue; }
      let background = [255, 255, 255, 1];
      for (const node of parents) background = blend(rgba(getComputedStyle(node).backgroundColor), background);
      const css = getComputedStyle(element), fg = blend(rgba(css.color), background);
      const [a, b] = [luminance(fg), luminance(background)].sort((a, b) => b - a);
      const ratio = (a + 0.05) / (b + 0.05);
      const required = parseFloat(css.fontSize) >= 24 || (parseFloat(css.fontSize) >= 18.66 && parseInt(css.fontWeight) >= 700) ? 3 : 4.5;
      checkedText++;
      if (ratio + 0.03 < required) lowContrast.push({ text: text.slice(0, 80), ratio: Math.round(ratio * 100) / 100, required });
    }
    return { viewport: innerWidth, scrollWidth: document.documentElement.scrollWidth, wrapped: [...new Set(wrapped)], overlaps, lowContrast, checkedText, imageBackedText };
  });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(viewport.width + "px: final route, console and layout acceptance", async ({ page, request }) => {
    test.setTimeout(180_000);
    await fs.mkdir(output, { recursive: true });
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const created = await request.post("/api/trips", { data: { originalRequest: "杭州两日轻松漫步：第七批最终验收合成样本。" } });
    expect(created.status()).toBe(201);
    const { trip } = await created.json();
    const snapshot = requestFixture(2, { destination: "杭州" });
    expect((await request.patch("/api/trips/" + trip.id + "/request", { data: { expectedRequestRevision: 1, request: snapshot } })).ok()).toBe(true);
    expect((await request.post("/api/trips/" + trip.id + "/request/confirm", { data: { expectedRequestRevision: 2 } })).ok()).toBe(true);
    const content = preparePlanForStorage(planFixture(snapshot)), costs = derivePlanCosts(content.events);
    const row = await db.planVersion.create({ data: { tripId: trip.id, versionNumber: 1, requestRevision: 2, requestSnapshot: JSON.stringify(snapshot), events: JSON.stringify(content.events), costs: JSON.stringify(costs), pendingItems: JSON.stringify(content.pendingItems), validationResults: JSON.stringify(validatePlan(content, snapshot, costs)) } });
    await db.trip.update({ where: { id: trip.id }, data: { currentPlanVersionId: row.id, status: "planned" } });
    await page.goto("/settings");
    await expect(page.locator("#model-settings")).toBeVisible();
    expect((await page.request.get("/api/settings")).status()).toBe(200);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    const root = "/trips/" + trip.id;
    const routes = [
      ["home", "/?rotation=off"], ["trips", "/trips"], ["detail", root],
      ["budget", root + "?view=budget"], ["preparation", root + "?view=checklist"], ["map", root + "?view=map"],
      ["execute", root + "/execute"], ["text", root + "/text"], ["mobile", root + "/mobile"],
      ["pdf", root + "/pdf"], ["long-image", root + "/image"],
      ["settings", "/settings"], ["sources", "/settings#sources"], ["gallery", "/settings#gallery"],
      ["data-management", "/settings#data-management"], ["runtime", "/runtime"],
    ];
    const results = [];
    try {
      for (const [name, url] of routes) {
        const response = await page.goto(url);
        if (response) expect(response.status(), url).toBe(200);
        else await expect(page).toHaveURL(new RegExp(url.replace(/[.*+?^$()|[\]\\]/g, "\\$&") + "$"));
        await expect(page.getByRole("main")).toBeVisible();
        if (["detail", "budget", "preparation", "map"].includes(name)) {
          await expect(page.getByTestId("compact-trip-header")).toBeVisible();
          const view = ({ detail: "timeline", budget: "budget", preparation: "checklist", map: "map" } as Record<string, string>)[name];
          await expect(page.locator("#plan-panel-" + view)).toBeVisible();
        }
        if (["text", "mobile", "pdf", "long-image"].includes(name)) {
          const label = ({ text: "生成文字", mobile: "生成手机一页版", pdf: "生成 PDF", "long-image": "生成长图" } as Record<string, string>)[name];
          await expect(page.getByRole("button", { name: label, exact: true })).toBeEnabled();
        }
        if (["settings", "sources", "gallery", "data-management"].includes(name)) await expect(page.locator("#panel-" + (name === "settings" ? "ai-service" : name))).toBeVisible();
        if (name === "home") await expect(page.getByTestId("hero-landscape")).toBeVisible();
        if (name === "trips") await expect(page.locator("#trips-title")).toBeVisible();
        await expect(page.locator("[data-review-loading]")).toHaveCount(0, { timeout: 20_000 });
        await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }" });
        await page.evaluate(() => document.fonts.ready);
        if (name === "preparation") await expect(page.getByRole("button", { name: "添加事项", exact: true })).toBeEnabled();
        for (const image of await page.locator("main img").all()) {
          if (!await image.isVisible()) continue;
          await image.scrollIntoViewIfNeeded();
          await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).complete && (node as HTMLImageElement).naturalWidth > 0), { message: name + " image loaded" }).toBe(true);
        }
        await page.evaluate(() => window.scrollTo(0, 0));
        if (name === "execute") {
          await page.getByRole("button", { name: "开始旅行", exact: true }).click();
          await expect(page.getByRole("button", { name: "完成这一步", exact: true })).toBeEnabled();
          await page.getByRole("button", { name: "完成这一步", exact: true }).click();
          await expect(page.getByText(/已完成 1 \//)).toBeVisible();
        }
        if (name === "text") {
          await page.getByRole("button", { name: "生成文字", exact: true }).click();
          await expect(page.getByLabel("行程文字", { exact: true })).toBeVisible();
        }
        const layout = await inspectLayout(page);
        results.push({ name, url, ...layout });
        await page.screenshot({ path: path.join(output, name + "-" + viewport.width + ".png"), fullPage: true, animations: "disabled" });
        await page.screenshot({ path: path.join(output, name + "-" + viewport.width + "-viewport.png"), animations: "disabled" });
        expect.soft(layout.scrollWidth, name + " horizontal overflow").toBeLessThanOrEqual(viewport.width);
        expect.soft(layout.overlaps, name + " overlapping actions").toEqual([]);
        expect.soft(layout.wrapped, name + " wrapped button labels").toEqual([]);
        expect.soft(layout.lowContrast, name + " text contrast").toEqual([]);
      }
      expect(errors, "browser console/page errors").toEqual([]);
    } finally {
      await fs.writeFile(path.join(output, "acceptance-" + viewport.width + ".json"), JSON.stringify({ viewport, errors, routes: results }, null, 2));
      // Keep this isolated synthetic trip for the review exporter run after E2E.
    }
  });
}
