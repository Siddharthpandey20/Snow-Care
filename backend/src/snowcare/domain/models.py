"""Typed, validated domain models for SnowCare.

Every quantity carries its unit in the field name (``_m``, ``_min``, ``_kmh``,
``_m3_per_h``). Medical records are synthetic by construction: the model has
no field for names, phone numbers or identity documents, and ``synthetic`` is
fixed to ``True``.
"""

from __future__ import annotations

import math
from enum import Enum
from functools import cached_property
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$"


class _Model(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class NodeKind(str, Enum):
    village = "village"
    junction = "junction"
    facility_access = "facility_access"
    depot = "depot"
    endpoint = "endpoint"


class RoadClass(str, Enum):
    """Indian road classification used as a proxy for conventional priority."""

    NH = "NH"  # National highway
    SH = "SH"  # State highway
    MDR = "MDR"  # Major district road
    ODR = "ODR"  # Other district road
    VR = "VR"  # Village road / rural link


class SegmentStatus(str, Enum):
    open = "open"
    blocked = "blocked"
    cleared = "cleared"
    unknown = "unknown"  # passability not known: never treated as open, never planned for clearance
    restricted = "restricted"  # partially passable: usable at reduced speed (see restricted_speed_factor)


class GeometryStatus(str, Enum):
    """How much a segment's line on the map can be trusted."""

    verified = "verified"  # traced from a cited geospatial dataset
    mapped = "mapped"  # traced in an open map dataset (OpenStreetMap/TomTom via Overture); not authority- or field-verified
    reconstructed = "reconstructed"  # a road documented to exist, drawn by hand (not traced)
    synthetic = "synthetic"  # invented for the scenario


class AttributeSource(str, Enum):
    verified = "verified"  # from a cited dataset
    operator = "operator"  # entered or confirmed by an authorised operator
    mapped = "mapped"  # from an open map dataset (OpenStreetMap/TomTom via Overture), not authority-verified
    reconstructed = "reconstructed"  # inferred from documentary sources
    synthetic = "synthetic"  # scenario assumption
    unknown = "unknown"


SEGMENT_ATTRIBUTES = ("road_class", "width_m", "snow_depth_m", "snow_density_kg_m3", "status", "length_m")


class Urgency(str, Enum):
    """Clinician-approved urgency category. Supplied by the operator, never inferred."""

    critical = "critical"
    high = "high"
    moderate = "moderate"


class JourneyType(str, Enum):
    emergency_obstetric = "emergency_obstetric"
    emergency_referral = "emergency_referral"
    dialysis = "dialysis"
    scheduled_treatment = "scheduled_treatment"
    follow_up = "follow_up"


class FacilityKind(str, Enum):
    district_hospital = "district_hospital"
    sub_district_hospital = "sub_district_hospital"
    community_health_centre = "community_health_centre"
    primary_health_centre = "primary_health_centre"


def _check_lon_lat(lon: float, lat: float) -> None:
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise ValueError("coordinates must be finite numbers")
    if not (-180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0):
        raise ValueError(f"coordinate out of WGS84 range: ({lon}, {lat})")


class RoadNode(_Model):
    id: str = Field(pattern=ID_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    kind: NodeKind
    lon: float
    lat: float

    @model_validator(mode="after")
    def _coords(self) -> "RoadNode":
        _check_lon_lat(self.lon, self.lat)
        return self


class SegmentTerrain(_Model):
    """Terrain along a road line from a digital elevation model. Shown to operators; not used in time estimates."""

    elev_from_m: float
    elev_to_m: float
    elev_min_m: float
    elev_max_m: float
    climb_m: float = Field(ge=0)
    descent_m: float = Field(ge=0)
    max_grade_pct: float = Field(ge=0, le=100, description="Steepest grade over 150 m after smoothing")
    profile_m: list[float] = Field(default_factory=list, max_length=64)
    source: str = Field(max_length=200)


class RoadSegment(_Model):
    id: str = Field(pattern=ID_PATTERN)
    name: str | None = Field(default=None, max_length=120)
    from_node: str = Field(pattern=ID_PATTERN)
    to_node: str = Field(pattern=ID_PATTERN)
    geometry: list[tuple[float, float]] = Field(description="WGS84 [lon, lat] vertices")
    road_class: RoadClass
    width_m: float = Field(gt=0, le=40)
    snow_depth_m: float | None = Field(default=None, ge=0, le=15)
    snow_density_kg_m3: float | None = Field(
        default=None, ge=30, le=917,
        description="Bulk snow density; defaults to the scenario's reference density (fresh 50-200, settled 200-300, wind-packed 350-400)",
    )
    status: SegmentStatus
    length_m: float | None = Field(
        default=None, gt=0, description="Defaults to the geodesic length of the geometry"
    )
    geometry_source: str = Field(default="schematic", max_length=200)
    geometry_status: GeometryStatus = GeometryStatus.synthetic
    attribute_sources: dict[str, AttributeSource] = Field(default_factory=dict)
    terrain: SegmentTerrain | None = None

    @field_validator("attribute_sources")
    @classmethod
    def _attr_keys(cls, value: dict[str, AttributeSource]) -> dict[str, AttributeSource]:
        unknown = set(value) - set(SEGMENT_ATTRIBUTES)
        if unknown:
            raise ValueError(f"attribute_sources has unknown keys {sorted(unknown)}")
        return value

    def source_of(self, attribute: str) -> AttributeSource:
        return self.attribute_sources.get(attribute, AttributeSource.synthetic)

    @field_validator("geometry")
    @classmethod
    def _geometry(cls, value: list[tuple[float, float]]) -> list[tuple[float, float]]:
        if len(value) < 2:
            raise ValueError("geometry needs at least two vertices")
        for lon, lat in value:
            _check_lon_lat(lon, lat)
        return value

    @model_validator(mode="after")
    def _consistency(self) -> "RoadSegment":
        if self.from_node == self.to_node:
            raise ValueError("segment must connect two different nodes")
        if self.status == SegmentStatus.blocked and self.snow_depth_m is None:
            raise ValueError(f"blocked segment {self.id} needs snow_depth_m")
        from snowcare.domain.geo import line_length_m

        if line_length_m(self.geometry) <= 0.5:
            raise ValueError(f"segment {self.id} geometry has (near) zero length")
        return self

    @cached_property
    def effective_length_m(self) -> float:
        # Safe to cache: models are frozen, so geometry and length_m cannot change.
        from snowcare.domain.geo import line_length_m

        return self.length_m if self.length_m is not None else line_length_m(self.geometry)


class Village(_Model):
    id: str = Field(pattern=ID_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    node_id: str = Field(pattern=ID_PATTERN)
    notes: str | None = Field(default=None, max_length=500)


class MedicalFacility(_Model):
    id: str = Field(pattern=ID_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    kind: FacilityKind
    node_id: str = Field(pattern=ID_PATTERN)


class MedicalAccessRequirement(_Model):
    """A synthetic, operator-entered need for a journey to a specific facility.

    ``urgency`` and ``facility_id`` are inputs from an authorised human. SnowCare
    never generates them and never recommends a different facility.
    """

    id: str = Field(pattern=ID_PATTERN)
    origin_node: str = Field(pattern=ID_PATTERN)
    urgency: Urgency
    facility_id: str = Field(pattern=ID_PATTERN)
    deadline_min: float = Field(gt=0, le=10080, description="Minutes after scenario start")
    journey_type: JourneyType
    active: bool = True
    notes: str | None = Field(default=None, max_length=300)
    synthetic: Literal[True] = True


class SnowClearanceMachine(_Model):
    id: str = Field(pattern=ID_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    depot_node: str = Field(pattern=ID_PATTERN)
    capacity_m3_per_h: float = Field(
        gt=0, le=20000,
        description="Effective clearance capacity at the scenario's reference snow density. Throughput is treated as mass-limited, so denser snow clears proportionally slower",
    )
    travel_speed_kmh: float = Field(gt=0, le=80, description="Speed on passable roads")
    setup_min: float = Field(default=15, ge=0, le=240, description="Per-segment setup time")
    operating_time_min: float = Field(gt=0, le=1440, description="Shift length from start")
    available: bool = True


class PlannerParameters(_Model):
    patient_travel_speed_kmh: float = Field(default=20, gt=0, le=100)
    urgency_weights: dict[Urgency, float] = Field(
        default_factory=lambda: {Urgency.critical: 10.0, Urgency.high: 5.0, Urgency.moderate: 2.0}
    )
    late_access_value: float = Field(
        default=0.25,
        ge=0,
        le=1,
        description="Share of an urgency weight credited when access is restored after the deadline",
    )
    road_class_priority: list[RoadClass] = Field(
        default_factory=lambda: [RoadClass.NH, RoadClass.SH, RoadClass.MDR, RoadClass.ODR, RoadClass.VR]
    )
    score_tie_tolerance: float = Field(default=1e-6, ge=0, le=1)
    planning_mode: Literal["lookahead", "greedy"] = Field(
        default="lookahead",
        description="lookahead: the top few greedy candidates are compared over the rest of the shift; greedy: highest marginal score",
    )
    restricted_speed_factor: float = Field(
        default=0.4,
        gt=0,
        le=1,
        description="Share of normal speed on a partially passable road, for patient journeys and machine travel",
    )
    reference_snow_density_kg_m3: float = Field(
        default=300, ge=30, le=917, description="Density at which machine capacities are stated (settled snow)"
    )
    snow_density_low_kg_m3: float = Field(default=200, ge=30, le=917, description="Low end of the density band for estimate ranges")
    snow_density_high_kg_m3: float = Field(default=400, ge=30, le=917, description="High end of the density band for estimate ranges")
    observation_fresh_min: float = Field(
        default=120, gt=0, le=10080, description="Field observations up to this age (wall-clock minutes) are fresh"
    )
    observation_stale_min: float = Field(
        default=360, gt=0, le=43200, description="Field observations older than this are stale"
    )

    @model_validator(mode="after")
    def _freshness(self) -> PlannerParameters:
        if self.observation_fresh_min >= self.observation_stale_min:
            raise ValueError("observation_fresh_min must be smaller than observation_stale_min")
        return self

    @field_validator("urgency_weights")
    @classmethod
    def _weights(cls, value: dict[Urgency, float]) -> dict[Urgency, float]:
        missing = set(Urgency) - set(value)
        if missing:
            raise ValueError(f"urgency_weights missing {sorted(m.value for m in missing)}")
        if any((not math.isfinite(w)) or w <= 0 for w in value.values()):
            raise ValueError("urgency weights must be positive finite numbers")
        return value

    @field_validator("road_class_priority")
    @classmethod
    def _priority(cls, value: list[RoadClass]) -> list[RoadClass]:
        if sorted(v.value for v in value) != sorted(c.value for c in RoadClass) or len(value) != len(RoadClass):
            raise ValueError("road_class_priority must list every road class exactly once")
        return value

    def class_rank(self, road_class: RoadClass) -> int:
        return self.road_class_priority.index(road_class)


class Provenance(_Model):
    road_data_source: str
    geometry_status: Literal["verified", "partially_verified", "mapped", "schematic"]
    licence: str
    retrieval_date: str | None = None
    transformations: list[str] = Field(default_factory=list)
    medical_data: str = "Synthetic. No real patient records."
    disclaimer: str


class ScenarioMeta(_Model):
    title: str = Field(min_length=1, max_length=160)
    summary: str = Field(max_length=2000)
    historical_anchor: str | None = Field(default=None, max_length=1000)
    provenance: Provenance


class Scenario(_Model):
    id: str = Field(pattern=ID_PATTERN)
    meta: ScenarioMeta
    nodes: list[RoadNode] = Field(min_length=2)
    segments: list[RoadSegment] = Field(min_length=1)
    villages: list[Village] = Field(default_factory=list)
    facilities: list[MedicalFacility] = Field(default_factory=list)
    requirements: list[MedicalAccessRequirement] = Field(default_factory=list)
    machines: list[SnowClearanceMachine] = Field(min_length=1)
    parameters: PlannerParameters = Field(default_factory=PlannerParameters)

    @model_validator(mode="after")
    def _references(self) -> "Scenario":
        def unique(items: list, label: str) -> set[str]:
            ids = [i.id for i in items]
            dupes = sorted({i for i in ids if ids.count(i) > 1})
            if dupes:
                raise ValueError(f"duplicate {label} ids: {dupes}")
            return set(ids)

        node_ids = unique(self.nodes, "node")
        unique(self.segments, "segment")
        unique(self.villages, "village")
        facility_ids = unique(self.facilities, "facility")
        unique(self.requirements, "requirement")
        unique(self.machines, "machine")

        for s in self.segments:
            for n in (s.from_node, s.to_node):
                if n not in node_ids:
                    raise ValueError(f"segment {s.id} references unknown node {n}")
        for v in self.villages:
            if v.node_id not in node_ids:
                raise ValueError(f"village {v.id} references unknown node {v.node_id}")
        for f in self.facilities:
            if f.node_id not in node_ids:
                raise ValueError(f"facility {f.id} references unknown node {f.node_id}")
        for r in self.requirements:
            if r.origin_node not in node_ids:
                raise ValueError(f"requirement {r.id} references unknown node {r.origin_node}")
            if r.facility_id not in facility_ids:
                raise ValueError(f"requirement {r.id} references unknown facility {r.facility_id}")
        for m in self.machines:
            if m.depot_node not in node_ids:
                raise ValueError(f"machine {m.id} references unknown depot {m.depot_node}")
        return self

    def facility(self, facility_id: str) -> MedicalFacility:
        return next(f for f in self.facilities if f.id == facility_id)
