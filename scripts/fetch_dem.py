"""Terrain along the mapped roads from the Copernicus DEM GLO-30 (AWS Open Data registry).

    python scripts/fetch_dem.py [--tile PATH] [--out data/sources/copdem-kupwara.json]

Reads the one 1°×1° GLO-30 tile that covers the mapped scenario (N34 E074; 40 MB Cloud Optimized GeoTIFF,
downloaded from s3://copernicus-dem-30m over HTTPS if ``--tile`` is not given) and samples the elevation along
every road link of ``kupwara-mapped`` every 30 m with bilinear interpolation. Per link it stores the elevation
at both ends, the lowest and highest point, the total climb and descent, and the steepest sustained grade.

The steepest grade is measured over a 150 m window after a 90 m running median, because GLO-30 is a surface
model: trees and buildings beside a road add metres of noise that would otherwise read as impossible grades.
Even so, a 30 m surface model cannot resolve hairpins or cuttings; the figures describe terrain, not the
road's engineered profile. SnowCare shows them to operators; it does not use them in the clearance-time model.

Needs ``rasterio`` (scripts/requirements-data.txt). Not needed to build or run SnowCare: the output is committed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TILE = "Copernicus_DSM_COG_10_N34_00_E074_00_DEM"
URL = f"https://copernicus-dem-30m.s3.amazonaws.com/{TILE}/{TILE}.tif"
STEP_M = 30.0
MEDIAN_M = 90.0
GRADE_WINDOW_M = 150.0
PROFILE_POINTS = 16
# Article 6 (b) and (c) of the licence shipped with every tile (INFO/eula_F.pdf, read 2026-12-20): the notice for
# adapted data, and the liability sentence.
ATTRIBUTION = (
    "Terrain produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
    "2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations"
    " in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of "
    "the Copernicus WorldDEM-30."
)
LICENCE = (
    "Licence for the use of the Copernicus WorldDEM-30 (COP-DEM-GLO-30-F, full, free and open), shipped with "
    "the tile as INFO/eula_F.pdf: free reproduction, distribution and adaptation with the notices of Article 6"
    " (b) and (c); no endorsement implied."
)


def _metres(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat = math.radians((a[1] + b[1]) / 2)
    dx = (b[0] - a[0]) * 111_320 * math.cos(lat)
    dy = (b[1] - a[1]) * 110_574
    return math.hypot(dx, dy)


def resample(line: list[tuple[float, float]], step: float = STEP_M) -> tuple[list[tuple[float, float]], list[float]]:
    """Points every ``step`` metres along a polyline (and its last vertex), with their distance from the start."""
    pts, dist = [line[0]], [0.0]
    carry, total = 0.0, 0.0
    for a, b in zip(line, line[1:]):
        seg = _metres(a, b)
        if seg == 0:
            continue
        t = step - carry
        while t <= seg:
            f = t / seg
            pts.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f))
            dist.append(total + t)
            t += step
        carry = seg - (t - step)
        total += seg
    if total - dist[-1] > 1.0:
        pts.append(line[-1])
        dist.append(total)
    return pts, dist


def running_median(values: list[float], dist: list[float], window: float = MEDIAN_M) -> list[float]:
    out = []
    j0 = 0
    for i, d in enumerate(dist):
        while dist[j0] < d - window / 2:
            j0 += 1
        j1 = i
        while j1 + 1 < len(dist) and dist[j1 + 1] <= d + window / 2:
            j1 += 1
        w = sorted(values[j0 : j1 + 1])
        out.append(w[len(w) // 2] if len(w) % 2 else (w[len(w) // 2 - 1] + w[len(w) // 2]) / 2)
    return out


def summarise(elev: list[float], dist: list[float]) -> dict:
    smooth = running_median(elev, dist)
    climb = sum(max(0.0, b - a) for a, b in zip(smooth, smooth[1:]))
    descent = sum(max(0.0, a - b) for a, b in zip(smooth, smooth[1:]))
    grade = 0.0
    if dist[-1] >= GRADE_WINDOW_M:
        j = 0
        for i in range(len(dist)):
            while j < len(dist) and dist[j] - dist[i] < GRADE_WINDOW_M:
                j += 1
            if j >= len(dist):
                break
            grade = max(grade, abs(smooth[j] - smooth[i]) / (dist[j] - dist[i]))
    elif dist[-1] > 0:
        grade = abs(smooth[-1] - smooth[0]) / dist[-1]
    idx = [round(k * (len(smooth) - 1) / (PROFILE_POINTS - 1)) for k in range(PROFILE_POINTS)] if len(smooth) > 1 else [0]
    return {
        "elev_from_m": round(smooth[0], 1),
        "elev_to_m": round(smooth[-1], 1),
        "elev_min_m": round(min(smooth), 1),
        "elev_max_m": round(max(smooth), 1),
        "climb_m": round(climb, 1),
        "descent_m": round(descent, 1),
        "max_grade_pct": round(grade * 100, 1),
        "profile_m": [round(smooth[i]) for i in idx],
    }


def geometry_key(geometry: list) -> str:
    """Identifies the exact road line a terrain summary was computed for (the build refuses stale summaries)."""
    return hashlib.sha256(json.dumps([[round(x, 6), round(y, 6)] for x, y in geometry]).encode()).hexdigest()[:16]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--tile", type=Path, help="local copy of the GLO-30 tile (downloaded if omitted)")
    ap.add_argument("--out", type=Path, default=ROOT / "data" / "sources" / "copdem-kupwara.json")
    args = ap.parse_args(argv)
    import rasterio  # noqa: PLC0415 - optional dependency of this script only
    from rasterio.windows import from_bounds

    tile = args.tile
    if tile is None:
        tile = ROOT / ".cache" / f"{TILE}.tif"
        tile.parent.mkdir(exist_ok=True)
        if not tile.exists():
            print(f"downloading {URL}", file=sys.stderr)
            urllib.request.urlretrieve(URL, tile)  # noqa: S310 - fixed https URL

    scenario = json.loads((ROOT / "backend/src/snowcare/data/scenarios/kupwara-mapped.json").read_text())
    lons = [p[0] for s in scenario["segments"] for p in s["geometry"]]
    lats = [p[1] for s in scenario["segments"] for p in s["geometry"]]
    with rasterio.open(tile) as ds:
        win = from_bounds(min(lons) - 0.01, min(lats) - 0.01, max(lons) + 0.01, max(lats) + 0.01, ds.transform)
        win = win.round_offsets().round_lengths()
        grid = ds.read(1, window=win)
        tr = ds.window_transform(win)
        nodata = ds.nodata

    inv = ~tr

    def height(lon: float, lat: float) -> float:
        # Pixel-is-point grid: bilinear between the four nearest posts.
        c, r = inv * (lon, lat)
        c -= 0.5
        r -= 0.5
        c0, r0 = int(math.floor(c)), int(math.floor(r))
        fc, fr = c - c0, r - r0
        v = [[float(grid[r0 + dr, c0 + dc]) for dc in (0, 1)] for dr in (0, 1)]
        if nodata is not None and any(x == nodata for row in v for x in row):
            raise ValueError(f"no elevation at {lon},{lat}")
        return (v[0][0] * (1 - fc) + v[0][1] * fc) * (1 - fr) + (v[1][0] * (1 - fc) + v[1][1] * fc) * fr

    links = {}
    for s in scenario["segments"]:
        pts, dist = resample([tuple(p) for p in s["geometry"]])
        links[s["id"]] = {**summarise([height(*p) for p in pts], dist), "geometry_key": geometry_key(s["geometry"])}
    out = {
        "source": f"Copernicus DEM GLO-30 Public, tile {TILE}, from the AWS Open Data registry (s3://copernicus-dem-30m), "
                  "Copernicus DEM 2021 release",
        "attribution": ATTRIBUTION,
        "licence": LICENCE,
        "method": f"Bilinear samples every {STEP_M:.0f} m along each road line; {MEDIAN_M:.0f} m running median; steepest "
                  f"grade over {GRADE_WINDOW_M:.0f} m; profile of {PROFILE_POINTS} evenly spaced points. A 30 m surface "
                  "model (includes trees and buildings): terrain context, not the road's engineered profile.",
        "scenario": "kupwara-mapped",
        "retrieved": "2026-12-20",
        "links": links,
    }
    args.out.write_text(json.dumps(out, indent=1, sort_keys=True) + "\n")
    grades = sorted(v["max_grade_pct"] for v in links.values())
    print(f"{len(links)} links; elevation {min(v['elev_min_m'] for v in links.values()):.0f}-"
          f"{max(v['elev_max_m'] for v in links.values()):.0f} m; median steepest grade {grades[len(grades) // 2]} %, "
          f"max {grades[-1]} %", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
