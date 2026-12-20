"""Deterministic, event-driven replay of a clearance policy over a scenario.

Machines never teleport: each decision is made from the machine's current
node using only passable roads, and a machine is busy for the full
travel + setup + clearing time. Segments being cleared by one machine are
never offered to another. After every completion the graph, machine
reachability, medical access and all candidate actions are recomputed.
"""

from __future__ import annotations

from pydantic import BaseModel, Field

from snowcare.domain.engine import complete_action, start_action
from snowcare.domain.models import Scenario, Urgency
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import (
    EPS,
    AccessRecord,
    CandidateSet,
    ClearanceAction,
    OptionValue,
    PlanState,
    Policy,
    ReasonCode,
    Selection,
    active_requirements,
    evaluate_candidates,
    explain,
    initial_state,
    why_not,
)

MAX_STEPS = 10_000


class TimelinePoint(BaseModel):
    time_min: float
    accessible: int
    accessible_on_time: int
    event: str


class Metrics(BaseModel):
    requirements_total: int
    initially_accessible: int
    restored_access: int
    restored_before_deadline: int
    time_critical_total: int
    time_critical_before_deadline: int
    still_unreachable: int
    weighted_access_restored: float
    cleared_links: int
    total_clearance_min: float
    total_travel_min: float
    total_operational_min: float
    machine_utilisation: float = Field(description="Busy time / total shift time across available machines")
    makespan_min: float


class SimulationResult(BaseModel):
    scenario_id: str
    policy: Policy
    actions: list[ClearanceAction]
    access: list[AccessRecord]
    timeline: list[TimelinePoint]
    metrics: Metrics
    disclaimer: str = (
        "Scenario simulation using configurable estimation assumptions. "
        "Not a prediction of real clearance times or outcomes."
    )


def compute_metrics(scenario: Scenario, state: PlanState, actions: list[ClearanceAction]) -> Metrics:
    reqs = {r.id: r for r in active_requirements(scenario)}
    recs = [state.access[r] for r in sorted(reqs)]
    restored = [a for a in recs if a.accessible and not a.initially_accessible]
    critical = {Urgency.critical, Urgency.high}
    tc = [a for a in recs if reqs[a.requirement_id].urgency in critical]
    weights = scenario.parameters.urgency_weights
    late = scenario.parameters.late_access_value
    machines = [m for m in scenario.machines if m.available]
    shift_total = sum(m.operating_time_min for m in machines)
    busy = sum(state.machines[m.id].busy_min for m in machines)
    done = [a for a in actions if a.status == "completed"]
    return Metrics(
        requirements_total=len(recs),
        initially_accessible=sum(a.initially_accessible for a in recs),
        restored_access=len(restored),
        restored_before_deadline=sum(bool(a.meets_deadline) for a in restored),
        time_critical_total=len(tc),
        time_critical_before_deadline=sum(bool(a.meets_deadline) for a in tc),
        still_unreachable=sum(not a.accessible for a in recs),
        weighted_access_restored=round(
            sum(weights[reqs[a.requirement_id].urgency] * (1.0 if a.meets_deadline else late) for a in restored), 3
        ),
        cleared_links=len(done),
        total_clearance_min=round(sum(state.machines[m].work_min for m in state.machines), 2),
        total_travel_min=round(sum(state.machines[m].travel_min for m in state.machines), 2),
        total_operational_min=round(busy, 2),
        machine_utilisation=round(busy / shift_total, 4) if shift_total else 0.0,
        makespan_min=round(max((a.finish_time_min for a in done), default=0.0), 2),
    )


def _timeline_point(state: PlanState, t: float, event: str) -> TimelinePoint:
    recs = state.access.values()
    return TimelinePoint(
        time_min=round(t, 2),
        accessible=sum(r.accessible for r in recs),
        accessible_on_time=sum(bool(r.accessible and r.meets_deadline) for r in recs),
        event=event,
    )


def simulate(scenario: Scenario, policy: Policy, network: RoadNetwork | None = None) -> SimulationResult:
    network = network or RoadNetwork(scenario)
    state = initial_state(scenario, network)
    actions: list[ClearanceAction] = []
    timeline = [_timeline_point(state, 0.0, "start")]
    run_policy(scenario, network, state, policy, actions, timeline, {})
    return SimulationResult(
        scenario_id=scenario.id,
        policy=policy,
        actions=actions,
        access=[state.access[k] for k in sorted(state.access)],
        timeline=timeline,
        metrics=compute_metrics(scenario, state, actions),
    )


