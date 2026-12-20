import { useState } from "react";
import {
  ageMinutesText,
  ageText,
  CATEGORY_LABEL,
  CONFIDENCE_STYLE,
  duration,
  journeyLabel,
  km,
  pct,
  simTime,
  SOURCE_LABEL,
  STATUS_LABEL,
  URGENCY_STYLE,
} from "../lib/format";
import { segmentLength } from "../lib/geo";
import type { AccessView, Selection, SessionView } from "../lib/types";

// ------------------------------------------------------------------ operational overview
export function OpsOverview({ session, pending, offline }: { session: SessionView; pending: number; offline: boolean }) {
  const st = Object.values(session.segment_status);
  const blocked = st.filter((s) => s === "blocked" || s === "in_progress").length;
  const passable = st.filter((s) => s === "open" || s === "cleared").length;
  const unknown = st.filter((s) => s === "unknown").length;
  const unmet = session.access.filter((a) => !a.accessible);
  const critical = unmet.filter((a) => a.urgency !== "moderate").length;
  const restored = session.access.filter((a) => a.accessible && !a.initially_accessible).length;
  const avail = session.machines.filter((m) => m.available);
  const idle = avail.filter((m) => !m.action_id).length;
  const ov = session.observation_overview;
  const clockVals = avail.map((m) => m.clock_min);
  const clock = clockVals.length ? Math.min(...clockVals) : 0;

  const scenarioItems = [
    { label: "Blocked", value: blocked, tone: blocked ? "text-red-300" : "text-slate-200" },
    { label: "Passable", value: passable, tone: "text-slate-200" },
    { label: "Unknown", value: unknown, tone: unknown ? "text-fuchsia-200" : "text-slate-200" },
    { label: "Machines avail.", value: `${avail.length}/${session.machines.length}`, sub: `${idle} idle`, tone: avail.length ? "text-slate-200" : "text-red-300" },
    { label: "Unreachable", value: unmet.length, sub: `needs · ${critical} critical/high`, tone: unmet.length ? "text-red-300" : "text-emerald-300" },
    { label: "Restored", value: restored, tone: "text-cyan-300" },
  ];
  const fieldItems = [
    { label: "Pending", title: "Reports saved on this device, not yet sent", value: pending, tone: pending ? "text-amber-200" : "text-slate-200", testid: "ops-pending" },
    { label: "Review", title: "Segments whose field reports conflict and need an operator decision", value: ov?.needs_review ?? 0, tone: ov?.needs_review ? "text-amber-300" : "text-slate-200" },
    { label: "Stale", title: "Segments whose latest report is older than the stale threshold", value: ov?.stale ?? 0, tone: ov?.stale ? "text-amber-200" : "text-slate-200" },
    { label: "Received", title: "Field reports stored for this operation", value: ov?.total ?? 0, tone: "text-slate-200" },
  ];
  const Tile = ({ i }: { i: { label: string; title?: string; value: number | string; sub?: string; tone: string; testid?: string } }) => (
    <div className="rounded-lg border border-slate-800 bg-slate-900/70 px-2 py-1 sm:px-2.5 sm:py-1.5" data-testid={i.testid} title={i.title ?? i.label}>
      <div className="truncate text-[10px] uppercase leading-tight tracking-wide text-slate-400">{i.label}</div>
      <div className={`font-mono text-lg font-bold leading-tight sm:text-xl ${i.tone}`}>{i.value}</div>
      {i.sub && <div className="text-[10px] text-slate-500">{i.sub}</div>}
    </div>
  );
  return (
    <div className="grid gap-2 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div>
        <div className="mb-1 flex items-baseline justify-between text-[10px] uppercase tracking-wide text-slate-500">
          <span>Current scenario state · simulated</span><span className="font-mono normal-case">{simTime(clock)}</span>
        </div>
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">{scenarioItems.map((i) => <Tile key={i.label} i={i} />)}</div>
      </div>
      <div>
        <div className="mb-1 flex items-baseline justify-between text-[10px] uppercase tracking-wide text-slate-500">
          <span>Field reports · real time</span>
          <span className="normal-case">{offline ? "offline · last synced " : "updated "}{session.latest_update ? ageText(session.latest_update) : "—"}</span>
        </div>
        <div className="grid grid-cols-4 gap-1.5">{fieldItems.map((i) => <Tile key={i.label} i={i} />)}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ machines
export function MachinesPanel({ session, onSelect, onAvailability, busy }: {
  session: SessionView;
  onSelect: (s: Selection) => void;
  onAvailability: (machineId: string, available: boolean, reason: string) => void;
  busy: boolean;
}) {
  const sc = session.scenario;
  const [editing, setEditing] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  return (
    <section aria-labelledby="mach-h">
      <h2 id="mach-h" className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">Machines</h2>
      <ul className="space-y-2">
        {session.machines.map((m) => {
          const spec = sc.machines.find((s) => s.id === m.machine_id)!;
          const node = sc.nodes.find((n) => n.id === m.node);
          const share = Math.min(1, m.clock_min / spec.operating_time_min);
          return (
            <li key={m.machine_id} className="rounded-lg border border-slate-800 bg-slate-900/60 p-3 text-sm">
              <button onClick={() => onSelect({ type: "machine", id: m.machine_id })} className="w-full text-left">
                <div className="flex items-center justify-between">
                  <span><b className="text-amber-300">{m.machine_id}</b> <span className="text-slate-400">{spec.name}</span></span>
                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${!m.available ? "bg-red-500/20 text-red-200" : m.action_id ? "bg-amber-500/20 text-amber-200" : "bg-emerald-500/15 text-emerald-300"}`}>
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
              {editing === m.machine_id ? (
                <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); onAvailability(m.machine_id, !m.available, reason); setEditing(null); setReason(""); }}>
                  <label className="flex-1 text-xs text-slate-300">
                    Reason
                    <input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={500}
                      placeholder={m.available ? "e.g. hydraulic failure" : "e.g. repaired, crew back"}
                      className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm" />
                  </label>
                  <button disabled={busy} className="rounded bg-sky-500 px-2 py-1 text-xs font-semibold text-sky-950 disabled:opacity-50">Confirm</button>
                  <button type="button" onClick={() => setEditing(null)} className="px-1 text-xs text-slate-400">Cancel</button>
                  {m.available && m.action_id && <p className="w-full text-[11px] text-amber-200">Its current job {m.action_id} will be aborted and the road returns to blocked.</p>}
                </form>
              ) : (
                <button disabled={busy} onClick={() => { setEditing(m.machine_id); setReason(""); }}
                  className="mt-2 rounded border border-slate-700 px-2 py-0.5 text-[11px] text-slate-300 hover:bg-slate-800 disabled:opacity-50">
                  {m.available ? "Report breakdown…" : "Return to service…"}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

// ------------------------------------------------------------------ patient access
export function routeSelection(session: SessionView, a: AccessView): Selection {
  const fac = session.scenario.facilities.find((f) => f.id === a.facility_id);
  const action = session.actions.find((x) => x.id === a.restored_by_action);
  return {
    type: "route",
    requirementId: a.requirement_id,
    segments: a.route_segment_ids,
    origin: a.origin_node,
    facility: fac?.node_id ?? "",
    bottleneck: action ? [action.segment_id] : [],
  };
}

export function AccessTable({ session, onSelect }: { session: SessionView; onSelect: (s: Selection) => void }) {
  const sc = session.scenario;
  const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
  const facName = (id: string) => sc.facilities.find((f) => f.id === id)?.name ?? id;
  const rows = [...session.access].sort((a, b) => Number(a.accessible) - Number(b.accessible) || a.deadline_min - b.deadline_min);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[680px] text-sm">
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
                  : (
                    <span className="inline-flex flex-wrap items-center gap-1">
                      {a.initially_accessible ? <span className="text-slate-400">Accessible from start</span>
                        : <span className={a.meets_deadline ? "text-emerald-300" : "text-amber-300"}>
                            Restored {simTime(a.access_time_min)} · arrive {simTime(a.arrival_min)} {a.meets_deadline ? "✓" : "✗ late"}
                          </span>}
                      <button onClick={() => onSelect(routeSelection(session, a))} className="rounded border border-emerald-500/40 px-1 text-[10px] text-emerald-300 hover:bg-emerald-500/10">
                        Show route
                      </button>
                    </span>
                  )}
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

// ------------------------------------------------------------------ history
export function HistoryList({ session }: { session: SessionView }) {
  const items = [...session.history].reverse();
  const tone: Record<string, string> = {
    approved: "text-emerald-300", overridden: "text-sky-300", rejected: "text-red-300", completed: "text-cyan-300", session_created: "text-slate-400",
    condition_resolved: "text-fuchsia-200", machine_unavailable: "text-red-300", machine_available: "text-emerald-300",
  };
  return (
    <ol className="space-y-1.5 text-sm">
      {items.map((h) => (
        <li key={h.seq} className="rounded border border-slate-800 bg-slate-900/50 px-3 py-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`font-semibold uppercase ${tone[h.type] ?? "text-slate-300"}`}>{h.type.replace(/_/g, " ")}</span>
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

// ------------------------------------------------------------------ inspector
export function ConfidenceBadge({ confidence, category }: { confidence: string; category: string }) {
  return (
    <span className={`rounded px-1.5 py-px text-[10px] font-semibold ${CONFIDENCE_STYLE[confidence] ?? ""}`} title="Rule-based confidence category, not a probability">
      {CATEGORY_LABEL[category] ?? category} · {confidence}
    </span>
  );
}

interface InspectProps {
  session: SessionView;
  selection: Selection;
  onClose: () => void;
  onReport: (segmentId: string) => void;
  onResolve: (segmentId: string, b: { status: "open" | "blocked" | "unknown"; reason: string; snow_depth_m?: number; observation_ids: string[] }) => void;
  readOnly: boolean;
  busy: boolean;
}

export function InspectCard({ session, selection, onClose, onReport, onResolve, readOnly, busy }: InspectProps) {
  const [resolving, setResolving] = useState(false);
  const [status, setStatus] = useState<"open" | "blocked" | "unknown">("open");
  const [depth, setDepth] = useState("");
  const [reason, setReason] = useState("");
  if (!selection) return null;
  const sc = session.scenario;
  let title = "";
  let body: React.ReactNode = null;
  if (selection.type === "segment") {
    const s = sc.segments.find((x) => x.id === selection.id);
    if (!s) return null;
    const L = segmentLength(s);
    const st = session.segment_status[s.id];
    const cond = session.conditions?.[s.id];
    const src = (k: "road_class" | "width_m" | "snow_depth_m" | "status" | "length_m") => SOURCE_LABEL[s.attribute_sources?.[k] ?? "synthetic"];
    const openIds = [...new Set([...(cond?.conflicting ?? []).map((o) => o.id), ...(cond?.latest ? [cond.latest.id] : [])])];
    title = `${s.id} · ${s.name ?? ""}`;
    body = (
      <div className="space-y-2">
        <dl className="grid grid-cols-[auto_1fr_auto] gap-x-2 gap-y-0.5 text-xs">
          <dt className="text-slate-400">Status</dt><dd>{STATUS_LABEL[st]}</dd><dd className="text-[10px] text-slate-500">{src("status")}</dd>
          <dt className="text-slate-400">Road class</dt><dd>{s.road_class}</dd><dd className="text-[10px] text-slate-500">{src("road_class")}</dd>
          <dt className="text-slate-400">Clearance width</dt><dd>{s.width_m} m</dd><dd className="text-[10px] text-slate-500">{src("width_m")}</dd>
          <dt className="text-slate-400">Snow depth</dt><dd>{s.snow_depth_m ?? 0} m</dd><dd className="text-[10px] text-slate-500">{src("snow_depth_m")}</dd>
          <dt className="text-slate-400">Length</dt><dd>{km(L)}</dd><dd className="text-[10px] text-slate-500">{s.length_m ? src("length_m") : "from line (synthetic)"}</dd>
          <dt className="text-slate-400">Volume</dt><dd>{s.snow_depth_m ? `${Math.round(L * s.width_m * s.snow_depth_m).toLocaleString()} m³` : "—"}</dd><dd />
          <dt className="text-slate-400">Geometry</dt><dd className="col-span-2">
            <span className={`rounded px-1 text-[10px] font-semibold ${s.geometry_status === "verified" ? "bg-emerald-500/15 text-emerald-300" : s.geometry_status === "reconstructed" ? "bg-sky-500/15 text-sky-200" : "bg-slate-700 text-slate-200"}`}>
              {SOURCE_LABEL[s.geometry_status ?? "synthetic"]}
            </span> <span className="text-[10px] text-slate-500">{s.geometry_status === "reconstructed" ? "documented road, hand-drawn line" : s.geometry_status === "verified" ? "traced from dataset" : "invented for the scenario"}</span>
          </dd>
        </dl>
        {cond && (
          <div className="rounded border border-slate-800 bg-slate-900/70 p-2 text-xs" data-testid="segment-condition">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-400">Field condition</span>
              <ConfidenceBadge confidence={cond.confidence} category={cond.category} />
              {cond.needs_review && <span className="rounded bg-amber-400 px-1 text-[10px] font-bold text-amber-950">NEEDS REVIEW</span>}
            </div>
            <p className="mt-1 text-slate-300">{cond.explanation}</p>
            {cond.latest && (
              <p className="mt-1 text-slate-400">
                Latest: <b className="capitalize text-slate-200">{cond.latest.condition.replace("_", " ")}</b>
                {cond.latest.snow_depth_range && ` · ${cond.latest.snow_depth_range} cm`} · machine passes: {cond.latest.machine_passable} · {ageMinutesText(cond.latest.age_min)}
                ({cond.latest.freshness}) · {cond.latest.reporter_id}
              </p>
            )}
            {cond.conflicting.length > 0 && (
              <ul className="mt-1 space-y-0.5">
                {cond.conflicting.map((o) => (
                  <li key={o.id} className="text-amber-200">• {o.reporter_id}: <span className="capitalize">{o.condition.replace("_", " ")}</span>, {ageMinutesText(o.age_min)}</li>
                ))}
              </ul>
            )}
            {cond.resolved && <p className="mt-1 text-fuchsia-200">Operator set {cond.resolved.status}: “{cond.resolved.reason}” ({ageText(cond.resolved.resolved_at)})</p>}
            <p className="mt-1 text-[10px] text-slate-500">{cond.observations} report(s) on record. Reports are evidence; only an operator decision changes the plan.</p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button onClick={() => onReport(s.id)} className="rounded border border-sky-500/50 px-2 py-1 text-xs text-sky-200 hover:bg-sky-500/10">Report condition</button>
          {!readOnly && st !== "in_progress" && (
            <button onClick={() => { setResolving(!resolving); setStatus(cond?.latest?.implied === "blocked" ? "blocked" : st === "unknown" ? "open" : "open"); }}
              className="rounded border border-fuchsia-400/50 px-2 py-1 text-xs text-fuchsia-200 hover:bg-fuchsia-500/10">Set condition (operator)…</button>
          )}
        </div>
        {resolving && !readOnly && (
          <form className="space-y-1.5 rounded border border-slate-700 p-2 text-xs" onSubmit={(e) => {
            e.preventDefault();
            onResolve(s.id, { status, reason, snow_depth_m: depth ? Number(depth) : undefined, observation_ids: openIds });
            setResolving(false); setReason(""); setDepth("");
          }}>
            <div className="flex gap-2">
              {(["open", "blocked", "unknown"] as const).map((v) => (
                <label key={v} className="flex items-center gap-1 capitalize">
                  <input type="radio" name="resolve-status" checked={status === v} onChange={() => setStatus(v)} className="accent-fuchsia-400" /> {v}
                </label>
              ))}
            </div>
            {status === "blocked" && (
              <label className="block text-slate-300">Snow depth (m){s.snow_depth_m == null && " — required"}
                <input type="number" min={0} max={15} step={0.05} value={depth} onChange={(e) => setDepth(e.target.value)} required={s.snow_depth_m == null}
                  placeholder={s.snow_depth_m != null ? String(s.snow_depth_m) : "e.g. 0.6"} className="mt-0.5 w-28 rounded border border-slate-700 bg-slate-950 px-2 py-1" />
              </label>
            )}
            <label className="block text-slate-300">Reason (audit trail)
              <input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} maxLength={500} placeholder="e.g. crew lead confirmed by radio"
                className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1" />
            </label>
            {openIds.length > 0 && <p className="text-[10px] text-slate-500">Records that {openIds.length} field report(s) were considered.</p>}
            <button disabled={busy} className="rounded bg-fuchsia-400 px-2 py-1 font-semibold text-fuchsia-950 disabled:opacity-50">Confirm condition</button>
          </form>
        )}
      </div>
    );
  } else if (selection.type === "route") {
    const nodeName = (id: string) => sc.nodes.find((n) => n.id === id)?.name ?? id;
    title = `Route for ${selection.requirementId}`;
    body = (
      <div className="space-y-1 text-xs">
        <div><span className="text-slate-400">From</span> {nodeName(selection.origin)} <span className="text-slate-400">to</span> {nodeName(selection.facility)}</div>
        <div className="font-mono text-slate-300">{selection.segments.join(" → ") || "—"}</div>
        {selection.bottleneck.length > 0 && <div><span className="text-slate-400">Bottleneck (clearance that opens it):</span> <b className="text-yellow-300">{selection.bottleneck.join(", ")}</b></div>}
        <p className="text-[10px] text-slate-500">Green line on the map. Simulated estimate under the current assumptions.</p>
      </div>
    );
  } else if (selection.type === "node") {
    const n = sc.nodes.find((x) => x.id === selection.id);
    if (!n) return null;
    title = n.name;
    const reqs = session.access.filter((a) => a.origin_node === n.id);
    const fac = sc.facilities.find((f) => f.node_id === n.id);
    body = (
      <div className="space-y-1 text-xs">
        <div className="capitalize text-slate-400">{n.kind.replace("_", " ")} · {n.lat.toFixed(4)}, {n.lon.toFixed(4)} (approximate)</div>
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
        <dt className="text-slate-400">Capacity</dt><dd>{spec.capacity_m3_per_h.toLocaleString()} m³/h <i className="text-slate-500">(scenario)</i></dd>
        <dt className="text-slate-400">Travel speed</dt><dd>{spec.travel_speed_kmh} km/h</dd>
        <dt className="text-slate-400">Setup / segment</dt><dd>{spec.setup_min} min</dd>
        <dt className="text-slate-400">Shift</dt><dd>{duration(spec.operating_time_min)}</dd>
        <dt className="text-slate-400">Busy so far</dt><dd>{duration(m.busy_min)} (travel {duration(m.travel_min)})</dd>
      </dl>
    );
  }
  return (
    <div className="absolute bottom-3 left-3 z-10 max-h-[calc(100%-1.5rem)] w-[min(24rem,calc(100%-1.5rem))] overflow-y-auto rounded-lg border border-slate-700 bg-slate-950/95 p-3 shadow-xl" role="dialog" aria-label={title}>
      <div className="mb-2 flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <button onClick={onClose} aria-label="Close" className="rounded px-1.5 text-slate-400 hover:bg-slate-800">✕</button>
      </div>
      {body}
    </div>
  );
}
