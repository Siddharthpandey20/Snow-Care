"""What-if: the consequences of choosing a different next clearance, replayed over the rest of the shift.

For each option, the live session state is copied (including other machines' in-progress work), the
option is started for the deciding machine, and every machine then follows the plain greedy SnowCare policy
until no more work fits in its shift. That is the same replay the shift lookahead uses to rank first moves,
so the recommended option's figures here equal the lookahead's own. The strategy comparison applies the
lookahead at every later decision too, so its whole-shift totals can be higher (never lower in the bundled
scenarios; ``test_whatif.py``). Outcomes per medical requirement are compared with the recommended option.

This is a deterministic replay under the scenario's estimation assumptions, not a forecast. It shows
what the greedy policy would do next under each first choice; it does not search every sequence and
does not claim the best option it finds is optimal.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from snowcare.domain.engine import start_action
from snowcare.domain.models import Scenario, Urgency
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import ClearanceAction, PlanState, Policy, candidate_by_segment, evaluate_candidates
from snowcare.domain.simulate import Metrics, apply_lookahead, compute_metrics, run_policy, shift_value

MAX_OPTIONS = 4


class WhatIfError(ValueError):
    pass


class RequirementOutcome(BaseModel):
    requirement_id: str
    urgency: Urgency
    accessible: bool
    access_time_min: float | None
    meets_deadline: bool | None


class OutcomeChange(BaseModel):
    requirement_id: str
    urgency: Urgency
    change: str  # gains_access | loses_access | earlier | later | now_on_time | now_late
    text: str


class WhatIfOption(BaseModel):
    segment_id: str
    recommended: bool
    first_finish_min: float
    sequence: list[dict]
    metrics: Metrics
    outcomes: list[RequirementOutcome]
    changes: list[OutcomeChange] = Field(default_factory=list)


class WhatIfReport(BaseModel):
    machine_id: str
    clock_min: float
    recommended_segment_id: str
    options: list[WhatIfOption]
    best_over_shift: str
    greedy_differs: bool
    statement: str
    method: str = (
        "Each option is started now; then every machine follows plain greedy SnowCare for the rest of its shift "
        "(the replay the shift lookahead uses to rank first moves), under the same estimation assumptions. The "
        "strategy comparison also applies the lookahead at every later decision, so its totals can be higher. "
        "Deterministic replay, not a forecast; not an exhaustive search."
    )


def _fmt(t: float) -> str:
    return f"T+{t / 60:.1f} h"


def _outcomes(scenario: Scenario, state: PlanState) -> list[RequirementOutcome]:
    reqs = {r.id: r for r in scenario.requirements if r.active}
    out = []
    for rid in sorted(reqs):
        rec = state.access[rid]
        out.append(
            RequirementOutcome(
                requirement_id=rid,
                urgency=reqs[rid].urgency,
                accessible=rec.accessible,
                access_time_min=None if rec.access_time_min is None else round(rec.access_time_min, 1),
                meets_deadline=rec.meets_deadline,
            )
        )
    return out


def _diff(base: list[RequirementOutcome], alt: list[RequirementOutcome]) -> list[OutcomeChange]:
    by_id = {o.requirement_id: o for o in base}
    changes: list[OutcomeChange] = []
    for a in alt:
        b = by_id.get(a.requirement_id)
        if b is None:
            continue
        rid = a.requirement_id

        def add(kind: str, text: str) -> None:
            changes.append(OutcomeChange(requirement_id=rid, urgency=a.urgency, change=kind, text=f"{rid}: {text}"))

        if a.accessible and not b.accessible:
            add("gains_access", f"gains access at {_fmt(a.access_time_min)} (not restored under the recommendation)")
        elif b.accessible and not a.accessible:
            add("loses_access", f"not restored within the shift (restored at {_fmt(b.access_time_min)} under the recommendation)")
        elif a.accessible and b.accessible and a.access_time_min is not None and b.access_time_min is not None:
            if a.meets_deadline and not b.meets_deadline:
                add("now_on_time", f"reaches care before the deadline ({_fmt(a.access_time_min)} vs {_fmt(b.access_time_min)})")
            elif b.meets_deadline and not a.meets_deadline:
                add("now_late", f"misses the deadline ({_fmt(a.access_time_min)} vs {_fmt(b.access_time_min)})")
            elif abs(a.access_time_min - b.access_time_min) >= 1.0:
                kind = "earlier" if a.access_time_min < b.access_time_min else "later"
                delta = abs(a.access_time_min - b.access_time_min) / 60
                add(kind, f"access {delta:.1f} h {kind} ({_fmt(a.access_time_min)} vs {_fmt(b.access_time_min)})")
    order = {"loses_access": 0, "now_late": 1, "gains_access": 2, "now_on_time": 3, "later": 4, "earlier": 5}
    return sorted(changes, key=lambda c: (order[c.change], c.requirement_id))


def _replay(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    actions: list[ClearanceAction],
    option: ClearanceAction,
) -> tuple[PlanState, list[ClearanceAction], list[ClearanceAction]]:
    """Returns (final state, carried-over in-progress actions, new actions starting with the option)."""
    st = state.model_copy(deep=True)
    carried = [a.model_copy(deep=True) for a in actions if a.status == "in_progress"]
    in_progress = {a.machine_id: a for a in carried}
    first = option.model_copy(deep=True)
    first.id = "WI-000"
    start_action(st, first)
    in_progress[first.machine_id] = first
    done: list[ClearanceAction] = [first]
    run_policy(scenario, network, st, Policy.snowcare, done, [], in_progress, id_prefix="WI")
    return st, carried, done


_value = shift_value


def what_if(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    actions: list[ClearanceAction],
    machine_id: str,
    segment_ids: list[str] | None = None,
    excluded: set[str] | None = None,
) -> WhatIfReport:
    if machine_id not in state.machines:
        raise WhatIfError(f"unknown machine {machine_id}")
    if state.machines[machine_id].action_id is not None:
        raise WhatIfError(f"machine {machine_id} is busy")
    cands = evaluate_candidates(scenario, network, state, machine_id, Policy.snowcare, excluded or set())
    if scenario.parameters.planning_mode == "lookahead":
        # The session recommends the lookahead choice; compare against that, not the raw greedy top.
        in_progress = {a.machine_id: a for a in actions if a.status == "in_progress"}
        cands = apply_lookahead(scenario, network, state, cands, in_progress)
    if cands.best is None:
        raise WhatIfError(f"no feasible clearance for machine {machine_id}")
    rec = cands.best
    chosen = [c.segment_id for c in cands.feasible[:3]] if not segment_ids else list(dict.fromkeys(segment_ids))
    if rec.segment_id not in chosen:
        chosen.insert(0, rec.segment_id)
    if len(chosen) > MAX_OPTIONS:
        raise WhatIfError(f"at most {MAX_OPTIONS} options, including the recommendation")
    options: list[WhatIfOption] = []
    base_outcomes: list[RequirementOutcome] | None = None
    for seg_id in chosen:
        cand = candidate_by_segment(cands, seg_id)
        if cand is None:
            why = next((i.reason for i in cands.infeasible if i.segment_id == seg_id), "not a blocked segment")
            raise WhatIfError(f"{seg_id} is not a feasible option for {machine_id}: {why}")
        st, carried, done = _replay(scenario, network, state, actions, cand)
        completed = [a for a in actions if a.status == "completed"]
        metrics = compute_metrics(scenario, st, [*completed, *carried, *done])
        outcomes = _outcomes(scenario, st)
        if seg_id == rec.segment_id:
            base_outcomes = outcomes
        options.append(
            WhatIfOption(
                segment_id=seg_id,
                recommended=seg_id == rec.segment_id,
                first_finish_min=cand.finish_time_min,
                sequence=[
                    {"machine_id": a.machine_id, "segment_id": a.segment_id, "start_min": a.start_time_min,
                     "finish_min": a.finish_time_min}
                    for a in done
                ],
                metrics=metrics,
                outcomes=outcomes,
            )
        )
    assert base_outcomes is not None
    for o in options:
        if not o.recommended:
            o.changes = _diff(base_outcomes, o.outcomes)
    rec_opt = next(o for o in options if o.recommended)
    best = max(options, key=lambda o: (_value(o.metrics), o.recommended))
    differs = best.segment_id != rec_opt.segment_id
    if differs:
        statement = (
            f"Over the rest of the shift, starting with {best.segment_id} instead of the recommended "
            f"{rec_opt.segment_id} gives more urgency-weighted access ({best.metrics.weighted_access_restored} vs "
            f"{rec_opt.metrics.weighted_access_restored}) under these assumptions. The recommendation looks only a "
            f"limited way ahead (greedy, or the best of the top few); consider the alternative and record a reason "
            f"if you override."
        )
    else:
        statement = (
            f"None of the tested alternatives does better over the rest of the shift than the recommended "
            f"{rec_opt.segment_id} under these assumptions."
        )
    return WhatIfReport(
        machine_id=machine_id,
        clock_min=round(state.machines[machine_id].clock_min, 2),
        recommended_segment_id=rec_opt.segment_id,
        options=options,
        best_over_shift=best.segment_id,
        greedy_differs=differs,
        statement=statement,
    )
