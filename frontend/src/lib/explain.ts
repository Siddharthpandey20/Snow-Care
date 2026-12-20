/**
 * Plain-language text composed in the operator's language from the planner's structured output
 * (scores, estimates, beneficiaries, reason codes). The backend's English sentences carry the same
 * facts and stay the reference in API responses and tests; nothing here adds facts of its own.
 */
import type { Key, Params } from "../i18n";
import type { PluralBase } from "../i18n/messages";
import { duration, num, simTime } from "./format";
import type { ClearanceAction, Comparison, Recommendations, Scenario, SensitivityReport, WhatIfOption, WhatIfReport } from "./types";

export interface T {
  t: (key: Key, params?: Params) => string;
  tn: (base: PluralBase, n: number, params?: Params) => string;
  tk: (key: string, fallback?: string, params?: Params) => string;
}

const list = (ids: string[]) => ids.join(", ");
/** Floats as the planner prints them (Python str): 20 → "20.0", 23.5 → "23.5". */
const pyFloat = (v: number | undefined) => (v === undefined ? "—" : Number.isInteger(v) ? v.toFixed(1) : String(v));

export function segLabel(sc: Scenario, id: string): string {
  const s = sc.segments.find((x) => x.id === id);
  if (!s) return id;
  return `${s.id} (${s.road_class}${s.name ? `, ${s.name}` : ""})`;
}

const URGENCY_ORDER: Record<string, number> = { critical: 0, high: 1, moderate: 2 };

export function explainCandidate(T: T, sc: Scenario, c: ClearanceAction): string {
  const { t, tn } = T;
  const e = c.estimate;
  const label = segLabel(sc, c.segment_id);
  const cost = t("explain.cost", {
    total: duration(e.total_min), travel: Math.round(e.travel_min), setup: Math.round(e.setup_min), clear: Math.round(e.clear_min),
  });
  if (c.policy === "baseline") {
    return c.rank === 1 ? `${t("explain.baselineTop", { label })} ${cost}` : `${t("explain.baselineAlt", { label, rank: c.rank ?? "" })} ${cost}`;
  }
  const now = c.beneficiaries.filter((b) => b.restores_now);
  const later = c.beneficiaries.filter((b) => !b.restores_now && b.value > 0);
  if (c.fallback || c.beneficiaries.length === 0) return `${t("explain.fallback", { label })} ${cost}`;
  const parts: string[] = [];
  if (now.length) {
    const crit = now.filter((b) => b.urgency === "critical" || b.urgency === "high").length;
    const onTime = now.filter((b) => b.meets_deadline).length;
    const sole = now.filter((b) => b.only_restoring_option).map((b) => b.requirement_id);
    let txt = tn("explain.restores", now.length);
    if (crit) txt += ` ${t("explain.critCount", { n: crit })}`;
    txt += t("explain.onTime", { on: onTime, n: now.length });
    if (sole.length) txt += t("explain.sole", { ids: list(sole) });
    parts.push(txt);
  }
  const gate = later.filter((b) => b.access_clearances?.length);
  // Most urgent, then reached before the deadline, then earliest deadline: the opening sentence's order.
  const steps = later.filter((b) => !b.access_clearances?.length)
    .sort((a, b) => (URGENCY_ORDER[a.urgency] ?? 9) - (URGENCY_ORDER[b.urgency] ?? 9)
      || Number(b.meets_deadline) - Number(a.meets_deadline) || a.deadline_min - b.deadline_min);
  if (steps.length) {
    parts.push(t("explain.firstStep", {
      ids: steps.map((b) => `${b.requirement_id} ${tn("explain.moreClearances", b.remaining_clearances.length)}`).join(", "),
    }));
  }
  if (gate.length) {
    parts.push(t("explain.gate", { ids: gate.map((b) => `${b.requirement_id} (${t("explain.then", { ids: list(b.remaining_clearances) })})`).join(", ") }));
  }
  const body = parts.join(t("explain.and"));
  const lead = c.rank === 1 ? t("explain.selected", { label, body }) : t("explain.alternative", { label, rank: c.rank ?? "", body });
  return `${lead} ${cost} ${t("explain.score", { score: c.score.toFixed(2) })}`;
}

