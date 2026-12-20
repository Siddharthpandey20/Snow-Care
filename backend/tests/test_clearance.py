import math

import pytest
from conftest import machine, node, seg

from snowcare.domain.clearance import (
    ClearanceModelError,
    clearance_minutes,
    clearance_volume_m3,
    estimate_clearance,
    travel_minutes,
)
from snowcare.domain.models import RoadSegment, SnowClearanceMachine


def test_volume_is_length_times_width_times_depth():
    assert clearance_volume_m3(1000, 4, 0.5) == pytest.approx(2000)


def test_clearance_minutes_uses_capacity_per_hour():
    assert clearance_minutes(3000, 1500) == pytest.approx(120)


def test_zero_depth_means_zero_clearing_time_but_setup_still_applies():
    s = RoadSegment.model_validate(seg("z", node("a", 0), node("b", 1), depth=0.0))
    m = SnowClearanceMachine.model_validate(machine(setup=12))
    est = estimate_clearance(s, m, 0)
    assert est.clear_min == 0 and est.volume_m3 == 0
    assert est.total_min == pytest.approx(12)


def test_extreme_depth_is_finite_and_large():
    s = RoadSegment.model_validate(seg("x", node("a", 0), node("b", 1), depth=12.0, width=8))
    m = SnowClearanceMachine.model_validate(machine(capacity=500))
    est = estimate_clearance(s, m, 0)
    assert math.isfinite(est.total_min)
    assert est.clear_min > 24 * 60  # more than a day: correctly reported, not clipped


def test_total_is_travel_plus_setup_plus_clear():
    s = RoadSegment.model_validate(seg("t", node("a", 0), node("b", 1), depth=0.5, width=4))
    m = SnowClearanceMachine.model_validate(machine(capacity=3000, speed=30, setup=10))
    est = estimate_clearance(s, m, travel_distance_m=5000)
    assert est.travel_min == pytest.approx(10)
    assert est.total_min == pytest.approx(est.travel_min + est.setup_min + est.clear_min)
    expected_clear = s.effective_length_m * 4 * 0.5 / 3000 * 60
    assert est.clear_min == pytest.approx(expected_clear)


@pytest.mark.parametrize("capacity", [0, -5, None, float("nan"), float("inf")])
def test_invalid_capacity_is_rejected_by_model(capacity):
    with pytest.raises(ClearanceModelError):
        clearance_minutes(100, capacity)


@pytest.mark.parametrize("capacity", [0, -1])
def test_invalid_machine_capacity_rejected_at_validation(capacity):
    with pytest.raises(ValueError):
        SnowClearanceMachine.model_validate(machine(capacity=capacity))


def test_missing_depth_rejected():
    with pytest.raises(ClearanceModelError):
        clearance_volume_m3(100, 4, None)


def test_travel_minutes_rejects_zero_speed():
    with pytest.raises(ClearanceModelError):
        travel_minutes(1000, 0)


# ------------------------------------------------------------------ snow density (mass-limited throughput)
from snowcare.domain.clearance import effective_capacity_m3_per_h  # noqa: E402
from snowcare.domain.models import PlannerParameters  # noqa: E402


def test_reference_density_leaves_the_estimate_unchanged():
    s = RoadSegment.model_validate(seg("t", node("a", 0), node("b", 1), depth=0.5, width=4))
    m = SnowClearanceMachine.model_validate(machine(capacity=3000))
    est = estimate_clearance(s, m, 0)
    assert est.density_assumed and est.snow_density_kg_m3 == 300
    assert est.effective_capacity_m3_per_h == pytest.approx(3000)
    assert est.clear_min == pytest.approx(s.effective_length_m * 4 * 0.5 / 3000 * 60)
    assert est.capacity_t_per_h == pytest.approx(900)  # 3000 m3/h of 300 kg/m3 snow


def test_denser_snow_clears_proportionally_slower():
    base = seg("t", node("a", 0), node("b", 1), depth=0.5, width=4)
    m = SnowClearanceMachine.model_validate(machine(capacity=3000))
    settled = estimate_clearance(RoadSegment.model_validate(base), m, 0)
    packed = estimate_clearance(RoadSegment.model_validate({**base, "snow_density_kg_m3": 400}), m, 0)
    assert not packed.density_assumed
    assert packed.clear_min == pytest.approx(settled.clear_min * 400 / 300)
    assert effective_capacity_m3_per_h(3000, 600, 300) == pytest.approx(1500)


def test_estimate_range_brackets_the_point_estimate():
    s = RoadSegment.model_validate(seg("t", node("a", 0), node("b", 1), depth=0.5, width=4))
    m = SnowClearanceMachine.model_validate(machine(capacity=3000))
    est = estimate_clearance(s, m, 2000)
    assert est.clear_min_low < est.clear_min < est.clear_min_high
    assert est.clear_min_low == pytest.approx(est.clear_min * 200 / 300)
    assert est.clear_min_high == pytest.approx(est.clear_min * 400 / 300)
    assert est.total_min_high - est.total_min == pytest.approx(est.clear_min_high - est.clear_min)


def test_density_outside_the_band_widens_the_range_to_include_it():
    s = RoadSegment.model_validate({**seg("t", node("a", 0), node("b", 1)), "snow_density_kg_m3": 550})
    m = SnowClearanceMachine.model_validate(machine())
    est = estimate_clearance(s, m, 0, PlannerParameters())
    assert est.density_high_kg_m3 == 550 and est.clear_min_high == pytest.approx(est.clear_min)


@pytest.mark.parametrize("density", [0, 10, 1000])
def test_implausible_density_is_rejected(density):
    with pytest.raises(ValueError):
        RoadSegment.model_validate({**seg("t", node("a", 0), node("b", 1)), "snow_density_kg_m3": density})


def test_planner_uses_segment_density(chain):
    from snowcare.domain.network import RoadNetwork
    from snowcare.domain.planner import Policy, evaluate_candidates, initial_state

    def first(sc):
        net = RoadNetwork(sc)
        return evaluate_candidates(sc, net, initial_state(sc, net), "M1", Policy.snowcare).best

    base = first(chain)
    data = chain.model_dump(mode="json")
    for s in data["segments"]:
        if s["id"] == base.segment_id:
            s["snow_density_kg_m3"] = 450
    dense = first(type(chain).model_validate(data))
    assert dense.segment_id == base.segment_id
    assert dense.estimate["clear_min"] == pytest.approx(base.estimate["clear_min"] * 450 / 300, rel=1e-3)
    assert dense.finish_time_min > base.finish_time_min
