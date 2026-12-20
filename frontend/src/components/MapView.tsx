import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { COLORS } from "../lib/format";
import { bounds, patientRouteGeoJSON, routeGeoJSON, segmentsGeoJSON } from "../lib/geo";
import type { ClearanceAction, Selection, SessionView } from "../lib/types";

interface Props {
  session: SessionView;
  recommendation: ClearanceAction | null;
  selection: Selection;
  onSelect: (s: Selection) => void;
}

const BASE_STYLE: StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
    },
  },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#0b1220" } },
    {
      id: "osm",
      type: "raster",
      source: "osm",
      paint: { "raster-saturation": -0.85, "raster-brightness-max": 0.55, "raster-contrast": 0.1, "raster-opacity": 0.9 },
    },
  ],
};

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

function nodeMarker(kind: string, unmet: number, label: string, selected: boolean, hideLabel = false): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", label);
  el.className = "sc-marker";
  const ring = selected ? "outline outline-2 outline-yellow-300 outline-offset-2" : "";
  if (kind === "facility_access") {
    el.innerHTML = `<span class="flex h-6 w-6 items-center justify-center rounded-md bg-emerald-400 text-[15px] font-black leading-none text-emerald-950 shadow ${ring}">+</span>`;
  } else if (kind === "depot") {
    el.innerHTML = `<span class="flex h-5 w-5 items-center justify-center rounded-sm border-2 border-slate-300 bg-slate-700 text-[9px] font-bold text-slate-100 ${ring}">D</span>`;
  } else {
    const fill = unmet > 0 ? "bg-red-500 text-white" : "bg-slate-100 text-slate-900";
    el.innerHTML = `<span class="flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-slate-900 px-1 text-[10px] font-bold ${fill} ${ring}">${unmet > 0 ? unmet : ""}</span>`;
  }
  el.title = label;
  // The accessible name starts with the visible text (count, then place name) so speech input matches what is seen.
  if (kind !== "facility_access" && kind !== "depot" && unmet > 0) {
    el.setAttribute("aria-label", `${unmet} ${hideLabel ? "" : label}`.trim() + `, ${unmet} unmet medical need${unmet === 1 ? "" : "s"}`);
  } else if (kind === "facility_access") {
    el.setAttribute("aria-label", `+ ${label}, medical facility`);
  } else if (kind === "depot") {
    el.setAttribute("aria-label", `D ${label}, machine depot`);
  }
  if (!hideLabel) {
    const tag = document.createElement("span");
    tag.className = "sc-label";
    tag.textContent = label;
    el.appendChild(document.createTextNode(" ")); // keeps "1 Valley village T" as words for assistive tech
    el.appendChild(tag);
  }
  return el;
}

function machineMarker(id: string, busy: boolean, available: boolean, selected: boolean): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", `Machine ${id}`);
  el.className = "sc-marker";
  const tone = !available ? "bg-slate-500" : busy ? "bg-amber-400" : "bg-amber-300";
  el.innerHTML = `<span class="flex h-7 items-center gap-1 rounded-md border-2 border-slate-950 px-1.5 text-[11px] font-bold text-slate-950 shadow-lg ${tone} ${
    selected ? "outline outline-2 outline-yellow-200 outline-offset-2" : ""
  }"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M3 17h13l3-6h-6V7H6v10"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/></svg>${id}</span>`;
  return el;
}

