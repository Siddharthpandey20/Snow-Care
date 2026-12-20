"""Candidate generation and ranking for the next clearance action.

Two policies share every input, every feasibility rule and the same time
model. They differ only in how feasible candidates are ranked:

* ``baseline``  – conventional fixed priority: road class first (configured
  hierarchy), then shortest machine travel time, then segment ID.
* ``snowcare``  – medical-access-aware greedy: the sum over affected patients
  of (urgency weight × deadline factor) / hours of operational time until that
  patient's route is open. Ties fall back to road class.

Neither policy claims global optimality. Both re-evaluate from scratch after
every completed clearance.
"""

from __future__ import annotations

import math
from collections.abc import Collection, Mapping
from enum import Enum
from functools import lru_cache

from pydantic import BaseModel, Field

from snowcare.domain.clearance import (
    ClearanceEstimate,
    effective_capacity_m3_per_h,
    estimate_clearance,
    segment_density,
    travel_minutes,
)
from snowcare.domain.models import MedicalAccessRequirement, Scenario, SegmentStatus, Urgency
from snowcare.domain.network import RoadNetwork, Route

EPS = 1e-9



@lru_cache(maxsize=65536)
def _work_min(length_m: float, width_m: float, depth_m: float | None, capacity: float, setup_min: float) -> float:
    # capacity here is the effective (density-adjusted) volumetric capacity
    """Setup + clearing minutes. A pure function of numbers, so caching it can never go stale."""
    from snowcare.domain.clearance import clearance_minutes, clearance_volume_m3

    if depth_m is None:
        raise ValueError("snow depth missing")
    return setup_min + clearance_minutes(clearance_volume_m3(length_m, width_m, depth_m), capacity)


@lru_cache(maxsize=65536)
def _travel_min(distance_m: float, speed_kmh: float) -> float:
    return travel_minutes(distance_m, speed_kmh)

class Policy(str, Enum):
    baseline = "baseline"
    snowcare = "snowcare"
    lookahead = "lookahead"  # SnowCare greedy with a one-decision rollout over the rest of the shift


class RuntimeStatus(str, Enum):
    open = "open"
    blocked = "blocked"
    in_progress = "in_progress"
    cleared = "cleared"
    unknown = "unknown"  # never routed over, never planned for clearance
    restricted = "restricted"  # partially passable: routed over at reduced speed, not a clearance candidate


class ReasonCode(str, Enum):
    """Explicit, computed reasons attached to candidates. Never free-form model output."""

    RESTORES_ROUTE = "RESTORES_ROUTE"  # restores a previously unreachable patient-to-facility route
    BEFORE_DEADLINE = "BEFORE_DEADLINE"  # a restored patient is estimated to arrive before the deadline
    HIGHEST_BENEFIT = "HIGHEST_BENEFIT"  # highest marginal time-critical access benefit per operating hour
    ADVANCES_RESTORATION = "ADVANCES_RESTORATION"  # first step of a multi-clearance restoration route
    LOWEST_COST = "LOWEST_COST"  # lowest travel + clearance time among feasible candidates
    NO_COMPLETE_ROUTE = "NO_COMPLETE_ROUTE"  # does not by itself restore a complete route
    LOWER_BENEFIT = "LOWER_BENEFIT"  # lower incremental benefit than the top candidate
    TIE_BROKEN = "TIE_BROKEN"  # same benefit as a better-ranked candidate; tie broken by road class / time
    ROAD_CLASS_ORDER = "ROAD_CLASS_ORDER"  # ordered by road class (baseline or no-benefit fallback)
    UNREACHABLE = "UNREACHABLE"  # no passable route from the machine
    EXCEEDS_SHIFT = "EXCEEDS_SHIFT"
    REJECTED = "REJECTED"
    INSUFFICIENT_DATA = "INSUFFICIENT_DATA"
    MACHINE_UNAVAILABLE = "MACHINE_UNAVAILABLE"
    LOOKAHEAD_BEST = "LOOKAHEAD_BEST"  # best whole-shift outcome among the top candidates (shift lookahead)
    LOOKAHEAD_LOWER = "LOOKAHEAD_LOWER"  # higher immediate score, but a worse whole-shift outcome


REASON_TEXT: dict[str, str] = {
    "RESTORES_ROUTE": "Restores a previously unreachable medical route",
    "BEFORE_DEADLINE": "Improves access before a required deadline",
    "HIGHEST_BENEFIT": "Highest marginal time-critical access benefit",
    "ADVANCES_RESTORATION": "First step of a multi-clearance restoration route",
    "LOWEST_COST": "Lower travel and clearance cost",
    "NO_COMPLETE_ROUTE": "Does not currently restore a complete patient-to-facility route",
    "LOWER_BENEFIT": "Lower incremental benefit",
    "TIE_BROKEN": "Same benefit; tie broken by road class, then time",
    "ROAD_CLASS_ORDER": "Ordered by road class",
    "UNREACHABLE": "Unreachable by the available machine",
    "EXCEEDS_SHIFT": "Cannot finish within the machine's shift",
    "REJECTED": "Rejected by the operator at this decision",
    "INSUFFICIENT_DATA": "Insufficient input data",
    "MACHINE_UNAVAILABLE": "Machine unavailable",
    "LOOKAHEAD_BEST": "Best outcome over the rest of the shift among the top candidates",
    "LOOKAHEAD_LOWER": "Higher immediate score, but a worse outcome over the shift",
}


