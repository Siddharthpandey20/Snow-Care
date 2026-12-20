"""Field links: operation-scoped, expiring, revocable access for field crews.

An operator creates a link for one operation. The link carries a token ``<link id>.<secret>``: 8 hex characters
that name the link and 32 random bytes. Only a SHA-256 hash of the secret is stored, inside the operation, so a
copy of the database does not give anyone a working link. A token is checked against the operation named in the
request only, so a link for one operation never opens another.

A link grants exactly two things for its operation: reading the road picture (no medical requirements, patient
access, decisions or audit history) and submitting road observations. It expires (1 to 72 hours, default 12) and
an operator can revoke it at any time. Neither can be undone: the operator creates a new link instead.

The token travels in the URL fragment (``#/field?op=…&k=…``), which browsers never send to a server, and in a
request header, never in a query string, so it does not appear in CloudFront or API Gateway access logs.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta
from typing import Annotated

from pydantic import BaseModel, Field

TOKEN_PATTERN = re.compile(r"^([0-9a-f]{8})\.([A-Za-z0-9_-]{43})$")
LABEL_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$"  # crew codes such as "Crew 7" or "PWD-Kralpora"
MIN_HOURS, MAX_HOURS, DEFAULT_HOURS = 1, 72, 12
MAX_ACTIVE = 20
MAX_SEGMENTS = 20  # roads assigned to one link
HEADER = "x-snowcare-field-key"


class FieldLink(BaseModel):
    id: str
    label: str
    secret_sha256: str
    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None = None
    created_by: str | None = None
    created_by_verified: bool = False
    #: Roads the control room asked this crew to check, shown first on the phone. Advisory only: a crew can
    #: still report any road of the operation.
    segments: list[str] = Field(default_factory=list)

    def active(self, now: datetime) -> bool:
        return self.revoked_at is None and now < self.expires_at

    def public(self, now: datetime, reports: int = 0) -> dict:
        """What the console shows: never the hash."""
        state = "revoked" if self.revoked_at else ("expired" if now >= self.expires_at else "active")
        return {
            "id": self.id, "label": self.label, "created_at": self.created_at.isoformat(timespec="seconds"),
            "expires_at": self.expires_at.isoformat(timespec="seconds"),
            "revoked_at": self.revoked_at.isoformat(timespec="seconds") if self.revoked_at else None,
            "state": state, "reports": reports, "created_by": self.created_by,
            "created_by_verified": self.created_by_verified, "segments": list(self.segments),
        }


class LinkRequest(BaseModel):
    label: str = Field(default="Field crew", pattern=LABEL_PATTERN)
    hours: int = Field(default=DEFAULT_HOURS, ge=MIN_HOURS, le=MAX_HOURS)
    segments: list[Annotated[str, Field(min_length=1, max_length=40)]] = Field(default_factory=list, max_length=MAX_SEGMENTS)


class LinkRefused(Exception):
    """Why a field key was not accepted. Always HTTP 401 so a caller cannot probe which operations exist."""

    status = 401

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _hash(secret: str) -> str:
    return hashlib.sha256(secret.encode("ascii")).hexdigest()


def new_link(label: str, hours: int, now: datetime, existing: list[FieldLink],
             actor: str | None = None, verified: bool = False, segments: list[str] | None = None) -> tuple[FieldLink, str]:
    """A new link and its token. The token is returned once and never stored."""
    taken = {link.id for link in existing}
    link_id = secrets.token_hex(4)
    while link_id in taken:  # pragma: no cover - 1 in 4 billion
        link_id = secrets.token_hex(4)
    secret = secrets.token_urlsafe(32)
    link = FieldLink(id=link_id, label=label.strip(), secret_sha256=_hash(secret), created_at=now,
                     expires_at=now + timedelta(hours=hours), created_by=actor, created_by_verified=verified,
                     segments=list(dict.fromkeys(segments or [])))
    return link, f"{link_id}.{secret}"


def verify(links: list[FieldLink], token: str | None, now: datetime) -> FieldLink:
    """The link this token opens, or :class:`LinkRefused`."""
    if not token:
        raise LinkRefused("field_link_required", "Open this operation from the link or QR code the control room shared.")
    m = TOKEN_PATTERN.match(token.strip())
    if not m:
        raise LinkRefused("field_link_invalid", "This field link is not valid. Ask the control room for a new one.")
    link_id, secret = m.groups()
    link = next((x for x in links if x.id == link_id), None)
    # Compare even when the id is unknown, so timing does not reveal which link ids exist.
    expected = link.secret_sha256 if link else _hash("0" * 43)
    if not hmac.compare_digest(expected, _hash(secret)) or link is None:
        raise LinkRefused("field_link_invalid", "This field link is not valid. Ask the control room for a new one.")
    if link.revoked_at is not None:
        raise LinkRefused("field_link_revoked", "The control room withdrew this field link. Ask them for a new one.")
    if now >= link.expires_at:
        raise LinkRefused("field_link_expired", "This field link has expired. Ask the control room for a new one.")
    return link
