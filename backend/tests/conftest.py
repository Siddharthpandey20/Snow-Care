"""Shared builders for small, hand-checkable test networks."""

from __future__ import annotations

import pytest

from snowcare.domain.models import Scenario

PROV = {
    "road_data_source": "test",
    "geometry_status": "schematic",
    "licence": "test",
    "disclaimer": "test fixture",
}

# A degree of longitude at 34.5°N is ~91.7 km; 0.01° ≈ 917 m.
STEP = 0.01


def node(nid: str, x: float, y: float = 0.0, kind: str = "junction") -> dict:
    return {"id": nid, "name": nid, "kind": kind, "lon": 74.0 + x * STEP, "lat": 34.5 + y * STEP}


def seg(sid: str, a: dict, b: dict, *, blocked: bool = True, depth: float = 0.5, width: float = 4.0, cls: str = "VR") -> dict:
    return {
        "id": sid,
        "from_node": a["id"],
        "to_node": b["id"],
        "geometry": [[a["lon"], a["lat"]], [b["lon"], b["lat"]]],
        "road_class": cls,
        "width_m": width,
        "snow_depth_m": depth if blocked else None,
        "status": "blocked" if blocked else "open",
    }


def machine(mid: str = "M1", depot: str = "D", *, capacity: float = 3000, speed: float = 30, setup: float = 10,
            shift: float = 720, available: bool = True) -> dict:
    return {
        "id": mid,
        "name": mid,
        "depot_node": depot,
        "capacity_m3_per_h": capacity,
        "travel_speed_kmh": speed,
        "setup_min": setup,
        "operating_time_min": shift,
        "available": available,
    }


def req(rid: str, origin: str, facility: str = "F", *, urgency: str = "critical", deadline: float = 600,
        active: bool = True) -> dict:
    return {
        "id": rid,
        "origin_node": origin,
        "urgency": urgency,
        "facility_id": facility,
        "deadline_min": deadline,
        "journey_type": "emergency_referral",
        "active": active,
    }


def build(nodes: list[dict], segments: list[dict], *, machines: list[dict], requirements: list[dict] = (),
          facilities: list[dict] | None = None, params: dict | None = None, sid: str = "test") -> Scenario:
    if facilities is None:
        facilities = [{"id": "F", "name": "Hospital", "kind": "district_hospital", "node_id": "H"}]
    data = {
        "id": sid,
        "meta": {"title": sid, "summary": "", "provenance": PROV},
        "nodes": nodes,
        "segments": segments,
        "facilities": facilities,
        "requirements": list(requirements),
        "machines": machines,
    }
    if params:
        data["parameters"] = params
    return Scenario.model_validate(data)


@pytest.fixture
def chain():
    """D —s1(open)— H —s2(blocked)— A —s3(blocked)— V   (village V needs s2 and s3)."""
    D, H, A, V = node("D", 0), node("H", 1, kind="facility_access"), node("A", 2), node("V", 3, kind="village")
    return build(
        [D, H, A, V],
        [seg("s1", D, H, blocked=False), seg("s2", H, A), seg("s3", A, V)],
        machines=[machine()],
        requirements=[req("P1", "V")],
    )
