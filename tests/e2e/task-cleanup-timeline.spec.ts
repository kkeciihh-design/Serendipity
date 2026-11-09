import { database as db } from "./database";
// A temporary Playwright test that seeds the timeline-integrity trip and
// asserts the section 三 timeline rules against the rendered detail page.
import { test, expect } from "./fixtures";
import { seedTimelineIntegrityTrip } from "./timeline-integrity-helpers";

test("timeline cards follow the minimal three-part text layout", async ({ page, request }) => {
 const seed = await seedTimelineIntegrityTrip(request, db as never);
  await page.goto(`/trips/${seed.tripId}`);
  await page.waitForTimeout(2500);

  const probe = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid="timeline-event-card"]')];
    const pills: { text: string; bg: string }[] = [];
    let categoryCapsules = 0;
    let separators = 0;
    for (const card of cards) {
      for (const el of card.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        const m = cs.backgroundColor.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/);
        if (m) {
          const alpha = m[4] === undefined ? 1 : Number.parseFloat(m[4]);
          const isWhite = m[1] === "255" && m[2] === "255" && m[3] === "255";
          const radius = Number.parseFloat(cs.borderTopLeftRadius) || 0;
          const fs = Number.parseFloat(cs.fontSize) || 0;
          const pad = Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingLeft);
          if (alpha > 0.05 && !isWhite && radius >= 6 && pad > 0 && fs <= 14) {
            // Category labels are the only coloured capsules, confined to the
            // time rail; the event body and bottom metadata remain plain text.
            if (el.matches('[class*="categoryBadge"]') && el.closest('[class*="timeRail"]') &&
              !el.closest('[class*="eventBody"], [class*="cardMetaRow"]')) {
              categoryCapsules += 1;
            } else {
              pills.push({ text: (el.textContent || "").trim().slice(0, 20), bg: cs.backgroundColor });
            }
          }
        }
        if (/factSeparator/.test(String(el.className))) separators += 1;
      }
    }
    const metaRows = [...document.querySelectorAll('[class*="factFooter"]')];
    const ruleRows = [...document.querySelectorAll('[class*="cardMetaRow"]')].filter(
      (el) => Number.parseFloat(getComputedStyle(el).borderTopWidth) >= 1,
    );
    const lead = document.querySelector('[data-testid="timeline-event-note"]');
    const leadCs = lead ? getComputedStyle(lead) : null;
    const multiItemRows = metaRows.filter(
      (el) => el.querySelectorAll('[class*="factItem"]').length > 1,
    ).length;
    return {
      cards: cards.length,
      categoryCapsules,
      categories: cards.map((card) => {
        const badge = card.querySelector('[data-testid="timeline-visit-number"]');
        const cs = getComputedStyle(card);
        const leftBorderColor = cs.borderLeftColor;
        const originalSelected = card.getAttribute("data-selected");
        const originalHighlighted = card.getAttribute("data-highlighted");
        const originalStyle = card.getAttribute("style");
        (card as HTMLElement).style.transition = "none";
        card.setAttribute("data-selected", "true");
        card.setAttribute("data-highlighted", "true");
        const selectedBorderColor = getComputedStyle(card).borderLeftColor;
        const selectedBadgeBackground = badge ? getComputedStyle(badge).backgroundColor : null;
        for (const [attribute, value] of [["data-selected", originalSelected], ["data-highlighted", originalHighlighted], ["style", originalStyle]]) {
          if (value === null) card.removeAttribute(attribute!);
          else card.setAttribute(attribute!, value!);
        }
        return {
          eventId: card.parentElement?.id.replace(/^timeline-event-/, ""),
          briefing: card.parentElement?.getAttribute("data-timeline-level") === "briefing",
          category: card.getAttribute("data-category"),
          numberedCategory: badge?.getAttribute("data-category"),
          badgeBackground: badge ? getComputedStyle(badge).backgroundColor : null,
          capsuleCategories: [...card.querySelectorAll('[class*="categoryBadge"]')].map((capsule) => capsule.getAttribute("data-category")),
          leftBorderWidth: cs.borderLeftWidth,
          leftBorderColor,
          selectedBorderColor,
          selectedBadgeBackground,
        };
      }),
      pills: pills.slice(0, 6),
      pillCount: pills.length,
      metaRows: metaRows.length,
      ruleRows: ruleRows.length,
      separators,
      multiItemRows,
      metaSample: (metaRows[0] as HTMLElement | undefined)?.innerText.replace(/\s+/g, " ").trim().slice(0, 160) ?? "",
      leadSize: leadCs?.fontSize ?? "",
      leadColor: leadCs?.color ?? "",
    };
  });

  console.log("TIMELINE PROBE:", JSON.stringify(probe, null, 2));

  expect(probe.cards, "event cards rendered").toBeGreaterThan(0);
  expect(probe.pillCount, `no coloured capsules outside category labels in the time rail: ${JSON.stringify(probe.pills)}`).toBe(0);
  expect(probe.categoryCapsules, "one coloured category capsule per expanded card").toBe(probe.categories.filter((card) => !card.briefing).length);
  const categoryByType = {
    activity: "sight", meal: "food", accommodation: "stay", departure_transport: "transit",
    local_transport: "transit", return_transport: "transit", rest: "rest", preparation: "prep",
  };
  const badgeByCategory = {
    sight: "rgb(27, 67, 50)", food: "rgb(184, 74, 39)", stay: "rgb(63, 71, 115)",
    transit: "rgb(44, 90, 115)", rest: "rgb(154, 107, 38)", prep: "rgb(154, 107, 38)",
  };
  for (const card of probe.categories) {
    const event = seed.events.find((item) => item.id === card.eventId)!;
    const expectedCategory = categoryByType[event.type] as keyof typeof badgeByCategory;
    expect(card.category, `${event.title}: category follows the actual event`).toBe(expectedCategory);
    expect(card.numberedCategory, `${event.title}: visit number shares the card category`).toBe(expectedCategory);
    expect(card.capsuleCategories, `${event.title}: rail capsule shares the card category`).toEqual(card.briefing ? [] : [expectedCategory]);
    const mainCard = ["sight", "food", "stay"].includes(expectedCategory) || ["departure_transport", "return_transport"].includes(event.type);
    expect(card.leftBorderWidth, `${event.title}: main stops stand out from transition rows`).toBe(card.briefing ? "1px" : mainCard ? "6px" : "4px");
    expect(card.leftBorderColor, `${event.title}: category accent frames the card`).toBe(card.briefing ? "rgb(230, 224, 211)" : badgeByCategory[expectedCategory]);
    expect(card.selectedBorderColor, `${event.title}: selected journal frame has a botanical accent`).toBe("rgb(128, 153, 135)");
    expect(card.badgeBackground, `${event.title}: visit medallion identifies its category`).toBe(badgeByCategory[expectedCategory]);
    expect(card.selectedBadgeBackground, `${event.title}: selecting preserves the category medallion`).toBe(card.badgeBackground);
  }
  expect(new Set(probe.categories.filter((card) => !card.briefing).map((card) => card.badgeBackground)).size, "sight, food, stay, transit and rest use distinct medallions").toBe(5);
  expect(probe.metaRows, "one metadata row per card").toBeGreaterThan(0);
  expect(probe.ruleRows, "metadata row has a hairline rule").toBeGreaterThan(0);
  // A "·" only joins items once a card actually has more than one, so at least
  // the multi-item cards must show one.
  expect(probe.separators, "metadata items joined by ·").toBeGreaterThan(0);
  expect(probe.multiItemRows, "multi-item metadata rows exist in the fixture").toBeGreaterThan(0);
  expect(
    probe.separators >= probe.multiItemRows,
    `every multi-item row has a ·: separators=${probe.separators} multiItemRows=${probe.multiItemRows}`,
  ).toBe(true);
  expect(probe.leadSize, "body text 15px").toBe("15px");
  expect(probe.leadColor, "body ink #26322B").toBe("rgb(38, 50, 43)");
});
