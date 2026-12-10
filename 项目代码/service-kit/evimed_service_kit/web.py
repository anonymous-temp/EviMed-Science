"""Starlette / FastAPI integration of unified service access.

``install(app, auth)`` once per app: it keeps the ``ServiceAuth`` on the app,
gives every request an id (``X-Request-Id``), answers an ``AccessError`` with its
status and a safe message, and answers any other unhandled exception with a
generic 500 that names the request id instead of the exception text.

Routes then declare what they need::

    @app.post("/api/v1/review/submit")
    async def submit(request: Request, principal: Principal = Depends(require("peer-review.submit"))):
        ...
        audit(request, principal, "peer-review.job.submit", "success", resource_type="job", resource_id=job_id)

A WebSocket authenticates with its first message (``authenticate_websocket``).
"""

from __future__ import annotations

import json
import logging
import os
import re
import uuid
from typing import Any, Callable, Mapping

from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders
from starlette.requests import HTTPConnection, Request
from starlette.responses import JSONResponse
from starlette.websockets import WebSocket

from .access import AccessError, Principal, ServiceAuth

log = logging.getLogger("evimed_service_kit.web")

REQUEST_ID = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
BEARER = re.compile(r"^Bearer\s+(\S+)\s*$", re.IGNORECASE)
WS_CLOSE_UNAUTHORIZED = 4401
WS_CLOSE_FORBIDDEN = 4403
WS_CLOSE_UNAVAILABLE = 1013

ErrorBody = Callable[[int, str, str, str], Mapping[str, Any]]


def default_error_body(status: int, code: str, message: str, request_id: str) -> Mapping[str, Any]:
    return {"detail": message, "code": code, "requestId": request_id}


class RequestIdMiddleware:
    """Give every HTTP request and WebSocket an id, and echo it in ``X-Request-Id``."""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: dict, receive: Callable, send: Callable) -> None:
        if scope.get("type") not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        supplied = dict(scope.get("headers") or []).get(b"x-request-id", b"").decode("latin-1")
        request_id = supplied if REQUEST_ID.fullmatch(supplied) else f"req_{uuid.uuid4().hex}"
        scope.setdefault("state", {})["request_id"] = request_id

        async def send_with_id(message: dict) -> None:
            if message.get("type") == "http.response.start":
                MutableHeaders(scope=message).append("X-Request-Id", request_id)
            await send(message)

        await self.app(scope, receive, send_with_id)


def install(app: Any, auth: ServiceAuth, *, error_body: ErrorBody = default_error_body) -> ServiceAuth:
    """Attach ``auth`` to ``app`` with the request id and error handling described above."""
    app.state.evimed_auth = auth
    app.state.evimed_error_body = error_body
    app.add_middleware(RequestIdMiddleware)

    async def access_error(request: Request, error: Exception) -> JSONResponse:
        assert isinstance(error, AccessError)
        rid = request_id(request)
        return JSONResponse(dict(error_body(error.status, error.code, error.message, rid)), status_code=error.status, headers=error.headers)

    async def unhandled(request: Request, error: Exception) -> JSONResponse:
        rid = request_id(request)
        log.error("unhandled error in %s %s (request %s)", request.method, request.url.path, rid, exc_info=error)
        return JSONResponse(dict(error_body(500, "internal_error", "Internal server error.", rid)), status_code=500)

    app.add_exception_handler(AccessError, access_error)
    app.add_exception_handler(Exception, unhandled)
    return auth


def service_auth(conn: HTTPConnection) -> ServiceAuth:
    auth = getattr(conn.app.state, "evimed_auth", None)
    if auth is None:
        raise AccessError(503, "auth_unavailable", "Authentication is not configured for this service.", reason="not installed")
    return auth


def request_id(conn: HTTPConnection) -> str:
    value = conn.scope.get("state", {}).get("request_id")
    return value if isinstance(value, str) else "req_unknown"


def bearer_token(conn: HTTPConnection) -> str | None:
    match = BEARER.fullmatch(conn.headers.get("authorization", ""))
    return match.group(1) if match else None


def client_ip(conn: HTTPConnection, hops: int | None = None) -> str | None:
    """The caller's address: the direct peer, or, behind ``hops`` proxies of ours, the X-Forwarded-For entry they appended to."""
    if hops is None:
        auth = getattr(conn.app.state, "evimed_auth", None)
        hops = auth.settings.trusted_proxy_hops if auth is not None else 0
    direct = conn.client.host if conn.client else None
    if hops and hops > 0:
        chain = [part.strip() for part in conn.headers.get("x-forwarded-for", "").split(",")]
        # A shorter chain cannot establish the configured trust boundary; the
        # leftmost entry may have been supplied by the caller.
        if len(chain) >= hops:
            return chain[len(chain) - hops] or direct
    return direct


