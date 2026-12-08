import { type Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { openRequirements, selectPlanView } from "./workspace-helpers";
import { database as prisma } from "./database";
import { requestFixture } from "../helpers/plan-fixtures";


function futureDates() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 21);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const format = (date: Date) =>
    `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, "0")}-${`${date.getDate()}`.padStart(2, "0")}`;
  return { startDate: format(start), endDate: format(end) };
}

async function createConfirmedTrip(page: Page) {
  const createResponse = await page.request.post("/api/trips", {
    headers: { Origin: "http://127.0.0.1:3100" },
    data: { originalRequest: "阶段06浏览器验收：两天长沙基础行程。" },
  });
  expect(createResponse.status()).toBe(201);
  const { trip } = (await createResponse.json()) as {
    trip: { id: string };
  };
  const dates = futureDates();
  const draftResponse = await page.request.patch(`/api/trips/${trip.id}/request`, {
    headers: { Origin: "http://127.0.0.1:3100" },
    data: {
      expectedRequestRevision: 1,
      request: {
        destination: "长沙",
        startDate: dates.startDate,
        endDate: dates.endDate,
        travelerCount: 2,
        budgetAmountCents: 150000,
        budgetScope: "total",
        pace: "balanced",
        interests: ["城市漫步"],
        accommodation: null,
        constraints: [],
        fieldSources: {
          destination: "user_confirmed",
          startDate: "program_derived",
          endDate: "program_derived",
          travelerCount: "user_confirmed",
          budgetAmountCents: "user_confirmed",
          budgetScope: "user_confirmed",
          pace: "user_confirmed",
          interests: "user_confirmed",
          accommodation: "unspecified",
          constraints: "unspecified",
        },
      },
    },
  });
  expect(draftResponse.status()).toBe(200);
  const confirmResponse = await page.request.post(
    `/api/trips/${trip.id}/request/confirm`,
    { headers: { Origin: "http://127.0.0.1:3100" }, data: { expectedRequestRevision: 2 } },
  );
  expect(confirmResponse.status()).toBe(200);
  return trip.id;
}

async function seedTimelinePlan(tripId: string, confirmedHotel = false) {
  const dates = futureDates();
  const requestSnapshot = {
    destination: "长沙",
    startDate: dates.startDate,
    endDate: dates.endDate,
    travelerCount: 2,
    budgetAmountCents: 150000,
    budgetScope: "total",
    pace: "balanced",
    interests: ["城市漫步"],
    accommodation: null,
    constraints: [],
    fieldSources: {
      destination: "user_confirmed",
      startDate: "program_derived",
      endDate: "program_derived",
      travelerCount: "user_confirmed",
      budgetAmountCents: "user_confirmed",
      budgetScope: "user_confirmed",
      pace: "user_confirmed",
      interests: "user_confirmed",
      accommodation: "unspecified",
      constraints: "unspecified",
    },
  };
  const event = (
    id: string,
    dayNumber: number,
    type: string,
    title: string,
    startTime: string,
    endTime: string,
  ) => ({
    id,
    dayNumber,
    date: dayNumber === 1 ? dates.startDate : dates.endDate,
    startTime,
    endTime,
    type,
    title,
    locationName: type === "preparation" ? null : "长沙区域",
    suggestedDurationSeconds: 3600,
    costDraftCents: null,
    costStatus: "pending_confirmation",
    note: null,
  });
  const events = [
    event("d1-preparation", 1, "preparation", "当日准备", "07:30", "07:50"),
    event("d1-breakfast", 1, "meal", "早餐", "08:00", "08:45"),
    event("departure", 1, "departure_transport", "前往长沙", "09:00", "10:00"),
    event("d1-activity", 1, "activity", "城市公园散步", "11:00", "12:00"),
    event("d1-lunch", 1, "meal", "午餐", "12:30", "13:30"),
    event("d1-rest", 1, "rest", "回酒店休息", "14:00", "14:30"),
    event(
      "d1-optional",
      1,
      "activity",
      "可选城市展览",
      "15:00",
      "16:00",
    ),
    event("d1-hotel", 1, "accommodation", "住宿区域", "20:00", "22:00"),
    event("d2-preparation", 2, "preparation", "返程前准备", "07:30", "07:50"),
    event("d2-breakfast", 2, "meal", "早餐", "08:00", "08:45"),
    event("d2-activity", 2, "activity", "湘江边散步", "10:00", "12:00"),
    event("d2-lunch", 2, "meal", "午餐", "12:30", "13:30"),
    event("d2-rest", 2, "rest", "休息", "14:00", "14:30"),
    event("return", 2, "return_transport", "返程", "17:00", "19:00"),
  ];
  const plan = await prisma.planVersion.create({
    data: {
      tripId,
      versionNumber: 1,
      requestRevision: 2,
      requestSnapshot: JSON.stringify(requestSnapshot),
      events: JSON.stringify(events.map((event) => confirmedHotel && event.id === "d1-hotel" ? { ...event, status: "confirmed" } : event)),
      pendingItems: JSON.stringify([
        {
          id: "ticket",
          category: "transport_ticket",
          title: "确认去返程车票",
          reason: "本阶段没有实时余票依据。",
          requiredBefore: dates.startDate,
        },
      ]),
      validationResults: JSON.stringify({
        status: "valid",
        errors: [],
        warnings: [],
      }),
      requirementUpToDate: true,
    },
  });
  await prisma.trip.update({
    where: { id: tripId },
    data: { currentPlanVersionId: plan.id, status: "planned" },
  });
}

