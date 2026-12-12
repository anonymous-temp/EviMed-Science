"""Verification of the control plane's service access tokens.

A token is a compact JWS signed with Ed25519 (``alg: EdDSA``) by the control
plane (``OpenScience/apps/server/src/serviceAccess.mjs``). Its public key comes
either from a PEM file or from the control plane's key set
(``GET /api/service-auth/keys``), fetched on first use and again, at most once a
minute, when a token names a key id this process has not seen (a rotated key).
"""

from __future__ import annotations

import base64
import json
import re
import threading
import time
import urllib.request
from dataclasses import dataclass, field
from typing import Callable, Iterable, Mapping

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat, load_pem_public_key

ISSUER = "evimed-control-plane"
AUDIENCE = "evimed-services"
SKEW_SECONDS = 60
MAX_TOKEN_LENGTH = 8192
KEY_REFRESH_INTERVAL_SECONDS = 60


class TokenError(Exception):
    """A token that cannot be accepted. ``reason`` is for logs, never for clients."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def _b64decode(value: str) -> bytes:
    if not value or any(ch not in "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_" for ch in value):
        raise TokenError("malformed")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def key_id(public_key: Ed25519PublicKey) -> str:
    """The id the control plane gives a key: base64url SHA-256 of its JWK ``x``, 16 characters."""
    import hashlib

    raw = public_key.public_bytes(Encoding.Raw, PublicFormat.Raw)
    x = base64.urlsafe_b64encode(raw).rstrip(b"=")
    return base64.urlsafe_b64encode(hashlib.sha256(x).digest()).rstrip(b"=").decode("ascii")[:16]


def public_key_from_jwk(jwk: Mapping[str, object]) -> Ed25519PublicKey:
    if jwk.get("kty") != "OKP" or jwk.get("crv") != "Ed25519" or not isinstance(jwk.get("x"), str):
        raise TokenError("unsupported_key")
    return Ed25519PublicKey.from_public_bytes(_b64decode(str(jwk["x"])))


def load_public_key_pem(pem: bytes | str) -> Ed25519PublicKey:
    key = load_pem_public_key(pem.encode("ascii") if isinstance(pem, str) else pem)
    if not isinstance(key, Ed25519PublicKey):
        raise TokenError("unsupported_key")
    return key


@dataclass
class KeyRing:
    """The keys tokens may be signed with, by key id."""

    keys: dict[str, Ed25519PublicKey] = field(default_factory=dict)
    jwks_url: str | None = None
    fetch: Callable[[str], Mapping[str, object]] | None = None
    clock: Callable[[], float] = time.monotonic
    _last_fetch: float = field(default=-1e9, repr=False)
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)

    @classmethod
    def from_pem(cls, pem: bytes | str) -> "KeyRing":
        key = load_public_key_pem(pem)
        return cls(keys={key_id(key): key})

    @classmethod
    def from_jwks_url(cls, url: str, *, timeout: float = 5.0) -> "KeyRing":
        def fetch(target: str) -> Mapping[str, object]:
            request = urllib.request.Request(target, headers={"Accept": "application/json"})
            with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - operator-configured URL
                return json.loads(response.read(65536).decode("utf-8"))

        return cls(jwks_url=url, fetch=fetch)

    def add_jwks(self, document: Mapping[str, object]) -> None:
        keys = document.get("keys")
        if not isinstance(keys, list):
            raise TokenError("bad_key_set")
        for jwk in keys:
            if isinstance(jwk, dict) and isinstance(jwk.get("kid"), str):
                self.keys[jwk["kid"]] = public_key_from_jwk(jwk)

    def get(self, kid: str) -> Ed25519PublicKey | None:
        key = self.keys.get(kid)
        if key is not None or not (self.jwks_url and self.fetch):
            return key
        with self._lock:
            if kid in self.keys:
                return self.keys[kid]
            now = self.clock()
            if now - self._last_fetch < KEY_REFRESH_INTERVAL_SECONDS:
                return None
            self._last_fetch = now
            try:
                self.add_jwks(self.fetch(self.jwks_url))
            except Exception:  # an unreachable key set is an unknown key, not a crash
                return None
            return self.keys.get(kid)


@dataclass(frozen=True)
class Claims:
    subject: str
    token_id: str
    roles: tuple[str, ...]
    scope: frozenset[str]
    issued_at: int
    expires_at: int
    raw: Mapping[str, object]
    evimed_user_id: str | None = None


def verify(token: object, keys: KeyRing, *, now: float | None = None) -> Claims:
    """Check signature, issuer, audience and time; return the claims or raise TokenError."""
    if not isinstance(token, str) or not token or len(token) > MAX_TOKEN_LENGTH:
        raise TokenError("malformed")
    parts = token.split(".")
    if len(parts) != 3:
        raise TokenError("malformed")
    try:
        header = json.loads(_b64decode(parts[0]))
        payload = json.loads(_b64decode(parts[1]))
        signature = _b64decode(parts[2])
    except (ValueError, TokenError):
        raise TokenError("malformed") from None
    if not isinstance(header, dict) or header.get("alg") != "EdDSA" or header.get("typ") != "JWT" or not isinstance(header.get("kid"), str):
        raise TokenError("header")
    key = keys.get(header["kid"])
    if key is None:
        raise TokenError("unknown_key")
    try:
        key.verify(signature, f"{parts[0]}.{parts[1]}".encode("ascii"))
    except InvalidSignature:
        raise TokenError("signature") from None
    if not isinstance(payload, dict):
        raise TokenError("claims")
    seconds = int(time.time() if now is None else now)
    if payload.get("iss") != ISSUER or payload.get("aud") != AUDIENCE:
        raise TokenError("audience")
    exp, iat, nbf = payload.get("exp"), payload.get("iat"), payload.get("nbf", payload.get("iat"))
    if not isinstance(exp, int) or exp <= seconds:
        raise TokenError("expired")
    if not isinstance(iat, int) or iat > seconds + SKEW_SECONDS:
        raise TokenError("issued_in_future")
    if not isinstance(nbf, int) or nbf > seconds + SKEW_SECONDS:
        raise TokenError("not_yet_valid")
    sub, jti, scope = payload.get("sub"), payload.get("jti"), payload.get("scope")
    if not isinstance(sub, str) or not sub or not isinstance(jti, str) or not isinstance(scope, str):
        raise TokenError("claims")
    roles = payload.get("roles", [])
    evimed_user_id = payload.get("evimed_user_id")
    if "evimed_user_id" in payload and (
        not isinstance(evimed_user_id, str)
        or not re.fullmatch(r"[1-9][0-9]{0,18}", evimed_user_id)
        or int(evimed_user_id) > 9223372036854775807
    ):
        raise TokenError("claims")
    return Claims(
        subject=sub,
        token_id=jti,
        roles=tuple(role for role in roles if isinstance(role, str)) if isinstance(roles, list) else (),
        scope=frozenset(item for item in scope.split(" ") if item),
        issued_at=iat,
        expires_at=exp,
        raw=payload,
        evimed_user_id=evimed_user_id,
    )


def scope_from(values: Iterable[str]) -> frozenset[str]:
    return frozenset(value for value in values if isinstance(value, str) and value)
