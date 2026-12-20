import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { configName, explainCandidate, infeasibleText, paramLabel, sensitivityText, whatIfChange, whatIfStatement, whyNot } from "../lib/explain";
import { ageText, duration, km, num, simTime } from "../lib/format";
import type { Beneficiary, ClearanceAction, Recommendations, SensitivityReport, SessionView, WhatIfReport } from "../lib/types";
import { STEEP_GRADE_PCT } from "./Panels";
import { UrgencyTag } from "./ui";

interface Props {
  session: SessionView;
  recs: Recommendations | null;
  busy: boolean;
  stale: boolean;
  machineId: string | null;
  onPickMachine: (id: string | null) => void;
  onApprove: (a: ClearanceAction) => void;
  onReject: (a: ClearanceAction, reason: string) => void;
  onOverride: (machineId: string, segmentId: string, reason: string) => void;
  onComplete: (actionId: string, actualMin?: number) => void;
  onFocusSegment: (id: string) => void;
  onShowRoute: (b: Beneficiary, candidate: ClearanceAction) => void;
  sensitivity: SensitivityReport | null;
  onSensitivity: () => void;
  whatIf: WhatIfReport | null;
  onWhatIf: () => void;
  readOnly: boolean;
}

const POSITIVE = new Set(["RESTORES_ROUTE", "BEFORE_DEADLINE", "HIGHEST_BENEFIT", "ADVANCES_RESTORATION", "LOWEST_COST", "LOOKAHEAD_BEST"]);
const WARN = new Set(["stale", "conflicting", "contradicted", "unknown", "reported_unknown"]);

/** What-if changes that leave a patient worse off than under the recommendation. */
const BAD = new Set(["loses_access", "now_late", "later"]);

/** Patients listed under the recommendation before "Show all": the rest is one tap away. */
const IMPACT_SHOWN = 3;

const URGENCY_RANK: Record<string, number> = { critical: 0, high: 1, moderate: 2 };

/** One sentence: what approving this clearance achieves for patients, in plain words. */
function Achieves({ rec, nodeName, facName }: { rec: ClearanceAction; nodeName: (id: string) => string; facName: (id: string) => string }) {
  const { t, tn, tk } = useI18n();
  // Lead with the patient this clearance helps most clearly: reconnected now, most urgent, and, among equally
  // urgent patients, one it can still get to care before the deadline (a late one is listed below and flagged).
  const bs = [...rec.beneficiaries].sort((a, b) =>
    Number(b.restores_now) - Number(a.restores_now) || URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency]
    || Number(b.meets_deadline) - Number(a.meets_deadline) || a.deadline_min - b.deadline_min);
  if (bs.length === 0) return <p className="mt-3 text-[15px] leading-snug text-ink" data-testid="achieves">{t("ach.none")}</p>;
  const b = bs[0];
  const who = { village: nodeName(b.origin_node), id: b.requirement_id, urgency: tk(`urgency.${b.urgency}`, b.urgency).toLowerCase(), facility: facName(b.facility_id) };
  const steps = b.remaining_clearances.length;
  const lateOthers = bs.slice(1).filter((x) => !x.meets_deadline).length;
  return (
    <p className="mt-3 text-[15px] leading-snug text-ink" data-testid="achieves">
      {b.restores_now ? t("ach.reconnects", who) : tn("ach.firstOf", steps + 1, who)}{" "}
      <span className={b.meets_deadline ? "text-ok" : "text-critical"}>
        {t(b.meets_deadline ? "ach.onTime" : "ach.late", { arrive: simTime(b.est_arrival_min), deadline: simTime(b.deadline_min) })}
      </span>
      {bs.length > 1 && <span className="text-muted"> {tn("ach.more", bs.length - 1)}</span>}
      {lateOthers > 0 && <span className="text-critical" data-testid="achieves-late"> {t("ach.othersLate", { n: lateOthers })}</span>}
    </p>
  );
}

