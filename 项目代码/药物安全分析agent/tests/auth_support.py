"""Real authentication for the API tests: a test signing key the app trusts, and tokens from it."""

from __future__ import annotations

import tempfile

from evimed_service_kit.testing import TestIssuer

ISSUER = TestIssuer()
FULL_SCOPE = "drug-safety.analyze drug-safety.read"


def make_auth():
    return ISSUER.service_auth("drug-safety", spool_dir=tempfile.mkdtemp(prefix="drug-safety-audit-"))


def headers(sub: str = "alice", scope: str = FULL_SCOPE) -> dict[str, str]:
    return ISSUER.headers(sub, scope)