export default function MapView({ session, recommendation, selection, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const [ready, setReady] = useState(false);
  const [basemap, setBasemap] = useState(true);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const scenario = session.scenario;
  const recId = recommendation?.segment_id ?? null;
  const review = useMemo(
    () => new Set(Object.values(session.conditions ?? {}).filter((c) => c.needs_review).map((c) => c.segment_id)),
    [session.conditions],
  );
  const segData = useMemo(() => segmentsGeoJSON(scenario, session.segment_status, recId), [scenario, session.segment_status, recId]);
  const routeData = useMemo(() => routeGeoJSON(scenario, recommendation), [scenario, recommendation]);
  const patientData = useMemo(() => patientRouteGeoJSON(scenario, selection), [scenario, selection]);
  const routeEnds = selection?.type === "route" ? new Set([selection.origin, selection.facility]) : new Set<string>();

  // ---- create map once
  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: BASE_STYLE,
      bounds: bounds(scenario),
      fitBoundsOptions: {
        padding: container.current.clientWidth < 640 ? { top: 30, bottom: 40, left: 20, right: 20 } : { top: 40, bottom: 40, left: 50, right: 190 },
      },
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    map.on("load", () => {
      map.addSource("segments", { type: "geojson", data: EMPTY });
      map.addSource("route", { type: "geojson", data: EMPTY });
      map.addSource("patient", { type: "geojson", data: EMPTY });
      map.addLayer({ id: "seg-casing", type: "line", source: "segments", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#020617", "line-width": ["match", ["get", "road_class"], "SH", 9, "NH", 10, "MDR", 8, 7] } });
      map.addLayer({ id: "seg-recommended", type: "line", source: "segments", filter: ["==", ["get", "recommended"], true],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLORS.recommended, "line-width": 16, "line-opacity": 0.45, "line-blur": 2 } });
      map.addLayer({ id: "patient-route", type: "line", source: "patient", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["case", ["get", "bottleneck"], COLORS.recommended, COLORS.patientRoute], "line-width": 14, "line-opacity": 0.55 } });
      const width = ["match", ["get", "road_class"], "NH", 6, "SH", 5.5, "MDR", 4.5, "ODR", 4, 3.5] as unknown as number;
      map.addLayer({ id: "seg-open", type: "line", source: "segments", filter: ["==", ["get", "status"], "open"],
        layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": COLORS.open, "line-width": width } });
      map.addLayer({ id: "seg-cleared", type: "line", source: "segments", filter: ["==", ["get", "status"], "cleared"],
        layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": COLORS.cleared, "line-width": width } });
      map.addLayer({ id: "seg-blocked", type: "line", source: "segments", filter: ["==", ["get", "status"], "blocked"],
        layout: { "line-join": "round" }, paint: { "line-color": COLORS.blocked, "line-width": width, "line-dasharray": [1.2, 0.9] } });
      map.addLayer({ id: "seg-progress", type: "line", source: "segments", filter: ["==", ["get", "status"], "in_progress"],
        layout: { "line-join": "round" }, paint: { "line-color": COLORS.in_progress, "line-width": width, "line-dasharray": [3, 1] } });
      map.addLayer({ id: "seg-unknown", type: "line", source: "segments", filter: ["==", ["get", "status"], "unknown"],
        layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": COLORS.unknown, "line-width": width, "line-dasharray": [0.1, 1.6] } });
      map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLORS.route, "line-width": 3, "line-dasharray": [0.4, 1.6], "line-offset": 6 } });
      map.addLayer({ id: "seg-hit", type: "line", source: "segments", paint: { "line-color": "#000", "line-width": 18, "line-opacity": 0 } });
      map.on("click", "seg-hit", (e) => {
        const id = e.features?.[0]?.properties?.id as string | undefined;
        if (id) onSelectRef.current({ type: "segment", id });
      });
      map.on("mouseenter", "seg-hit", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "seg-hit", () => (map.getCanvas().style.cursor = ""));
      setReady(true);
    });
    mapRef.current = map;
    // MapLibre only tracks window resizes; the panel layout can change without one.
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(container.current);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      setReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scenario.id]);

  // ---- data updates
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    (map.getSource("segments") as GeoJSONSource).setData(segData);
    (map.getSource("route") as GeoJSONSource).setData(routeData);
    (map.getSource("patient") as GeoJSONSource).setData(patientData);
  }, [ready, segData, routeData, patientData]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.setLayoutProperty("osm", "visibility", basemap ? "visible" : "none");
  }, [ready, basemap]);

  // ---- HTML markers (villages, facilities, depots, machines, segment tags)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    markers.current.forEach((m) => m.remove());
    markers.current = [];
    const unmet = new Map<string, number>();
    for (const a of session.access) if (!a.accessible) unmet.set(a.origin_node, (unmet.get(a.origin_node) ?? 0) + 1);
    const add = (el: HTMLElement, lngLat: [number, number], sel: Selection, anchor: maplibregl.PositionAnchor = "center") => {
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onSelectRef.current(sel);
      });
      const label = el.getAttribute("aria-label");
      const marker = new maplibregl.Marker({ element: el, anchor }).setLngLat(lngLat).addTo(map);
      // MapLibre replaces aria-label with a generic "Map marker"; restore the meaningful name.
      if (label) marker.getElement().setAttribute("aria-label", label);
      markers.current.push(marker);
    };
    const facilityAt = new Map(scenario.facilities.map((f) => [f.node_id, f.name]));
    for (const n of scenario.nodes) {
      if (n.kind === "junction" || n.kind === "endpoint") continue;
      const selected = (selection?.type === "node" && selection.id === n.id) || routeEnds.has(n.id);
      const label = facilityAt.get(n.id) ?? (n.kind === "depot" ? "" : n.name.replace(" (illustrative placement)", "*"));
      add(nodeMarker(n.kind, unmet.get(n.id) ?? 0, label || n.name, selected, !label), [n.lon, n.lat], { type: "node", id: n.id });
    }
    // Tags on blocked / in-progress segments, so operators can match the map to the panel.
    for (const s of scenario.segments) {
      const st = session.segment_status[s.id];
      const flagged = review.has(s.id);
      if ((st === "open" || st === "cleared") && !flagged) continue;
      const mid = s.geometry[Math.floor(s.geometry.length / 2)];
      const el = document.createElement("button");
      el.type = "button";
      const rec = s.id === recId;
      const tone =
        rec ? "bg-yellow-300 text-slate-950 border-yellow-100" :
        st === "blocked" ? "bg-slate-950/90 text-red-300 border-red-500/60" :
        flagged ? "bg-amber-400 text-amber-950 border-amber-100" :
        st === "in_progress" ? "bg-slate-950/90 text-amber-300 border-amber-500/60" :
        st === "unknown" ? "bg-slate-950/90 text-slate-100 border-slate-300 border-dotted" :
        "bg-slate-950/90 text-cyan-300 border-cyan-500/50";
      el.className = `rounded border px-1 py-px font-mono text-[10px] font-semibold leading-tight ${tone}`;
      const visible = s.id.replace("KUP-", "") + (flagged ? " !" : st === "unknown" ? " ?" : "");
      el.textContent = visible;
      // Name contains the visible tag text, then what it means.
      el.setAttribute("aria-label", `${visible} segment ${s.id}` + (flagged ? ", field reports need review" : st === "unknown" ? ", condition unknown" : `, ${st.replace("_", " ")}`));
      add(el, mid as [number, number], { type: "segment", id: s.id });
    }
    const nodes = new Map(scenario.nodes.map((n) => [n.id, n]));
    session.machines.forEach((m, i) => {
      const n = nodes.get(m.node);
      if (!n) return;
      const off = [[0, -0.0035], [0.0035, -0.0035], [-0.0035, -0.0035]][i % 3];
      const selected = selection?.type === "machine" && selection.id === m.machine_id;
      add(machineMarker(m.machine_id, m.action_id !== null, m.available, selected), [n.lon + off[0], n.lat + off[1]],
        { type: "machine", id: m.machine_id });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, scenario, session.access, session.machines, session.segment_status, selection, recId, review]);

  return (
    <div className="relative h-full w-full">
      <div className="absolute inset-0">
        <div ref={container} className="h-full w-full" role="region" aria-label="Operational road map" />
      </div>
      <div className="pointer-events-none absolute right-2 top-2 flex flex-col items-end gap-2">
        <details open={typeof window === "undefined" || window.innerWidth >= 640}
          className="pointer-events-auto rounded-md border border-slate-700 bg-slate-950/90 px-3 py-2 text-[11px] text-slate-300 shadow-lg">
          <summary className="mb-1 cursor-pointer font-semibold uppercase tracking-wide text-slate-400">Legend</summary>
          <LegendLine color={COLORS.blocked} dash label="Blocked (snow)" />
          <LegendLine color={COLORS.in_progress} dash label="Being cleared" />
          <LegendLine color={COLORS.cleared} label="Cleared" />
          <LegendLine color={COLORS.open} label="Open" />
          <LegendLine color={COLORS.recommended} label="Recommended next" thick />
          <LegendLine color={COLORS.route} dash label="Machine route" />
          <LegendLine color={COLORS.unknown} dash label="Condition unknown (?)" />
          <LegendLine color={COLORS.patientRoute} label="Patient route (selected)" thick />
          <div className="mt-1 flex items-center gap-2"><span className="rounded bg-amber-400 px-1 font-mono text-[9px] font-bold text-amber-950">01 !</span> Field reports need review</div>
          <div className="mt-1 flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-full bg-red-500 ring-2 ring-slate-900" /> Village with unmet need</div>
          <div className="flex items-center gap-2"><span className="inline-block h-3 w-3 rounded-full bg-slate-100 ring-2 ring-slate-900" /> Village</div>
          <div className="flex items-center gap-2"><span className="inline-flex h-3 w-3 items-center justify-center rounded-sm bg-emerald-400 text-[9px] font-black text-emerald-950">+</span> Medical facility</div>
          <div className="flex items-center gap-2"><span className="inline-block h-3 w-4 rounded-sm bg-amber-300" /> Machine</div>
        </details>
        <label className="pointer-events-auto flex items-center gap-2 rounded-md border border-slate-700 bg-slate-950/90 px-2 py-1 text-[11px] text-slate-300">
          <input type="checkbox" checked={basemap} onChange={(e) => setBasemap(e.target.checked)} className="accent-sky-400" />
          OSM basemap
        </label>
      </div>
      <div className="pointer-events-none absolute bottom-7 right-2 rounded bg-slate-950/85 px-2 py-1 text-[10px] text-slate-400">
        Road lines reconstructed or synthetic · not surveyed · *illustrative placement
      </div>
    </div>
  );
}

function LegendLine({ color, label, dash, thick }: { color: string; label: string; dash?: boolean; thick?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <svg width="26" height="8" aria-hidden>
        <line x1="1" y1="4" x2="25" y2="4" stroke={color} strokeWidth={thick ? 6 : 3} strokeDasharray={dash ? "4 3" : undefined}
          strokeLinecap="round" opacity={thick ? 0.7 : 1} />
      </svg>
      {label}
    </div>
  );
}
