"""AWS integration tests against moto (no real AWS account needed)."""

import json
from pathlib import Path

import boto3
import pytest
from moto import mock_aws

from snowcare import scenarios
from snowcare.domain.session import ConflictError, NotFoundError, SessionEngine, new_session
from snowcare.workflow import (
    SFN_PAYLOAD_LIMIT,
    WorkflowError,
    decode_scenario,
    handle_task,
    run_comparison,
    workflow_input,
)


@pytest.fixture
def aws_env(monkeypatch):
    monkeypatch.setenv("AWS_DEFAULT_REGION", "ap-south-1")
    monkeypatch.setenv("AWS_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("AWS_SECRET_ACCESS_KEY", "testing")
    with mock_aws():
        yield


@pytest.fixture
def table(aws_env):
    ddb = boto3.client("dynamodb")
    ddb.create_table(
        TableName="snowcare-test",
        KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}, {"AttributeName": "sk", "KeyType": "RANGE"}],
        AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"}, {"AttributeName": "sk", "AttributeType": "S"}],
        BillingMode="PAY_PER_REQUEST",
    )
    return "snowcare-test"


def test_dynamo_store_roundtrip_and_audit_events(table):
    from snowcare.store.dynamo import DynamoStore

    store = DynamoStore(table)
    s = new_session(scenarios.get("kupwara-1m"))
    store.create(s)
    loaded = store.get(s.id)
    assert loaded.model_dump() == s.model_dump()

    eng = SessionEngine(loaded)
    before_v, before_e = loaded.version, len(loaded.history)
    rec = eng.recommendations()
    eng.approve("M-01", rec.best.segment_id, before_v)
    store.save(loaded, before_v, loaded.history[before_e:])

    items = boto3.client("dynamodb").query(
        TableName=table, KeyConditionExpression="pk = :p", ExpressionAttributeValues={":p": {"S": f"SESSION#{s.id}"}}
    )["Items"]
    sks = sorted(i["sk"]["S"] for i in items)
    assert sks == ["EVENT#000001", "EVENT#000002", "STATE"]
    approved = next(i for i in items if i["sk"]["S"] == "EVENT#000002")
    assert approved["type"]["S"] == "approved" and approved["segment_id"]["S"] == "KUP-004"
    assert "expires_at" in approved


def test_dynamo_store_rejects_stale_writes(table):
    from snowcare.store.dynamo import DynamoStore

    store = DynamoStore(table)
    s = new_session(scenarios.get("kupwara-1m"))
    store.create(s)
    with pytest.raises(ConflictError):
        store.create(s)
    a, b = store.get(s.id), store.get(s.id)
    for copy in (a, b):
        SessionEngine(copy).approve("M-01", "KUP-004", 0)
    store.save(a, 0, a.history[1:])
    with pytest.raises(ConflictError):
        store.save(b, 0, b.history[1:])  # the duplicate approval loses
    with pytest.raises(NotFoundError):
        store.get("missing")


def test_dynamo_comparison_storage(table):
    from snowcare.store.dynamo import DynamoStore

    store = DynamoStore(table)
    assert store.get_comparison("SCENARIO#x") is None
    store.put_comparison("SCENARIO#x", '{"a": 1}')
    assert store.get_comparison("SCENARIO#x") == '{"a": 1}'


def test_scenarios_overlay_from_s3(aws_env, monkeypatch):
    s3 = boto3.client("s3")
    s3.create_bucket(Bucket="assets", CreateBucketConfiguration={"LocationConstraint": "ap-south-1"})
    data = scenarios.get("kupwara-1m").model_dump(mode="json")
    data["id"] = "from-s3"
    data["meta"]["title"] = "Loaded from S3"
    s3.put_object(Bucket="assets", Key="scenarios/from-s3.json", Body=json.dumps(data))
    s3.put_object(Bucket="assets", Key="scenarios/README.txt", Body=b"ignored")
    monkeypatch.setenv("SCENARIO_BUCKET", "assets")
    scenarios.load_all.cache_clear()
    try:
        loaded = scenarios.load_all()
        assert loaded["from-s3"].meta.title == "Loaded from S3"
        assert "kupwara-1m" in loaded
    finally:
        scenarios.load_all.cache_clear()


def test_broken_s3_falls_back_to_bundled(aws_env, monkeypatch):
    monkeypatch.setenv("SCENARIO_BUCKET", "does-not-exist")
    scenarios.load_all.cache_clear()
    try:
        assert "kupwara-1m" in scenarios.load_all()
    finally:
        scenarios.load_all.cache_clear()


