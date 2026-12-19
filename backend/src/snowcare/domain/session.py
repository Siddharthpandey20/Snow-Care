"""Human-in-the-loop operating session.

SnowCare only recommends. An operator approves, rejects or overrides each
recommendation and marks work complete; the system never executes anything
in the real world. Every mutation carries the ``state_version`` the operator
was looking at, so a double-click or a stale browser tab cannot approve or
complete the same thing twice.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone

from pydantic import BaseModel, Field

from snowcare.domain.engine import TransitionError, complete_action, start_action
from snowcare.domain.models import MedicalAccessRequirement, PlannerParameters, Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import (
    CandidateSet,
    ClearanceAction,
    PlanState,
    Policy,
    candidate_by_segment,
    evaluate_candidates,
    initial_state,
)
from snowcare.domain.simulate import compute_metrics


class SessionError(Exception):
    code = "invalid_request"
    status = 422

    def __init__(self, message: str, **details):
        super().__init__(message)
        self.message = message
        self.details = details


class NotFoundError(SessionError):
    code = "not_found"
    status = 404


class ConflictError(SessionError):
    code = "conflict"
    status = 409


# --------------------------------------------------------------------- scenario edits
class SegmentOverride(BaseModel):
    segment_id: str
    status: str | None = Field(default=None, pattern="^(open|blocked)$")
    snow_depth_m: float | None = Field(default=None, ge=0, le=15)


class MachineOverride(BaseModel):
    machine_id: str
    available: bool | None = None
    capacity_m3_per_h: float | None = Field(default=None, gt=0, le=20000)
    operating_time_min: float | None = Field(default=None, gt=0, le=1440)


class RequirementOverride(BaseModel):
    requirement_id: str
    deadline_min: float | None = Field(default=None, gt=0, le=10080)
    active: bool | None = None


class SessionEdits(BaseModel):
    """Operator changes applied to a base scenario before a session starts."""

    segment_overrides: list[SegmentOverride] = Field(default_factory=list, max_length=500)
    machine_overrides: list[MachineOverride] = Field(default_factory=list, max_length=50)
    requirement_overrides: list[RequirementOverride] = Field(default_factory=list, max_length=200)
    added_requirements: list[MedicalAccessRequirement] = Field(default_factory=list, max_length=50)
    parameters: PlannerParameters | None = None


def apply_edits(base: Scenario, edits: SessionEdits) -> Scenario:
    data = base.model_dump(mode="json")
    segs = {s["id"]: s for s in data["segments"]}
    for o in edits.segment_overrides:
        if o.segment_id not in segs:
            raise SessionError(f"unknown segment {o.segment_id}")
        s = segs[o.segment_id]
        if o.snow_depth_m is not None:
            s["snow_depth_m"] = o.snow_depth_m
        if o.status is not None:
            s["status"] = o.status
            if o.status == "blocked" and s.get("snow_depth_m") is None:
                raise SessionError(f"segment {o.segment_id} needs snow_depth_m to be blocked")
    machines = {m["id"]: m for m in data["machines"]}
    for o in edits.machine_overrides:
        if o.machine_id not in machines:
            raise SessionError(f"unknown machine {o.machine_id}")
        machines[o.machine_id].update(o.model_dump(exclude_none=True, exclude={"machine_id"}))
    reqs = {r["id"]: r for r in data["requirements"]}
    for o in edits.requirement_overrides:
        if o.requirement_id not in reqs:
            raise SessionError(f"unknown requirement {o.requirement_id}")
        reqs[o.requirement_id].update(o.model_dump(exclude_none=True, exclude={"requirement_id"}))
    data["requirements"].extend(r.model_dump(mode="json") for r in edits.added_requirements)
    if edits.parameters is not None:
        data["parameters"] = edits.parameters.model_dump(mode="json")
    try:
        scenario = Scenario.model_validate(data)
        RoadNetwork(scenario)
    except ValueError as exc:
        raise SessionError("edited scenario is invalid", reason=str(exc)) from exc
    return scenario


# --------------------------------------------------------------------- session
class HistoryEvent(BaseModel):
    seq: int
    type: str
    at: str
    sim_time_min: float
    machine_id: str | None = None
    segment_id: str | None = None
    action_id: str | None = None
    reason: str | None = None
    detail: str | None = None


class Session(BaseModel):
    id: str
    scenario_id: str
    scenario: Scenario
    edits: SessionEdits
    state: PlanState
    actions: list[ClearanceAction] = Field(default_factory=list)
    rejected: dict[str, list[str]] = Field(default_factory=dict)
    history: list[HistoryEvent] = Field(default_factory=list)
    version: int = 0
    created_at: str


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def new_session(base: Scenario, edits: SessionEdits | None = None) -> Session:
    edits = edits or SessionEdits()
    scenario = apply_edits(base, edits)
    network = RoadNetwork(scenario)
    s = Session(
        id=uuid.uuid4().hex[:16],
        scenario_id=base.id,
        scenario=scenario,
        edits=edits,
        state=initial_state(scenario, network),
        created_at=_now(),
    )
    _record(s, "session_created", detail=f"from scenario {base.id}")
    return s


def _record(s: Session, kind: str, **kw) -> HistoryEvent:
    clock = min((m.clock_min for m in s.state.machines.values()), default=0.0)
    ev = HistoryEvent(seq=len(s.history) + 1, type=kind, at=_now(), sim_time_min=round(kw.pop("sim_time_min", clock), 2), **kw)
    s.history.append(ev)
    return ev


class SessionEngine:
    """Applies operator decisions to a session. Pure domain logic; persistence lives elsewhere."""

    def __init__(self, session: Session):
        self.s = session
        self.network = RoadNetwork(session.scenario)

    # ------------------------------------------------------------ queries
    def decision_machine(self, machine_id: str | None = None) -> str | None:
        st = self.s.state
        if machine_id is not None:
            if machine_id not in st.machines:
                raise NotFoundError(f"unknown machine {machine_id}")
            return machine_id
        idle = sorted((m.clock_min, mid) for mid, m in st.machines.items() if m.available and m.action_id is None)
        return idle[0][1] if idle else None

    def recommendations(self, machine_id: str | None = None) -> CandidateSet | None:
        mid = self.decision_machine(machine_id)
        if mid is None:
            return None
        if self.s.state.machines[mid].action_id is not None:
            raise ConflictError(f"machine {mid} is busy with {self.s.state.machines[mid].action_id}")
        excluded = set(self.s.rejected.get(mid, []))
        return evaluate_candidates(self.s.scenario, self.network, self.s.state, mid, Policy.snowcare, excluded)

    def metrics(self):
        return compute_metrics(self.s.scenario, self.s.state, self.s.actions)

    # ------------------------------------------------------------ commands
    def _check_version(self, expected: int) -> None:
        if expected != self.s.version:
            raise ConflictError(
                "the session changed since you loaded it; refresh and decide again",
                current_version=self.s.version,
            )

    def _commit(self) -> None:
        self.s.version += 1

    def _start(self, candidate: ClearanceAction, *, recommended: ClearanceAction, reason: str | None, kind: str) -> ClearanceAction:
        candidate.id = f"A-{len(self.s.actions) + 1:03d}"
        candidate.override_reason = reason
        candidate.recommended_candidate_id = recommended.candidate_id
        try:
            start_action(self.s.state, candidate)
        except TransitionError as exc:
            raise ConflictError(str(exc)) from exc
        candidate.status = "in_progress"
        self.s.actions.append(candidate)
        _record(
            self.s,
            kind,
            sim_time_min=candidate.start_time_min,
            machine_id=candidate.machine_id,
            segment_id=candidate.segment_id,
            action_id=candidate.id,
            reason=reason,
            detail=candidate.explanation,
        )
        self._commit()
        return candidate

    def _candidates_for(self, machine_id: str) -> CandidateSet:
        cands = self.recommendations(machine_id)
        if cands is None or cands.best is None:
            raise ConflictError(f"no feasible clearance action for machine {machine_id}")
        return cands

    def approve(self, machine_id: str, segment_id: str, expected_version: int) -> ClearanceAction:
        self._check_version(expected_version)
        cands = self._candidates_for(machine_id)
        if cands.best.segment_id != segment_id:
            raise ConflictError(
                f"{segment_id} is not the current recommendation for {machine_id} "
                f"(currently {cands.best.segment_id}); use override with a reason",
                recommended_segment_id=cands.best.segment_id,
            )
        return self._start(cands.best, recommended=cands.best, reason=None, kind="approved")

    def override(self, machine_id: str, segment_id: str, reason: str, expected_version: int) -> ClearanceAction:
        self._check_version(expected_version)
        if len(reason.strip()) < 5:
            raise SessionError("an override needs a reason of at least 5 characters")
        cands = self._candidates_for(machine_id)
        chosen = candidate_by_segment(cands, segment_id)
        if chosen is None:
            why = next((i.reason for i in cands.infeasible if i.segment_id == segment_id), "not a blocked segment")
            raise SessionError(f"{segment_id} cannot be assigned to {machine_id}: {why}", segment_id=segment_id)
        return self._start(chosen, recommended=cands.best, reason=reason.strip(), kind="overridden")

    def reject(self, machine_id: str, segment_id: str, reason: str, expected_version: int) -> None:
        self._check_version(expected_version)
        if len(reason.strip()) < 3:
            raise SessionError("a rejection needs a reason")
        cands = self._candidates_for(machine_id)
        if candidate_by_segment(cands, segment_id) is None:
            raise SessionError(f"{segment_id} is not a feasible candidate for {machine_id}")
        self.s.rejected.setdefault(machine_id, []).append(segment_id)
        _record(self.s, "rejected", machine_id=machine_id, segment_id=segment_id, reason=reason.strip())
        self._commit()

    def complete(self, action_id: str, expected_version: int, actual_total_min: float | None = None) -> list[str]:
        self._check_version(expected_version)
        action = next((a for a in self.s.actions if a.id == action_id), None)
        if action is None:
            raise NotFoundError(f"unknown action {action_id}")
        if action.status == "completed":
            raise ConflictError(f"action {action_id} is already completed")
        if actual_total_min is not None and not (0 <= actual_total_min <= 2880):
            raise SessionError("actual_total_min must be between 0 and 2880")
        try:
            newly = complete_action(self.s.scenario, self.network, self.s.state, action, actual_total_min)
        except TransitionError as exc:
            raise ConflictError(str(exc)) from exc
        # A completion changes the road network, so earlier rejections are reconsidered.
        self.s.rejected.clear()
        detail = f"access restored: {', '.join(newly)}" if newly else "no medical requirement newly restored"
        _record(
            self.s,
            "completed",
            sim_time_min=action.finish_time_min,
            machine_id=action.machine_id,
            segment_id=action.segment_id,
            action_id=action.id,
            detail=detail,
        )
        self._commit()
        return newly
