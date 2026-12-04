import { database as db } from "./database";
import { test, expect } from "./fixtures";
import { controlledBasemap } from "./basemap-helpers";
import { mockTimelineIntegrityAdvisories, seedTimelineIntegrityTrip } from "./timeline-integrity-helpers";

const ownedTrips: string[] = [];
test.afterAll(async () => {
  await db.trip.deleteMany({ where: { id: { in: ownedTrips } } });
});

for (const width of [1440, 390]) {
  test(`${width}px 选择日程直接进入卡片后的编辑区，收起保留草稿、刷新恢复已保存内容`, async ({ page, request }) => {
    const seed = await seedTimelineIntegrityTrip(request, db);
    ownedTrips.push(seed.tripId);
    await page.setViewportSize({ width, height: 900 });
    await controlledBasemap(page);
    await mockTimelineIntegrityAdvisories(page, seed);
    await page.goto(`/trips/${seed.tripId}`);

    const event = seed.events.find((item) => item.id === "integrity-d1-departure")!;
    const row = page.locator(`#timeline-event-${event.id}`);
    const trigger = row.getByRole("button", { name: `第 3 项：${event.title}`, exact: true });
    await trigger.click();
    const editor = page.getByTestId("timeline-event-editor");
    await expect(editor).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(trigger).toHaveAttribute("aria-controls", `plan-event-editor-${event.id}`);
    expect(await editor.evaluate((element) => element.parentElement?.id)).toBe(`timeline-event-${event.id}`);
    await expect.poll(() => editor.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      return top >= 0 && top < 100;
    })).toBe(true);
    await expect(editor.getByRole("heading", { name: `编辑：${event.title}`, exact: true })).toBeInViewport();

    await editor.getByRole("textbox", { name: "备注", exact: true }).fill("收起之后仍要保留的未保存输入");
    await editor.getByRole("button", { name: "收起编辑", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.press("Enter");
    await expect(editor).toBeFocused();
    await expect(editor.getByRole("textbox", { name: "备注", exact: true })).toHaveValue("收起之后仍要保留的未保存输入");
    await editor.getByRole("button", { name: "收起编辑", exact: true }).click();
    await expect(editor).toHaveCount(0);
    await page.reload();
    await trigger.press("Enter");
    await expect(editor.getByRole("textbox", { name: "备注", exact: true })).toHaveValue(event.note ?? "");
    expect(await db.planVersion.count({ where: { tripId: seed.tripId } })).toBe(1);
  });

  test(`${width}px 长备注独立展开，返程硬时间始终可见，短备注直接展示`, async ({ page, request }) => {
    const seed = await seedTimelineIntegrityTrip(request, db);
    ownedTrips.push(seed.tripId);
    const event = seed.events.find((item) => item.id === "integrity-d1-morning-sight")!;
    const deadline = "16:00 返程发车是硬时间，不可推迟。";
    event.note = `沿湖慢慢走，先欣赏眼前的水色。${"沿途选择树荫和长椅休息，遇见喜欢的小巷就停留片刻。".repeat(8)}${deadline}`;
    await db.planVersion.update({ where: { id: seed.planId }, data: { events: JSON.stringify(seed.events) } });
    await page.setViewportSize({ width, height: 900 });
    await controlledBasemap(page);
    await mockTimelineIntegrityAdvisories(page, seed);
    await page.goto(`/trips/${seed.tripId}`);

    const row = page.locator(`#timeline-event-${event.id}`);
    const note = row.getByTestId("timeline-event-note");
    await expect(note).toContainText("沿湖慢慢走，先欣赏眼前的水色。");
    await expect(note.getByTestId("timeline-note-key-details")).toHaveText(deadline);
    await expect(note.getByTestId("timeline-note-key-details")).toBeVisible();
    const details = row.locator("details").filter({ has: page.getByTestId("timeline-note-full-text") });
    await expect(details).not.toHaveAttribute("open", "");
    await expect(row.getByTestId("timeline-note-full-text")).not.toBeVisible();
    await row.getByLabel(`完整备注：${event.title}`, { exact: true }).click();
    await expect(details).toHaveAttribute("open", "");
    await expect(row.getByTestId("timeline-note-full-text")).toHaveText(event.note);
    await expect(page.getByTestId("timeline-event-editor")).toHaveCount(0);
    await expect(row.locator("button details, button summary")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const breakfast = seed.events.find((item) => item.id === "integrity-d1-breakfast")!;
    const shortRow = page.locator(`#timeline-event-${breakfast.id}`);
    await expect(shortRow.getByTestId("timeline-event-note")).toHaveText(breakfast.note ?? "");
    await expect(shortRow.getByTestId("timeline-note-full-text")).toHaveCount(0);
  });
}
