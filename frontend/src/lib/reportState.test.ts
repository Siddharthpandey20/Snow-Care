import { describe, expect, it } from "vitest";
import { reportState, type ReportContext } from "./reportState";
import type { LocalObservation, SegmentCondition } from "./types";

const rec = (over: Partial<LocalObservation> = {}): LocalObservation => ({
  id: "00000000-0000-4000-8000-000000000001", segment_id: "KUP-011", condition: "passable", snow_depth_range: null,
  machine_passable: "unknown", note: null, reporter_id: "FW-TEST", observed_at: "2026-12-20T08:00:00.000Z", created_at: "2026-12-20T08:00:00.000Z", source_type: "field_device",
  session_id: "op1", sync_state: "pending", attempts: 0, last_error: null, synced_at: null, ...over,
});

const cond = (over: Partial<SegmentCondition> = {}): SegmentCondition => ({
  segment_id: "KUP-011", planning_status: "blocked", observations: 1, latest: null, conflicting: [], conflict: false,
  contradicts_plan: false, needs_review: false, stale: false, confidence: "medium" as SegmentCondition["confidence"],
  category: "consistent", explanation: "", resolved: null, ...over,
});

const ctx = (over: Partial<ReportContext> = {}): ReportContext => ({ online: true, syncing: false, linkRefused: false, ...over });

describe("field report state", () => {
  it("separates saved-on-phone, waiting, sending and link-refused for an unsent report", () => {
    expect(reportState(rec(), ctx({ online: false }))).toBe("on_phone");
    expect(reportState(rec(), ctx())).toBe("waiting");
    expect(reportState(rec(), ctx({ syncing: true }))).toBe("sending");
    // A refused link wins over connectivity: the report cannot be sent until the crew gets a new link.
    expect(reportState(rec(), ctx({ linkRefused: true }))).toBe("link_refused");
    expect(reportState(rec(), ctx({ linkRefused: true, online: false }))).toBe("link_refused");
  });

  it("a report the server refused says so, whatever the connection", () => {
    const r = rec({ sync_state: "failed", failure_code: "unknown_segment" });
    expect(reportState(r, ctx())).toBe("not_accepted");
    expect(reportState(r, ctx({ online: false, linkRefused: true }))).toBe("not_accepted");
  });

  it("a received report shows whether the control room must still decide", () => {
    const r = rec({ sync_state: "synced" });
    expect(reportState(r, ctx())).toBe("received");
    expect(reportState(r, ctx({ conditions: { "KUP-011": cond() } }))).toBe("received");
    expect(reportState(r, ctx({ conditions: { "KUP-011": cond({ needs_review: true }) } }))).toBe("review");
    // Another road's dispute does not affect this report.
    expect(reportState(r, ctx({ conditions: { "KUP-012": cond({ segment_id: "KUP-012", needs_review: true }) } }))).toBe("received");
  });

  it("an operator decision made after the report counts; one made before it does not", () => {
    const r = rec({ sync_state: "synced" });
    const resolved = (at: string) => ({ segment_id: "KUP-011", status: "open", snow_depth_m: null, reason: "", observation_ids: [], resolved_at: at });
    expect(reportState(r, ctx({ conditions: { "KUP-011": cond({ resolved: resolved("2026-12-20T08:05:00+00:00") }) } }))).toBe("decided");
    expect(reportState(r, ctx({ conditions: { "KUP-011": cond({ resolved: resolved("2026-12-20T07:55:00+00:00"), needs_review: true }) } }))).toBe("review");
  });
});
