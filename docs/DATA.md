# Data provenance and the data gate

This file records what road data was sought, what could be obtained, and what the bundled scenarios use instead. It is meant to be read before the map is trusted for anything.

## Historical anchor

- **Event:** Budnamal, Kupwara, January 2022. Greater Kashmir reported that villagers carried a pregnant woman on a makeshift cot to reach hospital after prolonged snow-related road inaccessibility.
- **Source:** https://www.greaterkashmir.com/health/kupwara-villagers-carry-pregnant-woman-on-cot-to-reach-hospital/
- **Status:** The article could **not** be opened from the build environment (host blocked by its network policy). The description above comes from the project brief. **Verify the article's wording before quoting it in the video or write-up.**
- **Use:** Motivation only. SnowCare does not claim to know the 2022 road geometry, blockage locations or clearance sequence, and it never claims to replay them.

## Road-data sources attempted (2026-12-19)

| # | Source | Result |
|---|---|---|
| 1 | PMGSY GeoSadak open data, https://geosadak-pmgsy.nic.in/opendata | **Blocked.** The build environment's network policy refused the host (HTTP 403 from the egress proxy). No format, coverage or attribute inspection was possible. |
| 2 | DataMeet PMGSY, https://github.com/datameet/pmgsy | **Not available.** GitHub reported that the repository was not found or not accessible. |
| 3 | OpenStreetMap (Overpass API) | **Blocked** by the same network policy. |
| 4 | OpenStreetMap raster tiles | Blocked in the build environment only. Tiles load normally in a user's browser and serve only as a basemap. |

So none of the following could be performed on real data: locating the latest J&K extract, checking that Budnamal and its connecting roads are present, and validating geometry, connectivity, CRS and attributes. No unrelated road geometry was substituted silently.

## What the bundled scenarios use

`backend/src/snowcare/data/scenarios/*.json`, generated deterministically by `scripts/build_scenarios.py`:

| Property | Value |
|---|---|
| Geometry status | **schematic**: every segment carries `geometry_source: "schematic"` |
| Node positions | Hand-placed in the general Kupwara district area so the map is geographically plausible. **Not surveyed.** "Budnamal (illustrative placement)" is not at Budnamal's real location. |
| Segment shape | A deterministic gentle curve between node positions. Lengths are computed geodesically from it. |
| Road classes, clearance widths, snow depths | Scenario assumptions |
| Facilities | Generic district hospital, sub-district hospital and PHC at schematic positions |
| Medical requirements | **Synthetic.** No names or identifiers. Urgency, facility and deadline are operator inputs. |
| Licence | Scenario data CC0. Basemap © OpenStreetMap contributors (ODbL). |
| Retrieval date | n/a (authored) |

The UI labels the geometry as schematic on the map, in the Assumptions & data tab and in each scenario's provenance block.

## Using verified data later

1. Download a J&K or Kupwara extract from PMGSY GeoSadak, or use an OSM extract (for example Geofabrik `northern-zone` clipped with `osmium extract`). Convert it to GeoJSON in EPSG:4326:
   `ogr2ogr -f GeoJSON -t_srs EPSG:4326 roads.geojson <source>`
2. Run the ingest tool:
   ```bash
   python scripts/ingest_roads.py roads.geojson --out network.json --report data-report.md \
     --bbox 74.05,34.40,74.45,34.70 --source "PMGSY GeoSadak J&K, retrieved YYYY-MM-DD"
   ```
   The tool:
   - rejects projected coordinates
   - explodes MultiLineStrings and drops empty, zero-length and self-loop parts
   - snaps endpoints within 15 m
   - maps classes to NH, SH, MDR, ODR or VR
   - reports duplicates, disconnected components and unknown class values
   - writes every transformation into the provenance
3. Inspect `data-report.md`. If several components remain, check the snapping tolerance and any missing links before using the network.
4. Add villages, facilities, depots, machines and synthetic requirements, set blockages, and place the result in `data/scenarios/`. You can also upload it to the S3 assets bucket under `scenarios/`, where it is validated and served without a redeploy.
5. Set `geometry_status` honestly: `verified` only if the geometry was checked against the source; otherwise `partially_verified`.
