"""SnowCare HTTP API (FastAPI). Runs locally with uvicorn and on AWS Lambda via Mangum."""

from __future__ import annotations

import hashlib
import logging
import os
from datetime import datetime, timezone
from functools import lru_cache
from typing import Literal

from fastapi import FastAPI, Query, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from snowcare import scenarios
from snowcare.api import auth as authmod
from snowcare.domain import observations as obsmod
from snowcare.domain import sharing
from snowcare.domain.cutoff import cutoff_reasons
from snowcare.domain.network import RoadNetwork
from snowcare.domain.observations import MAX_BATCH, MAX_CLOCK_SKEW, ObservationIn, SegmentCondition, StoredObservation
from snowcare.domain.planner import REASON_TEXT, CandidateSet, ClearanceAction, network_quality
from snowcare.domain.sensitivity import DEFAULT_SPREAD, SensitivityError, analyse
from snowcare.domain.session import (
    CURRENT_ACTOR,
    NotFoundError,
    Session,
    SessionEdits,
    SessionEngine,
    SessionError,
    new_session,
)
from snowcare.domain.simulate import Comparison
from snowcare.domain.whatif import MAX_OPTIONS, WhatIfError, what_if
from snowcare.store.base import CREATED, DUPLICATE, MAX_OBSERVATIONS, MemoryStore, SessionStore
from snowcare.workflow import WorkflowError, run_comparison

log = logging.getLogger("snowcare.api")
VERSION = "0.2.0"


def utcnow() -> datetime:
    """Server wall clock (patched in tests). Observation ages are wall-clock; plan times are simulated."""
    return datetime.now(timezone.utc)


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


class ObservationBatch(BaseModel):
    observations: list[dict] = Field(min_length=1, max_length=MAX_BATCH)


class ResolveBody(BaseModel):
    status: Literal["open", "blocked", "unknown", "restricted"]
    reason: str = Field(min_length=5, max_length=500)
    state_version: int = Field(ge=0)
    snow_depth_m: float | None = Field(default=None, ge=0, le=15)
    observation_ids: list[str] = Field(default_factory=list, max_length=100)


class AvailabilityBody(BaseModel):
    available: bool
    reason: str = Field(min_length=3, max_length=500)
    state_version: int = Field(ge=0)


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


def conditions_for(session: Session, stored: list[StoredObservation], now: datetime) -> dict[str, SegmentCondition]:
    statuses = {k: v.value for k, v in session.state.status.items()}
    return obsmod.summarise(
        statuses, [o.submitted() for o in stored], session.scenario.parameters, now, session.resolutions
    )


def candidate_paths(c: ClearanceAction) -> set[str]:
    """Every segment a recommendation relies on: the target, the machine's approach and patient routes."""
    paths = {c.segment_id, *c.route_segment_ids}
    for b in c.beneficiaries:
        paths.update(b.route_segment_ids)
    return paths


def session_view(
    session: Session,
    engine: SessionEngine | None = None,
    conditions: dict[str, SegmentCondition] | None = None,
    stored: list[StoredObservation] | None = None,
) -> dict:
    engine = engine or SessionEngine(session)
    st = session.state
    conditions = conditions or {}
    stored = stored or []
    latest = max([session.history[-1].at if session.history else session.created_at]
                 + [o.received_at.isoformat(timespec="seconds") for o in stored])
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
        # Why each patient without a passable route is cut off and what would reconnect them (operators only).
        "cutoff": {k: v.model_dump() for k, v in cutoff_reasons(session.scenario, engine.network, st).items()},
        "actions": [a.model_dump(mode="json") for a in session.actions],
        "rejected": session.rejected,
        "metrics": engine.metrics().model_dump(),
        "history": [h.model_dump() for h in session.history[-50:]],
        "conditions": {k: v.model_dump(mode="json") for k, v in conditions.items()},
        "observation_overview": {**obsmod.overview(conditions), "total": len(stored)},
        "resolutions": {k: v.model_dump(mode="json") for k, v in session.resolutions.items()},
        "latest_update": latest,
        "network_quality": network_quality(session.scenario, engine.network, st).model_dump(),
        "field_links": field_links_view(session, stored),
        "simulated": True,
    }


def field_links_view(session: Session, stored: list[StoredObservation]) -> list[dict]:
    now = utcnow()
    per_link: dict[str, int] = {}
    for o in stored:
        if o.field_link_id:
            per_link[o.field_link_id] = per_link.get(o.field_link_id, 0) + 1
    return [link.public(now, per_link.get(link.id, 0)) for link in reversed(session.field_links)]


