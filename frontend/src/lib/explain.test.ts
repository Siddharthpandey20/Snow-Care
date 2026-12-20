import { describe, expect, it } from "vitest";
import { translate, translatePlural, type Lang } from "../i18n";
import fixtures from "./__fixtures__/recommendations.json";
import { explainCandidate, whyNot, type T } from "./explain";
import { setFormatLang } from "./format";
import type { Recommendations, Scenario } from "./types";

const make = (lang: Lang): T => {
  setFormatLang(lang);
  return {
    t: (k, p) => translate(lang, k, p),
    tn: (b, n, p) => translatePlural(lang, b, n, p),
    tk: (k, f, p) => translate(lang, k as never, p) ?? f ?? k,
  };
};

// Generated from the real API (scripts/make_ui_fixtures.py): opening state and mid-operation states of three scenarios,
// including states where the shift lookahead reorders the candidates.
const fx = fixtures as unknown as { scenarios: Record<string, Scenario>; cases: Record<string, { scenario_id: string; recs: Recommendations }> };
const cases = Object.entries(fx.cases).map(([k, v]) => [k, { scenario: fx.scenarios[v.scenario_id], recs: v.recs }] as const);

describe("client-composed explanations", () => {
  // The English text built in the browser must say exactly what the planner said; Hindi is built from the same facts.
  it.each(cases)("match the planner's English wording (%s)", (_name, { scenario, recs }) => {
    const T = make("en");
    const all = [recs.recommendation!, ...recs.alternatives];
    for (const c of all) expect(explainCandidate(T, scenario, c)).toBe(c.explanation);
    for (const c of recs.alternatives) expect(whyNot(T, recs, c, recs.recommendation!)).toBe(c.not_selected);
  });

  it.each(cases)("are produced in Hindi with the same numbers (%s)", (_name, { scenario, recs }) => {
    const T = make("hi");
    const c = recs.recommendation!;
    const text = explainCandidate(T, scenario, c);
    expect(text).toMatch(/[\u0900-\u097F]/);
    expect(text).toContain(c.segment_id);
    expect(text).toContain(c.score.toFixed(2));
    setFormatLang("en");
  });
});
