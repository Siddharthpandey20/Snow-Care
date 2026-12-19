"""Transparent snow-clearance time model.

    V        = L × W × D                      [m³]
    T_clear  = V / C × 60                     [min]
    T_travel = route distance / speed         [min]
    T_total  = T_travel + T_setup + T_clear   [min]

This is an engineering estimation model with configurable inputs. It is not a
validated prediction of real snow-removal performance: real rates depend on
snow density, ice, gradient, avalanche debris, operator skill and weather.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass

from snowcare.domain.models import RoadSegment, SnowClearanceMachine


class ClearanceModelError(ValueError):
    """Raised when inputs to the clearance model are missing or invalid."""


def _require(value: float | None, name: str, *, allow_zero: bool) -> float:
    if value is None:
        raise ClearanceModelError(f"{name} is missing")
    if not math.isfinite(value):
        raise ClearanceModelError(f"{name} must be finite")
    if value < 0 or (value == 0 and not allow_zero):
        raise ClearanceModelError(f"{name} must be {'non-negative' if allow_zero else 'positive'}")
    return float(value)


def clearance_volume_m3(length_m: float | None, width_m: float | None, depth_m: float | None) -> float:
    return (
        _require(length_m, "length_m", allow_zero=False)
        * _require(width_m, "width_m", allow_zero=False)
        * _require(depth_m, "snow_depth_m", allow_zero=True)
    )


def clearance_minutes(volume_m3: float, capacity_m3_per_h: float | None) -> float:
    volume = _require(volume_m3, "volume_m3", allow_zero=True)
    capacity = _require(capacity_m3_per_h, "capacity_m3_per_h", allow_zero=False)
    return volume / capacity * 60.0


def travel_minutes(distance_m: float, speed_kmh: float | None) -> float:
    distance = _require(distance_m, "distance_m", allow_zero=True)
    speed = _require(speed_kmh, "speed_kmh", allow_zero=False)
    return distance / 1000.0 / speed * 60.0


@dataclass(frozen=True)
class ClearanceEstimate:
    length_m: float
    width_m: float
    snow_depth_m: float
    volume_m3: float
    capacity_m3_per_h: float
    travel_distance_m: float
    travel_min: float
    setup_min: float
    clear_min: float
    total_min: float

    def to_dict(self) -> dict:
        return {k: round(v, 3) for k, v in asdict(self).items()}


def estimate_clearance(
    segment: RoadSegment, machine: SnowClearanceMachine, travel_distance_m: float
) -> ClearanceEstimate:
    length = segment.effective_length_m
    depth = _require(segment.snow_depth_m, f"snow_depth_m of {segment.id}", allow_zero=True)
    volume = clearance_volume_m3(length, segment.width_m, depth)
    clear = clearance_minutes(volume, machine.capacity_m3_per_h)
    travel = travel_minutes(travel_distance_m, machine.travel_speed_kmh)
    setup = _require(machine.setup_min, "setup_min", allow_zero=True)
    return ClearanceEstimate(
        length_m=length,
        width_m=segment.width_m,
        snow_depth_m=depth,
        volume_m3=volume,
        capacity_m3_per_h=machine.capacity_m3_per_h,
        travel_distance_m=travel_distance_m,
        travel_min=travel,
        setup_min=setup,
        clear_min=clear,
        total_min=travel + setup + clear,
    )