def test_workflow_tasks_match_in_process_result():
    sc = scenarios.get("kupwara-2m")
    payload = {"scenario": sc.model_dump(mode="json")}
    results = [handle_task({"task": "simulate", "role": r, **payload}) for r in ("baseline", "planner", "greedy")]
    assert [r["policy"] for r in results] == ["baseline", "lookahead", "snowcare"]
    via_tasks = handle_task({"task": "compare", "results": results})
    direct, runner = run_comparison(sc)
    assert runner == "in-process"
    assert json.dumps(via_tasks, sort_keys=True) == json.dumps(direct.model_dump(mode="json"), sort_keys=True)


def test_workflow_rejects_bad_tasks():
    with pytest.raises(WorkflowError):
        handle_task({"task": "drop_tables"})
    r = handle_task({"task": "simulate", "policy": "baseline", "scenario": scenarios.get("kupwara-1m").model_dump(mode="json")})
    with pytest.raises(WorkflowError):
        handle_task({"task": "compare", "results": [r, r]})
    with pytest.raises(WorkflowError):
        handle_task({"task": "simulate", "role": "teleport", "scenario": scenarios.get("kupwara-1m").model_dump(mode="json")})
    # In greedy planning mode the reference run is skipped (it would duplicate the planner run).
    sc = scenarios.get("kupwara-1m")
    greedy_sc = sc.model_copy(update={"parameters": sc.parameters.model_copy(update={"planning_mode": "greedy"})})
    payload = {"scenario": greedy_sc.model_dump(mode="json")}
    res = [handle_task({"task": "simulate", "role": x, **payload}) for x in ("baseline", "planner", "greedy")]
    assert res[2] == {"role": "greedy", "skipped": True}
    comp = handle_task({"task": "compare", "results": res})
    assert comp["greedy"] is None and comp["snowcare"]["policy"] == "snowcare"


class _FakeSfn:
    def __init__(self, status="SUCCEEDED", output=None):
        self.status, self.output, self.calls = status, output, []

    def start_sync_execution(self, **kw):
        self.calls.append(kw)
        return {"status": self.status, "output": self.output, "error": "States.TaskFailed", "cause": "boom"}


def test_run_comparison_uses_step_functions_when_configured(monkeypatch):
    sc = scenarios.get("kupwara-1m")
    expected, _ = run_comparison(sc)
    monkeypatch.setenv("SIMULATION_STATE_MACHINE_ARN", "arn:aws:states:ap-south-1:123456789012:stateMachine:x")
    fake = _FakeSfn(output=expected.model_dump_json())
    got, runner = run_comparison(sc, sfn_client=fake)
    assert runner == "step-functions" and got == expected
    assert decode_scenario(json.loads(fake.calls[0]["input"])).id == "kupwara-1m"
    with pytest.raises(WorkflowError):
        run_comparison(sc, sfn_client=_FakeSfn(status="FAILED"))


def test_lambda_api_handler_serves_health():
    from snowcare.aws.api_handler import handler

    event = {
        "version": "2.0",
        "routeKey": "$default",
        "rawPath": "/health",
        "rawQueryString": "",
        "headers": {"host": "example.com"},
        "requestContext": {"http": {"method": "GET", "path": "/health", "sourceIp": "1.1.1.1", "protocol": "HTTP/1.1"},
                           "stage": "$default", "requestId": "1", "accountId": "1", "apiId": "1",
                           "domainName": "example.com", "domainPrefix": "example", "time": "now", "timeEpoch": 0},
        "isBase64Encoded": False,
    }
    resp = handler(event, None)
    assert resp["statusCode"] == 200 and json.loads(resp["body"])["status"] == "ok"


