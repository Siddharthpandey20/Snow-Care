"""SnowCare HTTP API (FastAPI). Runs locally with uvicorn and on AWS Lambda via Mangum."""

from __future__ import annotations

import logging
import os
from functools import lru_cache

from fastapi import FastAPI, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

from snowcare import scenarios
from snowcare.domain.network import RoadNetwork
from snowcare.domain.planner import CandidateSet
from snowcare.domain.session import NotFoundError, Session, SessionEdits, SessionEngine, SessionError, new_session
from snowcare.domain.simulate import Comparison
from snowcare.store.base import MemoryStore, SessionStore
from snowcare.workflow import WorkflowError, run_comparison

log = logging.getLogger("snowcare.api")
VERSION = "0.1.0"


@lru_cache(maxsize=1)
def get_store() -> SessionStore:
    table = os.environ.get("SESSION_TABLE")
    if table:
        from snowcare.store.dynamo import DynamoStore

        return DynamoStore(table)
    return MemoryStore()


def error_body(code: str, message: str, status: int, **details) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, "details": details}})


# --------------------------------------------------------------------- request bodies
class _Decision(BaseModel):
    machine_id: str = Field(min_length=1, max_length=64)
    segment_id: str = Field(min_length=1, max_length=64)
    state_version: int = Field(ge=0)


class ApproveBody(_Decision):
    pass


class OverrideBody(_Decision):
    reason: str = Field(min_length=5, max_length=500)


class RejectBody(_Decision):
    reason: str = Field(min_length=3, max_length=500)


class CompleteBody(BaseModel):
    action_id: str = Field(min_length=1, max_length=64)
    state_version: int = Field(ge=0)
    actual_total_min: float | None = Field(default=None, ge=0, le=2880)


# --------------------------------------------------------------------- views
def scenario_summary(sc) -> dict:
    return {
        "id": sc.id,
        "title": sc.meta.title,
        "summary": sc.meta.summary,
        "geometry_status": sc.meta.provenance.geometry_status,
        "machines": len(sc.machines),
        "blocked_segments": sum(s.status.value == "blocked" for s in sc.segments),
        "requirements": sum(r.active for r in sc.requirements),
    }


def session_view(session: Session, engine: SessionEngine | None = None) -> dict:
    engine = engine or SessionEngine(session)
    st = session.state
    reqs = {r.id: r for r in session.scenario.requirements}
    return {
        "id": session.id,
        "scenario_id": session.scenario_id,
        "version": session.version,
        "created_at": session.created_at,
        "scenario": session.scenario.model_dump(mode="json"),
        "segment_status": {k: v.value for k, v in st.status.items()},
        "machines": [m.model_dump() for m in st.machines.values()],
        "access": [
            {**rec.model_dump(), "urgency": reqs[rec.requirement_id].urgency.value,
             "facility_id": reqs[rec.requirement_id].facility_id,
             "deadline_min": reqs[rec.requirement_id].deadline_min,
             "origin_node": reqs[rec.requirement_id].origin_node,
             "journey_type": reqs[rec.requirement_id].journey_type.value}
            for rec in st.access.values()
        ],
        "actions": [a.model_dump(mode="json") for a in session.actions],
        "rejected": session.rejected,
        "metrics": engine.metrics().model_dump(),
        "history": [h.model_dump() for h in session.history[-50:]],
        "simulated": True,
    }


def recommendations_view(cands: CandidateSet | None, session: Session, limit: int) -> dict:
    if cands is None:
        busy = [m.machine_id for m in session.state.machines.values() if m.action_id]
        return {
            "machine_id": None,
            "recommendation": None,
            "alternatives": [],
            "infeasible": [],
            "message": "All available machines are busy. Mark an in-progress action complete to get the next recommendation."
            if busy
            else "No machine is available.",
            "state_version": session.version,
        }
    best = cands.best
    return {
        "machine_id": cands.machine_id,
        "clock_min": cands.clock_min,
        "recommendation": best.model_dump(mode="json") if best else None,
        "alternatives": [c.model_dump(mode="json") for c in cands.feasible[1 : 1 + limit]],
        "infeasible": [i.model_dump() for i in cands.infeasible],
        "message": None if best else "No feasible clearance action remains for this machine within its shift.",
        "state_version": session.version,
    }