def field_view(session: Session, engine: SessionEngine, conditions: dict[str, SegmentCondition],
               stored: list[StoredObservation], link: sharing.FieldLink) -> dict:
    """What a field link may see: the road picture only.

    Medical requirements, patient access, decisions, the audit history, other field links, operators' reasons and
    the free-text notes of field reports are left out, so a link that is forwarded or photographed reveals nothing
    about who needs care. A note is whatever someone typed, and the form's "no names" hint cannot enforce that.
    """
    sc = session.scenario.model_dump(mode="json")
    sc["requirements"] = []
    conds = {}
    for k, v in conditions.items():
        c = v.model_dump(mode="json")
        if c.get("resolved"):
            c["resolved"] = {**c["resolved"], "reason": None}
        for brief in [c.get("latest"), *c.get("conflicting", [])]:
            if brief:
                brief["note"] = None
        conds[k] = c
    latest = max([session.created_at] + [o.received_at.isoformat(timespec="seconds") for o in stored])
    return {
        "id": session.id,
        "scenario_id": session.scenario_id,
        "version": session.version,
        "created_at": session.created_at,
        "scenario": sc,
        "segment_status": {k: v.value for k, v in session.state.status.items()},
        "machines": [{"machine_id": m.machine_id, "node": m.node, "available": m.available,
                      "action_id": None, "clock_min": m.clock_min, "busy_min": 0, "travel_min": 0, "work_min": 0}
                     for m in session.state.machines.values()],
        "access": [],
        "actions": [],
        "rejected": {},
        "metrics": None,
        "history": [],
        "conditions": conds,
        "observation_overview": {**obsmod.overview(conditions), "total": len(stored)},
        "resolutions": {},
        "latest_update": latest,
        "field_links": [],
        "field_link": {"id": link.id, "label": link.label,
                       "expires_at": link.expires_at.isoformat(timespec="seconds"), "segments": list(link.segments)},
        "simulated": True,
    }


def actor_from_scope(scope: dict) -> tuple[str | None, bool]:
    """Identity of the caller, only if a verified token vouches for it.

    API Gateway puts the claims of a token it has verified (JWT authorizer) into the Lambda event. With no
    authorizer configured, as in the demo stack, there is no identity and decisions are recorded as
    unauthenticated. Request headers are never trusted for identity.
    """
    principal = authmod.principal_from_scope(scope)
    return principal.subject, principal.verified


def freshness_info(session: Session, stored: list[StoredObservation] | None) -> dict:
    """What the recommendation was computed from, so a client can tell when it has gone out of date."""
    latest_obs = max((o.received_at for o in stored or []), default=None)
    return {
        "computed_at": utcnow().isoformat(timespec="seconds"),
        "observations_as_of": latest_obs.isoformat(timespec="seconds") if latest_obs else None,
        "observation_count": len(stored or []),
    }


def recommendations_view(
    cands: CandidateSet | None, session: Session, limit: int, conditions: dict[str, SegmentCondition] | None = None,
    stored: list[StoredObservation] | None = None,
) -> dict:
    conditions = conditions or {}
    fresh = freshness_info(session, stored)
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
            **fresh,
        }
    best = cands.best

    def dump(c: ClearanceAction) -> dict:
        paths = candidate_paths(c)
        return {
            **c.model_dump(mode="json"),
            "review_segments": obsmod.review_segments(conditions, paths),
            "input_confidence": [
                {"segment_id": seg, "confidence": conditions[seg].confidence.value, "category": conditions[seg].category,
                 "explanation": conditions[seg].explanation}
                for seg in sorted(paths) if seg in conditions
            ],
        }

    if best is None:
        message = "No feasible clearance action remains for this machine within its shift."
    elif not cands.medical_benefit_available:
        message = (
            "No currently feasible clearance restores or advances access for any active medical requirement. "
            "Candidates are shown in road-class order for general reopening only."
        )
    else:
        message = None
    return {
        "machine_id": cands.machine_id,
        "clock_min": cands.clock_min,
        "recommendation": dump(best) if best else None,
        "alternatives": [dump(c) for c in cands.feasible[1 : 1 + limit]],
        "infeasible": [i.model_dump(mode="json") for i in cands.infeasible],
        "medical_benefit_available": cands.medical_benefit_available,
        "data_gaps": [g.model_dump() for g in cands.data_gaps],
        "selection": cands.selection.model_dump() if cands.selection else None,
        "reason_text": REASON_TEXT,
        "message": message,
        "state_version": session.version,
        **fresh,
    }


# --------------------------------------------------------------------- app

