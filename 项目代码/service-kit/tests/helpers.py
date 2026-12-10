"""Shared test helpers: the kit's own TestIssuer, under the name the tests use."""

from __future__ import annotations

from evimed_service_kit.testing import TestIssuer, _b64 as b64

__all__ = ["Issuer", "b64"]


class Issuer(TestIssuer):
    def mint(self, sub: str = "alice", scope: str = "peer-review.submit peer-review.read", **kwargs):  # type: ignore[override]
        return super().mint(sub, scope, **kwargs)