# --------------------------------------------------------------------- app
def create_app() -> FastAPI:
    app = FastAPI(
        title="SnowCare API",
        version=VERSION,
        description="Human-approved, patient-access-aware snow-clearance decision support. All data is simulated.",
    )
    origins = [o.strip() for o in os.environ.get("CORS_ORIGINS", "*").split(",") if o.strip()]
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST", "OPTIONS"],
                       allow_headers=["content-type"])

    @app.exception_handler(SessionError)
    async def _session_error(_req: Request, exc: SessionError):
        return error_body(exc.code, exc.message, exc.status, **exc.details)

    @app.exception_handler(scenarios.ScenarioNotFound)
    async def _scenario_missing(_req: Request, exc: scenarios.ScenarioNotFound):
        return error_body("not_found", f"unknown scenario {exc.args[0]}", 404)

    @app.exception_handler(RequestValidationError)
    async def _validation(_req: Request, exc: RequestValidationError):
        errors = [{"loc": list(e.get("loc", [])), "msg": e.get("msg")} for e in exc.errors()]
        return error_body("validation_error", "request validation failed", 422, errors=errors)

    @app.exception_handler(StarletteHTTPException)
    async def _http(_req: Request, exc: StarletteHTTPException):
        return error_body("http_error", str(exc.detail), exc.status_code)

    @app.exception_handler(WorkflowError)
    async def _workflow(_req: Request, exc: WorkflowError):
        return error_body("workflow_failed", str(exc), 502)

    @app.exception_handler(Exception)
    async def _unexpected(_req: Request, exc: Exception):  # pragma: no cover - defensive
        log.exception("unhandled error")
        return error_body("internal_error", "unexpected server error", 500)

    store = get_store

    def load(session_id: str) -> tuple[Session, SessionEngine]:
        s = store().get(session_id)
        return s, SessionEngine(s)

    def persist(session: Session, before_version: int, before_events: int) -> None:
        store().save(session, before_version, session.history[before_events:])

    # ---------------------------------------------------------------- meta
    @app.get("/health")
    def health():
        return {
            "status": "ok",
            "version": VERSION,
            "store": type(store()).__name__,
            "comparison_runner": "step-functions" if os.environ.get("SIMULATION_STATE_MACHINE_ARN") else "in-process",
            "scenario_source": "s3+bundled" if os.environ.get("SCENARIO_BUCKET") else "bundled",
        }

    # ---------------------------------------------------------------- scenarios
    @app.get("/api/scenarios")
    def list_scenarios():
        return {"scenarios": [scenario_summary(s) for s in scenarios.load_all().values()]}

    @app.get("/api/scenarios/{scenario_id}")
    def get_scenario(scenario_id: str):
        sc = scenarios.get(scenario_id)
        rep = RoadNetwork(sc).report()
        return {"scenario": sc.model_dump(mode="json"), "network_report": rep.__dict__}

    @app.post("/api/scenarios/{scenario_id}/simulate")
    def simulate_scenario(scenario_id: str):
        sc = scenarios.get(scenario_id)
        comparison, runner = run_comparison(sc)
        store().put_comparison(f"SCENARIO#{scenario_id}", comparison.model_dump_json())
        return {"runner": runner, "comparison": comparison.model_dump(mode="json")}

    @app.get("/api/scenarios/{scenario_id}/comparison")
    def scenario_comparison(scenario_id: str):
        scenarios.get(scenario_id)
        raw = store().get_comparison(f"SCENARIO#{scenario_id}")
        if raw is None:
            raise NotFoundError("no comparison yet; POST /simulate first")
        return {"comparison": Comparison.model_validate_json(raw).model_dump(mode="json")}

    @app.post("/api/scenarios/{scenario_id}/sessions", status_code=201)
    def create_session(scenario_id: str, edits: SessionEdits | None = None):
        session = new_session(scenarios.get(scenario_id), edits)
        store().create(session)
        return session_view(session)

    # ---------------------------------------------------------------- sessions
    @app.get("/api/sessions/{session_id}")
    def get_session(session_id: str):
        s, eng = load(session_id)
        return session_view(s, eng)

    @app.get("/api/sessions/{session_id}/recommendations")
    def recommendations(session_id: str, machine_id: str | None = Query(default=None, max_length=64),
                        limit: int = Query(default=5, ge=0, le=50)):
        s, eng = load(session_id)
        return recommendations_view(eng.recommendations(machine_id), s, limit)

    def _mutate(session_id: str, fn):
        s, eng = load(session_id)
        before_v, before_e = s.version, len(s.history)
        result = fn(eng)
        persist(s, before_v, before_e)
        return s, eng, result

    @app.post("/api/sessions/{session_id}/approve")
    def approve(session_id: str, body: ApproveBody):
        s, eng, action = _mutate(session_id, lambda e: e.approve(body.machine_id, body.segment_id, body.state_version))
        return {"action": action.model_dump(mode="json"), "session": session_view(s, eng)}

    @app.post("/api/sessions/{session_id}/override")
    def override(session_id: str, body: OverrideBody):
        s, eng, action = _mutate(
            session_id, lambda e: e.override(body.machine_id, body.segment_id, body.reason, body.state_version)
        )
        return {"action": action.model_dump(mode="json"), "session": session_view(s, eng)}

    @app.post("/api/sessions/{session_id}/reject")
    def reject(session_id: str, body: RejectBody):
        s, eng, _ = _mutate(session_id, lambda e: e.reject(body.machine_id, body.segment_id, body.reason, body.state_version))
        return {"session": session_view(s, eng)}

    @app.post("/api/sessions/{session_id}/complete")
    def complete(session_id: str, body: CompleteBody):
        s, eng, newly = _mutate(
            session_id, lambda e: e.complete(body.action_id, body.state_version, body.actual_total_min)
        )
        return {"newly_accessible": newly, "session": session_view(s, eng)}

    @app.post("/api/sessions/{session_id}/simulate")
    def simulate_session(session_id: str):
        s, _ = load(session_id)
        comparison, runner = run_comparison(s.scenario)
        store().put_comparison(s.id, comparison.model_dump_json())
        return {"runner": runner, "comparison": comparison.model_dump(mode="json")}

    @app.get("/api/sessions/{session_id}/comparison")
    def session_comparison(session_id: str):
        s, _ = load(session_id)
        raw = store().get_comparison(s.id)
        if raw is None:
            raise NotFoundError("no comparison yet; POST /simulate first")
        return {"comparison": Comparison.model_validate_json(raw).model_dump(mode="json")}

    @app.get("/api/sessions/{session_id}/history")
    def history(session_id: str):
        s, _ = load(session_id)
        return {"history": [h.model_dump() for h in s.history], "actions": [a.model_dump(mode="json") for a in s.actions]}

    return app


app = create_app()
