#!/usr/bin/env python3
"""Convert a verified road extract (PMGSY GeoSadak or OpenStreetMap GeoJSON) into a SnowCare network.

The bundled scenarios use schematic geometry because verified data could not be
retrieved from the build environment (docs/DATA.md). Run this on a real extract to
produce a validated network, then attach villages, facilities, machines and
synthetic requirements to it.

Usage:
  python scripts/ingest_roads.py roads.geojson --out network.json \
      [--bbox 74.10,34.45,74.35,34.65] [--class-field RoadCategory] [--snap-m 15] \
      [--source "PMGSY GeoSadak, J&K, retrieved 2026-12-20"] [--report data-report.md]

What it does
  * rejects projected coordinates (anything outside WGS84 lon/lat) with advice to reproject
  * explodes MultiLineStrings, drops empty / zero-length / sub-metre parts
  * snaps line endpoints within --snap-m metres into shared junction nodes
  * maps road-class attributes to NH/SH/MDR/ODR/VR (unknown -> VR, counted in the report)
  * flags exact and near-duplicate segments and disconnected components
  * writes every transformation into the network's provenance
All segments start as "open"; mark blockages per scenario.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from collections import Counter
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend" / "src"))

from snowcare.domain.geo import haversine_m, line_length_m  # noqa: E402

CLASS_PATTERNS = [
    ("NH", ("nh", "national", "trunk", "motorway")),
    ("SH", ("sh", "state", "primary")),
    ("MDR", ("mdr", "major district", "secondary")),
    ("ODR", ("odr", "other district", "tertiary")),
    ("VR", ("vr", "village", "rural", "unclassified", "residential", "track", "pmgsy", "link route", "through route")),
]
CLASS_FIELDS = ("road_class", "RoadCategory", "road_category", "RoadType", "road_type", "highway", "ROAD_CAT", "category")
NAME_FIELDS = ("name", "RoadName", "road_name", "ROAD_NAME", "Name")
DEFAULT_WIDTH = {"NH": 7.0, "SH": 6.0, "MDR": 4.5, "ODR": 4.0, "VR": 3.5}


class IngestError(ValueError):
    pass


def map_class(value) -> str | None:
    if value is None:
        return None
    v = str(value).strip().lower()
    for cls, keys in CLASS_PATTERNS:
        if v == cls.lower() or any(k in v for k in keys):
            return cls
    return None


def _lines(geom: dict) -> list[list[list[float]]]:
    if not geom:
        return []
    if geom["type"] == "LineString":
        return [geom["coordinates"]]
    if geom["type"] == "MultiLineString":
        return list(geom["coordinates"])
    return []


def _in_bbox(coords, bbox) -> bool:
    if bbox is None:
        return True
    w, s, e, n = bbox
    return any(w <= x <= e and s <= y <= n for x, y, *_ in coords)


def ingest(fc: dict, *, bbox=None, class_field: str | None = None, snap_m: float = 15.0, source: str = "unspecified") -> tuple[dict, dict]:
    if fc.get("type") != "FeatureCollection":
        raise IngestError("input must be a GeoJSON FeatureCollection")
    crs = (fc.get("crs") or {}).get("properties", {}).get("name", "")
    if crs and not any(t in crs for t in ("4326", "CRS84")):
        raise IngestError(f"input CRS is {crs}; reproject to EPSG:4326 first (e.g. ogr2ogr -t_srs EPSG:4326)")

    stats = Counter()
    unknown_classes = Counter()
    nodes: list[dict] = []

    def node_for(pt) -> str:
        for n in nodes:  # small district extracts: linear scan is fine and deterministic
            if haversine_m(pt, (n["lon"], n["lat"])) <= snap_m:
                stats["snapped_endpoints"] += 1
                return n["id"]
        nid = f"N{len(nodes) + 1:05d}"
        nodes.append({"id": nid, "name": nid, "kind": "junction", "lon": round(pt[0], 7), "lat": round(pt[1], 7)})
        return nid

    segments: list[dict] = []
    seen: dict[tuple, str] = {}
    duplicates: list[tuple[str, str]] = []
    for fi, feat in enumerate(fc.get("features", [])):
        props = feat.get("properties") or {}
        for part in _lines(feat.get("geometry")):
            coords = [[float(c[0]), float(c[1])] for c in part]
            stats["parts"] += 1
            if len(coords) < 2:
                stats["dropped_short"] += 1
                continue
            for x, y in coords:
                if not (math.isfinite(x) and math.isfinite(y) and -180 <= x <= 180 and -90 <= y <= 90):
                    raise IngestError(
                        f"feature {fi} has coordinate ({x}, {y}) outside WGS84; the data looks projected - "
                        "reproject to EPSG:4326 first"
                    )
            if not _in_bbox(coords, bbox):
                stats["outside_bbox"] += 1
                continue
            length = line_length_m(coords)
            if length < 1.0:
                stats["dropped_zero_length"] += 1
                continue
            a, b = node_for(coords[0]), node_for(coords[-1])
            if a == b:
                stats["dropped_loops"] += 1
                continue
            raw_cls = props.get(class_field) if class_field else next((props[f] for f in CLASS_FIELDS if f in props), None)
            cls = map_class(raw_cls)
            if cls is None:
                unknown_classes[str(raw_cls)] += 1
                cls = "VR"
            sid = f"SEG-{len(segments) + 1:05d}"
            key = (min(a, b), max(a, b), round(length / 10))
            if key in seen:
                duplicates.append((seen[key], sid))
                stats["dropped_duplicates"] += 1
                continue
            seen[key] = sid
            name = next((props[f] for f in NAME_FIELDS if props.get(f)), None)
            segments.append(
                {
                    "id": sid,
                    "name": str(name)[:120] if name else None,
                    "from_node": a,
                    "to_node": b,
                    "geometry": [[round(x, 7), round(y, 7)] for x, y in coords],
                    "road_class": cls,
                    "width_m": DEFAULT_WIDTH[cls],
                    "snow_depth_m": None,
                    "status": "open",
                    "geometry_source": source,
                }
            )
    if not segments:
        raise IngestError("no usable road segments in the input (check --bbox and geometry types)")

    # connectivity (union-find)
    parent = {n["id"]: n["id"] for n in nodes}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for s in segments:
        parent[find(s["from_node"])] = find(s["to_node"])
    used = {s["from_node"] for s in segments} | {s["to_node"] for s in segments}
    nodes = [n for n in nodes if n["id"] in used]
    comps = Counter(find(n["id"]) for n in nodes)

    network = {
        "nodes": nodes,
        "segments": segments,
        "provenance": {
            "road_data_source": source,
            "geometry_status": "verified",
            "retrieval_date": None,
            "transformations": [
                f"ingest_roads.py on {date.today().isoformat()}",
                f"endpoint snapping tolerance {snap_m} m",
                "MultiLineStrings exploded; empty, zero-length and self-loop parts dropped",
                "road classes mapped to NH/SH/MDR/ODR/VR; unknown classes defaulted to VR",
                "clearance widths defaulted by class (NH 7, SH 6, MDR 4.5, ODR 4, VR 3.5 m)",
            ]
            + ([f"clipped to bbox {bbox}"] if bbox else []),
        },
    }
    report = {
        "features": len(fc.get("features", [])),
        "segments": len(segments),
        "nodes": len(nodes),
        "components": len(comps),
        "largest_component_nodes": max(comps.values()),
        "total_length_km": round(sum(line_length_m(s["geometry"]) for s in segments) / 1000, 2),
        "classes": dict(Counter(s["road_class"] for s in segments)),
        "unknown_class_values": dict(unknown_classes),
        "duplicates": duplicates[:50],
        **{k: v for k, v in sorted(stats.items())},
    }
    return network, report


def report_markdown(report: dict, source: str) -> str:
    lines = ["# Road data report\n", f"Source: {source}\n", "| Item | Value |", "|---|---|"]
    lines += [f"| {k} | {v} |" for k, v in report.items()]
    if report["components"] > 1:
        lines.append(f"\n**Warning:** {report['components']} disconnected components; check snapping tolerance and missing links.")
    return "\n".join(lines) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input")
    ap.add_argument("--out", required=True)
    ap.add_argument("--bbox", help="west,south,east,north in degrees")
    ap.add_argument("--class-field")
    ap.add_argument("--snap-m", type=float, default=15.0)
    ap.add_argument("--source", default="unspecified")
    ap.add_argument("--report")
    a = ap.parse_args()
    bbox = tuple(float(x) for x in a.bbox.split(",")) if a.bbox else None
    try:
        network, report = ingest(json.loads(Path(a.input).read_text(encoding="utf-8")), bbox=bbox,
                                 class_field=a.class_field, snap_m=a.snap_m, source=a.source)
    except IngestError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    Path(a.out).write_text(json.dumps(network, indent=1) + "\n", encoding="utf-8")
    md = report_markdown(report, a.source)
    if a.report:
        Path(a.report).write_text(md, encoding="utf-8")
    print(md)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
