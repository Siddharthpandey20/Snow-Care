import { useEffect, useState } from "react";
import { CATEGORY_LABEL, duration, km, simTime, URGENCY_STYLE } from "../lib/format";
import type { Beneficiary, ClearanceAction, Recommendations, SensitivityReport, SessionView, WhatIfReport } from "../lib/types";

interface Props {
  session: SessionView;
  recs: Recommendations | null;
  busy: boolean;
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

const POSITIVE = new Set(["RESTORES_ROUTE", "BEFORE_DEADLINE", "HIGHEST_BENEFIT", "ADVANCES_RESTORATION", "LOWEST_COST"]);

function ReasonChips({ codes, text }: { codes?: string[]; text?: Record<string, string> }) {
  if (!codes?.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-1" aria-label="Reason codes">
      {codes.map((c) => (
        <li key={c} title={c} data-code={c}
          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${POSITIVE.has(c) ? "bg-emerald-500/15 text-emerald-200" : "bg-slate-700/80 text-slate-300"}`}>
          {text?.[c] ?? c}
        </li>
      ))}
    </ul>
  );
}

const LABEL_STYLE: Record<string, string> = {
  robust: "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40",
  sensitive: "bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40",
  insufficient_data: "bg-slate-700 text-slate-200 ring-1 ring-slate-500",
};

export default function RecommendationPanel(p: Props) {
  const { session, recs } = p;
  const sc = session.scenario;
  const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const facName = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const segName = (id: string) => sc.segments.find((s) => s.id === id)?.name ?? "";
  const segClass = (id: string) => sc.segments.find((s) => s.id === id)?.road_class ?? "";
  const rec = recs?.recommendation ?? null;
  const inProgress = session.actions.filter((a) => a.status === "in_progress");
  const [mode, setMode] = useState<"none" | "reject" | "override">("none");
  const [confirmApprove, setConfirmApprove] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [overrideSeg, setOverrideSeg] = useState("");

  useEffect(() => {
    setMode("none");
    setReason("");
    setOverrideSeg(recs?.alternatives[0]?.segment_id ?? "");
  }, [recs?.state_version, recs?.machine_id, recs?.alternatives]);

  const available = session.machines.filter((m) => m.available);
  const review = rec?.review_segments ?? [];
  const WARN = new Set(["stale", "conflicting", "contradicted", "unknown", "reported_unknown"]);
  const inputs = rec?.input_confidence ?? [];
  const warnInputs = inputs.filter((x) => WARN.has(x.category));
  const byCategory = Object.entries(inputs.reduce<Record<string, number>>((acc, x) => ({ ...acc, [x.category]: (acc[x.category] ?? 0) + 1 }), {}));
  const top3 = rec ? [rec, ...(recs?.alternatives ?? []).slice(0, 2)] : [];
  const wi = p.whatIf && rec && p.whatIf.recommended_segment_id === rec.segment_id && p.whatIf.machine_id === rec.machine_id ? p.whatIf : null;
  const sens = p.sensitivity && rec && p.sensitivity.base_top_segment_id === rec.segment_id && p.sensitivity.machine_id === rec.machine_id ? p.sensitivity : null;

  return (
    <section aria-labelledby="rec-h" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="rec-h" className="text-sm font-semibold uppercase tracking-wide text-slate-400">Next recommended clearance</h2>
        {available.length > 1 && (
          <select
            aria-label="Machine to plan for"
            value={p.machineId ?? ""}
            onChange={(e) => p.onPickMachine(e.target.value || null)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs"
          >
            <option value="">Next free machine</option>
            {available.map((m) => (
              <option key={m.machine_id} value={m.machine_id} disabled={m.action_id !== null}>
                {m.machine_id}{m.action_id ? " (busy)" : ""}
              </option>
            ))}
          </select>
        )}
      </div>

      {!rec && (
        <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-4 text-sm text-slate-300">
          {recs?.message ?? "Loading recommendation…"}
        </div>
      )}

      {recs?.medical_benefit_available === false && rec && (
        <div role="note" className="rounded-lg border border-slate-600 bg-slate-800/70 p-3 text-sm text-slate-200" data-testid="no-benefit">
          <b>No medical-access benefit available.</b> {recs.message}
        </div>
      )}
      {(p.session.network_quality?.unservable_requirements.length ?? 0) > 0 && (
        <div role="note" className="rounded-lg border border-red-400/40 bg-red-500/10 p-2 text-xs text-red-100" data-testid="unservable">
          No road route to the assigned facility exists for {p.session.network_quality!.unservable_requirements.join(", ")}, even if every
          blocked road were cleared. Clearing roads cannot help; check the facility assignment or the road data (Assumptions &amp; data).
        </div>
      )}
      {(recs?.data_gaps?.length ?? 0) > 0 && (
        <div role="note" className="rounded-lg border border-fuchsia-400/40 bg-fuchsia-500/10 p-2 text-xs text-fuchsia-100">
          Unknown road condition on a possible route for unmet needs:{" "}
          {recs!.data_gaps!.map((g) => (
            <button key={g.segment_id} onClick={() => p.onFocusSegment(g.segment_id)} className="mr-1 font-mono underline">{g.segment_id}</button>
          ))}
          (treated as impassable until assessed).
        </div>
      )}

      {rec && (
        <article className="rounded-lg border border-yellow-400/40 bg-slate-900 p-4 shadow-[0_0_0_1px_rgba(250,204,21,0.08)]">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <button onClick={() => p.onFocusSegment(rec.segment_id)} className="text-left">
                <div className="font-mono text-2xl font-bold text-yellow-300">{rec.segment_id}</div>
                <div className="text-sm text-slate-300">{segName(rec.segment_id)} <span className="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-semibold text-slate-300">{segClass(rec.segment_id)}</span></div>
              </button>
            </div>
            <div className="text-right text-xs text-slate-400">
              <div>Machine <span className="font-semibold text-amber-300">{rec.machine_id}</span></div>
              <div>Score <span className="font-mono text-slate-200">{rec.score.toFixed(2)}</span></div>
              {rec.fallback && <div className="mt-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">road-class fallback</div>}
            </div>
          </div>

          <p className="mt-2 text-xs text-slate-400">
            {rec.route_segment_ids.length ? (
              <>From <b className="text-slate-300">{nodeName(rec.start_node)}</b> via {rec.route_segment_ids.join(" → ")} to{" "}
              <b className="text-slate-300">{nodeName(rec.approach_node)}</b> ({km(rec.estimate.travel_distance_m)} on passable roads)</>
            ) : (
              <>Machine is already at <b className="text-slate-300">{nodeName(rec.approach_node)}</b>, the end of this segment: no travel needed.</>
            )}
          </p>

          <dl className="mt-3 grid grid-cols-4 gap-2 text-center">
            {[
              ["Travel", rec.estimate.travel_min],
              ["Setup", rec.estimate.setup_min],
              ["Clearing", rec.estimate.clear_min],
              ["Total", rec.estimate.total_min],
            ].map(([k, v]) => (
              <div key={k as string} className={`rounded-md px-1 py-2 ${k === "Total" ? "bg-slate-700/70" : "bg-slate-800/80"}`}>
                <dt className="text-[10px] uppercase tracking-wide text-slate-400">{k}</dt>
                <dd className="font-mono text-sm font-semibold">{duration(v as number)}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-[11px] text-slate-500">
            {Math.round(rec.estimate.volume_m3).toLocaleString()} m³ ({km(rec.estimate.length_m)} × {rec.estimate.width_m} m × {rec.estimate.snow_depth_m} m) at{" "}
            {rec.estimate.capacity_m3_per_h.toLocaleString()} m³/h · est. done {simTime(rec.finish_time_min)} · <i>simulated estimate</i>
          </p>

          <ReasonChips codes={rec.reason_codes} text={recs?.reason_text} />

          <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Medical-access impact</h3>
          {rec.beneficiaries.length === 0 ? (
            <p className="mt-1 text-sm text-slate-400">No active medical requirement gains access from this clearance.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {rec.beneficiaries.map((b) => (
                <li key={b.requirement_id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-slate-800/60 px-2 py-1 text-xs">
                  <button onClick={() => p.onShowRoute(b, rec)} className="rounded border border-emerald-500/40 px-1 text-[10px] text-emerald-300 hover:bg-emerald-500/10" aria-label={`Show route for ${b.requirement_id}`}>route</button>
                  <span className="font-mono font-semibold">{b.requirement_id}</span>
                  <span className={`rounded px-1.5 py-px text-[10px] font-semibold uppercase ${URGENCY_STYLE[b.urgency]}`}>{b.urgency}</span>
                  <span className="text-slate-300">→ {facName(b.facility_id)}</span>
                  <span className="ml-auto">
                    {b.restores_now ? (
                      <span className="text-emerald-300">route restored</span>
                    ) : b.access_clearances && b.access_clearances.includes(rec.segment_id) ? (
                      <span className="text-slate-400" title="Not on the patient's route: it opens the machine's way to it">machine access, then {b.remaining_clearances.join(", ")}</span>
                    ) : (
                      <span className="text-slate-400">step 1, +{b.remaining_clearances.length} more ({b.remaining_clearances.join(", ")})</span>
                    )}
                  </span>
                  <span className="w-full text-slate-400">
                    patient travel {duration(b.patient_travel_min)} · est. arrival {simTime(b.est_arrival_min)} · deadline {simTime(b.deadline_min)}{" "}
                    {b.meets_deadline ? <b className="text-emerald-300">✓ before deadline</b> : <b className="text-red-300">✗ after deadline</b>}
                    {b.only_restoring_option && <span className="ml-1 text-yellow-300">· only feasible restoring option</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Why</h3>
          <p className="mt-1 text-sm leading-snug text-slate-200">{rec.explanation}</p>

          {inputs.length > 0 && (
            <details className={`mt-2 rounded border px-2 py-1 text-[11px] ${warnInputs.length ? "border-amber-500/50 bg-amber-500/5 text-amber-100" : "border-slate-700 bg-slate-950/50 text-slate-300"}`} data-testid="input-confidence">
              <summary className="cursor-pointer">
                Inputs: {inputs.length} roads relied on · {byCategory.map(([k, n]) => `${n} ${(CATEGORY_LABEL[k] ?? k).toLowerCase()}`).join(" · ")}
                {warnInputs.length > 0 && ` · ${warnInputs.length} need attention`}
              </summary>
              <ul className="mt-1 space-y-0.5">
                {inputs.map((x) => (
                  <li key={x.segment_id} className={WARN.has(x.category) ? "text-amber-200" : ""}>
                    <button className="font-mono text-sky-300" onClick={() => p.onFocusSegment(x.segment_id)}>{x.segment_id}</button> {x.confidence} · {x.explanation}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {review.length > 0 && (
            <div role="alert" className="mt-3 rounded border border-amber-400/60 bg-amber-500/10 p-2 text-xs text-amber-100" data-testid="review-required">
              <b>Operator review needed before approval.</b> Field reports on{" "}
              {review.map((id) => <button key={id} onClick={() => p.onFocusSegment(id)} className="mr-1 font-mono underline">{id}</button>)}
              conflict with each other or with the plan. Open the road and set its condition, or override with a reason.
            </div>
          )}

          {confirmApprove === rec.candidate_id && (
            <div role="alertdialog" aria-labelledby="confirm-approve" className="mt-3 rounded border border-emerald-400/50 bg-emerald-500/10 p-2 text-xs text-emerald-50">
              <p id="confirm-approve">
                Assign <b>{rec.machine_id}</b> to clear <b className="font-mono">{rec.segment_id}</b> now (est. {duration(rec.estimate.total_min)})?
                This records the decision; the control room still dispatches the crew. SnowCare dispatches no one.
              </p>
              <div className="mt-2 flex gap-2">
                <button autoFocus disabled={p.busy} onClick={() => { setConfirmApprove(null); p.onApprove(rec); }}
                  className="rounded bg-emerald-500 px-3 py-1 font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50">Confirm approval</button>
                <button onClick={() => setConfirmApprove(null)} className="rounded border border-slate-600 px-3 py-1 hover:bg-slate-800">Cancel</button>
              </div>
            </div>
          )}

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              disabled={p.busy || p.readOnly || review.length > 0 || confirmApprove === rec.candidate_id}
              onClick={() => setConfirmApprove(rec.candidate_id)}
              className="rounded-md bg-emerald-500 px-4 py-2 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              Approve {rec.segment_id}
            </button>
            <button disabled={p.busy || p.readOnly} onClick={() => setMode(mode === "reject" ? "none" : "reject")}
              className="rounded-md border border-slate-600 px-3 py-2 text-sm hover:bg-slate-800 disabled:opacity-50">Reject…</button>
            <button disabled={p.busy || p.readOnly || !recs?.alternatives.length} onClick={() => setMode(mode === "override" ? "none" : "override")}
              className="rounded-md border border-slate-600 px-3 py-2 text-sm hover:bg-slate-800 disabled:opacity-50">Override…</button>
          </div>

          {mode !== "none" && (
            <form
              className="mt-3 space-y-2 rounded-md border border-slate-700 bg-slate-950/60 p-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (mode === "reject") p.onReject(rec, reason);
                else p.onOverride(rec.machine_id, overrideSeg, reason);
              }}
            >
              {mode === "override" && (
                <label className="block text-xs text-slate-300">
                  Assign instead
                  <select value={overrideSeg} onChange={(e) => setOverrideSeg(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm">
                    {recs!.alternatives.map((a) => (
                      <option key={a.segment_id} value={a.segment_id}>
                        #{a.rank} {a.segment_id} {segName(a.segment_id)} · {duration(a.estimate.total_min)} · score {a.score.toFixed(2)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="block text-xs text-slate-300">
                Reason (recorded in the audit history)
                <input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={mode === "override" ? 5 : 3} maxLength={500}
                  placeholder={mode === "override" ? "e.g. District engineer requests ridge road for supply convoy" : "e.g. Avalanche risk on this section"}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm" />
              </label>
              <div className="flex gap-2">
                <button disabled={p.busy} className="rounded bg-sky-500 px-3 py-1.5 text-sm font-semibold text-sky-950 disabled:opacity-50">
                  {mode === "reject" ? "Confirm rejection" : "Confirm override"}
                </button>
                <button type="button" onClick={() => setMode("none")} className="rounded px-3 py-1.5 text-sm text-slate-400">Cancel</button>
              </div>
            </form>
          )}
        </article>
      )}

      {rec && (
        <section aria-labelledby="sens-h" className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <h3 id="sens-h" className="text-xs font-semibold uppercase tracking-wide text-slate-400">Robustness to assumptions</h3>
            <button onClick={p.onSensitivity} disabled={p.busy || p.readOnly} className="rounded border border-slate-600 px-2 py-0.5 text-xs hover:bg-slate-800 disabled:opacity-50">
              {sens ? "Re-run" : "Test assumptions"}
            </button>
          </div>
          {!sens && <p className="mt-1 text-xs text-slate-500">Re-runs the planner with snow depth, machine capacity, travel speed and setup time varied ±25%.</p>}
          {sens && (
            <div className="mt-2 space-y-1.5 text-xs" data-testid="sensitivity">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded px-1.5 py-0.5 text-[11px] font-bold uppercase ${LABEL_STYLE[sens.label]}`}>{sens.label.replace("_", " ")}</span>
                <span className="text-slate-200">{sens.statement}</span>
              </div>
              <p className="text-slate-400">{sens.label_reason}</p>
              <ul className="grid grid-cols-2 gap-x-3 text-[11px] text-slate-400">
                {sens.effects.map((e) => (
                  <li key={e.parameter} className={e.parameter === sens.largest_effect ? "text-amber-200" : ""}>
                    {e.label}: changes top in {e.top_changed}/{e.configurations}
                  </li>
                ))}
              </ul>
              <details className="text-[11px]">
                <summary className="cursor-pointer text-slate-400">All {sens.executed} executed configurations</summary>
                <table className="mt-1 w-full">
                  <tbody>
                    {sens.configurations.map((c) => (
                      <tr key={c.name} className="border-t border-slate-800">
                        <td className="py-0.5 text-slate-400">{c.name}</td>
                        <td className={`font-mono ${c.top_segment_id === sens.base_top_segment_id ? "text-slate-200" : "text-amber-200"}`}>{c.top_segment_id ?? "—"}</td>
                        <td className="font-mono text-slate-500">{c.top3.join(" › ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
              <p className="text-[10px] text-slate-500">{sens.note}</p>
            </div>
          )}
        </section>
      )}

      {rec && (
        <section aria-labelledby="wi-h" className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-sm">
          <div className="flex items-center justify-between gap-2">
            <h3 id="wi-h" className="text-xs font-semibold uppercase tracking-wide text-slate-400">Consequences over the shift</h3>
            <button onClick={p.onWhatIf} disabled={p.busy || p.readOnly} className="rounded border border-slate-600 px-2 py-0.5 text-xs hover:bg-slate-800 disabled:opacity-50">
              {wi ? "Re-run" : "Compare choices"}
            </button>
          </div>
          {!wi && <p className="mt-1 text-xs text-slate-500">What happens to each patient if you start with an alternative instead, or reject the recommendation? Replays the rest of the shift (simulated).</p>}
          {wi && (
            <div className="mt-2 space-y-2 text-xs" data-testid="whatif">
              <p className={wi.greedy_differs ? "rounded border border-amber-400/40 bg-amber-500/10 p-2 text-amber-100" : "text-slate-200"}>{wi.statement}</p>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <caption className="sr-only">Outcome over the rest of the shift for each first choice</caption>
                  <thead className="text-[10px] uppercase text-slate-500">
                    <tr><th className="py-1 font-medium">Start with</th><th className="font-medium">Restored</th><th className="font-medium">Time-critical on time</th><th className="font-medium">Weighted access</th></tr>
                  </thead>
                  <tbody>
                    {wi.options.map((o) => (
                      <tr key={o.segment_id} className={`border-t border-slate-800 ${o.segment_id === wi.best_over_shift ? "text-emerald-200" : "text-slate-300"}`}>
                        <td className="py-1 font-mono">
                          <button className="hover:underline" onClick={() => p.onFocusSegment(o.segment_id)}>{o.segment_id}</button>
                          {o.recommended && <span className="ml-1 font-sans text-[10px] text-yellow-300">recommended</span>}
                        </td>
                        <td>{o.metrics.restored_access}</td>
                        <td>{o.metrics.time_critical_before_deadline}</td>
                        <td>{o.metrics.weighted_access_restored}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {wi.options.filter((o) => !o.recommended).map((o) => (
                <div key={o.segment_id} className="rounded border border-slate-800 p-2">
                  <div className="font-semibold text-slate-300">If you start with <span className="font-mono">{o.segment_id}</span>:</div>
                  {o.changes.length === 0 ? (
                    <p className="text-slate-400">no patient's access changes against the recommendation.</p>
                  ) : (
                    <ul className="mt-0.5 space-y-0.5">
                      {o.changes.map((c) => (
                        <li key={c.requirement_id} className={["loses_access", "now_late", "later"].includes(c.change) ? "text-red-300" : "text-emerald-300"}>{c.text}</li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-0.5 text-[10px] text-slate-500">Then: {o.sequence.slice(1).map((a) => `${a.machine_id} ${a.segment_id}`).join(" › ") || "no further work fits the shift"}</p>
                </div>
              ))}
              <p className="text-[10px] text-slate-500">{wi.method}</p>
            </div>
          )}
        </section>
      )}

      {top3.length > 1 && (
        <section aria-labelledby="top3-h" className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-sm" data-testid="top3">
          <h3 id="top3-h" className="text-xs font-semibold uppercase tracking-wide text-slate-400">Top {top3.length} candidates compared</h3>
          <ol className="mt-2 space-y-2">
            {top3.map((c) => {
              const helps = c.beneficiaries.map((b) => b.requirement_id);
              return (
                <li key={c.segment_id} className={`rounded border p-2 text-xs ${c.rank === 1 ? "border-yellow-400/40" : "border-slate-800"}`} data-rank={c.rank}>
                  <div className="flex flex-wrap items-center gap-x-2">
                    <span className="font-mono text-slate-500">#{c.rank}</span>
                    <button className="font-mono font-semibold text-sky-300 hover:underline" onClick={() => p.onFocusSegment(c.segment_id)}>{c.segment_id}</button>
                    <span className="text-slate-400">{segName(c.segment_id)} · {segClass(c.segment_id)}</span>
                    <span className="ml-auto font-mono text-slate-300">score {c.score.toFixed(2)}</span>
                  </div>
                  <div className="mt-0.5 text-slate-400">
                    Reachable from {nodeName(c.start_node)} ({km(c.estimate.travel_distance_m)}) · travel {duration(c.estimate.travel_min)} · clearing {duration(c.estimate.clear_min)} · total {duration(c.estimate.total_min)}
                  </div>
                  <div className="text-slate-400">Affects: {helps.length ? helps.join(", ") : "no active medical requirement"}</div>
                  <ReasonChips codes={c.reason_codes} text={recs?.reason_text} />
                  {c.not_selected && <p className="mt-1 text-slate-300">{c.not_selected}</p>}
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {inProgress.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Approved · in progress</h2>
          {inProgress.map((a) => (
            <InProgressCard key={a.id} action={a} busy={p.busy} readOnly={p.readOnly} segName={segName(a.segment_id)} onComplete={p.onComplete} />
          ))}
        </div>
      )}

      {recs && recs.alternatives.length > 0 && (
        <details className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-sm">
          <summary className="cursor-pointer text-slate-300">All feasible alternatives ({recs.alternatives.length})</summary>
          <table className="mt-2 w-full text-xs">
            <thead className="text-left text-slate-500">
              <tr><th className="py-1">#</th><th>Segment</th><th>Total</th><th>Score</th><th>Helps</th></tr>
            </thead>
            <tbody>
              {recs.alternatives.map((a) => (
                <tr key={a.segment_id} className="border-t border-slate-800 hover:bg-slate-800/50">
                  <td className="py-1 text-slate-500">{a.rank}</td>
                  <td><button className="font-mono text-sky-300 hover:underline" onClick={() => p.onFocusSegment(a.segment_id)}>{a.segment_id}</button> <span className="text-slate-500">{segClass(a.segment_id)}</span></td>
                  <td className="font-mono">{duration(a.estimate.total_min)}</td>
                  <td className="font-mono">{a.score.toFixed(2)}</td>
                  <td>{a.beneficiaries.map((b) => b.requirement_id).join(", ") || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      {recs && recs.infeasible.length > 0 && (
        <details className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-sm">
          <summary className="cursor-pointer text-slate-300">Not feasible now ({recs.infeasible.length})</summary>
          <ul className="mt-2 space-y-1 text-xs text-slate-400">
            {recs.infeasible.map((i) => (
              <li key={i.segment_id}>
                <button className="font-mono text-slate-300 hover:underline" onClick={() => p.onFocusSegment(i.segment_id)}>{i.segment_id}</button>{" "}
                — {i.reason.charAt(0).toUpperCase() + i.reason.slice(1)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function InProgressCard({ action, busy, readOnly, segName, onComplete }: { action: ClearanceAction; busy: boolean; readOnly: boolean; segName: string; onComplete: Props["onComplete"] }) {
  const [actual, setActual] = useState("");
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <div>
          <span className="font-mono font-semibold text-amber-300">{action.segment_id}</span> <span className="text-slate-400">{segName}</span>
          <div className="text-xs text-slate-400">
            {action.id} · {action.machine_id} · {simTime(action.start_time_min)} → est. {simTime(action.finish_time_min)}
            {action.override_reason && <span className="text-sky-300"> · override</span>}
          </div>
        </div>
      </div>
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => {
        e.preventDefault();
        if (!confirming) { setConfirming(true); return; }
        setConfirming(false);
        onComplete(action.id!, actual ? Number(actual) : undefined);
        setActual("");
      }}>
        <label className="text-xs text-slate-400">
          Actual total (min, optional)
          <input type="number" min={0} max={2880} step={1} value={actual} onChange={(e) => setActual(e.target.value)}
            placeholder={String(Math.round(action.estimate.total_min))}
            className="mt-0.5 block w-28 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm" />
        </label>
        <button disabled={busy || readOnly} className="rounded-md bg-amber-400 px-3 py-1.5 text-sm font-semibold text-amber-950 hover:bg-amber-300 disabled:opacity-50">
          {confirming ? `Confirm: crew reports ${action.segment_id} open` : "Mark complete"}
        </button>
        {confirming && (
          <button type="button" onClick={() => setConfirming(false)} className="rounded-md border border-slate-600 px-3 py-1.5 text-sm hover:bg-slate-800">Cancel</button>
        )}
      </form>
    </div>
  );
}
