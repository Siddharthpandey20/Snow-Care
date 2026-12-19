"""Amazon DynamoDB session store.

Single-table layout (partition key ``pk``, sort key ``sk``):

    pk = SESSION#<id>   sk = STATE           full session JSON (gzip) + version
    pk = SESSION#<id>   sk = EVENT#<seq>     immutable audit event (approve/override/reject/complete)
    pk = SESSION#<id>   sk = COMPARISON      last baseline-vs-SnowCare comparison (gzip)
    pk = SCENARIO#<id>  sk = COMPARISON      comparison for an unedited base scenario
    pk = SESSION#<id>   sk = OBS#<uuid>      append-only field observation (idempotent by uuid)

State updates and their audit events are written in one transaction guarded
by ``version = :expected``, so duplicate approvals or completions from
concurrent requests are rejected rather than applied twice. Items expire via
the ``expires_at`` TTL attribute so the public demo does not accumulate data.
"""

from __future__ import annotations

import gzip
import time

from snowcare.domain.observations import StoredObservation
from snowcare.domain.session import ConflictError, HistoryEvent, NotFoundError, Session
from snowcare.store.base import CREATED, DUPLICATE, ID_CONFLICT, MAX_OBSERVATIONS, SessionStore

TTL_SECONDS = 7 * 24 * 3600


def _pack(text: str) -> bytes:
    return gzip.compress(text.encode("utf-8"), compresslevel=6)


def _unpack(blob) -> str:
    raw = blob.value if hasattr(blob, "value") else blob
    return gzip.decompress(bytes(raw)).decode("utf-8")


class DynamoStore(SessionStore):
    def __init__(self, table_name: str, client=None):
        import boto3

        self.table = table_name
        self.client = client or boto3.client("dynamodb")

    def _ttl(self) -> dict:
        return {"N": str(int(time.time()) + TTL_SECONDS)}

    def _state_item(self, session: Session) -> dict:
        return {
            "pk": {"S": f"SESSION#{session.id}"},
            "sk": {"S": "STATE"},
            "version": {"N": str(session.version)},
            "scenario_id": {"S": session.scenario_id},
            "data": {"B": _pack(session.model_dump_json())},
            "expires_at": self._ttl(),
        }

    def _event_item(self, session_id: str, ev: HistoryEvent) -> dict:
        item = {
            "pk": {"S": f"SESSION#{session_id}"},
            "sk": {"S": f"EVENT#{ev.seq:06d}"},
            "type": {"S": ev.type},
            "at": {"S": ev.at},
            "sim_time_min": {"N": str(ev.sim_time_min)},
            "expires_at": self._ttl(),
        }
        for key in ("machine_id", "segment_id", "action_id", "reason", "detail"):
            val = getattr(ev, key)
            if val:
                item[key] = {"S": val[:2000]}
        return item

    def create(self, session: Session) -> None:
        from botocore.exceptions import ClientError

        items = [{"Put": {"TableName": self.table, "Item": self._state_item(session),
                          "ConditionExpression": "attribute_not_exists(pk)"}}]
        items += [{"Put": {"TableName": self.table, "Item": self._event_item(session.id, e)}} for e in session.history]
        try:
            self.client.transact_write_items(TransactItems=items)
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "TransactionCanceledException":
                raise ConflictError(f"session {session.id} already exists") from exc
            raise

    def get(self, session_id: str) -> Session:
        resp = self.client.get_item(
            TableName=self.table,
            Key={"pk": {"S": f"SESSION#{session_id}"}, "sk": {"S": "STATE"}},
            ConsistentRead=True,
        )
        item = resp.get("Item")
        if not item:
            raise NotFoundError(f"unknown session {session_id}")
        return Session.model_validate_json(_unpack(item["data"]["B"]))

    def save(self, session: Session, expected_version: int, new_events: list[HistoryEvent]) -> None:
        from botocore.exceptions import ClientError

        items = [
            {
                "Put": {
                    "TableName": self.table,
                    "Item": self._state_item(session),
                    "ConditionExpression": "#v = :v",
                    "ExpressionAttributeNames": {"#v": "version"},
                    "ExpressionAttributeValues": {":v": {"N": str(expected_version)}},
                }
            }
        ]
        items += [
            {"Put": {"TableName": self.table, "Item": self._event_item(session.id, e),
                     "ConditionExpression": "attribute_not_exists(pk)"}}
            for e in new_events
        ]
        try:
            self.client.transact_write_items(TransactItems=items)
        except ClientError as exc:
            if exc.response["Error"]["Code"] == "TransactionCanceledException":
                raise ConflictError("session was changed by another request; refresh and retry") from exc
            raise

    def _comparison_key(self, key: str) -> dict:
        pk = key if "#" in key else f"SESSION#{key}"
        return {"pk": {"S": pk}, "sk": {"S": "COMPARISON"}}

    def put_comparison(self, key: str, comparison_json: str) -> None:
        item = {**self._comparison_key(key), "data": {"B": _pack(comparison_json)}, "expires_at": self._ttl()}
        self.client.put_item(TableName=self.table, Item=item)

    def get_comparison(self, key: str) -> str | None:
        resp = self.client.get_item(TableName=self.table, Key=self._comparison_key(key))
        item = resp.get("Item")
        return _unpack(item["data"]["B"]) if item else None

    # ------------------------------------------------------------ observations (append-only)
    def put_observation(self, obs: StoredObservation) -> str:
        from botocore.exceptions import ClientError

        digest = obs.submitted().payload_hash()
        key = {"pk": {"S": f"SESSION#{obs.session_id}"}, "sk": {"S": f"OBS#{obs.id}"}}
        item = {
            **key,
            "segment_id": {"S": obs.segment_id},
            "payload_hash": {"S": digest},
            "received_at": {"S": obs.received_at.isoformat()},
            "data": {"S": obs.model_dump_json()},
            "expires_at": self._ttl(),
        }
        try:
            self.client.put_item(TableName=self.table, Item=item, ConditionExpression="attribute_not_exists(sk)")
            return CREATED
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
        existing = self.client.get_item(TableName=self.table, Key=key, ConsistentRead=True).get("Item")
        return DUPLICATE if existing and existing["payload_hash"]["S"] == digest else ID_CONFLICT

    def list_observations(self, session_id: str, limit: int = MAX_OBSERVATIONS) -> list[StoredObservation]:
        out: list[StoredObservation] = []
        kwargs = {
            "TableName": self.table,
            "KeyConditionExpression": "pk = :pk AND begins_with(sk, :obs)",
            "ExpressionAttributeValues": {":pk": {"S": f"SESSION#{session_id}"}, ":obs": {"S": "OBS#"}},
            "ProjectionExpression": "#d",
            "ExpressionAttributeNames": {"#d": "data"},
            "ConsistentRead": True,
            "Limit": min(limit, 500),
        }
        while len(out) < limit:
            resp = self.client.query(**kwargs)
            out.extend(StoredObservation.model_validate_json(i["data"]["S"]) for i in resp.get("Items", []))
            if "LastEvaluatedKey" not in resp:
                break
            kwargs["ExclusiveStartKey"] = resp["LastEvaluatedKey"]
        out.sort(key=lambda o: (o.received_at, o.id))
        return out[:limit]
