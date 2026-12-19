import { duration, journeyLabel, km, pct, simTime, STATUS_LABEL, URGENCY_STYLE } from "../lib/format";
import { segmentLength } from "../lib/geo";
import type { Selection, SessionView } from "../lib/types";

export function SituationStrip({ session }: { session: SessionView }) {
  const st = Object.values(session.segment_status);
  const blocked = st.filter((s) => s === "blocked").length;
  const unmet = session.access.filter((a) => !a.accessible);
  const critical = unmet.filter((a) => a.urgency !== "moderate").length;
  const restored = session.access.filter((a) => a.accessible && !a.initially_accessible).length;
  const items = [
    { label: "Blocked links", value: blocked, tone: blocked ? "text-red-300" : "text-slate-200" },
    { label: "Unmet medical access", value: unmet.length, tone: unmet.length ? "text-red-300" : "text-emerald-300" },
    { label: "…of which critical/high", value: critical, tone: critical ? "text-amber-300" : "text-slate-200" },
    { label: "Restored this session", value: restored, tone: "text-cyan-300" },
  ];
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2">
          <div className="text-[11px] uppercase tracking-wide text-slate-400">{i.label}</div>
          <div className={`font-mono text-2xl font-bold ${i.tone}`}>{i.value}</div>
        </div>
      ))}
    </div>
  );
}