/** Why a ranked candidate was not chosen (mirrors planner._why_not and the lookahead swap). */
export function whyNot(T: T, recs: Recommendations, c: ClearanceAction, top: ClearanceAction): string | null {
  const { t } = T;
  if (c.rank === 1) return null;
  const codes = c.reason_codes ?? [];
  if (codes.includes("LOOKAHEAD_LOWER")) {
    const opts = recs.selection?.options ?? [];
    const cv = opts.find((o) => o.segment_id === top.segment_id);
    const dv = opts.find((o) => o.segment_id === c.segment_id);
    return t("whynot.lookahead", {
      score: c.score.toFixed(2), top_score: top.score.toFixed(2), top: top.segment_id,
      top_value: pyFloat(cv?.weighted_access), value: pyFloat(dv?.weighted_access),
    });
  }
  if (c.policy === "baseline") return t("whynot.baseline", { top: top.segment_id });
  if (c.fallback) return t("whynot.fallback", { top: top.segment_id });
  if (!c.beneficiaries.length) return t("whynot.noBenefit", { machine: c.machine_id });
  if (codes.includes("TIE_BROKEN")) return t("whynot.tie", { top: top.segment_id });
  const now = c.beneficiaries.filter((b) => b.restores_now).map((b) => b.requirement_id);
  const later = c.beneficiaries.filter((b) => !b.restores_now).map((b) => b.requirement_id);
  const what = now.length ? t("whynot.whatRestores", { ids: list(now) }) : t("whynot.whatStep", { ids: list(later) });
  return t("whynot.lower", {
    score: c.score.toFixed(2), top_score: top.score.toFixed(2), top: top.segment_id, what,
    total: duration(c.estimate.total_min), top_total: duration(top.estimate.total_min),
  });
}

export function infeasibleText(T: T, i: Recommendations["infeasible"][number], machineId: string | null): string {
  const { t } = T;
  switch (i.code) {
    case "MACHINE_UNAVAILABLE": return t("infeasible.unavailable");
    case "REJECTED": return t("infeasible.rejected");
    case "EXCEEDS_SHIFT":
      return i.finish_min != null && i.shift_end_min != null
        ? t("infeasible.shift", { finish: simTime(i.finish_min), end: simTime(i.shift_end_min) })
        : t("reason.EXCEEDS_SHIFT");
    case "INSUFFICIENT_DATA": return t("infeasible.unknown");
    case "UNREACHABLE":
      return i.prerequisites?.length
        ? t("infeasible.prereq", { machine: machineId ?? "", ids: list(i.prerequisites) })
        : t("infeasible.cutoff");
    default: return i.reason;
  }
}

const CHANGE_KEY: Record<string, Key> = {
  gains_access: "whatif.change.gains_access",
  loses_access: "whatif.change.loses_access",
  now_on_time: "whatif.change.now_on_time",
  now_late: "whatif.change.now_late",
  earlier: "whatif.change.earlier",
  later: "whatif.change.later",
};

export function whatIfChange(T: T, o: WhatIfOption, rec: WhatIfOption, c: WhatIfOption["changes"][number]): string {
  const a = o.outcomes.find((x) => x.requirement_id === c.requirement_id);
  const b = rec.outcomes.find((x) => x.requirement_id === c.requirement_id);
  const key = CHANGE_KEY[c.change];
  if (!key) return c.text;
  const at = simTime(a?.access_time_min);
  const base = simTime(b?.access_time_min);
  const delta = a?.access_time_min != null && b?.access_time_min != null ? (Math.abs(a.access_time_min - b.access_time_min) / 60).toFixed(1) : "—";
  return `${c.requirement_id}: ${T.t(key, { at, base, delta })}`;
}

