"""Why is a patient cut off, and what would reconnect them?

For each active medical requirement with no passable route to its assigned facility, this explains the
situation in terms an operator can act on, independently of any one machine:

- ``blocked``: the least-work route to the facility needs these blocked roads cleared, about this much
  clearing work (setup + clearing with the fastest available machine; travel excluded, because it depends on
  which machine goes).
- ``being_cleared``: the route only waits for roads a machine is already clearing; it opens at that time.
- ``unknown``: every route runs over roads whose condition is unknown. The planner does not route over them
  (it cannot claim access it has not seen), so the action is a field check, not a clearance.
- ``no_road``: no road in the network joins the two places at all, whatever is cleared.

Separately, ``unknown_shortcut`` lists unknown-condition roads that, if confirmed passable, would make the
reconnection cheaper than the ``blocked`` route: a reason to send a field crew to look before clearing.

This is an explanation of the current state, not a plan: the recommendation and its ordering come from the
planner. The numbers use the same clearance model the planner uses.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from snowcare.domain.clearance import effective_capacity_m3_per_h, segment_density
from snowcare.domain.models import Scenario
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import PASSABLE, PlanState, RuntimeStatus, _facility_node, _work_min, active_requirements

TIE = 1e-4  # minutes per metre on open roads: a tie-break towards shorter routes, never a real cost
NO_DEPTH_MIN = 10_000.0  # a blocked road with no snow depth cannot be estimated: avoid it when another way exists
UNKNOWN_MIN = 1e-3  # cost of an unknown road when looking for a shortcut: as if it were open


class CutOff(BaseModel):
    requirement_id: str
    kind: Literal["blocked", "being_cleared", "unknown", "no_road"]
    blocked: list[str] = Field(default_factory=list)  # in route order from the patient's village
    no_depth: list[str] = Field(default_factory=list)  # blocked roads on the route with no snow depth recorded
    work_min: float | None = None  # setup + clearing for ``blocked``; None if any has no depth
    being_cleared: list[str] = Field(default_factory=list)
    opens_at_min: float | None = None  # when the roads being cleared on the route are expected done
    unknown: list[str] = Field(default_factory=list)  # for kind "unknown": the unchecked roads on the route
    unknown_shortcut: list[str] = Field(default_factory=list)
    shortcut_work_min: float | None = None  # clearing still needed on the shortcut if those roads are passable
    route_segment_ids: list[str] = Field(default_factory=list)


def cutoff_reasons(scenario: Scenario, network: RoadNetwork, state: PlanState) -> dict[str, CutOff]:
    """Explain every active requirement that has no passable route now (accessible ones are omitted)."""
    status = state.status
    machines = [m for m in scenario.machines if state.machines.get(m.id) and state.machines[m.id].available]
    machines = machines or list(scenario.machines)

    work_cache: dict[str, float | None] = {}

    def work(sid: str) -> float | None:
        if sid not in work_cache:
            seg = network.segments[sid]
            if seg.snow_depth_m is None or not machines:
                work_cache[sid] = None
            else:
                density, _ = segment_density(seg, scenario.parameters)
                work_cache[sid] = min(
                    _work_min(seg.effective_length_m, seg.width_m, seg.snow_depth_m,
                              effective_capacity_m3_per_h(m.capacity_m3_per_h, density,
                                                          scenario.parameters.reference_snow_density_kg_m3),
                              m.setup_min)
                    for m in machines
                )
        return work_cache[sid]

    def cost(allow_unknown: bool):
        def edge(seg) -> float | None:
            st = status[seg.id]
            if st.value in PASSABLE or st == RuntimeStatus.in_progress:
                return seg.effective_length_m * TIE
            if st == RuntimeStatus.blocked:
                w = work(seg.id)
                return (w if w is not None else NO_DEPTH_MIN) + seg.effective_length_m * TIE
            if st == RuntimeStatus.unknown and allow_unknown:
                return UNKNOWN_MIN + seg.effective_length_m * TIE
            return None
        return edge

    def total_work(ids: list[str]) -> float | None:
        ws = [work(s) for s in ids]
        return None if any(w is None for w in ws) else round(sum(ws), 1)  # type: ignore[arg-type]

    comp = network.components(state.passable())
    out: dict[str, CutOff] = {}
    for req in active_requirements(scenario):
        target = _facility_node(scenario, req)
        if comp[req.origin_node] == comp[target]:
            continue
        known = network.cheapest_route(req.origin_node, target, cost(False))
        any_route = network.cheapest_route(req.origin_node, target, cost(True))
        if known is None and any_route is None:
            out[req.id] = CutOff(requirement_id=req.id, kind="no_road")
            continue
        if known is None:
            assert any_route is not None
            ids = list(any_route.segment_ids)
            blocked = [s for s in ids if status[s] == RuntimeStatus.blocked]
            out[req.id] = CutOff(
                requirement_id=req.id, kind="unknown", route_segment_ids=ids,
                unknown=[s for s in ids if status[s] == RuntimeStatus.unknown],
                blocked=blocked, no_depth=[s for s in blocked if work(s) is None], work_min=total_work(blocked),
            )
            continue
        ids = list(known.segment_ids)
        blocked = [s for s in ids if status[s] == RuntimeStatus.blocked]
        clearing = [s for s in ids if status[s] == RuntimeStatus.in_progress]
        finish = [state.in_progress_finish[s] for s in clearing if s in state.in_progress_finish]
        c = CutOff(
            requirement_id=req.id, kind="blocked" if blocked else "being_cleared", route_segment_ids=ids,
            blocked=blocked, no_depth=[s for s in blocked if work(s) is None], work_min=total_work(blocked),
            being_cleared=clearing, opens_at_min=round(max(finish), 1) if finish and not blocked else None,
        )
        if blocked and any_route is not None:
            alt = list(any_route.segment_ids)
            unknown = [s for s in alt if status[s] == RuntimeStatus.unknown]
            alt_work = total_work([s for s in alt if status[s] == RuntimeStatus.blocked])
            if unknown and (c.work_min is None or (alt_work is not None and alt_work < c.work_min - 1)):
                c.unknown_shortcut = unknown
                c.shortcut_work_min = alt_work
        out[req.id] = c
    return out
