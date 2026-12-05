import { requestFixture } from "./plan-fixtures";
import { stagedFixture } from "./staged-plan-fixtures";

export type StagedRecording = {
  formatVersion: 1;
  protocol: "staged";
  provenance: "synthetic" | "live-model";
  model: string;
  originalRequest: string;
  raw: { extraction: string; skeleton: string; days: string[] };
  expected: { dayTitles: string[][] };
};

/** Explicitly synthetic: verifies the replay wire contract, never live AI quality. */
export function syntheticStagedRecording(): StagedRecording {
  const snapshot = requestFixture(3);
  const fixture = stagedFixture(snapshot);
  return {
    formatVersion: 1, protocol: "staged", provenance: "synthetic", model: "staged-contract-fixture",
    originalRequest: `两人去长沙玩三天，${snapshot.startDate} 至 ${snapshot.endDate}，预算1500元，喜欢博物馆，请写清交通、吃饭和住宿。`,
    raw: { extraction: JSON.stringify({ request: snapshot, openQuestions: [], defaultAssumptions: [] }),
      skeleton: JSON.stringify(fixture.skeleton), days: fixture.days.map(day => JSON.stringify(day)) },
    expected: { dayTitles: fixture.days.map(day => day.events.filter(event => event.type === "activity").map(event => event.title)) },
  };
}
