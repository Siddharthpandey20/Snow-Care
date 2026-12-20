import { declutter } from "../lib/declutter";
import maplibregl, { type GeoJSONSource, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n, type Key } from "../i18n";
import { COLORS } from "../lib/format";
import { bounds, patientRouteGeoJSON, routeGeoJSON, segmentsGeoJSON } from "../lib/geo";
import type { ClearanceAction, Selection, SessionView } from "../lib/types";

interface Props {
  session: SessionView;
  recommendation: ClearanceAction | null;
  selection: Selection;
  onSelect: (s: Selection) => void;
  compact?: boolean;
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
    { id: "bg", type: "background", paint: { "background-color": "#ecebe6" } },
    // A quiet, desaturated basemap so operational symbology carries the meaning.
    { id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": -1, "raster-contrast": -0.2, "raster-brightness-min": 0.2, "raster-opacity": 0.8 } },
  ],
};

const TAG_LIMIT = 40;
const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

type T = (k: Key, p?: Record<string, string | number>) => string;

function nodeMarker(t: T, kind: string, unmet: number, label: string, selected: boolean, hideLabel = false): HTMLElement {
  // Which names keep their place when the map is crowded: facilities, then villages with unmet needs.
  const priority = kind === "facility_access" ? 3 : unmet > 0 ? 2 : kind === "depot" ? 0 : 1;
  const el = document.createElement("button");
  el.type = "button";
  el.className = "sc-marker";
  const ring = selected ? "outline outline-2 outline-[#1d5c96] outline-offset-2" : "";
  if (kind === "facility_access") {
    el.innerHTML = `<span class="flex h-6 w-6 items-center justify-center rounded-[2px] border-2 border-white bg-[#0f766e] shadow-sm ${ring}"><svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.4 0h3.2v4.4H12v3.2H7.6V12H4.4V7.6H0V4.4h4.4z" fill="#fff"/></svg></span>`;
    el.setAttribute("aria-label", `+ ${label}, ${t("map.facility")}`);
  } else if (kind === "depot") {
    el.innerHTML = `<span class="flex h-5 w-5 items-center justify-center rounded-[3px] border-2 border-white bg-[#555c66] text-[9px] font-semibold text-white ${ring}">D</span>`;
    el.setAttribute("aria-label", `D ${label}, ${t("map.depot")}`);
  } else {
    const fill = unmet > 0 ? "bg-[#b42318] text-white" : "bg-white text-[#12171e]";
    el.innerHTML = `<span class="flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-[#12171e] px-1 text-[10px] font-semibold ${fill} ${ring}">${unmet > 0 ? unmet : ""}</span>`;
    // The accessible name starts with the visible text (count, then place name) so speech input matches what is seen.
    el.setAttribute("aria-label", unmet > 0 ? `${unmet} ${hideLabel ? "" : label}`.trim() + `, ${t("map.unmetNeeds", { n: unmet })}` : label);
  }
  el.title = label;
  if (!hideLabel) {
    const tag = document.createElement("span");
    tag.className = "sc-label";
    tag.dataset.priority = String(priority);
    tag.textContent = label;
    el.appendChild(document.createTextNode(" ")); // keeps "1 Valley village T" as words for assistive tech
    el.appendChild(tag);
  }
  return el;
}

function machineMarker(t: T, id: string, busy: boolean, available: boolean, selected: boolean): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.setAttribute("aria-label", `${t("common.machine")} ${id}`);
  el.className = "sc-marker";
  const tone = !available ? "bg-[#8e949b] text-white" : busy ? "bg-[#1d5c96] text-white" : "bg-[#12171e] text-white";
  el.innerHTML = `<span class="flex h-6 items-center gap-1 rounded-[2px] border-2 border-white px-1.5 text-[11px] font-semibold shadow-sm ${tone} ${
    selected ? "outline outline-2 outline-[#1d5c96] outline-offset-2" : ""
  }"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M3 17h13l3-6h-6V7H6v10"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/></svg>${id}</span>`;
  return el;
}