PASSABLE = {RuntimeStatus.open.value, RuntimeStatus.cleared.value, RuntimeStatus.restricted.value}


class PassableSet(frozenset):
    """Passable segment IDs, plus the speed factor of those that are only partially passable.

    Routing divides a slow segment's length by its factor, so route "distances" are time-equivalent and
    every travel-time formula stays unchanged. A union with other segments (in-progress or hypothetically
    cleared ones) drops them from ``slow``: once cleared, a road is driven at normal speed.
    """

    slow: dict[str, float]

    def __new__(cls, ids, slow: dict[str, float] | None = None):
        obj = super().__new__(cls, ids)
        obj.slow = {k: v for k, v in (slow or {}).items() if k in obj}
        return obj

    def __or__(self, other):  # type: ignore[override]
        other = set(other)
        return PassableSet(set(self) | other, {k: v for k, v in self.slow.items() if k not in other})

    __ror__ = __or__


# --------------------------------------------------------------------- state
class MachineState(BaseModel):
    machine_id: str
    node: str
    clock_min: float = 0.0
    busy_min: float = 0.0
    travel_min: float = 0.0
    work_min: float = 0.0  # setup + clearing
    action_id: str | None = None
    available: bool = True


class AccessRecord(BaseModel):
    requirement_id: str
    accessible: bool
    initially_accessible: bool
    access_time_min: float | None = None
    patient_travel_min: float | None = None
    arrival_min: float | None = None
    meets_deadline: bool | None = None
    route_segment_ids: list[str] = Field(default_factory=list)
    restored_by_action: str | None = None


class Beneficiary(BaseModel):
    requirement_id: str
    urgency: Urgency
    facility_id: str
    deadline_min: float
    restores_now: bool
    remaining_clearances: list[str]
    # Blocked segments the machine must clear only to *reach* the patient's road (not on the patient's route).
    access_clearances: list[str] = Field(default_factory=list)
    est_access_time_min: float
    est_arrival_min: float
    meets_deadline: bool
    value: float
    rate_per_hour: float
    only_restoring_option: bool = False
    origin_node: str = ""
    facility_node: str = ""
    route_segment_ids: list[str] = Field(default_factory=list)
    patient_travel_min: float = 0.0


class ClearanceAction(BaseModel):
    id: str | None = None
    candidate_id: str
    policy: Policy
    machine_id: str
    segment_id: str
    start_node: str
    approach_node: str
    end_node: str
    route_node_ids: list[str]
    route_segment_ids: list[str]
    estimate: dict
    start_time_min: float
    finish_time_min: float
    beneficiaries: list[Beneficiary] = Field(default_factory=list)
    score: float = 0.0
    rank: int | None = None
    fallback: bool = False
    explanation: str = ""
    status: str = "proposed"
    override_reason: str | None = None
    recommended_candidate_id: str | None = None
    actual_total_min: float | None = None
    reason_codes: list[ReasonCode] = Field(default_factory=list)
    not_selected: str | None = None


class InfeasibleCandidate(BaseModel):
    segment_id: str
    reason: str
    code: ReasonCode | None = None
    # For UNREACHABLE: the blocked segments on this machine's cheapest way to the segment.
    prerequisites: list[str] = Field(default_factory=list)
    # For EXCEEDS_SHIFT: when the work would finish and when the shift ends (minutes), so clients can localise.
    finish_min: float | None = None
    shift_end_min: float | None = None


class DataGap(BaseModel):
    """A segment of unknown condition that could matter for unmet medical access."""

    segment_id: str
    requirement_ids: list[str]
    reason: str


class OptionValue(BaseModel):
    segment_id: str
    greedy_rank: int  # 1 = highest marginal score
    weighted_access: float
    time_critical_on_time: int
    restored: int


class Selection(BaseModel):
    """How the first-ranked action was chosen when a shift lookahead was used."""

    method: str = "lookahead"
    greedy_top: str
    chosen: str
    options: list[OptionValue]


class CandidateSet(BaseModel):
    machine_id: str
    policy: Policy
    clock_min: float
    feasible: list[ClearanceAction]
    infeasible: list[InfeasibleCandidate]
    medical_benefit_available: bool = False
    data_gaps: list[DataGap] = Field(default_factory=list)
    selection: Selection | None = None  # set when the order was decided by a shift lookahead

    @property
    def best(self) -> ClearanceAction | None:
        return self.feasible[0] if self.feasible else None