function mockedPlan(tripId: string, versionNumber = 1) {
  const dates = futureDates();
  const plan = {
    id: `plan-${versionNumber}`,
    tripId,
    versionNumber,
    requestRevision: 2,
    requestSnapshot: {
      destination: "长沙",
      startDate: dates.startDate,
      endDate: dates.endDate,
      travelerCount: 2,
      budgetAmountCents: 150000,
      budgetScope: "total",
      pace: "balanced",
      interests: ["城市漫步"],
      accommodation: null,
      constraints: [],
      fieldSources: {},
    },
    events: [
      {
        id: "preparation",
        dayNumber: 1,
        date: dates.startDate,
        startTime: "07:30",
        endTime: "07:50",
        type: "preparation",
        title: "当日准备",
        locationName: null,
        suggestedDurationSeconds: 1200,
        costDraftCents: null,
        costStatus: "pending_confirmation",
        note: null,
      },
      {
        id: "departure",
        dayNumber: 1,
        date: dates.startDate,
        startTime: "08:00",
        endTime: "10:00",
        type: "departure_transport",
        title: "前往长沙",
        locationName: "出发站",
        suggestedDurationSeconds: 7200,
        costDraftCents: 12000,
        costStatus: "estimated",
        note: "班次与价格待确认",
      },
      {
        id: "activity",
        dayNumber: 1,
        date: dates.startDate,
        startTime: "11:00",
        endTime: "13:00",
        type: "activity",
        title: "湘江边散步",
        locationName: "湘江风光带",
        suggestedDurationSeconds: 7200,
        costDraftCents: null,
        costStatus: "pending_confirmation",
        note: null,
      },
      {
        id: "return-preparation",
        dayNumber: 2,
        date: dates.endDate,
        startTime: "16:00",
        endTime: "16:20",
        type: "preparation",
        title: "返程前检查",
        locationName: null,
        suggestedDurationSeconds: 1200,
        costDraftCents: null,
        costStatus: "pending_confirmation",
        note: null,
      },
      {
        id: "return",
        dayNumber: 2,
        date: dates.endDate,
        startTime: "17:00",
        endTime: "19:00",
        type: "return_transport",
        title: "返程",
        locationName: "长沙站",
        suggestedDurationSeconds: 7200,
        costDraftCents: null,
        costStatus: "pending_confirmation",
        note: null,
      },
    ],
    pendingItems: [
      {
        id: "ticket",
        category: "transport_ticket",
        title: "确认去返程车票",
        reason: "本阶段没有实时余票依据。",
        requiredBefore: dates.startDate,
      },
    ],
    validationResults: {
      status: "valid",
      errors: [],
      warnings: [],
    },
    requirementUpToDate: true,
    isCurrent: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return {
    ...plan,
    costs: plan.events.map((event) => ({
      id: `cost-${event.id}`,
      linkedEventId: event.id,
      category:
        event.type === "departure_transport" ||
        event.type === "return_transport"
          ? "transport"
          : event.type === "activity"
            ? "ticket"
            : "other",
      currency: "CNY",
      unit: "one_time",
      unitAmountCents: event.costDraftCents,
      unitAmountMaxCents: null,
      quantity: null,
      certainty:
        event.costStatus === "estimated"
          ? "estimated"
          : "pending_confirmation",
      paymentStatus: "not_paid",
      source: "ai_draft",
      eventRemoved: false,
      note: null,
    })),
  };
}

test("shows a generated basic plan and keeps costs visibly unverified", async ({
  page,
}) => {
  const tripId = await createConfirmedTrip(page);
  await page.route(`**/api/trips/${tripId}/plans/generate`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ plan: mockedPlan(tripId) }),
    });
  });

  await page.goto(`/trips/${tripId}`);
  await expect(
    page.getByRole("heading", { name: "你的旅行想法，已妥善收藏" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^显影旅程$/ }).click();

  await expect(
    page.getByTestId("plan-version-select").filter({ hasText: "第 1 版" }),
  ).toBeVisible();
  await expect(page.getByText(/已生成第 1 版/)).toBeVisible();
  await selectPlanView(page, "budget");
  const budget = page.locator("#plan-panel-budget");
  await expect(budget.getByRole("heading", { name: "已知小计", exact: true })).toBeVisible();
  await expect(budget.getByText("120 元", { exact: true }).first()).toBeVisible();
  await expect(budget.getByText("另 4 项未计入（金额待确认）", { exact: true })).toBeVisible();
  await expect(budget.getByText("金额不完整，暂无法判断是否超预算", { exact: true })).toBeVisible();
  await expect(budget.getByTestId("budget-category-bar")).toBeVisible();
  await expect(budget.getByTestId("budget-cost-list").getByText("待确认", { exact: true }).first()).toBeVisible();
  await selectPlanView(page, "timeline");
  await expect(page.getByRole("list", { name: "当天的行程" }).getByText("前往长沙", { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "当天的行程" }).getByText("湘江边散步", { exact: true })).toBeVisible();
  await expect(page.getByText("120 元").first()).toBeVisible();
  await expect(page.locator("[data-timeline-level=experience]").first()).toBeVisible();
  await expect(page.getByText("确认去返程车票")).toBeVisible();

  await openRequirements(page);
  await page.getByLabel("目的地", { exact: true }).fill("株洲");
  await expect(page.getByTestId("compact-trip-header")).toContainText("需求有修改未保存");
  await expect(page.getByRole("button", { name: "重新生成", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "保存并重新生成行程", exact: true })).toBeEnabled();
});

