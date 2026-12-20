"""Optional sign-in (AUTH_MODE=cognito): roles come only from claims API Gateway has verified.

These tests stand in for API Gateway by placing synthetic claims in the ASGI scope, exactly where the Lambda
adapter puts the verified claims of a real request. They test SnowCare's handling of those claims; they do not
and cannot test Cognito or the JWT authorizer itself.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from snowcare.api import app as app_module
from snowcare.api.auth import allowed_roles, parse_groups

REGION, POOL, CLIENT = "ap-south-1", "ap-south-1_TESTPOOL", "testclient123"
ISS = f"https://cognito-idp.{REGION}.amazonaws.com/{POOL}"


def claims(user: str, groups: str | list | None, **kw) -> dict:
    c = {"sub": f"sub-{user}", "username": user, "token_use": "access", "client_id": CLIENT, "iss": ISS}
    if groups is not None:
        c["cognito:groups"] = groups
    return {**c, **kw}


class WithClaims:
    """ASGI wrapper that does what the Lambda adapter does with an authorizer's verified claims."""

    def __init__(self, app, claims: dict | None):
        self.app, self.claims = app, claims

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and self.claims is not None:
            scope = {**scope, "aws.event": {"requestContext": {"authorizer": {"jwt": {"claims": self.claims}}}}}
        await self.app(scope, receive, send)


@pytest.fixture
def make_client(monkeypatch):
    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    app_module.get_store.cache_clear()

    def make(c: dict | None = None, mode: str = "cognito") -> TestClient:
        if mode == "cognito":
            monkeypatch.setenv("AUTH_MODE", "cognito")
            monkeypatch.setenv("COGNITO_REGION", REGION)
            monkeypatch.setenv("COGNITO_USER_POOL_ID", POOL)
            monkeypatch.setenv("COGNITO_CLIENT_ID", CLIENT)
        else:
            monkeypatch.delenv("AUTH_MODE", raising=False)
        return TestClient(WithClaims(app_module.create_app(), c))

    return make


def observation(segment="KUP-011") -> dict:
    now = datetime.now(timezone.utc)
    return {"id": str(uuid.uuid4()), "segment_id": segment, "condition": "passable", "reporter_id": "FW-0001",
            "observed_at": (now - timedelta(minutes=5)).isoformat(), "created_at": now.isoformat()}


def test_groups_claim_in_every_shape_api_gateway_uses():
    assert parse_groups(["operator", "field"]) == {"operator", "field"}
    assert parse_groups("[operator field]") == {"operator", "field"}
    assert parse_groups("[field]") == {"field"}
    assert parse_groups("operator") == {"operator"}
    assert parse_groups('["field","admin"]') == {"field"}  # unknown groups grant nothing
    assert parse_groups(None) == frozenset() and parse_groups(42) == frozenset()


def test_role_policy():
    assert allowed_roles("GET", "/health") is None
    assert allowed_roles("OPTIONS", "/api/sessions/x/approve") is None
    assert allowed_roles("GET", "/api/sessions/x") == {"operator", "field"}
    assert allowed_roles("POST", "/api/sessions/x/observations") == {"operator", "field"}
    for path in ("/api/scenarios/k/sessions", "/api/sessions/x/approve", "/api/sessions/x/override",
                 "/api/sessions/x/reject", "/api/sessions/x/complete", "/api/sessions/x/segments/s/resolve",
                 "/api/sessions/x/machines/m/availability", "/api/sessions/x/simulate"):
        assert allowed_roles("POST", path) == {"operator"}, path
    assert allowed_roles("POST", "/api/sessions/x/observations/extra") == {"operator"}


def test_demo_mode_enforces_nothing_and_says_so(make_client):
    c = make_client(None, mode="none")
    assert c.get("/health").json()["auth"] == {"mode": "none"}
    assert c.post("/api/scenarios/kupwara-2m/sessions").status_code == 201
    assert c.get("/api/me").json() == {"subject": None, "roles": [], "verified": False, "auth_mode": "none"}