class PlanState(BaseModel):
    status: dict[str, RuntimeStatus]
    machines: dict[str, MachineState]
    access: dict[str, AccessRecord]
    in_progress_finish: dict[str, float] = Field(default_factory=dict)
    cleared_at: dict[str, float] = Field(default_factory=dict)

    restricted_speed_factor: float = 0.4

    def passable(self) -> PassableSet:
        ids = {k for k, v in self.status.items() if v.value in PASSABLE}
        slow = {k: self.restricted_speed_factor for k, v in self.status.items() if v == RuntimeStatus.restricted}
        return PassableSet(ids, slow)

    def in_progress(self) -> set[str]:
        return {k for k, v in self.status.items() if v == RuntimeStatus.in_progress}


# --------------------------------------------------------------------- helpers
def active_requirements(scenario: Scenario) -> list[MedicalAccessRequirement]:
    return sorted((r for r in scenario.requirements if r.active), key=lambda r: r.id)


def _facility_node(scenario: Scenario, req: MedicalAccessRequirement) -> str:
    return scenario.facility(req.facility_id).node_id


def requirement_routes(
    scenario: Scenario, network: RoadNetwork, passable: Collection[str]
) -> dict[str, Route | None]:
    """Shortest passable route from each active requirement's origin to its *assigned* facility."""
    by_origin: dict[str, Mapping[str, Route]] = {}
    out: dict[str, Route | None] = {}
    comp = network.components(passable)
    for req in active_requirements(scenario):
        if comp[req.origin_node] != comp[_facility_node(scenario, req)]:
            out[req.id] = None
            continue
        if req.origin_node not in by_origin:
            by_origin[req.origin_node] = network.routes_from(req.origin_node, passable)
        out[req.id] = by_origin[req.origin_node].get(_facility_node(scenario, req))
    return out


def initial_state(scenario: Scenario, network: RoadNetwork) -> PlanState:
    status = {
        s.id: RuntimeStatus.blocked if s.status == SegmentStatus.blocked else RuntimeStatus(s.status.value)
        for s in scenario.segments
    }
    machines = {
        m.id: MachineState(machine_id=m.id, node=m.depot_node, available=m.available)
        for m in sorted(scenario.machines, key=lambda m: m.id)
    }
    state = PlanState(
        status=status, machines=machines, access={},
        restricted_speed_factor=scenario.parameters.restricted_speed_factor,
    )
    routes = requirement_routes(scenario, network, state.passable())
    speed = scenario.parameters.patient_travel_speed_kmh
    for req in active_requirements(scenario):
        route = routes[req.id]
        rec = AccessRecord(requirement_id=req.id, accessible=route is not None, initially_accessible=route is not None)
        if route is not None:
            _mark_accessible(rec, req, route, 0.0, speed, None)
        state.access[req.id] = rec
    return state


def _mark_accessible(
    rec: AccessRecord,
    req: MedicalAccessRequirement,
    route: Route,
    now: float,
    speed_kmh: float,
    action_id: str | None,
) -> None:
    rec.accessible = True
    rec.access_time_min = now
    rec.patient_travel_min = travel_minutes(route.distance_m, speed_kmh)
    rec.arrival_min = now + rec.patient_travel_min
    rec.meets_deadline = rec.arrival_min <= req.deadline_min + EPS
    rec.route_segment_ids = list(route.segment_ids)
    rec.restored_by_action = action_id


def recompute_access(
    scenario: Scenario, network: RoadNetwork, state: PlanState, now: float, action_id: str | None
) -> tuple[list[str], list[str]]:
    """Like :func:`refresh_access`, but also withdraws access whose route has closed.

    Needed when an operator re-blocks a road or marks it unknown. Returns
    (newly accessible, lost access) requirement IDs.
    """
    comp = network.components(state.passable())
    lost: list[str] = []
    for req in active_requirements(scenario):
        rec = state.access[req.id]
        if rec.accessible and comp[req.origin_node] != comp[_facility_node(scenario, req)]:
            rec.accessible = False
            rec.access_time_min = rec.patient_travel_min = rec.arrival_min = None
            rec.meets_deadline = None
            rec.route_segment_ids = []
            rec.restored_by_action = None
            lost.append(req.id)
    return refresh_access(scenario, network, state, now, action_id), lost


def refresh_access(
    scenario: Scenario, network: RoadNetwork, state: PlanState, now: float, action_id: str | None
) -> list[str]:
    """Recompute medical access after a change; returns newly accessible requirement IDs."""
    passable = state.passable()
    comp = network.components(passable)
    speed = scenario.parameters.patient_travel_speed_kmh
    newly: list[str] = []
    for req in active_requirements(scenario):
        rec = state.access[req.id]
        if rec.accessible or comp[req.origin_node] != comp[_facility_node(scenario, req)]:
            continue
        route = network.shortest_route(req.origin_node, _facility_node(scenario, req), passable)
        if route is not None:
            _mark_accessible(rec, req, route, now, speed, action_id)
            newly.append(req.id)
    return newly