test("overview switches days and plan versions without mixing request snapshots", async ({
  page,
}) => {
  const tripId = await createConfirmedTrip(page);
  const dates = futureDates();
  const fourDayEnd = new Date(`${dates.endDate}T00:00:00`);
  fourDayEnd.setDate(fourDayEnd.getDate() + 2);
  const format = (date: Date) =>
    `${date.getFullYear()}-${`${date.getMonth() + 1}`.padStart(2, "0")}-${`${date.getDate()}`.padStart(2, "0")}`;
  const fourDayDates = {
    startDate: dates.startDate,
    endDate: format(fourDayEnd),
  };
  const longDestination =
    "内蒙古自治区呼伦贝尔市额尔古纳国家湿地公园周边小镇";
  const snapshotFor = (destination: string) => ({
    ...requestFixture(4),
    destination,
    startDate: fourDayDates.startDate,
    endDate: fourDayDates.endDate,
    travelerCount: 4,
    budgetAmountCents: 600000,
    budgetScope: "total",
    pace: "packed",
    interests: ["湿地", "小镇"],
    accommodation: null,
    constraints: [],
  });
  const event = (
    id: string,
    dayNumber: number,
    type: string,
    title: string,
  ) => {
    const date = new Date(`${fourDayDates.startDate}T00:00:00`);
    date.setDate(date.getDate() + dayNumber - 1);
    return {
      id,
      dayNumber,
      date: format(date),
      startTime: "09:00",
      endTime: "10:30",
      type,
      title,
      locationName: null,
      suggestedDurationSeconds: 5400,
      costDraftCents: null,
      costStatus: "pending_confirmation",
      note: null,
    };
  };
  const overviewPlan = (versionNumber: number, destination: string) => {
  const plan = {
    id: `overview-plan-${versionNumber}`,
    tripId,
    versionNumber,
    requestRevision: versionNumber === 1 ? 2 : 3,
    requestSnapshot: snapshotFor(destination),
    events: [
      event("departure", 1, "departure_transport", "抵达目的地"),
      event("wetland", 2, "activity", "草原湿地漫步"),
      event("town", 3, "activity", "小镇骑马体验"),
      event("return", 4, "return_transport", "第4天返程"),
    ],
    pendingItems: [
      {
        id: "route",
        category: "route",
        title: "确认小镇间交通",
        reason: "本阶段没有路线核验依据。",
        requiredBefore: fourDayDates.startDate,
      },
    ],
    validationResults: {
      status: "valid",
      errors: [],
      warnings: [],
    },
    requirementUpToDate: true,
    isCurrent: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  return {
    ...plan,
    costs: plan.events.map((event) => ({
      id: `cost-${event.id}`,
      linkedEventId: event.id,
      category:
        event.type === "departure_transport" ||
        event.type === "return_transport"
          ? "transport"
          : event.type === "activity"
            ? "ticket"
            : "other",
      currency: "CNY",
      unit: "one_time",
      unitAmountCents: event.costDraftCents,
      unitAmountMaxCents: null,
      quantity: null,
      certainty: "pending_confirmation",
      paymentStatus: "not_paid",
      source: "ai_draft",
      eventRemoved: false,
      note: null,
    })),
  };
};

  let releaseRegeneration!: () => void;
  const regenerationGate = new Promise<void>((resolve) => { releaseRegeneration = resolve; });
  const generationGuards: number[] = [];
  await page.route(`**/api/trips/${tripId}/plans/generate`, async (route) => {
    const body = route.request().postDataJSON();
    generationGuards.push(body.expectedRequestRevision);
    if (body.expectedRequestRevision === 3) await regenerationGate;
    const record = await prisma.tripRequest.findUniqueOrThrow({ where: { tripId } });
    expect(record.confirmedRevision).toBe(body.expectedRequestRevision);
    const draft = body.expectedRequestRevision === 2
      ? overviewPlan(1, longDestination)
      : { ...mockedPlan(tripId), versionNumber: 2, requestRevision: 3, requestSnapshot: JSON.parse(record.confirmedRequest!) };
    expect(body.expectedPlanVersion).toBe(draft.versionNumber === 1 ? null : 1);
    const stored = await prisma.planVersion.create({ data: {
      tripId, versionNumber: draft.versionNumber, requestRevision: draft.requestRevision,
      requestSnapshot: JSON.stringify(draft.requestSnapshot), events: JSON.stringify(draft.events),
      costs: JSON.stringify(draft.costs), pendingItems: JSON.stringify(draft.pendingItems),
      validationResults: JSON.stringify(draft.validationResults), requirementUpToDate: true,
    } });
    await prisma.trip.update({ where: { id: tripId }, data: { currentPlanVersionId: stored.id, status: "planned" } });
    await route.fulfill({ json: { plan: { ...draft, id: stored.id } } });
  });

  await page.goto(`/trips/${tripId}`);
  await page.getByRole("button", { name: "显影旅程", exact: true }).click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  const days = page.getByRole("group", { name: "选择行程日期", exact: true });
  await expect(days).toHaveAttribute("data-review", "plan-days");
  await expect(days.getByRole("button")).toHaveCount(4);
  await expect(days.locator("time").first()).toHaveAttribute("datetime", fourDayDates.startDate);
  await expect(days.locator("time").last()).toHaveAttribute("datetime", fourDayDates.endDate);
  await selectPlanView(page, "budget");
  const budgetSummary = page.locator('[aria-labelledby="plan-budget-summary-title"]');
  await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("人数", { exact: true }) })).toHaveText("人数4 人");
  await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("总预算", { exact: true }) })).toHaveText("总预算6000 元");
  await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("晚数", { exact: true }) })).toHaveText("晚数3 晚");
  await selectPlanView(page, "timeline");
  await days.getByRole("button", { name: /第 4 天/ }).click();
  await expect(days.getByRole("button", { name: /第 4 天/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("list", { name: "当天的行程" }).getByText("第4天返程", { exact: true })).toBeVisible();

  await openRequirements(page);
  // The latest requirements differ from this version's four-day snapshot.
  await expect(page.getByLabel("出行人数", { exact: true })).toHaveValue("2");
  await expect(page.getByLabel("预算（元，可选）", { exact: true })).toHaveValue("1500");
  await page.getByLabel("目的地", { exact: true }).fill("株洲");
  await expect(page.getByRole("button", { name: "重新生成", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "保存并重新生成行程", exact: true }).click();
  try {
    await expect(page.getByRole("button", { name: "停止等待", exact: true })).toBeVisible();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    await expect(page.getByText("需求改过了，这一版还是按原来的需求排的。", { exact: false })).toBeVisible();
    const originalPlan = await prisma.planVersion.findFirstOrThrow({ where: { tripId, versionNumber: 1 } });
    expect(JSON.parse(originalPlan.pendingItems)).toEqual(expect.arrayContaining([expect.objectContaining({ title: "确认小镇间交通" })]));
    await expect(page.getByRole("list", { name: "当天的行程" }).getByText("第4天返程", { exact: true })).toBeVisible();
    await selectPlanView(page, "budget");
    await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("总预算", { exact: true }) })).toHaveText("总预算6000 元");
  } finally { releaseRegeneration(); }
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 2 版");
  await expect(page.getByText("需求改过了，这一版还是按原来的需求排的。", { exact: false })).toHaveCount(0);
  await selectPlanView(page, "timeline");
  await expect(days.getByRole("button")).toHaveCount(2);
  await expect(days.getByRole("button", { name: /第 1 天/ })).toHaveAttribute("aria-pressed", "true");
  await selectPlanView(page, "budget");
  await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("总预算", { exact: true }) })).toHaveText("总预算1500 元");
  expect(generationGuards).toEqual([2, 3]);
  await page.getByTestId("plan-version-select").click();
  await page.getByRole("link", { name: /^第 1 版/ }).click();
  await expect(page).toHaveURL(/planVersion=1/);
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
  await selectPlanView(page, "budget");
  await expect(page.getByText("这是旧版本，只能查看。", { exact: true })).toBeVisible();
  await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("总预算", { exact: true }) })).toHaveText("总预算6000 元");
  await selectPlanView(page, "timeline");
  await expect(days.getByRole("button")).toHaveCount(4);
  await days.getByRole("button", { name: /第 4 天/ }).click();
  await expect(page.getByRole("list", { name: "当天的行程" }).getByText("第4天返程", { exact: true })).toBeVisible();
});