export function whatIfStatement(T: T, wi: WhatIfReport): string {
  const rec = wi.options.find((o) => o.recommended);
  const best = wi.options.find((o) => o.segment_id === wi.best_over_shift);
  if (!rec || !best) return wi.statement;
  return wi.greedy_differs
    ? T.t("whatif.statementDiffers", { best: best.segment_id, rec: rec.segment_id, bv: best.metrics.weighted_access_restored, rv: rec.metrics.weighted_access_restored })
    : T.t("whatif.statementSame", { rec: rec.segment_id });
}

export function paramLabel(T: T, p: string): string {
  return T.tk(`sens.param.${p}`, p);
}

export function configName(T: T, name: string): string {
  if (name === "base") return T.t("sens.base");
  const [p, ...rest] = name.split(" ");
  return `${paramLabel(T, p)} ${rest.join(" ")}`.trim();
}

export function sensitivityText(T: T, s: SensitivityReport, gaps: string[]): { reason: string; statement: string } {
  const { t } = T;
  const n = s.executed;
  const top = s.base_top_segment_id;
  let reason: string;
  if (!top) reason = t("sens.reason.noTop");
  else if (s.label === "insufficient_data") reason = gaps.length ? t("sens.reason.gaps", { ids: list(gaps) }) : s.label_reason;
  else if (s.label === "robust") reason = t("sens.reason.robust", { top, n });
  else {
    reason = t("sens.reason.sensitive", { changed: n - s.base_top_first_in, n });
    if (s.largest_effect) reason += ` ${t("sens.reason.largest", { param: paramLabel(T, s.largest_effect) })}`;
  }
  const statement = top ? t("sens.statement", { top, first: s.base_top_first_in, n }) : t("sens.statementNone", { n });
  return { reason, statement };
}

/** Counts print as whole numbers, other metrics with up to two decimals. */
const metricNum = (v: number) => num(v, Number.isInteger(v) ? 0 : Math.round(v * 10) === v * 10 ? 1 : 2);

export function comparisonVerdict(T: T, c: Comparison): string {
  const { t } = T;
  const better: string[] = [];
  const worse: string[] = [];
  for (const r of c.summary) {
    if (r.better === "neutral" || r.baseline === r.snowcare) continue;
    const good = (r.snowcare > r.baseline) === (r.better === "higher");
    (good ? better : worse).push(`${T.tk(`metric.${r.metric}`, r.label)} (${metricNum(r.baseline)} → ${metricNum(r.snowcare)})`);
  }
  if (!better.length && !worse.length) return t("verdict.same");
  if (better.length && !worse.length) return t("verdict.better", { items: better.join("; ") });
  if (worse.length && !better.length) return t("verdict.worse", { items: worse.join("; ") });
  return t("verdict.mixed", { better: better.join("; "), worse: worse.join("; ") });
}

export function lookaheadNote(T: T, c: Comparison): string | null {
  if (!c.greedy) return null;
  const s = c.snowcare.metrics;
  const g = c.greedy.metrics;
  const key = (m: typeof s) => [m.weighted_access_restored, m.time_critical_before_deadline, m.restored_access];
  const [a, b] = [key(s), key(g)];
  const cmp = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  if (cmp > 0) return T.t("compare.lookaheadBetter", { gw: g.weighted_access_restored, sw: s.weighted_access_restored, gr: g.restored_access, sr: s.restored_access });
  if (cmp === 0) return T.t("compare.lookaheadSame");
  return T.t("compare.lookaheadWorse");
}

/** A localised message for an API failure; the server's own text is kept as detail. */
export function errorText(T: T, code: string, message: string): string {
  const known = T.tk(`error.${code}`, "");
  if (!known) return message;
  return code === "invalid_request" || code === "validation_error" ? `${known} (${message})` : known;
}