# --------------------------------------------------------------------- evaluation
class _Context:
    """Per-decision cache shared by every candidate of one machine."""

    def __init__(
        self,
        scenario: Scenario,
        network: RoadNetwork,
        state: PlanState,
        machine_id: str,
        excluded: Collection[str] = (),
    ):
        self.scenario = scenario
        self.network = network
        self.state = state
        self.params = scenario.parameters
        self.spec = next(m for m in scenario.machines if m.id == machine_id)
        self.mstate = state.machines[machine_id]
        self.passable = state.passable()
        self.excluded = set(excluded)
        self.reach = network.routes_from(self.mstate.node, self.passable)
        self._machine_routes: Mapping[str, Route] | None = None
        # Access already secured or being secured (in-progress work by any machine)
        # is not credited again: patients are never double counted.
        self.benefit_passable = self.passable | state.in_progress()
        self.comp = network.components(self.benefit_passable)
        self.unserved = [
            r for r in active_requirements(scenario) if self.comp[r.origin_node] != self.comp[_facility_node(scenario, r)]
        ]
        self.plans = {r.id: self._restoration_plan(r) for r in self.unserved}
        self.peer_restore = self._peer_restore_times(machine_id)

    def _peer_restore_times(self, machine_id: str) -> dict[str, tuple[float, str]]:
        """Earliest time another free machine could restore each unserved requirement with ONE clearance.

        Used so that one machine's long multi-step plan does not claim a patient whom a better-placed
        free machine can restore directly. Only machines that are available and not already assigned
        are considered.
        """
        out: dict[str, tuple[float, str]] = {}
        if not self.unserved:
            return out
        blocked = [k for k, v in self.state.status.items() if v == RuntimeStatus.blocked and k not in self.excluded]
        for spec in self.scenario.machines:
            ms = self.state.machines.get(spec.id)
            if spec.id == machine_id or ms is None or not ms.available or ms.action_id is not None:
                continue
            reach = self.network.routes_from(ms.node, self.passable)
            for sid in blocked:
                seg = self.network.segments[sid]
                dists = [reach[n].distance_m for n in (seg.from_node, seg.to_node) if n in reach]
                if not dists:
                    continue
                finish = ms.clock_min + estimate_clearance(seg, spec, min(dists), self.params).total_min
                if finish > spec.operating_time_min + EPS:
                    continue
                for req in self.unserved:
                    if not self.restores(sid, req):
                        continue
                    if req.id not in out or finish < out[req.id][0]:
                        out[req.id] = (finish, spec.id)
        return out

    def segment_work_min(self, seg_id: str) -> float:
        seg = self.network.segments[seg_id]
        return _work_min(seg.effective_length_m, seg.width_m, seg.snow_depth_m, self._capacity(seg), self.spec.setup_min)

    def _capacity(self, seg) -> float:
        density, _ = segment_density(seg, self.params)
        return effective_capacity_m3_per_h(self.spec.capacity_m3_per_h, density, self.params.reference_snow_density_kg_m3)

    def eq_len(self, seg_id: str) -> float:
        """Time-equivalent length: a partially passable road counts as length / speed factor."""
        seg = self.network.segments[seg_id]
        if self.state.status[seg_id] == RuntimeStatus.restricted:
            return seg.effective_length_m / self.state.restricted_speed_factor
        return seg.effective_length_m

    def _blocked_cost(self, seg) -> float:
        return _work_min(seg.effective_length_m, seg.width_m, seg.snow_depth_m, self._capacity(seg),
                         self.spec.setup_min) + _travel_min(seg.effective_length_m, self.spec.travel_speed_kmh)

    def machine_routes(self) -> Mapping[str, Route]:
        """This machine's cheapest way (travel + any clearing on the way, in minutes) to every node.

        Operator-rejected, in-progress and unknown segments are not usable.
        """
        if self._machine_routes is None:
            status = self.state.status

            def cost(seg) -> float | None:
                st = status[seg.id]
                if st.value in PASSABLE:
                    return travel_minutes(self.eq_len(seg.id), self.spec.travel_speed_kmh)
                if st == RuntimeStatus.blocked and seg.id not in self.excluded:
                    return self._blocked_cost(seg)
                return None

            self._machine_routes = self.network.cheapest_routes_from(self.mstate.node, cost)
        return self._machine_routes

    def _restoration_plan(self, req: MedicalAccessRequirement) -> tuple[Route, list[str], Route | None] | None:
        """Cheapest set of clearances (by this machine's work time) that opens a route.

        Returns (patient route, blocked segments in clearing order, machine access route or None).
        If none of the patient route's blocked segments can be reached by the machine over passable
        roads, the blocked segments on the machine's cheapest way to that route are prepended: they
        open *machine* access, not the patient's route, and are reported as access clearances.
        Segments the operator rejected at this decision are avoided.
        """
        status = self.state.status

        def cost(seg) -> float | None:
            st = status[seg.id]
            if st.value in PASSABLE or st == RuntimeStatus.in_progress:
                return seg.effective_length_m * 1e-4  # tie-break towards shorter routes
            if st == RuntimeStatus.blocked and seg.id not in self.excluded:
                return self._blocked_cost(seg)
            return None

        route = self.network.cheapest_route(req.origin_node, _facility_node(self.scenario, req), cost)
        if route is None:
            return None
        blocked = [s for s in route.segment_ids if status[s] == RuntimeStatus.blocked]
        if not blocked or any(self._reachable(s) for s in blocked):
            return route, blocked, None
        # Machine cannot reach the patient's road yet: find the cheapest way in.
        mroutes = self.machine_routes()
        best: tuple[float, Route] | None = None
        for sid in blocked:
            seg = self.network.segments[sid]
            for n in (seg.from_node, seg.to_node):
                r = mroutes.get(n)
                if r is None:
                    continue
                c = sum(
                    self._blocked_cost(self.network.segments[k]) if status[k] == RuntimeStatus.blocked
                    else travel_minutes(self.eq_len(k), self.spec.travel_speed_kmh)
                    for k in r.segment_ids
                )
                if best is None or c < best[0]:
                    best = (c, r)
        if best is None:
            return None
        access = [k for k in best[1].segment_ids if status[k] == RuntimeStatus.blocked and k not in blocked]
        return route, access + blocked, best[1]

    def restores(self, seg_id: str, req: MedicalAccessRequirement) -> bool:
        """Would opening ``seg_id`` connect this (currently unserved) patient to the assigned facility?"""
        seg = self.network.segments[seg_id]
        ends = {self.comp[seg.from_node], self.comp[seg.to_node]}
        need = {self.comp[req.origin_node], self.comp[_facility_node(self.scenario, req)]}
        return len(ends) == 2 and need == ends

    def _reachable(self, seg_id: str) -> bool:
        seg = self.network.segments[seg_id]
        return seg.from_node in self.reach or seg.to_node in self.reach


