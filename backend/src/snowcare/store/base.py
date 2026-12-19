"""Session persistence interface."""

from __future__ import annotations

import threading
from abc import ABC, abstractmethod

from snowcare.domain.observations import StoredObservation
from snowcare.domain.session import ConflictError, HistoryEvent, NotFoundError, Session

MAX_OBSERVATIONS = 2000  # per session; listing is bounded

# put_observation outcomes
CREATED, DUPLICATE, ID_CONFLICT = "created", "duplicate", "id_conflict"


class SessionStore(ABC):
    @abstractmethod
    def create(self, session: Session) -> None: ...

    @abstractmethod
    def get(self, session_id: str) -> Session: ...

    @abstractmethod
    def save(self, session: Session, expected_version: int, new_events: list[HistoryEvent]) -> None:
        """Persist ``session`` only if the stored version is still ``expected_version``."""

    @abstractmethod
    def put_comparison(self, key: str, comparison_json: str) -> None: ...

    @abstractmethod
    def get_comparison(self, key: str) -> str | None: ...

    @abstractmethod
    def put_observation(self, obs: StoredObservation) -> str:
        """Append an observation once. Returns CREATED, DUPLICATE (same id, same payload) or ID_CONFLICT."""

    @abstractmethod
    def list_observations(self, session_id: str, limit: int = MAX_OBSERVATIONS) -> list[StoredObservation]:
        """Observations for a session, oldest first, at most ``limit``."""


class MemoryStore(SessionStore):
    """Process-local store for development and tests."""

    def __init__(self) -> None:
        self._sessions: dict[str, str] = {}
        self._versions: dict[str, int] = {}
        self._comparisons: dict[str, str] = {}
        self._observations: dict[str, dict[str, StoredObservation]] = {}
        self._lock = threading.Lock()

    def create(self, session: Session) -> None:
        with self._lock:
            if session.id in self._sessions:
                raise ConflictError(f"session {session.id} already exists")
            self._sessions[session.id] = session.model_dump_json()
            self._versions[session.id] = session.version

    def get(self, session_id: str) -> Session:
        with self._lock:
            raw = self._sessions.get(session_id)
        if raw is None:
            raise NotFoundError(f"unknown session {session_id}")
        return Session.model_validate_json(raw)

    def save(self, session: Session, expected_version: int, new_events: list[HistoryEvent]) -> None:
        with self._lock:
            if self._versions.get(session.id) != expected_version:
                raise ConflictError("session was changed by another request", current_version=self._versions.get(session.id))
            self._sessions[session.id] = session.model_dump_json()
            self._versions[session.id] = session.version

    def put_comparison(self, key: str, comparison_json: str) -> None:
        with self._lock:
            self._comparisons[key] = comparison_json

    def get_comparison(self, key: str) -> str | None:
        with self._lock:
            return self._comparisons.get(key)

    def put_observation(self, obs: StoredObservation) -> str:
        with self._lock:
            bucket = self._observations.setdefault(obs.session_id, {})
            existing = bucket.get(obs.id)
            if existing is not None:
                return DUPLICATE if existing.submitted().payload_hash() == obs.submitted().payload_hash() else ID_CONFLICT
            if len(bucket) >= MAX_OBSERVATIONS:
                raise ConflictError("observation limit reached for this session")
            bucket[obs.id] = obs
            return CREATED

    def list_observations(self, session_id: str, limit: int = MAX_OBSERVATIONS) -> list[StoredObservation]:
        with self._lock:
            items = list(self._observations.get(session_id, {}).values())
        items.sort(key=lambda o: (o.received_at, o.id))
        return items[:limit]
