"""Field road-condition observations: append-only evidence, never automatic truth.

A field worker may report a road condition while offline; the report reaches
the server later. SnowCare therefore treats every observation as a dated
piece of evidence:

* observations are append-only and identified by a client-generated UUID, so
  a retried upload can never create a duplicate;
* the planner's road status only changes when an authorised operator
  resolves it (see ``SessionEngine.resolve_condition``);
* every observation has an age, and an old report is shown as stale rather
  than as the current state of the road;
* disagreeing reports are kept side by side and flagged for an operator.

Confidence categories here are explicit rules, not calibrated probabilities.
"""

from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Collection, Iterable
from datetime import datetime, timedelta, timezone
from enum import Enum

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from snowcare.domain.models import ID_PATTERN, PlannerParameters

UUID_PATTERN = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
REPORTER_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9\-]{2,31}$"
MAX_CLOCK_SKEW = timedelta(minutes=10)
MAX_BATCH = 50

# Free-text notes must not carry personal identifiers. These patterns catch the
# obvious cases (phone / Aadhaar-like digit runs, PAN format); they are a guard,
# not a guarantee, and the UI tells reporters not to enter personal details.
_DIGIT_RUN = re.compile(r"\d[\d\s\-]{8,}\d")
_PAN = re.compile(r"\b[A-Z]{5}[0-9]{4}[A-Z]\b")


class RoadCondition(str, Enum):
    blocked = "blocked"
    partially_passable = "partially_passable"
    passable = "passable"
    unknown = "unknown"


class DepthRange(str, Enum):
    """Approximate snow depth on the carriageway, in centimetres."""

    d0_15 = "0-15"
    d15_30 = "15-30"
    d30_60 = "30-60"
    d60_100 = "60-100"
    d100_plus = "100+"


DEPTH_RANGE_M: dict[DepthRange, tuple[float, float | None]] = {
    DepthRange.d0_15: (0.0, 0.15),
    DepthRange.d15_30: (0.15, 0.30),
    DepthRange.d30_60: (0.30, 0.60),
    DepthRange.d60_100: (0.60, 1.00),
    DepthRange.d100_plus: (1.00, None),
}


class MachinePassable(str, Enum):
    yes = "yes"
    no = "no"
    unknown = "unknown"


class SourceType(str, Enum):
    field_device = "field_device"
    operator_entry = "operator_entry"
    scenario_fixture = "scenario_fixture"


class Freshness(str, Enum):
    fresh = "fresh"
    aging = "aging"
    stale = "stale"


class Confidence(str, Enum):
    high = "high"
    medium = "medium"
    low = "low"
    none = "none"


class Hazard(str, Enum):
    """Hazards a crew can mark with one tap (no typing). Evidence for the operator; never changes the plan by itself."""

    drift = "drift"
    ice = "ice"
    avalanche_risk = "avalanche_risk"
    rock_or_tree_fall = "rock_or_tree_fall"
    vehicle_stuck = "vehicle_stuck"
    water_on_road = "water_on_road"


