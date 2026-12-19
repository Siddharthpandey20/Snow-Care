import math

import pytest

from snowcare.domain.clearance import (
    ClearanceModelError,
    clearance_minutes,
    clearance_volume_m3,
    estimate_clearance,
    travel_minutes,
)
from snowcare.domain.models import RoadSegment, SnowClearanceMachine

from conftest import machine, node, seg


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