/** The essentials as label/value rows: which machine, how long, who it helps. Details are one click away. */
function Facts({ rec, nodeName }: { rec: ClearanceAction; nodeName: (id: string) => string }) {
  const { t, tn } = useI18n();
  const e = rec.estimate;
  const urgent = rec.beneficiaries.filter((b) => b.urgency !== "moderate").length;
  const rows: [string, React.ReactNode][] = [
    [t("rec.fMachine"), <><b className="seg">{rec.machine_id}</b> · {rec.route_segment_ids.length
      ? t("rec.fTravel", { dist: km(e.travel_distance_m), travel: duration(e.travel_min), from: nodeName(rec.start_node) })
      : t("rec.fThere")}</>],
    [t("rec.fTime"), <><b className="seg">{duration(e.total_min)}</b>
      {e.total_min_low !== undefined && e.total_min_high !== undefined && <span className="text-muted"> ({duration(e.total_min_low)}–{duration(e.total_min_high)})</span>}
      {" · "}{t("rec.fDone", { done: simTime(rec.finish_time_min) })}</>],
    [t("rec.fHelps"), rec.beneficiaries.length
      ? <>{tn("rec.fPatients", rec.beneficiaries.length)}{urgent > 0 && <b className="text-critical"> · {t("strip.criticalHigh", { n: urgent })}</b>}</>
      : <span className="text-muted">{t("rec.fNone")}</span>],
  ];
  return (
    <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-y border-line py-2 text-[13px]" data-testid="rec-facts">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="kpi-label pt-[2px]">{k}</dt>
          <dd className="text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function ReasonList({ codes }: { codes?: string[] }) {
  const { t, tk } = useI18n();
  if (!codes?.length) return null;
  return (
    <ul className="mt-1.5 space-y-0.5 text-[13px]" aria-label={t("rec.reasonCodes")}>
      {codes.map((c) => (
        <li key={c} data-code={c} className="flex gap-2">
          <span aria-hidden className={`w-3 shrink-0 text-center font-bold ${POSITIVE.has(c) ? "text-accent-strong" : "text-faint"}`}>{POSITIVE.has(c) ? "✓" : "–"}</span>
          <span className={POSITIVE.has(c) ? "text-ink" : "text-muted"}>{tk(`reason.${c}`, c)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Travel, setup and clearing as one proportional bar, so the dominant cost is visible at a glance. */
function TimeBar({ travel, setup, clear, total }: { travel: number; setup: number; clear: number; total: number }) {
  const { t } = useI18n();
  const parts: [string, number, string][] = [
    [t("common.travel"), travel, "bg-[#8E949B]"],
    [t("common.setup"), setup, "bg-[#555c66]"],
    [t("common.clearing"), clear, "bg-ink"],
  ];
  const sum = Math.max(1, travel + setup + clear);
  return (
    <div className="mt-3" data-testid="time-bar">
      <div className="flex items-baseline justify-between">
        <span className="kpi-label">{t("rec.estimatedTime")}</span>
        <span className="seg text-lg font-bold">{duration(total)}</span>
      </div>
      <div className="mt-1 flex h-2.5 w-full gap-px overflow-hidden bg-line" aria-hidden>
        {parts.map(([k, v, c]) => v > 0 && <span key={k} className={c} style={{ width: `${(v / sum) * 100}%` }} />)}
      </div>
      <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11.5px]">
        {parts.map(([k, v, c]) => (
          <div key={k} className="flex items-center gap-1.5">
            <span aria-hidden className={`inline-block h-2 w-2 ${c}`} />
            <dt className="text-muted">{k}</dt>
            <dd className="seg font-medium">{duration(v)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function SectionHead({ id, title, action }: { id: string; title: string; action?: React.ReactNode }) {
  return (
    <div className="panel-head">
      <h3 id={id} className="h-section">{title}</h3>
      {action}
    </div>
  );
}

export default function RecommendationPanel(p: Props) {
  const i18n = useI18n();
  const { t, tn, tk } = i18n;
  const { session, recs } = p;
  const sc = session.scenario;
  const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const facName = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const segName = (id: string) => sc.segments.find((s) => s.id === id)?.name ?? "";
  const segClass = (id: string) => sc.segments.find((s) => s.id === id)?.road_class ?? "";
  const rec = recs?.recommendation ?? null;
  // Most urgent first, then earliest deadline, so a critical patient is never behind "Show all".
  const impactOrder = rec ? [...rec.beneficiaries].sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] || a.deadline_min - b.deadline_min) : [];
  const inProgress = session.actions.filter((a) => a.status === "in_progress");
  const [mode, setMode] = useState<"none" | "reject" | "override">("none");
  const [allImpact, setAllImpact] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [overrideSeg, setOverrideSeg] = useState("");

  useEffect(() => {
    setMode("none");
    setReason("");
    setConfirmApprove(null);
    setOverrideSeg(recs?.alternatives[0]?.segment_id ?? "");
  }, [recs?.state_version, recs?.machine_id, recs?.alternatives]);

  const available = session.machines.filter((m) => m.available);
  const review = rec?.review_segments ?? [];
  const inputs = rec?.input_confidence ?? [];
  const warnInputs = inputs.filter((x) => WARN.has(x.category));
  const byCategory = Object.entries(inputs.reduce<Record<string, number>>((acc, x) => ({ ...acc, [x.category]: (acc[x.category] ?? 0) + 1 }), {}));
  const top3 = rec ? [rec, ...(recs?.alternatives ?? []).slice(0, 2)] : [];
  const wi = p.whatIf && rec && p.whatIf.recommended_segment_id === rec.segment_id && p.whatIf.machine_id === rec.machine_id ? p.whatIf : null;
  const sens = p.sensitivity && rec && p.sensitivity.base_top_segment_id === rec.segment_id && p.sensitivity.machine_id === rec.machine_id ? p.sensitivity : null;
  const sel = recs?.selection ?? null;
  const swapped = !!(sel && rec && sel.chosen === rec.segment_id && sel.greedy_top !== sel.chosen);
  const gaps = [...new Set([...(rec?.review_segments ?? []), ...(recs?.data_gaps ?? []).map((g) => g.segment_id)])].sort();
  const unservable = session.network_quality?.unservable_requirements ?? [];
  const emptyMessage = !recs ? t("common.loading")
    : recs.machine_id === null ? (session.machines.some((m) => m.action_id) ? t("recmsg.allBusy") : t("recmsg.noMachine"))
    : t("recmsg.noFeasible");

  return (
    <section aria-labelledby="rec-h" className="flex flex-col gap-3">
      <div className="panel">
        <div className="panel-head">
          <h2 id="rec-h" className="h-section">{t("rec.title")}</h2>
          {available.length > 1 && (
            <select aria-label={t("rec.machineToPlan")} value={p.machineId ?? ""} onChange={(e) => p.onPickMachine(e.target.value || null)}
              className="field w-auto min-h-0 py-1 text-[13px]">
              <option value="">{t("rec.nextFreeMachine")}</option>
              {available.map((m) => (
                <option key={m.machine_id} value={m.machine_id} disabled={m.action_id !== null}>
                  {m.machine_id}{m.action_id ? ` (${t("rec.busy")})` : ""}
                </option>
              ))}
            </select>
          )}
        </div>

        {recs?.computed_at && (
          <p data-testid="plan-freshness" className={`border-b border-line px-4 py-1.5 text-xs ${p.stale ? "bg-info-soft text-[#143f66]" : "text-muted"}`}>
            {t("rec.computed", { age: ageText(recs.computed_at), version: recs.state_version })}
            {" · "}
            {recs.observation_count
              ? t("rec.reportsConsidered", { n: recs.observation_count, age: recs.observations_as_of ? ageText(recs.observations_as_of) : "—" })
              : t("rec.noReports")}
            {p.stale && <> · <b>{t("rec.outOfDate")}</b></>}
          </p>
        )}

        <div className="space-y-3 p-4">
          {!rec && <p className="text-sm text-muted">{emptyMessage}</p>}

          {recs?.medical_benefit_available === false && rec && (
            <div role="note" className="note" data-testid="no-benefit"><b>{t("rec.noBenefitTitle")}</b> {t("rec.noBenefitBody")}</div>
          )}
          {unservable.length > 0 && (
            <div role="note" className="note note-critical" data-testid="unservable">{t("rec.unservable", { ids: unservable.join(", ") })}</div>
          )}
          {(recs?.data_gaps?.length ?? 0) > 0 && (
            <div role="note" className="note note-warn">
              {t("rec.dataGaps")}{" "}
              {recs!.data_gaps!.map((g) => (
                <button key={g.segment_id} onClick={() => p.onFocusSegment(g.segment_id)} className="link seg mr-1">{g.segment_id}</button>
              ))}
              {t("rec.dataGapsTail")}
            </div>
          )}

          {rec && (
            <article aria-label={t("rec.recommendationFor", { seg: rec.segment_id })}>
              <div className="-mx-4 -mt-4 border-t-[3px] border-accent bg-accent-soft/60 px-4 pb-3 pt-2.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="eyebrow text-accent-strong">{t("rec.nextAction")}</span>
                  <span className="text-xs text-muted">
                    {t("common.machine")} <b className="seg text-ink">{rec.machine_id}</b> · {t("common.score")} <span className="seg text-ink">{rec.score.toFixed(2)}</span>
                    {rec.fallback && <span className="tag tag-neutral ml-1">{t("rec.fallback")}</span>}
                  </span>
                </div>
                <button onClick={() => p.onFocusSegment(rec.segment_id)} className="mt-1 block text-left">
                  <span className="flex items-baseline gap-2">
                    <span className="seg text-[30px] font-bold leading-none tracking-tight text-ink">{rec.segment_id}</span>
                    <span className="tag tag-neutral">{segClass(rec.segment_id)}</span>
                  </span>
                  <span className="mt-1 block text-sm text-ink/80">{segName(rec.segment_id)}</span>
                </button>
              </div>

              <Achieves rec={rec} nodeName={nodeName} facName={facName} />

              <Facts rec={rec} nodeName={nodeName} />
              {swapped && (
                <p className="mt-2 text-[13px] text-ink" data-testid="lookahead-short">
                  <span aria-hidden className="mr-1 font-bold text-info">↻</span>{t("rec.lookaheadShort", { greedy: sel!.greedy_top })}
                </p>
              )}

              {(() => {
                const g = sc.segments.find((x) => x.id === rec.segment_id)?.terrain?.max_grade_pct;
                return g != null && g >= STEEP_GRADE_PCT
                  ? <p className="note note-warn mt-2" data-testid="steep-note">{t("rec.steep", { g: Math.round(g) })}</p>
                  : null;
              })()}

              {(() => {
                // Hazards from the latest field report on the road to clear or on the machine's way there.
                const ids = [...new Set([rec.segment_id, ...rec.route_segment_ids])];
                const found = ids.flatMap((id) => {
                  const l = session.conditions?.[id]?.latest;
                  return l?.hazards?.length ? [{ id, hazards: l.hazards, at: l.observed_at }] : [];
                });
                if (!found.length) return null;
                return (
                  <div className="note note-warn mt-2" data-testid="rec-hazards">
                    <b>{t("rec.hazardsTitle")}</b>
                    <ul className="mt-1 space-y-0.5">
                      {found.map((f) => (
                        <li key={f.id}><span className="seg font-medium">{f.id}</span>: {f.hazards.map((h) => t(`hazard.${h}`)).join(", ")} <span className="text-muted">({ageText(f.at)})</span></li>
                      ))}
                    </ul>
                    <span className="mt-1 block">{t("rec.hazardsCheck")}</span>
                  </div>
                );
              })()}

              {review.length > 0 && (
                <div role="alert" className="note note-warn mt-3" data-testid="review-required">
                  <b>{t("rec.reviewTitle")}</b> {t("rec.reviewBody1")}{" "}
                  {review.map((id) => <button key={id} onClick={() => p.onFocusSegment(id)} className="link seg mr-1">{id}</button>)}
                  {t("rec.reviewBody2")}
                </div>
              )}

              {confirmApprove === rec.candidate_id && (
                <div role="alertdialog" aria-labelledby="confirm-approve" className="mt-3 rounded-[5px] border border-accent bg-accent-soft p-3 text-[13px]">
                  <p id="confirm-approve">{t("rec.confirmText", { machine: rec.machine_id, seg: rec.segment_id, total: duration(rec.estimate.total_min) })}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button autoFocus disabled={p.busy} onClick={() => { setConfirmApprove(null); p.onApprove(rec); }} className="btn btn-primary btn-sm">{t("rec.confirmApproval")}</button>
                    <button onClick={() => setConfirmApprove(null)} className="btn btn-secondary btn-sm">{t("common.cancel")}</button>
                  </div>
                </div>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <button disabled={p.busy || p.readOnly || review.length > 0 || confirmApprove === rec.candidate_id}
                  onClick={() => setConfirmApprove(rec.candidate_id)} className="btn btn-primary" data-approve>
                  {t("rec.approve", { seg: rec.segment_id })}
                </button>
                <button disabled={p.busy || p.readOnly} onClick={() => setMode(mode === "reject" ? "none" : "reject")} aria-expanded={mode === "reject"} className="btn btn-secondary">{t("rec.reject")}</button>
                <button disabled={p.busy || p.readOnly || !recs?.alternatives.length} onClick={() => setMode(mode === "override" ? "none" : "override")} aria-expanded={mode === "override"} className="btn btn-secondary">{t("rec.override")}</button>
              </div>
              {review.length > 0 && <p className="mt-1 text-xs text-muted">{t("rec.approveBlocked")}</p>}

              {mode !== "none" && (
                <form className="mt-3 space-y-3 rounded-[5px] border border-line bg-subtle p-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (mode === "reject") p.onReject(rec, reason);
                    else p.onOverride(rec.machine_id, overrideSeg, reason);
                  }}>
                  {mode === "override" && (
                    <label className="field-label">
                      {t("rec.assignInstead")}
                      <select value={overrideSeg} onChange={(e) => setOverrideSeg(e.target.value)} className="field mt-1">
                        {recs!.alternatives.map((a) => (
                          <option key={a.segment_id} value={a.segment_id}>
                            #{a.rank} {a.segment_id} {segName(a.segment_id)} · {duration(a.estimate.total_min)} · {t("common.score")} {a.score.toFixed(2)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="field-label">
                    {t("common.reasonAudit")}
                    <input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={mode === "override" ? 5 : 3} maxLength={500}
                      placeholder={mode === "override" ? t("rec.overridePlaceholder") : t("rec.rejectPlaceholder")} className="field mt-1" />
                    <span className="field-hint">{t(mode === "override" ? "rec.minChars5" : "rec.minChars3")}</span>
                  </label>
                  <div className="flex gap-2">
                    <button disabled={p.busy} className="btn btn-primary btn-sm">{mode === "reject" ? t("rec.confirmReject") : t("rec.confirmOverride")}</button>
                    <button type="button" onClick={() => setMode("none")} className="btn btn-ghost btn-sm">{t("common.cancel")}</button>
                  </div>
                </form>
              )}

              <h4 className="eyebrow mt-4">{t("rec.impact")}</h4>
              {rec.beneficiaries.length === 0 ? (
                <p className="mt-1 text-sm text-muted">{t("rec.noImpact")}</p>
              ) : (
                <ul className="mt-1.5 divide-y divide-line rounded-[5px] border border-line">
                  {(allImpact ? impactOrder : impactOrder.slice(0, IMPACT_SHOWN)).map((b) => (
                    <li key={b.requirement_id} className="px-3 py-2 text-[13px]">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="seg font-semibold">{b.requirement_id}</span>
                        <UrgencyTag u={b.urgency} />
                        <span className="text-muted">→ {facName(b.facility_id)}</span>
                        <button onClick={() => p.onShowRoute(b, rec)} className="link ml-auto text-xs" aria-label={t("rec.showRouteFor", { id: b.requirement_id })}>{t("common.route")}</button>
                      </div>
                      {/* The verdict first; how the route opens, smaller, below. */}
                      <div className="mt-0.5">
                        {b.meets_deadline ? <b className="text-ok">{t("rec.beforeDeadline")}</b> : <b className="text-critical">{t("rec.afterDeadline")}</b>}
                        <span className="text-muted"> · {t("rec.arrival", { arrive: simTime(b.est_arrival_min), deadline: simTime(b.deadline_min) })}</span>
                        {b.only_restoring_option && <span className="text-warn"> · {t("rec.onlyOption")}</span>}
                      </div>
                      <div className="mt-0.5 text-xs text-muted">
                        {b.restores_now ? <span className="font-medium text-ok">{t("rec.routeRestored")}</span>
                          : b.access_clearances && b.access_clearances.includes(rec.segment_id)
                            ? <span title={t("rec.machineAccessTitle")}>{t("rec.machineAccessThen", { ids: b.remaining_clearances.join(", ") })}</span>
                            : <span>{tn("rec.stepOne", b.remaining_clearances.length, { ids: b.remaining_clearances.join(", ") })}</span>}
                        {" · "}{t("rec.patientTravel", { travel: duration(b.patient_travel_min) })}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {rec.beneficiaries.length > IMPACT_SHOWN && (
                <button type="button" className="link mt-1 text-xs" aria-expanded={allImpact} onClick={() => setAllImpact((x) => !x)} data-testid="impact-more">
                  {allImpact ? t("check.showFewer") : t("check.showAll", { n: rec.beneficiaries.length })}
                </button>
              )}

              <details className="mt-3 border-t border-line pt-2" data-testid="why-details">
                <summary className="cursor-pointer text-[13px] font-medium text-ink">{t("rec.why")}</summary>
                <ReasonList codes={rec.reason_codes} />
                <p className="mt-2 text-sm leading-relaxed text-ink">{explainCandidate(i18n, sc, rec)}</p>
              {swapped && (
                <div className="note note-info mt-2" data-testid="lookahead-note">
                  <p>{t("rec.lookaheadSwap", { greedy: sel!.greedy_top, n: sel!.options.length })}</p>
                  <p className="mt-1 text-xs text-muted">
                    {t("rec.lookaheadScores")} <span className="seg">{sel!.options.map((o) => `${o.segment_id}: ${o.weighted_access}`).join(" · ")}</span>
                  </p>
                </div>
              )}

              </details>
              <details className="mt-1 border-t border-line pt-2" data-testid="estimate-details">
                <summary className="cursor-pointer text-[13px] font-medium text-ink">{t("rec.howEstimated")}</summary>
                <p className="mt-2 text-[13px] text-muted">
                {rec.route_segment_ids.length
                  ? t("rec.routeFrom", { from: nodeName(rec.start_node), via: rec.route_segment_ids.join(" → "), to: nodeName(rec.approach_node), dist: km(rec.estimate.travel_distance_m) })
                  : t("rec.alreadyThere", { at: nodeName(rec.approach_node) })}
              </p>

              <TimeBar travel={rec.estimate.travel_min} setup={rec.estimate.setup_min} clear={rec.estimate.clear_min} total={rec.estimate.total_min} />
              {rec.estimate.total_min_low !== undefined && rec.estimate.total_min_high !== undefined && (
                <p className="mt-1.5 text-xs text-ink" data-testid="estimate-range">
                  {t("rec.range", { lo: duration(rec.estimate.total_min_low), hi: duration(rec.estimate.total_min_high), dlo: rec.estimate.density_low_kg_m3 ?? 0, dhi: rec.estimate.density_high_kg_m3 ?? 0 })}{" "}
                  <span className="text-muted">
                    {rec.estimate.density_assumed
                      ? t("rec.densityAssumed", { d: rec.estimate.snow_density_kg_m3 ?? 0, cap: num(Math.round(rec.estimate.capacity_m3_per_h)), t: num(Math.round(rec.estimate.capacity_t_per_h ?? 0)) })
                      : t("rec.densitySet", { d: rec.estimate.snow_density_kg_m3 ?? 0, cap: num(Math.round(rec.estimate.effective_capacity_m3_per_h ?? 0)) })}
                  </span>
                </p>
              )}
              <p className="mt-1.5 text-xs text-muted">
                {t("rec.volume", {
                  vol: num(Math.round(rec.estimate.volume_m3)), len: km(rec.estimate.length_m), w: rec.estimate.width_m, d: rec.estimate.snow_depth_m,
                  cap: num(Math.round(rec.estimate.effective_capacity_m3_per_h ?? rec.estimate.capacity_m3_per_h)), done: simTime(rec.finish_time_min),
                })}
              </p>

              </details>

              {inputs.length > 0 && (
                <details className={`mt-3 rounded-[5px] border px-3 py-2 text-xs ${warnInputs.length ? "border-warn-line bg-warn-soft" : "border-line bg-subtle"}`} data-testid="input-confidence">
                  <summary className="cursor-pointer">
                    {tn("rec.inputs", inputs.length)} · {byCategory.map(([k, n]) => `${n} ${tk(`cat.${k}`, k).toLowerCase()}`).join(" · ")}
                    {warnInputs.length > 0 && <b> · {tn("rec.needAttention", warnInputs.length)}</b>}
                  </summary>
                  <ul className="mt-1.5 space-y-1">
                    {inputs.map((x) => (
                      <li key={x.segment_id} className={WARN.has(x.category) ? "text-warn" : "text-muted"}>
                        <button className="link seg" onClick={() => p.onFocusSegment(x.segment_id)}>{x.segment_id}</button>{" "}
                        {tk(`cat.${x.category}`, x.category)} · {t("rec.confidence")} {tk(`conf.${x.confidence}`, x.confidence)}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-[11px] text-muted">{t("rec.confidenceNote")}</p>
                </details>
              )}

            </article>
          )}
        </div>
      </div>

      {inProgress.length > 0 && (
        <section aria-labelledby="prog-h" className="panel">
          <SectionHead id="prog-h" title={t("rec.inProgress")} />
          <ul className="divide-y divide-line">
            {inProgress.map((a) => (
              <InProgressRow key={a.id} action={a} busy={p.busy} readOnly={p.readOnly} segName={segName(a.segment_id)} onComplete={p.onComplete} />
            ))}
          </ul>
        </section>
      )}

      {rec && (
        <section aria-labelledby="wi-h" className="panel">
          <SectionHead id="wi-h" title={t("rec.consequences")}
            action={<button onClick={p.onWhatIf} disabled={p.busy || p.readOnly} className="btn btn-secondary btn-sm">{wi ? t("rec.rerun") : t("rec.compareChoices")}</button>} />
          <div className="p-4 text-[13px]">
            {!wi && <p className="text-muted">{t("rec.consequencesIntro")}</p>}
            {wi && (
              <div className="space-y-3" data-testid="whatif">
                <p className={wi.greedy_differs ? "note note-warn" : "text-ink"}>{whatIfStatement(i18n, wi)}</p>
                <div className="overflow-x-auto rounded-[5px] border border-line">
                  <table className="data-table">
                    <caption className="sr-only">{t("rec.wiCaption")}</caption>
                    <thead><tr><th>{t("rec.startWith")}</th><th className="text-right">{t("rec.restored")}</th><th className="text-right">{t("rec.criticalOnTime")}</th><th className="text-right">{t("rec.weighted")}</th></tr></thead>
                    <tbody>
                      {wi.options.map((o) => (
                        <tr key={o.segment_id} className={o.segment_id === wi.best_over_shift ? "bg-accent-soft" : ""}>
                          <td>
                            <button className="link seg" onClick={() => p.onFocusSegment(o.segment_id)}>{o.segment_id}</button>
                            {o.recommended && <span className="tag tag-accent ml-1.5">{t("rec.recommendedTag")}</span>}
                          </td>
                          <td className="seg text-right">{o.metrics.restored_access}</td>
                          <td className="seg text-right">{o.metrics.time_critical_before_deadline}</td>
                          <td className="seg text-right">{o.metrics.weighted_access_restored}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {wi.options.filter((o) => !o.recommended).map((o) => {
                  const base = wi.options.find((x) => x.recommended)!;
                  const bad = o.changes.filter((c) => BAD.has(c.change)).length;
                  const good = o.changes.length - bad;
                  return (
                    <details key={o.segment_id} className="border-l-2 border-line pl-3" data-testid="whatif-option">
                      <summary className="cursor-pointer">
                        <span className="font-medium">{t("rec.ifStart", { seg: o.segment_id })}</span>{" "}
                        {o.changes.length === 0 ? <span className="text-muted">{t("rec.noChange")}</span> : (
                          <>
                            {bad > 0 && <span className="font-medium text-critical">{tn("rec.wiWorse", bad)}</span>}
                            {bad > 0 && good > 0 && " · "}
                            {good > 0 && <span className="font-medium text-ok">{tn("rec.wiBetter", good)}</span>}
                          </>
                        )}
                      </summary>
                      {o.changes.length > 0 && (
                        <ul className="mt-0.5 space-y-0.5">
                          {o.changes.map((c) => (
                            <li key={c.requirement_id} className={BAD.has(c.change) ? "text-critical" : "text-ok"}>{whatIfChange(i18n, o, base, c)}</li>
                          ))}
                        </ul>
                      )}
                      <p className="mt-0.5 text-xs text-muted">{t("rec.then")} {o.sequence.slice(1).map((a) => `${a.machine_id} ${a.segment_id}`).join(" › ") || t("rec.nothingFits")}</p>
                    </details>
                  );
                })}
                <p className="text-xs text-muted">{t("rec.wiMethod")}</p>
              </div>
            )}
          </div>
        </section>
      )}

      {rec && (
        <section aria-labelledby="sens-h" className="panel">
          <SectionHead id="sens-h" title={t("rec.robustness")}
            action={<button onClick={p.onSensitivity} disabled={p.busy || p.readOnly} className="btn btn-secondary btn-sm">{sens ? t("rec.rerun") : t("rec.testAssumptions")}</button>} />
          <div className="p-4 text-[13px]">
            {!sens && <p className="text-muted">{t("rec.robustnessIntro")}</p>}
            {sens && (() => {
              const txt = sensitivityText(i18n, sens, gaps);
              return (
                <div className="space-y-2" data-testid="sensitivity">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`tag ${sens.label === "robust" ? "tag-ok" : sens.label === "sensitive" ? "tag-warn" : "tag-neutral"}`}>{t(`sens.label.${sens.label}`)}</span>
                    <span>{txt.statement}</span>
                  </div>
                  {sens.label !== "robust" && <p className="text-muted">{txt.reason}</p>}
                  <table className="data-table">
                    <thead><tr><th>{t("rec.parameter")}</th><th className="text-right">{t("rec.topChanges")}</th></tr></thead>
                    <tbody>
                      {sens.effects.map((e) => (
                        <tr key={e.parameter} className={e.parameter === sens.largest_effect ? "bg-warn-soft" : ""}>
                          <td>{paramLabel(i18n, e.parameter)}</td><td className="seg text-right">{e.top_changed}/{e.configurations}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {(sens.unknown_roads?.length ?? 0) > 0 && (
                    <p className={sens.unknown_changes_top ? "note note-warn" : "note"} data-testid="unknown-check">
                      {sens.unknown_changes_top
                        ? t("rec.unknownChanges", { ids: sens.unknown_roads!.join(", "), top: sens.unknown_if_passable_top ?? "—" })
                        : t("rec.unknownSame", { ids: sens.unknown_roads!.join(", ") })}
                    </p>
                  )}
                  <details className="text-xs">
                    <summary className="cursor-pointer text-muted">{t("rec.allConfigs", { n: sens.executed })}</summary>
                    <table className="data-table mt-1">
                      <tbody>
                        {sens.configurations.map((c) => (
                          <tr key={c.name}>
                            <td className="text-muted">{configName(i18n, c.name)}</td>
                            <td className={`seg ${c.top_segment_id === sens.base_top_segment_id ? "" : "text-warn"}`}>{c.top_segment_id ?? "—"}</td>
                            <td className="seg text-muted">{c.top3.join(" › ")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                  <p className="text-xs text-muted">{t("rec.sensNote")}</p>
                </div>
              );
            })()}
          </div>
        </section>
      )}

      {top3.length > 1 && (
        <section aria-labelledby="top3-h" className="panel" data-testid="top3">
          <SectionHead id="top3-h" title={t("rec.topCompared", { n: top3.length })} />
          <ol className="divide-y divide-line">
            {top3.map((c) => {
              const helps = c.beneficiaries.map((b) => b.requirement_id);
              const not = recs ? whyNot(i18n, recs, c, rec!) : null;
              return (
                <li key={c.segment_id} className="px-4 py-3 text-[13px]" data-rank={c.rank}>
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className="seg text-muted">#{c.rank}</span>
                    <button className="link seg font-semibold" onClick={() => p.onFocusSegment(c.segment_id)}>{c.segment_id}</button>
                    <span className="text-muted">{segName(c.segment_id)} · {segClass(c.segment_id)}</span>
                    <span className="seg ml-auto text-muted">{t("common.score")} {c.score.toFixed(2)}</span>
                  </div>
                  <div className="mt-0.5 text-muted">
                    {t("rec.candidateLine", { from: nodeName(c.start_node), dist: km(c.estimate.travel_distance_m), travel: duration(c.estimate.travel_min), clear: duration(c.estimate.clear_min), total: duration(c.estimate.total_min) })}
                  </div>
                  <div className="text-muted">{t("rec.affects")} {helps.length ? helps.join(", ") : t("rec.noRequirement")}</div>
                  <ReasonList codes={c.reason_codes} />
                  {not && <p className="mt-1">{not}</p>}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {recs && recs.alternatives.length > 0 && (
        <details className="panel text-[13px]">
          <summary className="cursor-pointer px-4 py-2.5 font-medium">{t("rec.allAlternatives", { n: recs.alternatives.length })}</summary>
          <div className="overflow-x-auto border-t border-line">
            <table className="data-table">
              <thead><tr><th>#</th><th>{t("common.segment")}</th><th>{t("common.total")}</th><th>{t("common.score")}</th><th>{t("rec.helps")}</th></tr></thead>
              <tbody>
                {recs.alternatives.map((a) => (
                  <tr key={a.segment_id}>
                    <td className="text-muted">{a.rank}</td>
                    <td><button className="link seg" onClick={() => p.onFocusSegment(a.segment_id)}>{a.segment_id}</button> <span className="text-muted">{segClass(a.segment_id)}</span></td>
                    <td className="seg">{duration(a.estimate.total_min)}</td>
                    <td className="seg">{a.score.toFixed(2)}</td>
                    <td>{a.beneficiaries.map((b) => b.requirement_id).join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
      {recs && recs.infeasible.length > 0 && (
        <details className="panel text-[13px]">
          <summary className="cursor-pointer px-4 py-2.5 font-medium">{t("rec.notFeasible", { n: recs.infeasible.length })}</summary>
          <ul className="space-y-1.5 border-t border-line px-4 py-3 text-muted">
            {recs.infeasible.map((i) => (
              <li key={i.segment_id}>
                <button className="link seg" onClick={() => p.onFocusSegment(i.segment_id)}>{i.segment_id}</button>{" "}
                — {infeasibleText(i18n, i, recs.machine_id)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function InProgressRow({ action, busy, readOnly, segName, onComplete }: { action: ClearanceAction; busy: boolean; readOnly: boolean; segName: string; onComplete: Props["onComplete"] }) {
  const { t } = useI18n();
  const [actual, setActual] = useState("");
  const [confirming, setConfirming] = useState(false);
  return (
    <li className="px-4 py-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <span aria-hidden className="inline-block w-4 border-t-2 border-dashed border-info" />
        <span className="seg font-semibold">{action.segment_id}</span>
        <span className="text-muted">{segName}</span>
        {action.override_reason && <span className="tag tag-info">{t("rec.overrideTag")}</span>}
      </div>
      <div className="mt-0.5 text-xs text-muted">
        {action.id} · {action.machine_id} · {simTime(action.start_time_min)} → {t("rec.estDone")} {simTime(action.finish_time_min)}
      </div>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (!confirming) { setConfirming(true); return; }
        setConfirming(false);
        onComplete(action.id!, actual ? Number(actual) : undefined);
        setActual("");
      }}>
        <label className="field-label text-xs">
          {t("rec.actualTotal")}
          <input type="number" min={0} max={2880} step={1} value={actual} onChange={(e) => setActual(e.target.value)}
            placeholder={String(Math.round(action.estimate.total_min))} className="field mt-0.5 w-28" />
        </label>
        <button disabled={busy || readOnly} className="btn btn-secondary btn-sm">
          {confirming ? t("rec.confirmCrew", { seg: action.segment_id }) : t("rec.markComplete")}
        </button>
        {confirming && <button type="button" onClick={() => setConfirming(false)} className="btn btn-ghost btn-sm">{t("common.cancel")}</button>}
      </form>
      {confirming && <p className="mt-1 text-xs text-muted">{t("rec.completeHint")}</p>}
    </li>
  );
}
