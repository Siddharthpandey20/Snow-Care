import { describe, expect, it } from "vitest";
import { roadsToCheck, suggestedForCrew } from "./roadsToCheck";
import type { SegmentCondition, SessionView } from "./types";

const seg = (id: string) => ({ id, name: id, geometry: [[74, 34], [74.01, 34]] }) as unknown as SessionView["scenario"]["segments"][number];
const cond = (over: Partial<SegmentCondition>): SegmentCondition => ({
  segment_id: "", planning_status: "blocked", observations: 1, latest: null, conflicting: [], conflict: false, contradicts_plan: false,
  needs_review: false, stale: false, confidence: "medium", category: "", explanation: "", resolved: null, ...over,
});
const session = {
  scenario: { segments: ["A-1", "A-2", "A-3", "A-4", "A-5", "A-10"].map(seg) },
  segment_status: { "A-1": "blocked", "A-2": "unknown", "A-3": "blocked", "A-4": "blocked", "A-5": "open", "A-10": "blocked" },
  conditions: { "A-3": cond({ needs_review: true }), "A-4": cond({ stale: true }) },
} as unknown as SessionView;

describe("roads to check", () => {
  it("orders disputed, unknown, contradicted, stale, then unreported blocked roads; ignores open roads", () => {
    expect(roadsToCheck(session).map((r) => [r.id, r.reason])).toEqual([
      ["A-3", "review"], ["A-2", "unknown"], ["A-4", "stale"], ["A-1", "blockedUnobserved"], ["A-10", "blockedUnobserved"],
    ]);
  });

  it("suggests the recommended roads first, then roads in doubt, never the long tail of unreported blocked roads", () => {
    expect(suggestedForCrew(session, ["A-10", "A-3"])).toEqual(["A-10", "A-3", "A-2", "A-4"]);
    expect(suggestedForCrew(session, [], 2)).toEqual(["A-3", "A-2"]);
  });
});