def test_dynamo_observations_are_append_only_and_idempotent(table):
    from datetime import datetime, timezone

    from snowcare.domain.observations import StoredObservation
    from snowcare.store.base import CREATED, DUPLICATE, ID_CONFLICT
    from snowcare.store.dynamo import DynamoStore

    store = DynamoStore(table)
    t = datetime(2026, 12, 20, 5, 0, tzinfo=timezone.utc)
    base = {"segment_id": "KUP-011", "condition": "blocked", "reporter_id": "FW-1234", "observed_at": t,
            "created_at": t, "session_id": "abc", "received_at": t}
    o1 = StoredObservation(id="0b8f0f9e-6a4e-4c41-9b0c-000000000001", **base)
    assert store.put_observation(o1) == CREATED
    assert store.put_observation(o1) == DUPLICATE
    # Same id, different content, even received later: refused, original kept.
    o1b = StoredObservation(**{**o1.model_dump(), "condition": "passable", "received_at": datetime.now(timezone.utc)})
    assert store.put_observation(o1b) == ID_CONFLICT
    o2 = StoredObservation(id="0b8f0f9e-6a4e-4c41-9b0c-000000000002", **{**base, "condition": "passable",
                                                                          "hazards": ["ice", "avalanche_risk"]})
    assert store.put_observation(o2) == CREATED
    # Hazards survive the round trip; the same set in another order is still the same report.
    o2_retry = StoredObservation(**{**o2.model_dump(), "hazards": ["avalanche_risk", "ice"]})
    assert store.put_observation(o2_retry) == DUPLICATE
    listed = store.list_observations("abc")
    assert [o.id for o in listed] == [o1.id, o2.id] and listed[0].condition.value == "blocked"
    assert [h.value for h in listed[1].hazards] == ["avalanche_risk", "ice"] and listed[0].hazards == ()
    assert store.list_observations("abc", limit=1) == listed[:1]
    assert store.list_observations("other") == []
    item = boto3.client("dynamodb").get_item(
        TableName=table, Key={"pk": {"S": "SESSION#abc"}, "sk": {"S": f"OBS#{o1.id}"}})["Item"]
    assert "expires_at" in item and item["segment_id"]["S"] == "KUP-011"


def test_mapped_network_fits_the_step_functions_payload_limit():
    """The mapped road network is over 256 KB as JSON; the workflow input is compressed to fit, and the
    three state-machine branches read it from scenario_gz, giving the same result as in-process."""
    sc = scenarios.get("kupwara-mapped")
    assert len(sc.model_dump_json()) > SFN_PAYLOAD_LIMIT
    body = workflow_input(sc)
    assert len(body.encode()) <= SFN_PAYLOAD_LIMIT // 2
    event = json.loads(body)
    results = [handle_task({"task": "simulate", "role": r, **event}) for r in ("baseline", "planner", "greedy")]
    # The Parallel state's output (ResultPath: $) is the results alone; the Compare step's input and output
    # stay well under the limit, with room for a larger edited operation.
    assert len(json.dumps(results).encode()) < SFN_PAYLOAD_LIMIT * 0.7
    assert len(json.dumps(handle_task({"task": "compare", "results": results})).encode()) < SFN_PAYLOAD_LIMIT * 0.7
    via_tasks = handle_task({"task": "compare", "results": results})
    direct, _ = run_comparison(sc)
    assert json.dumps(via_tasks, sort_keys=True) == json.dumps(direct.model_dump(mode="json"), sort_keys=True)
    template = (Path(__file__).resolve().parents[2] / "infra" / "template.yaml").read_text()
    assert template.count("scenario_gz.$: $.scenario_gz") == 3 and "scenario.$: $.scenario\n" not in template
    assert "results.$: $\n" in template and "ResultPath: $.results" not in template


def test_compressed_scenario_is_validated():
    with pytest.raises(WorkflowError):
        decode_scenario({"task": "simulate"})
    with pytest.raises(Exception):
        decode_scenario({"scenario_gz": "not base64!"})



def test_gzip_bomb_is_refused_without_inflating_it():
    import base64
    import zlib

    c = zlib.compressobj(9, zlib.DEFLATED, 31)
    bomb = c.compress(b"{" + b" " * (64 * 1024 * 1024)) + c.flush()  # 64 MB of spaces, ~64 KB compressed
    assert len(bomb) < 128 * 1024
    with pytest.raises(WorkflowError, match="too large"):
        decode_scenario({"scenario_gz": base64.b64encode(bomb).decode()})
    with pytest.raises(WorkflowError, match="gzip"):
        decode_scenario({"scenario_gz": base64.b64encode(b"plain text").decode()})


def _huge_scenario():
    """A scenario whose compressed form is over the limit: the mapped network with every road line densified
    fourfold with random (incompressible) vertices, as a very detailed survey import might be."""
    import random

    rng = random.Random(7)
    data = scenarios.get("kupwara-mapped").model_dump(mode="json")
    for s in data["segments"]:
        g = s["geometry"]
        dense = [g[0]]
        for (x0, y0), (x1, y1) in zip(g, g[1:]):
            for k in (1, 2, 3):
                f = k / 4
                dense.append([round(x0 + (x1 - x0) * f + rng.uniform(-2e-6, 2e-6), 7),
                              round(y0 + (y1 - y0) * f + rng.uniform(-2e-6, 2e-6), 7)])
            dense.append([x1, y1])
        s["geometry"] = dense
    from snowcare.domain.models import Scenario

    return Scenario.model_validate(data)


