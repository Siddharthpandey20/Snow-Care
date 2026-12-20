"""Optional sign-in: who the caller is and what their role allows.

SnowCare never verifies a token itself. With ``AUTH_MODE=cognito`` the stack puts an API Gateway JWT authorizer
in front of ``/api/*``. API Gateway checks the token's signature, issuer, expiry and client before invoking the
Lambda, and passes the verified claims in the event (``requestContext.authorizer.jwt.claims``). This module reads
only those claims. Request headers are never trusted for identity, so running the app without API Gateway (for
example ``uvicorn`` locally) yields no identity at all, and with ``AUTH_MODE=cognito`` every protected request is
refused.

Roles come from the Cognito groups ``operator`` and ``field``:

* ``field`` may read the situation and submit road observations;
* ``operator`` may do everything, including approving, overriding, rejecting and completing clearance actions.

With ``AUTH_MODE`` unset or ``none`` (the public demo) nothing is enforced and decisions are recorded as
unauthenticated, which the audit trail says explicitly.
"""

from __future__ import annotations

import os
import re
from dataclasses import dataclass, field

ROLES = ("operator", "field")
OBSERVATION_PATH = re.compile(r"^/api/sessions/[^/]+/observations$")
# Field-link routes: authorised by an operation-scoped field key checked in the handler (snowcare.domain.sharing),
# not by sign-in, so a crew member without an account can report roads for that one operation.
FIELD_LINK_PATH = re.compile(r"^/api/field/[^/]+(/observations)?$")
READ_METHODS = {"GET", "HEAD"}


@dataclass(frozen=True)
class Principal:
    subject: str | None
    roles: frozenset[str] = field(default_factory=frozenset)
    verified: bool = False

    def as_dict(self) -> dict:
        return {"subject": self.subject, "roles": sorted(self.roles), "verified": self.verified}


ANONYMOUS = Principal(None)


def auth_mode() -> str:
    return "cognito" if os.environ.get("AUTH_MODE", "none").strip().lower() == "cognito" else "none"


def auth_config() -> dict:
    """Public sign-in settings a browser needs (none of them are secrets)."""
    if auth_mode() != "cognito":
        return {"mode": "none"}
    return {
        "mode": "cognito",
        "region": os.environ.get("COGNITO_REGION", ""),
        "client_id": os.environ.get("COGNITO_CLIENT_ID", ""),
        "roles": list(ROLES),
    }


def _claims(scope: dict) -> dict:
    event = scope.get("aws.event") or {}
    claims = (((event.get("requestContext") or {}).get("authorizer") or {}).get("jwt") or {}).get("claims")
    return claims if isinstance(claims, dict) else {}


def parse_groups(value: object) -> frozenset[str]:
    """``cognito:groups`` as API Gateway hands it over: a list, or a string such as ``"[operator field]"``."""
    if isinstance(value, (list, tuple)):
        items = [str(v) for v in value]
    elif isinstance(value, str):
        items = re.split(r"[\s,]+", value.strip().strip("[]"))
    else:
        items = []
    return frozenset(i.strip().strip('"') for i in items if i.strip().strip('"') in ROLES)


def principal_from_scope(scope: dict) -> Principal:
    """The caller, as far as a token API Gateway verified vouches for it."""
    claims = _claims(scope)
    subject = claims.get("cognito:username") or claims.get("username") or claims.get("sub")
    if not isinstance(subject, str) or not subject.strip():
        return ANONYMOUS
    if auth_mode() == "cognito":
        # Defence in depth: the authorizer already checks these. Refuse ID tokens and tokens of another client.
        expected_client = os.environ.get("COGNITO_CLIENT_ID")
        if claims.get("token_use") not in (None, "access"):
            return ANONYMOUS
        if expected_client and claims.get("client_id") != expected_client:
            return ANONYMOUS
        pool = os.environ.get("COGNITO_USER_POOL_ID")
        region = os.environ.get("COGNITO_REGION")
        if pool and region and claims.get("iss") != f"https://cognito-idp.{region}.amazonaws.com/{pool}":
            return ANONYMOUS
    return Principal(subject.strip()[:128], parse_groups(claims.get("cognito:groups")), True)


def allowed_roles(method: str, path: str) -> frozenset[str] | None:
    """Roles that may make this request; ``None`` means public."""
    method = method.upper()
    if method == "OPTIONS" or path == "/health" or not path.startswith("/api/"):
        return None
    if FIELD_LINK_PATH.match(path):
        return None
    if path == "/api/me":
        return frozenset()  # any verified caller, whatever their role
    if method in READ_METHODS or (method == "POST" and OBSERVATION_PATH.match(path)):
        return frozenset(ROLES)
    return frozenset({"operator"})


def authorize(method: str, path: str, principal: Principal) -> tuple[int, str, str] | None:
    """``None`` if the request may proceed, else ``(status, code, message)``. Only enforced in cognito mode."""
    if auth_mode() != "cognito":
        return None
    needed = allowed_roles(method, path)
    if needed is None:
        return None
    if not principal.verified:
        return 401, "auth_required", "Sign in to use SnowCare."
    if needed and not (principal.roles & needed):
        have = ", ".join(sorted(principal.roles)) or "no SnowCare role"
        if needed == {"operator"}:
            return 403, "forbidden_role", (
                f"Your account has {have}. Only operators can change the operation; field staff can read it and "
                "submit road observations. Ask an operator for this operation's link."
            )
        return 403, "forbidden_role", f"Your account has {have}. Ask an administrator to add you to a SnowCare group."
    return None
