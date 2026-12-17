import { expect, test } from "./fixtures";
import { openRequirements } from "./workspace-helpers";
import { requestFixture } from "../helpers/plan-fixtures";
import path from "node:path";
import { verificationEvidenceDirectory } from "../helpers/evidence-directory";
import http from "node:http";
import { database } from "./database";
import { stagedFixture } from "../helpers/staged-plan-fixtures";

const out = verificationEvidenceDirectory("reliability");
const model = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  const prompt: string = JSON.parse(Buffer.concat(chunks).toString()).messages.at(-1).content;
  const prefix = "已确认需求及字段来源是规划依据：";
  const line = prompt.split("\n").find(item => item.startsWith(prefix));
  let result: unknown;
  if (line) {
    const fixture = stagedFixture(JSON.parse(line.slice(prefix.length)));
    const day = prompt.match(/仅细化第 (\d+) 天/)?.[1];
    result = day ? fixture.days[Number(day) - 1] : fixture.skeleton;
  } else {
    result = { request: requestFixture(2, { destination: "上海", travelerCount: 3 }), openQuestions: [], defaultAssumptions: [] };
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) } }] }));
});
test.beforeAll(async () => {
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  const address = model.address();
  if (!address || typeof address === "string") throw Error("模拟服务未就绪");
  const settings = await import("../../lib/settings");
  const config = { provider: "openai-chat-completions", baseUrl: "http://127.0.0.1:" + address.port + "/v1", model: "recovery-test", apiKey: "local-test-only" };
  await settings.saveAIConfiguration(config, settings.createTestToken(config));
});
test.afterAll(async () => { await new Promise<void>(resolve => model.close(() => resolve())); });

for (const width of [1440, 390]) {
test.describe("视口 " + width, () => {
test.use({ viewport: { width, height: width === 390 ? 844 : 960 } });
test("已有预算上限时，改目标不应擅自选择保留旧上限", async ({page, request}) => {
  const {trip} = await (await request.post("/api/trips",{data:{originalRequest:"长沙，2人，总预算不超过3000元"}})).json();
  const url="/api/trips/"+trip.id+"/request";
  const snapshot=requestFixture(2,{budgetAmountCents:300000,constraints:["总预算不超过3000元"]});
  expect((await request.patch(url,{data:{expectedRequestRevision:1,request:snapshot}})).status()).toBe(200);
  await page.route("**/plans/generate",route=>route.fulfill({status:400,json:{error:"受控测试，不调用模型"}}));
  await page.goto("/trips/"+trip.id);
  await openRequirements(page);
  await page.getByLabel("预算（元，可选）",{exact:true}).fill("4000");
  await page.locator("#request-workspace").screenshot({path:path.join(out,`budget-form-${width}.png`)});
  const save=page.getByRole("button",{name:"保存并重新生成行程",exact:true});
  await expect(save).toBeDisabled();
  const options = page.locator("#request-workspace").getByRole("radio");
  await expect(options).toHaveCount(2);
  for (const option of await options.all()) await expect(option).not.toBeChecked();
  const before = (await (await request.get(url)).json()).request;
  expect(before.confirmedRevision).toBeNull();
  expect(before.requestRevision).toBe(2);
  const selected = options.nth(width === 390 ? 0 : 1);
  await selected.focus();
  await expect(selected).toBeFocused();
  await page.keyboard.press("Space");
  await expect(selected).toBeChecked();
  const generation = page.waitForRequest(req => req.url().endsWith("/plans/generate"));
  await save.click();
  await generation;
  const record = (await (await request.get(url)).json()).request;
  expect(record.confirmedRequest.budgetPolicy).toMatchObject({
    target: { amountCents: 400000, source: { kind: "user_confirmed" } },
    hardLimit: width === 390 ? { amountCents: 300000, source: { kind: "legacy_text" } } : { amountCents: 400000, source: { kind: "user_confirmed" } },
  });
  await page.reload();
  await openRequirements(page);
  await expect(page.getByLabel("预算（元，可选）",{exact:true})).toHaveValue("4000");
});
test("改原话和人数后遇到提取失败，刷新再保存不能确认旧目的地",async ({page,request})=>{
  const {trip}=await (await request.post("/api/trips",{data:{originalRequest:"长沙旅游，2人"}})).json();
  const url="/api/trips/"+trip.id+"/request";
  expect((await request.patch(url,{data:{expectedRequestRevision:1,request:requestFixture(2)}})).status()).toBe(200);
  let attempts=0,calls=0;
  await page.route("**/request/extract",route=>{attempts++;return route.fulfill({status:503,json:{error:"合成故障，本次未能整理新需求"}});});
  await page.route("**/plans/generate",route=>{calls++;return route.fulfill({status:400,json:{error:"受控测试，不调用模型"}});});
  await page.goto("/trips/"+trip.id);
  await openRequirements(page);
  await page.getByLabel("你的旅行想法",{exact:true}).fill("上海旅游，3人");
  await page.getByLabel("出行人数",{exact:true}).fill("3");
  const save=page.getByRole("button",{name:"保存并重新生成行程",exact:true});
  await save.click();
  await expect(page.locator("#request-workspace").getByRole("alert")).toContainText("合成故障");
  await page.reload();
  await openRequirements(page);
  await expect(page.getByLabel("你的旅行想法",{exact:true})).toHaveValue("上海旅游，3人");
  await page.locator("#request-workspace").screenshot({path:path.join(out,`reload-form-${width}.png`)});
  await save.click();
  await expect.poll(()=>calls+attempts).toBeGreaterThan(1);
  const record=(await (await request.get(url)).json()).request;
  console.log("retry",JSON.stringify({attempts,calls,original:record.originalRequest,confirmedRevision:record.confirmedRevision,destination:record.confirmedRequest?.destination,people:record.confirmedRequest?.travelerCount}));
  expect(record.confirmedRequest?.destination).not.toBe("长沙");
  expect(calls).toBe(0);
  expect(attempts).toBe(2);
  expect(record.confirmedRevision).toBeNull();
  expect(record.pendingDraft).toMatchObject({ destination: null, travelerCount: 3 });
  await expect(page.getByLabel("出行人数", { exact: true })).toHaveValue("3");
  await expect(page.getByLabel("目的地", { exact: true })).toHaveValue("");
  await page.unroute("**/request/extract");
  await page.unroute("**/plans/generate");
  page.on("request", req => { if (req.url().endsWith("/plans/generate")) calls++; });
  await save.click();
  await expect(page.getByTestId("plan-version-select")).toHaveText("第 1 版", { timeout: 15000 });
  await page.reload();
  const row = await database.tripRequest.findUniqueOrThrow({ where: { tripId: trip.id } });
  expect(row.requestRevision).toBe(4);
  expect(row.confirmedRevision).toBe(row.requestRevision);
  expect(JSON.parse(row.confirmedRequest!)).toMatchObject({ destination: "上海", travelerCount: 3 });
  expect(await database.planVersion.count({ where: { tripId: trip.id } })).toBe(1);
  expect(calls).toBe(1);
});
});
}