export default function MapView({ session, recommendation, selection, onSelect, compact = false }: Props) {
  const { t } = useI18n();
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
        padding: container.current.clientWidth < 640 ? { top: 30, bottom: 40, left: 20, right: 20 } : { top: 40, bottom: 30, left: 60, right: 40 },
      },
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");
    const relabel = () => { if (container.current) declutter(container.current); };
    map.on("moveend", relabel);
    map.on("resize", relabel);
    map.on("load", () => {
      map.addSource("segments", { type: "geojson", data: EMPTY });
      map.addSource("route", { type: "geojson", data: EMPTY });
      map.addSource("patient", { type: "geojson", data: EMPTY });
      const width = ["match", ["get", "road_class"], "NH", 6, "SH", 5.5, "MDR", 4.5, "ODR", 4, 3.5] as unknown as number;
      const casing = ["match", ["get", "road_class"], "NH", 10, "SH", 9.5, "MDR", 8.5, "ODR", 8, 7.5] as unknown as number;
      map.addLayer({ id: "seg-casing", type: "line", source: "segments", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#ffffff", "line-width": casing } });
      map.addLayer({ id: "seg-recommended", type: "line", source: "segments", filter: ["==", ["get", "recommended"], true],
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLORS.recommended, "line-width": 16, "line-opacity": 0.6 } });
      map.addLayer({ id: "patient-route", type: "line", source: "patient", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["case", ["get", "bottleneck"], COLORS.recommended, COLORS.patientRoute], "line-width": 13, "line-opacity": 0.45 } });
      map.addLayer({ id: "seg-open", type: "line", source: "segments", filter: ["==", ["get", "status"], "open"],
        layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": COLORS.open, "line-width": width } });
      map.addLayer({ id: "seg-cleared", type: "line", source: "segments", filter: ["==", ["get", "status"], "cleared"],
        layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": COLORS.cleared, "line-width": width } });
      map.addLayer({ id: "seg-restricted", type: "line", source: "segments", filter: ["==", ["get", "status"], "restricted"],
        layout: { "line-join": "round" }, paint: { "line-color": COLORS.restricted, "line-width": width, "line-dasharray": [2.4, 1] } });
      map.addLayer({ id: "seg-blocked", type: "line", source: "segments", filter: ["==", ["get", "status"], "blocked"],
        layout: { "line-join": "round" }, paint: { "line-color": COLORS.blocked, "line-width": width, "line-dasharray": [1.1, 0.8] } });
      map.addLayer({ id: "seg-progress", type: "line", source: "segments", filter: ["==", ["get", "status"], "in_progress"],
        layout: { "line-join": "round" }, paint: { "line-color": COLORS.in_progress, "line-width": width, "line-dasharray": [3, 1] } });
      map.addLayer({ id: "seg-unknown", type: "line", source: "segments", filter: ["==", ["get", "status"], "unknown"],
        layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": COLORS.unknown, "line-width": width, "line-dasharray": [0.1, 1.7] } });
      map.addLayer({ id: "route", type: "line", source: "route", layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": COLORS.route, "line-width": 2.5, "line-dasharray": [0.5, 1.5], "line-offset": 6 } });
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
      add(nodeMarker(t, n.kind, unmet.get(n.id) ?? 0, label || n.name, selected, !label), [n.lon, n.lat], { type: "node", id: n.id });
    }
    // Tags on roads that are not simply open, so operators can match the map to the panel.
    // On a large mapped network a tag on every blocked road buries the map, so only the roads that matter for
    // the decision are tagged there: the recommendation, roads being cleared, roads needing review and the
    // selected road or patient route. Every road stays clickable on the map and listed in the panels.
    const tagged = scenario.segments.filter((s) => !["open", "cleared"].includes(session.segment_status[s.id]) || review.has(s.id));
    const keyOnly = tagged.length > TAG_LIMIT;
    const keySet = new Set<string>([
      ...(recId ? [recId] : []),
      ...(selection?.type === "segment" ? [selection.id] : []),
      ...(selection?.type === "route" ? selection.bottleneck : []),
    ]);
    for (const s of scenario.segments) {
      const st = session.segment_status[s.id];
      const flagged = review.has(s.id);
      if ((st === "open" || st === "cleared") && !flagged) continue;
      if (keyOnly && !flagged && st !== "in_progress" && !keySet.has(s.id)) continue;
      const mid = s.geometry[Math.floor(s.geometry.length / 2)];
      const el = document.createElement("button");
      el.type = "button";
      const rec = s.id === recId;
      const tone =
        rec ? "bg-[#f06a1a] text-[#12171e] border-[#12171e]" :
        flagged ? "bg-[#fdf3e1] text-[#8a5300] border-[#d99a2b]" :
        st === "blocked" ? "bg-white text-[#b42318] border-[#b42318]" :
        st === "in_progress" ? "bg-white text-[#1d5c96] border-[#1d5c96]" :
        st === "restricted" ? "bg-white text-[#8a5300] border-[#a16207]" :
        st === "unknown" ? "bg-white text-[#6d28d9] border-[#6d28d9] border-dotted" :
        "bg-white text-[#15803d] border-[#15803d]";
      el.className = `sc-tag rounded-[2px] border px-1 py-px font-mono text-[10px] font-semibold leading-tight ${tone}`;
      const visible = s.id.replace(/^[A-Z]+-/, "") + (flagged ? " !" : st === "unknown" ? " ?" : st === "restricted" ? " ~" : "");
      el.textContent = visible;
      // The name contains the visible tag text, then what it means.
      el.setAttribute("aria-label", `${visible} ${t("map.segmentAria", { id: s.id })}, ` + (flagged ? t("map.needsReview") : t(`status.${st}`).toLowerCase()));
      add(el, mid as [number, number], { type: "segment", id: s.id });
    }
    const nodes = new Map(scenario.nodes.map((n) => [n.id, n]));
    session.machines.forEach((m, i) => {
      const n = nodes.get(m.node);
      if (!n) return;
      const off = [[0, -0.0035], [0.0035, -0.0035], [-0.0035, -0.0035]][i % 3];
      const selected = selection?.type === "machine" && selection.id === m.machine_id;
      add(machineMarker(t, m.machine_id, m.action_id !== null, m.available, selected), [n.lon + off[0], n.lat + off[1]],
        { type: "machine", id: m.machine_id });
    });
    const frame = requestAnimationFrame(() => { if (container.current) declutter(container.current); });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, scenario, session.access, session.machines, session.segment_status, selection, recId, review, t]);

  const lines: [string, string | undefined, Key, boolean?][] = [
    [COLORS.blocked, "3 2", "map.lBlocked"],
    [COLORS.in_progress, "7 2", "map.lProgress"],
    [COLORS.restricted, "6 3", "map.lRestricted"],
    [COLORS.cleared, undefined, "map.lCleared"],
    [COLORS.open, undefined, "map.lOpen"],
    [COLORS.unknown, "1 3", "map.lUnknown"],
    [COLORS.recommended, undefined, "map.lRecommended", true],
    [COLORS.route, "1 3", "map.lMachineRoute"],
    [COLORS.patientRoute, undefined, "map.lPatientRoute", true],
  ];
  const [legendOpen, setLegendOpen] = useState(() => typeof window === "undefined" || window.innerHeight >= 860);
  const legend = (
    <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1">
      {lines.map(([c, d, k, thick]) => <LegendLine key={k} color={c} dash={d} label={t(k)} thick={thick} />)}
      <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full border-2 border-ink bg-critical" />{t("map.lVillageUnmet")}</li>
      <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-3 rounded-full border-2 border-ink bg-white" />{t("map.lVillage")}</li>
      <li className="flex items-center gap-1.5"><span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-[2px] bg-[#0f766e]"><svg width="8" height="8" viewBox="0 0 12 12" aria-hidden><path d="M4.4 0h3.2v4.4H12v3.2H7.6V12H4.4V7.6H0V4.4h4.4z" fill="#fff" /></svg></span>{t("map.facility")}</li>
      <li className="flex items-center gap-1.5"><span className="inline-block h-3 w-4 rounded-[2px] bg-navy" />{t("map.lMachine")}</li>
      <li className="flex items-center gap-1.5"><span className="rounded-[2px] border border-[#d99a2b] bg-[#fdf3e1] px-1 font-mono text-[9px] font-semibold text-[#8a5300]">01 !</span>{t("map.lReview")}</li>
    </ul>
  );
  const tagCount = scenario.segments.filter((s) => !["open", "cleared"].includes(session.segment_status[s.id])).length;

  return (
    <div className="flex h-full w-full flex-col">
      <div className="relative min-h-0 flex-1">
        <div className="absolute inset-0">
          <div ref={container} className="h-full w-full" role="region" aria-label={t("map.region")} />
        </div>
        <label className="absolute right-2 top-2 flex items-center gap-2 rounded-[2px] border border-line bg-white/95 px-2 py-1 text-[11.5px]">
          <input type="checkbox" checked={basemap} onChange={(e) => setBasemap(e.target.checked)} className="accent-[#12171e]" />
          {t("map.basemap")}
        </label>
      </div>
      <div className="shrink-0 border-t border-line bg-surface px-3 py-1.5 text-[11px] text-ink">
        {compact ? (
          <details>
            <summary className="cursor-pointer font-semibold">{t("map.legend")}</summary>
            <div className="mt-1.5">{legend}</div>
          </details>
        ) : (
          // Open by default on a tall screen; on a short one the map needs the room, and the key is one click away.
          <details open={legendOpen} onToggle={(e) => setLegendOpen(e.currentTarget.open)} data-testid="map-legend">
            <summary className="eyebrow cursor-pointer">{t("map.legend")}</summary>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1">{legend}</div>
          </details>
        )}
        <p className="mt-1 text-[10.5px] text-muted">
          {scenario.meta.provenance.geometry_status === "mapped" ? t("map.disclaimerMapped") : t("map.disclaimer")}
          {tagCount > TAG_LIMIT && <> · {t("map.keyTagsOnly", { n: tagCount })}</>}
        </p>
      </div>
    </div>
  );
}

function LegendLine({ color, label, dash, thick }: { color: string; label: string; dash?: string; thick?: boolean }) {
  return (
    <li className="flex items-center gap-1.5">
      <svg width="22" height="8" aria-hidden className="shrink-0">
        <line x1="1" y1="4" x2="21" y2="4" stroke={color} strokeWidth={thick ? 6 : 3} strokeDasharray={dash}
          strokeLinecap={dash ? "butt" : "round"} opacity={thick ? 0.7 : 1} />
      </svg>
      {label}
    </li>
  );
}
