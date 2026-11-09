import fs from "node:fs/promises";
import path from "node:path";
import { assertTestDataTree } from "../../scripts/test-data-safety.mjs";
import { test, expect } from "./fixtures";

async function clearTestGallery() {
  const directory = assertTestDataTree(path.resolve("test-data/e2e/gallery"));
  await fs.rm(directory, { recursive: true, force: true });
}
test.beforeAll(clearTestGallery);
test.afterAll(clearTestGallery);

test("sample sketches keep distinct scenery and visible landmarks in their dialogs", async ({ page }) => {
  await page.goto("/?mode=sketch&rotation=off"); await openWallpaper(page);
  const cards = page.getByTestId("sample-trip-card");
  for (const [index, scene, motif, features] of [
    [0, "jiangnan", "bridge", ["west-lake-bridge"]],
    [1, "karst", "pavilion", ["karst-pavilion"]],
    [2, "coast", "lighthouse", ["qingdao-pier", "huilan-pavilion", "red-white-lighthouse"]],
  ] as const) {
    await expect(cards.nth(index).locator("svg[data-landscape-archetype]")).toHaveAttribute("data-landscape-archetype", scene);
    await cards.nth(index).locator('button[aria-haspopup="dialog"]').click();
    const cover = page.getByTestId("sample-trip-cover");
    await expect(cover.locator("svg")).toHaveAttribute("data-landscape-archetype", scene);
    const frame = await cover.boundingBox();
    const landmark = await cover.locator(`[data-landscape-motif="${motif}"]`).boundingBox();
    // Wide cover crops may clip the top of a landmark; its real SVG geometry
    // must stay in the lower half of the canvas and intersect the visible cover.
    expect(landmark!.y + landmark!.height).toBeGreaterThan(frame!.y);
    expect(landmark!.y).toBeLessThan(frame!.y + frame!.height);
    for (const selector of [`[data-landscape-motif="${motif}"]`, ...features.map(feature => `[data-landscape-feature="${feature}"]`)]) {
      const element = cover.locator(selector);
      await expect(element).toHaveCount(1);
      const geometry = await element.evaluate(node => {
        const group = node as SVGGraphicsElement;
        const bounds = group.getBBox();
        const matrix = group.ownerSVGElement!.getScreenCTM()!.inverse().multiply(group.getScreenCTM()!);
        const corners = [[bounds.x, bounds.y], [bounds.x + bounds.width, bounds.y], [bounds.x, bounds.y + bounds.height], [bounds.x + bounds.width, bounds.y + bounds.height]]
          .map(([x, y]) => new DOMPoint(x, y).matrixTransform(matrix));
        return { width: bounds.width, height: bounds.height, top: Math.min(...corners.map(point => point.y)) };
      });
      expect(geometry.width).toBeGreaterThan(0);
      expect(geometry.height).toBeGreaterThan(0);
      expect(geometry.top).toBeGreaterThan(450);
    }
    await page.keyboard.press("Escape");
  }
});

test("automation keeps a deterministic cover, explicit URLs choose a scene", async ({page})=>{
  await page.clock.install(); await page.goto("/"); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","jiuzhaigou");
  await page.clock.fastForward(310000); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","jiuzhaigou");
  await page.goto("/?gallery=dunhuang"); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","dunhuang");
  await page.clock.fastForward(310000); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","dunhuang");
});

