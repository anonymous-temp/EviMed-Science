from __future__ import annotations

import base64
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from evimed_service_kit.access import AccessError, ServiceAuth, Settings
from evimed_service_kit.audit import AuditTrail
from evimed_service_kit.tokens import KeyRing, TokenError, verify

from helpers import Issuer, b64

REPO = Path(__file__).resolve().parents[3]


@pytest.fixture()
def issuer() -> Issuer:
    return Issuer()


def make_auth(issuer: Issuer, tmp_path: Path, introspect=None, **settings) -> ServiceAuth:
    return ServiceAuth(
        Settings(service_id="peer-review", **settings),
        keys=issuer.keyring(),
        audit=AuditTrail("peer-review", spool_dir=tmp_path / "audit"),
        introspect=introspect,
    )


def test_a_valid_token_verifies_and_every_kind_of_bad_one_does_not(issuer: Issuer) -> None:
    keys = issuer.keyring()
    claims = verify(issuer.mint(), keys)
    assert claims.subject == "alice"
    assert "peer-review.submit" in claims.scope
    bad = {
        "expired": issuer.mint(ttl=-1),
        "audience": issuer.mint(aud="elsewhere"),
        "unknown_key": issuer.mint(header={"alg": "EdDSA", "typ": "JWT", "kid": "other"}),
        "header": issuer.mint(header={"alg": "none", "typ": "JWT", "kid": issuer.kid}),
        "issued_in_future": issuer.mint(iat=2**31 - 1),
        "malformed": "a.b",
    }
    for reason, token in bad.items():
        with pytest.raises(TokenError) as raised:
            verify(token, keys)
        assert raised.value.reason == reason, reason
    head, payload, signature = issuer.mint().split(".")
    forged = b64(json.dumps({"sub": "bob"}).encode())
    with pytest.raises(TokenError):
        verify(f"{head}.{forged}.{signature}", keys)
    with pytest.raises(TokenError):
        verify(issuer.mint(), Issuer().keyring())


def test_a_key_set_is_fetched_once_and_again_only_for_an_unknown_key(issuer: Issuer) -> None:
    calls = []
    document = {"keys": [{"kty": "OKP", "crv": "Ed25519", "x": b64(issuer.public.public_bytes_raw()), "kid": issuer.kid, "alg": "EdDSA"}]}
    ring = KeyRing(jwks_url="http://control/keys", fetch=lambda url: calls.append(url) or document, clock=lambda: 1000.0)
    verify(issuer.mint(), ring)
    verify(issuer.mint(), ring)
    assert calls == ["http://control/keys"]
    with pytest.raises(TokenError):
        verify(Issuer().mint(), ring)
    assert len(calls) == 1, "an unknown key within the refresh interval does not refetch"


def test_authenticate_authorize_and_ownership(issuer: Issuer, tmp_path: Path) -> None:
    auth = make_auth(issuer, tmp_path)
    principal = auth.authenticate(issuer.mint())
    assert principal.user_id == "alice"
    assert principal.evimed_user_id is None
    auth.authorize(principal, "peer-review.submit")
    with pytest.raises(AccessError) as forbidden:
        auth.authorize(principal, "peer-review.delete")
    assert forbidden.value.status == 403
    auth.ensure_owner(principal, "alice", any_permission="jobs.read.any")
    with pytest.raises(AccessError) as foreign:
        auth.ensure_owner(principal, "bob", any_permission="jobs.read.any")
    assert foreign.value.status == 404, "another user's job looks absent"
    with pytest.raises(AccessError) as unowned:
        auth.ensure_owner(principal, None, any_permission="jobs.read.any")
    assert unowned.value.status == 404
    operator = auth.authenticate(issuer.mint(sub="bob", scope="jobs.read.any"))
    auth.ensure_owner(operator, "alice", any_permission="jobs.read.any")
    for token in (None, "", "garbage"):
        with pytest.raises(AccessError) as missing:
            auth.authenticate(token)
        assert missing.value.status == 401
        assert "WWW-Authenticate" in missing.value.headers


def test_evimed_identity_requires_a_signed_canonical_bigint(issuer: Issuer, tmp_path: Path) -> None:
    auth = make_auth(issuer, tmp_path)
    identity = "5666564418381549568"
    token = issuer.mint(evimed_user_id=identity)
    assert auth.authenticate(token).evimed_user_id == identity
    for invalid in (5666564418381549568, "0", "01", "-1", "9223372036854775808", None):
        with pytest.raises(AccessError) as refused:
            auth.authenticate(issuer.mint(evimed_user_id=invalid))
        assert refused.value.status == 401
    head, body, sig = token.split(".")
    payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
    payload["evimed_user_id"] = "1"
    with pytest.raises(AccessError) as forged:
        auth.authenticate(f"{head}.{b64(json.dumps(payload).encode())}.{sig}")
    assert forged.value.status == 401