def test_operation_too_large_for_step_functions_runs_in_process_and_says_so(monkeypatch):
    from snowcare.workflow import PayloadTooLarge

    sc = _huge_scenario()
    with pytest.raises(PayloadTooLarge):
        workflow_input(sc)
    monkeypatch.setenv("SIMULATION_STATE_MACHINE_ARN", "arn:aws:states:ap-south-1:123456789012:stateMachine:x")

    class NeverCalled:
        def start_sync_execution(self, **_):
            raise AssertionError("must not start an execution that cannot fit")

    comparison, runner = run_comparison(sc, NeverCalled())
    assert runner == "in-process-payload-limit"
    assert comparison.scenario_id == sc.id


def test_data_limit_exceeded_falls_back_but_other_failures_surface(monkeypatch):
    monkeypatch.setenv("SIMULATION_STATE_MACHINE_ARN", "arn:aws:states:ap-south-1:123456789012:stateMachine:x")
    sc = scenarios.get("kupwara-1m")

    class Failing:
        def __init__(self, error):
            self.error = error

        def start_sync_execution(self, **_):
            return {"status": "FAILED", "error": self.error, "cause": "test"}

    _, runner = run_comparison(sc, Failing("States.DataLimitExceeded"))
    assert runner == "in-process-payload-limit"
    with pytest.raises(WorkflowError, match="States.TaskFailed"):
        run_comparison(sc, Failing("States.TaskFailed"))


def _lambda_event(method: str, path: str, headers: dict, body: str | None = None) -> dict:
    return {
        "version": "2.0", "routeKey": "$default", "rawPath": path, "rawQueryString": "",
        "headers": {"host": "example.com", **headers},
        "requestContext": {"http": {"method": method, "path": path, "sourceIp": "1.1.1.1", "protocol": "HTTP/1.1"},
                           "stage": "$default", "requestId": "1", "accountId": "1", "apiId": "1",
                           "domainName": "example.com", "domainPrefix": "example", "time": "now", "timeEpoch": 0},
        "body": body, "isBase64Encoded": False,
    }


def test_lambda_handler_gzips_large_responses_as_base64_for_api_gateway():
    """Through the real Lambda adapter: a gzip-accepting client gets a base64-encoded gzip body (as API Gateway
    requires for binary), which decodes to the same JSON; a client that does not accept gzip gets plain JSON."""
    import base64
    import gzip

    from snowcare.aws.api_handler import handler

    created = handler(_lambda_event("POST", "/api/scenarios/kupwara-mapped/sessions",
                                    {"content-type": "application/json"}, "{}"), None)
    assert created["statusCode"] == 201
    sid = json.loads(created["body"] if not created["isBase64Encoded"]
                     else gzip.decompress(base64.b64decode(created["body"])))["id"]

    plain = handler(_lambda_event("GET", f"/api/sessions/{sid}", {}), None)
    assert plain["statusCode"] == 200 and not plain["isBase64Encoded"]
    assert "content-encoding" not in plain["headers"]
    raw = plain["body"].encode()

    zipped = handler(_lambda_event("GET", f"/api/sessions/{sid}", {"accept-encoding": "gzip, deflate, br"}), None)
    assert zipped["statusCode"] == 200 and zipped["isBase64Encoded"]
    assert zipped["headers"]["content-encoding"] == "gzip"
    body = gzip.decompress(base64.b64decode(zipped["body"]))
    assert json.loads(body) == json.loads(raw)
    assert len(base64.b64decode(zipped["body"])) * 4 < len(raw)  # the mapped operation compresses over 4x

    # Polling an unchanged operation: 304 with no body, through the adapter too.
    tag = zipped["headers"]["etag"]
    same = handler(_lambda_event("GET", f"/api/sessions/{sid}", {"accept-encoding": "gzip", "if-none-match": tag}), None)
    assert same["statusCode"] == 304 and same["body"] == "" and same["headers"]["etag"] == tag


def test_small_responses_are_not_compressed():
    from snowcare.aws.api_handler import handler

    r = handler(_lambda_event("GET", "/api/sessions/does-not-exist", {"accept-encoding": "gzip"}), None)
    assert len(r["body"]) < 1024
    assert r["statusCode"] == 404 and not r["isBase64Encoded"] and "content-encoding" not in r["headers"]
    assert json.loads(r["body"])["error"]["code"] == "not_found"
