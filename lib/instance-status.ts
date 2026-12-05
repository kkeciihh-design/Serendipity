import type { InstanceState, RestoreHistory } from "../scripts/restore-core.mjs";
import { getPrismaClient, closePrismaClients } from "./prisma";

export async function getInstanceStatus(): Promise<InstanceState & { history: RestoreHistory[] }> {
  const prisma = await getPrismaClient();
  // Polling must leave the event loop available for an in-flight SQLite write
  // transaction to finish while this consistent, read-only snapshot waits.
  const [state, history] = await prisma.$transaction([
    prisma.instanceState.findUnique({ where: { id: "singleton" } }),
    prisma.$queryRaw<RestoreHistory[]>`SELECT id, phase, source, message, startedAt, finishedAt FROM "RestoreOperation" ORDER BY startedAt DESC, rowid DESC LIMIT 10`,
  ]);
  if (!state) throw new Error("实例元数据缺失，请通过项目启动器完成迁移。");
  return { ...state, history };
}

export async function closeInstanceStatusStore() { await closePrismaClients(); }
