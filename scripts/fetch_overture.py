#!/usr/bin/env python3
"""Fetch road segments, localities and health facilities for a bounding box from Overture Maps.

Overture Maps publishes GeoParquet on the AWS Open Data registry (s3://overturemaps-us-west-2,
anonymous access). Its transportation layer is built from OpenStreetMap and TomTom Orbis data,
both under ODbL-1.0. This script reads only the row groups whose bounding boxes intersect the
requested area and writes a small JSON snapshot that is committed to the repository, so scenario
builds stay deterministic and need no network.

    pip install -r scripts/requirements-data.txt
    python scripts/fetch_overture.py --release 2026-12-16.0 --bbox 74.02,34.45,74.28,34.56 \
        --out data/sources/overture-kupwara.json

What the snapshot is, and is not: road lines as mapped by OSM contributors and TomTom, with the
mapping source named per segment. It is not a road-authority dataset (PMGSY GeoSadak, PWD) and
says nothing about road condition, width or winter closure.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timezone
from pathlib import Path

BUCKET = "overturemaps-us-west-2"
HEALTH = {"hospital", "health_care", "outpatient_care_facility", "medical_service", "clinic"}


def _dataset(fs, release: str, theme: str, kind: str):
    import pyarrow.dataset as ds

    return ds.dataset(f"{BUCKET}/release/{release}/theme={theme}/type={kind}", filesystem=fs, format="parquet")


def _bbox_filter(bbox):
    import pyarrow.compute as pc

    w, s, e, n = bbox
    return (pc.field("bbox", "xmin") >= w) & (pc.field("bbox", "xmax") <= e) & (pc.field("bbox", "ymin") >= s) & (pc.field("bbox", "ymax") <= n)


def _coords(wkb: bytes) -> list[list[float]]:
    import shapely

    g = shapely.from_wkb(wkb)
    return [[round(x, 6), round(y, 6)] for x, y in g.coords]


def fetch(release: str, bbox: tuple[float, float, float, float]) -> dict:
    import s3fs
    import shapely

    fs = s3fs.S3FileSystem(anon=True, client_kwargs={"region_name": "us-west-2"})
    f = _bbox_filter(bbox)

    seg = _dataset(fs, release, "transportation", "segment")
    cols = ["id", "geometry", "subtype", "class", "names", "connectors", "sources"]
    segments = []
    for r in seg.to_table(columns=cols, filter=f).to_pylist():
        if r["subtype"] != "road":
            continue
        segments.append({
            "id": r["id"],
            "class": r["class"],
            "name": (r["names"] or {}).get("primary"),
            "geometry": _coords(r["geometry"]),
            "connectors": [{"id": c["connector_id"], "at": round(c["at"], 6)} for c in (r["connectors"] or [])],
            "sources": sorted({f'{s["dataset"]} ({s["license"]})' for s in (r["sources"] or [])}),
        })

    div = _dataset(fs, release, "divisions", "division")
    localities = []
    for r in div.to_table(columns=["id", "geometry", "names", "subtype", "class"], filter=f).to_pylist():
        if r["subtype"] != "locality":
            continue
        p = shapely.from_wkb(r["geometry"]).representative_point()
        localities.append({"id": r["id"], "name": (r["names"] or {}).get("primary"), "class": r["class"],
                           "lon": round(p.x, 6), "lat": round(p.y, 6)})

    plc = _dataset(fs, release, "places", "place")
    facilities = []
    for r in plc.to_table(columns=["id", "geometry", "names", "basic_category", "confidence", "sources"], filter=f).to_pylist():
        if r["basic_category"] not in HEALTH:
            continue
        p = shapely.from_wkb(r["geometry"])
        facilities.append({"id": r["id"], "name": (r["names"] or {}).get("primary"), "category": r["basic_category"],
                           "confidence": round(r["confidence"] or 0, 2), "lon": round(p.x, 6), "lat": round(p.y, 6),
                           "sources": sorted({s["dataset"] for s in (r["sources"] or [])})})

    key = lambda r: r["id"]  # noqa: E731  deterministic output order
    return {
        "source": f"Overture Maps Foundation, release {release} (s3://{BUCKET}/release/{release})",
        "licence": "Transportation: ODbL-1.0 (© OpenStreetMap contributors; TomTom). Divisions: ODbL-1.0. "
                   "Places: CDLA-Permissive-2.0.",
        "bbox": list(bbox),
        "retrieved": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "segments": sorted(segments, key=key),
        "localities": sorted(localities, key=key),
        "health_places": sorted(facilities, key=key),
    }


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--release", required=True)
    ap.add_argument("--bbox", required=True, help="west,south,east,north in degrees")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    bbox = tuple(float(v) for v in a.bbox.split(","))
    if len(bbox) != 4:
        print("--bbox needs four numbers", file=sys.stderr)
        return 2
    snap = fetch(a.release, bbox)  # type: ignore[arg-type]
    Path(a.out).write_text(json.dumps(snap, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"{len(snap['segments'])} road segments, {len(snap['localities'])} localities, "
          f"{len(snap['health_places'])} health places -> {a.out} ({date.today()})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