def run_policy(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    policy: Policy,
    actions: list[ClearanceAction],
    timeline: list[TimelinePoint],
    in_progress: dict[str, ClearanceAction],
    id_prefix: str | None = None,
) -> None:
    """Advance ``state`` event by event until no machine can do more. Mutates its arguments.

    ``in_progress`` maps machine_id to an action already started (e.g. from a live session).
    """
    prefix = id_prefix or policy.value[:2].upper()
    waiting: set[str] = set()
    idle = {mid for mid, m in state.machines.items() if m.available and mid not in in_progress}

    for _ in range(MAX_STEPS):
        deciders = sorted((state.machines[m].clock_min, m) for m in idle - waiting)
        next_done = min(((a.finish_time_min, mid) for mid, a in in_progress.items()), default=None)

        if next_done is not None and (not deciders or next_done[0] <= deciders[0][0]):
            mid = next_done[1]
            action = in_progress.pop(mid)
            newly = complete_action(scenario, network, state, action)
            label = f"{action.id} cleared {action.segment_id}" + (f"; access restored: {', '.join(newly)}" if newly else "")
            timeline.append(_timeline_point(state, action.finish_time_min, label))
            if state.machines[mid].available:
                idle.add(mid)
            # A completion can open new reachable work for machines that were waiting.
            for w in waiting:
                ws = state.machines[w]
                ws.clock_min = max(ws.clock_min, action.finish_time_min)
            waiting.clear()
            continue

        if not deciders:
            break

        _, mid = deciders[0]
        excluded = {a.segment_id for a in in_progress.values()}
        if policy == Policy.lookahead:
            best = rollout_choice(scenario, network, state, mid, excluded, in_progress)
        else:
            best = evaluate_candidates(scenario, network, state, mid, policy, excluded).best
        if best is None:
            waiting.add(mid)
            continue
        best.id = f"{prefix}-{len(actions) + 1:03d}"
        start_action(state, best)
        actions.append(best)
        in_progress[mid] = best
        idle.discard(mid)
    else:  # pragma: no cover - guards against an infinite loop bug
        raise RuntimeError("simulation did not terminate")


ROLLOUT_OPTIONS = 4


def shift_value(m: Metrics) -> tuple:
    """Objective used to compare whole-shift outcomes: the planner's urgency x deadline value first,
    then time-critical requirements on time, then the number restored."""
    return (m.weighted_access_restored, m.time_critical_before_deadline, m.restored_access)


def rollout_choice(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    machine_id: str,
    excluded: set[str],
    in_progress: dict[str, ClearanceAction],
) -> ClearanceAction | None:
    """One-decision rollout of the greedy policy (Bertsekas-style rollout).

    The greedy candidates are ranked as usual; for the top few, the rest of the shift is replayed with
    the greedy policy for every machine, and the first move with the best whole-shift outcome is chosen.
    The greedy choice is always among the options and wins ties, so a rollout decision is never worse than
    the greedy continuation from the same state under this deterministic model. It is still a heuristic:
    only a few first moves are tried and later decisions are greedy.
    """
    cands = evaluate_candidates(scenario, network, state, machine_id, Policy.snowcare, excluded)
    return apply_lookahead(scenario, network, state, cands, in_progress).best


def apply_lookahead(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    cands: CandidateSet,
    in_progress: dict[str, ClearanceAction],
) -> CandidateSet:
    """Reorder greedy candidates so the first is the best of the top few over the rest of the shift.

    Only used when some candidate has medical benefit; road-class fallback order is left alone.
    """
    if len(cands.feasible) < 2 or not cands.medical_benefit_available:
        return cands
    values: list[OptionValue] = []
    best_i, best_key = 0, None
    for rank, cand in enumerate(cands.feasible[:ROLLOUT_OPTIONS]):
        st = state.model_copy(deep=True)
        carried = {mid: a.model_copy(deep=True) for mid, a in in_progress.items()}
        first = cand.model_copy(deep=True)
        start_action(st, first)
        carried[first.machine_id] = first
        run_policy(scenario, network, st, Policy.snowcare, [first], [], carried, id_prefix="RO")
        m = compute_metrics(scenario, st, [])
        values.append(OptionValue(
            segment_id=cand.segment_id, greedy_rank=rank + 1, weighted_access=m.weighted_access_restored,
            time_critical_on_time=m.time_critical_before_deadline, restored=m.restored_access,
        ))
        key = (shift_value(m), -rank)
        if best_key is None or key > best_key:
            best_i, best_key = rank, key
    feasible = [c.model_copy(deep=True) for c in cands.feasible]
    chosen = feasible.pop(best_i)
    ordered = [chosen, *feasible]
    for i, c in enumerate(ordered, start=1):
        c.rank = i
    if best_i != 0:
        cv = values[best_i]
        by_seg = {v.segment_id: v for v in values}
        tol = scenario.parameters.score_tie_tolerance
        chosen.reason_codes = [c for c in chosen.reason_codes if c not in (ReasonCode.LOWER_BENEFIT, ReasonCode.TIE_BROKEN)]
        chosen.reason_codes.append(ReasonCode.LOOKAHEAD_BEST)
        chosen.not_selected = None
        for c in ordered[1:]:
            ov = by_seg.get(c.segment_id)
            if ov is not None and c.score > chosen.score + max(tol, EPS):
                # Ranked above the choice by immediate score, displaced by the whole-shift outcome.
                c.reason_codes = [k for k in c.reason_codes if k not in (ReasonCode.LOWER_BENEFIT, ReasonCode.TIE_BROKEN, ReasonCode.HIGHEST_BENEFIT)]
                c.reason_codes.append(ReasonCode.LOOKAHEAD_LOWER)
                c.not_selected = (
                    f"Not selected: higher immediate score ({c.score:.2f} vs {chosen.score:.2f}), but over the rest of the "
                    f"shift starting with {chosen.segment_id} gives more urgency-weighted access "
                    f"({cv.weighted_access} vs {ov.weighted_access})."
                )
            else:
                c.not_selected = why_not(c, chosen, tol)
    # Ranks changed, so the rank-dependent wording ("Selected ..." / "Alternative #n") is rebuilt.
    for c in ordered:
        c.explanation = explain(c, network, scenario)
    return cands.model_copy(update={
        "feasible": ordered,
        "selection": Selection(greedy_top=cands.feasible[0].segment_id, chosen=chosen.segment_id, options=values),
    })