test("cancelled and failed generation preserve the confirmed idea and allow manual retry", async ({
  page,
}) => {
  const tripId = await createConfirmedTrip(page);
  let calls = 0;
  let releaseFirstRoute: (() => void) | undefined;
  const firstRouteGate = new Promise<void>((resolve) => {
    releaseFirstRoute = resolve;
  });
  await page.route(`**/api/trips/${tripId}/plans/generate`, async (route) => {
    calls += 1;
    if (calls === 1) {
      await firstRouteGate;
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 502,
      contentType: "application/json",
      body: JSON.stringify({ error: "AI 服务超时，请稍后重试。" }),
    });
  });

  await page.goto(`/trips/${tripId}`);
  const generateButton = page.getByTestId("planning-recovery-card").getByRole("button", { name: /^(显影旅程|重新显影 →)$/ });
  await generateButton.click();
  const cancelButton = page.getByRole("button", { name: "停止等待" });
  await expect(cancelButton).toBeVisible();
  await expect(page.getByTestId("plan-planning-progress").locator("..")).toBeDisabled();
  await cancelButton.click();
  releaseFirstRoute?.();
  await expect(page.getByText("已停止等待。核对时尚未生成新版本，你可以手动重试。")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "已停止等待，向往已为你留好" }),
  ).toBeVisible();

  await generateButton.click();
  await expect(page.getByTestId("planning-recovery-card").getByRole("alert")).toHaveText("本次 AI 连接中断，已停止等待。旅行想法已保存，你可以手动重试。");
  await expect(
    page.getByRole("heading", { name: "显影暂时中断，向往已为你留好" }),
  ).toBeVisible();
  await expect(generateButton).toBeEnabled();
  expect(calls).toBe(2);
});

