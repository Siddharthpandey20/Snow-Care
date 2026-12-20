"""Field links: operation-scoped, expiring, revocable access for field crews without accounts."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from test_auth import WithClaims, claims

from snowcare.api import app as app_module
from snowcare.domain import sharing
from snowcare.domain.session import ConflictError, SessionEngine

NOW = datetime(2026, 12, 20, 6, 0, tzinfo=timezone.utc)
H = sharing.HEADER


class Clock:
    def __init__(self):
        self.now = NOW

    def __call__(self):
        return self.now


@pytest.fixture
def clock(monkeypatch):
    c = Clock()
    monkeypatch.setattr(app_module, "utcnow", c)
    monkeypatch.delenv("SESSION_TABLE", raising=False)
    monkeypatch.delenv("SIMULATION_STATE_MACHINE_ARN", raising=False)
    monkeypatch.delenv("AUTH_MODE", raising=False)
    app_module.get_store.cache_clear()
    return c


@pytest.fixture
def client(clock):
    return TestClient(app_module.create_app())


def obs(segment="KUP-011", condition="passable", **kw) -> dict:
    at = NOW - timedelta(minutes=5)
    return {"id": kw.pop("id", str(uuid.uuid4())), "segment_id": segment, "condition": condition,
            "reporter_id": "FW-7KQ2", "observed_at": at.isoformat(), "created_at": (at + timedelta(seconds=20)).isoformat(),
            **kw}


def new_op(client, scenario="kupwara-1m") -> str:
    r = client.post(f"/api/scenarios/{scenario}/sessions", json={})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def make_link(client, sid, **body) -> dict:
    r = client.post(f"/api/sessions/{sid}/field-links", json=body)
    assert r.status_code == 201, r.text
    return r.json()


# ---------------------------------------------------------------- creating and using a link
def test_link_opens_a_road_only_view_of_its_operation(client):
    sid = new_op(client)
    out = make_link(client, sid, label="Crew 7", hours=8)
    token = out["token"]
    assert sharing.TOKEN_PATTERN.match(token)
    assert out["link"]["state"] == "active" and out["link"]["label"] == "Crew 7"
    assert out["link"]["expires_at"].startswith("2026-12-20T14:00")
    # The secret and its hash never leave the server again.
    secret = token.split(".")[1]
    body = json.dumps(out["session"])
    assert secret not in body and "secret_sha256" not in body
    assert out["session"]["field_links"][0]["id"] == out["link"]["id"]
    assert out["session"]["history"][-1]["type"] == "field_link_created"

    r = client.get(f"/api/field/{sid}", headers={H: token})
    assert r.status_code == 200, r.text
    view = r.json()
    assert view["field_link"] == {"id": out["link"]["id"], "label": "Crew 7", "expires_at": out["link"]["expires_at"], "segments": []}
    assert len(view["scenario"]["segments"]) > 0
    # Nothing about who needs care, what was decided or who decided it.
    assert view["scenario"]["requirements"] == [] and view["access"] == [] and "cutoff" not in view
    assert view["history"] == [] and view["actions"] == [] and view["field_links"] == []
    text = r.text
    full = client.get(f"/api/sessions/{sid}").json()
    for req in full["scenario"]["requirements"]:
        assert f'"{req["id"]}"' not in text


def test_reports_through_a_link_are_idempotent_and_attributed_to_the_link(client):
    sid = new_op(client)
    out = make_link(client, sid)
    item = obs()
    r1 = client.post(f"/api/field/{sid}/observations", headers={H: out["token"]}, json={"observations": [item]})
    r2 = client.post(f"/api/field/{sid}/observations", headers={H: out["token"]}, json={"observations": [item]})
    assert r1.status_code == r2.status_code == 200
    assert r1.json()["results"][0]["status"] == "created"
    assert r2.json()["results"][0]["status"] == "duplicate"
    assert r1.json()["session"]["access"] == []
    stored = client.get(f"/api/sessions/{sid}/observations").json()["observations"]
    assert [o["field_link_id"] for o in stored] == [out["link"]["id"]]
    links = client.get(f"/api/sessions/{sid}").json()["field_links"]
    assert links[0]["reports"] == 1
    # The same record through the operator route is still a duplicate, not a second report.
    r3 = client.post(f"/api/sessions/{sid}/observations", json={"observations": [item]})
    assert r3.json()["results"][0]["status"] == "duplicate"


def test_invalid_reports_are_rejected_per_record(client):
    sid = new_op(client)
    token = make_link(client, sid)["token"]
    r = client.post(f"/api/field/{sid}/observations", headers={H: token},
                    json={"observations": [obs(segment="NOPE-1"), obs(note="call 9876543210"), obs()]})
    codes = [x.get("code", x["status"]) for x in r.json()["results"]]
    assert codes == ["unknown_segment", "validation_error", "created"]


# ---------------------------------------------------------------- refusals
@pytest.mark.parametrize("key, code", [
    (None, "field_link_required"),
    ("", "field_link_required"),
    ("not-a-token", "field_link_invalid"),
    ("deadbeef." + "A" * 43, "field_link_invalid"),
    ("deadbeef." + "0" * 43, "field_link_invalid"),
])
def test_missing_or_wrong_keys_are_refused(client, key, code):
    sid = new_op(client)
    make_link(client, sid)
    headers = {} if key is None else {H: key}
    for r in (client.get(f"/api/field/{sid}", headers=headers),
              client.post(f"/api/field/{sid}/observations", headers=headers, json={"observations": [obs()]})):
        assert r.status_code == 401
        assert r.json()["error"]["code"] == code


def test_right_link_id_with_wrong_secret_is_refused(client):
    sid = new_op(client)
    token = make_link(client, sid)["token"]
    link_id, secret = token.split(".")
    tampered = f"{link_id}.{secret[:-1]}{'A' if secret[-1] != 'A' else 'B'}"
    assert client.get(f"/api/field/{sid}", headers={H: tampered}).status_code == 401


def test_a_link_never_opens_another_operation(client):
    a, b = new_op(client), new_op(client)
    token_a = make_link(client, a)["token"]
    make_link(client, b)
    r = client.get(f"/api/field/{b}", headers={H: token_a})
    assert r.status_code == 401 and r.json()["error"]["code"] == "field_link_invalid"
    r = client.post(f"/api/field/{b}/observations", headers={H: token_a}, json={"observations": [obs()]})
    assert r.status_code == 401
    assert client.get(f"/api/sessions/{b}/observations").json()["observations"] == []


def test_unknown_operation_looks_the_same_as_a_wrong_key(client):
    sid = new_op(client)
    token = make_link(client, sid)["token"]
    r = client.get("/api/field/0000000000000000", headers={H: token})
    assert r.status_code == 401 and r.json()["error"]["code"] == "field_link_invalid"


def test_key_in_query_string_is_not_accepted(client):
    sid = new_op(client)
    token = make_link(client, sid)["token"]
    assert client.get(f"/api/field/{sid}", params={"k": token}).status_code == 401


def test_link_expires(client, clock):
    sid = new_op(client)
    token = make_link(client, sid, hours=1)["token"]
    clock.now = NOW + timedelta(minutes=59)
    assert client.get(f"/api/field/{sid}", headers={H: token}).status_code == 200
    clock.now = NOW + timedelta(hours=1)
    r = client.get(f"/api/field/{sid}", headers={H: token})
    assert r.status_code == 401 and r.json()["error"]["code"] == "field_link_expired"
    assert client.get(f"/api/sessions/{sid}").json()["field_links"][0]["state"] == "expired"


def test_revoked_link_stops_working_and_cannot_be_revived(client):
    sid = new_op(client)
    out = make_link(client, sid)
    lid = out["link"]["id"]
    r = client.post(f"/api/sessions/{sid}/field-links/{lid}/revoke")
    assert r.status_code == 200 and r.json()["link"]["state"] == "revoked"
    assert r.json()["session"]["history"][-1]["type"] == "field_link_revoked"
    r = client.get(f"/api/field/{sid}", headers={H: out["token"]})
    assert r.status_code == 401 and r.json()["error"]["code"] == "field_link_revoked"
    assert client.post(f"/api/sessions/{sid}/field-links/{lid}/revoke").status_code == 409
    assert client.post(f"/api/sessions/{sid}/field-links/ffffffff/revoke").status_code == 404
    # Other links of the operation are unaffected.
    other = make_link(client, sid)
    assert client.get(f"/api/field/{sid}", headers={H: other["token"]}).status_code == 200


@pytest.mark.parametrize("body", [{"hours": 0}, {"hours": 73}, {"label": "<script>"}, {"label": ""},
                                  {"label": "x" * 40}, {"label": "Crew 7\nnote"}])
def test_link_request_validation(client, body):
    sid = new_op(client)
    assert client.post(f"/api/sessions/{sid}/field-links", json=body).status_code == 422


def test_active_links_are_capped(client):
    sid = new_op(client)
    for _ in range(sharing.MAX_ACTIVE):
        make_link(client, sid)
    assert client.post(f"/api/sessions/{sid}/field-links", json={}).status_code == 409
    first = client.get(f"/api/sessions/{sid}").json()["field_links"][-1]["id"]
    client.post(f"/api/sessions/{sid}/field-links/{first}/revoke")
    make_link(client, sid)


def test_concurrent_link_changes_cannot_lose_a_revocation(client):
    """Two requests that loaded the same version: the second write is refused, never silently merged."""
    sid = new_op(client)
    lid = make_link(client, sid)["link"]["id"]
    store = app_module.get_store()
    s1, s2 = store.get(sid), store.get(sid)
    v = s1.version
    SessionEngine(s1).revoke_field_link(lid, NOW)
    store.save(s1, v, [])
    SessionEngine(s2).create_field_link("Crew 2", 4, NOW)
    with pytest.raises(ConflictError):
        store.save(s2, v, [])
    assert store.get(sid).field_links[0].revoked_at is not None


def test_creating_a_link_changes_the_version_so_stale_decisions_are_refused(client):
    sid = new_op(client)
    rec = client.get(f"/api/sessions/{sid}/recommendations").json()
    make_link(client, sid)
    r = client.post(f"/api/sessions/{sid}/approve", json={"machine_id": rec["machine_id"],
                    "segment_id": rec["recommendation"]["segment_id"], "state_version": rec["state_version"]})
    assert r.status_code == 409


def test_operator_reasons_are_not_shown_to_a_link(client):
    sid = new_op(client)
    v = client.get(f"/api/sessions/{sid}").json()["version"]
    r = client.post(f"/api/sessions/{sid}/segments/KUP-011/resolve",
                    json={"status": "open", "reason": "ambulance for P-01 passed at 05:40", "state_version": v})
    assert r.status_code == 200, r.text
    token = make_link(client, sid)["token"]
    view = client.get(f"/api/field/{sid}", headers={H: token})
    assert "ambulance" not in view.text
    assert view.json()["segment_status"]["KUP-011"] == "open"



def test_report_notes_are_not_shown_to_a_link(client):
    """A note is free text: whatever a worker typed (a name, a condition) must not travel through a link."""
    sid = new_op(client)
    r = client.post(f"/api/sessions/{sid}/observations",
                    json={"observations": [obs("KUP-011", "passable", note="pregnant woman waiting at the bridge"),
                                           obs("KUP-011", "blocked", note="Zainab needs dialysis", hazards=["ice"])]})
    assert r.status_code == 200, r.text
    console = client.get(f"/api/sessions/{sid}").json()["conditions"]["KUP-011"]
    assert console["conflict"] and {console["latest"]["note"]} | {c["note"] for c in console["conflicting"]} >= {
        "pregnant woman waiting at the bridge", "Zainab needs dialysis"}

    token = make_link(client, sid)["token"]
    view = client.get(f"/api/field/{sid}", headers={H: token})
    assert "pregnant" not in view.text and "dialysis" not in view.text and "Zainab" not in view.text
    cond = view.json()["conditions"]["KUP-011"]
    # The road picture stays: condition, hazards and the conflict the crew may be asked to check.
    assert cond["conflict"] and cond["observations"] == 2
    assert {cond["latest"]["condition"]} | {c["condition"] for c in cond["conflicting"]} == {"passable", "blocked"}
    assert "ice" in {h for b in [cond["latest"], *cond["conflicting"]] for h in b["hazards"]}
    assert all(b["note"] is None for b in [cond["latest"], *cond["conflicting"]])
    # The answer to a report sent through the link is the same road-only view.
    sent = client.post(f"/api/field/{sid}/observations", headers={H: token},
                       json={"observations": [obs("KUP-012", "blocked", note="Zainab again")]})
    assert sent.status_code == 200, sent.text
    assert sent.json()["results"][0]["status"] == "created" and "Zainab" not in sent.text

# ---------------------------------------------------------------- with sign-in on
@pytest.fixture
def make_client(monkeypatch, clock):
    from test_auth import CLIENT, POOL, REGION

    def make(c: dict | None) -> TestClient:
        monkeypatch.setenv("AUTH_MODE", "cognito")
        monkeypatch.setenv("COGNITO_REGION", REGION)
        monkeypatch.setenv("COGNITO_USER_POOL_ID", POOL)
        monkeypatch.setenv("COGNITO_CLIENT_ID", CLIENT)
        return TestClient(WithClaims(app_module.create_app(), c))

    return make


def test_signed_in_only_operators_create_and_revoke_links(make_client):
    op, field, anon = make_client(claims("op-1", ["operator"])), make_client(claims("crew-7", ["field"])), make_client(None)
    sid = new_op(op)
    assert field.post(f"/api/sessions/{sid}/field-links", json={}).status_code == 403
    assert anon.post(f"/api/sessions/{sid}/field-links", json={}).status_code == 401
    out = make_link(op, sid, label="Crew 7")
    assert out["link"]["created_by"] == "op-1" and out["link"]["created_by_verified"] is True
    ev = out["session"]["history"][-1]
    assert ev["type"] == "field_link_created" and ev["actor"] == "op-1" and ev["actor_verified"] is True
    lid = out["link"]["id"]
    assert field.post(f"/api/sessions/{sid}/field-links/{lid}/revoke").status_code == 403


def test_signed_in_a_link_works_without_an_account_but_opens_nothing_else(make_client):
    op, anon = make_client(claims("op-1", ["operator"])), make_client(None)
    sid = new_op(op)
    token = make_link(op, sid)["token"]
    assert anon.get(f"/api/field/{sid}", headers={H: token}).status_code == 200
    r = anon.post(f"/api/field/{sid}/observations", headers={H: token}, json={"observations": [obs()]})
    assert r.status_code == 200 and r.json()["results"][0]["status"] == "created"
    # The key is not a sign-in token: every other route still needs one.
    for method, path in [("GET", f"/api/sessions/{sid}"), ("GET", f"/api/sessions/{sid}/recommendations"),
                         ("POST", f"/api/sessions/{sid}/observations"), ("GET", f"/api/sessions/{sid}/history"),
                         ("POST", f"/api/sessions/{sid}/field-links")]:
        r = anon.request(method, path, headers={H: token}, json={} if method == "POST" else None)
        assert r.status_code == 401, (method, path, r.status_code)
    # And it cannot be passed off as a bearer token.
    assert anon.get(f"/api/sessions/{sid}", headers={"authorization": f"Bearer {token}"}).status_code == 401


def test_cors_allows_the_field_key_header(client):
    r = client.options("/api/field/abc", headers={"origin": "https://example.org", "access-control-request-method": "GET",
                                                  "access-control-request-headers": H})
    assert r.status_code == 200
    assert H in r.headers.get("access-control-allow-headers", "").lower()


def test_a_link_can_carry_the_roads_the_crew_should_check(client):
    sid = new_op(client)
    made = make_link(client, sid, label="Crew 3", segments=["KUP-013", "KUP-011", "KUP-013"])
    assert made["link"]["segments"] == ["KUP-013", "KUP-011"]  # order kept, duplicates dropped
    view = client.get(f"/api/field/{sid}", headers={H: made["token"]}).json()
    assert view["field_link"]["segments"] == ["KUP-013", "KUP-011"]
    # Advisory only: the crew can still report another road of the operation.
    r = client.post(f"/api/field/{sid}/observations", headers={H: made["token"]}, json={"observations": [obs("KUP-004")]})
    assert r.json()["results"][0]["status"] == "created"
    hist = client.get(f"/api/sessions/{sid}/history").json()["history"]
    created = next(h for h in hist if h["type"] == "field_link_created")
    assert "roads to check: KUP-013, KUP-011" in created["detail"]


def test_assigned_roads_are_validated(client):
    sid = new_op(client)
    r = client.post(f"/api/sessions/{sid}/field-links", json={"label": "Crew", "segments": ["KUP-013", "KM-999"]})
    assert r.status_code == 422 and "KM-999" in r.json()["error"]["message"]
    too_many = [f"KUP-{i:03d}" for i in range(1, 22)]
    assert client.post(f"/api/sessions/{sid}/field-links", json={"label": "Crew", "segments": too_many}).status_code == 422
    assert client.post(f"/api/sessions/{sid}/field-links", json={"label": "Crew", "segments": ["x" * 41]}).status_code == 422
    # Nothing was created by the refused requests.
    assert client.get(f"/api/sessions/{sid}").json()["field_links"] == []


# ---------------------------------------------------------------- polling an unchanged operation
def test_unchanged_field_view_is_answered_304_and_a_change_or_revocation_is_not(client):
    sid = new_op(client)
    out = make_link(client, sid)
    first = client.get(f"/api/field/{sid}", headers={H: out["token"]})
    tag = first.headers["etag"]
    assert first.status_code == 200 and first.headers["cache-control"] == "private, no-cache"
    again = client.get(f"/api/field/{sid}", headers={H: out["token"], "if-none-match": tag})
    assert again.status_code == 304 and again.content == b"" and again.headers["etag"] == tag
    # A weak validator (as a proxy that compresses may send) matches too.
    assert client.get(f"/api/field/{sid}", headers={H: out["token"], "if-none-match": f"W/{tag}"}).status_code == 304
    # A field report changes the road picture: the same validator now gets the new view.
    assert client.post(f"/api/field/{sid}/observations", headers={H: out["token"]},
                       json={"observations": [obs()]}).status_code == 200
    changed = client.get(f"/api/field/{sid}", headers={H: out["token"], "if-none-match": tag})
    assert changed.status_code == 200 and changed.headers["etag"] != tag
    # The link is checked before the validator: a withdrawn link is refused even with a current ETag.
    client.post(f"/api/sessions/{sid}/field-links/{out['link']['id']}/revoke")
    r = client.get(f"/api/field/{sid}", headers={H: out["token"], "if-none-match": changed.headers["etag"]})
    assert r.status_code == 401 and r.json()["error"]["code"] == "field_link_revoked"


def test_report_ages_do_not_defeat_revalidation_within_a_minute(client, clock):
    # A view with a field report carries the report's age. At 0.1 min precision it changed every 6 s, so a phone
    # re-downloading the road picture never got a 304. Ages are whole minutes: same minute, same view.
    sid = new_op(client)
    out = make_link(client, sid)
    assert client.post(f"/api/field/{sid}/observations", headers={H: out["token"]},
                       json={"observations": [obs()]}).status_code == 200  # observed 5 min before NOW
    clock.now = NOW + timedelta(seconds=5)
    first = client.get(f"/api/field/{sid}", headers={H: out["token"]})
    latest = first.json()["conditions"]["KUP-011"]["latest"]
    assert latest["age_min"] == 5
    clock.now = NOW + timedelta(seconds=50)
    assert client.get(f"/api/field/{sid}", headers={H: out["token"], "if-none-match": first.headers["etag"]}).status_code == 304
    assert client.get(f"/api/sessions/{sid}").json()["conditions"]["KUP-011"]["latest"]["age_min"] == 5
    # A minute later the age has changed, and so does the view.
    clock.now = NOW + timedelta(seconds=65)
    later = client.get(f"/api/field/{sid}", headers={H: out["token"], "if-none-match": first.headers["etag"]})
    assert later.status_code == 200 and later.json()["conditions"]["KUP-011"]["latest"]["age_min"] == 6


def test_unchanged_operation_is_answered_304_until_a_decision(client):
    sid = new_op(client)
    tag = client.get(f"/api/sessions/{sid}").headers["etag"]
    assert client.get(f"/api/sessions/{sid}", headers={"if-none-match": tag}).status_code == 304
    v = client.get(f"/api/sessions/{sid}/version").json()["version"]
    assert client.post(f"/api/sessions/{sid}/approve", json={"machine_id": "M-01", "segment_id": "KUP-004",
                                                              "state_version": v}).status_code == 200
    r = client.get(f"/api/sessions/{sid}", headers={"if-none-match": tag})
    assert r.status_code == 200 and r.json()["version"] == v + 1 and r.headers["etag"] != tag
