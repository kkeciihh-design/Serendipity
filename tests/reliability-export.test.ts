import { createHash } from "node:crypto";
import { beforeAll, afterAll, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { isolatedDatabase } from "./helpers/test-database";
import { exportFixture } from "./helpers/export-fixtures";
import { isExportOutdated } from "../lib/export-client-state";

let env:ReturnType<typeof isolatedDatabase>;
let db:PrismaClient;
let service:typeof import("../lib/export-service");

beforeAll(async () => {
  env=isolatedDatabase("unit-review-file");
  db=new PrismaClient({datasources:{db:{url:env.databaseUrl}}});
  service=await import("../lib/export-service");
});
afterAll(async () => { await service?.closeExportStore(); await db?.$disconnect(); env?.cleanup(); });

async function createSample() {
  const {plan:p}=await exportFixture();
  const trip=await db.trip.create({data:{title:"合成",originalRequest:"长沙旅游"}});
  const tripId=trip.id;
  const snapshot=JSON.stringify(p.requestSnapshot);
  const plan=await db.planVersion.create({data:{tripId,versionNumber:1,requestRevision:2,requestSnapshot:snapshot,events:JSON.stringify(p.events),costs:JSON.stringify(p.costs),tickets:JSON.stringify(p.tickets),pendingItems:JSON.stringify(p.pendingItems),validationResults:JSON.stringify(p.validationResults)}});
  await db.trip.update({where:{id:tripId},data:{currentPlanVersionId:plan.id}});
  await db.tripRequest.create({data:{tripId,originalRequest:trip.originalRequest,requestRevision:2,confirmedRevision:2,extractedRequest:snapshot,confirmedRequest:snapshot}});
  return { tripId, plan };
}

async function bytes(tripId: string, id: string) {
  const row = await service.getExportFile(tripId, id);
  const content = row.format === "pdf" ? service.getExportPdfBytes(row) : Buffer.from(row.html);
  expect(createHash("sha256").update(content).digest("hex")).toBe(row.sha256);
  if (row.format === "long-image") {
    const part = service.getExportImagePart(row, 1);
    expect(createHash("sha256").update(part.bytes).digest("hex")).toBe(part.sha256);
  }
  return content;
}

it.each(["需求","清单","执行"])("生成手机文件后只改%s，重新读面板应提示历史文件",async field=>{
  const { tripId, plan } = await createSample();
  const f=await service.createMobileExport(tripId,{expectedPlanVersion:1,options:{}});
  const original = await bytes(tripId, f.id);
  expect(f.requirementUpToDate).toBe(true);
  expect(isExportOutdated(f,(await service.getExportPanel(tripId)).plan)).toBe(false);
  if(field==="需求") {
    const request=await import("../lib/trip-request-service");
    await request.saveRequestDraft(tripId,{expectedRequestRevision:2,originalRequest:"上海旅游"});
    expect((await db.planVersion.findUniqueOrThrow({where:{id:plan.id}})).requirementUpToDate).toBe(false);
  } else if(field==="清单") {
    const {getChecklist,saveChecklist}=await import("../lib/checklist-service");
    const list=await getChecklist(tripId,1);
    const after=await saveChecklist(tripId,{expectedRevision:0,expectedPlanVersion:1,expectedBasis:list.basis,change:{action:"complete",id:list.items[0].id,completed:true}});
    expect(after.revision).toBeGreaterThan(f.checklistRevision);
  } else {
    const {saveExecution}=await import("../lib/execution-service");
    const after=await saveExecution(tripId,{expectedPlanVersion:1,expectedRevision:0,change:{action:"start",eventId:"d1-activity"}});
    expect(after.execution.revision).toBeGreaterThan(f.executionRevision);
  }
  const now=await service.getExportPanel(tripId);
  expect(now.files[0].sha256).toBe(f.sha256);
  expect(isExportOutdated(now.files[0],now.plan)).toBe(true);
  const fresh = await service.createMobileExport(tripId, { expectedPlanVersion: 1, options: {} });
  expect(isExportOutdated(fresh, (await service.getExportPanel(tripId)).plan)).toBe(field === "需求");
  expect((await bytes(tripId, f.id)).equals(original)).toBe(true);
});

it.each(["plain-text", "markdown", "long-image", "pdf"] as const)("%s 的历史字节和来源修订独立保留", async format => {
  const { tripId } = await createSample();
  const kind = format === "plain-text" || format === "markdown" ? "text" : format;
  const panel = () => service.getExportPanel(tripId, kind);
  const generate = () => service.createExport(tripId, { format, expectedPlanVersion: 1, options: { includeMap: false } });
  const file = await generate();
  const original = await bytes(tripId, file.id);
  const current = (await panel()).plan!;
  expect(isExportOutdated(file, current)).toBe(false);
  for (const field of ["checklistRevision", "executionRevision", "advisoryRevision", "editRevision"] as const) {
    expect(isExportOutdated(file, { ...current, [field]: current[field] + 1 })).toBe(true);
  }
  expect(isExportOutdated({ ...file, advisoryRevision: undefined }, current)).toBe(true);
  const { saveExecution } = await import("../lib/execution-service");
  await saveExecution(tripId, { expectedPlanVersion: 1, expectedRevision: 0, change: { action: "start", eventId: "d1-activity" } });
  expect(isExportOutdated(file, (await panel()).plan)).toBe(true);
  const fresh = await generate();
  expect(isExportOutdated(fresh, (await panel()).plan)).toBe(false);
  expect((await bytes(tripId, file.id)).equals(original)).toBe(true);
  await (await import("../lib/trip-request-service")).saveRequestDraft(tripId, { expectedRequestRevision: 2, originalRequest: "上海旅游" });
  expect(isExportOutdated(fresh, (await panel()).plan)).toBe(true);
}, 60000);

it("渲染期间进度改变，落库的旧文件仍提示具体原因", async () => {
  const { tripId } = await createSample();
  const renderer = await import("../lib/long-image-renderer");
  const { vi } = await import("vitest");
  const { exportChangeReason } = await import("../lib/export-client-state");
  const render = renderer.screenshotLongImage;
  const spy = vi.spyOn(renderer, "screenshotLongImage").mockImplementation(async (html, prefix, signal) => {
    const { saveExecution } = await import("../lib/execution-service");
    await saveExecution(tripId, { expectedPlanVersion: 1, expectedRevision: 0, change: { action: "start", eventId: "d1-activity" } });
    return render(html, prefix, signal);
  });
  try {
    const result = await service.createExport(tripId, { format: "long-image", expectedPlanVersion: 1, options: { includeMap: false } });
    const { plan, files } = await service.getExportPanel(tripId, "long-image");
    expect(result.executionRevision).toBe(0);
    expect(plan?.executionRevision).toBe(1);
    expect(exportChangeReason(files[0], plan)).toContain("行程进度");
    expect(exportChangeReason({ ...result, executionRevision: 1, advisoryRevision: undefined }, plan)).toContain("缺少版本");
  } finally {
    spy.mockRestore();
  }
}, 60000);