def _beneficiaries(ctx: _Context, seg_id: str, finish: float) -> list[Beneficiary]:
    params = ctx.params
    shift_end = ctx.spec.operating_time_min
    after = ctx.benefit_passable | {seg_id}
    out: list[Beneficiary] = []
    for req in ctx.unserved:
        weight = params.urgency_weights[req.urgency]
        route = (
            ctx.network.shortest_route(req.origin_node, _facility_node(ctx.scenario, req), after)
            if ctx.restores(seg_id, req) else None
        )
        if route is not None:
            # Access is open only once every in-progress segment on the route is done too.
            pending = [ctx.state.in_progress_finish.get(s, 0.0) for s in route.segment_ids if s in ctx.state.in_progress()]
            t_access = max([finish, *pending])
            remaining: list[str] = []
            patient_travel = travel_minutes(route.distance_m, params.patient_travel_speed_kmh)
            restores_now = True
            route_ids = list(route.segment_ids)
            access_ids = []
        else:
            plan = ctx.plans.get(req.id)
            if plan is None or seg_id not in plan[1]:
                continue
            plan_route, blocked, access_route = plan
            remaining = [s for s in blocked if s != seg_id]
            travelled = list(plan_route.segment_ids) + (list(access_route.segment_ids) if access_route else [])
            other_len = sum(ctx.eq_len(s) for s in set(travelled) if s != seg_id)
            extra = sum(ctx.segment_work_min(s) for s in remaining) + travel_minutes(
                other_len, ctx.spec.travel_speed_kmh
            )
            t_access = finish + extra
            if t_access > shift_end + EPS:
                continue  # this machine cannot finish the restoration within its shift
            peer = ctx.peer_restore.get(req.id)
            if peer is not None and peer[0] < t_access - EPS:
                continue  # another free machine can restore this patient sooner with a single clearance
            # Blocked segments on the plan are cleared by then (normal speed); restricted ones stay slow.
            patient_eq = sum(
                ctx.network.segments[s].effective_length_m if s in blocked else ctx.eq_len(s)
                for s in plan_route.segment_ids
            )
            patient_travel = travel_minutes(patient_eq, params.patient_travel_speed_kmh)
            restores_now = False
            route_ids = list(plan_route.segment_ids)
            access_ids = [s for s in blocked if s not in plan_route.segment_ids]
        arrival = t_access + patient_travel
        meets = arrival <= req.deadline_min + EPS
        value = weight * (1.0 if meets else params.late_access_value)
        hours = max(t_access - ctx.mstate.clock_min, EPS) / 60.0
        out.append(
            Beneficiary(
                requirement_id=req.id,
                urgency=req.urgency,
                facility_id=req.facility_id,
                deadline_min=req.deadline_min,
                restores_now=restores_now,
                remaining_clearances=remaining,
                access_clearances=access_ids,
                est_access_time_min=round(t_access, 2),
                est_arrival_min=round(arrival, 2),
                meets_deadline=meets,
                value=value,
                rate_per_hour=value / hours if value > 0 else 0.0,
                origin_node=req.origin_node,
                facility_node=_facility_node(ctx.scenario, req),
                route_segment_ids=route_ids,
                patient_travel_min=round(patient_travel, 2),
            )
        )
    return out