def _context(conn: HTTPConnection) -> dict[str, Any]:
    return {
        "request_id": request_id(conn),
        "client_ip": client_ip(conn),
        "user_agent": conn.headers.get("user-agent"),
    }


def audit(conn: HTTPConnection, principal: Principal | None, action: str, outcome: str, **fields: Any) -> str | None:
    """Record one operation with the request's id, address and agent."""
    return service_auth(conn).record(action, outcome, principal=principal, **{**_context(conn), **fields})


def _record_refusal(conn: HTTPConnection, auth: ServiceAuth, error: AccessError, permission: str | None) -> None:
    auth.record(
        f"{auth.service_id}.access.{'denied' if error.status in {401, 403, 404} else 'unavailable'}",
        "denied" if error.status in {401, 403, 404} else "failed",
        status_code=error.status,
        detail={"reason": error.reason, "permission": permission, "method": conn.scope.get("method"), "path": conn.url.path},
        **_context(conn),
    )


def require(*permissions: str) -> Callable[[Request], Any]:
    """A FastAPI dependency: the authenticated principal, holding every permission named."""

    async def dependency(request: Request) -> Principal:
        auth = service_auth(request)
        try:
            principal = await run_in_threadpool(auth.authenticate, bearer_token(request))
        except AccessError as error:
            _record_refusal(request, auth, error, permissions[0] if permissions else None)
            raise
        for permission in permissions:
            try:
                auth.authorize(principal, permission)
            except AccessError as error:
                auth.record(f"{auth.service_id}.access.denied", "denied", principal=principal, status_code=403,
                            detail={"reason": error.reason, "permission": permission, "method": request.method, "path": request.url.path},
                            **_context(request))
                raise
        return principal

    dependency.__name__ = f"require_{'_'.join(p.replace('.', '_').replace('-', '_') for p in permissions) or 'login'}"
    return dependency


def ensure_owner(conn: HTTPConnection, principal: Principal, owner_id: str | None, *, any_permission: str,
                 resource_type: str, resource_id: str) -> None:
    """Refuse (404, recorded) unless the principal owns the resource or may act on anyone's."""
    auth = service_auth(conn)
    try:
        auth.ensure_owner(principal, owner_id, any_permission=any_permission)
    except AccessError as error:
        auth.record(f"{auth.service_id}.access.denied", "denied", principal=principal, status_code=error.status,
                    resource_type=resource_type, resource_id=resource_id,
                    detail={"reason": error.reason, "path": conn.url.path}, **_context(conn))
        raise


def token_from_message(raw: str) -> str | None:
    """The token in a WebSocket's first message: ``{"type": "auth", "token": ...}``, ``{"token": ...}`` or the bare token."""
    text = (raw or "").strip()
    if not text:
        return None
    if text.startswith("{"):
        try:
            message = json.loads(text)
        except ValueError:
            return None
        if isinstance(message, dict):
            for key in ("token", "accessToken", "access_token"):
                value = message.get(key)
                if isinstance(value, str) and value.strip():
                    match = BEARER.fullmatch(value.strip())
                    return match.group(1) if match else value.strip()
        return None
    match = BEARER.fullmatch(text)
    return match.group(1) if match else text


async def authenticate_websocket(websocket: WebSocket, first_message: str, *permissions: str) -> Principal | None:
    """Authenticate a connected WebSocket by its first message. On refusal the socket is told why and closed; returns None."""
    auth = service_auth(websocket)
    try:
        principal = await run_in_threadpool(auth.authenticate, token_from_message(first_message))
        for permission in permissions:
            auth.authorize(principal, permission)
    except AccessError as error:
        _record_refusal(websocket, auth, error, permissions[0] if permissions else None)
        code = {401: WS_CLOSE_UNAUTHORIZED, 403: WS_CLOSE_FORBIDDEN}.get(error.status, WS_CLOSE_UNAVAILABLE)
        try:
            await websocket.send_text(json.dumps({"type": "error", "code": error.code, "message": error.message}, ensure_ascii=False))
            await websocket.close(code=code)
        except Exception:  # the peer may already be gone
            pass
        return None
    audit(websocket, principal, f"{auth.service_id}.session.open", "success", resource_type="websocket")
    return principal


def cors_options(environ: Mapping[str, str] | None = None) -> dict[str, Any]:
    """CORS for a bearer-token API: the origins in EVIMED_CORS_ALLOW_ORIGINS (or any), never credentials."""
    env = os.environ if environ is None else environ
    origins = [origin.strip() for origin in env.get("EVIMED_CORS_ALLOW_ORIGINS", "").split(",") if origin.strip()]
    return {
        "allow_origins": origins or ["*"],
        "allow_credentials": False,
        "allow_methods": ["GET", "POST", "DELETE", "OPTIONS"],
        "allow_headers": ["Authorization", "Content-Type", "X-Request-Id"],
        "expose_headers": ["X-Request-Id"],
    }
