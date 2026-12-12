"""Download a file a client named by URL without letting the client aim the service at anything else.

A URL is fetched only when its host is on an allowlist the operator wrote
(``EVIMED_FETCH_ALLOWED_HOSTS``, comma-separated; an entry starting with ``.``
admits that domain's subdomains). HTTPS only unless ``allow_http``; no user
info in the URL; every redirect is checked the same way; cloud metadata and
link-local addresses are refused even for an allowed name; the body is capped.
With no allowlist nothing is fetched: a deployment that never configured one
has opted into no outbound downloads.
"""

from __future__ import annotations

import http.client
import ipaddress
import os
import socket
import urllib.error
import urllib.parse
import urllib.request
from typing import Iterable, Mapping

DEFAULT_MAX_BYTES = 50 * 1024 * 1024
_ALWAYS_BLOCKED = (
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("100.100.100.200/32"),  # Alibaba Cloud metadata
    ipaddress.ip_network("fd00:ec2::254/128"),
)


class FetchRefused(Exception):
    """The URL or its answer is not acceptable. The message is safe to show a client."""


def allowed_hosts_from_env(environ: Mapping[str, str] | None = None, name: str = "EVIMED_FETCH_ALLOWED_HOSTS") -> tuple[str, ...]:
    env = os.environ if environ is None else environ
    return tuple(host.strip().lower() for host in env.get(name, "").split(",") if host.strip())


def _host_allowed(host: str, allowed: Iterable[str]) -> bool:
    host = host.lower().rstrip(".")
    for entry in allowed:
        if entry.startswith("."):
            if host.endswith(entry) and len(host) > len(entry):
                return True
        elif host == entry:
            return True
    return False


def check_url(url: str, allowed_hosts: Iterable[str], *, allow_http: bool = False,
              resolve: bool = True) -> urllib.parse.SplitResult:
    """Return the parsed URL when it may be fetched, else raise FetchRefused."""
    allowed = tuple(allowed_hosts)
    if not allowed:
        raise FetchRefused("Downloading from a URL is not enabled on this service.")
    if not isinstance(url, str) or len(url) > 2048:
        raise FetchRefused("The file URL is invalid.")
    try:
        parts = urllib.parse.urlsplit(url.strip())
        port = parts.port  # validate even when DNS resolution is disabled
    except ValueError:
        raise FetchRefused("The file URL is invalid.") from None
    if parts.scheme not in ({"https", "http"} if allow_http else {"https"}):
        raise FetchRefused("The file URL must use HTTPS.")
    if parts.username or parts.password or not parts.hostname:
        raise FetchRefused("The file URL is invalid.")
    if not _host_allowed(parts.hostname, allowed):
        raise FetchRefused("Files can only be downloaded from the configured file service.")
    if resolve:
        try:
            infos = socket.getaddrinfo(parts.hostname, port or (443 if parts.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
        except socket.gaierror:
            raise FetchRefused("The file service could not be reached.") from None
        for info in infos:
            address = ipaddress.ip_address(info[4][0].split("%", 1)[0])
            if any(address in network for network in _ALWAYS_BLOCKED) or address.is_multicast or address.is_unspecified:
                raise FetchRefused("Files can only be downloaded from the configured file service.")
    return parts


class _CheckedRedirect(urllib.request.HTTPRedirectHandler):
    def __init__(self, allowed: tuple[str, ...], allow_http: bool, limit: int = 3) -> None:
        self.allowed = allowed
        self.allow_http = allow_http
        self.limit = limit
        self.count = 0

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001 - urllib's signature
        self.count += 1
        if self.count > self.limit:
            raise FetchRefused("The file URL redirects too many times.")
        destination = check_url(newurl, self.allowed, allow_http=self.allow_http)
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        source = urllib.parse.urlsplit(req.full_url)
        if redirected is not None and (source.scheme, source.hostname, source.port) != (destination.scheme, destination.hostname, destination.port):
            for key in list(redirected.headers):
                if key.lower() in {"authorization", "cookie", "proxy-authorization"}:
                    redirected.remove_header(key)
        return redirected


def _connect_checked(host: str, port: int, timeout: float) -> socket.socket:
    """Connect to a checked DNS result, without resolving that hostname again."""
    try:
        infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)
    except socket.gaierror:
        raise FetchRefused("The file service could not be reached.") from None
    for _, _, _, _, sockaddr in infos:
        address = ipaddress.ip_address(sockaddr[0].split("%", 1)[0])
        if any(address in network for network in _ALWAYS_BLOCKED) or address.is_multicast or address.is_unspecified:
            raise FetchRefused("Files can only be downloaded from the configured file service.")
    if not infos:
        raise FetchRefused("The file service could not be reached.")
    last_error = None
    for family, socktype, proto, _, sockaddr in infos:
        sock = socket.socket(family, socktype, proto)
        try:
            sock.settimeout(timeout)
            sock.connect(sockaddr)
            return sock
        except OSError as error:
            last_error = error
            sock.close()
    raise last_error or OSError("no address")


class _CheckedHTTPConnection(http.client.HTTPConnection):
    def connect(self) -> None:
        self.sock = _connect_checked(self.host, self.port, self.timeout)


class _CheckedHTTPSConnection(http.client.HTTPSConnection):
    def connect(self) -> None:
        sock = _connect_checked(self.host, self.port, self.timeout)
        try:
            self.sock = self._context.wrap_socket(sock, server_hostname=self.host)
        except Exception:
            sock.close()
            raise


class _CheckedHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_CheckedHTTPConnection, req)


class _CheckedHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_CheckedHTTPSConnection, req, context=self._context)


def fetch_bytes(url: str, allowed_hosts: Iterable[str], *, max_bytes: int = DEFAULT_MAX_BYTES, timeout: float = 60.0,
                allow_http: bool = False, headers: Mapping[str, str] | None = None) -> tuple[bytes, str]:
    """Fetch ``url`` (checked as above) and return its body and content type."""
    allowed = tuple(allowed_hosts)
    check_url(url, allowed, allow_http=allow_http)
    # Explicitly ignore environment proxies: an intermediary would resolve the
    # name itself and bypass the address check on the socket we actually open.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _CheckedRedirect(allowed, allow_http),
                                        _CheckedHTTPHandler(), _CheckedHTTPSHandler())
    request = urllib.request.Request(url.strip(), headers=dict(headers or {}))
    try:
        with opener.open(request, timeout=timeout) as response:
            declared = response.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                raise FetchRefused("The file is too large.")
            body = response.read(max_bytes + 1)
            if len(body) > max_bytes:
                raise FetchRefused("The file is too large.")
            return body, response.headers.get("Content-Type", "").lower()
    except urllib.error.HTTPError as error:
        raise FetchRefused(f"The file service answered {error.code}.") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise FetchRefused("The file service could not be reached.") from None
