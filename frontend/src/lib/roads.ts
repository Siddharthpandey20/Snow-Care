import { haversine } from "./geo";
import type { RoadNode, Scenario } from "./types";

type Segment = Scenario["segments"][number];
type Point = [number, number]; // [lon, lat]

/** Named places a field worker would recognise: villages, health facilities and depots (not junction numbers). */
export function landmarks(scenario: Scenario): RoadNode[] {
  return scenario.nodes.filter((n) => n.kind !== "junction" && n.kind !== "endpoint" && n.name && !/^Junction\b/.test(n.name));
}

function midpoint(s: Segment): Point {
  const g = s.geometry;
  return g[Math.floor(g.length / 2)] ?? g[0];
}

/** A place's name as people say it: a facility's access point is named after the facility. */
export function placeName(n: RoadNode): string {
  return n.kind === "facility_access" ? n.name.replace(/\s+access$/i, "") : n.name;
}

/** The named place nearest to the middle of a road, and how far it is (metres). */
export function nearestPlace(s: Segment, places: RoadNode[]): { name: string; m: number } | null {
  if (!s.geometry?.length || places.length === 0) return null;
  const mid = midpoint(s);
  let best: { name: string; m: number } | null = null;
  for (const p of places) {
    const m = haversine(mid, [p.lon, p.lat]);
    if (!best || m < best.m) best = { name: placeName(p), m };
  }
  return best;
}

/** Distance (metres) from a point to the nearest vertex of a road line: good enough at 30 m vertex spacing. */
export function distanceToRoad(point: Point, s: Segment): number {
  let best = Infinity;
  for (const v of s.geometry ?? []) best = Math.min(best, haversine(point, v));
  return best;
}

/** Roads ordered by distance from a point (for "roads near me"; the position never leaves the phone). */
export function roadsNear(point: Point, scenario: Scenario, n = 5): { segment: Segment; m: number }[] {
  return scenario.segments
    .map((segment) => ({ segment, m: distanceToRoad(point, segment) }))
    .sort((a, b) => a.m - b.m || a.segment.id.localeCompare(b.segment.id))
    .slice(0, n);
}

export interface RoadChoice {
  id: string;
  name: string;
  /** Nearest named place, when the road's own name does not identify it (unnamed, or shared by several links). */
  near: string | null;
  group: string | null;
}

/**
 * How to list roads in a picker. A road whose name is missing or shared by several links is labelled with the
 * nearest named place, so "Unnamed tertiary road" becomes recognisable. On a large network the roads are grouped
 * by that place, so a crew finds its area first; a small network stays a flat list.
 */
export function roadChoices(scenario: Scenario, groupAbove = 30): RoadChoice[] {
  const places = landmarks(scenario);
  const count = new Map<string, number>();
  for (const s of scenario.segments) count.set(s.name ?? "", (count.get(s.name ?? "") ?? 0) + 1);
  const grouped = scenario.segments.length > groupAbove;
  const out = scenario.segments.map((s) => {
    const place = nearestPlace(s, places);
    const ambiguous = !s.name || /^Unnamed\b/i.test(s.name) || (count.get(s.name) ?? 0) > 1;
    return { id: s.id, name: s.name ?? "", near: ambiguous && place ? place.name : null, group: grouped && place ? place.name : null };
  });
  if (grouped) out.sort((a, b) => (a.group ?? "").localeCompare(b.group ?? "") || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return out;
}
