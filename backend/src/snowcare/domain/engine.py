"""State transitions shared by the automatic simulation and the human-approval session."""

from __future__ import annotations

from snowcare.domain.models import Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import ClearanceAction, PlanState, RuntimeStatus, refresh_access


class TransitionError(ValueError):
    """An action cannot be applied to the current state."""


def start_action(state: PlanState, action: ClearanceAction) -> None:
    m = state.machines[action.machine_id]
    if m.action_id is not None:
        raise TransitionError(f"machine {m.machine_id} is already assigned to {m.action_id}")
    if state.status[action.segment_id] != RuntimeStatus.blocked:
        raise TransitionError(f"segment {action.segment_id} is {state.status[action.segment_id].value}, not blocked")
    if m.node != action.start_node or abs(m.clock_min - action.start_time_min) > 1e-3:
        raise TransitionError("action was computed for a different machine position or time; recompute it")
    state.status[action.segment_id] = RuntimeStatus.in_progress
    state.in_progress_finish[action.segment_id] = action.finish_time_min
    m.action_id = action.id or action.candidate_id
    action.status = "in_progress"


def complete_action(
    scenario: Scenario,
    network: RoadNetwork,
    state: PlanState,
    action: ClearanceAction,
    actual_total_min: float | None = None,
) -> list[str]:
    """Apply a finished clearance: open the road, move the machine, recompute access."""
    if action.status != "in_progress":
        raise TransitionError(f"action {action.id or action.candidate_id} is {action.status}, not in progress")
    m = state.machines[action.machine_id]
    est = action.estimate
    total = est["total_min"] if actual_total_min is None else float(actual_total_min)
    if total < 0:
        raise TransitionError("actual_total_min must be non-negative")
    travel = min(est["travel_min"], total)
    finish = action.start_time_min + total

    state.status[action.segment_id] = RuntimeStatus.cleared
    state.in_progress_finish.pop(action.segment_id, None)
    state.cleared_at[action.segment_id] = finish
    m.node = action.end_node
    m.clock_min = finish
    m.busy_min += total
    m.travel_min += travel
    m.work_min += total - travel
    m.action_id = None
    action.status = "completed"
    action.actual_total_min = None if actual_total_min is None else total
    action.finish_time_min = round(finish, 3)
    return refresh_access(scenario, network, state, finish, action.id or action.candidate_id)
