import { expect, test } from "./fixtures";
import { useUnavailableAI } from "./workspace-helpers";

test.beforeEach(async ({ page }) => useUnavailableAI(page));

const storageKey = "serendipity:home-gallery:v1";

test("首页四张悬浮切片、灵感贴图和示范旅程均可用，1440×900 完整收束在一屏", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);

  const input = page.getByTestId("trip-request-input");
  const composer = page.getByTestId("hero-composer");
  const submit = page.getByTestId("create-trip-submit");
  const slices = page.locator('[data-testid="home-gallery"] article');
  const sampleLinks = page.locator('[data-review="open-sample"]');
  await expect(slices).toHaveCount(4);
  await expect(page.getByTestId("home-slice-beacons").locator(":scope > g")).toHaveCount(4);
  await expect(sampleLinks).toHaveCount(3);
  await expect(composer).toBeInViewport({ ratio: 1 });
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".home-gallery-dock, .destination-nameplate, .home-place-note, .lowerHeading, main > footer")).toHaveCount(0);

  const viewport = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scrollWidth: document.documentElement.scrollWidth, height: document.documentElement.clientHeight, scrollHeight: document.documentElement.scrollHeight, y: window.scrollY }));
  expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.width);
  expect(viewport.scrollHeight).toBeLessThanOrEqual(viewport.height);
  expect(viewport.y).toBe(0);

  for (let index = 0; index < 4; index += 1) {
    const slice = slices.nth(index);
    const caption = slice.getByTestId("home-slice-caption");
    await expect(caption).toHaveCSS("display", "flex");
    await expect(caption).toHaveCSS("white-space", "nowrap");
    await expect(caption.locator("strong")).toHaveCSS("white-space", "nowrap");
    await expect(caption.locator("span")).toHaveCSS("white-space", "nowrap");
    await slice.getByRole("button").click();
    await expect(input).toBeFocused();
    await expect(input).not.toHaveValue("");
  }

  await page.getByTestId("quick-prompt").first().click();
  await expect(input).toHaveValue("慢慢走，不赶景点");
  await expect(input).toBeFocused();

  const titles = ["杭州两日轻松漫步", "成都五日美食与周边", "青岛三日海岸线"];
  for (let index = 0; index < titles.length; index += 1) {
    const trigger = sampleLinks.nth(index);
    await expect(trigger).toHaveText(["杭州二日", "成都五日", "青岛三日"][index]);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: titles[index], exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("sample-trip-details")).toBeVisible();
    await dialog.getByRole("button", { name: "关闭完整规划", exact: true }).click();
    await expect(dialog).not.toBeVisible();
  }

  await page.getByRole("button", { name: "随手遇一处", exact: true }).click();
  await expect(input).toBeFocused();
  await expect(input).not.toHaveValue("");
});

test("服务端保持首帧稳定，客户端恢复画境偏好且没有水合错误", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ key }) => localStorage.setItem(key, JSON.stringify({ mode: "sketch", destinationId: "hongcun" })), { key: storageKey });
  const response = await request.get("/");
  expect(response.ok()).toBe(true);
  const html = await response.text();
  const serverGallery = html.match(/<main\b[^>]*\bdata-testid="home-gallery"[^>]*>/)?.[0];
  expect(serverGallery).toContain('data-aesthetic="photo"');
  expect(serverGallery).toContain('data-destination="jiuzhaigou"');

  await page.goto("/");
  await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-aesthetic", "sketch");
  await expect(page.getByTestId("home-gallery")).toHaveAttribute("data-destination", "hongcun");
  await expect(page.locator('[data-testid="home-gallery"] article')).toHaveCount(4);
  await expect(page.locator('[data-testid="home-gallery"] [data-aesthetic="sketch"] svg[data-landscape-archetype]')).toHaveCount(4);
  await expect(page.getByTestId("home-slice-beacons").locator(":scope > g")).toHaveCount(4);
  expect(errors).toEqual([]);
});