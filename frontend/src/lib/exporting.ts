import type { SessionView } from "./types";

/**
 * Exports of an operation's current state, built entirely from the session the server returned.
 * Nothing is added or inferred here: every value is copied from the session, and each file says it comes from a planning scenario.
 */

const DISCLAIMER =
  "SnowCare export from a planning scenario. Road conditions, machines and medical requirements are scenario inputs or assumptions unless an attribute's source says otherwise. Not an official record.";

export function roadStateGeoJSON(session: SessionView, generatedAt = new Date().toISOString()) {
  const sc = session.scenario;
  const conds = session.conditions ?? {};
  return {
    type: "FeatureCollection" as const,
    name: `snowcare-${session.scenario_id}-v${session.version}`,
    metadata: {
      generator: "SnowCare",
      disclaimer: DISCLAIMER,
      scenario_id: session.scenario_id,
      session_id: session.id || null,
      state_version: session.version,
      generated_at: generatedAt,
      geometry_status: sc.meta.provenance.geometry_status,
      road_data_source: sc.meta.provenance.road_data_source,
      licence: sc.meta.provenance.licence,
      retrieval_date: sc.meta.provenance.retrieval_date,
      medical_data: sc.meta.provenance.medical_data,
    },
    features: sc.segments.map((s) => {
      const c = conds[s.id];
      return {
        type: "Feature" as const,
        id: s.id,
        geometry: { type: "LineString" as const, coordinates: s.geometry },
        properties: {
          id: s.id,
          name: s.name ?? null,
          road_class: s.road_class,
          status: session.segment_status[s.id] ?? s.status,
          scenario_status: s.status,
          snow_depth_m: s.snow_depth_m,
          snow_density_kg_m3: s.snow_density_kg_m3 ?? null,
          width_m: s.width_m,
          length_m: s.length_m ?? null,
          geometry_status: s.geometry_status ?? null,
          attribute_sources: s.attribute_sources ?? {},
          field_reports: c?.observations ?? 0,
          needs_review: c?.needs_review ?? false,
          latest_report_age_min: c?.latest?.age_min ?? null,
          latest_report_condition: c?.latest?.condition ?? null,
          latest_report_hazards: c?.latest?.hazards ?? [], // free-text notes are left out of exports
        },
      };
    }),
  };
}

/** RFC 4180 field quoting, plus a guard against spreadsheet formula injection. */
export function csvField(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = Array.isArray(v) ? v.join(" ") : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCSV(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

export function accessCSV(session: SessionView): string {
  const sc = session.scenario;
  const fac = new Map(sc.facilities.map((f) => [f.id, f.name]));
  const node = new Map(sc.nodes.map((n) => [n.id, n.name]));
  return toCSV(
    ["requirement_id", "urgency", "origin", "assigned_facility", "journey_type", "deadline_min", "accessible", "initially_accessible",
      "access_time_min", "arrival_min", "meets_deadline", "restored_by_action", "route_segments",
      "cutoff_reason", "blocked_to_clear", "clearing_work_min", "unknown_to_check", "simulated"],
    session.access.map((a) => {
      const c = a.accessible ? undefined : session.cutoff?.[a.requirement_id];
      return [
        a.requirement_id, a.urgency, node.get(a.origin_node) ?? a.origin_node, fac.get(a.facility_id) ?? a.facility_id, a.journey_type,
        a.deadline_min, a.accessible, a.initially_accessible, a.access_time_min, a.arrival_min, a.meets_deadline, a.restored_by_action,
        a.route_segment_ids, c?.kind ?? null, c?.blocked ?? [], c?.work_min ?? null, c ? [...c.unknown, ...c.unknown_shortcut] : [], true,
      ];
    }),
  );
}

export function auditCSV(session: SessionView): string {
  return toCSV(
    ["seq", "type", "wall_clock", "sim_time_min", "state_version", "machine_id", "segment_id", "action_id", "actor", "actor_verified",
      "reason", "changes", "access_restored", "access_lost"],
    session.history.map((h) => [
      h.seq, h.type, h.at, h.sim_time_min, h.state_version ?? null, h.machine_id, h.segment_id, h.action_id, h.actor ?? null,
      h.actor_verified ?? false, h.reason, (h.changes ?? []).map((c) => `${c.field}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`).join("; "),
      h.restored ?? [], h.lost ?? [],
    ]),
  );
}

export function download(filename: string, text: string, mime: string) {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
