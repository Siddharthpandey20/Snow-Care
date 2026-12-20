"""Baseline-vs-SnowCare comparison runner.

In AWS the comparison runs as an AWS Step Functions Express workflow: a
Parallel state runs both policies as separate Lambda tasks on the *same*
input document, then a Compare task builds the report. Locally (or if
``SIMULATION_STATE_MACHINE_ARN`` is unset) the same functions run in-process.
The domain code is identical in both paths.
"""

from __future__ import annotations

import base64
import json
import logging
import os
import zlib

from snowcare.domain.models import Scenario
from snowcare.domain.planner import Policy
from snowcare.domain.simulate import Comparison, SimulationResult, build_comparison, compare, planner_policy, simulate

log = logging.getLogger(__name__)


class WorkflowError(RuntimeError):
    pass


def handle_task(event: dict) -> dict:
    """Entry point for Step Functions tasks (also used by tests)."""
    task = event.get("task")
    if task == "simulate":
        scenario = decode_scenario(event)
        # role: baseline | planner (the scenario's planning mode) | greedy (plain greedy, for reference)
        role = event.get("role") or {"baseline": "baseline", "snowcare": "planner"}.get(event.get("policy", ""), "")
        if role == "baseline":
            policy = Policy.baseline
        elif role == "planner":
            policy = planner_policy(scenario)
        elif role == "greedy":
            if planner_policy(scenario) == Policy.snowcare:
                return {"role": "greedy", "skipped": True}  # identical to the planner run
            policy = Policy.snowcare
        else:
            raise WorkflowError(f"unknown simulation role {role!r}")
        return {"role": role, **simulate(scenario, policy).model_dump(mode="json")}
    if task == "compare":
        by_role: dict[str, SimulationResult] = {}
        for r in event["results"]:
            if r.get("skipped"):
                continue
            role = r.get("role") or {"baseline": "baseline", "snowcare": "planner"}.get(r.get("policy", ""), "")
            by_role[role] = SimulationResult.model_validate(r)
        if not {"baseline", "planner"} <= set(by_role):
            raise WorkflowError(f"compare needs baseline and planner results, got {sorted(by_role)}")
        if len({r.scenario_id for r in by_role.values()}) != 1:
            raise WorkflowError("results come from different scenarios")
        return build_comparison(by_role["baseline"], by_role["planner"], by_role.get("greedy")).model_dump(mode="json")
    raise WorkflowError(f"unknown task {task!r}")


# Step Functions limits a state's payload to 256 KB. A mapped road network is larger than that as
# JSON, so the scenario travels gzip-compressed and base64-encoded (about a quarter of the size). The
# Parallel state replaces its input with the three results (ResultPath: $), so the scenario and the
# results are never in one state together.
SFN_PAYLOAD_LIMIT = 256 * 1024
INPUT_MARGIN = 8 * 1024  # each branch adds its task and role to the scenario
MAX_SCENARIO_BYTES = 20 * 1024 * 1024  # decompressed


class PayloadTooLarge(WorkflowError):
    """The comparison does not fit Step Functions' payload limit; it can still run in-process."""


def encode_scenario(scenario: Scenario) -> str:
    c = zlib.compressobj(9, zlib.DEFLATED, 31)  # gzip container
    raw = c.compress(scenario.model_dump_json().encode("utf-8")) + c.flush()
    return base64.b64encode(raw).decode("ascii")


def _gunzip_bounded(data: bytes, limit: int = MAX_SCENARIO_BYTES) -> bytes:
    """Decompress at most ``limit`` bytes, so a small "zip bomb" cannot exhaust the function's memory."""
    d = zlib.decompressobj(31)
    try:
        out = d.decompress(data, limit + 1)
    except zlib.error as exc:
        raise WorkflowError(f"scenario_gz is not valid gzip: {exc}") from exc
    if len(out) > limit or d.unconsumed_tail:
        raise WorkflowError("scenario document too large")
    return out


def decode_scenario(event: dict) -> Scenario:
    if "scenario_gz" in event:
        try:
            packed = base64.b64decode(event["scenario_gz"], validate=True)
        except (ValueError, TypeError) as exc:
            raise WorkflowError("scenario_gz is not valid base64") from exc
        return Scenario.model_validate_json(_gunzip_bounded(packed))
    if "scenario" in event:
        return Scenario.model_validate(event["scenario"])
    raise WorkflowError("simulate task needs scenario or scenario_gz")


def workflow_input(scenario: Scenario) -> str:
    body = json.dumps({"scenario_gz": encode_scenario(scenario)})
    size = len(body.encode("utf-8"))
    if size > SFN_PAYLOAD_LIMIT - INPUT_MARGIN:
        raise PayloadTooLarge(f"compressed scenario is {size // 1024} KB, over the Step Functions payload limit")
    return body


def run_comparison(scenario: Scenario, sfn_client=None) -> tuple[Comparison, str]:
    """Returns the comparison and where it ran (``step-functions`` or ``in-process``)."""
    arn = os.environ.get("SIMULATION_STATE_MACHINE_ARN")
    if not arn:
        return compare(scenario), "in-process"
    import boto3

    try:
        body = workflow_input(scenario)
    except PayloadTooLarge as exc:
        # Too large for any Step Functions payload: same domain code, run here, and say so.
        log.warning("comparison in-process: %s", exc)
        return compare(scenario), "in-process-payload-limit"
    client = sfn_client or boto3.client("stepfunctions")
    resp = client.start_sync_execution(stateMachineArn=arn, input=body)
    if resp.get("status") != "SUCCEEDED":
        log.error("comparison workflow failed: %s %s", resp.get("error"), resp.get("cause"))
        if resp.get("error") == "States.DataLimitExceeded":
            # A state's results outgrew the limit (a very large edited operation). Nothing was half-applied:
            # the comparison is read-only, so it is recomputed here and labelled as such.
            return compare(scenario), "in-process-payload-limit"
        raise WorkflowError(f"comparison workflow {resp.get('status')}: {resp.get('error')}")
    return Comparison.model_validate_json(resp["output"]), "step-functions"
