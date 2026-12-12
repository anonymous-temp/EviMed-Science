"""Who is calling, and may they: the one check every service runs.

``ServiceAuth.authenticate`` turns a bearer token into a ``Principal``: the
signature and claims are checked locally, then, when an introspection URL is
configured, the control plane confirms the login that minted the token still
exists and returns the user's current permissions (cached briefly). Then
``authorize`` checks a permission and ``ensure_owner`` checks that a job belongs
to the caller (or that the caller may act on anyone's). Each refusal is an
``AccessError`` carrying the HTTP status to answer with, and is recorded in the
audit trail.
"""

from __future__ import annotations

import json
import logging
import os
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Mapping

from .audit import AuditTrail
from .tokens import KeyRing, TokenError, verify

log = logging.getLogger("evimed_service_kit.access")

SERVICE_IDS = frozenset({
    "peer-review", "bibliometric", "mendelian-randomization", "topic-selection", "drug-safety", "meta-analysis",
})


class AccessError(Exception):
    """A refusal, with the status and code to answer with. ``message`` is safe to show a client."""

    def __init__(self, status: int, code: str, message: str, *, reason: str | None = None, headers: Mapping[str, str] | None = None):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message
        self.reason = reason or code
        self.headers = dict(headers or {})


def _unauthorized(reason: str) -> AccessError:
    return AccessError(401, "unauthorized", "A valid access token is required.", reason=reason,
                       headers={"WWW-Authenticate": 'Bearer realm="evimed"'})


@dataclass(frozen=True)
class Principal:
    """The signed-in user a request acts for."""

    user_id: str
    roles: tuple[str, ...]
    scope: frozenset[str]
    token_id: str
    expires_at: int
    token: str = field(repr=False)
    evimed_user_id: str | None = None

    def has(self, permission: str) -> bool:
        return "*" in self.scope or permission in self.scope


@dataclass(frozen=True)
class Settings:
    service_id: str
    mode: str = "enforce"
    public_key_file: str | None = None
    jwks_url: str | None = None
    introspect_url: str | None = None
    introspect_cache_seconds: float = 30.0
    secret: str | None = None
    audit_url: str | None = None
    spool_dir: str | None = None
    trusted_proxy_hops: int = 0

    @classmethod
    def from_env(cls, service_id: str | None = None, environ: Mapping[str, str] | None = None) -> "Settings":
        env = os.environ if environ is None else environ
        sid = (service_id or env.get("EVIMED_SERVICE_ID", "")).strip()
        secret = None
        secret_file = env.get("EVIMED_SERVICE_SECRET_FILE", "").strip()
        if secret_file:
            secret = _read_private(secret_file)
        elif env.get("EVIMED_SERVICE_SECRET"):
            secret = env["EVIMED_SERVICE_SECRET"].strip()
        try:
            hops = max(0, min(8, int(env.get("EVIMED_TRUSTED_PROXY_HOPS", "0"))))
        except ValueError:
            hops = 0
        try:
            cache = max(0.0, min(300.0, float(env.get("EVIMED_AUTH_INTROSPECT_CACHE_SECONDS", "30"))))
        except ValueError:
            cache = 30.0
        return cls(
            service_id=sid,
            mode=env.get("EVIMED_AUTH_MODE", "enforce").strip().lower() or "enforce",
            public_key_file=env.get("EVIMED_AUTH_PUBLIC_KEY_FILE", "").strip() or None,
            jwks_url=env.get("EVIMED_AUTH_JWKS_URL", "").strip() or None,
            introspect_url=env.get("EVIMED_AUTH_INTROSPECT_URL", "").strip() or None,
            introspect_cache_seconds=cache,
            secret=secret,
            audit_url=env.get("EVIMED_AUDIT_URL", "").strip() or None,
            spool_dir=env.get("EVIMED_AUDIT_SPOOL_DIR", "").strip() or None,
            trusted_proxy_hops=hops,
        )


def _read_private(path: str) -> str:
    target = Path(path)
    info = target.lstat()
    if target.is_symlink() or not target.is_file():
        raise ValueError(f"{path} must be a regular file")
    if os.name != "nt" and info.st_mode & 0o077:
        raise ValueError(f"{path} must be readable by its owner only (chmod 600)")
    return target.read_text(encoding="utf-8").strip()


