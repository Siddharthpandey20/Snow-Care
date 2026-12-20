"""Every cut-off reason shown to an operator is checked against the road network itself, on every bundled scenario.

The reasons in ``domain/cutoff.py`` are unit-tested on small hand-built networks (``test_cutoff.py``). These tests
take the opposite view: whatever the explanation says, re-derive it from the network and the runtime status.

- Exactly the patients without a passable route are explained, each once (none missed, none double-counted).
- Every road named as blocked, being cleared or unchecked has that status now.
- The roads that are not passable on the stated route are exactly the roads named: nothing hidden.
- Opening the named roads reconnects the patient; "no road" stays unreachable with every road open.

Run on the opening state, after the first clearance of each scenario is under way, and with every blocked road
marked unchecked, so the "being cleared" and "unknown" cases are exercised on real data. "No road" occurs in no
bundled network; it is covered in ``test_cutoff.py``.
"""

from __future__ import annotations

import pytest

from snowcare.domain.cutoff import cutoff_reasons
from snowcare.domain.engine import start_action
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import (
    PASSABLE,
    Policy,
    RuntimeStatus,
    active_requirements,
    evaluate_candidates,
    initial_state,
    requirement_routes,
)
from snowcare.scenarios import load_all

SCENARIOS = sorted(load_all())


def _states(sid: str):
    sc = load_all()[sid]
    net = RoadNetwork(sc)
    st = initial_state(sc, net)
    yield "opening", sc, net, st
    st = st.model_copy(deep=True)
    for m in sorted(st.machines):
        best = evaluate_candidates(sc, net, st, m, Policy.snowcare).best
        if best is not None:
            start_action(st, best)
    yield "first jobs under way", sc, net, st
    # Field crews have not confirmed anything: every blocked road becomes unchecked, so reasons turn into checks.
    st = initial_state(sc, net)
    for k, v in st.status.items():
        if v == RuntimeStatus.blocked:
            st.status[k] = RuntimeStatus.unknown
    yield "blocked roads unchecked", sc, net, st


LABELS = ("opening", "first jobs under way", "blocked roads unchecked")
CASES = [(sid, label) for sid in SCENARIOS for label in LABELS]


def _case(sid: str, label: str):
    return next(x for x in _states(sid) if x[0] == label)[1:]


def _reachable(sc, net, status: dict[str, RuntimeStatus], open_ids: set[str]) -> dict[str, bool]:
    passable = {k for k, v in status.items() if v.value in PASSABLE} | open_ids
    return {k: r is not None for k, r in requirement_routes(sc, net, passable).items()}


@pytest.mark.parametrize(("sid", "label"), CASES)
def test_every_cut_off_patient_is_explained_once_and_only_those(sid, label):
    sc, net, st = _case(sid, label)
    reasons = cutoff_reasons(sc, net, st)
    cut = {r.id for r in active_requirements(sc) if not st.access[r.id].accessible}
    assert set(reasons) == cut
    assert all(c.requirement_id == k for k, c in reasons.items())


@pytest.mark.parametrize(("sid", "label"), CASES)
def test_named_roads_have_the_status_the_reason_gives_them(sid, label):
    sc, net, st = _case(sid, label)
    for c in cutoff_reasons(sc, net, st).values():
        assert all(st.status[s] == RuntimeStatus.blocked for s in c.blocked), c
        assert all(st.status[s] == RuntimeStatus.in_progress for s in c.being_cleared), c
        assert all(st.status[s] == RuntimeStatus.unknown for s in c.unknown + c.unknown_shortcut), c
        assert set(c.no_depth) <= set(c.blocked)
        assert len(set(c.blocked)) == len(c.blocked) and len(set(c.route_segment_ids)) == len(c.route_segment_ids)


@pytest.mark.parametrize(("sid", "label"), CASES)
def test_the_named_roads_are_all_that_stands_in_the_way(sid, label):
    sc, net, st = _case(sid, label)
    for c in cutoff_reasons(sc, net, st).values():
        if c.kind == "no_road":
            continue
        closed_on_route = {s for s in c.route_segment_ids if st.status[s].value not in PASSABLE}
        assert closed_on_route == set(c.blocked) | set(c.being_cleared) | set(c.unknown), c


@pytest.mark.parametrize(("sid", "label"), CASES)
def test_opening_the_named_roads_reconnects_the_patient(sid, label):
    sc, net, st = _case(sid, label)
    everything = set(st.status)
    for rid, c in cutoff_reasons(sc, net, st).items():
        if c.kind == "no_road":
            assert not _reachable(sc, net, st.status, everything)[rid], c
            continue
        named = set(c.blocked) | set(c.being_cleared) | set(c.unknown)
        assert named, c
        assert _reachable(sc, net, st.status, named)[rid], c
        assert not _reachable(sc, net, st.status, set())[rid], c


def test_the_cases_exercise_each_reason_found_in_real_networks():
    kinds = set()
    for sid, label in CASES:
        sc, net, st = _case(sid, label)
        kinds |= {c.kind for c in cutoff_reasons(sc, net, st).values()}
    assert {"blocked", "being_cleared", "unknown"} <= kinds, kinds
