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
    let categoryLabels = 0;
    let separators = 0;
    for (const card of cards) {
      for (const el of card.querySelectorAll("*")) {
        const cs = getComputedStyle(el);
        if (el.matches('[class*="categoryBadge"]') && el.closest('[class*="timeRail"]') &&
          !el.closest('[class*="eventBody"], [class*="cardMetaRow"]')) {
          categoryLabels += 1;
        }
        const m = cs.backgroundColor.match(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/);
        if (m) {
          const alpha = m[4] === undefined ? 1 : Number.parseFloat(m[4]);
          const isWhite = m[1] === "255" && m[2] === "255" && m[3] === "255";
          const radius = Number.parseFloat(cs.borderTopLeftRadius) || 0;
          const fs = Number.parseFloat(cs.fontSize) || 0;
          const pad = Number.parseFloat(cs.paddingTop) + Number.parseFloat(cs.paddingLeft);
          if (alpha > 0.05 && !isWhite && radius >= 6 && pad > 0 && fs <= 14) {
            pills.push({ text: (el.textContent || "").trim().slice(0, 20), bg: cs.backgroundColor });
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
    const directCostRows = metaRows.filter(
      (el) => el.querySelectorAll(':scope > [data-testid="timeline-event-cost"]').length === 1,
    ).length;
    const spacedMetaRows = metaRows.filter(
      (el) => Number.parseFloat(getComputedStyle(el).columnGap) > 0,
    ).length;
    return {
      cards: cards.length,
      categoryLabels,
      categories: cards.map((card) => {
        const badge = card.querySelector('[data-testid="timeline-visit-number"]')!;
        const badgeCs = getComputedStyle(badge);
        const badgeAppearance = {
          background: badgeCs.backgroundColor,
          borderColor: badgeCs.borderColor,
          borderWidth: badgeCs.borderWidth,
          color: badgeCs.color,
        };
        const cs = getComputedStyle(card);
        const leftBorderColor = getComputedStyle(card, "::before").backgroundColor;
        const accentWidth = getComputedStyle(card, "::before").width;
        const weight = card.getAttribute("data-weight");
        const originalSelected = card.getAttribute("data-selected");
        const originalHighlighted = card.getAttribute("data-highlighted");
        const originalStyle = card.getAttribute("style");
        (card as HTMLElement).style.transition = "none";
        card.setAttribute("data-selected", "true");
        card.setAttribute("data-highlighted", "true");
        const selectedBorderColor = getComputedStyle(card).borderLeftColor;
        const selectedAccentColor = getComputedStyle(card, "::before").backgroundColor;
        const selectedBadgeCs = getComputedStyle(badge);
        const selectedBadgeAppearance = {
          background: selectedBadgeCs.backgroundColor,
          borderColor: selectedBadgeCs.borderColor,
          borderWidth: selectedBadgeCs.borderWidth,
          color: selectedBadgeCs.color,
        };
        for (const [attribute, value] of [["data-selected", originalSelected], ["data-highlighted", originalHighlighted], ["style", originalStyle]]) {
          if (value === null) card.removeAttribute(attribute!);
          else card.setAttribute(attribute!, value!);
        }
        return {
          eventId: card.parentElement?.id.replace(/^timeline-event-/, ""),
          briefing: card.parentElement?.getAttribute("data-timeline-level") === "briefing",
          category: card.getAttribute("data-category"),
          numberedCategory: badge.getAttribute("data-category"),
          badgeAppearance,
          categoryLabels: [...card.querySelectorAll('[class*="categoryBadge"]')].map((label) => {
            const labelCs = getComputedStyle(label);
            return {
              category: label.getAttribute("data-category"),
              background: labelCs.backgroundColor,
              color: labelCs.color,
              radius: labelCs.borderRadius,
              padding: labelCs.padding,
              fontSize: labelCs.fontSize,
            };
          }),
          leftBorderWidth: cs.borderLeftWidth,
          accentWidth, weight, selectedAccentColor,
          leftBorderColor,
          selectedBorderColor,
          selectedBadgeAppearance,
        };
      }),
      pills: pills.slice(0, 6),
      pillCount: pills.length,
      metaRows: metaRows.length,
      ruleRows: ruleRows.length,
      separators,
      directCostRows,
      spacedMetaRows,
      metaSample: (metaRows[0] as HTMLElement | undefined)?.innerText.replace(/\s+/g, " ").trim().slice(0, 160) ?? "",
      leadSize: leadCs?.fontSize ?? "",
      leadColor: leadCs?.color ?? "",
    };
  });

  console.log("TIMELINE PROBE:", JSON.stringify(probe, null, 2));

  expect(probe.cards, "event cards rendered").toBeGreaterThan(0);
  expect(probe.pillCount, `no coloured capsules in event cards: ${JSON.stringify(probe.pills)}`).toBe(0);
  expect(probe.categoryLabels, "one category label in the time rail per expanded card").toBe(probe.categories.filter((card) => !card.briefing).length);
  const categoryByType = {
    activity: "sight", meal: "food", accommodation: "stay", departure_transport: "transit",
    local_transport: "transit", return_transport: "transit", rest: "rest", preparation: "prep",
  };
  const inkByCategory = {
    sight: "rgb(46, 111, 82)", food: "rgb(180, 86, 47)", stay: "rgb(74, 84, 128)",
    transit: "rgb(44, 90, 115)", rest: "rgb(125, 133, 127)", prep: "rgb(125, 133, 127)",
  };
  for (const card of probe.categories) {
    const event = seed.events.find((item) => item.id === card.eventId)!;
    const expectedCategory = categoryByType[event.type] as keyof typeof inkByCategory;
    expect(card.category, `${event.title}: category follows the actual event`).toBe(expectedCategory);
    expect(card.numberedCategory, `${event.title}: visit number shares the card category`).toBe(expectedCategory);
    expect(card.categoryLabels, `${event.title}: plain rail label shares the card category`).toEqual(card.briefing ? [] : [{
      category: expectedCategory,
      background: "rgba(0, 0, 0, 0)",
      color: "rgb(98, 108, 102)",
      radius: "0px",
      padding: "0px",
      fontSize: "12px",
    }]);
    const mainCard = ["sight", "food", "stay"].includes(expectedCategory) || ["departure_transport", "return_transport"].includes(event.type);
    expect(card.leftBorderWidth, `${event.title}: main stops stand out from transition rows`).toBe("1px");
    expect(card.leftBorderColor, `${event.title}: category accent frames the card`).toBe(inkByCategory[expectedCategory]);
    expect(card.selectedBorderColor, `${event.title}: selected journal frame uses the accent-line token`).toBe("rgb(181, 204, 190)");
    expect(card.badgeAppearance, `${event.title}: white visit number identifies its category with an outlined border`).toEqual({
      background: "rgb(255, 255, 255)",
      borderColor: inkByCategory[expectedCategory],
      borderWidth: "1px",
      color: ["rest", "prep"].includes(expectedCategory) ? "rgb(82, 94, 86)" : inkByCategory[expectedCategory],
    });
    expect(card.weight).toBe(card.briefing ? "briefing" : mainCard ? "experience" : "transition");
    expect(card.accentWidth).toBe("4px");
    expect(card.selectedAccentColor).toBe(card.leftBorderColor);
    expect(card.selectedBadgeAppearance, `${event.title}: selecting preserves the category number`).toEqual(card.badgeAppearance);
  }
  expect(new Set(probe.categories.filter((card) => !card.briefing).map((card) => card.badgeAppearance.borderColor)).size, "sight, food, stay, transit and rest use distinct number borders").toBe(5);
  expect(probe.metaRows, "one metadata row per card").toBeGreaterThan(0);
  expect(probe.ruleRows, "metadata row has a hairline rule").toBeGreaterThan(0);
  expect(probe.separators, "metadata items have no separator dots").toBe(0);
  expect(probe.directCostRows, "each metadata row has a direct cost element").toBe(probe.metaRows);
  expect(
    probe.spacedMetaRows === probe.metaRows,
    `every metadata row uses a gap: spacedMetaRows=${probe.spacedMetaRows} metaRows=${probe.metaRows}`,
  ).toBe(true);
  expect(probe.leadSize, "body text 15px").toBe("15px");
  expect(probe.leadColor, "body ink uses the fg-primary token").toBe("rgb(24, 34, 29)");
});