export function MachinesPanel({ session, onSelect }: { session: SessionView; onSelect: (s: Selection) => void }) {
  const sc = session.scenario;
  return (
    <section aria-labelledby="mach-h">
      <h2 id="mach-h" className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">Machines</h2>
      <ul className="space-y-2">
        {session.machines.map((m) => {
          const spec = sc.machines.find((s) => s.id === m.machine_id)!;
          const node = sc.nodes.find((n) => n.id === m.node);
          const share = Math.min(1, m.clock_min / spec.operating_time_min);
          return (
            <li key={m.machine_id}>
              <button onClick={() => onSelect({ type: "machine", id: m.machine_id })}
                className="w-full rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-left text-sm hover:border-slate-600">
                <div className="flex items-center justify-between">
                  <span><b className="text-amber-300">{m.machine_id}</b> <span className="text-slate-400">{spec.name}</span></span>
                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${!m.available ? "bg-slate-700 text-slate-300" : m.action_id ? "bg-amber-500/20 text-amber-200" : "bg-emerald-500/15 text-emerald-300"}`}>
                    {!m.available ? "Unavailable" : m.action_id ? `Working ${m.action_id}` : "Ready"}
                  </span>
                </div>
                <div className="mt-1 text-xs text-slate-400">At {node?.name ?? m.node} · clock {simTime(m.clock_min)} · {spec.capacity_m3_per_h.toLocaleString()} m³/h</div>
                <div className="mt-2 h-1.5 overflow-hidden rounded bg-slate-800" aria-label={`Shift used ${pct(share)}`}>
                  <div className="h-full bg-amber-400" style={{ width: pct(share) }} />
                </div>
                <div className="mt-0.5 flex justify-between text-[10px] text-slate-500">
                  <span>shift used {pct(share)}</span><span>{duration(spec.operating_time_min)} shift</span>
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function AccessTable({ session, onSelect }: { session: SessionView; onSelect: (s: Selection) => void }) {
  const sc = session.scenario;
  const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const facName = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const rows = [...session.access].sort((a, b) => Number(a.accessible) - Number(b.accessible) || a.deadline_min - b.deadline_min);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
          <tr><th className="py-1.5">Req.</th><th>Urgency*</th><th>From</th><th>Assigned facility*</th><th>Journey</th><th>Deadline*</th><th>Status</th></tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.requirement_id} className="border-t border-slate-800 hover:bg-slate-900">
              <td className="whitespace-nowrap py-1.5 pr-2 font-mono">{a.requirement_id}</td>
              <td><span className={`rounded px-1.5 py-px text-[10px] font-semibold uppercase ${URGENCY_STYLE[a.urgency]}`}>{a.urgency}</span></td>
              <td><button className="text-sky-300 hover:underline" onClick={() => onSelect({ type: "node", id: a.origin_node })}>{nodeName(a.origin_node)}</button></td>
              <td>{facName(a.facility_id)}</td>
              <td className="capitalize text-slate-400">{journeyLabel(a.journey_type)}</td>
              <td className="font-mono text-xs">{simTime(a.deadline_min)}</td>
              <td className="text-xs">
                {!a.accessible ? <span className="font-semibold text-red-300">No passable route</span>
                  : a.initially_accessible ? <span className="text-slate-400">Accessible from start</span>
                  : <span className={a.meets_deadline ? "text-emerald-300" : "text-amber-300"}>
                      Restored {simTime(a.access_time_min)} · arrive {simTime(a.arrival_min)} {a.meets_deadline ? "✓" : "✗ late"}
                    </span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[11px] text-slate-500">
        * Entered by an authorised operator (synthetic scenario data). SnowCare never infers urgency or chooses a facility. Times are simulated.
      </p>
    </div>
  );
}

export function HistoryList({ session }: { session: SessionView }) {
  const items = [...session.history].reverse();
  const tone: Record<string, string> = {
    approved: "text-emerald-300", overridden: "text-sky-300", rejected: "text-red-300", completed: "text-cyan-300", session_created: "text-slate-400",
  };
  return (
    <ol className="space-y-1.5 text-sm">
      {items.map((h) => (
        <li key={h.seq} className="rounded border border-slate-800 bg-slate-900/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`font-semibold uppercase ${tone[h.type] ?? "text-slate-300"}`}>{h.type.replace("_", " ")}</span>
            {h.segment_id && <span className="font-mono text-slate-200">{h.segment_id}</span>}
            {h.machine_id && <span className="text-amber-300">{h.machine_id}</span>}
            {h.action_id && <span className="text-slate-500">{h.action_id}</span>}
            <span className="ml-auto font-mono text-slate-500">{simTime(h.sim_time_min)}</span>
          </div>
          {h.reason && <div className="mt-1 text-xs text-sky-200">Reason: {h.reason}</div>}
          {h.detail && <div className="mt-0.5 text-xs text-slate-400">{h.detail}</div>}
        </li>
      ))}
    </ol>
  );
}

export function InspectCard({ session, selection, onClose }: { session: SessionView; selection: Selection; onClose: () => void }) {
  if (!selection) return null;
  const sc = session.scenario;
  let title = "";
  let body: React.ReactNode = null;
  if (selection.type === "segment") {
    const s = sc.segments.find((x) => x.id === selection.id);
    if (!s) return null;
    const L = segmentLength(s);
    const st = session.segment_status[s.id];
    title = `${s.id} · ${s.name ?? ""}`;
    body = (
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-slate-400">Status</dt><dd>{STATUS_LABEL[st]}</dd>
        <dt className="text-slate-400">Road class</dt><dd>{s.road_class}</dd>
        <dt className="text-slate-400">Length</dt><dd>{km(L)}</dd>
        <dt className="text-slate-400">Clearance width</dt><dd>{s.width_m} m</dd>
        <dt className="text-slate-400">Snow depth</dt><dd>{s.snow_depth_m ?? 0} m <i className="text-slate-500">(scenario)</i></dd>
        <dt className="text-slate-400">Volume</dt><dd>{s.snow_depth_m ? `${Math.round(L * s.width_m * s.snow_depth_m).toLocaleString()} m³` : "—"}</dd>
        <dt className="text-slate-400">Connects</dt><dd>{s.from_node} ↔ {s.to_node}</dd>
        <dt className="text-slate-400">Geometry</dt><dd>{s.geometry_source}</dd>
      </dl>
    );
  } else if (selection.type === "node") {
    const n = sc.nodes.find((x) => x.id === selection.id);
    if (!n) return null;
    title = n.name;
    const reqs = session.access.filter((a) => a.origin_node === n.id);
    const fac = sc.facilities.find((f) => f.node_id === n.id);
    body = (
      <div className="space-y-1 text-xs">
        <div className="text-slate-400 capitalize">{n.kind.replace("_", " ")} · {n.lat.toFixed(4)}, {n.lon.toFixed(4)} (approximate)</div>
        {fac && <div>Facility: <b>{fac.name}</b> ({fac.kind.replace(/_/g, " ")})</div>}
        {reqs.length === 0 && !fac && <div className="text-slate-400">No active medical-access requirement here.</div>}
        {reqs.map((a) => (
          <div key={a.requirement_id} className="flex items-center gap-2">
            <span className="font-mono">{a.requirement_id}</span>
            <span className={`rounded px-1 text-[10px] uppercase ${URGENCY_STYLE[a.urgency]}`}>{a.urgency}</span>
            <span className={a.accessible ? "text-emerald-300" : "text-red-300"}>{a.accessible ? "route open" : "no route"}</span>
            <span className="text-slate-500">deadline {simTime(a.deadline_min)}</span>
          </div>
        ))}
      </div>
    );
  } else {
    const m = session.machines.find((x) => x.machine_id === selection.id);
    const spec = sc.machines.find((x) => x.id === selection.id);
    if (!m || !spec) return null;
    title = `${spec.id} · ${spec.name}`;
    body = (
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
        <dt className="text-slate-400">Availability</dt><dd>{m.available ? (m.action_id ? `Busy (${m.action_id})` : "Ready") : "Unavailable"}</dd>
        <dt className="text-slate-400">Position</dt><dd>{sc.nodes.find((n) => n.id === m.node)?.name}</dd>
        <dt className="text-slate-400">Depot</dt><dd>{sc.nodes.find((n) => n.id === spec.depot_node)?.name}</dd>
        <dt className="text-slate-400">Capacity</dt><dd>{spec.capacity_m3_per_h.toLocaleString()} m³/h</dd>
        <dt className="text-slate-400">Travel speed</dt><dd>{spec.travel_speed_kmh} km/h</dd>
        <dt className="text-slate-400">Setup / segment</dt><dd>{spec.setup_min} min</dd>
        <dt className="text-slate-400">Shift</dt><dd>{duration(spec.operating_time_min)}</dd>
        <dt className="text-slate-400">Busy so far</dt><dd>{duration(m.busy_min)} (travel {duration(m.travel_min)})</dd>
      </dl>
    );
  }
  return (
    <div className="absolute bottom-3 left-3 z-10 w-[min(22rem,calc(100%-1.5rem))] rounded-lg border border-slate-700 bg-slate-950/95 p-3 shadow-xl" role="dialog" aria-label={title}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <button onClick={onClose} aria-label="Close" className="rounded px-1.5 text-slate-400 hover:bg-slate-800">✕</button>
      </div>
      {body}
    </div>
  );
}