test("timeline edits, locks, closing without saving, and cross-midnight times persist", async ({
  page,
}) => {
  const tripId = await createConfirmedTrip(page);
  await seedTimelinePlan(tripId);
  await page.setViewportSize({ width: 390, height: 844 });

  try {
    await page.goto(`/trips/${tripId}`);
    const activityButton = page.getByRole("button", {
      name: /^第 \d+ 项：城市公园散步$/,
    });
    await activityButton.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: /编辑：城市公园散步/ }),
    ).toBeVisible();

    await page.locator('input[type="time"]').fill("08:00");
    await page
      .getByLabel("时长（分钟）", { exact: true })
      .fill("180");
    await page.getByRole("button", { name: "保存修改" }).click();
    await expect(
      page.getByText(/与.*的时段重叠/),
    ).toBeVisible();

    await page.locator('input[type="time"]').fill("23:00");
    await page.getByLabel("时长（分钟）", { exact: true }).fill("120");
    await page.getByLabel("备注").fill("夜间抵达后活动");
    await page.getByLabel("锁定这项安排").check();
    await page.getByRole("button", { name: "保存修改" }).click();

    await expect(page.getByText("已保存为第 2 版")).toBeVisible();
    await expect(page.getByText("23:00–次日 01:00")).toBeVisible();
    await expect(page.getByText("已锁定").first()).toBeVisible();
    await expect(page.locator("[data-timeline-level=briefing]").first()).toBeVisible();

    await page.reload();
    await expect(page.getByText("23:00–次日 01:00")).toBeVisible();
    await expect(page.getByTestId("timeline-event-note").filter({ hasText: "夜间抵达后活动" })).toBeVisible();

    await expect(activityButton).toHaveAttribute("aria-expanded", "true");
    await page.getByRole("button", { name: "收起编辑", exact: true }).click();
    await expect(activityButton).toHaveAttribute("aria-expanded", "false");
    await activityButton.click();
    await expect(page.locator('input[type="time"]')).toBeDisabled();
    await expect(page.getByRole("button", { name: "移除安排" })).toBeDisabled();

    await page.getByLabel("保持锁定（取消勾选才能修改）", { exact: true }).uncheck();
    const unlocking = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/trips/${tripId}/plans/2`);
    await page.getByRole("button", { name: "保存修改" }).click();
    const unlocked = await unlocking;
    expect(unlocked.status()).toBe(200);
    expect((await unlocked.json()).plan).toMatchObject({ versionNumber: 3, editRevision: 0 });
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 3 版");
    await expect(page.getByLabel("锁定这项安排")).not.toBeChecked();
    await expect(page.locator('input[type="time"]')).toBeEnabled();
    await expect(page.locator('input[type="time"]')).toHaveValue("23:00");
    await expect(page.getByLabel("时长（分钟）", { exact: true })).toHaveValue("120");
    await expect(page.getByLabel("备注")).toHaveValue("夜间抵达后活动");

    await page.getByRole("button", { name: /^第 \d+ 项：可选城市展览$/ }).click();
    await page.locator('input[type="time"]').fill("16:30");
    await page.getByRole("button", { name: "收起编辑", exact: true }).click();
    await expect(page.getByTestId("timeline-event-editor")).not.toBeVisible();
    const beforeReopen = await prisma.planVersion.findFirstOrThrow({ where: { tripId, versionNumber: 3 } });
    expect(JSON.parse(beforeReopen.events).find((event: { id: string }) => event.id === "d1-optional").startTime).toBe("15:00");
    await page.reload();
    await page.getByRole("button", { name: /^第 \d+ 项：可选城市展览$/ }).click();
    await expect(page.locator('input[type="time"]')).toHaveValue("15:00");

    const removal = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/trips/${tripId}/plans/3`);
    await page.getByRole("button", { name: "移除安排" }).click();
    const removed = await removal;
    expect(removed.status()).toBe(200);
    expect((await removed.json()).plan).toMatchObject({ versionNumber: 4, editRevision: 0 });
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 4 版");
    await expect(page.getByRole("button", { name: /可选城市展览/ })).toHaveCount(0);
    const historical = await prisma.planVersion.findFirstOrThrow({ where: { tripId, versionNumber: 3 } });
    expect(historical.events).toBe(beforeReopen.events);
    const current = await prisma.planVersion.findFirstOrThrow({ where: { tripId, versionNumber: 4 } });
    expect(JSON.parse(current.events).some((event: { id: string }) => event.id === "d1-optional")).toBe(false);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).currentPlanVersionId).toBe(current.id);

    const layout = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
  } finally {
    await prisma.trip.delete({ where: { id: tripId } });
  }
});

