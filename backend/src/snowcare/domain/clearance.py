"""Transparent snow-clearance time model.

    V        = L × W × D                      [m³]
    C_eff    = C × ρ_ref / ρ                  [m³/h]  (throughput is mass-limited)
    T_clear  = V / C_eff × 60                 [min]
    T_travel = route distance / speed         [min]
    T_total  = T_travel + T_setup + T_clear   [min]

C is the machine's capacity at the reference density ρ_ref (settled snow, 300 kg/m³ by default);
ρ is the segment's snow density when known. Rotary blowers are rated by mass (tonnes per hour),
so the same machine moves fewer cubic metres of dense, wind-packed snow than of settled snow.
Each estimate also carries a range: the clearing time recomputed at the low and high ends of the
scenario's density band (200–400 kg/m³ by default, settled to wind-packed snow).

Typical densities (Paterson, The Physics of Glaciers): new snow 50–70 kg/m³ (calm, cold),
damp new snow 100–200, settled 200–300, wind-packed 350–400, firn 400–830.

This is an engineering estimation model with configurable inputs. It is not a
validated prediction of real snow-removal performance: real rates also depend on
ice, gradient, avalanche debris, operator skill and weather, none of which is modelled.
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass

from snowcare.domain.models import PlannerParameters, RoadSegment, SnowClearanceMachine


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


def effective_capacity_m3_per_h(capacity_m3_per_h: float, density_kg_m3: float, reference_kg_m3: float) -> float:
    """Volumetric capacity at a given density, for a machine rated at the reference density."""
    capacity = _require(capacity_m3_per_h, "capacity_m3_per_h", allow_zero=False)
    density = _require(density_kg_m3, "snow_density_kg_m3", allow_zero=False)
    reference = _require(reference_kg_m3, "reference_snow_density_kg_m3", allow_zero=False)
    return capacity * reference / density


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
    snow_density_kg_m3: float
    density_assumed: bool          # True when the segment has no density of its own
    effective_capacity_m3_per_h: float
    capacity_t_per_h: float        # mass throughput implied by C at the reference density
    density_low_kg_m3: float
    density_high_kg_m3: float
    clear_min_low: float           # clearing time at the low end of the density band
    clear_min_high: float          # ... and at the high end
    total_min_low: float
    total_min_high: float

    def to_dict(self) -> dict:
        return {k: (v if isinstance(v, bool) else round(float(v), 3)) for k, v in asdict(self).items()}


def segment_density(segment: RoadSegment, params: PlannerParameters | None) -> tuple[float, bool]:
    """The segment's snow density and whether it is the scenario's assumed reference value."""
    if segment.snow_density_kg_m3 is not None:
        return segment.snow_density_kg_m3, False
    return (params or PlannerParameters()).reference_snow_density_kg_m3, True


def estimate_clearance(
    segment: RoadSegment, machine: SnowClearanceMachine, travel_distance_m: float,
    params: PlannerParameters | None = None,
) -> ClearanceEstimate:
    p = params or PlannerParameters()
    length = segment.effective_length_m
    depth = _require(segment.snow_depth_m, f"snow_depth_m of {segment.id}", allow_zero=True)
    volume = clearance_volume_m3(length, segment.width_m, depth)
    density, assumed = segment_density(segment, p)
    ref = p.reference_snow_density_kg_m3
    cap = effective_capacity_m3_per_h(machine.capacity_m3_per_h, density, ref)
    clear = clearance_minutes(volume, cap)
    lo_d, hi_d = min(p.snow_density_low_kg_m3, density), max(p.snow_density_high_kg_m3, density)
    clear_lo = clearance_minutes(volume, effective_capacity_m3_per_h(machine.capacity_m3_per_h, lo_d, ref))
    clear_hi = clearance_minutes(volume, effective_capacity_m3_per_h(machine.capacity_m3_per_h, hi_d, ref))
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
        snow_density_kg_m3=density,
        density_assumed=assumed,
        effective_capacity_m3_per_h=cap,
        capacity_t_per_h=machine.capacity_m3_per_h * ref / 1000.0,
        density_low_kg_m3=lo_d,
        density_high_kg_m3=hi_d,
        clear_min_low=clear_lo,
        clear_min_high=clear_hi,
        total_min_low=travel + setup + clear_lo,
        total_min_high=travel + setup + clear_hi,
    )