class ObservationIn(BaseModel):
    """What a device submits. ``id`` is generated on the device and is the idempotency key."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(pattern=UUID_PATTERN)
    segment_id: str = Field(pattern=ID_PATTERN)
    condition: RoadCondition
    snow_depth_range: DepthRange | None = None
    machine_passable: MachinePassable = MachinePassable.unknown
    note: str | None = Field(default=None, max_length=200)
    hazards: tuple[Hazard, ...] = Field(default=(), max_length=len(Hazard))
    reporter_id: str = Field(pattern=REPORTER_PATTERN, description="Non-personal device/crew code")
    observed_at: datetime = Field(description="When the road was seen (device clock)")
    created_at: datetime = Field(description="When the record was created on the device")
    source_type: SourceType = SourceType.field_device

    @field_validator("observed_at", "created_at")
    @classmethod
    def _aware(cls, v: datetime) -> datetime:
        if v.tzinfo is None:
            raise ValueError("timestamps must include a timezone offset")
        return v.astimezone(timezone.utc)

    @field_validator("note")
    @classmethod
    def _note(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if _DIGIT_RUN.search(v) or _PAN.search(v):
            raise ValueError("note looks like it contains a phone number or ID number; remove personal details")
        return v or None

    @field_validator("hazards")
    @classmethod
    def _hazards(cls, v: tuple[Hazard, ...]) -> tuple[Hazard, ...]:
        return tuple(sorted(set(v), key=lambda h: h.value))  # order and repeats carry no meaning

    @model_validator(mode="after")
    def _order(self) -> ObservationIn:
        if self.created_at + MAX_CLOCK_SKEW < self.observed_at:
            raise ValueError("observed_at cannot be after created_at")
        return self

    def payload_hash(self) -> str:
        data = self.model_dump(mode="json")
        if not data["hazards"]:
            del data["hazards"]  # reports without hazards hash exactly as before the field existed
        canonical = json.dumps(data, sort_keys=True, separators=(",", ":"))
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


class StoredObservation(ObservationIn):
    session_id: str
    received_at: datetime
    sync_state: str = "synced"
    field_link_id: str | None = None  # the field link it arrived through, if any

    def submitted(self) -> ObservationIn:
        return ObservationIn.model_validate(
            self.model_dump(exclude={"session_id", "received_at", "sync_state", "field_link_id"}))


def implied_state(obs: ObservationIn) -> str:
    """Coarse passability implied by a report: passable | blocked | restricted | unknown."""
    if obs.condition == RoadCondition.passable:
        return "passable"
    if obs.condition == RoadCondition.blocked:
        return "blocked"
    if obs.condition == RoadCondition.partially_passable:
        return "restricted"
    return "unknown"


def planning_state(runtime_status: str) -> str:
    if runtime_status in ("open", "cleared"):
        return "passable"
    if runtime_status == "restricted":
        return "restricted"
    if runtime_status in ("blocked", "in_progress"):
        return "blocked"
    return "unknown"


def freshness(age_min: float, params: PlannerParameters) -> Freshness:
    if age_min <= params.observation_fresh_min:
        return Freshness.fresh
    if age_min <= params.observation_stale_min:
        return Freshness.aging
    return Freshness.stale


class Resolution(BaseModel):
    """An operator's decision about a segment's condition."""

    segment_id: str
    status: str
    snow_depth_m: float | None = None
    reason: str
    observation_ids: list[str] = Field(default_factory=list)
    resolved_at: datetime


class ObservationBrief(BaseModel):
    id: str
    condition: RoadCondition
    implied: str
    observed_at: datetime
    age_min: float
    freshness: Freshness
    reporter_id: str
    snow_depth_range: DepthRange | None
    machine_passable: MachinePassable
    note: str | None
    hazards: list[Hazard] = Field(default_factory=list)


class SegmentCondition(BaseModel):
    """Rule-based condition summary for one segment."""

    segment_id: str
    planning_status: str
    observations: int
    latest: ObservationBrief | None = None
    conflicting: list[ObservationBrief] = Field(default_factory=list)
    conflict: bool = False
    contradicts_plan: bool = False
    needs_review: bool = False
    stale: bool = False
    confidence: Confidence
    category: str
    explanation: str
    resolved: Resolution | None = None


def _brief(o: ObservationIn, now: datetime, params: PlannerParameters) -> ObservationBrief:
    age = max(0.0, (now - o.observed_at).total_seconds() / 60.0)
    return ObservationBrief(
        id=o.id,
        condition=o.condition,
        implied=implied_state(o),
        observed_at=o.observed_at,
        # Whole minutes: the view must not change every few seconds, or a phone asking again never gets a 304
        # (ETag revalidation) and re-downloads the road picture. Freshness below uses the exact age.
        age_min=float(int(age)),
        freshness=freshness(age, params),
        reporter_id=o.reporter_id,
        snow_depth_range=o.snow_depth_range,
        machine_passable=o.machine_passable,
        note=o.note,
        hazards=list(o.hazards),
    )


def summarise_segment(
    segment_id: str,
    runtime_status: str,
    observations: Iterable[ObservationIn],
    params: PlannerParameters,
    now: datetime,
    resolution: Resolution | None = None,
) -> SegmentCondition:
    obs = sorted(observations, key=lambda o: (o.observed_at, o.id))
    plan = planning_state(runtime_status)
    briefs = [_brief(o, now, params) for o in obs]
    # Reports the operator has already considered (observed at or before a resolution) are history.
    open_briefs = [b for b in briefs if resolution is None or b.observed_at > resolution.resolved_at]
    current = [b for b in open_briefs if b.freshness != Freshness.stale]
    latest = briefs[-1] if briefs else None

    states = {b.implied for b in current}
    conflict = "passable" in states and "blocked" in states
    conflicting = [b for b in current if b.implied in ("passable", "blocked")] if conflict else []
    informative = [b for b in current if b.implied != "unknown"]
    contradicts = bool(informative) and informative[-1].implied != plan and plan != "unknown"
    needs_review = conflict or contradicts

    if runtime_status == "unknown":
        confidence, category = Confidence.none, "unknown"
        why = "Passability is unknown. SnowCare treats this road as impassable and will not plan work on it until it is assessed."
    elif conflict:
        confidence, category = Confidence.low, "conflicting"
        why = f"{len(conflicting)} recent field reports disagree. An operator must resolve the condition."
    elif contradicts:
        confidence, category = Confidence.low, "contradicted"
        why = (
            f"The latest recent field report says {informative[-1].condition.value.replace('_', ' ')}, "
            f"but the plan treats the road as {plan}. An operator must review it."
        )
    elif latest is None:
        if resolution is not None:
            confidence, category = Confidence.medium, "operator_resolved"
            why = "Condition set by an operator; no field report yet."
        else:
            confidence, category = Confidence.low, "unobserved"
            why = "No field report. Status is a scenario assumption."
    elif latest.freshness == Freshness.stale:
        confidence, category = Confidence.low, "stale"
        why = f"Latest field report is {latest.age_min / 60:.1f} h old (stale). It is not treated as the current condition."
    elif latest.implied == "unknown":
        confidence, category = Confidence.low, "reported_unknown"
        why = "The latest field report could not determine the condition."
    elif latest.freshness == Freshness.aging:
        confidence, category = Confidence.medium, "observed_aging"
        why = f"A field report from {latest.age_min / 60:.1f} h ago agrees with the plan."
    elif resolution is not None and latest.observed_at <= resolution.resolved_at:
        confidence, category = Confidence.medium, "operator_resolved"
        why = "Condition set by an operator after reviewing field reports."
    else:
        confidence, category = Confidence.high, "observed_fresh"
        why = f"A field report from {latest.age_min:.0f} min ago agrees with the plan."

    return SegmentCondition(
        segment_id=segment_id,
        planning_status=runtime_status,
        observations=len(briefs),
        latest=latest,
        conflicting=conflicting,
        conflict=conflict,
        contradicts_plan=contradicts,
        needs_review=needs_review,
        stale=latest is not None and latest.freshness == Freshness.stale,
        confidence=confidence,
        category=category,
        explanation=why,
        resolved=resolution,
    )


def summarise(
    statuses: dict[str, str],
    observations: Iterable[ObservationIn],
    params: PlannerParameters,
    now: datetime,
    resolutions: dict[str, Resolution] | None = None,
) -> dict[str, SegmentCondition]:
    resolutions = resolutions or {}
    by_seg: dict[str, list[ObservationIn]] = {}
    for o in observations:
        by_seg.setdefault(o.segment_id, []).append(o)
    return {
        seg: summarise_segment(seg, st, by_seg.get(seg, []), params, now, resolutions.get(seg))
        for seg, st in sorted(statuses.items())
    }


def review_segments(summaries: dict[str, SegmentCondition], segment_ids: Collection[str]) -> list[str]:
    """Segments among ``segment_ids`` whose condition an operator must review first."""
    return sorted(s for s in set(segment_ids) if s in summaries and summaries[s].needs_review)


def overview(summaries: dict[str, SegmentCondition]) -> dict[str, int]:
    vals = list(summaries.values())
    return {
        "observed_segments": sum(1 for v in vals if v.observations > 0),
        "stale": sum(1 for v in vals if v.stale),
        "conflicting": sum(1 for v in vals if v.conflict),
        "needs_review": sum(1 for v in vals if v.needs_review),
        "unknown": sum(1 for v in vals if v.planning_status == "unknown"),
    }
