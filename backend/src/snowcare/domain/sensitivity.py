"""Deterministic sensitivity analysis for the current recommendation.

The clearance-time model uses assumed snow depths, machine capacities,
travel speeds and setup times. This module re-runs the *same* planner for a
fixed, documented set of parameter variations and reports how often each
candidate ranks first.

It reports counts of executed configurations, never probabilities: "ranks
first in 9 of 11 tested configurations" is a statement about these runs, not
a chance of success in the field.
"""

from __future__ import annotations

from collections.abc import Collection
from enum import Enum

from pydantic import BaseModel, Field

from snowcare.domain.models import Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import ClearanceAction, PlanState, Policy, RuntimeStatus, evaluate_candidates

PARAMETERS = ("snow_depth", "capacity", "travel_speed", "setup_time")
PARAMETER_LABEL = {
    "snow_depth": "Snow depth on blocked roads",
    "capacity": "Machine clearance capacity",
    "travel_speed": "Machine travel speed",
    "setup_time": "Per-segment setup time",
}
DEFAULT_SPREAD = 0.25
MIN_SPREAD, MAX_SPREAD = 0.05, 0.6


class SensitivityError(ValueError):
    pass


class Robustness(str, Enum):
    robust = "robust"
    sensitive = "sensitive"
    insufficient_data = "insufficient_data"


class Configuration(BaseModel):
    name: str
    factors: dict[str, float]
    top_segment_id: str | None
    top_score: float | None
    top3: list[str]


class ParameterEffect(BaseModel):
    parameter: str
    label: str
    configurations: int
    top_changed: int


class SensitivityReport(BaseModel):
    machine_id: str
    spread: float
    configurations: list[Configuration]
    executed: int
    base_top_segment_id: str | None
    rank1_counts: dict[str, int]
    base_top_first_in: int
    preferred_action_changes: bool
    largest_effect: str | None
    effects: list[ParameterEffect]
    label: Robustness
    label_reason: str
    statement: str
    unknown_roads: list[str] = Field(default_factory=list)
    unknown_if_passable_top: str | None = None  # top choice if every unknown road turned out passable
    unknown_changes_top: bool = False
    note: str = Field(
        default=(
            "Counts of deterministic re-runs under the listed assumption changes. "
            "Not a probability of success and not a statistical calibration."
        )
    )


def configurations(spread: float = DEFAULT_SPREAD) -> list[tuple[str, dict[str, float]]]:
    """The fixed configuration set: base, each parameter low/high, then all-pessimistic and all-optimistic."""
    if not (MIN_SPREAD <= spread <= MAX_SPREAD):
        raise SensitivityError(f"spread must be between {MIN_SPREAD} and {MAX_SPREAD}")
    lo, hi = round(1 - spread, 4), round(1 + spread, 4)
    base = dict.fromkeys(PARAMETERS, 1.0)
    out = [("base", dict(base))]
    for p in PARAMETERS:
        out.append((f"{p} x{lo}", {**base, p: lo}))
        out.append((f"{p} x{hi}", {**base, p: hi}))
    # Pessimistic: deeper snow, weaker and slower machines, longer setup. Optimistic: the reverse.
    out.append(("all pessimistic", {"snow_depth": hi, "capacity": lo, "travel_speed": lo, "setup_time": hi}))
    out.append(("all optimistic", {"snow_depth": lo, "capacity": hi, "travel_speed": hi, "setup_time": lo}))
    return out


def scaled_scenario(scenario: Scenario, factors: dict[str, float]) -> Scenario:
    data = scenario.model_dump(mode="json")
    for s in data["segments"]:
        if s.get("snow_depth_m") is not None:
            s["snow_depth_m"] = min(15.0, s["snow_depth_m"] * factors["snow_depth"])
    for m in data["machines"]:
        m["capacity_m3_per_h"] = min(20000.0, m["capacity_m3_per_h"] * factors["capacity"])
        m["travel_speed_kmh"] = min(80.0, m["travel_speed_kmh"] * factors["travel_speed"])
        m["setup_min"] = min(240.0, m["setup_min"] * factors["setup_time"])
    return Scenario.model_validate(data)


