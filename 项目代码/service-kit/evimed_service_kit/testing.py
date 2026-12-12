"""Test support: mint tokens the way the control plane does, and build a ServiceAuth that trusts them.

For tests only. A service's test suite uses it to exercise real authentication
instead of switching it off::

    issuer = TestIssuer()
    auth = issuer.service_auth("drug-safety", spool_dir=tmp_path)
    client = TestClient(create_app(auth=auth), headers=issuer.headers(scope="drug-safety.analyze drug-safety.read"))
"""

from __future__ import annotations

import base64
import json
import os
import time
import uuid

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from .access import ServiceAuth, Settings
from .audit import AuditTrail
from .tokens import AUDIENCE, ISSUER, KeyRing, key_id


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


class TestIssuer:
    """A stand-in for the control plane's signing key."""

    __test__ = False  # not a pytest test class

    def __init__(self) -> None:
        self.private = Ed25519PrivateKey.generate()
        self.public = self.private.public_key()
        self.kid = key_id(self.public)

    def keyring(self) -> KeyRing:
        return KeyRing(keys={self.kid: self.public})

    def mint(self, sub: str = "alice", scope: str = "", *, ttl: int = 600, roles: list[str] | None = None,
             header: dict | None = None, **claims: object) -> str:
        now = int(time.time())
        payload = {"iss": ISSUER, "aud": AUDIENCE, "sub": sub, "sid": "test", "roles": roles or ["researcher"],
                   "scope": scope, "iat": now, "nbf": now, "exp": now + ttl, "jti": str(uuid.uuid4()), **claims}
        head = header or {"alg": "EdDSA", "typ": "JWT", "kid": self.kid}
        signing_input = f"{_b64(json.dumps(head).encode())}.{_b64(json.dumps(payload).encode())}"
        return f"{signing_input}.{_b64(self.private.sign(signing_input.encode('ascii')))}"

    def headers(self, sub: str = "alice", scope: str = "", **claims: object) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.mint(sub, scope, **claims)}"}

    def service_auth(self, service_id: str, *, spool_dir: str | os.PathLike[str]) -> ServiceAuth:
        return ServiceAuth(Settings(service_id=service_id), keys=self.keyring(),
                           audit=AuditTrail(service_id, spool_dir=spool_dir))
