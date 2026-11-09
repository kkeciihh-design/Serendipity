import { expect, test } from "./fixtures";

test("defers map requests and their deadline until the map approaches the viewport", async ({ page }) => {
  let mapRequests = 0;
  const statusFrames: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/data-management/status") statusFrames.push(request.frame().url());
  });
  await page.route("**/api/settings/map", (route) => route.fulfill({ json: { provider: "osm" } }));
  await page.route("**/api/map/config", (route) => { mapRequests++; return route.fulfill({ json: { provider: "osm" } }); });
  await page.route("https://tile.openstreetmap.org/**", (route) => route.abort("internetdisconnected"));
  // Hold the viewport boundary still while testing the real map component and
  // iframe. Releasing it below exercises normal initialization and failure UI.
  await page.addInitScript(() => {
    const observers = new Set<ControlledObserver>();
    class ControlledObserver {
      readonly root = null;
      readonly rootMargin = "200px";
      readonly thresholds = [0];
      target: Element | null = null;
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) { this.target = target; observers.add(this); }
      unobserve() { observers.delete(this); }
      disconnect() { observers.delete(this); }
      takeRecords() { return []; }
      release() {
        if (this.target) this.callback([{ isIntersecting: true, target: this.target } as IntersectionObserverEntry], this as unknown as IntersectionObserver);
      }
    }
    window.IntersectionObserver = ControlledObserver as unknown as typeof IntersectionObserver;
    (window as typeof window & { releaseMapViewport?: () => void }).releaseMapViewport = () => {
      for (const observer of [...observers]) observer.release();
    };
  });
  await page.clock.install();
  await page.goto("/settings#sources");
  const map = page.getByRole("region", { name: "地图服务设置" });
  await map.getByRole("button", { name: "测试免费地图加载" }).click();
  await expect(map.getByText("滚动到这里时加载地图，行程地点仍可查看。", { exact: true })).toBeVisible();
  await page.clock.fastForward(21_000);
  expect(mapRequests).toBe(0);
  await expect(map.locator("iframe")).toHaveCount(0);
  await expect(map.getByRole("button", { name: "重试地图" })).toHaveCount(0);

  await page.evaluate(() => (window as typeof window & { releaseMapViewport?: () => void }).releaseMapViewport?.());
  await expect(map.locator("iframe")).toHaveCount(1);
  await expect.poll(() => mapRequests).toBe(1);
  await expect(map.getByRole("button", { name: "重试地图" })).toBeVisible();
  expect(statusFrames.length).toBeGreaterThan(0);
  expect(statusFrames.every((url) => !url.includes("/map/frame"))).toBe(true);
});
