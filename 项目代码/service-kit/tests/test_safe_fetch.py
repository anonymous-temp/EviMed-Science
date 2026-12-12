from __future__ import annotations

import datetime
import socket
import ssl
import threading
import urllib.request
from email.message import Message
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from evimed_service_kit.safe_fetch import FetchRefused, allowed_hosts_from_env, check_url, fetch_bytes


def test_only_allowlisted_https_hosts_pass() -> None:
    allowed = ("files.example.com", ".cdn.example.com")
    check_url("https://files.example.com/a.pdf", allowed, resolve=False)
    check_url("https://eu.cdn.example.com/a.pdf", allowed, resolve=False)
    refused = [
        "http://files.example.com/a.pdf",
        "https://evil.com/a.pdf",
        "https://files.example.com.evil.com/a.pdf",
        "https://cdn.example.com/a.pdf",
        "https://user:example-pw@files.example.com/a.pdf",
        "file:///etc/passwd",
        "gopher://files.example.com/",
        "https:///nohost",
        "https://files.example.com:bad/a.pdf",
        "https://[invalid/a.pdf",
    ]
    for url in refused:
        with pytest.raises(FetchRefused):
            check_url(url, allowed, resolve=False)
    with pytest.raises(FetchRefused):
        check_url("https://files.example.com/a.pdf", (), resolve=False)


def test_metadata_addresses_are_refused_even_for_an_allowed_name(monkeypatch) -> None:
    monkeypatch.setattr("socket.getaddrinfo", lambda *args, **kwargs: [(None, None, None, None, ("169.254.169.254", 443))])
    with pytest.raises(FetchRefused):
        check_url("https://files.example.com/a.pdf", ("files.example.com",))


def test_env_allowlist_is_parsed() -> None:
    assert allowed_hosts_from_env({"EVIMED_FETCH_ALLOWED_HOSTS": " Files.Example.com , .cdn.example.com,"}) == ("files.example.com", ".cdn.example.com")


@pytest.fixture()
def server():
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 - http.server's name
            if self.path == "/big":
                body = b"x" * 2048
            elif self.path == "/away":
                self.send_response(302)
                self.send_header("Location", "https://evil.example.net/steal")
                self.end_headers()
                return
            else:
                body = b"%PDF-1.4 test"
            self.send_response(200)
            self.send_header("Content-Type", "application/pdf")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{httpd.server_address[1]}"
    httpd.shutdown()


def test_fetch_caps_the_body_and_rechecks_every_redirect(server: str) -> None:
    body, content_type = fetch_bytes(f"{server}/paper.pdf", ("127.0.0.1",), allow_http=True)
    assert body.startswith(b"%PDF") and content_type == "application/pdf"
    with pytest.raises(FetchRefused, match="too large"):
        fetch_bytes(f"{server}/big", ("127.0.0.1",), allow_http=True, max_bytes=1024)
    with pytest.raises(FetchRefused):
        fetch_bytes(f"{server}/away", ("127.0.0.1",), allow_http=True)


def test_connection_checks_dns_again_and_never_connects_to_rebound_metadata(monkeypatch) -> None:
    answers = iter([
        [(2, 1, 6, "", ("127.0.0.1", 80))],
        [(2, 1, 6, "", ("169.254.169.254", 80))],
    ])
    monkeypatch.setattr("socket.getaddrinfo", lambda *args, **kwargs: next(answers))
    with pytest.raises(FetchRefused, match="configured file service"):
        fetch_bytes("http://files.example.com/a", ("files.example.com",), allow_http=True)


def test_environment_proxy_cannot_bypass_address_checks(server: str, monkeypatch) -> None:
    monkeypatch.setenv("http_proxy", "http://127.0.0.1:1")
    monkeypatch.setenv("NO_PROXY", "")
    body, _ = fetch_bytes(f"{server}/paper.pdf", ("127.0.0.1",), allow_http=True)
    assert body.startswith(b"%PDF")


def test_cross_origin_redirect_does_not_forward_credentials(monkeypatch) -> None:
    from evimed_service_kit.safe_fetch import _CheckedRedirect

    monkeypatch.setattr("socket.getaddrinfo", lambda *args, **kwargs: [(2, 1, 6, "", ("127.0.0.1", 443))])
    req = urllib.request.Request("https://files.example.com/a", headers={"Authorization": "Bearer secret", "Cookie": "session=secret"})
    redirect = _CheckedRedirect(("files.example.com", "cdn.example.com"), False)
    out = redirect.redirect_request(req, None, 302, "Found", Message(), "https://cdn.example.com/a")
    assert out is not None
    assert not any(key.lower() in {"authorization", "cookie"} for key in out.headers)


def test_https_uses_checked_address_but_verifies_original_hostname(tmp_path, monkeypatch) -> None:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "files.example.test")])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName("files.example.test")]), False)
            .sign(key, hashes.SHA256()))
    cert_path, key_path = tmp_path / "cert.pem", tmp_path / "key.pem"
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"test")

        def log_message(self, *args):
            pass

    httpd = HTTPServer(("127.0.0.1", 0), Handler)
    server_context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server_context.load_cert_chain(str(cert_path), str(key_path))
    httpd.socket = server_context.wrap_socket(httpd.socket, server_side=True)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    real_getaddrinfo = socket.getaddrinfo
    monkeypatch.setattr(socket, "getaddrinfo", lambda host, port, *a, **kw: real_getaddrinfo("127.0.0.1" if host == "files.example.test" else host, port, *a, **kw))
    client_context = ssl.create_default_context(cafile=str(cert_path))
    monkeypatch.setattr(ssl, "_create_default_https_context", lambda: client_context)
    try:
        body, _ = fetch_bytes(f"https://files.example.test:{httpd.server_address[1]}/paper", ("files.example.test",))
        assert body == b"test"
    finally:
        httpd.shutdown()
        httpd.server_close()