def conditional_json(request: Request, payload: dict) -> Response:
    """A JSON response with an ETag, answered with 304 and no body when the client already holds it.

    The browser revalidates on every poll (``no-cache``) and keeps the copy only for this user (``private``), so a
    phone polling an unchanged operation downloads a few hundred bytes instead of the whole road picture.
    """
    resp = JSONResponse(jsonable_encoder(payload))
    tag = '"' + hashlib.sha256(resp.body).hexdigest()[:32] + '"'
    headers = {"etag": tag, "cache-control": "private, no-cache"}
    held = [t.strip().removeprefix("W/") for t in request.headers.get("if-none-match", "").split(",")]
    if tag in held:
        return Response(status_code=304, headers=headers)
    resp.headers.update(headers)
    return resp


def create_app() -> FastAPI:
    app = FastAPI(
        title="SnowCare API",
        version=VERSION,
        description="Human-approved, patient-access-aware snow-clearance decision support. All data is simulated.",
    )
    origins = [o.strip() for o in os.environ.get("CORS_ORIGINS", "*").split(",") if o.strip()]

    # Compress responses for clients that accept gzip: an operation on the mapped network is ~0.5 MB of JSON and
    # ~0.09 MB gzipped, which matters on a slow district-office or field connection. Small bodies are left alone.
    # Added first, so it is innermost and sees whole response bodies (the auth middleware below streams them).
    app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=6)

    @app.middleware("http")
    async def _actor(request: Request, call_next):
        principal = authmod.principal_from_scope(request.scope)
        refused = authmod.authorize(request.method, request.url.path, principal)
        if refused:
            status, code, message = refused
            return error_body(code, message, status, roles=sorted(principal.roles))
        token = CURRENT_ACTOR.set((principal.subject, principal.verified))
        try:
            return await call_next(request)
        finally:
            CURRENT_ACTOR.reset(token)

    # Added after the auth middleware so that it wraps it: refusals still carry CORS headers, and preflight
    # requests are answered before any sign-in check.
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST", "OPTIONS"],
                       allow_headers=["content-type", "authorization", sharing.HEADER])

    @app.exception_handler(SessionError)
    async def _session_error(_req: Request, exc: SessionError):
        return error_body(exc.code, exc.message, exc.status, **exc.details)

    @app.exception_handler(sharing.LinkRefused)
    async def _link_refused(_req: Request, exc: sharing.LinkRefused):
        return error_body(exc.code, exc.message, exc.status)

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

    def context(session: Session) -> tuple[list[StoredObservation], dict[str, SegmentCondition]]:
        stored = store().list_observations(session.id)
        return stored, conditions_for(session, stored, utcnow())

    def full_view(session: Session, engine: SessionEngine) -> dict:
        stored, conds = context(session)
        return session_view(session, engine, conds, stored)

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
            "auth": authmod.auth_config(),
        }

    @app.get("/api/me")
    def me(request: Request):
        """Who the API believes the caller is. With sign-in off this is always unauthenticated."""
        return {**authmod.principal_from_scope(request.scope).as_dict(), "auth_mode": authmod.auth_mode()}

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
    def get_session(session_id: str, request: Request):
        s, eng = load(session_id)
        return conditional_json(request, full_view(s, eng))

    @app.get("/api/sessions/{session_id}/version")
    def session_version(session_id: str, since: int | None = Query(default=None, ge=0)):
        """What a console polls to learn that someone else changed the operation: a few bytes instead of the
        whole operation (about 0.5 MB on the mapped network), and no access or cut-off recomputation. With
        ``since``, also the last few decisions that produced a newer version, so the console can say what changed."""
        s = store().get(session_id)
        out: dict = {"id": s.id, "version": s.version}
        if since is not None:
            newer = [h for h in s.history if h.state_version is not None and h.state_version > since]
            out["changes"] = [{"type": h.type, "segment_id": h.segment_id, "machine_id": h.machine_id,
                               "state_version": h.state_version} for h in newer[-5:]]
            out["more_changes"] = max(0, len(newer) - 5)
        return out

    @app.get("/api/sessions/{session_id}/recommendations")
    def recommendations(session_id: str, machine_id: str | None = Query(default=None, max_length=64),
                        limit: int = Query(default=5, ge=0, le=50)):
        s, eng = load(session_id)
        stored, conds = context(s)
        return recommendations_view(eng.recommendations(machine_id), s, limit, conds, stored)

    def _mutate(session_id: str, fn):
        s, eng = load(session_id)
        before_v, before_e = s.version, len(s.history)
        result = fn(eng)
        persist(s, before_v, before_e)
        return s, eng, result

    @app.post("/api/sessions/{session_id}/approve")
    def approve(session_id: str, body: ApproveBody):
        def do(e: SessionEngine):
            cands = e.recommendations(body.machine_id)
            review: list[str] = []
            if cands is not None and cands.best is not None and cands.best.segment_id == body.segment_id:
                _, conds = context(e.s)
                review = obsmod.review_segments(conds, candidate_paths(cands.best))
            return e.approve(body.machine_id, body.segment_id, body.state_version, review)

        s, eng, action = _mutate(session_id, do)
        return {"action": action.model_dump(mode="json"), "session": full_view(s, eng)}

    @app.post("/api/sessions/{session_id}/override")
    def override(session_id: str, body: OverrideBody):
        s, eng, action = _mutate(
            session_id, lambda e: e.override(body.machine_id, body.segment_id, body.reason, body.state_version)
        )
        return {"action": action.model_dump(mode="json"), "session": full_view(s, eng)}

    @app.post("/api/sessions/{session_id}/reject")
    def reject(session_id: str, body: RejectBody):
        s, eng, _ = _mutate(session_id, lambda e: e.reject(body.machine_id, body.segment_id, body.reason, body.state_version))
        return {"session": full_view(s, eng)}

    @app.post("/api/sessions/{session_id}/complete")
    def complete(session_id: str, body: CompleteBody):
        s, eng, newly = _mutate(
            session_id, lambda e: e.complete(body.action_id, body.state_version, body.actual_total_min)
        )
        return {"newly_accessible": newly, "session": full_view(s, eng)}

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

    # ---------------------------------------------------------------- field observations
    def ingest(s: Session, body: ObservationBatch, link_id: str | None = None) -> list[dict]:
        """Accept each record of a batch independently. Idempotent: the device's UUID is the key."""
        now = utcnow()
        segments = {seg.id for seg in s.scenario.segments}
        results = []
        for raw in body.observations:
            rid = raw.get("id") if isinstance(raw, dict) else None
            try:
                obs = ObservationIn.model_validate(raw)
            except ValidationError as exc:
                msg = "; ".join(f"{'.'.join(str(x) for x in e['loc'])}: {e['msg']}" for e in exc.errors())
                results.append({"id": rid, "status": "rejected", "code": "validation_error", "message": msg})
                continue
            if obs.segment_id not in segments:
                results.append({"id": obs.id, "status": "rejected", "code": "unknown_segment",
                                "message": f"segment {obs.segment_id} is not in this scenario"})
                continue
            if obs.observed_at > now + MAX_CLOCK_SKEW:
                results.append({"id": obs.id, "status": "rejected", "code": "future_timestamp",
                                "message": "observed_at is in the future; check the device clock"})
                continue
            stored = StoredObservation(**obs.model_dump(), session_id=s.id, received_at=now, field_link_id=link_id)
            outcome = store().put_observation(stored)
            if outcome in (CREATED, DUPLICATE):
                results.append({"id": obs.id, "status": outcome})
            else:
                results.append({"id": obs.id, "status": "rejected", "code": "id_conflict",
                                "message": "an observation with this id but different content already exists"})
        return results

    @app.post("/api/sessions/{session_id}/observations")
    def submit_observations(session_id: str, body: ObservationBatch):
        """Idempotent batch upload from a device's offline queue. Each record is accepted independently."""
        s, eng = load(session_id)
        results = ingest(s, body)
        return {"results": results, "session": full_view(s, eng)}

    # ---------------------------------------------------------------- field links (operator side)
    @app.post("/api/sessions/{session_id}/field-links", status_code=201)
    def create_field_link(session_id: str, body: sharing.LinkRequest):
        s, eng, (link, token) = _mutate(session_id, lambda e: e.create_field_link(body.label, body.hours, utcnow(), body.segments))
        return {"link": link.public(utcnow()), "token": token, "session": full_view(s, eng)}

    @app.post("/api/sessions/{session_id}/field-links/{link_id}/revoke")
    def revoke_field_link(session_id: str, link_id: str):
        s, eng, link = _mutate(session_id, lambda e: e.revoke_field_link(link_id, utcnow()))
        return {"link": link.public(utcnow()), "session": full_view(s, eng)}

    # ---------------------------------------------------------------- field links (crew side)
    # Public routes: the field key, not a sign-in token, is the credential. Every refusal is 401 with the same
    # shape whether the operation exists or not, so the routes cannot be used to discover operations.
    def field_load(session_id: str, request: Request) -> tuple[Session, SessionEngine, sharing.FieldLink]:
        key = request.headers.get(sharing.HEADER)
        if not key:
            sharing.verify([], key, utcnow())
        try:
            s, eng = load(session_id)
        except NotFoundError:
            raise sharing.LinkRefused("field_link_invalid",
                                      "This field link is not valid. Ask the control room for a new one.") from None
        return s, eng, sharing.verify(s.field_links, key, utcnow())

    @app.get("/api/field/{session_id}")
    def field_get(session_id: str, request: Request):
        s, eng, link = field_load(session_id, request)
        stored, conds = context(s)
        return conditional_json(request, field_view(s, eng, conds, stored, link))

    @app.post("/api/field/{session_id}/observations")
    def field_submit(session_id: str, body: ObservationBatch, request: Request):
        s, eng, link = field_load(session_id, request)
        results = ingest(s, body, link.id)
        stored, conds = context(s)
        return {"results": results, "session": field_view(s, eng, conds, stored, link)}

    @app.get("/api/sessions/{session_id}/observations")
    def list_observations(session_id: str, limit: int = Query(default=500, ge=1, le=MAX_OBSERVATIONS)):
        s, _ = load(session_id)
        stored = store().list_observations(s.id, limit)
        conds = conditions_for(s, stored, utcnow())
        p = s.scenario.parameters
        return {
            "observations": [o.model_dump(mode="json") for o in reversed(stored)],
            "conditions": {k: v.model_dump(mode="json") for k, v in conds.items()},
            "thresholds": {"fresh_min": p.observation_fresh_min, "stale_min": p.observation_stale_min},
            "now": utcnow().isoformat(timespec="seconds"),
        }

    @app.post("/api/sessions/{session_id}/segments/{segment_id}/resolve")
    def resolve(session_id: str, segment_id: str, body: ResolveBody):
        def do(e: SessionEngine):
            known = {o.id for o in store().list_observations(session_id)}
            missing = sorted(set(body.observation_ids) - known)
            if missing:
                raise SessionError("unknown observation ids", observation_ids=missing)
            return e.resolve_condition(segment_id, body.status, body.reason, body.state_version, utcnow(),
                                       body.snow_depth_m, body.observation_ids)

        s, eng, (newly, lost) = _mutate(session_id, do)
        return {"newly_accessible": newly, "lost_access": lost, "session": full_view(s, eng)}

    @app.post("/api/sessions/{session_id}/machines/{machine_id}/availability")
    def machine_availability(session_id: str, machine_id: str, body: AvailabilityBody):
        s, eng, aborted = _mutate(
            session_id, lambda e: e.set_machine_availability(machine_id, body.available, body.reason, body.state_version)
        )
        return {"aborted_action": aborted, "session": full_view(s, eng)}

    @app.get("/api/sessions/{session_id}/sensitivity")
    def sensitivity(session_id: str, machine_id: str | None = Query(default=None, max_length=64),
                    spread: float = Query(default=DEFAULT_SPREAD)):
        s, eng = load(session_id)
        mid = eng.decision_machine(machine_id)
        if mid is None:
            raise SessionError("no idle available machine to analyse")
        if s.state.machines[mid].action_id is not None:
            raise SessionError(f"machine {mid} is busy")
        _, conds = context(s)
        cands = eng.recommendations(mid)
        review = obsmod.review_segments(conds, candidate_paths(cands.best)) if cands and cands.best else []
        try:
            in_progress = {a.machine_id: a for a in s.actions if a.status == "in_progress"}
            report = analyse(s.scenario, s.state, mid, s.rejected.get(mid, []), spread, review, in_progress)
        except SensitivityError as exc:
            raise SessionError(str(exc)) from exc
        return report.model_dump(mode="json")

    @app.get("/api/sessions/{session_id}/whatif")
    def whatif(session_id: str, machine_id: str | None = Query(default=None, max_length=64),
               segments: str | None = Query(default=None, max_length=200)):
        """Replay the rest of the shift for the recommendation and up to three alternatives."""
        s, eng = load(session_id)
        mid = eng.decision_machine(machine_id)
        if mid is None:
            raise SessionError("no idle available machine to analyse")
        ids = [x.strip() for x in segments.split(",") if x.strip()] if segments else None
        if ids is not None and len(ids) > MAX_OPTIONS:
            raise SessionError(f"at most {MAX_OPTIONS} options")
        try:
            report = what_if(s.scenario, eng.network, s.state, s.actions, mid, ids, set(s.rejected.get(mid, [])))
        except WhatIfError as exc:
            raise SessionError(str(exc)) from exc
        return report.model_dump(mode="json")

    @app.get("/api/sessions/{session_id}/history")
    def history(session_id: str):
        s, _ = load(session_id)
        return {"history": [h.model_dump() for h in s.history], "actions": [a.model_dump(mode="json") for a in s.actions]}

    return app


app = create_app()
