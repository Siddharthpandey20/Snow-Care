import type { ClearanceAction, RuntimeStatus, Scenario, Selection, SessionView } from "./types";

type Feature = GeoJSON.Feature<GeoJSON.Geometry, Record<string, unknown>>;
type FC = GeoJSON.FeatureCollection<GeoJSON.Geometry, Record<string, unknown>>;

const fc = (features: Feature[]): FC => ({ type: "FeatureCollection", features });

export function segmentsGeoJSON(
  scenario: Scenario,
  status: Record<string, RuntimeStatus>,
  recommendedId: string | null,
): FC {
  return fc(
    scenario.segments.map((s) => ({
      type: "Feature",
      id: s.id,
      geometry: { type: "LineString", coordinates: s.geometry },
      properties: {
        id: s.id,
        name: s.name ?? s.id,
        road_class: s.road_class,
        status: status[s.id] ?? s.status,
        recommended: s.id === recommendedId,
      },
    })),
  );
}

export function nodesGeoJSON(scenario: Scenario, session: SessionView): FC {
  const unmet = new Map<string, number>();
  for (const a of session.access) {
    if (!a.accessible) unmet.set(a.origin_node, (unmet.get(a.origin_node) ?? 0) + 1);
  }
  const reqs = new Map<string, number>();
  for (const r of scenario.requirements) if (r.active) reqs.set(r.origin_node, (reqs.get(r.origin_node) ?? 0) + 1);
  return fc(
    scenario.nodes
      .filter((n) => n.kind !== "junction" && n.kind !== "endpoint")
      .map((n) => ({
        type: "Feature",
        id: n.id,
        geometry: { type: "Point", coordinates: [n.lon, n.lat] },
        properties: {
          id: n.id,
          name: n.name,
          kind: n.kind,
          unmet: unmet.get(n.id) ?? 0,
          requirements: reqs.get(n.id) ?? 0,
        },
      })),
  );
}

export function junctionsGeoJSON(scenario: Scenario): FC {
  return fc(
    scenario.nodes
      .filter((n) => n.kind === "junction" || n.kind === "endpoint")
      .map((n) => ({
        type: "Feature",
        id: n.id,
        geometry: { type: "Point", coordinates: [n.lon, n.lat] },
        properties: { id: n.id, name: n.name, kind: n.kind },
      })),
  );
}

export function machinesGeoJSON(scenario: Scenario, session: SessionView): FC {
  const nodes = new Map(scenario.nodes.map((n) => [n.id, n]));
  const offsets = [
    [0, 0],
    [0.0022, 0.0016],
    [-0.0022, 0.0016],
  ];
  return fc(
    session.machines.map((m, i) => {
      const n = nodes.get(m.node)!;
      const [dx, dy] = offsets[i % offsets.length];
      return {
        type: "Feature",
        id: m.machine_id,
        geometry: { type: "Point", coordinates: [n.lon + dx, n.lat + dy] },
        properties: { id: m.machine_id, busy: m.action_id !== null, available: m.available, label: m.machine_id },
      };
    }),
  );
}

export function routeGeoJSON(scenario: Scenario, action: ClearanceAction | null): FC {
  if (!action) return fc([]);
  const segs = new Map(scenario.segments.map((s) => [s.id, s]));
  return fc(
    action.route_segment_ids
      .map((id) => segs.get(id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s))
      .map((s) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: s.geometry },
        properties: { id: s.id },
      })),
  );
}

/** The selected patient route, with the bottleneck segment(s) flagged. */
export function patientRouteGeoJSON(scenario: Scenario, selection: Selection): FC {
  if (!selection || selection.type !== "route") return fc([]);
  const segs = new Map(scenario.segments.map((s) => [s.id, s]));
  const bottleneck = new Set(selection.bottleneck);
  return fc(
    selection.segments
      .map((id) => segs.get(id))
      .filter((s): s is NonNullable<typeof s> => Boolean(s))
      .map((s) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: s.geometry },
        properties: { id: s.id, bottleneck: bottleneck.has(s.id) },
      })),
  );
}

export function bounds(scenario: Scenario): [[number, number], [number, number]] {
  const lons = scenario.nodes.map((n) => n.lon);
  const lats = scenario.nodes.map((n) => n.lat);
  return [
    [Math.min(...lons), Math.min(...lats)],
    [Math.max(...lons), Math.max(...lats)],
  ];
}

export function segmentLength(s: Scenario["segments"][number]): number {
  if (s.length_m) return s.length_m;
  let total = 0;
  for (let i = 0; i < s.geometry.length - 1; i++) total += haversine(s.geometry[i], s.geometry[i + 1]);
  return total;
}

export function haversine(a: [number, number], b: [number, number]): number {
  const R = 6371008.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
