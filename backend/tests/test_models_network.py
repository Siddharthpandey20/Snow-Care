import pytest
from pydantic import ValidationError

from snowcare.domain.models import RoadSegment, Scenario
from snowcare.domain.network import NetworkValidationError, RoadNetwork

from conftest import build, machine, node, req, seg


def test_geometry_needs_two_vertices():
    s = seg("s", node("a", 0), node("b", 1))
    s["geometry"] = s["geometry"][:1]
    with pytest.raises(ValidationError):
        RoadSegment.model_validate(s)


def test_geometry_out_of_range_rejected():
    s = seg("s", node("a", 0), node("b", 1))
    s["geometry"] = [[200.0, 34.5], [74.0, 34.5]]
    with pytest.raises(ValidationError):
        RoadSegment.model_validate(s)


def test_zero_length_geometry_rejected():
    a = node("a", 0)
    s = seg("s", a, node("b", 1))
    s["geometry"] = [[a["lon"], a["lat"]], [a["lon"], a["lat"]]]
    with pytest.raises(ValidationError):
        RoadSegment.model_validate(s)


def test_self_loop_rejected():
    a = node("a", 0)
    s = seg("s", a, node("b", 1))
    s["to_node"] = "a"
    with pytest.raises(ValidationError):
        RoadSegment.model_validate(s)


def test_blocked_segment_requires_depth():
    s = seg("s", node("a", 0), node("b", 1))
    s["snow_depth_m"] = None
    with pytest.raises(ValidationError):
        RoadSegment.model_validate(s)


def test_geometry_far_from_nodes_rejected():
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    s = seg("s1", D, H, blocked=False)
    s["geometry"] = [[75.0, 35.0], [75.01, 35.0]]
    sc = build([D, H], [s], machines=[machine()])
    with pytest.raises(NetworkValidationError):
        RoadNetwork(sc)


def test_unknown_references_rejected():
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    with pytest.raises(ValidationError):
        build([D, H], [seg("s1", D, H)], machines=[machine(depot="NOPE")])
    with pytest.raises(ValidationError):
        build([D, H], [seg("s1", D, H)], machines=[machine()], requirements=[req("P1", "D", facility="F-X")])


def test_duplicate_ids_rejected():
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    with pytest.raises(ValidationError):
        build([D, H], [seg("s1", D, H), seg("s1", H, D)], machines=[machine()])


def test_requirement_cannot_carry_personal_fields():
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    r = req("P1", "D")
    r["name"] = "Real Person"
    with pytest.raises(ValidationError):
        build([D, H], [seg("s1", D, H)], machines=[machine()], requirements=[r])


def test_requirement_is_always_synthetic():
    D, H = node("D", 0), node("H", 1, kind="facility_access")
    r = req("P1", "D")
    r["synthetic"] = False
    with pytest.raises(ValidationError):
        build([D, H], [seg("s1", D, H)], machines=[machine()], requirements=[r])


def test_routing_respects_passability(chain: Scenario):
    net = RoadNetwork(chain)
    assert net.shortest_route("D", "V", {"s1"}) is None
    route = net.shortest_route("D", "V", {"s1", "s2", "s3"})
    assert route.segment_ids == ("s1", "s2", "s3")
    assert route.distance_m == pytest.approx(sum(s.effective_length_m for s in chain.segments))


def test_parallel_segments_are_distinct_and_cheapest_is_used():
    A, B = node("A", 0), node("B", 1)
    long = seg("long", A, B, blocked=False)
    long["geometry"] = [[A["lon"], A["lat"]], [A["lon"] + 0.005, A["lat"] + 0.01], [B["lon"], B["lat"]]]
    short = seg("short", A, B, blocked=False)
    H = node("H", 2, kind="facility_access")
    sc = build([A, B, H], [long, short, seg("h", B, H, blocked=False)], machines=[machine(depot="A")])
    net = RoadNetwork(sc)
    assert net.shortest_route("A", "B", {"long", "short"}).segment_ids == ("short",)
    assert net.shortest_route("A", "B", {"long"}).segment_ids == ("long",)


def test_report_flags_disconnected_components():
    D, H, X, Y = node("D", 0), node("H", 1, kind="facility_access"), node("X", 5), node("Y", 6)
    sc = build([D, H, X, Y], [seg("a", D, H), seg("b", X, Y)], machines=[machine()])
    rep = RoadNetwork(sc).report()
    assert rep.components == 2 and rep.segments == 2