test("legacy duration cannot move times on note or lock edits, and protected regeneration is visibly rejected", async ({ page }) => {
  const tripId = await createConfirmedTrip(page);
  await seedTimelinePlan(tripId, true);
  try {
    const historyBefore = await prisma.planVersion.findFirstOrThrow({ where: { tripId, versionNumber: 1 } });
    await page.goto(`/trips/${tripId}`);
    await page.getByRole("button", { name: /^第 \d+ 项：住宿区域$/ }).click();
    await expect(page.getByLabel("时长（分钟）", { exact: true })).toHaveValue("120");
    await page.getByLabel("备注").fill("只改备注，入住时间不变");
    const noteSaving = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/trips/${tripId}/plans/1`);
    await page.getByRole("button", { name: "保存修改" }).click();
    const noteSaved = await noteSaving;
    expect(noteSaved.status()).toBe(200);
    expect((await noteSaved.json()).plan).toMatchObject({ versionNumber: 1, editRevision: 1 });
    await expect(page.getByText("已保存为第 1 版")).toBeVisible();
    await expect(page.getByText("20:00–22:00")).toBeVisible();
    await page.getByLabel("锁定这项安排").check();
    const lockSaving = page.waitForResponse((response) => response.request().method() === "PATCH" && new URL(response.url()).pathname === `/api/trips/${tripId}/plans/1`);
    await page.getByRole("button", { name: "保存修改" }).click();
    const lockSaved = await lockSaving;
    expect(lockSaved.status()).toBe(200);
    expect((await lockSaved.json()).plan).toMatchObject({ versionNumber: 1, editRevision: 2 });
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    await expect(page.getByLabel("时长（分钟）", { exact: true })).toHaveValue("120");
    await expect(page.getByLabel("时长（分钟）", { exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "重新生成", exact: true }).click();
    await expect(page.getByText(/重新生成可能覆盖这些事实，已保留当前计划/)).toBeVisible();
    expect(await prisma.planVersion.count({ where: { tripId } })).toBe(1);
    const revisions = await prisma.planEditRevision.findMany({ where: { planVersionId: historyBefore.id }, orderBy: { revision: "asc" } });
    expect(revisions.map((revision) => ({ revision: revision.revision, operation: revision.operation }))).toEqual([
      { revision: 1, operation: "note" }, { revision: 2, operation: "lock" },
    ]);
    for (const [index, revision] of revisions.entries()) {
      expect(JSON.parse(revision.snapshot).events.find((event: { id: string }) => event.id === "d1-hotel")).toMatchObject({
        startTime: "20:00", endTime: "22:00", suggestedDurationSeconds: 3600, status: "confirmed",
        locked: index === 1, note: "只改备注，入住时间不变",
      });
    }
    expect((await prisma.planVersion.findUniqueOrThrow({ where: { id: historyBefore.id } })).events).toBe(historyBefore.events);
    expect((await prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).currentPlanVersionId).toBe(historyBefore.id);
    await page.reload();
    await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版");
    await expect(page.getByText("20:00–22:00")).toBeVisible();
    await expect(page.getByRole("button", { name: /^第 \d+ 项：住宿区域$/ })).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByLabel("时长（分钟）", { exact: true })).toHaveValue("120");
    await expect(page.getByLabel("保持锁定（取消勾选才能修改）", { exact: true })).toBeChecked();
  } finally {
    await prisma.trip.delete({ where: { id: tripId } });
  }
});

async function seedBudgetPlan(tripId: string) {
  const dates = futureDates();
  const requestSnapshot = {
    destination: "长沙",
    startDate: dates.startDate,
    endDate: dates.endDate,
    travelerCount: 2,
    budgetAmountCents: 150000,
    budgetScope: "total",
    pace: "balanced",
    interests: ["城市漫步"],
    accommodation: null,
    constraints: [],
    fieldSources: {
      destination: "user_confirmed",
      startDate: "program_derived",
      endDate: "program_derived",
      travelerCount: "user_confirmed",
      budgetAmountCents: "user_confirmed",
      budgetScope: "user_confirmed",
      pace: "user_confirmed",
      interests: "user_confirmed",
      accommodation: "unspecified",
      constraints: "unspecified",
    },
  };
  const event = (
    id: string,
    dayNumber: number,
    type: string,
    title: string,
    startTime: string,
    endTime: string,
  ) => ({
    id,
    dayNumber,
    date: dayNumber === 1 ? dates.startDate : dates.endDate,
    startTime,
    endTime,
    type,
    title,
    locationName: type === "preparation" ? null : "长沙区域",
    suggestedDurationSeconds: 3600,
    costDraftCents: null,
    costStatus: "pending_confirmation",
    note: null,
  });
  const events = [
    event("d1-preparation", 1, "preparation", "当日准备", "07:30", "07:50"),
    event("d1-breakfast", 1, "meal", "早餐", "08:00", "08:45"),
    event("departure", 1, "departure_transport", "前往长沙", "09:00", "10:00"),
    event("d1-activity", 1, "activity", "城市公园散步", "11:00", "12:00"),
    event("d1-taxi", 1, "local_transport", "打车前往展览", "12:10", "12:30"),
    event("d1-lunch", 1, "meal", "午餐", "12:40", "13:30"),
    event("d1-optional", 1, "activity", "可选城市展览", "14:00", "15:00"),
    event("d1-rest", 1, "rest", "回酒店休息", "15:10", "15:40"),
    event("d1-hotel", 1, "accommodation", "住宿区域", "20:00", "22:00"),
    event("d2-preparation", 2, "preparation", "返程前准备", "07:30", "07:50"),
    event("d2-breakfast", 2, "meal", "早餐", "08:00", "08:45"),
    event("d2-activity", 2, "activity", "湘江边散步", "10:00", "12:00"),
    event("d2-lunch", 2, "meal", "午餐", "12:30", "13:30"),
    event("d2-rest", 2, "rest", "休息", "14:00", "14:30"),
    event("return", 2, "return_transport", "返程", "17:00", "19:00"),
  ];
  const cost = (
    id: string,
    category: string,
    unitAmountCents: number | null,
    overrides: Record<string, unknown> = {},
  ) => ({
    id: `cost-${id}`,
    linkedEventId: id,
    category,
    currency: "CNY",
    unit: "one_time",
    unitAmountCents,
    unitAmountMaxCents: null,
    quantity: null,
    certainty:
      unitAmountCents === null ? "pending_confirmation" : "user_confirmed",
    paymentStatus: "not_paid",
    source: unitAmountCents === null ? "ai_draft" : "user_confirmed",
    eventRemoved: false,
    note: null,
    ...overrides,
  });
  const costs = [
    cost("d1-preparation", "other", null),
    cost("d1-breakfast", "meal", null),
    cost("departure", "transport", 48600),
    cost("d1-activity", "ticket", 6000),
    cost("d1-taxi", "local_transport", 8000, {
      certainty: "estimated",
      source: "ai_draft",
    }),
    cost("d1-lunch", "meal", 26000),
    cost("d1-optional", "ticket", null),
    cost("d1-rest", "other", 12000),
    cost("d1-hotel", "accommodation", 28000),
    cost("d2-preparation", "other", null),
    cost("d2-breakfast", "meal", null),
    cost("d2-activity", "ticket", null),
    cost("d2-lunch", "meal", null),
    cost("d2-rest", "other", null),
    cost("return", "transport", null),
  ];
  const plan = await prisma.planVersion.create({
    data: {
      tripId,
      versionNumber: 1,
      requestRevision: 2,
      requestSnapshot: JSON.stringify(requestSnapshot),
      events: JSON.stringify(events),
      costs: JSON.stringify(costs),
      pendingItems: JSON.stringify([
        {
          id: "price",
          category: "price",
          title: "确认主要费用",
          reason: "本阶段没有实时价格依据。",
          requiredBefore: dates.startDate,
        },
      ]),
      validationResults: JSON.stringify({
        status: "valid",
        errors: [],
        warnings: [],
      }),
      requirementUpToDate: true,
    },
  });
  await prisma.trip.update({
    where: { id: tripId },
    data: { currentPlanVersionId: plan.id, status: "planned" },
  });
}

test("budget tab shows totals from the plan snapshot and persists confirmed amounts", async ({
  page,
}) => {
  const tripId = await createConfirmedTrip(page);
  await seedBudgetPlan(tripId);

  try {
    const draftResponse = await page.request.patch(
      `/api/trips/${tripId}/request`,
      {
        headers: { Origin: "http://127.0.0.1:3100" },
        data: {
          expectedRequestRevision: 2,
          request: {
            destination: "长沙",
            startDate: futureDates().startDate,
            endDate: futureDates().endDate,
            travelerCount: 4,
            budgetAmountCents: 300000,
            budgetScope: "total",
            pace: "balanced",
            interests: ["城市漫步"],
            accommodation: null,
            constraints: [],
            fieldSources: {
              destination: "user_confirmed",
              startDate: "program_derived",
              endDate: "program_derived",
              travelerCount: "user_confirmed",
              budgetAmountCents: "user_confirmed",
              budgetScope: "user_confirmed",
              pace: "user_confirmed",
              interests: "user_confirmed",
              accommodation: "unspecified",
              constraints: "unspecified",
            },
          },
        },
      },
    );
    expect(draftResponse.status()).toBe(200);

    await page.goto(`/trips/${tripId}`);
    await expect(page.getByText("需求改过了，这一版还是按原来的需求排的。", { exact: false })).toBeVisible();
    await selectPlanView(page, "budget");
    await expect(page.getByRole("heading", { name: "已知小计", exact: true })).toBeVisible();
    await expect(page.getByText("1286 元").first()).toBeVisible();
    const budgetSummary = page.locator('[aria-labelledby="plan-budget-summary-title"]');
    await expect(budgetSummary.locator("dl > div")).toHaveText([
      "已知人均643 元", "人数2 人", "房间按 1 间房估算", "晚数1 晚", "总预算1500 元", "已付暂无已付记录",
    ]);
    await expect(budgetSummary.getByText("另 9 项未计入（金额待确认）", { exact: true })).toBeVisible();
    await expect(budgetSummary.getByText("金额不完整，暂无法判断是否超预算", { exact: true })).toBeVisible();
    await expect(page.getByText("9 笔待确认", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: /可选城市展览/ }).click();
    await page
      .getByLabel("单价（元）")
      .fill("70");
    await page.getByRole("radio", { name: "已支付", exact: true }).locator("..").click(); await expect(page.getByRole("radio", { name: "已支付", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "确认金额" }).click();
    await expect(
      page.getByText("已保存，存为第 2 版。"),
    ).toBeVisible();
    await expect(page.getByText("1356 元").first()).toBeVisible();

    await page.reload();
    await selectPlanView(page, "budget");
    await expect(page.getByText("1356 元").first()).toBeVisible();
    await expect(budgetSummary.locator("dl > div").filter({ has: page.getByText("已付", { exact: true }) })).toHaveText("已付70 元");
    await expect(
      budgetSummary.locator("dl > div").filter({ has: page.getByText("总预算", { exact: true }) }),
    ).toHaveText("总预算1500 元");

    await page.getByTestId("plan-version-select").click();
    await page.getByRole("link", { name: /^第 1 版/ }).click();
    await expect(
      page.getByTestId("plan-version-select").filter({ hasText: "第 1 版" }),
    ).toBeVisible();
    await selectPlanView(page, "budget");
    await expect(page.getByText("这是旧版本，只能查看。", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: /前往长沙/ }).click();
    const historicalCost = page.locator('[aria-labelledby="plan-cost-edit-title"]');
    await expect(historicalCost.locator("dl > dt")).toHaveText(["单价", "最高", "计价方式", "票数", "付款情况"]);
    await expect(historicalCost.locator("dl > dd")).toHaveText(["486 元", "没填", "一次性", "没填", "未支付"]);
    await expect(historicalCost.getByRole("button", { name: "确认金额" })).toHaveCount(0);
    await expect(historicalCost.getByLabel("单价（元）")).toHaveCount(0);
    await expect(historicalCost.locator("input, select, form")).toHaveCount(0);
  } finally {
    await prisma.trip.delete({ where: { id: tripId } });
  }
});
