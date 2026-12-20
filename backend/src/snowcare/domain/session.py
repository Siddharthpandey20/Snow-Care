"""Human-in-the-loop operating session.

SnowCare only recommends. An operator approves, rejects or overrides each
recommendation and marks work complete; the system never executes anything
in the real world. Every mutation carries the ``state_version`` the operator
was looking at, so a double-click or a stale browser tab cannot approve or
complete the same thing twice.
"""

from __future__ import annotations

import uuid
from contextvars import ContextVar
from datetime import datetime, timezone

from pydantic import BaseModel, Field

from snowcare.domain import sharing
from snowcare.domain.engine import TransitionError, complete_action, start_action
from snowcare.domain.models import AttributeSource, MedicalAccessRequirement, PlannerParameters, Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.observations import Resolution
from snowcare.domain.planner import (
    CandidateSet,
    ClearanceAction,
    PlanState,
    Policy,
    RuntimeStatus,
    candidate_by_segment,
    evaluate_candidates,
    initial_state,
    recompute_access,
)
from snowcare.domain.sharing import FieldLink
from snowcare.domain.simulate import apply_lookahead, compute_metrics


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


class ReviewRequiredError(ConflictError):
    code = "review_required"


# --------------------------------------------------------------------- scenario edits
class SegmentOverride(BaseModel):
    segment_id: str
    status: str | None = Field(default=None, pattern="^(open|blocked|unknown|restricted)$")
    snow_depth_m: float | None = Field(default=None, ge=0, le=15)
    snow_density_kg_m3: float | None = Field(default=None, ge=30, le=917)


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
        sources = s.setdefault("attribute_sources", {})
        if o.snow_depth_m is not None:
            s["snow_depth_m"] = o.snow_depth_m
            sources["snow_depth_m"] = AttributeSource.operator.value
        if o.snow_density_kg_m3 is not None:
            s["snow_density_kg_m3"] = o.snow_density_kg_m3
            sources["snow_density_kg_m3"] = AttributeSource.operator.value
        if o.status is not None:
            s["status"] = o.status
            sources["status"] = AttributeSource.operator.value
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


def edit_changes(base: Scenario, edited: Scenario) -> list[FieldChange]:
    """Field-level differences an operator introduced when starting a session (for the audit log)."""
    out: list[FieldChange] = []

    def cmp(kind: str, a_items, b_items, fields) -> None:
        a_by = {x.id: x for x in a_items}
        for b in b_items:
            a = a_by.get(b.id)
            if a is None:
                out.append(FieldChange(field=f"{kind} {b.id}", before=None, after="added"))
                continue
            for f in fields:
                va, vb = getattr(a, f), getattr(b, f)
                va = getattr(va, "value", va)
                vb = getattr(vb, "value", vb)
                if va != vb:
                    out.append(FieldChange(field=f"{kind} {b.id} {f}", before=va, after=vb))

    cmp("segment", base.segments, edited.segments, ("status", "snow_depth_m", "snow_density_kg_m3"))
    cmp("machine", base.machines, edited.machines, ("available", "capacity_m3_per_h", "operating_time_min"))
    cmp("requirement", base.requirements, edited.requirements, ("deadline_min", "active"))
    if base.parameters != edited.parameters:
        for f, vb in edited.parameters.model_dump(mode="json").items():
            va = base.parameters.model_dump(mode="json")[f]
            if va != vb:
                out.append(FieldChange(field=f"parameter {f}", before=str(va), after=str(vb)))
    return out


# --------------------------------------------------------------------- session
class FieldChange(BaseModel):
    """One recorded change: which field, its value before and after the decision."""

    field: str
    before: str | float | bool | None = None
    after: str | float | bool | None = None


# Who is acting, set per request by the API. ``verified`` is True only when identity comes from a
# verified token (an API Gateway JWT authorizer). Without one, events are recorded as unauthenticated:
# SnowCare never invents an operator name.
CURRENT_ACTOR: ContextVar[tuple[str | None, bool]] = ContextVar("snowcare_actor", default=(None, False))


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
    changes: list[FieldChange] = Field(default_factory=list)
    restored: list[str] = Field(default_factory=list)
    lost: list[str] = Field(default_factory=list)
    actor: str | None = None
    actor_verified: bool = False
    state_version: int | None = None  # session version this decision produced


class Session(BaseModel):
    id: str
    scenario_id: str
    scenario: Scenario
    edits: SessionEdits
    state: PlanState
    actions: list[ClearanceAction] = Field(default_factory=list)
    rejected: dict[str, list[str]] = Field(default_factory=dict)
    resolutions: dict[str, Resolution] = Field(default_factory=dict)
    history: list[HistoryEvent] = Field(default_factory=list)
    field_links: list[FieldLink] = Field(default_factory=list)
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
    _record(s, "session_created", detail=f"from scenario {base.id}", changes=edit_changes(base, scenario), version=0)
    return s


