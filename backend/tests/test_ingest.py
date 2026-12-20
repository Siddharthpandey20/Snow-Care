import importlib.util
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("ingest_roads", Path(__file__).resolve().parents[2] / "scripts" / "ingest_roads.py")
ingest_roads = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ingest_roads)


def line(coords, **props):
    return {"type": "Feature", "properties": props, "geometry": {"type": "LineString", "coordinates": coords}}


def fc(*features, crs=None):
    out = {"type": "FeatureCollection", "features": list(features)}
    if crs:
        out["crs"] = {"type": "name", "properties": {"name": crs}}
    return out


def test_snaps_endpoints_maps_classes_and_reports_components():
    data = fc(
        line([[74.0, 34.5], [74.01, 34.5]], RoadCategory="State Highway", name="A"),
        line([[74.01001, 34.50001], [74.02, 34.51]], RoadCategory="Through Route"),  # snaps to previous end
        line([[75.0, 35.0], [75.01, 35.0]], highway="weird"),  # disconnected, unknown class
    )
    net, rep = ingest_roads.ingest(data, snap_m=15)
    assert rep["segments"] == 3 and rep["components"] == 2
    assert [s["road_class"] for s in net["segments"]] == ["SH", "VR", "VR"]
    assert net["segments"][0]["to_node"] == net["segments"][1]["from_node"]
    assert rep["unknown_class_values"] == {"weird": 1}
    assert all(s["status"] == "open" for s in net["segments"])


def test_rejects_projected_coordinates():
    with pytest.raises(ingest_roads.IngestError, match="reproject"):
        ingest_roads.ingest(fc(line([[350000.0, 3820000.0], [351000.0, 3820000.0]])))
    with pytest.raises(ingest_roads.IngestError, match="reproject"):
        ingest_roads.ingest(fc(line([[74.0, 34.5], [74.01, 34.5]]), crs="urn:ogc:def:crs:EPSG::32643"))


def test_drops_duplicates_zero_length_and_applies_bbox():
    a = line([[74.0, 34.5], [74.01, 34.5]])
    data = fc(a, a, line([[74.0, 34.5], [74.0, 34.5]]), line([[80.0, 20.0], [80.01, 20.0]]))
    net, rep = ingest_roads.ingest(data, bbox=(73.9, 34.4, 74.1, 34.6))
    assert rep["segments"] == 1
    assert rep["dropped_duplicates"] == 1 and rep["outside_bbox"] == 1
    assert rep.get("dropped_short", 0) + rep.get("dropped_zero_length", 0) + rep.get("dropped_loops", 0) >= 1


def test_multilinestring_exploded_and_empty_input_rejected():
    mls = {"type": "Feature", "properties": {"highway": "secondary"},
           "geometry": {"type": "MultiLineString", "coordinates": [[[74.0, 34.5], [74.01, 34.5]], [[74.01, 34.5], [74.02, 34.5]]]}}
    net, rep = ingest_roads.ingest(fc(mls))
    assert rep["segments"] == 2 and {s["road_class"] for s in net["segments"]} == {"MDR"}
    with pytest.raises(ingest_roads.IngestError):
        ingest_roads.ingest(fc())


# ---------------------------------------------------------------- Overture snapshot -> mapped network
def _mapped():
    import importlib
    import sys as _sys

    root = Path(__file__).resolve().parents[2]
    _sys.path.insert(0, str(root / "scripts"))
    return importlib.import_module("mapped_network")


def test_mapped_network_is_connected_deterministic_and_attributed():
    m = _mapped()
    snap = m.load_snapshot()
    assert snap["source"].startswith("Overture Maps Foundation") and "ODbL" in snap["licence"]
    anchors = {"KRL": (74.117958, 34.499684), "KUP": (74.259534, 34.524844)}
    nodes, links, at, report = m.build(snap, anchors)
    nodes2, links2, _, _ = m.build(snap, anchors)
    assert [d["geom"] for d in links] == [d["geom"] for d in links2] and list(nodes) == list(nodes2)
    # one connected component over the kept links
    adj = {n: set() for n in nodes}
    for d in links:
        adj[d["u"]].add(d["v"])
        adj[d["v"]].add(d["u"])
    seen, stack = set(), [next(iter(nodes))]
    while stack:
        n = stack.pop()
        if n not in seen:
            seen.add(n)
            stack.extend(adj[n])
    assert seen == set(nodes)
    assert all(d["u"] != d["v"] and d["len"] >= 1.0 for d in links)
    assert all(any("OpenStreetMap" in s or "TomTom" in s for s in d["sources"]) for d in links)
    assert {d["cls"] for d in links} <= m.DRIVABLE
    assert set(at.values()) <= set(nodes) and max(report["anchor_snap_m"].values()) <= m.ANCHOR_MAX_M
    # every link endpoint coincides with its junction
    for d in links:
        assert d["geom"][0] == [nodes[d["u"]]["lon"], nodes[d["u"]]["lat"]]
        assert d["geom"][-1] == [nodes[d["v"]]["lon"], nodes[d["v"]]["lat"]]


def test_mapped_network_refuses_an_anchor_far_from_any_road():
    m = _mapped()
    with pytest.raises(ValueError, match="nearest mapped junction"):
        m.build(m.load_snapshot(), {"nowhere": (74.03, 34.549)})


def test_cut_returns_the_requested_fraction_of_a_line():
    m = _mapped()
    line = [[74.0, 34.0], [74.01, 34.0], [74.02, 34.0]]
    half = m.cut(line, 0.25, 0.75)
    assert half[0] == [74.005, 34.0] and half[-1] == [74.015, 34.0] and [74.01, 34.0] in half