test("仅改日历后重开，保留新起止日期", async ({ page, request }) => {
  const originalRequest = "2099年3月1日去杭州玩三天";
  const { trip } = await (await request.post("/api/trips", { data: { originalRequest } })).json();
  const { completeAutoPlanningRequest } = await import("../../lib/trip-auto-planning");
  const draft = completeAutoPlanningRequest(originalRequest, requestFixture(3, { destination: "杭州" }));
  const url = "/api/trips/" + trip.id + "/request";
  expect((await request.patch(url, { data: { expectedRequestRevision: 1, request: draft } })).ok()).toBe(true);
  await page.route("**/plans/generate", route => route.fulfill({ status: 400, json: { error: "仅验证改期" } }));
  await page.goto("/trips/" + trip.id);
  await openRequirements(page);
  await page.getByLabel("出发日期", { exact: true }).fill("2099-03-08");
  await page.getByLabel("返程日期", { exact: true }).fill("2099-03-10");
  const generation = page.waitForRequest(req => req.url().endsWith("/plans/generate"));
  await page.getByRole("button", { name: "保存并重新生成行程" }).click();
  await generation;
  await page.reload();
  await openRequirements(page);
  await expect(page.getByLabel("出发日期", { exact: true })).toHaveValue("2099-03-08");
  await expect(page.getByLabel("返程日期", { exact: true })).toHaveValue("2099-03-10");
});

test("人均预算、调整人数、零元、取消与清空目标", async ({ page, request }) => {
  const { trip } = await (await request.post("/api/trips", { data: { originalRequest: "长沙两人，总预算不超过3000元" } })).json();
  const url = "/api/trips/" + trip.id + "/request";
  const draft = requestFixture(2, { budgetAmountCents: 300000, constraints: ["总预算不超过3000元"] });
  expect((await request.patch(url, { data: { expectedRequestRevision: 1, request: draft } })).ok()).toBe(true);
  await page.route("**/plans/generate", route => route.fulfill({ status: 400, json: { error: "仅核对预算" } }));
  await page.goto("/trips/" + trip.id);
  await openRequirements(page);
  const amount = page.getByLabel("预算（元，可选）", { exact: true });
  await amount.fill("1500");
  await page.getByLabel("预算口径", { exact: true }).selectOption("per_person");
  await page.getByLabel("出行人数", { exact: true }).fill("3");
  await expect(page.locator("#request-workspace")).toContainText("全程目标 4500 元");
  await amount.fill("0");
  await expect(page.locator("#request-workspace")).toContainText("全程目标 0 元");
  await page.getByRole("button", { name: "收起需求" }).click();
  expect((await (await request.get(url)).json()).request.requestRevision).toBe(2);
  await page.reload();
  await openRequirements(page);
  await amount.fill("");
  await expect(page.locator("#request-workspace").getByRole("radio")).toHaveCount(0);
  const generation = page.waitForRequest(req => req.url().endsWith("/plans/generate"));
  await page.getByRole("button", { name: "保存并重新生成行程" }).click();
  await generation;
  expect((await (await request.get(url)).json()).request.confirmedRequest.budgetPolicy).toMatchObject({ target: null, hardLimit: { amountCents: 300000 } });
});
