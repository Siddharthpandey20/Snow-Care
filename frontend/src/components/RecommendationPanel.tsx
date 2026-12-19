import { useEffect, useState } from "react";
import { duration, km, simTime, URGENCY_STYLE } from "../lib/format";
import type { ClearanceAction, Recommendations, SessionView } from "../lib/types";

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
}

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
  const [reason, setReason] = useState("");
  const [overrideSeg, setOverrideSeg] = useState("");

  useEffect(() => {
    setMode("none");
    setReason("");
    setOverrideSeg(recs?.alternatives[0]?.segment_id ?? "");
  }, [recs?.state_version, recs?.machine_id, recs?.alternatives]);

  const available = session.machines.filter((m) => m.available);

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
            From <b className="text-slate-300">{nodeName(rec.start_node)}</b> via {rec.route_segment_ids.length ? rec.route_segment_ids.join(" → ") : "no travel"} to{" "}
            <b className="text-slate-300">{nodeName(rec.approach_node)}</b> ({km(rec.estimate.travel_distance_m)} on passable roads)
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

          <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Medical-access impact</h3>
          {rec.beneficiaries.length === 0 ? (
            <p className="mt-1 text-sm text-slate-400">No active medical requirement gains access from this clearance.</p>
          ) : (
            <ul className="mt-1 space-y-1">
              {rec.beneficiaries.map((b) => (
                <li key={b.requirement_id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 rounded bg-slate-800/60 px-2 py-1 text-xs">
                  <span className="font-mono font-semibold">{b.requirement_id}</span>
                  <span className={`rounded px-1.5 py-px text-[10px] font-semibold uppercase ${URGENCY_STYLE[b.urgency]}`}>{b.urgency}</span>
                  <span className="text-slate-300">→ {facName(b.facility_id)}</span>
                  <span className="ml-auto">
                    {b.restores_now ? (
                      <span className="text-emerald-300">route restored</span>
                    ) : (
                      <span className="text-slate-400">step 1, +{b.remaining_clearances.length} more ({b.remaining_clearances.join(", ")})</span>
                    )}
                  </span>
                  <span className="w-full text-slate-400">
                    est. arrival {simTime(b.est_arrival_min)} · deadline {simTime(b.deadline_min)}{" "}
                    {b.meets_deadline ? <b className="text-emerald-300">✓ before deadline</b> : <b className="text-red-300">✗ after deadline</b>}
                    {b.only_restoring_option && <span className="ml-1 text-yellow-300">· only feasible restoring option</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <h3 className="mt-3 text-xs font-semibold uppercase tracking-wide text-slate-400">Why</h3>
          <p className="mt-1 text-sm leading-snug text-slate-200">{rec.explanation}</p>

          <div className="mt-4 flex flex-wrap gap-2">
            <button
              disabled={p.busy}
              onClick={() => p.onApprove(rec)}
              className="rounded-md bg-emerald-500 px-4 py-2 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              Approve {rec.segment_id}
            </button>
            <button disabled={p.busy} onClick={() => setMode(mode === "reject" ? "none" : "reject")}
              className="rounded-md border border-slate-600 px-3 py-2 text-sm hover:bg-slate-800 disabled:opacity-50">Reject…</button>
            <button disabled={p.busy || !recs?.alternatives.length} onClick={() => setMode(mode === "override" ? "none" : "override")}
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

      {inProgress.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-400">Approved · in progress</h2>
          {inProgress.map((a) => (
            <InProgressCard key={a.id} action={a} busy={p.busy} segName={segName(a.segment_id)} onComplete={p.onComplete} />
          ))}
        </div>
      )}

      {recs && recs.alternatives.length > 0 && (
        <details className="rounded-lg border border-slate-800 bg-slate-900/50 p-3 text-sm">
          <summary className="cursor-pointer text-slate-300">Alternative feasible actions ({recs.alternatives.length})</summary>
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
              <li key={i.segment_id}><span className="font-mono text-slate-300">{i.segment_id}</span> — {i.reason}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function InProgressCard({ action, busy, segName, onComplete }: { action: ClearanceAction; busy: boolean; segName: string; onComplete: Props["onComplete"] }) {
  const [actual, setActual] = useState("");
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
      <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); onComplete(action.id!, actual ? Number(actual) : undefined); setActual(""); }}>
        <label className="text-xs text-slate-400">
          Actual total (min, optional)
          <input type="number" min={0} max={2880} step={1} value={actual} onChange={(e) => setActual(e.target.value)}
            placeholder={String(Math.round(action.estimate.total_min))}
            className="mt-0.5 block w-28 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-sm" />
        </label>
        <button disabled={busy} className="rounded-md bg-amber-400 px-3 py-1.5 text-sm font-semibold text-amber-950 hover:bg-amber-300 disabled:opacity-50">
          Mark complete
        </button>
      </form>
    </div>
  );
}