def evaluate_candidates(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    machine_id: str,
    policy: Policy,
    excluded: Collection[str] = (),
) -> CandidateSet:
    if machine_id not in state.machines:
        raise KeyError(f"unknown machine {machine_id}")
    ctx = _Context(scenario, network, state, machine_id, excluded)
    m, spec = ctx.mstate, ctx.spec
    feasible: list[ClearanceAction] = []
    infeasible: list[InfeasibleCandidate] = []

    blocked = sorted(k for k, v in state.status.items() if v == RuntimeStatus.blocked)
    if not m.available:
        return CandidateSet(
            machine_id=machine_id,
            policy=policy,
            clock_min=m.clock_min,
            feasible=[],
            infeasible=[
                InfeasibleCandidate(segment_id=s, reason="machine unavailable", code=ReasonCode.MACHINE_UNAVAILABLE)
                for s in blocked
            ],
        )

    reach = ctx.reach
    for seg_id in blocked:
        if seg_id in excluded:
            infeasible.append(
                InfeasibleCandidate(segment_id=seg_id, reason="rejected by operator at this decision", code=ReasonCode.REJECTED)
            )
            continue
        seg = network.segments[seg_id]
        options = [(reach[n].distance_m, i, n) for i, n in enumerate((seg.from_node, seg.to_node)) if n in reach]
        if not options:
            infeasible.append(_unreachable(ctx, seg_id))
            continue
        _, idx, approach = min(options)
        end = seg.to_node if idx == 0 else seg.from_node
        route = reach[approach]
        est: ClearanceEstimate = estimate_clearance(seg, spec, route.distance_m, scenario.parameters)
        finish = m.clock_min + est.total_min
        if finish > spec.operating_time_min + EPS:
            infeasible.append(
                InfeasibleCandidate(
                    segment_id=seg_id,
                    reason=f"exceeds shift: would finish at {finish:.0f} min, shift ends at {spec.operating_time_min:.0f} min",
                    code=ReasonCode.EXCEEDS_SHIFT,
                    finish_min=round(finish, 1),
                    shift_end_min=spec.operating_time_min,
                )
            )
            continue
        bens = _beneficiaries(ctx, seg_id, finish)
        feasible.append(
            ClearanceAction(
                candidate_id=f"{machine_id}:{seg_id}",
                policy=policy,
                machine_id=machine_id,
                segment_id=seg_id,
                start_node=m.node,
                approach_node=approach,
                end_node=end,
                route_node_ids=list(route.node_ids),
                route_segment_ids=list(route.segment_ids),
                estimate=est.to_dict(),
                start_time_min=round(m.clock_min, 3),
                finish_time_min=round(finish, 3),
                beneficiaries=bens,
                score=sum(b.rate_per_hour for b in bens),
            )
        )

    for seg_id in sorted(k for k, v in state.status.items() if v == RuntimeStatus.unknown):
        infeasible.append(
            InfeasibleCandidate(
                segment_id=seg_id,
                reason="condition unknown: needs a field observation or operator assessment before it can be planned",
                code=ReasonCode.INSUFFICIENT_DATA,
            )
        )

    # Which patients can only be restored by one of the feasible candidates?
    restorers: dict[str, int] = {}
    for c in feasible:
        for b in c.beneficiaries:
            if b.restores_now:
                restorers[b.requirement_id] = restorers.get(b.requirement_id, 0) + 1
    for c in feasible:
        for b in c.beneficiaries:
            b.only_restoring_option = b.restores_now and restorers[b.requirement_id] == 1

    params = scenario.parameters

    def class_rank(c: ClearanceAction) -> int:
        return params.class_rank(network.segments[c.segment_id].road_class)

    baseline_key = lambda c: (class_rank(c), round(c.estimate["travel_min"], 6), c.segment_id)  # noqa: E731
    if policy == Policy.baseline:
        feasible.sort(key=baseline_key)
    else:
        tol = params.score_tie_tolerance

        def quantised(score: float) -> float:
            return round(score / tol) * tol if tol > 0 else score

        if any(c.score > EPS for c in feasible):
            feasible.sort(key=lambda c: (-quantised(c.score), class_rank(c), round(c.estimate["total_min"], 6), c.segment_id))
        else:
            feasible.sort(key=baseline_key)
            for c in feasible:
                c.fallback = True

    for i, c in enumerate(feasible, start=1):
        c.rank = i
        c.explanation = explain(c, network, scenario)
    _assign_reasons(feasible, scenario.parameters.score_tie_tolerance)
    return CandidateSet(
        machine_id=machine_id,
        policy=policy,
        clock_min=m.clock_min,
        feasible=feasible,
        infeasible=infeasible,
        medical_benefit_available=policy == Policy.snowcare and any(c.score > EPS for c in feasible),
        data_gaps=data_gaps(scenario, network, state, ctx.unserved),
    )


def _unreachable(ctx: _Context, seg_id: str) -> InfeasibleCandidate:
    """Explain why a blocked segment cannot be reached: which clearances would open the way."""
    seg = ctx.network.segments[seg_id]
    routes = [ctx.machine_routes().get(n) for n in (seg.from_node, seg.to_node)]
    routes = [r for r in routes if r is not None]
    status = ctx.state.status
    if not routes:
        return InfeasibleCandidate(
            segment_id=seg_id,
            reason="unreachable: no route from the machine even if blocked roads were cleared "
            "(cut off by unknown, in-progress or rejected roads, or a disconnected network)",
            code=ReasonCode.UNREACHABLE,
        )
    best = min(routes, key=lambda r: (len([k for k in r.segment_ids if status[k] == RuntimeStatus.blocked]), r.distance_m))
    pre = [k for k in best.segment_ids if status[k] == RuntimeStatus.blocked and k != seg_id]
    return InfeasibleCandidate(
        segment_id=seg_id,
        reason=f"unreachable: {ctx.spec.id} must first clear {', '.join(pre)} to get there",
        code=ReasonCode.UNREACHABLE,
        prerequisites=pre,
    )


