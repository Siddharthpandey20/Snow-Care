import { SOURCE_LABEL } from "../lib/format";
import type { SessionView } from "../lib/types";

export default function AssumptionsView({ session }: { session: SessionView }) {
  const sc = session.scenario;
  const p = sc.parameters;
  const prov = sc.meta.provenance;
  return (
    <div className="grid gap-4 text-sm lg:grid-cols-2">
      <section className="space-y-2">
        <h2 className="font-semibold text-slate-200">Clearance-time model (engineering estimate)</h2>
        <pre tabIndex={0} aria-label="Clearance-time formulas" className="overflow-x-auto rounded-md bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-300">{`V        = L × W × D            [m³]   length × clearance width × snow depth
T_clear  = V ÷ C × 60           [min]  C = effective machine capacity (m³/h)
T_travel = route ÷ speed × 60   [min]  over currently passable roads only
T_total  = T_travel + T_setup + T_clear`}</pre>
        <p className="text-xs text-slate-400">
          Not a validated snow-removal performance model. Real rates depend on snow density, ice, gradient, avalanche debris, operator skill and weather.
          Operators can record the actual duration when marking work complete.
        </p>
        <table className="w-full text-xs">
          <thead className="text-left text-slate-500"><tr><th className="py-1">Machine</th><th>Capacity</th><th>Speed</th><th>Setup</th><th>Shift</th></tr></thead>
          <tbody>
            {sc.machines.map((m) => (
              <tr key={m.id} className="border-t border-slate-800">
                <td className="py-1">{m.id} {m.name}</td><td>{m.capacity_m3_per_h} m³/h</td><td>{m.travel_speed_kmh} km/h</td>
                <td>{m.setup_min} min</td><td>{m.operating_time_min} min</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h2 className="pt-2 font-semibold text-slate-200">Ranking (deterministic greedy, not globally optimal)</h2>
        <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
          <li>Only segments the machine can reach over passable roads, finishing within its shift, are candidates. Machines never share a segment.</li>
          <li>A patient counts only when a complete passable route to the <b>assigned</b> facility exists; patients already served or being served are never counted again.</li>
          <li>Score = Σ over affected patients of (urgency weight × deadline factor) ÷ hours until that patient’s route is open.</li>
          <li>When no single clearance restores a route, credit goes to a reachable step of the cheapest restoration route (labelled “step 1, +N more”), timed to when the whole route would open with this machine alone.</li>
          <li>If the machine cannot reach the patient’s blocked road at all, the clearances that open its way there are credited instead (labelled “machine access, then …”). Unreachable roads list the clearances needed first.</li>
          <li>A machine does not claim a patient for a multi-step plan when another free machine can restore that patient sooner with one clearance.</li>
          <li>Roads the operator rejected are avoided when planning restoration routes for that decision.</li>
          <li>Urgency weights {Object.entries(p.urgency_weights).map(([k, v]) => `${k} ${v}`).join(", ")} · late access counts {p.late_access_value} of the weight · patient travel {p.patient_travel_speed_kmh} km/h.</li>
          <li>Ties → road class ({p.road_class_priority.join(" > ")}) → shorter time → segment ID. With no medical benefit available, falls back to road-class order.</li>
          <li><b>Consequences over the shift</b> replays the rest of the shift for the recommendation and up to three alternatives, so a one-step greedy choice can be checked against what follows.</li>
          <li>Baseline: road class first, then nearest by machine travel time — a transparent proxy for fixed-priority ordering, not any agency’s actual dispatch rules.</li>
        </ul>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold text-slate-200">Network checks</h2>
        {session.network_quality ? (
          <div className="text-xs" data-testid="network-checks">
            <p className="text-slate-300">
              {session.network_quality.components === 1 ? "One connected road network" : `${session.network_quality.components} disconnected road networks`}
              {" · "}{sc.segments.length} segments · {sc.nodes.length} places
            </p>
            {session.network_quality.warnings.length === 0 ? (
              <p className="text-emerald-300">No structural problems found: every active requirement could reach its assigned facility if the blocked roads were cleared.</p>
            ) : (
              <ul className="mt-1 list-disc space-y-1 pl-5 text-amber-200">
                {session.network_quality.warnings.map((w) => <li key={w}>{w}</li>)}
              </ul>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-500">Not available offline.</p>
        )}
        <h2 className="font-semibold text-slate-200">Road provenance by segment</h2>
        <table className="w-full text-xs" data-testid="provenance-table">
          <thead className="text-left text-slate-500"><tr><th className="py-1">Kind</th><th>Geometry</th><th>Road class</th><th>Width</th><th>Snow depth</th><th>Status</th></tr></thead>
          <tbody>
            {(["verified", "operator", "reconstructed", "synthetic", "unknown"] as const).map((k) => {
              const n = (attr: "road_class" | "width_m" | "snow_depth_m" | "status") => sc.segments.filter((s) => (s.attribute_sources?.[attr] ?? "synthetic") === k).length;
              const g = sc.segments.filter((s) => (s.geometry_status ?? "synthetic") === k).length;
              return (
                <tr key={k} className="border-t border-slate-800">
                  <td className="py-1 text-slate-300">{SOURCE_LABEL[k]}</td>
                  <td>{k === "operator" || k === "unknown" ? "—" : g}</td><td>{n("road_class")}</td><td>{n("width_m")}</td><td>{n("snow_depth_m")}</td><td>{n("status")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="text-xs text-slate-400">
          Counts of {sc.segments.length} segments. <b>Verified</b>: traced from a cited dataset (none yet). <b>Reconstructed</b>: a road documented in
          published sources, drawn by hand. <b>Synthetic</b>: a scenario assumption. <b>Operator-entered</b>: set during this operation. Open a road on the
          map to see the source of each value.
        </p>
        <h2 className="pt-2 font-semibold text-slate-200">Field-report freshness</h2>
        <p className="text-xs text-slate-300">
          Fresh up to {p.observation_fresh_min} min · aging up to {p.observation_stale_min} min · stale after that (wall-clock age). Stale reports lower
          confidence and never count as the current condition. Reports never change the plan on their own; an operator sets the condition.
          Confidence categories are explicit rules, not probabilities.
        </p>
        <h2 className="pt-2 font-semibold text-slate-200">Data provenance</h2>
        <dl className="space-y-1.5 text-xs">
          <div><dt className="text-slate-500">Road data</dt><dd className="text-slate-300">{prov.road_data_source}</dd></div>
          <div><dt className="text-slate-500">Geometry status</dt><dd className="font-semibold uppercase text-amber-300">{prov.geometry_status}</dd></div>
          <div><dt className="text-slate-500">Licence</dt><dd className="text-slate-300">{prov.licence}</dd></div>
          <div><dt className="text-slate-500">Medical data</dt><dd className="text-slate-300">{prov.medical_data}</dd></div>
          <div><dt className="text-slate-500">Transformations</dt><dd><ul className="list-disc pl-4 text-slate-300">{prov.transformations.map((t) => <li key={t}>{t}</li>)}</ul></dd></div>
        </dl>
        {sc.meta.historical_anchor && <p className="rounded-md border border-slate-700 bg-slate-900 p-3 text-xs text-slate-300">{sc.meta.historical_anchor}</p>}
        <p className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-xs text-amber-100">{prov.disclaimer}</p>
        <h2 className="pt-2 font-semibold text-slate-200">What SnowCare is not</h2>
        <p className="text-xs text-slate-400">
          Not a replacement for JKSDMA or district control rooms, not clinical triage, not ambulance dispatch, not an autonomous controller,
          not patient tracking and not a source of live data. Every recommendation needs explicit human approval.
        </p>
      </section>
    </div>
  );
}
