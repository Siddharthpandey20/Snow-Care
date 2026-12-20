# Data provenance and the data gate

This file records what road data was sought, what could be obtained, and what the bundled scenarios use instead. It is meant to be read before the map is trusted for anything.

## Historical anchor

- **Event:** Budnamal, Kupwara, January 2022. Greater Kashmir (Tarique Raheem, 8 January 2022) reported that the **Chowkibal–Budnamal road** had been blocked for a fifth day after heavy snowfall. Villagers carried a woman in labour on a cot through about 3 feet of snow to **Baby Top**, from where she was taken on horseback to **Sub-District Hospital Kralpora**. Residents asked for the Budnamal health sub-centre to be upgraded to a PHC; the Deputy Commissioner of Kupwara confirmed the incident to the paper.
- **Source:** https://www.greaterkashmir.com/health/kupwara-villagers-carry-pregnant-woman-on-cot-to-reach-hospital/
- **Status:** Verified by fetching the article on 2026-12-20, after the host was allowed in the build environment. The first attempt on 2026-12-19 had been blocked by the environment's network policy.
- **Use:** Motivation only. SnowCare does not claim to know the 2022 road geometry, blockage locations or clearance sequence, and it never claims to replay them.

**Context, Kupwara Times (20 November 2020):** "Budnumbal: the unornamented crown of Kupwara", https://www.kupwaratimes.com/budnumbal-the-unornamented-crown-of-kupwara/ (fetched 2026-12-20). The article describes Budnumbal as about **21 km from Chowkibal**, reached by a single-track PMGSY road via Manchatter and Manzpathar, with no mobile network and roughly six months of winter isolation. SnowCare uses this for context and for one length attribute only (see below). It is a news feature, not survey data.

## Road-data sources attempted (2026-12-19 and 2026-12-20, three rounds)

Each source got a bounded attempt (about 30–45 minutes in total for the second round).

| # | Source | Result |
|---|---|---|
| 1 | PMGSY GeoSadak open data, https://geosadak-pmgsy.nic.in/opendata | **Not retrievable.** First attempt: refused by the build environment's network policy. After the host was allowed, two further attempts failed at the site's side (HTTPS: `CONNECT tunnel failed, response 502`; HTTP: no response). A third attempt at 05:37 UTC on 2026-12-20 again returned 502. No format, coverage or attribute inspection was possible. |
| 2 | DataMeet PMGSY, https://github.com/datameet/pmgsy | **Not available.** GitHub reported that the repository was not found or not accessible. |
| 3 | OpenStreetMap (Overpass API), bbox 34.50,74.10,34.66,74.32 | **Not retrievable.** First refused by the network policy; after the host was allowed, the server reset the connection twice, and again on a third attempt at 05:37 UTC on 2026-12-20. |
| 4 | OpenStreetMap raster tiles | Blocked in the build environment only. Tiles load normally in a user's browser and serve only as a basemap. |
| 5 | NIC road-network MapServer (webgis1.nic.in, layer service 14) | **Not retrievable.** After the host was allowed, the TLS connection was reset mid-handshake on every attempt, including the services root. |
| 6 | J&K State GIS portal (stategisportal.nic.in) | **Not retrievable.** No response after the host was allowed. |
| 7 | Survey of India online maps (onlinemaps.surveyofindia.gov.in) | **Not retrievable.** No response. Survey of India data also needs registration and licence review before any reuse. |

**Outcome of rounds 1–3: no authoritative road data was available.** The reconstructed scenarios stay. No geometry was invented to look surveyed, and SnowCare never depends on an external GIS server at runtime. The effort went into showing provenance per attribute instead.

So none of the following could be done with authoritative data: locating the latest J&K extract, checking that Budnamal and its connecting roads are present, and validating geometry, connectivity, CRS and attributes. No unrelated road geometry was substituted silently.

## Round 4: Overture Maps on AWS Open Data (2026-12-20), used for `kupwara-mapped`

