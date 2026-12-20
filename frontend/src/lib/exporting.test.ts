import { describe, expect, it } from "vitest";
import fixtures from "./__fixtures__/recommendations.json";
import { accessCSV, auditCSV, csvField, roadStateGeoJSON } from "./exporting";
import type { Scenario, SessionView } from "./types";

const sc = (fixtures as unknown as { scenarios: Record<string, Scenario> }).scenarios["kupwara-1m"];
const session = {
  id: "S1", scenario_id: sc.id, version: 3, created_at: "2026-12-20T00:00:00Z", scenario: sc,
  segment_status: Object.fromEntries(sc.segments.map((s) => [s.id, s.id === "KUP-004" ? "cleared" : s.status])),
  machines: [], actions: [], rejected: {}, simulated: true,
  access: [{ requirement_id: "P-01", accessible: false, initially_accessible: false, access_time_min: null, patient_travel_min: null, arrival_min: null,
    meets_deadline: null, route_segment_ids: ["KUP-011", "KUP-012"], restored_by_action: null, urgency: "critical", facility_id: sc.facilities[0].id,
    deadline_min: 480, origin_node: sc.requirements[0].origin_node, journey_type: "emergency_obstetric" }],
  history: [{ seq: 1, type: "rejected", at: "2026-12-20T06:00:00Z", sim_time_min: 0, machine_id: "M-01", segment_id: "KUP-004", action_id: null,
    reason: '=HYPERLINK("x"), with "quotes"', detail: null, changes: [{ field: "status", before: "blocked", after: "open" }], actor: null, actor_verified: false, state_version: 2 }],
  metrics: {} as SessionView["metrics"],
} as unknown as SessionView;

describe("exports", () => {
  it("GeoJSON carries every segment with its current status and the scenario's provenance", () => {
    const g = roadStateGeoJSON(session, "2026-12-20T07:00:00Z");
    expect(g.features).toHaveLength(sc.segments.length);
    const f = g.features.find((x) => x.id === "KUP-004")!;
    expect(f.properties.status).toBe("cleared");
    expect(f.properties.scenario_status).toBe(sc.segments.find((s) => s.id === "KUP-004")!.status);
    expect(f.geometry.coordinates).toEqual(sc.segments.find((s) => s.id === "KUP-004")!.geometry);
    expect(g.metadata.state_version).toBe(3);
    expect(g.metadata.geometry_status).toBe(sc.meta.provenance.geometry_status);
    expect(g.metadata.disclaimer).toMatch(/planning scenario/i);
  });

  it("GeoJSON carries the latest field report's condition and hazards, never its note", () => {
    const latest = { id: "o1", condition: "blocked", implied: "blocked", observed_at: "2026-12-20T06:50:00Z", age_min: 10, freshness: "fresh",
      reporter_id: "FW-7KQ2", snow_depth_range: "30-60", machine_passable: "no", note: "Zainab waiting", hazards: ["avalanche_risk", "ice"] };
    const withReport = { ...session, conditions: { "KUP-011": { segment_id: "KUP-011", observations: 1, latest, needs_review: false } } } as unknown as SessionView;
    const g = roadStateGeoJSON(withReport, "2026-12-20T07:00:00Z");
    const f = g.features.find((x) => x.id === "KUP-011")!;
    expect(f.properties.latest_report_condition).toBe("blocked");
    expect(f.properties.latest_report_hazards).toEqual(["avalanche_risk", "ice"]);
    expect(JSON.stringify(g)).not.toContain("Zainab");
    expect(g.features.find((x) => x.id === "KUP-004")!.properties.latest_report_hazards).toEqual([]);
  });

  it("CSV quotes separators and neutralises spreadsheet formulas", () => {
    expect(csvField('a,"b"')).toBe('"a,""b"""');
    expect(csvField("=1+1")).toBe("'=1+1");
    expect(csvField("-5")).toBe("'-5");
    expect(csvField(null)).toBe("");
    const audit = auditCSV(session).split("\r\n");
    expect(audit[0].startsWith("seq,type,wall_clock")).toBe(true);
    expect(audit[1]).toContain(`"'=HYPERLINK(""x""), with ""quotes"""`);
    expect(audit[1]).toContain('"status: ""blocked"" -> ""open"""');
  });

  it("access CSV names places and keeps unknown values empty", () => {
    const rows = accessCSV(session).trim().split("\r\n");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toContain("P-01,critical,");
    expect(rows[1]).toContain(",false,false,,,,,KUP-011 KUP-012,,,,,true");
    // With the reason a patient is cut off (operators' view), the CSV carries it too.
    const withCut = { ...session, cutoff: { "P-01": { requirement_id: "P-01", kind: "blocked", blocked: ["KUP-012", "KUP-011"], no_depth: [], work_min: 212.5,
      being_cleared: [], opens_at_min: null, unknown: [], unknown_shortcut: ["KUP-020"], shortcut_work_min: 0, route_segment_ids: ["KUP-011", "KUP-012"] } } } as SessionView;
    const [head, row] = accessCSV(withCut).trim().split("\r\n");
    expect(head).toContain(",route_segments,cutoff_reason,blocked_to_clear,clearing_work_min,unknown_to_check,simulated");
    expect(row).toContain(",KUP-011 KUP-012,blocked,KUP-012 KUP-011,212.5,KUP-020,true");
  });
});