class Comparison(BaseModel):
    scenario_id: str
    baseline: SimulationResult
    snowcare: SimulationResult  # SnowCare as the operator uses it (the scenario's planning mode)
    summary: list[dict]
    verdict: str
    greedy: SimulationResult | None = None  # plain greedy SnowCare, shown for reference when the mode is lookahead
    lookahead_note: str | None = None
    disclaimer: str = (
        "Both strategies receive identical inputs: road network, blockages, machines, shift limits, "
        "clearance-time assumptions and medical requirements. Road class is a transparent proxy for "
        "conventional fixed-priority ordering, not a model of any agency's actual dispatch process. "
        "Results are scenario simulations, not evidence of real-world performance."
    )


METRIC_LABELS = [
    ("restored_access", "Medical requirements with restored facility access", "higher"),
    ("restored_before_deadline", "Restored before clinician-set deadline", "higher"),
    ("time_critical_before_deadline", "Time-critical requirements with on-time access (incl. accessible at start)", "higher"),
    ("still_unreachable", "Medical requirements still unreachable", "lower"),
    ("weighted_access_restored", "Urgency-weighted access restored", "higher"),
    ("cleared_links", "Road links cleared", "neutral"),
    ("total_clearance_min", "Total setup + clearing time (min)", "neutral"),
    ("total_travel_min", "Total machine travel time (min)", "neutral"),
    ("machine_utilisation", "Machine utilisation (share of shift)", "neutral"),
]


def build_comparison(
    baseline: SimulationResult, snowcare: SimulationResult, greedy: SimulationResult | None = None
) -> Comparison:
    b, s = baseline.metrics.model_dump(), snowcare.metrics.model_dump()
    g = greedy.metrics.model_dump() if greedy is not None else None
    summary = [
        {"metric": key, "label": label, "better": better, "baseline": b[key], "snowcare": s[key],
         **({"greedy": g[key]} if g is not None else {})}
        for key, label, better in METRIC_LABELS
    ]
    better, worse = [], []
    for key, label, direction in METRIC_LABELS:
        if direction == "neutral" or b[key] == s[key]:
            continue
        snowcare_better = (s[key] > b[key]) == (direction == "higher")
        (better if snowcare_better else worse).append(f"{label.lower()} ({b[key]} → {s[key]})")
    if not better and not worse:
        verdict = "In this scenario both strategies produce the same medical-access outcome."
    elif better and not worse:
        verdict = "In this simulated scenario the medical-access-aware plan does better on " + "; ".join(better) + "."
    elif worse and not better:
        verdict = "In this simulated scenario the road-class baseline does better on " + "; ".join(worse) + "."
    else:
        verdict = (
            "Mixed result in this simulated scenario. Medical-access-aware plan better on: "
            + "; ".join(better)
            + ". Road-class baseline better on: "
            + "; ".join(worse)
            + "."
        )
    note = None
    if greedy is not None:
        sv, gv = shift_value(snowcare.metrics), shift_value(greedy.metrics)
        if sv > gv:
            note = (
                f"The shift lookahead improves on plain greedy here: urgency-weighted access "
                f"{greedy.metrics.weighted_access_restored} → {snowcare.metrics.weighted_access_restored}, "
                f"restored {greedy.metrics.restored_access} → {snowcare.metrics.restored_access}."
            )
        elif sv == gv:
            note = "The shift lookahead and plain greedy reach the same medical-access outcome here."
        else:  # not expected (the greedy choice is always an option), reported if it ever happens
            note = "Plain greedy reaches a better outcome than the shift lookahead here."
    return Comparison(
        scenario_id=baseline.scenario_id, baseline=baseline, snowcare=snowcare, summary=summary, verdict=verdict,
        greedy=greedy, lookahead_note=note,
    )


def planner_policy(scenario: Scenario) -> Policy:
    return Policy.lookahead if scenario.parameters.planning_mode == "lookahead" else Policy.snowcare


def compare(scenario: Scenario) -> Comparison:
    network = RoadNetwork(scenario)
    planner = planner_policy(scenario)
    greedy = simulate(scenario, Policy.snowcare, network) if planner == Policy.lookahead else None
    return build_comparison(simulate(scenario, Policy.baseline, network), simulate(scenario, planner, network), greedy)
