"""Scenario repository: bundled JSON files, optionally overridden from Amazon S3."""

from __future__ import annotations

import json
import logging
import os
from functools import lru_cache
from importlib import resources

from snowcare.domain.models import Scenario
from snowcare.domain.network import RoadNetwork

log = logging.getLogger(__name__)


class ScenarioNotFound(KeyError):
    pass


def _bundled() -> dict[str, Scenario]:
    out: dict[str, Scenario] = {}
    folder = resources.files("snowcare") / "data" / "scenarios"
    for entry in sorted(folder.iterdir(), key=lambda p: p.name):
        if entry.name.endswith(".json"):
            sc = Scenario.model_validate_json(entry.read_text(encoding="utf-8"))
            out[sc.id] = sc
    return out


def _from_s3(bucket: str, prefix: str) -> dict[str, Scenario]:
    import boto3  # imported lazily so the domain runs without AWS

    s3 = boto3.client("s3")
    out: dict[str, Scenario] = {}
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
        for obj in page.get("Contents", []):
            if not obj["Key"].endswith(".json"):
                continue
            body = s3.get_object(Bucket=bucket, Key=obj["Key"])["Body"].read()
            sc = Scenario.model_validate(json.loads(body))
            RoadNetwork(sc)  # validate geometry before serving it
            out[sc.id] = sc
    return out


@lru_cache(maxsize=1)
def load_all() -> dict[str, Scenario]:
    """Bundled scenarios, overlaid by any valid scenarios in ``SCENARIO_BUCKET``.

    A broken or unreachable bucket never takes the app down: bundled scenarios
    keep working and the failure is logged.
    """
    scenarios = _bundled()
    bucket = os.environ.get("SCENARIO_BUCKET")
    if bucket:
        try:
            scenarios.update(_from_s3(bucket, os.environ.get("SCENARIO_PREFIX", "scenarios/")))
        except Exception:  # noqa: BLE001
            log.exception("could not load scenarios from s3://%s; using bundled scenarios", bucket)
    return scenarios


def get(scenario_id: str) -> Scenario:
    try:
        return load_all()[scenario_id]
    except KeyError as exc:
        raise ScenarioNotFound(scenario_id) from exc