class ServiceAuth:
    """Authentication, permission and ownership checks, and the audit trail, for one service."""

    def __init__(
        self,
        settings: Settings,
        *,
        keys: KeyRing | None = None,
        audit: AuditTrail | None = None,
        introspect: Callable[[str], Mapping[str, Any]] | None = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        if settings.service_id not in SERVICE_IDS:
            raise ValueError(f"EVIMED_SERVICE_ID must be one of {sorted(SERVICE_IDS)}")
        if settings.mode not in {"enforce", "disabled"}:
            raise ValueError("EVIMED_AUTH_MODE must be enforce or disabled")
        self.settings = settings
        self.service_id = settings.service_id
        self.clock = clock
        self.problem: str | None = None
        if keys is None and settings.mode == "enforce":
            try:
                if settings.public_key_file:
                    keys = KeyRing.from_pem(Path(settings.public_key_file).read_bytes())
                elif settings.jwks_url:
                    keys = KeyRing.from_jwks_url(settings.jwks_url)
            except (OSError, ValueError, TokenError) as error:
                self.problem = f"public key unavailable: {type(error).__name__}"
            if keys is None and self.problem is None:
                self.problem = "no public key configured (EVIMED_AUTH_PUBLIC_KEY_FILE or EVIMED_AUTH_JWKS_URL)"
        self.keys = keys
        if introspect is None and settings.introspect_url:
            if not settings.secret:
                self.problem = self.problem or "EVIMED_AUTH_INTROSPECT_URL needs EVIMED_SERVICE_SECRET_FILE"
            else:
                introspect = _http_introspect(settings.introspect_url, settings.service_id, settings.secret)
        self._introspect = introspect
        self._cache: dict[str, tuple[float, Mapping[str, Any]]] = {}
        self._cache_lock = threading.Lock()
        if audit is None:
            spool = settings.spool_dir or os.path.join("/tmp", "evimed-audit", settings.service_id)
            audit = AuditTrail(settings.service_id, spool_dir=spool, url=settings.audit_url,
                               secret=settings.secret if settings.audit_url else None)
        self.audit = audit
        if settings.mode == "disabled":
            log.warning("EVIMED_AUTH_MODE=disabled: %s accepts every request as a development user. Never use this in a deployment.",
                        settings.service_id)
        elif self.problem:
            log.error("service access for %s is not usable: %s; every request will be refused", settings.service_id, self.problem)

    @classmethod
    def from_env(cls, service_id: str | None = None) -> "ServiceAuth":
        return cls(Settings.from_env(service_id))

    @property
    def disabled(self) -> bool:
        return self.settings.mode == "disabled"

    def authenticate(self, token: str | None) -> Principal:
        """The principal a bearer token stands for, or an AccessError (401/503)."""
        if self.disabled:
            return Principal(user_id="dev-user", roles=("developer",), scope=frozenset({"*"}), token_id="dev", expires_at=2**31, token=token or "")
        if self.problem or self.keys is None:
            raise AccessError(503, "auth_unavailable", "Authentication is not configured for this service.", reason=self.problem)
        if not token:
            raise _unauthorized("missing")
        try:
            claims = verify(token, self.keys, now=self.clock())
        except TokenError as error:
            raise _unauthorized(error.reason) from None
        scope, roles = claims.scope, claims.roles
        if self._introspect is not None:
            state = self._introspection(claims.token_id, token)
            if not state.get("active") or state.get("sub") != claims.subject:
                raise _unauthorized("revoked")
            scope = frozenset(item for item in state.get("scope", []) if isinstance(item, str)) & claims.scope
            roles = tuple(item for item in state.get("roles", []) if isinstance(item, str)) or roles
        return Principal(user_id=claims.subject, roles=roles, scope=scope, token_id=claims.token_id,
                         expires_at=claims.expires_at, token=token, evimed_user_id=claims.evimed_user_id)

    def _introspection(self, token_id: str, token: str) -> Mapping[str, Any]:
        now = time.monotonic()
        with self._cache_lock:
            cached = self._cache.get(token_id)
            if cached and cached[0] > now:
                return cached[1]
        introspect = self._introspect
        if introspect is None:
            raise AccessError(503, "auth_unavailable", "Authentication is not configured for this service.")
        try:
            state = introspect(token)
        except Exception as error:
            raise AccessError(503, "auth_unavailable", "The sign-in service could not be reached; try again shortly.",
                              reason=f"introspection failed: {type(error).__name__}") from None
        with self._cache_lock:
            if len(self._cache) > 10_000:
                self._cache = {key: value for key, value in self._cache.items() if value[0] > now}
            self._cache[token_id] = (now + self.settings.introspect_cache_seconds, state)
        return state

    def authorize(self, principal: Principal, permission: str) -> None:
        if principal.has(permission):
            return
        raise AccessError(403, "forbidden", "This account may not perform this operation.", reason=f"missing {permission}")

    def ensure_owner(self, principal: Principal, owner_id: str | None, *, any_permission: str) -> None:
        """The caller owns the resource, or may act on anyone's. Unowned or foreign looks like absent (404)."""
        if (owner_id is not None and owner_id == principal.user_id) or principal.has(any_permission):
            return
        raise AccessError(404, "not_found", "No such resource.", reason="not owner")

    def record(self, action: str, outcome: str, *, principal: Principal | None = None, **fields: Any) -> str | None:
        """Write one event to the trail. Never raises: a trail that cannot be written is logged."""
        try:
            if principal is not None:
                fields.setdefault("user_id", principal.user_id)
                fields.setdefault("token_id", principal.token_id)
            return self.audit.record(action, outcome, **fields)
        except Exception:
            log.exception("audit record failed for %s", action)
            return None


def _http_introspect(url: str, service_id: str, secret: str, timeout: float = 5.0) -> Callable[[str], Mapping[str, Any]]:
    def introspect(token: str) -> Mapping[str, Any]:
        request = urllib.request.Request(url, data=json.dumps({"token": token}).encode("utf-8"), method="POST", headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {secret}",
            "X-EviMed-Service": service_id,
        })
        with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310 - operator-configured URL
            payload = json.loads(response.read(65536).decode("utf-8"))
        data = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(data, dict):
            raise ValueError("introspection answer has no data")
        return data
    return introspect
