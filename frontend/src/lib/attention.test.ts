import { describe, expect, it } from "vitest";
import { translate, translatePlural } from "../i18n";
import fixtures from "./__fixtures__/recommendations.json";
import { attentionItems } from "./attention";
import { setFormatLang } from "./format";
import type { Recommendations, Scenario, SegmentCondition, SessionView } from "./types";

setFormatLang("en");
const i18n = { t: (k: never, p?: never) => translate("en", k, p), tn: (b: never, n: number, p?: never) => translatePlural("en", b, n, p) } as Parameters<typeof attentionItems>[0];
const fx = fixtures as unknown as { scenarios: Record<string, Scenario>; cases: Record<string, { scenario_id: string; recs: Recommendations }> };
const [, first] = Object.entries(fx.cases).find(([, v]) => v.scenario_id === "kupwara-1m" && v.recs.recommendation)!;
const sc = fx.scenarios["kupwara-1m"];

const cond = (id: string, over: Partial<SegmentCondition>): SegmentCondition => ({
  segment_id: id, planning_status: "blocked", observations: 1, latest: null, conflicting: [], conflict: false, contradicts_plan: false,
  needs_review: false, stale: false, confidence: "medium", category: "field", explanation: "", resolved: null, ...over,
});
const session = (over: Partial<SessionView> = {}): SessionView => ({
  id: "S1", scenario: sc, segment_status: {}, machines: [], actions: [], access: [], history: [], conditions: {}, ...over,
} as unknown as SessionView);

describe("attention items", () => {
  it("with a recommendation and nothing else, the only line is the next decision", () => {
    const items = attentionItems(i18n, session(), first.recs, 0);
    expect(items.map((x) => x.key)).toEqual(["next"]);
    expect(items[0].text).toContain(`approve ${first.recs.recommendation!.segment_id} for ${first.recs.recommendation!.machine_id}`);
    expect(items[0].target).toEqual({ place: "recommendation" });
  });

  it("puts a review that blocks approval first and drops the 'next' line, which cannot be acted on", () => {
    const recs = { ...first.recs, recommendation: { ...first.recs.recommendation!, review_segments: ["KUP-013"] } };
    const items = attentionItems(i18n, session({ conditions: { "KUP-013": cond("KUP-013", { needs_review: true, conflict: true }) } }), recs, 0);
    expect(items[0]).toMatchObject({ key: "blocking", tone: "critical", target: { segment: "KUP-013" } });
    expect(items.some((x) => x.key === "next")).toBe(false);
    // The same road is not listed twice.
    expect(items.some((x) => x.key === "disputed")).toBe(false);
  });

  it("orders hazards and disputes before the next decision, and housekeeping after it", () => {
    const conditions = {
      "KUP-006": cond("KUP-006", { needs_review: true }),
      "KUP-005": cond("KUP-005", { latest: { hazards: ["avalanche_risk"] } as never }),
      "KUP-016": cond("KUP-016", { stale: true }),
    };
    const items = attentionItems(i18n, session({ conditions }), first.recs, 2);
    expect(items.map((x) => x.key)).toEqual(["disputed", "hazard", "next", "stale", "pending"]);
    expect(items[1].text).toBe("Hazard on KUP-005: Avalanche risk");
    expect(items[4].text).toBe("2 reports on this device not sent yet");
    expect(items[4].target).toBeUndefined();
  });

  it("counts further hazard roads in the right number", () => {
    const hz = (id: string) => cond(id, { latest: { hazards: ["ice"] } as never });
    const two = attentionItems(i18n, session({ conditions: { "KUP-005": hz("KUP-005"), "KUP-011": hz("KUP-011") } }), first.recs, 0);
    expect(two.find((x) => x.key === "hazard")!.text).toBe("Hazard on KUP-005: Ice (+1 more road)");
    const three = attentionItems(i18n, session({ conditions: { "KUP-005": hz("KUP-005"), "KUP-011": hz("KUP-011"), "KUP-012": hz("KUP-012") } }), first.recs, 0);
    expect(three.find((x) => x.key === "hazard")!.text).toBe("Hazard on KUP-005: Ice (+2 more roads)");
  });

  it("names patients with no road at all, from the network check", () => {
    const items = attentionItems(i18n, session({ network_quality: { unservable_requirements: ["P-07"] } as never }), first.recs, 0);
    expect(items[0]).toMatchObject({ key: "unservable", tone: "critical" });
    expect(items[0].text).toContain("P-07");
  });

  it("when every machine is working, says so instead of a next decision", () => {
    const busy = { ...first.recs, recommendation: null };
    const actions = [{ id: "A1", status: "in_progress", segment_id: "KUP-004" }] as never;
    expect(attentionItems(i18n, session({ actions }), busy, 0).map((x) => x.key)).toEqual(["busy"]);
  });

  it("shortens long road lists", () => {
    const conditions = Object.fromEntries(["KUP-011", "KUP-012", "KUP-013", "KUP-014", "KUP-015"].map((id) => [id, cond(id, { stale: true })]));
    const stale = attentionItems(i18n, session({ conditions }), null, 0).find((x) => x.key === "stale")!;
    expect(stale.text).toBe("5 roads have old reports (KUP-011, KUP-012, KUP-013 +2): ask for fresh checks");
  });

  it("names urgent patients one machine cannot reach in time, and patients only a field check can help", () => {
    const access = [
      { requirement_id: "P-04", accessible: false, urgency: "critical", deadline_min: 420 },
      { requirement_id: "P-05", accessible: false, urgency: "high", deadline_min: 480 },
      { requirement_id: "P-09", accessible: false, urgency: "moderate", deadline_min: 60 },
    ] as never;
    const base = { blocked: [], no_depth: [], being_cleared: [], opens_at_min: null, unknown: [], unknown_shortcut: [], shortcut_work_min: null, route_segment_ids: [] };
    const cutoff = {
      "P-04": { ...base, requirement_id: "P-04", kind: "blocked", work_min: 474 }, // 7.9 h of clearing, 7 h left
      "P-05": { ...base, requirement_id: "P-05", kind: "blocked", work_min: 258 }, // fits
      "P-09": { ...base, requirement_id: "P-09", kind: "blocked", work_min: 600 }, // moderate: not listed here
      "P-07": { ...base, requirement_id: "P-07", kind: "unknown", work_min: null, unknown: ["KUP-018"] },
    } as never;
    const machines = [{ machine_id: "M-01", available: true, clock_min: 0 }] as never;
    const items = attentionItems(i18n, session({ access, cutoff, machines }), first.recs, 0);
    expect(items.map((x) => x.key)).toEqual(["late", "check", "next"]);
    expect(items[0].text).toBe("P-04 (critical): too much clearing to reach before the deadline with one machine");
    expect(items[1]).toMatchObject({ text: "P-07 can only be reached over unchecked roads: send a crew to KUP-018", target: { segment: "KUP-018" } });
    // Later in the shift the same work no longer fits.
    const later = attentionItems(i18n, session({ access, cutoff, machines: [{ machine_id: "M-01", available: true, clock_min: 300 }] as never }), first.recs, 0);
    expect(later[0].text.startsWith("P-04 (critical), P-05 (")).toBe(true);
  });
});