test("normal browser restores its cover, rotates at either interval, and pauses",async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,"webdriver",{get:()=>false}));
  await page.clock.install(); await page.goto("/"); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","jiuzhaigou");
  await page.getByRole("heading",{level:1}).click();
  await page.clock.fastForward(30010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.getByRole("switch",{name:"自动轮换"}).click(); await page.clock.fastForward(60000); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.reload(); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.getByRole("switch",{name:"自动轮换"}).click(); await page.getByLabel("轮换间隔",{exact:true}).selectOption("300000"); await page.getByRole("heading",{level:1}).click();
  await page.clock.fastForward(30010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.clock.fastForward(270010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","li-river");
  await page.reload(); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","li-river");
});

test("one-name creation persists both modes, preserves trip input, and deletes cleanly",async({page,request})=>{
  test.setTimeout(90000);
  await page.goto("/"); await openWallpaper(page); await page.getByTestId("trip-request-input").fill("保留我正在写的旅行想法");
  await page.getByRole("button",{name:/灵感造景/}).click();
  const dialog=page.getByRole("dialog",{name:"一句向往，自成画境"});
  await expect(page.getByLabel("向往的景点")).toBeFocused();
  await page.getByLabel("向往的景点").fill("长白山天池");
  await page.getByRole("button",{name:"生成我的画境"}).click();
  await expect(dialog.locator(".studio-result")).toBeVisible({timeout:45000});
  const id=await page.getByTestId("home-gallery").getAttribute("data-destination"); expect(id).toMatch(/^custom-/);
  await expect(dialog.locator(".studio-preview-pair img")).toBeVisible(); await expect(dialog.locator(".studio-preview-pair svg")).toBeVisible();
  await page.getByRole("button",{name:"前往首页欣赏 →"}).click(); await expect(page.getByTestId("trip-request-input")).toHaveValue("保留我正在写的旅行想法");
  await page.getByRole("button",{name:"素描手账模式"}).click(); await expect(page.getByTestId("hero-landscape").locator("svg")).toHaveAttribute("data-landscape-scene",id!);
  await page.reload(); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination",id!);
  await page.getByRole("button",{name:/灵感造景/}).click(); await page.getByRole("button",{name:"移除画境：长白山天池"}).click(); await expect(page.getByRole("button",{name:"移除画境：长白山天池"})).toHaveCount(0);
  expect((await request.get(`/api/gallery/${id}/photo`)).status()).toBe(404);
});

test("mobile studio is keyboard dismissible, input failures are recoverable",async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.goto("/"); await openWallpaper(page);
  const trigger=page.getByRole("button",{name:/灵感造景/});await trigger.click();
  await page.getByLabel("向往的景点").fill("苏州拙政园");
  await page.route("**/api/gallery",route=>route.request().method()==="POST"?route.fulfill({status:500,json:{error:"保存失败，请重试"}}):route.continue());
  await page.getByRole("button",{name:"生成我的画境"}).click();await expect(page.getByRole("dialog").getByRole("alert")).toContainText("保存失败"); await expect(page.getByLabel("向往的景点")).toHaveValue("苏州拙政园");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.keyboard.press("Escape");await expect(page.getByRole("dialog")).toHaveCount(0);await expect(trigger).toBeFocused();
});

test("Jiuzhaigou tuning persists the sketch and changes photography only after an explicit save", async ({ page }) => {
  test.setTimeout(90000);
  await page.goto("/settings#gallery");
  await page.getByRole("button", { name: "编辑画面：九寨沟", exact: true }).click();
  const editor = page.locator(".studio-editor");
  await expect(editor.locator(".studio-candidates img")).toHaveCount(4);
  await expect(editor.locator(".studio-editor-preview img")).toBeVisible();
  const originalPhoto = await editor.locator(".studio-editor-preview img").getAttribute("src");
  await editor.getByLabel("山势起伏", { exact: true }).fill("92");
  await editor.getByRole("button", { name: /烟波孤舟/ }).click();
  const visualSaved = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith("/api/gallery/jiuzhaigou"));
  await editor.getByRole("button", { name: "保存画面", exact: true }).click();
  expect((await visualSaved).status()).toBe(200);
  await expect(page.locator(".settings-gallery .studio-collection")).toBeVisible();
  await page.reload(); await openWallpaper(page);
  await page.getByRole("button", { name: "编辑画面：九寨沟", exact: true }).click();
  await expect(editor.getByLabel("山势起伏", { exact: true })).toHaveValue("92");
  await expect(editor.locator('[data-landscape-motif="boat"]')).toHaveCount(1);
  await expect(editor.locator(".studio-editor-preview img")).toHaveAttribute("src", originalPhoto!);
  await expect(editor.getByRole("button", { name: "换一批", exact: true })).toBeEnabled();
  await editor.locator(".studio-candidates button").nth(1).click();
  const photoSaved = page.waitForResponse(response => response.request().method() === "PATCH" && response.url().endsWith("/api/gallery/jiuzhaigou"));
  await editor.getByRole("button", { name: "保存画面", exact: true }).click();
  const savedPlace = (await (await photoSaved).json()).place;
  expect(savedPlace.photo.src).toContain("/api/gallery/jiuzhaigou/photo");
  await page.reload(); await openWallpaper(page);
  await page.getByRole("button", { name: "编辑画面：九寨沟", exact: true }).click();
  const regenerated = page.waitForResponse(response => response.url().endsWith("/api/gallery/jiuzhaigou/refresh"), { timeout: 45000 });
  await editor.getByRole("button", { name: "重新生成实景与风物志", exact: true }).click();
  const regeneratedPlace = (await (await regenerated).json()).place;
  expect(regeneratedPlace.photo).toEqual(savedPlace.photo);
  const image = await page.request.get(regeneratedPlace.photo.src);
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toContain("image/webp");
});

async function openWallpaper(page: import("@playwright/test").Page) {
  const menu = page.locator(".home-wallpaper");
  if (await menu.count() && await menu.getAttribute("open") === null) await menu.locator("summary").first().click();
}