def _record(s: Session, kind: str, **kw) -> HistoryEvent:
    clock = min((m.clock_min for m in s.state.machines.values()), default=0.0)
    actor, verified = CURRENT_ACTOR.get()
    version = kw.pop("version", s.version + 1)
    ev = HistoryEvent(
        seq=len(s.history) + 1, type=kind, at=_now(), sim_time_min=round(kw.pop("sim_time_min", clock), 2),
        actor=actor, actor_verified=verified, state_version=version, **kw,
    )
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
        cands = evaluate_candidates(self.s.scenario, self.network, self.s.state, mid, Policy.snowcare, excluded)
        if self.s.scenario.parameters.planning_mode == "lookahead":
            in_progress = {a.machine_id: a for a in self.s.actions if a.status == "in_progress"}
            cands = apply_lookahead(self.s.scenario, self.network, self.s.state, cands, in_progress)
        return cands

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
            changes=[
                FieldChange(field=f"segment {candidate.segment_id} status", before="blocked", after="in_progress"),
                FieldChange(field=f"machine {candidate.machine_id} assignment", before=None, after=candidate.id),
                *(
                    [FieldChange(field="recommended segment", before=recommended.segment_id, after=candidate.segment_id)]
                    if recommended.segment_id != candidate.segment_id else []
                ),
            ],
        )
        self._commit()
        return candidate

    def _candidates_for(self, machine_id: str) -> CandidateSet:
        cands = self.recommendations(machine_id)
        if cands is None or cands.best is None:
            raise ConflictError(f"no feasible clearance action for machine {machine_id}")
        return cands

    def approve(
        self, machine_id: str, segment_id: str, expected_version: int, review: list[str] | None = None
    ) -> ClearanceAction:
        """Approve the current top recommendation.

        ``review`` lists segments on this recommendation whose field reports
        conflict with each other or with the plan; approval is refused until an
        operator resolves them (an explicit override with a reason still works).
        """
        self._check_version(expected_version)
        if review:
            raise ReviewRequiredError(
                f"resolve the field reports on {', '.join(review)} before approving; they conflict with each other "
                "or with the planned road status",
                segments=review,
            )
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
        _record(
            self.s, "rejected", machine_id=machine_id, segment_id=segment_id, reason=reason.strip(),
            changes=[FieldChange(field=f"excluded for {machine_id}", before=None, after=segment_id)],
        )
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
        estimated_total = round(action.finish_time_min - action.start_time_min, 1)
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
            restored=list(newly),
            changes=[
                FieldChange(field=f"segment {action.segment_id} status", before="in_progress", after="cleared"),
                *(
                    [FieldChange(field="duration_min (estimated -> reported)", before=estimated_total, after=actual_total_min)]
                    if actual_total_min is not None else []
                ),
            ],
        )
        self._commit()
        return newly

    # ------------------------------------------------------------ field conditions and machines
    def _sim_now(self) -> float:
        clocks = [m.clock_min for m in self.s.state.machines.values() if m.available]
        return min(clocks) if clocks else 0.0

    def resolve_condition(
        self,
        segment_id: str,
        status: str,
        reason: str,
        expected_version: int,
        resolved_at: datetime,
        snow_depth_m: float | None = None,
        observation_ids: list[str] | None = None,
    ) -> tuple[list[str], list[str]]:
        """An operator sets a segment's planning status after reviewing field reports.

        Returns (newly accessible, lost access) requirement IDs.
        """
        self._check_version(expected_version)
        if len(reason.strip()) < 5:
            raise SessionError("a condition decision needs a reason of at least 5 characters")
        if status not in ("open", "blocked", "unknown", "restricted"):
            raise SessionError("status must be open, blocked, restricted or unknown")
        st = self.s.state
        if segment_id not in st.status:
            raise NotFoundError(f"unknown segment {segment_id}")
        current = st.status[segment_id]
        if current == RuntimeStatus.in_progress:
            raise ConflictError(f"{segment_id} is being cleared; complete the action or mark the machine unavailable first")
        data = self.s.scenario.model_dump(mode="json")
        seg = next(x for x in data["segments"] if x["id"] == segment_id)
        sources = seg.setdefault("attribute_sources", {})
        depth_before = seg.get("snow_depth_m")
        if snow_depth_m is not None:
            if not (0 <= snow_depth_m <= 15):
                raise SessionError("snow_depth_m must be between 0 and 15")
            seg["snow_depth_m"] = snow_depth_m
            sources["snow_depth_m"] = AttributeSource.operator.value
        if status == "blocked" and seg.get("snow_depth_m") is None:
            raise SessionError(f"{segment_id} needs snow_depth_m to be planned as blocked (no depth is assumed)")
        seg["status"] = status
        sources["status"] = AttributeSource.operator.value
        self.s.scenario = Scenario.model_validate(data)
        self.network = RoadNetwork(self.s.scenario)
        st.status[segment_id] = RuntimeStatus(status)
        st.cleared_at.pop(segment_id, None)
        newly, lost = recompute_access(self.s.scenario, self.network, st, self._sim_now(), None)
        self.s.resolutions[segment_id] = Resolution(
            segment_id=segment_id,
            status=status,
            snow_depth_m=snow_depth_m,
            reason=reason.strip(),
            observation_ids=sorted(observation_ids or []),
            resolved_at=resolved_at,
        )
        self.s.rejected.clear()
        parts = [f"{current.value} -> {status}"]
        if snow_depth_m is not None:
            parts.append(f"snow depth {snow_depth_m} m")
        if observation_ids:
            parts.append(f"considered {len(observation_ids)} field report(s)")
        if newly:
            parts.append(f"access restored: {', '.join(newly)}")
        if lost:
            parts.append(f"access lost: {', '.join(lost)}")
        changes = [FieldChange(field=f"segment {segment_id} status", before=current.value, after=status)]
        if snow_depth_m is not None and snow_depth_m != depth_before:
            changes.append(FieldChange(field=f"segment {segment_id} snow_depth_m", before=depth_before, after=snow_depth_m))
        if observation_ids:
            changes.append(FieldChange(field="field reports considered", before=None, after=", ".join(sorted(observation_ids))))
        _record(
            self.s, "condition_resolved", segment_id=segment_id, reason=reason.strip(), detail="; ".join(parts),
            changes=changes, restored=list(newly), lost=list(lost),
        )
        self._commit()
        return newly, lost

    def set_machine_availability(self, machine_id: str, available: bool, reason: str, expected_version: int) -> str | None:
        """Mark a machine broken down / back in service. Returns the ID of an aborted action, if any.

        An in-progress action on a machine that breaks down is aborted: its
        segment returns to blocked (partial progress is not credited) and the
        planner stops assigning work to the machine.
        """
        self._check_version(expected_version)
        if len(reason.strip()) < 3:
            raise SessionError("a machine availability change needs a reason")
        st = self.s.state
        if machine_id not in st.machines:
            raise NotFoundError(f"unknown machine {machine_id}")
        m = st.machines[machine_id]
        if m.available == available:
            raise SessionError(f"{machine_id} is already {'available' if available else 'unavailable'}")
        aborted: str | None = None
        if not available and m.action_id is not None:
            action = next((a for a in self.s.actions if a.id == m.action_id), None)
            if action is not None:
                action.status = "aborted"
                st.status[action.segment_id] = RuntimeStatus.blocked
                st.in_progress_finish.pop(action.segment_id, None)
                aborted = action.id
            m.action_id = None
        m.available = available
        self.s.rejected.pop(machine_id, None)
        detail = f"aborted {aborted}; segment returned to blocked" if aborted else None
        changes = [FieldChange(field=f"machine {machine_id} available", before=not available, after=available)]
        if aborted:
            seg_id = next(a.segment_id for a in self.s.actions if a.id == aborted)
            changes.append(FieldChange(field=f"segment {seg_id} status", before="in_progress", after="blocked"))
        _record(
            self.s,
            "machine_unavailable" if not available else "machine_available",
            machine_id=machine_id,
            action_id=aborted,
            reason=reason.strip(),
            detail=detail,
            changes=changes,
        )
        self._commit()
        return aborted

    # ------------------------------------------------------------ field links
    def create_field_link(self, label: str, hours: int, now: datetime,
                          segments: list[str] | None = None) -> tuple[FieldLink, str]:
        """A new operation-scoped field link. The version changes, so concurrent link changes cannot be lost."""
        known = {seg.id for seg in self.s.scenario.segments}
        unknown = sorted({x for x in (segments or []) if x not in known})
        if unknown:
            raise SessionError(f"unknown road segment(s) for this operation: {', '.join(unknown)}", segments=unknown)
        active = [x for x in self.s.field_links if x.active(now)]
        if len(active) >= sharing.MAX_ACTIVE:
            raise ConflictError(f"this operation already has {sharing.MAX_ACTIVE} active field links; revoke one first")
        actor, verified = CURRENT_ACTOR.get()
        link, token = sharing.new_link(label, hours, now, self.s.field_links, actor, verified, segments)
        self.s.field_links.append(link)
        roads = f"; roads to check: {', '.join(link.segments)}" if link.segments else ""
        _record(self.s, "field_link_created", detail=f"link {link.id} ({link.label}), valid {hours} h{roads}",
                changes=[FieldChange(field=f"field link {link.id}", before=None,
                                     after=f"valid until {link.expires_at.isoformat(timespec='minutes')}")])
        self._commit()
        return link, token

    def revoke_field_link(self, link_id: str, now: datetime) -> FieldLink:
        link = next((x for x in self.s.field_links if x.id == link_id), None)
        if link is None:
            raise NotFoundError(f"unknown field link {link_id}")
        if link.revoked_at is not None:
            raise ConflictError(f"field link {link_id} is already revoked")
        link.revoked_at = now
        _record(self.s, "field_link_revoked", detail=f"link {link.id} ({link.label})",
                changes=[FieldChange(field=f"field link {link.id}", before="active" if now < link.expires_at else "expired",
                                     after="revoked")])
        self._commit()
        return link
