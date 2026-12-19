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
