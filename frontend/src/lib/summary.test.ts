import { describe, expect, it } from "vitest";
import { translate, translatePlural } from "../i18n";
import { messages } from "../i18n/messages";
import fixtures from "./__fixtures__/recommendations.json";
import { setFormatLang } from "./format";
import { smsParts, textSummary } from "./summary";
import type { Recommendations, Scenario, SessionView } from "./types";

const fx = fixtures as unknown as { scenarios: Record<string, Scenario>; cases: Record<string, { scenario_id: string; recs: Recommendations }> };
const [, first] = Object.entries(fx.cases).find(([, v]) => v.scenario_id === "kupwara-1m" && v.recs.recommendation)!;
const sc = fx.scenarios["kupwara-1m"];
const req = (id: string) => sc.requirements.find((r) => r.id === id)!;
const i18n = (lang: "en" | "hi") => ({
  t: (k: never, p?: never) => translate(lang, k, p),
  tn: (b: never, n: number, p?: never) => translatePlural(lang, b, n, p),
  tk: (k: string, f?: string, p?: never) => (k in messages.en ? translate(lang, k as never, p) : (f ?? k)),
}) as Parameters<typeof textSummary>[0];

const row = (id: string, over: object) => ({
  requirement_id: id, urgency: req(id).urgency, facility_id: req(id).facility_id, deadline_min: req(id).deadline_min,
  origin_node: req(id).origin_node, journey_type: req(id).journey_type, accessible: false, initially_accessible: false,
  access_time_min: null, patient_travel_min: null, arrival_min: null, meets_deadline: null, route_segment_ids: [], restored_by_action: null, ...over,
});
const base = { blocked: [], no_depth: [], being_cleared: [], opens_at_min: null, unknown: [], unknown_shortcut: [], shortcut_work_min: null, route_segment_ids: [] };
const session = {
  id: "S1", version: 4, simulated: true, scenario: sc, segment_status: {}, actions: [], history: [], conditions: {},
  machines: [{ machine_id: "M-01", available: true, clock_min: 0, action_id: null }],
  access: [
    row("P-04", {}),
    row("P-03", {}),
    row("P-01", { accessible: true, access_time_min: 173, patient_travel_min: 25, arrival_min: 198, meets_deadline: true }),
    row("P-05", { accessible: true, initially_accessible: true }),
  ],
  cutoff: {
    "P-04": { ...base, requirement_id: "P-04", kind: "blocked", blocked: ["KUP-013", "KUP-012", "KUP-011", "KUP-004"], work_min: 474 },
    "P-03": { ...base, requirement_id: "P-03", kind: "unknown", work_min: null, unknown: ["KUP-014"] },
  },
} as unknown as SessionView;

describe("text summary", () => {
  setFormatLang("en");
  const text = textSummary(i18n("en"), session, first.recs, 1, "20 Dec 11:40");
  const lines = text.split("\n");

  it("heads with the operation, its version and the demo-scenario label", () => {
    expect(lines[0]).toBe(`SnowCare · ${sc.meta.title} · operation v4 · 20 Dec 11:40 · PLANNING SCENARIO`);
    expect(lines[1]).toBe("Shift clock T+0h 00m");
  });

  it("lists cut-off patients most urgent first, with the reason from the cut-off analysis", () => {
    const p04 = lines.find((l) => l.startsWith("- P-04"))!;
    expect(lines).toContain("CUT OFF FROM CARE: 2 (1 critical/high)");
    expect(p04).toContain("4 blocked roads, about 7.9 h of clearing; cannot finish before the deadline with one machine");
    expect(lines.indexOf(p04)).toBeLessThan(lines.findIndex((l) => l.startsWith("- P-03")));
    expect(lines.find((l) => l.startsWith("- P-03"))).toContain("only over unchecked roads, check KUP-014");
  });

  it("lists reconnected patients for the transport team, but not those who always had a road", () => {
    expect(lines).toContain("RECONNECTED, ROUTE OPEN (1):");
    expect(lines.find((l) => l.startsWith("- P-01"))).toContain("open since T+2h 53m, travel 25 min, arrives T+3h 18m, on time");
    expect(text).not.toContain("P-05");
  });

  it("ends with what waits on the control room and the decision-support line; unsent reports are not the recipients' concern", () => {
    expect(lines).toContain("WAITING ON THE CONTROL ROOM:");
    expect(text).toContain(`Next: approve ${first.recs.recommendation!.segment_id}`);
    expect(text).not.toContain("not sent yet");
    expect(lines[lines.length - 1]).toBe("Decision support only: a person approves every action.");
  });

  it("is written in Hindi when the console is", () => {
    setFormatLang("hi");
    const hi = textSummary(i18n("hi"), session, first.recs, 0, "20 Dec 11:40");
    setFormatLang("en");
    expect(hi).toContain("इलाज से कटे: 2 (1 गंभीर/उच्च)");
    expect(hi).toContain("योजना परिदृश्य");
  });

  it("has a short SMS version: urgent patients only, counts for the rest, at most three waiting items", () => {
    const sms = textSummary(i18n("en"), session, first.recs, 0, "20 Dec 11:40", true);
    expect(sms.split("\n")[0]).toBe("SnowCare, operation v4, T+0h 00m, PLANNING SCENARIO");
    expect(sms).toContain("- P-04 critical Upper hamlet U1, deadline T+7h 00m: 4 blocked roads");
    expect(sms).not.toContain("- P-03 moderate");
    expect(sms).toContain("+ 1 moderate-urgency patient cut off");
    expect(sms).toContain("RECONNECTED, ROUTE OPEN (1): P-01");
    expect(sms.length).toBeLessThan(text.length);
    // Plain GSM characters only, so an English SMS is sent 160 characters a part, not 70.
    expect(smsParts(sms).encoding).toBe("gsm7");
    expect(smsParts(text).encoding).toBe("ucs2"); // the full version keeps its typography
  });
});

describe("SMS parts", () => {
  it("counts GSM 03.38 text at 160 per single part and 153 per part when split", () => {
    expect(smsParts("a".repeat(160))).toEqual({ parts: 1, encoding: "gsm7" });
    expect(smsParts("a".repeat(161))).toEqual({ parts: 2, encoding: "gsm7" });
    expect(smsParts("a".repeat(306))).toEqual({ parts: 2, encoding: "gsm7" });
    expect(smsParts("a".repeat(307))).toEqual({ parts: 3, encoding: "gsm7" });
  });
  it("counts extension characters twice", () => {
    expect(smsParts("[".repeat(80))).toEqual({ parts: 1, encoding: "gsm7" });
    expect(smsParts("[".repeat(81))).toEqual({ parts: 2, encoding: "gsm7" });
  });
  it("falls back to UCS-2 for any other character, including Devanagari and the middle dot", () => {
    expect(smsParts("a".repeat(69) + "·")).toEqual({ parts: 1, encoding: "ucs2" });
    expect(smsParts("a".repeat(70) + "·")).toEqual({ parts: 2, encoding: "ucs2" });
    expect(smsParts("स".repeat(134))).toEqual({ parts: 2, encoding: "ucs2" });
    expect(smsParts("स".repeat(135))).toEqual({ parts: 3, encoding: "ucs2" });
  });
});