def test_signed_in_mode_refuses_callers_without_verified_claims(make_client):
    c = make_client(None)
    health = c.get("/health")
    assert health.status_code == 200
    assert health.json()["auth"] == {"mode": "cognito", "region": REGION, "client_id": CLIENT, "roles": ["operator", "field"]}
    for method, path in (("GET", "/api/scenarios"), ("GET", "/api/me"), ("POST", "/api/scenarios/kupwara-2m/sessions")):
        r = c.request(method, path)
        assert r.status_code == 401 and r.json()["error"]["code"] == "auth_required", path


def test_headers_never_stand_in_for_verified_claims(make_client):
    c = make_client(None)
    fake = "eyJhbGciOiJub25lIn0.eyJ1c2VybmFtZSI6Im1hbGxvcnkiLCJjb2duaXRvOmdyb3VwcyI6WyJvcGVyYXRvciJdfQ."
    r = c.post("/api/scenarios/kupwara-2m/sessions", headers={"authorization": f"Bearer {fake}", "x-user": "mallory"})
    assert r.status_code == 401


@pytest.mark.parametrize("bad", [
    {"client_id": "some-other-client"},
    {"token_use": "id"},
    {"iss": f"https://cognito-idp.{REGION}.amazonaws.com/ap-south-1_OTHER"},
    {"username": "", "sub": ""},
])
def test_claims_for_another_client_pool_or_token_type_are_refused(make_client, bad):
    c = make_client(claims("op-1", ["operator"], **bad))
    assert c.get("/api/scenarios").status_code == 401


def test_field_staff_read_and_report_but_cannot_change_the_operation(make_client):
    sid = make_client(claims("op-1", "[operator]")).post("/api/scenarios/kupwara-2m/sessions").json()["id"]
    field = make_client(claims("crew-7", "[field]"))
    assert field.get(f"/api/sessions/{sid}").status_code == 200
    rec = field.get(f"/api/sessions/{sid}/recommendations")
    assert rec.status_code == 200
    r = field.post(f"/api/sessions/{sid}/observations", json={"observations": [observation()]})
    assert r.status_code == 200, r.text
    body = {"machine_id": rec.json()["machine_id"], "segment_id": rec.json()["recommendation"]["segment_id"],
            "state_version": rec.json()["state_version"]}
    r = field.post(f"/api/sessions/{sid}/approve", json=body)
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden_role"
    assert r.json()["error"]["details"]["roles"] == ["field"]
    assert field.post("/api/scenarios/kupwara-2m/sessions").status_code == 403
    assert field.get("/api/me").json() == {"subject": "crew-7", "roles": ["field"], "verified": True, "auth_mode": "cognito"}


def test_operator_decisions_are_attributed_to_the_verified_user(make_client):
    op = make_client(claims("op-1", ["operator"]))
    sid = op.post("/api/scenarios/kupwara-2m/sessions").json()["id"]
    rec = op.get(f"/api/sessions/{sid}/recommendations").json()
    r = op.post(f"/api/sessions/{sid}/approve", json={"machine_id": rec["machine_id"],
                "segment_id": rec["recommendation"]["segment_id"], "state_version": rec["state_version"]})
    assert r.status_code == 200
    last = r.json()["session"]["history"][-1]
    assert last["actor"] == "op-1" and last["actor_verified"] is True


def test_a_user_in_no_snowcare_group_gets_nothing(make_client):
    c = make_client(claims("visitor", None))
    r = c.get("/api/scenarios")
    assert r.status_code == 403 and r.json()["error"]["code"] == "forbidden_role"
    assert c.get("/api/me").json()["verified"] is True  # who they are is known, they just have no role


def test_preflight_is_answered_without_sign_in_and_allows_the_authorization_header(make_client):
    c = make_client(None)
    r = c.options("/api/sessions/x/approve", headers={"origin": "https://example.org",
                  "access-control-request-method": "POST", "access-control-request-headers": "authorization"})
    assert r.status_code == 200 and "authorization" in r.headers["access-control-allow-headers"].lower()
    refused = c.get("/api/scenarios", headers={"origin": "https://example.org"})
    assert refused.status_code == 401 and refused.headers.get("access-control-allow-origin")