class NetworkQuality(BaseModel):
    """Structural checks that matter for medical access, independent of current blockages."""

    components: int
    isolated_nodes: list[str]
    possible_duplicates: list[list[str]]
    unservable_requirements: list[str]  # no route to the assigned facility even if every blocked road were cleared
    unknown_dependent_requirements: list[str]  # reachable only over roads of unknown condition
    warnings: list[str]


def network_quality(scenario: Scenario, network: RoadNetwork, state: PlanState | None = None) -> NetworkQuality:
    rep = network.report()
    status = state.status if state is not None else {s.id: RuntimeStatus(s.status.value) for s in scenario.segments}
    all_segments = set(network.segments)
    known = {k for k, v in status.items() if v != RuntimeStatus.unknown}
    unservable, unknown_dep = [], []
    for req in active_requirements(scenario):
        target = _facility_node(scenario, req)
        if network.shortest_route(req.origin_node, target, all_segments) is None:
            unservable.append(req.id)
        elif network.shortest_route(req.origin_node, target, known) is None:
            unknown_dep.append(req.id)
    warnings: list[str] = []
    if rep.components > 1:
        warnings.append(f"The road network has {rep.components} disconnected parts; machines cannot cross between them.")
    if rep.isolated_nodes:
        warnings.append(f"Places with no road: {', '.join(rep.isolated_nodes)}.")
    if unservable:
        warnings.append(
            f"No route exists to the assigned facility even if every blocked road were cleared for: {', '.join(unservable)}. "
            "Check the facility assignment or the road data; SnowCare cannot help these by clearing roads."
        )
    if unknown_dep:
        warnings.append(
            f"Only reachable over roads of unknown condition: {', '.join(unknown_dep)}. A field report or operator "
            "assessment is needed before any plan can count them."
        )
    if rep.possible_duplicates:
        warnings.append(f"{len(rep.possible_duplicates)} pair(s) of parallel segments of similar length: possible duplicates.")
    return NetworkQuality(
        components=rep.components,
        isolated_nodes=rep.isolated_nodes,
        possible_duplicates=[list(p) for p in rep.possible_duplicates],
        unservable_requirements=unservable,
        unknown_dependent_requirements=unknown_dep,
        warnings=warnings,
    )


def data_gaps(
    scenario: Scenario, network: RoadNetwork, state: PlanState, unserved: list[MedicalAccessRequirement]
) -> list[DataGap]:
    """Unknown-condition segments that lie on a possible route for an unmet requirement.

    Checked optimistically: if treating unknown (and blocked) roads as usable
    would route a patient over an unknown segment, that segment's condition
    matters and is reported rather than silently assumed.
    """
    unknown = {k for k, v in state.status.items() if v == RuntimeStatus.unknown}
    if not unknown or not unserved:
        return []
    usable = set(state.status)  # every segment, as an optimistic bound
    hits: dict[str, list[str]] = {}
    for req in unserved:
        route = network.shortest_route(req.origin_node, _facility_node(scenario, req), usable)
        if route is None:
            continue
        for seg in route.segment_ids:
            if seg in unknown:
                hits.setdefault(seg, []).append(req.id)
    return [
        DataGap(
            segment_id=seg,
            requirement_ids=sorted(ids),
            reason="condition unknown on a possible route for unmet medical access; treated as impassable",
        )
        for seg, ids in sorted(hits.items())
    ]


def _assign_reasons(feasible: list[ClearanceAction], tol: float) -> None:
    """Attach reason codes and a factual 'why not selected' to every ranked candidate."""
    if not feasible:
        return
    top = feasible[0]
    min_total = min(c.estimate["total_min"] for c in feasible)
    for c in feasible:
        codes: list[ReasonCode] = []
        now = [b for b in c.beneficiaries if b.restores_now]
        later = [b for b in c.beneficiaries if not b.restores_now and b.value > 0]
        if now:
            codes.append(ReasonCode.RESTORES_ROUTE)
            if any(b.meets_deadline for b in now):
                codes.append(ReasonCode.BEFORE_DEADLINE)
        else:
            codes.append(ReasonCode.NO_COMPLETE_ROUTE)
        if later:
            codes.append(ReasonCode.ADVANCES_RESTORATION)
        if c.policy == Policy.baseline or c.fallback:
            codes.append(ReasonCode.ROAD_CLASS_ORDER)
        elif c.rank == 1 and c.score > EPS:
            codes.append(ReasonCode.HIGHEST_BENEFIT)
        if c.estimate["total_min"] <= min_total + 1e-6:
            codes.append(ReasonCode.LOWEST_COST)
        if c.rank and c.rank > 1 and c.policy == Policy.snowcare and not c.fallback:
            codes.append(ReasonCode.LOWER_BENEFIT if c.score < top.score - max(tol, EPS) else ReasonCode.TIE_BROKEN)
        c.reason_codes = codes
        c.not_selected = None if c.rank == 1 else why_not(c, top, tol)


