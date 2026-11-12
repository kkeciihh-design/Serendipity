import fs from "node:fs/promises";
import path from "node:path";
import type { GalleryDestination } from "../../lib/destination-gallery";
import { atmosphericSvg, inferLandscape } from "../../lib/landscape-template";
import { assertTestDataTree } from "../../scripts/test-data-safety.mjs";
import { database } from "./database";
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

test("normal browser restores its cover, starts rotation disabled, rotates at either interval, and pauses",async({page})=>{
  await page.addInitScript(()=>Object.defineProperty(navigator,"webdriver",{get:()=>false}));
  await page.clock.install(); await page.goto("/"); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","jiuzhaigou");
  await expect(page.getByRole("switch",{name:"自动换景",exact:true})).toHaveAttribute("aria-checked","false");
  await page.getByRole("heading",{name:"三份示范行程",exact:true}).click();
  await page.clock.fastForward(30010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","jiuzhaigou");
  await page.getByRole("switch",{name:"自动换景",exact:true}).click();
  await page.getByRole("heading",{name:"三份示范行程",exact:true}).click();
  await page.clock.fastForward(30010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.getByRole("switch",{name:"自动换景",exact:true}).click(); await page.clock.fastForward(60000); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.reload(); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.getByRole("switch",{name:"自动换景",exact:true}).click(); await page.getByLabel("换景间隔",{exact:true}).selectOption("300000"); await page.getByRole("heading",{name:"三份示范行程",exact:true}).click();
  await page.clock.fastForward(30010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","west-lake");
  await page.clock.fastForward(270010); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","li-river");
  await page.reload(); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination","li-river");
});

test("creation with an uploaded photograph persists both modes, preserves trip input, and deletes cleanly",async({page,request})=>{
  test.setTimeout(90000);
  await page.goto("/"); await openWallpaper(page); await page.getByTestId("trip-request-input").fill("保留我正在写的旅行想法");
  await page.locator('[data-review="open-studio"]').click();
  const dialog=page.getByRole("dialog",{name:"一句向往，自成画境"});
  await expect(page.getByLabel("向往的景点")).toBeFocused();
  await page.getByLabel("向往的景点").fill("长白山天池");
  await page.getByLabel("上传画境照片",{exact:true}).setInputFiles(path.resolve("public/images/gallery/changbai-lake.webp"));
  await expect(page.getByRole("button",{name:"移除所选照片",exact:true})).toBeVisible();
  // Exercise real upload/storage with local fieldnotes, independent of external services.
  const { getSettingsRecord } = await import("../../lib/settings");
  const settings=await getSettingsRecord();
  let place: GalleryDestination;
  await database.appSettings.update({where:{id:"singleton"},data:{provider:null}});
  try {
    const generated=page.waitForResponse(response=>response.request().method()==="POST"&&response.url().endsWith("/api/gallery"));
    await page.getByRole("button",{name:"生成我的画境"}).click();
    const response=await generated;
    expect(response.status()).toBe(201);
    place=(await response.json()).place;
    expect(place).toMatchObject({name:"长白山天池",photoKind:"upload",generation:"local",custom:true});
    expect(place.id).toMatch(/^custom-/);
    expect(place.photo.src).toBe(`/api/gallery/${place.id}/photo`);
  } finally {
    await database.appSettings.update({where:{id:"singleton"},data:{provider:settings.provider}});
  }
  await expect(dialog.locator(".studio-result")).toBeVisible({timeout:45000});
  await expect(dialog.locator(".studio-preview-pair img")).toBeVisible(); await expect(dialog.locator(".studio-preview-pair svg")).toBeVisible();
  await page.getByRole("button",{name:"前往首页欣赏 →"}).click(); await expect(page.getByTestId("trip-request-input")).toHaveValue("保留我正在写的旅行想法");
  await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination",place.id);
  await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-aesthetic","photo");
  const photo=await request.get(place.photo.src); expect(photo.status()).toBe(200); expect(photo.headers()["content-type"]).toContain("image/webp");
  const id=place.id;
  await page.getByRole("button",{name:"素描"}).click(); await expect(page.getByTestId("hero-landscape").locator("svg")).toHaveAttribute("data-landscape-scene",id!);
  await page.reload(); await openWallpaper(page); await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination",id!);
  await page.locator('[data-review="open-studio"]').click(); await page.getByRole("button",{name:"移除画境：长白山天池"}).click(); await expect(page.getByRole("button",{name:"移除画境：长白山天池"})).toHaveCount(0);
  expect((await request.get(`/api/gallery/${id}/photo`)).status()).toBe(404);
});

test("synthetic atmosphere API result applies its sketch and survives a reload",async({page})=>{
  const visual=inferLandscape("长白山天池");
  const place: GalleryDestination={
    id:"custom-00000000-0000-4000-8000-000000000001",name:"合成意象画境",latin:"SYNTHETIC TEST",
    region:"合成测试区域",coordinates:"",season:"合成测试季节",note:"此画境仅用于前端回归验证。意象图不代表实景照片。",
    prompt:"合成测试旅行想法",custom:true,generation:"local",photoKind:"atmosphere",photoCandidates:[],visual,
    photo:{src:"/api/gallery/custom-00000000-0000-4000-8000-000000000001/photo",alt:"合成光影意象（非实拍）",author:"合成测试",
      source:"#gallery",license:"合成测试素材",licenseUrl:"#gallery",modification:"仅供前端交互验证"},
  };
  let saved=false;
  await page.route("**/api/gallery",async route=>{
    if(route.request().method()==="POST"){
      expect(route.request().postDataJSON()).toMatchObject({name:place.name});
      saved=true;
      await route.fulfill({status:201,json:{place}});
    }else if(route.request().method()==="GET")await route.fulfill({json:{places:saved?[place]:[],overrides:{}}});
    else await route.continue();
  });
  await page.route(`**${place.photo.src}`,route=>route.fulfill({contentType:"image/svg+xml",body:atmosphericSvg(visual)}));
  await page.goto("/"); await openWallpaper(page);
  await page.locator('[data-review="open-studio"]').click();
  const dialog=page.getByRole("dialog",{name:"一句向往，自成画境"});
  await page.getByLabel("向往的景点").fill(place.name);
  await page.getByRole("button",{name:"生成我的画境"}).click();
  await expect(dialog.locator(".studio-result")).toContainText("光影意象（非实拍）");
  const gallery=page.getByTestId("home-gallery");
  await expect(gallery).toHaveAttribute("data-destination",place.id);
  await expect(gallery).toHaveAttribute("data-aesthetic","sketch");
  await dialog.getByRole("button",{name:"前往首页欣赏 →"}).click();
  await expect(dialog).toHaveCount(0);
  await expect(gallery).toHaveAttribute("data-destination",place.id);
  await expect(gallery).toHaveAttribute("data-aesthetic","sketch");
  await expect(page.getByTestId("hero-landscape").locator("svg")).toHaveAttribute("data-landscape-scene",place.id);
  await page.reload();
  await expect(gallery).toHaveAttribute("data-destination",place.id);
  await expect(gallery).toHaveAttribute("data-aesthetic","sketch");
  await expect(page.getByTestId("hero-landscape").locator("svg")).toHaveAttribute("data-landscape-scene",place.id);
});

test("mobile studio is keyboard dismissible, input failures are recoverable",async({page})=>{
  await page.setViewportSize({width:390,height:844});await page.goto("/"); await openWallpaper(page);
  const trigger=page.locator('[data-review="open-studio"]');await trigger.click();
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
  const menu = page.locator(".home-rotation");
  if (await menu.count() && await menu.getAttribute("open") === null) await menu.locator("summary").first().click();
}
