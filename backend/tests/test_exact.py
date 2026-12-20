"""The exhaustive single-machine search used to measure the heuristics' optimality gap (docs/OPTIMALITY.md)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from snowcare import scenarios
from snowcare.domain.exact import ExactSearchError, best_single_machine_order
from snowcare.domain.planner import Policy
from snowcare.domain.simulate import shift_value, simulate

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
from optimality_gap import grid_instance  # noqa: E402


@pytest.mark.parametrize("seed", range(8))
def test_pruning_never_changes_the_optimum(seed):
    sc = grid_instance(seed, 3, 3, 3, 0.55, 300)
    pruned = best_single_machine_order(sc)
    full = best_single_machine_order(sc, prune=False)
    assert pruned.complete and full.complete
    assert pruned.value == full.value
    assert pruned.nodes <= full.nodes


@pytest.mark.parametrize("seed", range(10))
def test_no_heuristic_beats_the_exhaustive_optimum(seed):
    sc = grid_instance(seed, 3, 4, 4, 0.55, 300)
    ex = best_single_machine_order(sc)
    assert ex.complete
    for policy in (Policy.baseline, Policy.snowcare, Policy.lookahead):
        assert shift_value(simulate(sc, policy).metrics) <= ex.value, policy


def test_the_optimal_order_replays_to_the_reported_value():
    sc = grid_instance(3, 3, 4, 4, 0.55, 300)
    ex = best_single_machine_order(sc)
    # Replaying the order with the planner's own transitions reproduces the value.
    from snowcare.domain.engine import complete_action, start_action
    from snowcare.domain.network import RoadNetwork
    from snowcare.domain.planner import evaluate_candidates, initial_state
    from snowcare.domain.simulate import compute_metrics

    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    for i, segment_id in enumerate(ex.order):
        cand = next(c for c in evaluate_candidates(sc, net, st, "M1", Policy.baseline).feasible if c.segment_id == segment_id)
        cand.id = f"R-{i}"
        start_action(st, cand)
        complete_action(sc, net, st, cand)
    assert shift_value(compute_metrics(sc, st, [])) == ex.value


def test_kupwara_1m_snowcare_attains_the_single_machine_optimum():
    sc = scenarios.get("kupwara-1m")
    ex = best_single_machine_order(sc)
    assert ex.complete
    assert shift_value(simulate(sc, Policy.lookahead).metrics) == ex.value
    assert shift_value(simulate(sc, Policy.baseline).metrics) < ex.value


def test_the_gap_is_real_in_both_directions():
    """Instances from docs/OPTIMALITY.md family A where the heuristics fall short of the exhaustive optimum."""
    # Seed 7: plain greedy loses, and the shift lookahead recovers the optimum.
    sc = grid_instance(7, 3, 4, 4, 0.55, 300)
    ex = best_single_machine_order(sc)
    assert shift_value(simulate(sc, Policy.snowcare).metrics) < ex.value
    assert shift_value(simulate(sc, Policy.lookahead).metrics) == ex.value
    # Seed 35: neither heuristic finds the optimum. SnowCare is not optimal, and this test says so.
    sc = grid_instance(35, 3, 4, 4, 0.55, 300)
    ex = best_single_machine_order(sc)
    assert shift_value(simulate(sc, Policy.lookahead).metrics) < ex.value


def test_only_single_machine_scenarios_are_searched():
    with pytest.raises(ExactSearchError):
        best_single_machine_order(scenarios.get("kupwara-2m"))
