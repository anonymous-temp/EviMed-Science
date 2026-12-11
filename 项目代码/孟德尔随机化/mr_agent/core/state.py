# [IN] SessionState
# [OUT] Persisted/loaded state
# [POS] mr_agent/core/state.py - Session state persistence
"""Session state management - the single source of truth."""

from __future__ import annotations

import uuid
from pathlib import Path

from mr_agent.models import SessionState

STATE_DIR = Path("mr_sessions")


def create_session() -> SessionState:
    """Create a new session with unique ID."""
    session_id = str(uuid.uuid4())[:8]
    state = SessionState(session_id=session_id)
    return state


def save_session(state: SessionState) -> Path:
    """Session persistence disabled — analysis runs in-memory only."""
    return STATE_DIR / f"{state.session_id}.json"