| | |
|---|---|
| Source | [Overture Maps Foundation](https://overturemaps.org), release `2026-12-16.0`, read anonymously from the AWS Open Data registry (`s3://overturemaps-us-west-2`). Overture's transportation layer is built from OpenStreetMap and TomTom data. |
| What was taken | `scripts/fetch_overture.py` read only the row groups intersecting `74.02,34.45,74.28,34.56`. It found 1,280 road segments with Overture's own junction (connector) IDs, 41 localities and 21 health places, saved in the committed snapshot `data/sources/overture-kupwara.json` (retrieved 2026-12-20). Scenario builds are offline and deterministic. |
| Licence | Roads and localities ODbL-1.0 (© OpenStreetMap contributors, TomTom, Overture Maps Foundation); places CDLA-Permissive-2.0. These are the licences Overture records per row (`sources[].license`), not an assumption: of the 1,280 road segments, 909 carry `OpenStreetMap (ODbL-1.0)` and 371 `TomTom (ODbL-1.0)` (kept per segment in the snapshot). The two facility records used were re-read from S3 on 2026-12-20: both are `meta` records (Meta record ids 371193559959931 and 133403224002411) licensed `CDLA-Permissive-2.0`. Facility names in the source are not authoritative: "Government Sub District Hospital" lies 0.24 km from the Kralpora locality and is labelled *Sub-District Hospital Kralpora* in the scenario on that basis. Attribution is shown on the map, in the landing-page footer, in exports and in [`CREDITS.md`](../CREDITS.md). |
| Build and validation | `scripts/mapped_network.py` keeps drivable classes inside `74.03,34.455,74.275,34.55` and splits at connectors, so the topology is Overture's, not snapped. It then keeps the largest connected component (19 minor components dropped), prunes dead-end stubs under 800 m that serve no anchor (181), merges same-class chains through degree-2 junctions (349, route lengths unchanged) and drops one parallel duplicate. Villages, facilities and depots are snapped to the nearest junction and **refused beyond 500 m**: the largest snap is 323 m and every distance is listed in the scenario. Finally it checks for one component, no zero-length links and no self-loops. Result: 195 junctions and 256 links (237 km). |
| Class proxy | OSM/Overture class → SnowCare class: trunk→NH, primary→SH, secondary→MDR, tertiary→ODR, unclassified/track→VR. This is a proxy, not the official road classification. |
| Label | `geometry_status: mapped`, with `road_class` and `length_m` marked *mapped* and width, snow depth and status marked *synthetic*. **Never "verified".** |
| What it is not | Not a road-authority dataset (PMGSY GeoSadak / PWD). It is not field-checked, village roads may be missing or misclassified, and nothing in it describes width, snow or winter closure. Budnamal could not be located reliably in the snapshot, so the Budnamal-story scenarios (`kupwara-1m`, `kupwara-2m`, `budnamal-reported-length`) stay schematic, and a national-scale layer is not presented as village-road geometry. |
| Scenario assumptions | The trunk (NH) corridor is assumed open and every other road snow-blocked. Two machines start from assumed depots at Kralpora and Kupwara for a 12 h shift. Eleven synthetic requirements sit at mapped villages, assigned to the mapped Sub-District Hospital Kralpora and District Hospital Kupwara. |

## Terrain on the mapped roads: Copernicus DEM GLO-30 (2026-12-20)

| | |
|---|---|
| Source | Copernicus DEM GLO-30 Public (2021 release) on the AWS Open Data registry (`s3://copernicus-dem-30m`), the one 1°×1° tile `Copernicus_DSM_COG_10_N34_00_E074_00_DEM` (40 MB Cloud Optimized GeoTIFF, read anonymously over HTTPS). |
| Licence | Checked against the licence that ships with the tile (`INFO/eula_F.pdf`, "Licence for the use of the Copernicus WorldDEM-30", instance COP-DEM-GLO-30-F, full, free and open), read on 2026-12-20. It allows free reproduction, distribution and adaptation (Art. 4–5), and it requires the notice for adapted data (Art. 6 b), the no-liability sentence (Art. 6 c) and no implied endorsement (Art. 6 d). The notice is in the scenario provenance, so it appears in the Assumptions panel, the printed report and every export. It is also in the landing-page footer and in [`CREDITS.md`](../CREDITS.md), and the map footer credits it in short. |
| What was taken | `scripts/fetch_dem.py` samples every road link of `kupwara-mapped` every 30 m (bilinear). It applies a 90 m running median and measures the steepest grade over 150 m. It stores, per link, the elevation at both ends, the minimum and maximum, total climb and descent, the steepest grade and a 16-point profile in `data/sources/copdem-kupwara.json`. A hash of each road line is stored too: `build_scenarios.py` refuses to attach terrain to a line that has changed. Result: 256 links, 1,598–2,164 m. The median steepest grade is 4.6 % and the highest 26.4 %. |
| Why grade is not in the time model (decision, 2026-12-20) | Considered and rejected for now, for three measured or checkable reasons. (1) The grades are not road grades: 11 % of links (28 of 256) exceed 10 % over 150 m, 3.9 % exceed 15 % and the steepest is 26.4 %, almost all on village roads. A 30 m surface model on a hillside measures the slope the road crosses, not the cut-and-fill road bed, so a grade term would mostly add noise. (2) No source was found that relates snow-clearing productivity or machine travel speed to grade for these machine classes, and an invented factor would reorder recommendations on unvalidated grounds. (3) The effect it would model is already bounded: the sensitivity check re-ranks with 25 % less capacity and 25 % lower travel speed. What is done instead: when the recommended road has a section of 10 % or more, the recommendation says so, with the source's limits, and points to that check (`rec.steep`). What would justify using it: a surveyed road profile (PWD/BRO, or LiDAR) and recorded clearance times by grade. |
| Sanity check | The District Hospital Kupwara junction samples at 1,622 m, against about 1,615 m commonly quoted for Kupwara town (a plausibility check only, not a survey comparison). |
| Limits | GLO-30 is a **surface** model (trees and buildings included) at 30 m. It cannot resolve hairpins, cuttings or bridges, so the figures are terrain context, not the road's engineered profile. That is why it is **shown, not used**. The clearance-time model ignores grade, and the inspect card says so. No snow, avalanche or slope-stability information is derived from it. |

## What the bundled scenarios use

`backend/src/snowcare/data/scenarios/*.json`, generated deterministically by `scripts/build_scenarios.py`. Five scenarios: `kupwara-1m`, `kupwara-2m`, `budnamal-reported-length` and `control-aligned` on a schematic network, and `kupwara-mapped` on mapped road lines (above).

Every segment carries a `geometry_status` and an `attribute_sources` map, and the UI shows both (inspect card, Assumptions & data → *Provenance by segment*, map footer):

| Label | Meaning | Where it applies |
|---|---|---|
| `verified` | Checked against an authoritative source | **Nothing** in the bundled data |
| `mapped` | Road line, junctions, length and class proxy from third-party mapping (OpenStreetMap / TomTom via Overture) | All of `kupwara-mapped`'s geometry; its widths, snow and status are still `synthetic` |
| `reconstructed` | Follows a published description, but not surveyed | KUP-011 and KUP-012 (Chowkibal–Budnamal): road class (village road), single-track width and closure status follow the two news reports; the 10.5 km lengths in `budnamal-reported-length` follow the reported 21 km |
| `synthetic` | Authored scenario assumption | All other geometry and attributes, all snow depths, machines and requirements |
| `operator` | Set by an operator in this session (edit or condition resolution, with a reason) | Runtime only |
| `observed` | From a field report | Shown on the condition panel, never written into the scenario automatically |

| Property | Value |
|---|---|
| Node positions | Hand-placed in the general Kupwara district area. **Not surveyed.** Place names (Budnamal, Chowkibal, Baby Top, Kralpora) follow the news reports; their positions are illustrative. |
| Segment shape | A deterministic gentle curve between node positions. Unless `length_m` is set, length is computed geodesically from that line. |
| Known distortion | The schematic Chowkibal–Budnamal segments total about 4.3 km against the reported 21 km, so the default scenarios understate that road's clearance effort. `budnamal-reported-length` corrects the length (two machines, 24 h horizon) so the effect can be seen. |
| Facilities | Sub-District Hospital Kralpora (named in the report), a generic community health centre and a generic PHC, all at schematic positions |
| Medical requirements | **Synthetic.** No names or identifiers. Urgency, facility and deadline are operator inputs. |
| Bundled offline copy | `frontend/public/data/kupwara-1m.json` and `kupwara-1m.roads.geojson` (EPSG:4326, provenance in the file) are precached by the service worker, so the map works with no network. |
| Licence | Scenario data CC0. Basemap © OpenStreetMap contributors (ODbL). |

### What the reported length changes (simulated)

`budnamal-reported-length`, baseline vs SnowCare: the baseline restores 5 requirements (4 before their deadline) and leaves 2 unreachable; SnowCare restores 7 (3 before their deadline) and leaves none unreachable. This is a mixed result: one fewer on time. At 21 km the Budnamal route (KUP-004, KUP-011, KUP-012) needs about 1,025 min of serial clearing by the estimate, against an 8 h (480 min) deadline for P-01, so no plan opens it in time. With the schematic 4.3 km road, SnowCare restores P-01 on time in `kupwara-1m`. The length of a single road changes the answer completely. The model is only as good as these assumptions.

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
5. Set `geometry_status` honestly per segment: `verified` only if the geometry was checked against the source, otherwise `reconstructed` or `synthetic`, and fill `attribute_sources` the same way.
