import { useMemo, useState } from "react";
import type { Scenario, SessionEdits, Urgency } from "../lib/types";

interface Props {
  scenario: Scenario; // the base scenario as loaded for the current session
  onClose: () => void;
  onStart: (edits: SessionEdits) => void;
  busy: boolean;
}

type SegEdit = { status: "open" | "blocked"; depth: number };

export default function SetupDialog({ scenario, onClose, onStart, busy }: Props) {
  const editable = scenario.segments.filter((s) => s.status !== "cleared");
  const [segs, setSegs] = useState<Record<string, SegEdit>>(() =>
    Object.fromEntries(editable.map((s) => [s.id, { status: s.status === "blocked" ? "blocked" : "open", depth: s.snow_depth_m ?? 0.4 }])),
  );
  const [machines, setMachines] = useState(() => Object.fromEntries(scenario.machines.map((m) => [m.id, { available: m.available, capacity: m.capacity_m3_per_h }])));
  const [reqs, setReqs] = useState(() => Object.fromEntries(scenario.requirements.map((r) => [r.id, { deadline: r.deadline_min, active: r.active }])));
  const [added, setAdded] = useState<SessionEdits["added_requirements"]>([]);
  const villages = scenario.nodes.filter((n) => n.kind === "village");
  const [draft, setDraft] = useState({ origin: villages[0]?.id ?? "", urgency: "high" as Urgency, facility: scenario.facilities[0]?.id ?? "", deadline: 480 });

  const edits = useMemo<SessionEdits>(() => {
    const out: SessionEdits = { segment_overrides: [], machine_overrides: [], requirement_overrides: [], added_requirements: added };
    for (const s of editable) {
      const e = segs[s.id];
      const origStatus = s.status === "blocked" ? "blocked" : "open";
      if (e.status !== origStatus || (e.status === "blocked" && e.depth !== s.snow_depth_m)) {
        out.segment_overrides!.push({ segment_id: s.id, status: e.status, ...(e.status === "blocked" ? { snow_depth_m: e.depth } : {}) });
      }
    }
    for (const m of scenario.machines) {
      const e = machines[m.id];
      if (e.available !== m.available || e.capacity !== m.capacity_m3_per_h)
        out.machine_overrides!.push({ machine_id: m.id, available: e.available, capacity_m3_per_h: e.capacity });
    }
    for (const r of scenario.requirements) {
      const e = reqs[r.id];
      if (e.deadline !== r.deadline_min || e.active !== r.active)
        out.requirement_overrides!.push({ requirement_id: r.id, deadline_min: e.deadline, active: e.active });
    }
    return out;
  }, [segs, machines, reqs, added, editable, scenario]);

  const changes = (edits.segment_overrides?.length ?? 0) + (edits.machine_overrides?.length ?? 0) + (edits.requirement_overrides?.length ?? 0) + (added?.length ?? 0);
  const nextId = `P-${String(90 + (added?.length ?? 0)).padStart(2, "0")}`;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/70 p-2 sm:p-6" role="dialog" aria-modal="true" aria-labelledby="setup-h">
      <div className="w-full max-w-4xl rounded-xl border border-slate-700 bg-slate-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 p-4">
          <div>
            <h2 id="setup-h" className="text-lg font-semibold">Scenario setup</h2>
            <p className="text-xs text-slate-400">Starts a new simulated session from “{scenario.meta.title}” with your changes. Medical entries are synthetic.</p>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded px-2 py-1 text-slate-400 hover:bg-slate-800">✕</button>
        </div>
        <div className="grid gap-5 p-4 lg:grid-cols-2">
          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-300">Road segments</h3>
            <div className="max-h-80 overflow-y-auto rounded border border-slate-800">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-900 text-left text-slate-500"><tr><th className="p-1.5">Segment</th><th>Blocked</th><th>Snow depth (m)</th></tr></thead>
                <tbody>
                  {editable.map((s) => (
                    <tr key={s.id} className="border-t border-slate-800">
                      <td className="p-1.5"><span className="font-mono">{s.id}</span> <span className="text-slate-500">{s.road_class}</span><div className="text-slate-500">{s.name}</div></td>
                      <td><input type="checkbox" aria-label={`${s.id} blocked`} checked={segs[s.id].status === "blocked"} className="accent-red-500"
                        onChange={(e) => setSegs({ ...segs, [s.id]: { ...segs[s.id], status: e.target.checked ? "blocked" : "open" } })} /></td>
                      <td><input type="number" aria-label={`${s.id} snow depth`} min={0} max={15} step={0.05} disabled={segs[s.id].status !== "blocked"} value={segs[s.id].depth}
                        onChange={(e) => setSegs({ ...segs, [s.id]: { ...segs[s.id], depth: Number(e.target.value) } })}
                        className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 disabled:opacity-40" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <h3 className="mb-2 mt-4 text-sm font-semibold text-slate-300">Machines</h3>
            {scenario.machines.map((m) => (
              <div key={m.id} className="mb-1 flex flex-wrap items-center gap-3 text-xs">
                <label className="flex items-center gap-1.5"><input type="checkbox" className="accent-emerald-500" checked={machines[m.id].available}
                  onChange={(e) => setMachines({ ...machines, [m.id]: { ...machines[m.id], available: e.target.checked } })} /> {m.id} available</label>
                <label className="flex items-center gap-1.5">capacity
                  <input type="number" min={50} max={20000} step={50} value={machines[m.id].capacity}
                    onChange={(e) => setMachines({ ...machines, [m.id]: { ...machines[m.id], capacity: Number(e.target.value) } })}
                    className="w-24 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5" /> m³/h</label>
              </div>
            ))}
          </section>
          <section>
            <h3 className="mb-2 text-sm font-semibold text-slate-300">Medical-access requirements (operator-entered)</h3>
            <div className="max-h-56 overflow-y-auto rounded border border-slate-800">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-900 text-left text-slate-500"><tr><th className="p-1.5">Req.</th><th>Urgency</th><th>Active</th><th>Deadline (min)</th></tr></thead>
                <tbody>
                  {scenario.requirements.map((r) => (
                    <tr key={r.id} className="border-t border-slate-800">
                      <td className="p-1.5 font-mono">{r.id}</td><td>{r.urgency}</td>
                      <td><input type="checkbox" aria-label={`${r.id} active`} checked={reqs[r.id].active} className="accent-sky-500"
                        onChange={(e) => setReqs({ ...reqs, [r.id]: { ...reqs[r.id], active: e.target.checked } })} /></td>
                      <td><input type="number" aria-label={`${r.id} deadline`} min={1} max={10080} step={10} value={reqs[r.id].deadline}
                        onChange={(e) => setReqs({ ...reqs, [r.id]: { ...reqs[r.id], deadline: Number(e.target.value) } })}
                        className="w-20 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5" /></td>
                    </tr>
                  ))}
                  {added?.map((r) => (
                    <tr key={r.id} className="border-t border-slate-800 text-sky-200">
                      <td className="p-1.5 font-mono">{r.id}</td><td>{r.urgency}</td><td>new</td><td>{r.deadline_min}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <fieldset className="mt-3 rounded border border-slate-800 p-3 text-xs">
              <legend className="px-1 text-slate-400">Add synthetic requirement (no names or identifiers)</legend>
              <div className="grid grid-cols-2 gap-2">
                <label>Village<select value={draft.origin} onChange={(e) => setDraft({ ...draft, origin: e.target.value })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 p-1">
                  {villages.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
                <label>Clinician urgency<select value={draft.urgency} onChange={(e) => setDraft({ ...draft, urgency: e.target.value as Urgency })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 p-1">
                  <option value="critical">critical</option><option value="high">high</option><option value="moderate">moderate</option></select></label>
                <label>Assigned facility<select value={draft.facility} onChange={(e) => setDraft({ ...draft, facility: e.target.value })} className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 p-1">
                  {scenario.facilities.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
                <label>Deadline (min from start)<input type="number" min={1} max={10080} value={draft.deadline} onChange={(e) => setDraft({ ...draft, deadline: Number(e.target.value) })}
                  className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 p-1" /></label>
              </div>
              <button type="button" className="mt-2 rounded border border-sky-600 px-2 py-1 text-sky-300 hover:bg-sky-950"
                onClick={() => setAdded([...(added ?? []), { id: nextId, origin_node: draft.origin, urgency: draft.urgency, facility_id: draft.facility, deadline_min: draft.deadline, journey_type: "emergency_referral" }])}>
                Add {nextId}
              </button>
            </fieldset>
          </section>
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-slate-800 p-4">
          <span className="mr-auto text-xs text-slate-400">{changes} change{changes === 1 ? "" : "s"} from the base scenario</span>
          <button onClick={onClose} className="rounded px-3 py-1.5 text-sm text-slate-400 hover:bg-slate-800">Cancel</button>
          <button disabled={busy} onClick={() => onStart(edits)} className="rounded-md bg-emerald-500 px-4 py-1.5 text-sm font-semibold text-emerald-950 hover:bg-emerald-400 disabled:opacity-50">
            Start session
          </button>
        </div>
      </div>
    </div>
  );
}