def test_introspection_ends_a_signed_out_token_narrows_scope_and_is_cached(issuer: Issuer, tmp_path: Path) -> None:
    answers = {"active": True, "sub": "alice", "roles": ["researcher"], "scope": ["peer-review.read"]}
    calls = []

    def introspect(token: str):
        calls.append(token)
        return dict(answers)

    auth = make_auth(issuer, tmp_path, introspect=introspect)
    token = issuer.mint()
    principal = auth.authenticate(token)
    assert principal.scope == frozenset({"peer-review.read"}), "the token never holds more than the user still does"
    auth.authenticate(token)
    assert len(calls) == 1, "cached"
    answers["active"] = False
    other = issuer.mint()
    with pytest.raises(AccessError) as revoked:
        auth.authenticate(other)
    assert revoked.value.status == 401
    assert revoked.value.reason == "revoked"


def test_an_unreachable_control_plane_is_503_not_a_free_pass(issuer: Issuer, tmp_path: Path) -> None:
    def broken(token: str):
        raise OSError("connection refused")

    auth = make_auth(issuer, tmp_path, introspect=broken)
    with pytest.raises(AccessError) as unavailable:
        auth.authenticate(issuer.mint())
    assert unavailable.value.status == 503


def test_without_a_key_every_request_is_refused_and_disabled_mode_is_explicit(tmp_path: Path) -> None:
    auth = ServiceAuth(Settings(service_id="drug-safety", spool_dir=str(tmp_path)))
    assert auth.problem
    with pytest.raises(AccessError) as unconfigured:
        auth.authenticate("anything")
    assert unconfigured.value.status == 503
    dev = ServiceAuth(Settings(service_id="drug-safety", mode="disabled", spool_dir=str(tmp_path)))
    principal = dev.authenticate(None)
    assert principal.has("drug-safety.analyze")
    with pytest.raises(ValueError):
        ServiceAuth(Settings(service_id="unknown-service", spool_dir=str(tmp_path)))
    with pytest.raises(ValueError):
        ServiceAuth(Settings(service_id="drug-safety", mode="open", spool_dir=str(tmp_path)))


def test_settings_read_the_environment_and_refuse_a_readable_secret(tmp_path: Path) -> None:
    secret = tmp_path / "secret.txt"
    secret.write_text("s3cret\n")
    secret.chmod(0o600)
    settings = Settings.from_env("peer-review", {
        "EVIMED_SERVICE_SECRET_FILE": str(secret),
        "EVIMED_AUTH_INTROSPECT_URL": "http://control/internal/service-auth/v1/introspect",
        "EVIMED_TRUSTED_PROXY_HOPS": "1",
    })
    assert settings.secret == "s3cret"
    assert settings.trusted_proxy_hops == 1
    secret.chmod(0o644)
    with pytest.raises(ValueError):
        Settings.from_env("peer-review", {"EVIMED_SERVICE_SECRET_FILE": str(secret)})


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_a_token_minted_by_the_control_plane_verifies_here(tmp_path: Path) -> None:
    module = REPO / "OpenScience" / "apps" / "server" / "src" / "serviceAccess.mjs"
    if not module.exists():
        pytest.skip("control plane source not present")
    script = f"""
import {{ generateKeyPairSync }} from "node:crypto";
import {{ ServiceAccess }} from {json.dumps(module.as_uri())};
const pem = generateKeyPairSync("ed25519").privateKey.export({{ format: "pem", type: "pkcs8" }}).toString();
const access = new ServiceAccess({{ signingKey: pem, store: {{}} }});
const issued = access.issue({{ id: "alice" }}, {{ sessionReference: "a".repeat(64), evimedUserId: "5666564418381549568" }});
console.log(JSON.stringify({{ token: issued.token, jwks: access.keySet() }}));
"""
    result = subprocess.run(["node", "--input-type=module", "-e", script], capture_output=True, text=True, timeout=60)
    if result.returncode != 0 and "Cannot find package" in result.stderr:
        pytest.skip("control plane dependencies are not installed")
    assert result.returncode == 0, result.stderr
    output = json.loads(result.stdout)
    ring = KeyRing()
    ring.add_jwks(output["jwks"])
    claims = verify(output["token"], ring)
    assert claims.subject == "alice"
    assert claims.evimed_user_id == "5666564418381549568"
    assert "peer-review.submit" in claims.scope