def why_not(c: ClearanceAction, top: ClearanceAction, tol: float) -> str:
    if c.policy == Policy.baseline:
        return f"Not selected: the baseline ranks it below {top.segment_id} by road class, then machine travel time."
    if c.fallback:
        return (
            f"Not selected: no feasible clearance restores medical access, so candidates are ordered by road class, "
            f"then machine travel time, and {top.segment_id} comes first."
        )
    if not c.beneficiaries:
        return (
            f"Not selected: {c.machine_id} can reach it, but clearing it does not currently restore or advance a "
            f"complete route to an assigned medical facility."
        )
    if c.score >= top.score - max(tol, EPS):
        return f"Not selected: same benefit score as {top.segment_id}; ranked lower by road class, then total time."
    now = [b.requirement_id for b in c.beneficiaries if b.restores_now]
    later = [b.requirement_id for b in c.beneficiaries if not b.restores_now]
    what = (
        f"it restores a complete route for {', '.join(now)}" if now
        else f"it is only a first step towards access for {', '.join(later)}"
    )
    return (
        f"Not selected: lower weighted access benefit per operating hour ({c.score:.2f} vs {top.score:.2f} for "
        f"{top.segment_id}); {what}, in {_fmt_min(c.estimate['total_min'])} against {_fmt_min(top.estimate['total_min'])}."
    )


# --------------------------------------------------------------------- explanation
def _fmt_min(v: float) -> str:
    if v >= 120:
        return f"{v / 60:.1f} h"
    return f"{v:.0f} min"


_URGENCY_ORDER = {Urgency.critical: 0, Urgency.high: 1, Urgency.moderate: 2}


def explain(c: ClearanceAction, network: RoadNetwork, scenario: Scenario) -> str:
    """A plain-language explanation built only from computed values."""
    seg = network.segments[c.segment_id]
    e = c.estimate
    cost = (
        f"Estimated operational time {_fmt_min(e['total_min'])} "
        f"(travel {e['travel_min']:.0f} + setup {e['setup_min']:.0f} + clearing {e['clear_min']:.0f} min)."
    )
    label = f"{seg.id} ({seg.road_class.value}{', ' + seg.name if seg.name else ''})"
    if c.policy == Policy.baseline:
        if c.rank == 1:
            return f"Baseline: {label} is the nearest segment of the highest-priority reachable road class. {cost}"
        return f"Baseline alternative #{c.rank}: {label}, ordered by road class, then machine travel time. {cost}"
    now = [b for b in c.beneficiaries if b.restores_now]
    later = [b for b in c.beneficiaries if not b.restores_now and b.value > 0]
    if c.fallback or not c.beneficiaries:
        return (
            f"{label}: no feasible clearance restores or advances access for an active medical requirement "
            f"within the shift, so candidates are ordered by road class (fallback). {cost}"
        )
    parts: list[str] = []
    if now:
        crit = sum(1 for b in now if b.urgency in (Urgency.critical, Urgency.high))
        on_time = sum(1 for b in now if b.meets_deadline)
        sole = [b.requirement_id for b in now if b.only_restoring_option]
        txt = (
            f"restores a complete route to the assigned facility for {len(now)} medical requirement"
            f"{'s' if len(now) != 1 else ''}"
        )
        if crit:
            txt += f" ({crit} critical/high urgency)"
        txt += f"; {on_time} of {len(now)} estimated to arrive before the clinician-set deadline"
        if sole:
            txt += f"; it is the only feasible single clearance that restores {', '.join(sole)}"
        parts.append(txt)
    gate = [b for b in later if b.access_clearances]
    # Most urgent first, then those reached before their deadline, then earliest deadline: the same order as the
    # console's opening sentence, so both name the same patient first.
    route_steps = sorted((b for b in later if not b.access_clearances),
                         key=lambda b: (_URGENCY_ORDER.get(b.urgency, 9), not b.meets_deadline, b.deadline_min))
    if route_steps:
        ids = ", ".join(
            f"{b.requirement_id} (+{len(b.remaining_clearances)} more clearance{'s' if len(b.remaining_clearances) != 1 else ''})"
            for b in route_steps
        )
        parts.append(f"is the first step of the cheapest restoration route for {ids}")
    if gate:
        ids = ", ".join(f"{b.requirement_id} (then {', '.join(b.remaining_clearances)})" for b in gate)
        parts.append(f"opens machine access towards the blocked route of {ids}")
    lead = f"Selected {label} because it " if c.rank == 1 else f"Alternative #{c.rank}: {label} "
    return lead + " and ".join(parts) + f". {cost} Score {c.score:.2f} weighted access per operating hour."


def candidate_by_segment(cands: CandidateSet, segment_id: str) -> ClearanceAction | None:
    return next((c for c in cands.feasible if c.segment_id == segment_id), None)


def is_finite(x: float) -> bool:
    return math.isfinite(x)
