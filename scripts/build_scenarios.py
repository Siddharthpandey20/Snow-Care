#!/usr/bin/env python3
"""Generate the bundled SnowCare scenarios deterministically.

Usage:  python scripts/build_scenarios.py            (writes backend/src/snowcare/data/scenarios)
        python scripts/build_scenarios.py --check    (fails if the committed files are stale)

The road geometry is SCHEMATIC. Verified PMGSY GeoSadak / OpenStreetMap
geometry for the Budnamal area could not be retrieved from the build
environment (see docs/DATA.md). Node positions are placed in the general
Kupwara district area so the map is geographically plausible, but no
segment, junction or village location is claimed to be surveyed. Every
segment carries ``geometry_source: "schematic"`` and the scenario provenance
says so. Medical requirements are synthetic.

Re-run scripts/ingest_roads.py on a verified extract to replace the schematic
network.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "backend" / "src" / "snowcare" / "data" / "scenarios"

PROVENANCE = {
    "road_data_source": (
        "Schematic network authored for SnowCare. Intended source: PMGSY GeoSadak open data "
        "(geosadak-pmgsy.nic.in/opendata) or OpenStreetMap; neither could be retrieved from the "
        "build environment on 2026-12-19/20 (see docs/DATA.md)."
    ),
    "geometry_status": "schematic",
    "licence": "Scenario data: CC0 (authored for this project). Basemap: © OpenStreetMap contributors (ODbL).",
    "retrieval_date": None,
    "transformations": [
        "Node positions hand-placed in the Kupwara district area (approximate, not surveyed)",
        "Segment polylines generated from node positions with a deterministic curvature offset",
        "Segment length computed geodesically from the polyline",
        "Road classes, clearance widths and snow depths are scenario assumptions",
    ],
    "medical_data": "Synthetic medical-access requirements. No real patients, names or records.",
    "disclaimer": (
        "Historical reconstruction with assumptions. Road geometry is schematic and not verified "
        "against PMGSY or OpenStreetMap. This scenario does not replay the actual 2022 clearance "
        "sequence, and its outcomes are not predictions."
    ),
}

ANCHOR = (
    "Motivating case: Greater Kashmir (Tarique Raheem, 8 January 2022) reported that with the "
    "Chowkibal-Budnamal road blocked for a fifth day by heavy snowfall, villagers of Budnamal, Kupwara "
    "carried a woman in labour on a makeshift cot through about 3 feet of snow to Baby Top, from where "
    "she was taken on horseback to Sub-District Hospital Kralpora. Place names below follow that report; "
    "their positions and the road geometry are schematic. Kupwara Times (20 November 2020) describes "
    "Budnumbal as 21 km from Chowkibal on a single-track PMGSY road via Manchatter and Manzpathar, with no "
    "mobile network and about six months of winter isolation. The schematic Chowkibal-Budnamal segments are "
    "about 4.3 km long, so this scenario understates that road's clearance effort; the scenario "
    "'budnamal-reported-length' uses the reported 21 km. This scenario is a reconstruction inspired by "
    "the report, not a replay of the actual events or clearance sequence."
)

# id, name, kind, lon, lat
NODES = [
    ("D1", "Kralpora machine depot", "depot", 74.2640, 34.5205),
    ("J0", "Kralpora junction", "junction", 74.2550, 34.5270),
    ("KT", "Kralpora ward", "village", 74.2680, 34.5370),
    ("H-KRL", "SDH Kralpora access", "facility_access", 74.2480, 34.5335),
    ("J1", "Chowkibal junction", "junction", 74.2290, 34.5420),
    ("J2", "Junction J2", "junction", 74.2010, 34.5560),
    ("D2", "Upper valley depot", "depot", 74.1960, 34.5525),
    ("H-PHC", "Primary Health Centre access", "facility_access", 74.1985, 34.5615),
    ("J3", "Junction J3", "junction", 74.1720, 34.5720),
    ("H-CHC", "Community Health Centre access", "facility_access", 74.1665, 34.5760),
    ("VT", "Valley village T", "village", 74.1810, 34.5860),
    ("X1", "Baby Top", "junction", 74.2340, 34.5590),
    ("BUD", "Budnamal (illustrative placement)", "village", 74.2420, 34.5790),
    ("U1", "Upper hamlet U1", "village", 74.2520, 34.5945),
    ("V2", "Village V2", "village", 74.1820, 34.5420),
    ("V3", "Village V3", "village", 74.1450, 34.5850),
    ("J4", "Junction J4", "junction", 74.2860, 34.5420),
    ("V4", "Village V4", "village", 74.3020, 34.5590),
]

# id, name, from, to, class, clearance width m, snow depth m (None = open), curvature
SEGMENTS = [
    ("KUP-001", "Depot access", "D1", "J0", "SH", 6.0, None, 0.02),
    ("KUP-002", "SDH road", "J0", "H-KRL", "ODR", 4.0, None, 0.03),
    ("KUP-003", "Town ward link", "J0", "KT", "VR", 3.5, None, 0.05),
    ("KUP-004", "Main valley road, section 1", "J0", "J1", "SH", 6.0, 0.35, 0.04),
    ("KUP-005", "Main valley road, section 2", "J1", "J2", "SH", 6.0, 0.35, -0.04),
    ("KUP-006", "Main valley road, section 3", "J2", "J3", "SH", 6.0, 0.4, 0.05),
    ("KUP-007", "PHC approach", "J2", "H-PHC", "ODR", 4.0, None, 0.06),
    ("KUP-008", "D2 depot access", "D2", "J2", "ODR", 4.0, None, 0.04),
    ("KUP-009", "CHC approach", "J3", "H-CHC", "ODR", 4.0, None, 0.06),
    ("KUP-010", "Valley village T link", "J3", "VT", "VR", 3.5, None, 0.06),
    ("KUP-011", "Chowkibal–Budnamal road, lower", "J1", "X1", "VR", 3.5, 0.4, -0.06),
    ("KUP-012", "Chowkibal–Budnamal road, upper", "X1", "BUD", "VR", 3.5, 0.5, 0.07),
    ("KUP-013", "Upper hamlet track", "BUD", "U1", "VR", 3.0, 0.6, -0.08),
    ("KUP-014", "V2 district road", "J2", "V2", "MDR", 4.5, 0.4, 0.05),
    ("KUP-015", "V2 – J3 village link", "V2", "J3", "VR", 3.5, 0.45, -0.07),
    ("KUP-016", "V3 road", "J3", "V3", "ODR", 4.0, 0.5, 0.06),
    ("KUP-017", "Eastern district road", "J0", "J4", "MDR", 4.5, 0.35, -0.05),
    ("KUP-018", "V4 village road", "J4", "V4", "VR", 3.5, 0.45, 0.07),
]

VILLAGES = [
    ("VIL-KT", "Kralpora ward", "KT"),
    ("VIL-BUD", "Budnamal (illustrative placement)", "BUD"),
    ("VIL-U1", "Upper hamlet U1", "U1"),
    ("VIL-V2", "Village V2", "V2"),
    ("VIL-V3", "Village V3", "V3"),
    ("VIL-V4", "Village V4", "V4"),
    ("VIL-VT", "Valley village T", "VT"),
]

FACILITIES = [
    ("FAC-SDHK", "Sub-District Hospital Kralpora", "sub_district_hospital", "H-KRL"),
    ("FAC-CHC", "Community Health Centre", "community_health_centre", "H-CHC"),
    ("FAC-PHC", "Primary Health Centre", "primary_health_centre", "H-PHC"),
]

# id, origin, urgency, facility, deadline min, journey, notes
REQUIREMENTS_MAIN = [
    ("P-01", "BUD", "critical", "FAC-SDHK", 480, "emergency_obstetric", "Synthetic: obstetric referral entered by operator"),
    ("P-02", "V2", "high", "FAC-SDHK", 600, "dialysis", "Synthetic: scheduled dialysis at the sub-district hospital"),
    ("P-03", "V2", "moderate", "FAC-PHC", 540, "follow_up", "Synthetic: follow-up at PHC"),
    ("P-04", "U1", "critical", "FAC-SDHK", 420, "emergency_referral", "Synthetic: emergency referral"),
    ("P-05", "V4", "high", "FAC-SDHK", 480, "emergency_referral", "Synthetic: referral"),
    ("P-06", "V3", "moderate", "FAC-CHC", 900, "scheduled_treatment", "Synthetic: scheduled treatment"),
    ("P-07", "KT", "high", "FAC-SDHK", 120, "dialysis", "Synthetic: already accessible at start"),
    ("P-08", "VT", "moderate", "FAC-SDHK", 720, "follow_up", "Synthetic: follow-up"),
]

REQUIREMENTS_CONTROL = [
    ("P-01", "VT", "critical", "FAC-SDHK", 600, "emergency_referral", "Synthetic: route lies on the main road"),
    ("P-02", "VT", "high", "FAC-SDHK", 720, "dialysis", "Synthetic: route lies on the main road"),
    ("P-03", "KT", "moderate", "FAC-SDHK", 120, "follow_up", "Synthetic: already accessible at start"),
]

M1 = {
    "id": "M-01",
    "name": "Rotary snow blower 1",
    "depot_node": "D1",
    "capacity_m3_per_h": 2400,
    "travel_speed_kmh": 15,
    "setup_min": 15,
    "operating_time_min": 720,
    "available": True,
}
M2 = {
    "id": "M-02",
    "name": "Loader with snow plough",
    "depot_node": "D2",
    "capacity_m3_per_h": 1500,
    "travel_speed_kmh": 12,
    "setup_min": 20,
    "operating_time_min": 720,
    "available": True,
}


def polyline(a: tuple[float, float], b: tuple[float, float], bend: float, n: int = 8) -> list[list[float]]:
    """Deterministic gently curved polyline from a to b (schematic road shape)."""
    (x1, y1), (x2, y2) = a, b
    dx, dy = x2 - x1, y2 - y1
    pts = []
    for i in range(n + 1):
        t = i / n
        off = bend * math.sin(math.pi * t) + 0.25 * bend * math.sin(3 * math.pi * t)
        pts.append([round(x1 + dx * t - dy * off, 6), round(y1 + dy * t + dx * off, 6)])
    return pts


# Segments that stand for a road documented to exist (the Chowkibal-Budnamal road named in the
# Greater Kashmir report). Their line is still drawn by hand, so they are "reconstructed", not "verified".
RECONSTRUCTED = {"KUP-011", "KUP-012"}
# Reported distance Chowkibal-Budnumbal (Kupwara Times, 2020), split across the two segments.
REPORTED_LENGTH_M = {"KUP-011": 10500.0, "KUP-012": 10500.0}


def network() -> tuple[list[dict], list[dict]]:
    pos = {n[0]: (n[3], n[4]) for n in NODES}
    nodes = [{"id": i, "name": nm, "kind": k, "lon": lon, "lat": lat} for i, nm, k, lon, lat in NODES]
    segs = []
    for sid, name, a, b, cls, width, depth, bend in SEGMENTS:
        segs.append(
            {
                "id": sid,
                "name": name,
                "from_node": a,
                "to_node": b,
                "geometry": polyline(pos[a], pos[b], bend),
                "road_class": cls,
                "width_m": width,
                "snow_depth_m": depth,
                "status": "open" if depth is None else "blocked",
                "geometry_source": "schematic",
                "geometry_status": "reconstructed" if sid in RECONSTRUCTED else "synthetic",
                "attribute_sources": {
                    # Documented as a single-track PMGSY (rural) road: village-road class, narrow width.
                    "road_class": "reconstructed" if sid in RECONSTRUCTED else "synthetic",
                    "width_m": "reconstructed" if sid in RECONSTRUCTED else "synthetic",
                    "snow_depth_m": "synthetic",
                    # The report documents this road as snow-blocked; the other statuses are scenario assumptions.
                    "status": "reconstructed" if sid in RECONSTRUCTED else "synthetic",
                    "length_m": "synthetic",
                },
            }
        )
    return nodes, segs


def requirements(rows) -> list[dict]:
    return [
        {
            "id": i,
            "origin_node": o,
            "urgency": u,
            "facility_id": f,
            "deadline_min": d,
            "journey_type": j,
            "notes": note,
            "synthetic": True,
        }
        for i, o, u, f, d, j, note in rows
    ]


def scenario(sid: str, title: str, summary: str, reqs, machines, anchor: str | None, reported_length: bool = False) -> dict:
    nodes, segs = network()
    if reported_length:
        for s in segs:
            if s["id"] in REPORTED_LENGTH_M:
                s["length_m"] = REPORTED_LENGTH_M[s["id"]]
                s["attribute_sources"]["length_m"] = "reconstructed"
    return {
        "id": sid,
        "meta": {"title": title, "summary": summary, "historical_anchor": anchor, "provenance": PROVENANCE},
        "nodes": nodes,
        "segments": segs,
        "villages": [{"id": i, "name": n, "node_id": nd} for i, n, nd in VILLAGES],
        "facilities": [{"id": i, "name": n, "kind": k, "node_id": nd} for i, n, k, nd in FACILITIES],
        "requirements": requirements(reqs),
        "machines": machines,
        "parameters": {
            "patient_travel_speed_kmh": 20,
            "urgency_weights": {"critical": 10, "high": 5, "moderate": 2},
            "late_access_value": 0.25,
            "road_class_priority": ["NH", "SH", "MDR", "ODR", "VR"],
            "score_tie_tolerance": 1e-6,
        },
    }


def build() -> dict[str, dict]:
    return {
        "kupwara-1m": scenario(
            "kupwara-1m",
            "Kupwara winter access – one machine",
            "Prolonged snowfall has blocked the main valley road and its village links. One rotary snow "
            "blower at the Kralpora depot has a 12-hour shift. Eight synthetic medical-access requirements "
            "have operator-entered urgency, facility and deadline.",
            REQUIREMENTS_MAIN,
            [M1],
            ANCHOR,
        ),
        "kupwara-2m": scenario(
            "kupwara-2m",
            "Kupwara winter access – two machines",
            "Same network and requirements with a second, slower machine stationed at the upper valley "
            "depot. Machines never share a segment and each is limited to its own shift.",
            REQUIREMENTS_MAIN,
            [M1, M2],
            ANCHOR,
        ),
        "budnamal-reported-length": scenario(
            "budnamal-reported-length",
            "Budnamal road at its reported length – two machines, 24 h",
            "The two-machine scenario with the Chowkibal-Budnamal road set to its reported length of about 21 km "
            "(Kupwara Times, 2020) instead of the compressed schematic line, and both machines working a 24-hour "
            "horizon. Shows how a long single-track road changes what can be restored, and when.",
            REQUIREMENTS_MAIN,
            [{**M1, "operating_time_min": 1440}, {**M2, "operating_time_min": 1440}],
            ANCHOR,
            reported_length=True,
        ),
        "control-aligned": scenario(
            "control-aligned",
            "Control – medical routes follow the main road",
            "Control scenario: every unmet medical requirement lies on the main state-highway corridor, so the "
            "road-class baseline and the medical-access-aware planner are expected to agree. Included to "
            "show the comparison is not engineered to always favour SnowCare.",
            REQUIREMENTS_CONTROL,
            [M1],
            None,
        ),
        "kupwara-mapped": mapped_scenario()[0],
    }



# ---------------------------------------------------------------------------------------------
# kupwara-mapped: the same kind of operation on the road network as mapped in OpenStreetMap and
# TomTom data (via Overture Maps, committed snapshot data/sources/overture-kupwara.json). Road
# lines, junctions, village and hospital positions are from that snapshot; road condition, snow
# depth, clearance width, depots, machines and medical requirements are scenario assumptions.
# ---------------------------------------------------------------------------------------------

# name in the snapshot, scenario id
MAPPED_VILLAGES = [
    ("Chowkibal", "VIL-CKB"), ("MANZGAM", "VIL-MZG"), ("ALOOSA", "VIL-ALS"), ("Shaheen Pora", "VIL-SHP"),
    ("Gund", "VIL-GND"), ("GASHIGUND", "VIL-GSG"), ("Punchi Mohalla", "VIL-PCM"), ("HIRRI BALA", "VIL-HRB"),
    ("Woghbal", "VIL-WGB"), ("HATMULLA", "VIL-HTM"), ("NAGRI", "VIL-NGR"),
]
# name in the snapshot, scenario id, display name, kind
MAPPED_FACILITIES = [
    ("Government Sub District Hospital", "FAC-SDHK", "Sub-District Hospital Kralpora", "sub_district_hospital"),
    ("Kupwara District Hospital", "FAC-DHK", "District Hospital Kupwara", "district_hospital"),
]
# Depots are assumptions: placed at the town junctions of Kralpora and Kupwara.
MAPPED_DEPOTS = [("Kralpora", "DEP-KRL", "Kralpora machine depot (assumed)"), ("Kupwara", "DEP-KUP", "Kupwara machine depot (assumed)")]

REQUIREMENTS_MAPPED = [
    ("P-01", "VIL-CKB", "critical", "FAC-SDHK", 360, "emergency_obstetric", "Synthetic: obstetric referral entered by operator"),
    ("P-02", "VIL-MZG", "high", "FAC-SDHK", 540, "dialysis", "Synthetic: scheduled dialysis"),
    ("P-03", "VIL-ALS", "moderate", "FAC-SDHK", 720, "follow_up", "Synthetic: follow-up"),
    ("P-04", "VIL-GND", "critical", "FAC-SDHK", 300, "emergency_referral", "Synthetic: emergency referral"),
    ("P-05", "VIL-SHP", "high", "FAC-DHK", 600, "emergency_referral", "Synthetic: referral to the district hospital"),
    ("P-06", "VIL-GSG", "moderate", "FAC-SDHK", 660, "scheduled_treatment", "Synthetic: scheduled treatment"),
    ("P-07", "VIL-PCM", "high", "FAC-DHK", 480, "dialysis", "Synthetic: dialysis at the district hospital"),
    ("P-08", "VIL-HRB", "critical", "FAC-DHK", 420, "emergency_obstetric", "Synthetic: obstetric referral"),
    ("P-09", "VIL-WGB", "moderate", "FAC-DHK", 840, "follow_up", "Synthetic: follow-up"),
    ("P-10", "VIL-HTM", "high", "FAC-DHK", 600, "emergency_referral", "Synthetic: referral"),
    ("P-11", "VIL-NGR", "moderate", "FAC-DHK", 720, "scheduled_treatment", "Synthetic: scheduled treatment"),
]

# Scenario assumptions by mapped class: (open?, snow depth m, clearance width m)
MAPPED_ASSUMPTIONS = {
    "trunk": (True, None, 7.0),       # the national-highway corridor is assumed kept open
    "primary": (False, 0.4, 6.0),
    "secondary": (False, 0.45, 5.0),
    "tertiary": (False, 0.5, 4.5),
    "unclassified": (False, 0.6, 3.5),
    "track": (False, 0.75, 3.0),
}


def mapped_scenario() -> tuple[dict, dict]:
    import sys as _sys

    _sys.path.insert(0, str(ROOT / "scripts"))
    from mapped_network import build as build_mapped
    from mapped_network import load_snapshot

    snap = load_snapshot()
    dem_path = ROOT / "data" / "sources" / "copdem-kupwara.json"
    dem = json.loads(dem_path.read_text()) if dem_path.exists() else None
    loc = {r["name"]: r for r in snap["localities"]}
    hp = {r["name"]: r for r in snap["health_places"]}
    anchors: dict[str, tuple[float, float]] = {}
    for name, vid in MAPPED_VILLAGES:
        anchors[vid] = (loc[name]["lon"], loc[name]["lat"])
    for name, fid, _, _ in MAPPED_FACILITIES:
        anchors[fid] = (hp[name]["lon"], hp[name]["lat"])
    for name, did, _ in MAPPED_DEPOTS:
        anchors[did] = (loc[name]["lon"], loc[name]["lat"])
    jn, links, at, report = build_mapped(snap, anchors)

    kind_of: dict[str, tuple[str, str]] = {}
    for name, did, label in MAPPED_DEPOTS:
        kind_of[at[did]] = ("depot", label)
    for name, vid in MAPPED_VILLAGES:
        kind_of[at[vid]] = ("village", loc[name]["name"].title() if loc[name]["name"].isupper() else loc[name]["name"])
    for name, fid, label, _ in MAPPED_FACILITIES:
        kind_of[at[fid]] = ("facility_access", f"{label} access")
    nodes = []
    for n in jn.values():
        kind, label = kind_of.get(n["id"], ("junction", f"Junction {n['id']}"))
        nodes.append({"id": n["id"], "name": label, "kind": kind, "lon": n["lon"], "lat": n["lat"]})

    from fetch_dem import geometry_key

    segs = []
    for i, d in enumerate(links, start=1):
        is_open, depth, width = MAPPED_ASSUMPTIONS[d["cls"]]
        sid = f"KM-{i:03d}"
        terrain = None
        if dem is not None:
            t = dem["links"].get(sid)
            if t is None or t["geometry_key"] != geometry_key(d["geom"]):
                raise SystemExit(f"{sid}: terrain in {dem_path.name} is for another road line; re-run scripts/fetch_dem.py")
            terrain = {k: t[k] for k in ("elev_from_m", "elev_to_m", "elev_min_m", "elev_max_m", "climb_m", "descent_m",
                                         "max_grade_pct", "profile_m")}
            terrain["source"] = "Copernicus DEM GLO-30 (AWS Open Data), sampled every 30 m"
        segs.append({
            "id": sid,
            "name": (d["name"] or f"Unnamed {d['cls']} road")[:120],
            "from_node": d["u"],
            "to_node": d["v"],
            "geometry": d["geom"],
            "road_class": d["road_class"],
            "width_m": width,
            "snow_depth_m": depth,
            "status": "open" if is_open else "blocked",
            "geometry_source": "; ".join(d["sources"]) + f"; Overture segments {len(d['overture'])}",
            "geometry_status": "mapped",
            "attribute_sources": {
                "road_class": "mapped",  # OSM/TomTom class mapped to a road-class proxy
                "length_m": "mapped",
                "width_m": "synthetic",
                "snow_depth_m": "synthetic",
                "status": "synthetic",
            },
            **({"terrain": terrain} if terrain else {}),
        })

    def vname(name: str) -> str:
        return name.title() if name.isupper() else name

    prov = {
        "road_data_source": snap["source"] + ": road lines and junctions as mapped in OpenStreetMap and TomTom "
                            f"data, retrieved {snap['retrieved']} (data/sources/overture-kupwara.json).",
        "geometry_status": "mapped",
        "licence": "Roads and localities: ODbL-1.0 (© OpenStreetMap contributors; TomTom; Overture Maps Foundation). "
                   "Facility positions: CDLA-Permissive-2.0 (Overture places). "
                   + (f"{dem['attribution']} " if dem else "") + "Scenario assumptions: CC0.",
        "retrieval_date": snap["retrieved"],
        "transformations": [
            f"Kept drivable classes inside {list(BOX_MAPPED)}; split at Overture connectors",
            f"Largest connected component kept; {report['counts'].get('components_found', 1) - 1} minor components dropped",
            f"{report['counts'].get('stubs_pruned', 0)} dead-end stubs under 800 m pruned (none serving a village, facility or depot)",
            f"{report['counts'].get('chains_merged', 0)} same-class chains merged through degree-2 junctions (route lengths unchanged)",
            f"{report['counts'].get('parallel_duplicates_dropped', 0)} parallel duplicate links dropped (same junctions, length within 5 %)",
            "Village, facility and depot positions snapped to the nearest mapped junction: "
            + ", ".join(f"{k} {v} m" for k, v in sorted(report["anchor_snap_m"].items())),
            "Road class proxy: trunk→NH, primary→SH, secondary→MDR, tertiary→ODR, unclassified/track→VR",
            "Road condition, snow depth and clearance width are scenario assumptions by class; the trunk corridor is assumed open",
            *([f"Terrain per road from {dem['source']} ({dem['method']})"] if dem else []),
        ],
        "medical_data": "Synthetic medical-access requirements at mapped village locations. No real patients, names or records.",
        "disclaimer": (
            "Road lines are third-party mapping (OpenStreetMap contributors and TomTom), not a road-authority dataset "
            "and not field-verified; some village roads may be missing or misclassified. Which roads are blocked, snow "
            "depths, machines and every medical requirement are assumptions. Outcomes are simulations, not predictions."
        ),
    }
    data = {
        "id": "kupwara-mapped",
        "meta": {
            "title": "Kupwara mapped road network – two machines",
            "summary": (
                f"The Chowkibal–Kralpora–Kupwara area on its mapped road network ({len(segs)} links, "
                f"{sum(report['km_by_source_class'].values()):.0f} km from OpenStreetMap and TomTom data via Overture Maps). "
                "The national-highway corridor is assumed open and every other road snow-blocked. Two machines from "
                "assumed depots at Kralpora and Kupwara work a 12-hour shift. Eleven synthetic requirements sit at "
                "mapped villages and are assigned to the mapped sub-district and district hospitals."
            ),
            "historical_anchor": None,
            "provenance": prov,
        },
        "nodes": nodes,
        "segments": segs,
        "villages": [{"id": vid, "name": vname(name), "node_id": at[vid]} for name, vid in MAPPED_VILLAGES],
        "facilities": [{"id": fid, "name": label, "kind": kind, "node_id": at[fid]} for _, fid, label, kind in MAPPED_FACILITIES],
        "requirements": requirements([(i, at[o], *rest) for i, o, *rest in REQUIREMENTS_MAPPED]),
        "machines": [
            {**M1, "depot_node": at["DEP-KRL"]},
            {**M2, "name": "Loader with snow plough", "depot_node": at["DEP-KUP"]},
        ],
        "parameters": {
            "patient_travel_speed_kmh": 20,
            "urgency_weights": {"critical": 10, "high": 5, "moderate": 2},
            "late_access_value": 0.25,
            "road_class_priority": ["NH", "SH", "MDR", "ODR", "VR"],
            "score_tie_tolerance": 1e-6,
        },
    }
    return data, report


BOX_MAPPED = (74.03, 34.455, 74.275, 34.55)

WEB_DATA = ROOT / "frontend" / "public" / "data"
OFFLINE_SCENARIO = "kupwara-1m"  # bundled with the web app so it opens offline


def roads_geojson(data: dict) -> dict:
    """Road network as GeoJSON with per-segment provenance, for the offline web bundle."""
    return {
        "type": "FeatureCollection",
        "properties": {
            "scenario_id": data["id"],
            "geometry_status": data["meta"]["provenance"]["geometry_status"],
            "source": data["meta"]["provenance"]["road_data_source"],
            "licence": data["meta"]["provenance"]["licence"],
            "crs": "EPSG:4326 (WGS84 lon/lat)",
        },
        "features": [
            {
                "type": "Feature",
                "id": s["id"],
                "geometry": {"type": "LineString", "coordinates": s["geometry"]},
                "properties": {
                    k: s[k] for k in ("id", "name", "road_class", "width_m", "snow_depth_m", "status",
                                      "geometry_status", "attribute_sources")
                },
            }
            for s in data["segments"]
        ],
    }


def outputs() -> dict:
    files = {}
    built = build()
    for sid, data in built.items():
        files[OUT / f"{sid}.json"] = json.dumps(data, indent=1, ensure_ascii=False) + "\n"
    primary = built[OFFLINE_SCENARIO]
    files[WEB_DATA / f"{OFFLINE_SCENARIO}.json"] = json.dumps(primary, ensure_ascii=False, separators=(",", ":")) + "\n"
    files[WEB_DATA / f"{OFFLINE_SCENARIO}.roads.geojson"] = json.dumps(roads_geojson(primary), ensure_ascii=False, indent=1) + "\n"
    return files


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    WEB_DATA.mkdir(parents=True, exist_ok=True)
    stale = []
    for path, text in outputs().items():
        if args.check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                stale.append(path.name)
        else:
            path.write_text(text, encoding="utf-8")
            print(f"wrote {path.relative_to(ROOT)}")
    if stale:
        print(f"stale scenario files: {stale}; run scripts/build_scenarios.py", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
