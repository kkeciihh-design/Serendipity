import { runWithDiagnosticSpan, timedRuntimeStep } from "./ai-diagnostics";
import { generatePlanDay } from "./plan-day-generation";
import { PlanningStageError, type PlanCompletion, type PlanningModelConfiguration, type PlanningTraceContext } from "./plan-generation-contract";
import { mergeGeneratedPlanDays, normalizeStagedPlan, validateStagedPlan } from "./plan-generation-merge";
import { planningSkeletonPrompt } from "./plan-generation-prompts";
import { generatePlanningStage } from "./plan-generation-stage";
import { freezePlanningSkeleton, planDayBoundary } from "./plan-skeleton";
import { runPlanningQueue } from "./planning-concurrency";
import type { RequestSnapshot } from "./trip-request";
import { tripDates } from "./plan";
import { protectedDayContext } from "./plan-retry-context";
import { writePlanningProgress } from "./planning-progress";

export async function generateStagedPlan(input: {
  tripId?: string; requestSnapshot: RequestSnapshot; originalRequest: string; targetVersion: number; requestRevision: number;
  modelConfiguration?: PlanningModelConfiguration; completion?: PlanCompletion; signal?: AbortSignal;
  traceContext: PlanningTraceContext & { deadlineAt: number };
}) {
  const totalDays = tripDates(input.requestSnapshot).length;
  const destination = input.requestSnapshot.destination ?? undefined;
  const report = (phase: "skeleton" | "days" | "validate", label: string, completedDays: number) => {
    if (input.tripId) writePlanningProgress(input.tripId, { phase, label, completedDays, totalDays, ...(destination ? { destination } : {}) });
  };
  report("skeleton", `正在构思 ${totalDays} 天整体路线骨架…`, 0);
  const { value: skeleton } = await generatePlanningStage({ ...input, stage: "plan.skeleton",
    prompt: planningSkeletonPrompt(input.requestSnapshot, input.originalRequest), maxTokens: Math.min(24_000, 4_000 + totalDays * 800),
    validate: value => freezePlanningSkeleton(value, input.requestSnapshot),
  });
  report("days", `已为你定好行程骨架，正在并行细化每日安排（0/${totalDays}）…`, 0);
  const completedDayNumbers = new Set<number>();
  const recordDay = (dayNumber: number) => {
    completedDayNumbers.add(dayNumber);
    const completedDays = completedDayNumbers.size;
    report("days", completedDays === totalDays
      ? `已完成 ${completedDays}/${totalDays} 天细节，正在核对时间衔接、通勤与预算…`
      : `已完成 ${completedDays}/${totalDays} 天细节，正在继续…`, completedDays);
  };
  const days = await runPlanningQueue(skeleton.days, (day, signal) => generatePlanDay({ ...input, skeleton,
    dayNumber: day.dayNumber, boundary: planDayBoundary(skeleton, day.dayNumber, input.requestSnapshot), signal,
  }), { signal: input.signal, deadlineAt: input.traceContext.deadlineAt, onItemComplete: day => recordDay(day.dayNumber) });
  for (;;) {
    input.signal?.throwIfAborted();
    try {
      const mergeInput = { ...input, skeleton, days };
      const assembled = await runWithDiagnosticSpan(() => timedRuntimeStep("plan.merge", () => mergeGeneratedPlanDays(mergeInput)));
      const normalized = await runWithDiagnosticSpan(() => timedRuntimeStep("plan.normalize", () => normalizeStagedPlan(mergeInput, assembled)));
      report("validate", "正在核对时间衔接、通勤与预算…", totalDays);
      const result = await runWithDiagnosticSpan(() => timedRuntimeStep("plan.validate", () => validateStagedPlan(mergeInput, normalized)));
      input.signal?.throwIfAborted();
      if (Date.now() >= input.traceContext.deadlineAt) throw new DOMException("规划总预算已耗尽。", "TimeoutError");
      return result;
    } catch (error) {
      const day = error instanceof PlanningStageError && error.dayNumber ? days.find(item => item.dayNumber === error.dayNumber) : undefined;
      if (!day || day.attempts >= 2) throw error;
      // The same two-call allowance spans local validation and later cross-day review.
      completedDayNumbers.delete(day.dayNumber);
      report("days", `正在重新细化第 ${day.dayNumber} 天并复核相邻安排…`, completedDayNumbers.size);
      const [replacement] = await runPlanningQueue([day], (existing, signal) => generatePlanDay({ ...input,
        skeleton, dayNumber: existing.dayNumber, boundary: planDayBoundary(skeleton, existing.dayNumber, input.requestSnapshot),
        existingDay: existing.output, protectedContext: protectedDayContext(days, existing.dayNumber, skeleton, input.requestSnapshot),
        feedback: (error as Error).message, signal, traceContext: { ...input.traceContext, dayAttempt: 2 },
      }), { signal: input.signal, deadlineAt: input.traceContext.deadlineAt, onItemComplete: item => recordDay(item.dayNumber) });
      days[day.dayNumber - 1] = replacement;
    }
  }
}
