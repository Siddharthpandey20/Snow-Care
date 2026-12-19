"""Baseline-vs-SnowCare comparison runner.

In AWS the comparison runs as an AWS Step Functions Express workflow: a
Parallel state runs both policies as separate Lambda tasks on the *same*
input document, then a Compare task builds the report. Locally (or if
``SIMULATION_STATE_MACHINE_ARN`` is unset) the same functions run in-process.
The domain code is identical in both paths.
"""

from __future__ import annotations

import json
import logging
import os

from snowcare.domain.models import Scenario
from snowcare.domain.planner import Policy
from snowcare.domain.simulate import Comparison, SimulationResult, build_comparison, compare, simulate

log = logging.getLogger(__name__)


class WorkflowError(RuntimeError):
    pass


def handle_task(event: dict) -> dict:
    """Entry point for Step Functions tasks (also used by tests)."""
    task = event.get("task")
    if task == "simulate":
        scenario = Scenario.model_validate(event["scenario"])
        return simulate(scenario, Policy(event["policy"])).model_dump(mode="json")
    if task == "compare":
        results = {r["policy"]: SimulationResult.model_validate(r) for r in event["results"]}
        if set(results) != {"baseline", "snowcare"}:
            raise WorkflowError(f"compare needs baseline and snowcare results, got {sorted(results)}")
        if results["baseline"].scenario_id != results["snowcare"].scenario_id:
            raise WorkflowError("results come from different scenarios")
        return build_comparison(results["baseline"], results["snowcare"]).model_dump(mode="json")
    raise WorkflowError(f"unknown task {task!r}")


def run_comparison(scenario: Scenario, sfn_client=None) -> tuple[Comparison, str]:
    """Returns the comparison and where it ran (``step-functions`` or ``in-process``)."""
    arn = os.environ.get("SIMULATION_STATE_MACHINE_ARN")
    if not arn:
        return compare(scenario), "in-process"
    import boto3

    client = sfn_client or boto3.client("stepfunctions")
    resp = client.start_sync_execution(
        stateMachineArn=arn,
        input=json.dumps({"scenario": scenario.model_dump(mode="json")}),
    )
    if resp.get("status") != "SUCCEEDED":
        log.error("comparison workflow failed: %s %s", resp.get("error"), resp.get("cause"))
        raise WorkflowError(f"comparison workflow {resp.get('status')}: {resp.get('error')}")
    return Comparison.model_validate_json(resp["output"]), "step-functions"