def analyse(
    scenario: Scenario,
    state: PlanState,
    machine_id: str,
    excluded: Collection[str] = (),
    spread: float = DEFAULT_SPREAD,
    review_segments: Collection[str] = (),
    in_progress: dict[str, ClearanceAction] | None = None,
) -> SensitivityReport:
    """Re-rank the candidates for ``machine_id`` under every configuration.

    ``review_segments`` are segments whose condition is unknown, conflicting
    or contradicted on the paths of the base recommendation; their presence
    makes the label ``insufficient_data`` whatever the re-runs show.
    """
    if machine_id not in state.machines:
        raise SensitivityError(f"unknown machine {machine_id}")
    from snowcare.domain.simulate import apply_lookahead  # local import: simulate imports planner too

    def rank(sc: Scenario, st: PlanState):
        net = RoadNetwork(sc)
        cands = evaluate_candidates(sc, net, st, machine_id, Policy.snowcare, excluded)
        if sc.parameters.planning_mode == "lookahead":  # rank exactly as the live recommendation does
            cands = apply_lookahead(sc, net, st, cands, dict(in_progress or {}))
        return cands

    configs = configurations(spread)
    results: list[Configuration] = []
    base_cands = None
    for name, factors in configs:
        sc = scenario if name == "base" else scaled_scenario(scenario, factors)
        cands = rank(sc, state.model_copy(deep=True))
        if name == "base":
            base_cands = cands
        best = cands.best
        results.append(
            Configuration(
                name=name,
                factors=factors,
                top_segment_id=best.segment_id if best else None,
                top_score=round(best.score, 4) if best else None,
                top3=[c.segment_id for c in cands.feasible[:3]],
            )
        )

    base_top = results[0].top_segment_id
    counts: dict[str, int] = {}
    for r in results:
        if r.top_segment_id:
            counts[r.top_segment_id] = counts.get(r.top_segment_id, 0) + 1
    effects = []
    for p in PARAMETERS:
        mine = [r for r in results if r.name.startswith(f"{p} ")]
        effects.append(
            ParameterEffect(
                parameter=p,
                label=PARAMETER_LABEL[p],
                configurations=len(mine),
                top_changed=sum(1 for r in mine if r.top_segment_id != base_top),
            )
        )
    ranked = sorted(effects, key=lambda e: (-e.top_changed, PARAMETERS.index(e.parameter)))
    largest = ranked[0].parameter if ranked[0].top_changed > 0 else None
    n = len(results)
    first_in = counts.get(base_top, 0) if base_top else 0
    changes = any(r.top_segment_id != base_top for r in results)

    gaps = sorted(set(review_segments) | {g.segment_id for g in (base_cands.data_gaps if base_cands else [])})
    if base_top is None:
        label, why = Robustness.insufficient_data, "No feasible clearance action for this machine in the base case."
    elif gaps:
        label, why = (
            Robustness.insufficient_data,
            f"Road condition is unknown or disputed on {', '.join(gaps)}, which affects this recommendation.",
        )
    elif not changes:
        label, why = Robustness.robust, f"{base_top} ranks first in all {n} tested configurations."
    else:
        label, why = (
            Robustness.sensitive,
            f"The first-ranked action changes in {n - first_in} of {n} tested configurations"
            + (f"; {PARAMETER_LABEL[largest].lower()} has the largest effect." if largest else "."),
        )
    statement = (
        f"Candidate {base_top} ranks first in {first_in} of {n} tested configurations."
        if base_top else f"No feasible candidate in the base case ({n} configurations executed)."
    )
    # Missing data: would the choice change if every road of unknown condition turned out passable?
    unknown = sorted(k for k, v in state.status.items() if v == RuntimeStatus.unknown)
    unknown_top = None
    if unknown and base_top is not None:
        st = state.model_copy(deep=True)
        for k in unknown:
            st.status[k] = RuntimeStatus.open
        from snowcare.domain.planner import recompute_access

        recompute_access(scenario, RoadNetwork(scenario), st, st.machines[machine_id].clock_min, None)
        alt = rank(scenario, st).best
        unknown_top = alt.segment_id if alt else None
    return SensitivityReport(
        unknown_roads=unknown,
        unknown_if_passable_top=unknown_top,
        unknown_changes_top=bool(unknown) and unknown_top != base_top,
        machine_id=machine_id,
        spread=spread,
        configurations=results,
        executed=n,
        base_top_segment_id=base_top,
        rank1_counts=dict(sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))),
        base_top_first_in=first_in,
        preferred_action_changes=changes,
        largest_effect=largest,
        effects=effects,
        label=label,
        label_reason=why,
        statement=statement,
    )
