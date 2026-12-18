"""Traceable public research connectors used when no private EviMed adapter is configured."""

import base64
import gzip
import hashlib
import html
import io
import concurrent.futures
import contextvars
import copy
import json
import math
import os
import re
import sqlite3
import sys
from pathlib import Path
import stat
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from collections import OrderedDict
from datetime import datetime, timezone

import drug_label_index
import fixtures
import jurisdictions
import literature_identity
from source_identity import distinct_sources, guideline_capture_key, index_suffix
from disproportionality import SIGNAL_RULE, contingency_metrics


MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_GATEWAY_CONFIG_BYTES = 1024 * 1024
# The one private endpoint in this file, and the only hardcoded host. It is
# env-overridable because a deployment that is not ours has no business calling
# ours, and because the value is a deployment fact rather than a code fact.
EVIMED_EVIDENCE_BASE_URL = os.environ.get(
    "EVIMED_EVIDENCE_BASE_URL", "https://www.evimed.com/api-evimed/medicine-api/ai-api",
).strip() or "https://www.evimed.com/api-evimed/medicine-api/ai-api"
_OPENFDA_CASE_BATCH_SIZE = 5
_OPENFDA_PUBLIC_CASE_LIMIT = 25
MAX_ABSTRACT_CHARS = 4000
# Abstracts are fetched for the records a run asks for, not for the top of a
# search. The old rule — efetch the first five hits — meant screening beyond
# rank five was title-only, which the clinical skill forbids ("every included
# source was inspected beyond title-only metadata"). NCBI accepts up to 200 ids
# per efetch GET; a request for more is split into batches of that size.
PUBMED_EFETCH_BATCH = 200
MAX_PUBMED_ABSTRACT_PMIDS = 60
# What one `pmids` answer may weigh, as the characters of its JSON: the kernel cuts a tool answer at about 50,000 characters
# and the cut text is no longer JSON, so the control plane cannot read which files were preserved. Two batches of 24 and 16
# abstracts came back at about 50,000 characters each on the live check of 2026-10-28 and 65 claims quoting real abstracts
# were reported as quoting nothing. The first guard budgeted the abstract text alone (12,000 characters), but an item also
# carries its metadata and, once preserved, its path four times over (item, source, artifacts, digests): about 1,300
# characters a record, so 60 ids still came to 70,000. The budget below is the whole answer. Every record is shown in its
# lean form (the path, no abstract text, no MeSH headings) before any record is shown in full, and the records that do not
# fit even leanly are neither preserved nor listed: the answer names them and the next call asks for them.
PUBMED_ANSWER_BUDGET = 36_000
# What the answer weighs besides its records: the summary, warnings and next actions, and the envelope the server adds.
PUBMED_ANSWER_ENVELOPE = 3_000
# How much abstract text one answer carries inline, inside that budget. Every abstract that is listed is preserved on disk
# whatever this says; past it an item names its preserved file instead of carrying the text.
PUBMED_INLINE_ABSTRACT_BUDGET = 12_000
# What a record the answer leaves out costs inside it: its PMID in the list that names it.
_PUBMED_DEFERRED_PMID_CHARS = 12
_PMID_PATTERN = re.compile(r"^\s*(?:PMID\s*:?\s*)?(\d{1,9})\s*$", re.I)
_RXNORM_RESOLVE_LIMIT = 10
# The most identifiers one `identifier_resolve` call links (the NCBI ID converter's own bound).
MAX_IDENTIFIER_BATCH = 200


class PublicSourceError(Exception):
    def __init__(self, code, message, retryable=False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


class SourceNotConfigured(PublicSourceError):
    """A data source nobody has configured for this researcher.

    The deployment holds no credential for it and the researcher has not added
    their own under 设置 → 数据源 (2026-10-04: a source with no credential is the
    researcher's to configure when they use it). It is not an outage and not a
    reason to retry — retrying cannot change it — so it is never retryable, and
    it is told plainly: which source was left out, that the user can add it, and
    that the rest of the request goes on with the sources it has. The run ledger
    reads the connector from this error's code, or from `data.notConfigured` on a
    result that carried on without it, and offers the researcher the form.
    """

    def __init__(self, connector, title=None):
        self.connector = connector
        self.title = title or connector
        super().__init__(
            "public_source_%s_credential_missing" % connector.replace("-", "_"),
            "%s is not configured for this deployment or this account; "
            "the user can add their own credential under 设置 → 数据源." % self.title,
            False,
        )

    def next_actions(self):
        """What the tool result tells the model to do: go on, and say what was left out."""
        return [
            "Do not retry %s; continue the request with the other sources that are available." % self.title,
            "Tell the user that %s was left out because it is not configured, and that they can add it "
            "under 设置 → 数据源; offer to redo that part once it is added." % self.title,
        ]

    STOP_REASON = "This source is not configured for this account, so retrying cannot change the result."


_NOT_CONFIGURED_CODE = re.compile(r"^public_source_([a-z0-9]+(?:_[a-z0-9]+)*)_credential_missing$")
_NOT_CONFIGURED_SENTENCE = re.compile(r"^(.{1,60}?) is not configured for this deployment or this account;")


def _not_configured_from_failure(failure):
    """The gateway's refusal for a source nobody configured, as a `SourceNotConfigured`; None for anything else.

    Read from the refusal's code (a closed format the gateway writes from its
    connector registry) and the one sentence it leads with, to learn the
    source's display name. Nothing else of the gateway's answer is carried: the
    message the tool reports is composed here.
    """
    if not isinstance(failure, dict):
        return None
    code = failure.get("code")
    match = _NOT_CONFIGURED_CODE.match(code) if isinstance(code, str) else None
    if not match:
        return None
    connector = match.group(1).replace("_", "-")
    message = failure.get("message")
    sentence = _NOT_CONFIGURED_SENTENCE.match(message) if isinstance(message, str) else None
    title = sentence.group(1) if sentence and not re.search(r"[\x00-\x1f]", sentence.group(1)) else None
    return SourceNotConfigured(connector, title)


def _not_configured_from(http_error):
    """The same, read from a gateway refusal still on the wire (HTTP 503 with the gateway's error envelope)."""
    if getattr(http_error, "code", None) != 503:
        return None
    try:
        body = json.loads(http_error.read(64 * 1024).decode("utf-8"))
    except Exception:  # noqa: BLE001 - not the gateway's envelope; the status is the finding
        return None
    return _not_configured_from_failure(body.get("error") if isinstance(body, dict) else None)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, _req, _fp, _code, _msg, _headers, _newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirectHandler())
# The deadline an operation shares across the threads it starts (a monotonic time, or None): every request made in a
# context that carries one is refused once it has passed and waits at most what is left of it. Set only by an operation
# that fans out (`_composite`, `drug_selection`); a single search keeps its own per-request timeout.
_OPERATION_DEADLINE = contextvars.ContextVar("evimed_operation_deadline", default=None)
# The private EviMed index answers one runtime's requests at most this many at a time, whichever searches ask. Before
# the evidence packet ran its four searches side by side, the most it ever saw from one packet was one.
EVIMED_INDEX_MAX_CONCURRENT = 2
_EVIMED_INDEX_SLOTS = threading.BoundedSemaphore(EVIMED_INDEX_MAX_CONCURRENT)


def _deadline_remaining(scope):
    """Seconds the current operation's shared deadline still allows, None without one; past it, a timeout."""
    deadline_at = _OPERATION_DEADLINE.get()
    if deadline_at is None:
        return None
    remaining = deadline_at - time.monotonic()
    if remaining <= 0:
        import source_outcome  # lazy: it imports this module
        raise source_outcome.timed_out(
            "%s was not asked: the operation's shared time budget was already spent." % scope,
            scope=scope, reason="deadline_before_attempt", retryable=True,
        )
    return remaining
_NCBI_RATE_LOCK = threading.Lock()
_NCBI_LAST_REQUEST = 0.0


def enabled():
    return os.environ.get("EVIMED_PUBLIC_CONNECTORS_ENABLED", "true").strip().casefold() not in {
        "0", "false", "no", "off"
    }


def supports(name):
    return name in {
        "literature_search",
        "guideline_search",
        "clinical_trial_search",
        "patent_search",
        "pharmacy_reference_search",
        "drug_label_search",
        "adr_case_query",
        "adr_signal_analysis",
        "offlabel_evidence_packet",
        "comprehensive_drug_evaluation",
        "drug_selection_evaluation",
        "biomedical_source_search",
        "identifier_resolve",
        "clinical_trial_snapshot",
        "dailymed_label",
    }


def configured(name):
    if not supports(name):
        return False
    if name != "pharmacy_reference_search":
        return True
    try:
        _pharmacy_reference_file()
        return True
    except PublicSourceError:
        return False


def _now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _base(env_name, fallback):
    value = os.environ.get(env_name, fallback).strip().rstrip("/")
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
        raise PublicSourceError("public_source_url_invalid", "%s is not a valid HTTP(S) base URL." % env_name)
    return value


def _timeout():
    try:
        return min(max(float(os.environ.get("EVIMED_PUBLIC_SOURCE_TIMEOUT_SECONDS", "20")), 1), 60)
    except ValueError:
        return 20


def _read_bare_token(path):
    """One token, one line, mode 0600: absolute path, no symlink at the tail,
    bounded size, no whitespace inside. Whitespace is what makes this refuse a
    JSON document, so a stale configuration file left under either name in
    `GATEWAY_TOKEN_FILE_ENV_NAMES` is refused outright rather than mined for
    something that looks like a token."""
    if not os.path.isabs(path) or "\0" in path:
        raise PublicSourceError("public_source_gateway_unconfigured", "The managed public-source gateway token is unavailable.")
    descriptor = None
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        metadata = os.fstat(descriptor)
        if metadata.st_size <= 0 or metadata.st_size > MAX_GATEWAY_CONFIG_BYTES:
            raise ValueError("invalid gateway token size")
        token = os.read(descriptor, MAX_GATEWAY_CONFIG_BYTES + 1).decode("utf-8").strip()
        if not token or len(token) > 8 * 1024 or any(character.isspace() for character in token):
            raise ValueError("invalid runtime gateway token")
        return token
    except (OSError, UnicodeDecodeError, ValueError) as error:
        raise PublicSourceError(
            "public_source_gateway_unconfigured",
            "The managed public-source gateway token is unavailable.",
        ) from error
    finally:
        if descriptor is not None:
            os.close(descriptor)


# Two environment names for one file, both naming a bare one-line token: the
# runtime launcher exports `EVIMED_MODEL_GATEWAY_TOKEN_FILE`, while the eval
# harnesses and `check-evidence-connectors` still export the older
# `EVIMED_MODEL_CONFIG_FILE`, which under the retired kernel named that
# kernel's JSON configuration. The name is now the only thing that survives:
# whichever one is set must point at a token, never at a configuration file.
GATEWAY_TOKEN_FILE_ENV_NAMES = ("EVIMED_MODEL_GATEWAY_TOKEN_FILE", "EVIMED_MODEL_CONFIG_FILE")


def _gateway_token_file():
    """The configured gateway-token file path, or an empty string if the
    runtime named none. One reader, so `specialist_jobs` and `meta_agent`
    cannot drift into looking somewhere else."""
    for name in GATEWAY_TOKEN_FILE_ENV_NAMES:
        configured = os.environ.get(name, "").strip()
        if configured:
            return configured
    return ""


def _gateway_settings():
    gateway_url = os.environ.get("EVIMED_PUBLIC_SOURCE_GATEWAY_URL", "").strip()
    if not gateway_url:
        return None
    parsed = urllib.parse.urlsplit(gateway_url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
        raise PublicSourceError("public_source_gateway_invalid", "The managed public-source gateway URL is invalid.")
    # The gateway token, from the bare one-line file the kernel writes for us.
    #
    # This used to parse `provider.deepseek.options.apiKey` out of a kernel
    # configuration file (`opencode.json`) when no bare token file was named.
    # That kernel is gone and writes no such file, so the branch could only
    # ever fail — and it failed as `public_source_gateway_unconfigured`, which
    # says the token is unavailable without saying that nobody was ever going
    # to write it there. Nothing here parses a kernel's configuration now.
    token_file = _gateway_token_file()
    if not token_file:
        raise PublicSourceError(
            "public_source_gateway_unconfigured",
            "The managed public-source gateway token file is not configured "
            "(%s)." % " or ".join(GATEWAY_TOKEN_FILE_ENV_NAMES),
        )
    return gateway_url, _read_bare_token(token_file)


# A profile names the file its key comes from *and* the header that key goes
# in. The scheme is not uniform across sources: Materials Project reads
# `X-API-KEY` and answers a bearer token with the same 401 it gives an
# anonymous caller, so assuming one scheme would have produced a credential
# that looks configured and never authenticates.
CREDENTIAL_PROFILES = {
    "evimed-evidence": ("EVIMED_EVIDENCE_SEARCH_KEY_FILE", "authorization", "Bearer %s"),
    "materials-project": ("EVIMED_MATERIALS_PROJECT_KEY_FILE", "x-api-key", "%s"),
}


def _credential_header(credential_profile, value):
    profile = CREDENTIAL_PROFILES.get(credential_profile)
    if not profile:
        return {}
    _, header, template = profile
    return {header: template % value}


def _direct_credential(credential_profile):
    profile = CREDENTIAL_PROFILES.get(credential_profile)
    env_name = profile[0] if profile else None
    if not env_name:
        return None
    configured = os.environ.get(env_name, "").strip()
    if not configured or not os.path.isabs(configured) or "\0" in configured:
        return None
    descriptor = None
    try:
        descriptor = os.open(configured, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size <= 0 or metadata.st_size > 8 * 1024:
            raise ValueError("invalid credential file")
        # The same single mount exception as host-preflight.readEviMedApiKeyFile.
        # Check the opened descriptor, never the name alone or a second stat.
        shared_evidence = (
            credential_profile == "evimed-evidence"
            and configured == "/run/secrets/evimed-api-key"
            and metadata.st_uid == 0 and metadata.st_gid == 10002
            and stat.S_IMODE(metadata.st_mode) == 0o440
        )
        if metadata.st_mode & 0o077 and not shared_evidence:
            raise ValueError("credential file permissions are too broad")
        value = os.read(descriptor, metadata.st_size + 1).decode("utf-8").strip()
        if not value or len(value) > 8 * 1024 or any(character.isspace() for character in value):
            raise ValueError("invalid credential value")
        return value
    except (OSError, UnicodeDecodeError, ValueError) as error:
        raise PublicSourceError(
            "public_source_managed_credential_invalid",
            "The file-backed EviMed evidence credential is unavailable or unsafe.",
        ) from error
    finally:
        if descriptor is not None:
            os.close(descriptor)


def _open_remote(url, accepted, method="GET", json_body=None, timeout_seconds=None, credential_profile=None):
    # Replay, when this process is replaying. Keyed on the *upstream* request
    # rather than on whichever envelope carries it, so a fixture recorded
    # through the server gateway answers a direct call and the other way round.
    # A miss raises rather than falling through: an evaluation that is
    # reproducible for some requests and live for others is not reproducible.
    if fixtures.fixtures_dir():
        body = json.dumps(json_body) if (method == "POST" and json_body is not None) else ""
        try:
            return fixtures.load_fixture(method, url, body)
        except fixtures.FixtureMissing as missing:
            raise PublicSourceError(fixtures.FIXTURE_MISSING_CODE, str(missing))
    gateway = _gateway_settings()
    if gateway is None:
        direct_credential = _direct_credential(credential_profile) if credential_profile else None
        if credential_profile and not direct_credential:
            if credential_profile == "iuphar":
                raise SourceNotConfigured("iuphar", "IUPHAR/BPS Guide to Pharmacology")
            raise PublicSourceError(
                "public_source_managed_credential_required",
                "This connector requires the EviMed server gateway to inject a managed credential.",
            )
        encoded_body = json.dumps(json_body).encode("utf-8") if method == "POST" else None
        request = urllib.request.Request(
            url,
            data=encoded_body,
            headers={
                "accept": ", ".join(accepted),
                **({"content-type": "application/json"} if encoded_body is not None else {}),
                **(_credential_header(credential_profile, direct_credential) if direct_credential else {}),
                **({"prospero-auth-token": base64.b64encode(str(int(time.time() * 1000)).encode()).decode()} if url == PROSPERO_SEARCH_URL else {}),
                "user-agent": "EviMed-Research/1.2 (research connector)",
            },
            method=method,
        )
    else:
        gateway_url, token = gateway
        payload_value = {"url": url, "accept": list(accepted)}
        if credential_profile:
            payload_value["credentialProfile"] = credential_profile
        if method == "POST":
            payload_value.update({"method": "POST", "body": json_body})
        payload = json.dumps(payload_value).encode("utf-8")
        request = urllib.request.Request(
            gateway_url,
            data=payload,
            headers={
                "accept": ", ".join(accepted),
                "authorization": "Bearer %s" % token,
                "content-type": "application/json",
                "user-agent": "EviMed-Research/1.2 (runtime connector)",
            },
            method="POST",
        )
    timeout = _timeout() if timeout_seconds is None else min(max(float(timeout_seconds), 1), 60)
    # The index's address is internal; a run must not carry it into anything it writes.
    remaining = _deadline_remaining(
        "The EviMed index" if str(url).startswith(EVIMED_EVIDENCE_BASE_URL) else (urllib.parse.urlsplit(url).hostname or "The source")
    )
    if remaining is not None:
        timeout = max(1.0, min(timeout, remaining))
    return _OPENER.open(request, timeout=timeout)


def open_access_pdf_bytes(doi, max_bytes, timeout_seconds=60):
    """Ask the server gateway for the open-access PDF registered against a DOI.

    Only the DOI crosses the boundary. Open-access PDFs live on the publisher's
    own domain, so the server resolves the location and fetches it; the runtime
    never names a host and so cannot use this to reach anywhere it chooses.
    """
    gateway = _gateway_settings()
    if gateway is None:
        raise PublicSourceError(
            "public_source_managed_gateway_required",
            "Open-access PDF retrieval requires the EviMed server gateway.",
        )
    gateway_url, token = gateway
    request = urllib.request.Request(
        gateway_url,
        data=json.dumps({"openAccessPdfDoi": str(doi)}).encode("utf-8"),
        headers={
            "accept": "application/pdf",
            "authorization": "Bearer %s" % token,
            "content-type": "application/json",
            "user-agent": "EviMed-Research/1.2 (runtime connector)",
        },
        method="POST",
    )
    try:
        response_context = _OPENER.open(request, timeout=min(max(float(timeout_seconds), 1), 120))
    except urllib.error.HTTPError as error:
        # The gateway names every location it tried. Passing that through is the
        # difference between "no full text" and "no full text, and here is why".
        detail = ""
        try:
            body = json.loads(error.read(64 * 1024).decode("utf-8"))
            not_configured = _not_configured_from_failure(_dict(body.get("error")))
            if not_configured is not None:
                raise not_configured from error
            detail = str(_dict(body.get("error")).get("message") or "")
            code = str(_dict(body.get("error")).get("code") or "public_source_pdf_unavailable")
        except SourceNotConfigured:
            raise
        except Exception:
            code = "public_source_pdf_unavailable"
        raise PublicSourceError(code, detail or "No open-access PDF could be retrieved.") from error
    with response_context as response:
        if response.headers.get_content_type() != "application/pdf":
            raise PublicSourceError("public_source_pdf_unavailable", "The gateway did not return a PDF.")
        payload = response.read(max_bytes + 1)
        if len(payload) > max_bytes:
            raise PublicSourceError("public_source_pdf_too_large", "The open-access PDF exceeds the managed size limit.")
        return payload, {
            "origin": urllib.parse.unquote(response.headers.get("x-evimed-oa-source", "")),
            "version": urllib.parse.unquote(response.headers.get("x-evimed-oa-version", "")),
            "license": urllib.parse.unquote(response.headers.get("x-evimed-oa-license", "")),
            "resourceId": response.headers.get("x-evimed-document-resource", ""),
        }


def _get_json_value(
    url, allow_not_found=False, accepted=("application/json", "text/json"), method="GET", json_body=None,
    credential_profile=None, strict_json=True, served=None,
):
    """`served`, when a dict, receives how the gateway served a credential
    profile (`credentialMode`: "managed" or "anonymous", its
    `x-evimed-credential-mode` header), or nothing when it did not say."""
    try:
        with _open_remote(
            url, accepted, method=method, json_body=json_body, credential_profile=credential_profile,
        ) as response:
            if served is not None:
                mode = str(response.headers.get("x-evimed-credential-mode") or "").strip()
                if mode in ("managed", "anonymous"):
                    served["credentialMode"] = mode
            _observe_ncbi_rate_tier(url, response.headers)
            content_type = response.headers.get_content_type()
            if content_type not in accepted:
                raise PublicSourceError(
                    "public_source_invalid_response",
                    "Public source returned content type %s." % content_type,
                )
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise PublicSourceError("public_source_response_too_large", "Public source response exceeded 4 MiB.")
            value = json.loads(raw.decode("utf-8"), strict=strict_json)
            return value
    except urllib.error.HTTPError as error:
        if allow_not_found and error.code == 404:
            return {"results": [], "meta": {"results": {"total": 0}}}
        # A source nobody configured is told by name, not as "HTTP 503" with a
        # retry: the gateway's refusal carries which source it was.
        not_configured = _not_configured_from(error)
        if not_configured is not None:
            raise not_configured from error
        raise PublicSourceError(
            "public_source_http_error",
            _http_error_message(url, error.code),
            error.code == 429 or error.code >= 500,
        )
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise PublicSourceError(
            "public_source_unavailable",
            "Public source is unavailable: %s." % getattr(error, "reason", error),
            True,
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise PublicSourceError("public_source_invalid_response", "Public source returned invalid JSON: %s." % error)


def _http_error_message(url, code):
    """A source's HTTP failure with the source named: 2026-11-02, the EviMed index refusing a multi-word ChiCTR query
    read "Public source returned HTTP 400", which said neither whose answer it was nor that the query was what it refused."""
    host = urllib.parse.urlsplit(str(url or "")).hostname or "Public source"
    # The index's address is internal; a run must not carry it into anything it writes.
    if str(url or "").startswith(EVIMED_EVIDENCE_BASE_URL):
        host = "The EviMed index"
    if 400 <= code < 500 and code != 429:
        return "%s refused this request with HTTP %d; asking again unchanged gets the same answer. Change the request (shorter terms, fewer filters)." % (host, code)
    return "%s returned HTTP %d." % (host, code)


def _get_json(
    url, allow_not_found=False, accepted=("application/json", "text/json"), method="GET", json_body=None,
    credential_profile=None, strict_json=True,
):
    value = _get_json_value(
        url, allow_not_found=allow_not_found, accepted=accepted, method=method, json_body=json_body,
        credential_profile=credential_profile, strict_json=strict_json,
    )
    if not isinstance(value, dict):
        raise PublicSourceError("public_source_invalid_response", "Public source returned non-object JSON.")
    return value


def _retry_json_value(url, attempts=3, accepted=("application/json", "text/json")):
    for attempt in range(attempts):
        try:
            return _get_json_value(url, accepted=accepted)
        except PublicSourceError as error:
            if not error.retryable or attempt + 1 >= attempts:
                raise
            time.sleep(1 << attempt)


def _get_text(url, accepted=("application/atom+xml", "application/xml", "text/xml", "text/plain")):
    try:
        with _open_remote(url, accepted) as response:
            _observe_ncbi_rate_tier(url, response.headers)
            content_type = response.headers.get_content_type()
            if content_type not in accepted:
                raise PublicSourceError(
                    "public_source_invalid_response",
                    "Public source returned content type %s." % content_type,
                )
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise PublicSourceError("public_source_response_too_large", "Public source response exceeded 4 MiB.")
            return raw.decode("utf-8")
    except urllib.error.HTTPError as error:
        not_configured = _not_configured_from(error)
        if not_configured is not None:
            raise not_configured from error
        raise PublicSourceError(
            "public_source_http_error", "Public source returned HTTP %d." % error.code,
            error.code == 429 or error.code >= 500,
        )
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise PublicSourceError(
            "public_source_unavailable", "Public source is unavailable: %s." % getattr(error, "reason", error), True,
        )
    except UnicodeDecodeError as error:
        raise PublicSourceError("public_source_invalid_response", "Public source returned invalid text: %s." % error)


def _get_gzip_json(url):
    try:
        with _open_remote(url, ("application/gzip",)) as response:
            if response.headers.get_content_type() != "application/gzip":
                raise PublicSourceError("public_source_invalid_response", "Public source returned a non-gzip response.")
            raw = response.read(MAX_RESPONSE_BYTES + 1)
            if len(raw) > MAX_RESPONSE_BYTES:
                raise PublicSourceError("public_source_response_too_large", "Public source response exceeded 4 MiB.")
            with gzip.GzipFile(fileobj=io.BytesIO(raw), mode="rb") as compressed:
                decoded = compressed.read(MAX_RESPONSE_BYTES + 1)
            if len(decoded) > MAX_RESPONSE_BYTES:
                raise PublicSourceError("public_source_response_too_large", "Expanded public source response exceeded 4 MiB.")
            value = json.loads(decoded.decode("utf-8"))
            if not isinstance(value, (dict, list)):
                raise PublicSourceError("public_source_invalid_response", "Public source returned an unsupported JSON value.")
            return value
    except urllib.error.HTTPError as error:
        not_configured = _not_configured_from(error)
        if not_configured is not None:
            raise not_configured from error
        raise PublicSourceError(
            "public_source_http_error", "Public source returned HTTP %d." % error.code,
            error.code == 429 or error.code >= 500,
        )
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise PublicSourceError(
            "public_source_unavailable", "Public source is unavailable: %s." % getattr(error, "reason", error), True,
        )
    except (UnicodeDecodeError, json.JSONDecodeError, gzip.BadGzipFile) as error:
        raise PublicSourceError("public_source_invalid_response", "Public source returned invalid gzip JSON: %s." % error)


def _url(base, path, params):
    return "%s/%s?%s" % (base, path.lstrip("/"), urllib.parse.urlencode(params, doseq=True))


def _ncbi_params(params):
    output = {**params, "tool": "evimed_research"}
    email = os.environ.get("NCBI_EMAIL", "").strip()
    api_key = os.environ.get("NCBI_API_KEY", "").strip()
    if email:
        output["email"] = email
    if api_key:
        output["api_key"] = api_key
    return output


_NCBI_GATEWAY_KEYED = False


def _observe_ncbi_rate_tier(url, headers):
    """Detect when the managed public-source gateway injected an NCBI API key (zero secret exposure)."""
    global _NCBI_GATEWAY_KEYED
    hostname = (urllib.parse.urlsplit(url).hostname or "").casefold()
    getter = getattr(headers, "get", None)
    if hostname != "eutils.ncbi.nlm.nih.gov" or not callable(getter):
        return
    mode = str(getter("x-evimed-credential-mode") or "").strip().lower()
    tier = str(getter("x-evimed-upstream-rate-tier") or "").strip().lower()
    if mode == "managed" or tier == "keyed":
        _NCBI_GATEWAY_KEYED = True


def _ncbi_minimum_interval():
    configured = os.environ.get("EVIMED_NCBI_RATE_PER_SEC", "").strip()
    if configured:
        try:
            rps = float(configured)
            if 0.5 <= rps <= 10.0:
                return 1.0 / rps
        except ValueError:
            pass
    if os.environ.get("NCBI_API_KEY", "").strip() or _NCBI_GATEWAY_KEYED:
        return 0.11
    return 0.34


def _ncbi_pace():
    """Space NCBI requests the way E-utilities asks (3/s anonymous, 10/s with a
    key). One lock for every caller, so an identifier resolution and an abstract
    fetch running side by side still keep to it."""
    global _NCBI_LAST_REQUEST
    minimum_interval = _ncbi_minimum_interval()
    with _NCBI_RATE_LOCK:
        wait = minimum_interval - (time.monotonic() - _NCBI_LAST_REQUEST)
        if wait > 0:
            time.sleep(wait)
        _NCBI_LAST_REQUEST = time.monotonic()


def _ncbi_rate_limited(fetch):
    for attempt in range(3):
        _ncbi_pace()
        try:
            return fetch()
        except PublicSourceError as error:
            if not error.retryable or attempt == 2:
                raise
            time.sleep(1 << attempt)


class UrlCache:
    """A small bounded cache of successful answers by URL, for lookups a run repeats (the same DOI or PMID resolved
    again a moment later). Only a value that was returned is stored: a failure is raised past it, never kept as an answer.
    Entries expire, so a long-lived runtime does not serve an hours-old record; callers get their own copy."""

    def __init__(self, capacity, ttl_seconds, clock=time.monotonic):
        self.capacity, self.ttl, self.clock = capacity, ttl_seconds, clock
        self._items = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key):
        with self._lock:
            entry = self._items.get(key)
            if entry is None:
                return None
            if self.clock() - entry[0] > self.ttl:
                del self._items[key]
                return None
            self._items.move_to_end(key)
            return copy.deepcopy(entry[1])

    def put(self, key, value):
        with self._lock:
            self._items[key] = (self.clock(), copy.deepcopy(value))
            self._items.move_to_end(key)
            while len(self._items) > self.capacity:
                self._items.popitem(last=False)


# E-utilities metadata (esearch / esummary JSON) only: the abstract text that a run preserves as a receipt is never served from here.
_NCBI_JSON_CACHE = UrlCache(capacity=128, ttl_seconds=300)


def _ncbi_get_json(url):
    hostname = (urllib.parse.urlsplit(url).hostname or "").casefold()
    if hostname != "eutils.ncbi.nlm.nih.gov":
        return _get_json(url)
    cached = _NCBI_JSON_CACHE.get(url)
    if cached is not None:
        return cached
    # Some NCBI ESummary databases emit literal control characters
    # inside JSON string values. Limit tolerant parsing to the verified
    # NCBI host; all other connectors retain strict RFC JSON parsing.
    value = _ncbi_rate_limited(lambda: _get_json(url, strict_json=False))
    _NCBI_JSON_CACHE.put(url, value)
    return value


def _ncbi_get_text(url):
    hostname = (urllib.parse.urlsplit(url).hostname or "").casefold()
    if hostname != "eutils.ncbi.nlm.nih.gov":
        return _get_text(url)
    return _ncbi_rate_limited(lambda: _get_text(url))


def _source(source_id, title, url, source):
    value = {
        "id": str(source_id),
        "source": source,
        "retrievedAt": _now(),
    }
    # A record without a public link carries no url at all. Emitting an empty or
    # null one invites a citation to a link that leads nowhere.
    if url:
        value["url"] = str(url)
    if title:
        value["title"] = str(title)[:2048]
    return value


def _bounded_text_list(value, limit=1, max_chars=1500):
    if not isinstance(value, list):
        return []
    output = []
    for item in value[:limit]:
        if isinstance(item, str) and item.strip():
            output.append(item.strip()[:max_chars])
    return output


def _text_list_truncated(value, limit=1, max_chars=1500):
    if not isinstance(value, list):
        return False
    text = [item.strip() for item in value if isinstance(item, str) and item.strip()]
    return len(text) > limit or any(len(item) > max_chars for item in text[:limit])


# E-utilities serves the first 9,999 results of a query by `retstart`; beyond that the query has to be narrowed.
PUBMED_REACHABLE_RESULTS = 9999


def _pubmed_outcome(returned, offset, total, limit):
    """How a PubMed search page ended: complete, a page of a larger answer, or cut by what E-utilities will serve."""
    from source_outcome import complete, more_available, no_results, truncated  # lazy: it imports this module
    if returned == 0:
        return no_results(
            reason="no_match" if offset == 0 else "past_the_end",
            how="PubMed matched nothing for this query%s. That is not evidence that no study exists: PubMed needs every word to match, so drop to the two or three core terms, or use the MeSH entry terms (term_normalize mesh=true)."
            % ("" if offset == 0 else " beyond offset %d" % offset),
        )
    seen = offset + returned
    if total is None:
        return complete(returned=seen)
    if seen >= total:
        return complete(returned=seen, total=total)
    if seen >= PUBMED_REACHABLE_RESULTS:
        return truncated(
            kept=seen, limit=PUBMED_REACHABLE_RESULTS, unit="results reachable", total=total,
            how="PubMed serves at most the first %d results of a query; narrow it (dateFrom/dateTo, more specific terms) to reach the other %d." % (PUBMED_REACHABLE_RESULTS, total - seen),
        )
    return more_available(
        returned=seen, total=total, next_arguments={"offset": seen},
        how="%d of %d matching records returned; call again with offset=%d for the next %d. PubMed's relevance order is not stable between pages, so a record can appear on two of them: drop repeats by PMID (evidence_deduplicate)." % (seen, total, seen, limit),
    )


def _pubmed(query, limit, date_from=None, date_to=None, source_name="pubmed", offset=0):
    base = _base("EVIMED_PUBMED_BASE_URL", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils")
    term = query.strip()
    if date_from or date_to:
        start = date_from or "1900-01-01"
        end = date_to or datetime.now(timezone.utc).date().isoformat()
        term = '(%s) AND ("%s"[Date - Publication] : "%s"[Date - Publication])' % (term, start, end)
    params = {"db": "pubmed", "term": term, "retmax": limit, "retmode": "json", "sort": "relevance"}
    if offset:
        params["retstart"] = offset
    search_url = _url(base, "esearch.fcgi", _ncbi_params(params))
    found = _ncbi_get_json(search_url)
    count = _dict(found.get("esearchresult")).get("count")
    total = int(count) if isinstance(count, (str, int)) and str(count).isdigit() else None
    ids = found.get("esearchresult", {}).get("idlist", [])
    if not isinstance(ids, list) or not ids:
        return {
            "summary": "PubMed returned no matching records.",
            "data": {"items": [], "outcome": _pubmed_outcome(0, offset, total, limit), **({"total": total} if total is not None else {})},
            "sources": [],
        }
    ids = [str(item) for item in ids[:limit] if str(item).strip()]
    summary_url = _url(base, "esummary.fcgi", _ncbi_params({"db": "pubmed", "id": ",".join(ids), "retmode": "json"}))
    details = _ncbi_get_json(summary_url).get("result", {})
    items = []
    sources = []
    for pmid in ids:
        record = details.get(pmid)
        if not isinstance(record, dict):
            continue
        title = str(record.get("title") or "Untitled PubMed record").strip()
        article_ids = record.get("articleids") if isinstance(record.get("articleids"), list) else []
        doi = next((str(item.get("value")) for item in article_ids if item.get("idtype") == "doi"), None)
        record_url = "https://pubmed.ncbi.nlm.nih.gov/%s/" % urllib.parse.quote(pmid)
        items.append({
            "id": "PMID:%s" % pmid,
            "pmid": pmid,
            "title": title,
            "journal": record.get("fulljournalname") or record.get("source"),
            "publicationDate": record.get("pubdate"),
            "authors": [item.get("name") for item in record.get("authors", []) if isinstance(item, dict) and item.get("name")],
            **({"doi": doi} if doi else {}),
            "url": record_url,
            # NLM's own classification of the record, for every hit: what lets
            # a run screen by design before it spends a call on the abstract,
            # and what a source-type badge is derived from.
            "publicationTypes": _esummary_publication_types(record),
            "hasAbstract": "Has Abstract" in _list(record.get("attributes")),
        })
        sources.append(_source("PMID:%s" % pmid, title, record_url, source_name))
    return {
        "summary": "Retrieved %d traceable PubMed records%s." % (len(items), (" of %d matching" % total) if total is not None else ""),
        "data": {"items": items, "outcome": _pubmed_outcome(len(items), offset, total, limit), **({"total": total} if total is not None else {})},
        "sources": sources,
    }


def _esummary_publication_types(record):
    return [str(value).strip() for value in _list(record.get("pubtype")) if str(value).strip()][:12]


def _crossref(query, limit):
    base = _base("EVIMED_CROSSREF_BASE_URL", "https://api.crossref.org")
    url = _url(base, "works", {"query.bibliographic": query, "rows": limit, "select": "DOI,title,URL,published,author,type"})
    records = _get_json(url).get("message", {}).get("items", [])
    if not isinstance(records, list):
        records = []
    items = []
    sources = []
    for record in records[:limit]:
        if not isinstance(record, dict):
            continue
        title_value = record.get("title")
        title = title_value[0] if isinstance(title_value, list) and title_value else "Untitled Crossref record"
        doi = str(record.get("DOI") or "").strip()
        record_url = str(record.get("URL") or ("https://doi.org/%s" % doi if doi else url))
        item_id = "DOI:%s" % doi if doi else record_url
        items.append({"id": item_id, "doi": doi or None, "title": title, "url": record_url, "type": record.get("type")})
        sources.append(_source(item_id, title, record_url, "crossref"))
    return {"summary": "Retrieved %d traceable Crossref records." % len(items), "data": {"items": items}, "sources": sources}


# PubTator3 (NIH/NCBI). Two things it gives us that nothing else here does:
# a concept identifier for a free-text term, and literature retrieval addressed
# by a *relation* between two concepts rather than by words that co-occur.
# The upstream `dsh-pubmed` plugin exposes twenty-five tools over the same
# service; what we take is the substance behind two of them, on the two tools
# that already exist (2026-09-15 ruling, ecosystem shortlist §12).
PUBTATOR_RELATION_TYPES = (
    "treat", "cause", "prevent", "inhibit", "stimulate", "interact",
    "drug_interact", "associate", "compare", "cotreat",
    "positive_correlate", "negative_correlate",
)

# `@CHEMICAL_Metformin`, `@DISEASE_Diabetes_Mellitus_Type_2`, `@GENE_1017`.
_PUBTATOR_CONCEPT_RE = re.compile(r"^@[A-Z]+_[A-Za-z0-9_,.:+-]{1,180}$")


def _pubtator_base():
    return _base("EVIMED_PUBTATOR_BASE_URL", "https://www.ncbi.nlm.nih.gov/research/pubtator3-api")


def pubtator3_annotate(term, limit=5):
    """Free text -> PubTator3 concept identifiers. Returns [] when nothing matches.

    Annotation, not normalization: the curated vocabulary still decides the
    preferred term. What this adds is an identifier a later relation query can
    be addressed with, and the MeSH id behind it."""
    text = " ".join(str(term or "").strip().split())
    if not text:
        return []
    url = _url(_pubtator_base(), "entity/autocomplete/", {"query": text[:200], "limit": max(1, min(int(limit), 10))})
    records = _list(_get_json_value(url, accepted=("application/json", "text/json")))
    annotations = []
    for record in records:
        record = _dict(record)
        concept_id = str(record.get("_id") or "").strip()
        if not _PUBTATOR_CONCEPT_RE.match(concept_id):
            continue
        annotation = {
            "conceptId": concept_id,
            "biotype": str(record.get("biotype") or "").strip() or None,
            "name": str(record.get("name") or "").strip() or None,
            "vocabulary": str(record.get("db") or "").strip() or None,
            "vocabularyId": str(record.get("db_id") or "").strip() or None,
        }
        annotations.append({key: value for key, value in annotation.items() if value is not None})
    return annotations[: max(1, min(int(limit), 10))]


def pubtator3_relations(concept_id, relation_type=None, limit=10):
    """Relations PubTator3 records for one concept, with the publication count
    behind each. The count is evidence of how much literature asserts the
    relation; it is not a claim that the relation holds."""
    if not _PUBTATOR_CONCEPT_RE.match(str(concept_id or "")):
        raise PublicSourceError("pubtator_concept_invalid", "A PubTator3 concept identifier looks like @CHEMICAL_Metformin.")
    params = {"e1": concept_id}
    if relation_type:
        if relation_type not in PUBTATOR_RELATION_TYPES:
            raise PublicSourceError("pubtator_relation_invalid", "The relation type is not one PubTator3 records.")
        params["type"] = relation_type
    url = _url(_pubtator_base(), "relations", params)
    rows = []
    for record in _list(_get_json_value(url, accepted=("application/json", "text/json"))):
        record = _dict(record)
        source_id = str(record.get("source") or "").strip()
        target_id = str(record.get("target") or "").strip()
        if not source_id or not target_id:
            continue
        publications = record.get("publications")
        rows.append({
            "type": str(record.get("type") or "").strip(),
            "source": source_id,
            "target": target_id,
            "publications": publications if isinstance(publications, int) else None,
        })
    return rows[: max(1, min(int(limit), 50))]


def pubtator3_relation_literature(subject, relation_type=None, obj=None, limit=10):
    """Literature addressed by a relation between two concepts.

    `relations:<type>|<e1>|<e2>` is PubTator3's own query language; `ANY` is its
    wildcard. Results are bibliographic metadata and carry the same warning
    every other public literature path does."""
    for value in (subject, obj):
        if value is not None and not _PUBTATOR_CONCEPT_RE.match(str(value)):
            raise PublicSourceError("pubtator_concept_invalid", "A PubTator3 concept identifier looks like @CHEMICAL_Metformin.")
    if relation_type is not None and relation_type not in PUBTATOR_RELATION_TYPES:
        raise PublicSourceError("pubtator_relation_invalid", "The relation type is not one PubTator3 records.")
    query = "relations:%s|%s|%s" % (relation_type or "ANY", subject, obj or "ANY")
    url = _url(_pubtator_base(), "search/", {"text": query})
    payload = _dict(_get_json_value(url, accepted=("application/json", "text/json")))
    items = []
    sources = []
    for record in _list(payload.get("results"))[: max(1, min(int(limit), 50))]:
        record = _dict(record)
        pmid = str(record.get("pmid") or record.get("_id") or "").strip()
        if not pmid.isdigit():
            continue
        title = str(record.get("title") or "Untitled PubTator3 record").strip()
        record_url = "https://pubmed.ncbi.nlm.nih.gov/%s/" % urllib.parse.quote(pmid)
        doi = str(record.get("doi") or "").strip()
        authors = [str(item) for item in _list(record.get("authors")) if str(item).strip()]
        items.append({
            "id": "PMID:%s" % pmid,
            "pmid": pmid,
            "title": title,
            "journal": record.get("journal") or None,
            "publicationDate": record.get("meta_date_publication") or None,
            "authors": authors[:20],
            **({"doi": doi} if doi else {}),
            "url": record_url,
        })
        sources.append(_source("PMID:%s" % pmid, title, record_url, "pubtator3"))
    total = payload.get("count")
    return {
        "summary": "Retrieved %d records PubTator3 records the relation `%s` in." % (len(items), query),
        "data": {
            "items": items,
            "relationQuery": query,
            **({"totalMatching": total} if isinstance(total, int) else {}),
        },
        "sources": sources,
    }


def evimed_evidence_configured():
    """Whether this deployment can reach the private evidence API at all.

    Without it every search still fired the first hop at www.evimed.com and
    waited for the failure — a request nobody outside this platform can ever
    have answered, on the critical path of a tool that otherwise works entirely
    from keyless public sources. Refusing up front costs one round trip less and
    says why.
    """
    try:
        return _direct_credential("evimed-evidence") is not None or _gateway_settings() is not None
    except PublicSourceError:
        return False


def _evimed_post(path, body):
    if not evimed_evidence_configured():
        raise PublicSourceError(
            "evimed_evidence_unconfigured",
            "The private EviMed evidence API is not configured for this deployment. "
            "The keyless public sources (PubMed, Europe PMC, ClinicalTrials.gov, openFDA, Crossref, "
            "OpenAlex) remain available and are what this tool falls back to.",
            False,
        )
    url = "%s/%s" % (EVIMED_EVIDENCE_BASE_URL, path.lstrip("/"))
    remaining = _deadline_remaining("The EviMed index")
    if not _EVIMED_INDEX_SLOTS.acquire(timeout=remaining if remaining is not None else _timeout() * 3):
        import source_outcome  # lazy: it imports this module
        raise source_outcome.timed_out(
            "The EviMed index was not asked: %d other requests held it for the whole wait." % EVIMED_INDEX_MAX_CONCURRENT,
            scope="The EviMed index", reason="index_busy", retryable=True,
        )
    try:
        payload = _get_json(
            url,
            method="POST",
            json_body=body,
            credential_profile="evimed-evidence",
        )
    finally:
        _EVIMED_INDEX_SLOTS.release()
    if payload.get("code") != 200 or not isinstance(payload.get("data"), dict):
        raise PublicSourceError(
            "evimed_evidence_invalid_response",
            "EviMed evidence search returned an unsuccessful response.",
            False,
        )
    return payload["data"], url


def _citable_url(value):
    """A record URL in the only form a report may cite, or nothing.

    Citations must be credential-free HTTPS links, so an http:// record URL is
    handed to the caller only to be rejected: a run once cited two of them and
    the whole package was refused, with the agent given no way to tell which of
    its sources were citable. Of 164 records returned in that run, 158 were
    already https and 3 were http on a host that serves https perfectly well.

    Upgrade the scheme rather than dropping the record. A source that genuinely
    cannot be served over https cannot be cited under this contract either way,
    and an https link that fails is visible, where a forbidden http link fails
    the entire report instead.
    """
    text = str(value or "").strip()
    if not text:
        return None
    if text.startswith("https://"):
        return text
    if text.startswith("http://"):
        return "https://" + text[len("http://"):]
    return None


def _evimed_record_url(value, fallback=None):
    """The record's own public URL, or nothing.

    This used to fall back to the API endpoint that returned the record. That
    endpoint is an internal route, so a record without a public link was handed
    to the caller wearing a URL nobody may cite: the reports that quoted it were
    rejected for citing an internal API, and the agent had been given no
    alternative. A record with no public link is better described by its
    identifier than by a link that does not lead to it.
    """
    if isinstance(value, dict):
        for key in ("Pubmed", "pubmed", "evimed", "Semantic Scholar", "Google Scholar", "url"):
            if isinstance(value.get(key), str) and value[key].strip():
                return _citable_url(value[key])
        return next(
            (_citable_url(item) for item in value.values() if _citable_url(item)),
            fallback,
        )
    if isinstance(value, str) and value.strip():
        text = value.strip()
        try:
            decoded = json.loads(text)
        except json.JSONDecodeError:
            return _citable_url(text)
        return _evimed_record_url(decoded, fallback)
    return fallback


def _evimed_empty_warning(label):
    return "EviMed %s search returned no records for this query." % label


# What an EviMed index record may weigh in the merged default of literature_search: one record's abstract
# is up to 12,000 characters and its AI summary 4,000 more, so a dozen of them were ~190K characters of context.
COMPACT_ABSTRACT_CHARS = 800


def _compact_text(value, limit=COMPACT_ABSTRACT_CHARS):
    text = str(value or "")
    return text if len(text) <= limit else text[:limit] + "\u2026"


def _evimed_evidence_records(query, limit, compact=False):
    data, endpoint = _evimed_post("search/api/evidence", {"query": query[:512]})
    records = _list(data.get("paper"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        title = _first_text(record.get("title"), record.get("literatureTitle"))
        record_url = _evimed_record_url(record.get("url"))
        identifier = index_suffix(
            record, ("id", "paperId", "pmid", "doi"),
            title, record.get("journal"), record.get("year"),
            record.get("authors") or record.get("author") or record.get("authorList"), url=record_url,
        )
        item = {
            "id": "EVIMED-PAPER:%s" % identifier,
            "title": title,
            "url": record_url,
            "year": record.get("year"),
            "journal": record.get("journal"),
            "authors": record.get("authors") or record.get("author") or record.get("authorList"),
            "doi": record.get("doi"),
            "pmid": record.get("pmid"),
            "summary": (
                _compact_text(record.get("summary") or record.get("answer"))
                if compact else str(record.get("summary") or record.get("answer") or "")[:4000]
            ),
            "sourceType": "paper",
        }
        items.append({key: value for key, value in item.items() if value not in (None, "", [])})
        sources.append(_source(item["id"], title, record_url, "evimed-evidence-paper"))
    return {
        "status": "warning",
        "summary": "Retrieved %d EviMed evidence records." % len(items),
        "data": {"items": items},
        "sources": sources,
        "warnings": [
            "EviMed search results are evidence candidates; verify the cited primary record before classifying study design, certainty, or outcomes."
        ],
        "next_actions": ["Open the cited primary record and extract only verified fields needed by the assessment."],
    }


# Where an index record really lives, read off its link: the index does not name its source, and "which database did this
# come from" is what a search report has to state. A closed table of hosts; a host not in it stays unnamed.
INDEX_DATABASE_HOSTS = (
    ("cnki.net", "CNKI"), ("cnki.com", "CNKI"), ("wanfangdata.com", "Wanfang"), ("wanfangdata.com.cn", "Wanfang"), ("cqvip.com", "VIP"),
    ("sinomed.ac.cn", "SinoMed"), ("embase.com", "Embase"), ("cochranelibrary.com", "Cochrane Library"),
    ("ncbi.nlm.nih.gov", "PubMed"),
)
# The most one EviMed index query returns: the API has no offset, so `offset` pages within this many.
INDEX_REACHABLE_RESULTS = 100
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


def _index_database(url):
    host = (urllib.parse.urlsplit(str(url or "")).hostname or "").casefold()
    return next((name for suffix, name in INDEX_DATABASE_HOSTS if host == suffix or host.endswith("." + suffix)), None)


def _query_terms(query):
    """The words of a query, by its whitespace: a quoted phrase is one, boolean operators and brackets are none."""
    terms = []
    for quoted, bare in re.findall(r'"([^"]+)"|(\S+)', str(query or "")):
        term = (quoted or bare).strip("()[]{}")
        if term and term.upper() not in ("AND", "OR", "NOT"):
            terms.append(term)
    return terms


def _term_is_present(term, text, folded):
    """Whether one query word is in a record. A word with its own inner capitals (eGFR, HbA1c) is matched as written:
    case is the only thing telling eGFR from EGFR, and an "eGFR" search returned osimertinib papers (2026-11-02)."""
    if any(character.isupper() for character in term[1:]) and any(character.islower() for character in term):
        return term in text
    return term.casefold() in folded


def _terms_found(terms, record):
    text = " ".join(str(_dict(record).get(key) or "") for key in (
        "title", "abstract", "summary", "aiSummary", "conditions", "interventions", "keywords", "journal"
    ))
    folded = text.casefold()
    return sum(1 for term in terms if _term_is_present(term, text, folded))


def _with_query_match(items, query, records):
    """Items (and the records they were cut from, which is what is read) labelled by how many of the query's words each holds, those holding all first, and the tally.

    The index ranks by meaning, so an unrelated record can lead (an "eGFR" query: EGFR lung-cancer papers; a gout query:
    an intrauterine-device trial, 2026-11-02). A translation or a synonym legitimately holds no query word, so nothing
    is dropped: code states what it can check, and the reader of the list judges the rest.
    """
    terms = _query_terms(query)
    if not terms:
        return items, None
    for item, record in zip(items, records):
        item["queryTermsFound"] = "%d/%d" % (_terms_found(terms, record), len(terms))
    ranked = sorted(items, key=lambda item: -int(item["queryTermsFound"].split("/")[0]))
    counts = [int(item["queryTermsFound"].split("/")[0]) for item in ranked]
    return ranked, {
        "terms": terms,
        "allTerms": sum(1 for count in counts if count == len(terms)),
        "someTerms": sum(1 for count in counts if 0 < count < len(terms)),
        "noTerm": sum(1 for count in counts if count == 0),
    }


def _index_noise_warning(match):
    if not match or not match["noTerm"]:
        return None
    return (
        "%d of these records hold none of the query's words. The index ranks by meaning: each may be a translation or a synonym, "
        "or simply off topic, so read its title before counting it, and do not read a list of them as coverage of the question."
        % match["noTerm"]
    )


def _language_mismatch(record, language):
    """A record the index labelled with a language its title is not in: `language: "zh"` also returned English records
    from CNKI's foreign-literature mirror (2026-11-02). The title's script is the check; no words are judged."""
    title = _first_text(_dict(record).get("title"))
    if language == "zh":
        return bool(title) and not _CJK_RE.search(title)
    if language == "en":
        return bool(_CJK_RE.search(title or ""))
    return False


def _evimed_literature_records(arguments, compact=False):
    """The EviMed index's literature records. `compact` (the merged default of literature_search, and `databases:
    ["internal"]` unless `fullRecords` is set): abstracts cut to COMPACT_ABSTRACT_CHARS, no AI summary, and the record's own
    DOI/PMID when it carries them (what the merge matches on). `offset` pages within what the one query can return."""
    limit = min(arguments.get("limit", 10), 100)
    offset = int(arguments.get("offset") or 0)
    # Look ahead even on page one. A full page without a total cannot certify exhaustion.
    candidate_count = min(offset + limit + 1, INDEX_REACHABLE_RESULTS)
    body = {"query": arguments["query"][:512], "count": candidate_count}
    field_map = {
        "articleTypes": "articleTypes",
        "hasPdf": "hasPdf",
        "language": "language",
        "minImpactFactor": "minImpactFactor",
        "maxImpactFactor": "maxImpactFactor",
        "journalTiers": "journalTiers",
    }
    for source_name, target_name in field_map.items():
        value = arguments.get(source_name)
        if value not in (None, "", []):
            body[target_name] = value
    for source_name, target_name in (("dateFrom", "startYear"), ("dateTo", "endYear")):
        value = arguments.get(source_name)
        if isinstance(value, str) and len(value) >= 4:
            body[target_name] = int(value[:4])
    data, endpoint = _evimed_post("review/api/literature", body)
    answered = _list(data.get("list"))
    records = answered
    wrong_language = [record for record in records if _language_mismatch(record, arguments.get("language"))]
    records = [record for record in records if not _language_mismatch(record, arguments.get("language"))]
    groups, identity_labels = literature_identity.group([
        _record_identity({**_dict(record), "url": _evimed_record_url(_dict(record).get("url"))}) for record in records
    ])
    duplicates = len(records) - len(groups)
    kept_at = [members[0] for members in groups]

    def item_id(index):
        record = _dict(records[index])
        record_url = _evimed_record_url(record.get("url"))
        return "EVIMED-LITERATURE:" + index_suffix(
            record, ("id",), record.get("title"), record.get("journal"), record.get("year"),
            record.get("authors"), record.get("doi"), record.get("pmid"), url=record_url,
        )

    page_positions = list(range(len(groups)))[offset:offset + limit]
    items, sources, ambiguous = [], [], 0
    for position in page_positions:
        record = _dict(records[kept_at[position]])
        title = _first_text(record.get("title"))
        record_url = _evimed_record_url(record.get("url"))
        journal = record.get("journal")
        item = {
            "id": item_id(kept_at[position]),
            "title": title,
            "url": record_url,
            "database": _index_database(record_url),
            "authors": record.get("authors"),
            "abstract": _compact_text(record.get("abstract")) if compact else str(record.get("abstract") or "")[:12000],
            "journal": None if str(journal or "").strip().casefold() == "unknown" else journal,
            "year": record.get("year"),
            "impactFactor": record.get("impactFactor"),
            "studyType": record.get("studyType"),
            "language": record.get("language"),
            "aiSummary": None if compact else str(record.get("aiSummary") or "")[:4000],
            "coreJournals": record.get("coreJournals"),
        }
        if compact:
            for key in ("doi", "pmid"):
                if isinstance(record.get(key), (str, int)) and str(record.get(key)).strip():
                    item[key] = str(record.get(key)).strip()
        label = identity_labels.get(kept_at[position])
        if label:
            item["identityCheck"] = _identity_check(label["status"], [item_id(other) for other in label["with"]])
            ambiguous += 1
        items.append({key: value for key, value in item.items() if value not in (None, "", [])})
        sources.append(_source(item["id"], title, record_url, "evimed-literature"))
    page = [records[kept_at[position]] for position in page_positions]
    items, match = _with_query_match(items, arguments["query"], page)
    noise = _index_noise_warning(match)
    return {
        "status": "warning",
        "summary": "Retrieved %d traceable EviMed literature records." % len(items),
        "data": {
            "items": items, "total": data.get("total"),
            **({"queryMatch": match} if match else {}),
            **({"excludedForLanguage": len(wrong_language)} if wrong_language else {}),
            **({"duplicatesDropped": duplicates} if duplicates else {}),
            **({"identityChecks": ambiguous} if ambiguous else {}),
            "outcome": _index_outcome(
                len(items), offset, len(groups), answered=len(answered), asked=candidate_count, index_total=data.get("total"),
            ),
        },
        "sources": sources,
        "warnings": [
            *([noise] if noise else []),
            *([_IDENTITY_CHECK_WARNING % ambiguous] if ambiguous else []),
        ],
        "next_actions": [
            "AI summaries and indexed metadata are discovery aids. Open the primary record and verify the study design, population, outcomes, and effect estimates.",
        ],
    }


def _index_outcome(returned, offset, held, *, answered, asked, index_total=None):
    """How a page of the index ended.

    `held` is how many distinct records this answer kept, `answered` how many the index sent for the `asked` count,
    and `index_total` the index's own count of matches when it states one (counted before duplicates and the
    language check). One query reaches at most INDEX_REACHABLE_RESULTS records: past that nothing is "complete"
    unless the index's own total says so, and the answer says what it could not reach (audit 2026-12-12: a full
    page of 100 with a total of 250 was reported complete)."""
    from source_outcome import complete, more_available, no_results, truncated  # lazy: it imports this module
    total = index_total if isinstance(index_total, int) and not isinstance(index_total, bool) and index_total >= 0 else None
    more_exists = total > answered if total is not None else answered >= asked
    if returned == 0 and not more_exists:
        return no_results(
            reason="no_match" if offset == 0 else "past_the_end",
            how="The EviMed index returned nothing here. That is not evidence that no study exists: try one or two core words, or the other language.",
            **({"indexTotal": total} if total is not None and offset == 0 else {}),
        )
    seen = min(held, offset + returned)
    # An offset into the deduplicated prefix cannot progress if this page was empty.
    if held > seen or (returned and more_exists and answered >= asked and asked < INDEX_REACHABLE_RESULTS):
        return more_available(
            returned=seen, total=None, next_arguments={"offset": seen, "databases": ["internal"]},
            how="%d records read; call again with offset=%d and databases [\"internal\"] for the next ones, up to the first %d this query can reach." % (seen, seen, INDEX_REACHABLE_RESULTS),
            **({"indexTotal": total} if total is not None else {}),
        )
    if more_exists:
        return truncated(
            kept=seen, limit=INDEX_REACHABLE_RESULTS, unit="results reachable",
            how=(
                "The EviMed index returned %d raw records%s. Coverage is incomplete or unknown. Narrow the query "
                "(more specific words, a date range, a language or an article type) to reach the rest."
                % (answered, " of the %d it reports" % total if total is not None else "")
            ),
            **({"indexTotal": total} if total is not None else {}),
        )
    return complete(returned=seen, **({"indexTotal": total} if total is not None else {}))



# The same capture every preserving tool writes: content-addressed, published
# once, with its digests beside it. A second copy of "write into the managed
# workspace safely" is a second place for that rule to drift.
from immutable_capture import managed_workspace, preserve
import source_types


def _with_sidecar(artifacts, record):
    """A capture's artifacts plus `source.json`, what the text is (C8)."""
    sidecar = source_types.sidecar(record)
    return {**artifacts, sidecar[0]: sidecar[1]} if sidecar else artifacts


def _preserve_guideline_text(identifier, title, record):
    """Write a guideline's own prose into the workspace, so a claim can quote it.

    The gate binds a claim to a *preserved artifact* and checks the quote is in
    it verbatim. Until now nothing in the EviMed connectors wrote one: only
    the official-page tool (now `web_read`) and `open_access_fulltext` did. So every guideline this
    deployment retrieved -- including its full text, which the upstream returns
    -- could be cited by number and never carry a verified claim.

    That is the measured ceiling on three real runs: the number of references
    able to carry a claim equalled the number of preserved full texts exactly
    (3, 3 and 1), and 12 of 15, 6 of 9 and 29 of 30 references could not.

    Returns `{"path", "sha256"}` for the preserved file, or None when the
    record carries no prose worth preserving. Failure to write is never fatal:
    a retrieval that still returned records must not be turned into an error by
    a disk problem.

    Written as an immutable capture, like official pages and open-access full
    texts, and reported with its digest. It used to be one overwritable file
    per guideline id with no digest: the control plane accepts a cited source
    only from a tool that reported the bytes' sha256, so every package quoting
    a guideline was refused (nine of twelve v8 ablation cells, 2026-09-16), and
    a later retrieval of the same guideline in another mode replaced the bytes
    an earlier citation had been checked against.
    """
    body = str(record.get("fullText") or "").strip()
    if not body:
        blocks = [str(_dict(block).get("text") or "").strip() for block in _list(record.get("blocks"))]
        body = "\n\n".join(text for text in blocks if text)
    if len(body) < 200:
        return None
    try:
        workspace = managed_workspace()
        header = "# %s\n\n" % (title or identifier)
        meta = "".join(
            "- %s: %s\n" % (label, record.get(key))
            for label, key in (("Publisher", "publisher"), ("Year", "year"), ("Published", "publicationDate"))
            if record.get(key)
        )
        payload = ("%s%s\n%s\n" % (header, meta, body)).encode("utf-8")
        artifacts = _with_sidecar({"guideline.md": payload}, {
            "id": "EVIMED-GUIDE:%s" % identifier, "title": title or identifier,
            "url": _evimed_record_url(record.get("url")), "tool": "guideline_search", "source": "evimed-guideline",
        })
        paths = preserve(workspace, Path(".evimed-sources") / "evimed-guidelines" / guideline_capture_key(identifier), artifacts)
        return {"path": paths["guideline.md"], "sha256": hashlib.sha256(payload).hexdigest()}
    except Exception:
        # isolated: evimed_guideline_preservation_failures_total
        return None

# The EviMed index timed out on 3 of 10 live guideline calls and its text-block endpoint timed out too (2026-11-04): a slow answer is common and a
# second ask usually gets it. One more ask, after a short pause, and no more: a refusal (HTTP 4xx), a missing key or an unreadable answer is not asked again.
EVIMED_RETRY_PAUSE_SECONDS = 0.5


def _evimed_post_retrying(path, body):
    """`_evimed_post`, asked once more when the index timed out, could not be reached or answered 429/5xx. A second failure is the error, marked
    `retried` so the answer can say the call was made twice."""
    try:
        return _evimed_post(path, body)
    except PublicSourceError as error:
        if not error.retryable or error.code not in ("public_source_unavailable", "public_source_http_error"):
            raise
    time.sleep(EVIMED_RETRY_PAUSE_SECONDS)
    try:
        return _evimed_post(path, body)
    except PublicSourceError as error:
        error.retried = True
        raise


def _evimed_guidelines(arguments):
    mode = arguments.get("mode", "records")
    body = {"query": arguments["query"][:512]}
    if arguments.get("language"):
        body["language"] = arguments["language"]
    for name in ("startYear", "endYear"):
        if arguments.get(name) is not None:
            body[name] = arguments[name]
    publisher = arguments.get("publisher") or arguments.get("jurisdiction")
    if publisher:
        body["publisher" if mode == "blocks" else "publishers"] = publisher if mode == "blocks" else [publisher]
    if mode == "blocks":
        data, endpoint = _evimed_post_retrying("review/api/guide-block", body)
        records = _list(data.get("guides"))
        limit = min(arguments.get("limit", 10), 100)
    else:
        limit = min(arguments.get("limit", 10), 100)
        body["count"] = limit
        data, endpoint = _evimed_post_retrying("review/api/guide", body)
        records = _list(data.get("list"))
    items, sources, artifact_sha256s = [], [], {}
    for value in records[:limit]:
        record = _dict(value)
        title = _first_text(record.get("title"))
        record_url = _evimed_record_url(record.get("url"))
        publisher = record.get("publisher") or record.get("formulator")
        identifier = index_suffix(
            record, ("guideId", "id"), title, publisher,
            record.get("year") or str(record.get("publicationDate") or "")[:4], url=record_url,
        )
        item = {
            "id": "EVIMED-GUIDE:%s" % identifier,
            "title": title,
            "url": record_url,
            "year": record.get("year"),
            "publisher": publisher,
            "summary": str(record.get("summary") or record.get("introduction") or "")[:4000],
            "jurisdiction": record.get("jurisdiction") or record.get("region") or record.get("country"),
            "language": record.get("language"),
            "publicationDate": record.get("publicationDate"),
            "blocks": _bounded_text_list(record.get("blocks"), limit=10, max_chars=4000),
            "rerankScore": record.get("rerankScore"),
            "rerankRank": record.get("rerankRank"),
        }
        captured = _preserve_guideline_text(identifier, title, record)
        if captured:
            item["artifactPath"] = captured["path"]
            artifact_sha256s[captured["path"]] = captured["sha256"]
        items.append({key: value for key, value in item.items() if value not in (None, "", [])})
        source = _source(item["id"], title, record_url, "evimed-guideline")
        if captured:
            source["artifactPath"] = captured["path"]
        sources.append(source)
    preserved = [item["artifactPath"] for item in items if item.get("artifactPath")]
    return {
        "status": "warning",
        "summary": "Retrieved %d traceable EviMed guideline candidates (%d with preserved text)." % (len(items), len(preserved)),
        "data": {
            "artifactSha256s": artifact_sha256s,
            "items": items,
            "total": data.get("total"),
            "keywords": data.get("keywords") if mode == "blocks" else None,
            "enrichedQuery": data.get("enrichedQuery") if mode == "blocks" else None,
            "requestedJurisdiction": arguments.get("jurisdiction"),
        },
        "artifacts": list(artifact_sha256s),
        "sources": sources,
        "warnings": [
            "Verify the guideline version, issuing body, jurisdiction, and original recommendation context before use.",
        ],
        "next_actions": ["Open the original guideline and verify the relevant recommendation text and version."],
    }


def _evimed_trial_records(arguments):
    limit = min(arguments.get("limit", 10), 100)
    body = {
        "query": arguments["query"][:512],
        "count": limit,
        "registry": arguments.get("registry", 1),
    }
    for name in ("startYear", "endYear", "status", "phase", "studyType", "hasArticles", "source", "minSampleSize", "maxSampleSize"):
        value = arguments.get(name)
        if value not in (None, "", []):
            body[name] = value
    if arguments.get("recruitmentStatus") and "status" not in body:
        body["status"] = [arguments["recruitmentStatus"]]
    data, endpoint = _evimed_post("review/api/clinical-trial", body)
    records = _list(data.get("list"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        title = _first_text(record.get("title"))
        record_url = _citable_url(_first_text(record.get("url")))
        identifier = index_suffix(
            record, ("registrationNo", "cochraneId"), title, record.get("primarySponsor"),
            record.get("registrationDate") or record.get("year"), record.get("journal"), url=record_url,
        )
        item = {
            "id": identifier,
            "title": title,
            "url": record_url,
            "status": record.get("status"),
            "registrationDate": record.get("registrationDate"),
            "phase": record.get("phase"),
            "sampleSize": record.get("sampleSize"),
            "studyType": record.get("studyType") or record.get("publicationType"),
            "conditions": record.get("conditions"),
            "primarySponsor": record.get("primarySponsor"),
            "interventions": record.get("interventions"),
            "year": record.get("year"),
            "journal": record.get("journal"),
            "registry": body["registry"],
        }
        items.append({key: value for key, value in item.items() if value not in (None, "", [])})
        sources.append(_source(identifier, title, record_url, "evimed-clinical-trial"))
    result = {
        "summary": "Retrieved %d traceable EviMed trial records." % len(items),
        "data": {"items": items, "total": data.get("total"), "registry": body["registry"]},
        "sources": sources,
    }
    return result


def patent(arguments):
    limit = min(arguments.get("limit", 10), 100)
    data, endpoint = _evimed_post("review/api/patent", {"query": arguments["query"][:512], "count": limit})
    items, sources = [], []
    for value in _list(data.get("list"))[:limit]:
        record = _dict(value)
        title = _first_text(record.get("title"), record.get("patentNumber"))
        record_url = _citable_url(_first_text(record.get("url")))
        identifier = index_suffix(
            record, ("id", "patentNumber"), title, record.get("patentee"), record.get("applicationDate"),
            record.get("announcementDate"), record.get("source"), url=record_url,
        )
        item = {
            "id": "EVIMED-PATENT:%s" % identifier,
            "title": title,
            "url": record_url,
            "patentNumber": record.get("patentNumber"),
            "patentType": record.get("patentType"),
            "abstract": str(record.get("patentAbstract") or "")[:12000],
            "patentee": record.get("patentee"),
            "designers": record.get("designer"),
            "applicationDate": record.get("applicationDate"),
            "announcementDate": record.get("announcementDate"),
            "source": record.get("source"),
            "claims": record.get("claims"),
        }
        items.append({key: value for key, value in item.items() if value not in (None, "", [])})
        sources.append(_source(item["id"], title, record_url, "evimed-patent"))
    return {
        "status": "warning",
        "summary": "Retrieved %d traceable EviMed patent records." % len(items),
        "data": {"items": items, "total": data.get("total")},
        "sources": sources,
        "warnings": ["Patent records describe claims and filings, not clinical efficacy, safety, approval, or freedom to operate."],
        "next_actions": ["Review the complete patent family and obtain qualified legal analysis before making an IP decision."],
    }


def _evimed_instruction_records(arguments):
    limit = min(arguments.get("limit", 3), 50)
    query = " ".join(
        value.strip()
        for value in (arguments["drug"], arguments.get("product", ""))
        if isinstance(value, str) and value.strip()
    )
    data, endpoint = _evimed_post(
        "review/api/instruction",
        {"query": query[:512], "count": limit},
    )
    registry_labels = jurisdictions.REGISTRY_LABELS
    requested = str(arguments.get("jurisdiction") or "").strip()
    key = jurisdictions.registry_key(requested)
    selected = [key] if key else ([] if requested else list(registry_labels))
    items, sources = [], []
    field_map = {
        "tradeNames": "tradeNames",
        "genericNames": "genericNames",
        "englishName": "englishName",
        "indication": "indicationsAndUsage",
        "pharmacologyAndIndication": "pharmacologyAndIndication",
        "enterpriseName": "manufacturer",
        "specifications": "specifications",
        "revisionDate": "revisionDate",
        "approvalDates": "approvalDates",
        "boxedWarning": "boxedWarnings",
        "contraindications": "contraindications",
        "precautions": "precautions",
        "adverseReactions": "adverseReactions",
        "warningsMarks": "warnings",
        "drugInteractions": "drugInteractions",
        "useInPregLact": "pregnancyLactationUse",
        "useInChildren": "pediatricUse",
        "useInElderly": "elderlyUse",
        "storage": "storage",
    }
    for registry in selected:
        for value in _list(data.get(registry)):
            if len(items) >= limit:
                break
            record = _dict(value)
            title = _first_text(record.get("tradeNames"), record.get("genericNames"), record.get("englishName"), arguments["drug"])
            record_url = _citable_url(_first_text(record.get("url"), record.get("pdfUrl")))
            identifier = index_suffix(
                record, ("id",), registry, record.get("tradeNames"), record.get("genericNames"),
                record.get("englishName"), record.get("enterpriseName"), record.get("specifications"),
                record.get("approvalNumber"), record.get("revisionDate"), record.get("approvalDates"), url=record_url,
            )
            item = {
                "id": "EVIMED-LABEL:%s" % identifier,
                "title": title,
                "url": record_url,
                "jurisdiction": registry_labels[registry],
                "registry": registry.upper(),
                "sourceStatus": "EviMed indexed label candidate; official-current verification required",
            }
            for source_field, target_field in field_map.items():
                value = record.get(source_field)
                if value not in (None, "", []):
                    item[target_field] = value[:4000] if isinstance(value, str) else value
            items.append(item)
            sources.append(_source(item["id"], title, record_url, "evimed-%s-label" % registry))
    warnings = [
        "EviMed label search is an indexed evidence source, not proof that the retrieved copy is the current official label."
    ]
    next_actions = ["Verify the exact product, approval number, revision date, and content against the current official regulator or institution copy."]
    if requested and not selected:
        warnings.append("The requested jurisdiction is not mapped to an EviMed regulator collection.")
    return {
        "status": "warning",
        "summary": "Retrieved %d traceable EviMed label candidates." % len(items),
        "data": {"items": items, "requestedJurisdiction": requested or None},
        "sources": sources,
        "warnings": warnings,
        "next_actions": next_actions,
    }


def _bibliographic_metadata_only(result):
    """A public literature page: what a title cannot establish is a standing fact of the page, not a warning.

    Every successful PubMed search used to carry `status: "warning"` for it (64 of 64 calls in one run, 2026-11-02), so
    the status said nothing; a warning here now means something happened to this call. The sentence is a next action.
    """
    return {
        **result,
        "status": "warning",
        "warnings": _list(result.get("warnings")),
        "next_actions": [
            BIBLIOGRAPHIC_LIMIT,
            "Retrieve and review the abstract or full text before classifying study design or summarizing findings: "
            "literature_search with pmids=[...] returns and preserves the abstracts of the PubMed records you keep.",
        ],
    }


def _settled(result):
    """A result's status from what it holds: `warning` only when something was said about this call."""
    if isinstance(result, dict) and result.get("status") in ("success", "warning") and "warnings" in result:
        if _list(result.get("warnings")):
            result["status"] = "warning"
        else:
            result.pop("warnings")
            result["status"] = "success"
    return result


BIBLIOGRAPHIC_LIMIT = (
    "Public literature results contain bibliographic metadata only; titles do not establish study design, evidence level, outcomes, effect estimates, or causality."
)


def _note_left_out(result, left_out):
    """A result that went on without a source nobody configured says so.

    Every tool that falls back from the EviMed evidence API to a public source
    used to report it as "EviMed evidence search was unavailable: Public source
    returned HTTP 503", which names neither the source nor the cure. The
    warning now carries the plain statement (`SourceNotConfigured`), and this
    adds the two places that act on it: `data.notConfigured`, the closed list
    of connector ids the run ledger reads to offer the researcher the form, and
    the next actions that tell the model to go on and to say what was left out.
    """
    if not left_out or not isinstance(result, dict):
        return result
    by_connector = {}
    for error in left_out:
        by_connector.setdefault(error.connector, error)
    data = result.get("data")
    if isinstance(data, dict):
        result["data"] = {**data, "notConfigured": list(by_connector)}
    actions = list(result.get("next_actions") or [])
    for error in by_connector.values():
        actions.extend(action for action in error.next_actions() if action not in actions)
    result["next_actions"] = actions
    return result


def literature(arguments):
    left_out = []
    return _note_left_out(_settled(_literature(arguments, left_out)), left_out)


def _literature(arguments, left_out):
    # Addressed by PMIDs: the abstracts of records a run has already found and
    # decided to keep. Answered from PubMed whatever else is configured, because
    # no keyword search can return a named set of records.
    if arguments.get("pmids"):
        return pubmed_abstracts(arguments["pmids"])
    # Optional since `pmids` and `relation` address records without words; the
    # server refuses a call that carries none of the three.
    query = arguments.get("query") or ""
    limit = arguments.get("limit", 10)
    # A relation query is addressed by concept identifiers, not by words, so no
    # keyword database can serve it and there is nothing to fall back to. It
    # answers the question keyword search cannot: which papers assert that this
    # drug treats this disease, as opposed to which papers mention both.
    relation = _dict(arguments.get("relation")) if arguments.get("relation") else None
    if relation:
        result = _bibliographic_metadata_only(pubtator3_relation_literature(
            relation.get("subject"),
            relation.get("type"),
            relation.get("object"),
            limit,
        ))
        # Measured against the live API: `relations:...|A|B AND <words>` returns
        # zero rather than filtering, so the two cannot be combined. Saying so
        # is what stops a run reading a relation result as if its query had
        # narrowed it.
        result["warnings"].append(
            "Retrieval was addressed by the relation alone; the free-text query was not sent, because PubTator3 does not combine the two."
        )
        return result
    databases = arguments.get("databases") or ["internal", "pubmed"]
    offset = int(arguments.get("offset") or 0)
    if offset and "internal" in databases and "pubmed" in databases:
        # A continuation of the merged default pages PubMed's own list: answering page two from another
        # ranking would repeat or skip records. The index alone pages itself (below).
        databases = [name for name in databases if name != "internal"] or ["pubmed"]
        paging_note = "offset pages PubMed's own result list; the EviMed index was not asked. databases [\"internal\"] pages the index."
    else:
        paging_note = None
    if "internal" in databases and "pubmed" in databases:
        # The default, and the same as asking for both by name.
        return _literature_merged(arguments, left_out, query, limit)
    if "internal" in databases:
        # The EviMed index alone; PubMed only when the index cannot answer. Compact unless the whole
        # payload is asked for: twenty full records were about 50 KB, past what a tool result keeps inline.
        result, evimed_warning = _evimed_index_literature(
            arguments, left_out, query, limit, compact=not arguments.get("fullRecords")
        )
        if result is not None:
            return result
        fallback = _pubmed(query, limit, arguments.get("dateFrom"), arguments.get("dateTo"))
        fallback = _bibliographic_metadata_only(fallback)
        fallback["warnings"].insert(0, evimed_warning)
        return fallback
    if "pubmed" in databases:
        result = _pubmed(query, limit, arguments.get("dateFrom"), arguments.get("dateTo"), offset=offset)
    else:
        result = _crossref(query, limit)
    result = _bibliographic_metadata_only(result)
    if paging_note:
        result["warnings"].append(paging_note)
    return result


def _evimed_index_literature(arguments, left_out, query, limit, compact=False):
    """Ask the EviMed index for literature: `(result, None)` when it answered, else `(None, why)`.

    The documented endpoint first, then the legacy evidence endpoint when it failed for a reason other than
    nobody having configured it. A documented answer with no records still comes back as `(result, why)`,
    so a caller that wants the empty answer itself (the index alone) and one that goes on to PubMed (the
    merged default) both have it.
    """
    try:
        result = _evimed_literature_records(arguments, compact=compact)
        return result, (None if result.get("data", {}).get("items") else _evimed_empty_warning("literature"))
    except PublicSourceError as error:
        legacy_error = None
        if isinstance(error, SourceNotConfigured):
            # Nobody configured it. The legacy endpoint is the same API
            # behind the same key, so it would only be refused the same way:
            # go straight to what is available and say what was left out.
            left_out.append(error)
            return None, "%s PubMed records are returned instead." % error
        try:
            legacy = _evimed_evidence_records(query, limit, compact=compact)
            if legacy.get("data", {}).get("items"):
                legacy["warnings"].insert(0, "The documented EviMed literature endpoint was unavailable: %s" % error)
                return legacy, None
        except PublicSourceError as fallback_error:
            legacy_error = fallback_error
        # Both rungs failed, and only the first one used to be reported. A
        # run was told "EviMed was unavailable" and could not tell that the
        # fallback had failed too, which is what decides whether the gap is
        # worth retrying.
        return None, "EviMed evidence search was unavailable: %s%s" % (
            error,
            (" The legacy endpoint also failed: %s" % legacy_error) if legacy_error is not None else "",
        )


# Which records are one publication is decided in `literature_identity` (pure, order-free): an identifier both
# carry decides, a title joins only what no identifier contradicts, and an ambiguous record is kept and labelled.
_record_identity = literature_identity.identity


def _identity_check(status, with_ids):
    """The label an ambiguous record carries: `unresolved` (its title fits several publications that disagree) or
    `conflict` (it shares a title or an identifier with a record whose other identifier contradicts it)."""
    return {"status": status, "with": sorted({str(value) for value in with_ids})}


_IDENTITY_CHECK_WARNING = (
    "%d record(s) carry identityCheck: their title or identifiers match more than one publication that disagree "
    "with each other, so none was dropped as a duplicate. Read the records it names and keep the right one."
)


def _literature_merged(arguments, left_out, query, limit):
    """The default of literature_search: PubMed's Best Match list, then what only the EviMed index adds.

    Measured on a 34-minute clinical review (2026-10-28): the old default asked PubMed only when the EviMed
    index returned nothing, the index's loosely ranked records were what the run got, and each of them
    carried up to 16,000 characters of abstract and AI summary. PubMed leads now, the index's records follow
    without the ones PubMed already returned, and an index record is compact. Either side failing returns
    the other with the reason; both failing is PubMed's error.
    """
    pubmed, pubmed_error = None, None
    try:
        pubmed = _pubmed(query, limit, arguments.get("dateFrom"), arguments.get("dateTo"))
    except PublicSourceError as error:
        pubmed_error = error
    index, index_note = _evimed_index_literature(arguments, left_out, query, limit, compact=True)
    index_items = _list(_dict(_dict(index).get("data")).get("items")) if index is not None else []
    if pubmed_error is not None:
        if not index_items:
            raise pubmed_error
        if isinstance(pubmed_error, SourceNotConfigured):
            left_out.append(pubmed_error)
        index["warnings"] = [
            "PubMed was unavailable: %s Only the EviMed index's records are returned." % pubmed_error,
            *_list(index.get("warnings")),
        ]
        index["next_actions"] = [_COMPACT_INDEX_WARNING, *_list(index.get("next_actions"))]
        return index
    result = _bibliographic_metadata_only(pubmed)
    if not index_items:
        if index_note:
            result["warnings"].insert(0, index_note)
        return result
    pubmed_items = _list(_dict(result.get("data")).get("items"))
    held = [_record_identity(item) for item in pubmed_items]
    kept, dropped, ambiguous = [], 0, 0
    for item in index_items:
        verdict, which = literature_identity.match(_record_identity(item), held)
        if verdict == "same":
            dropped += 1
            continue
        if verdict == "unresolved" and isinstance(item, dict):
            # Its title fits several PubMed records with different identifiers: which one it is, nobody here knows.
            item = {**item, "identityCheck": _identity_check("unresolved", [
                str(_dict(pubmed_items[index]).get("id")) for index in which
            ] + _list(_dict(item.get("identityCheck")).get("with")))}
        if isinstance(item, dict) and item.get("identityCheck"):
            ambiguous += 1
        kept.append(item)
    kept_ids = {str(item.get("id")) for item in kept if isinstance(item, dict)}
    result["data"] = {**_dict(result.get("data")), "items": pubmed_items + kept}
    result["sources"] = _list(result.get("sources")) + [
        source for source in _list(index.get("sources")) if str(_dict(source).get("id")) in kept_ids
    ]
    if index["data"].get("queryMatch"):
        result["data"]["indexQueryMatch"] = index["data"]["queryMatch"]
    result["summary"] = (
        "Retrieved %d PubMed records (Best Match, listed first) and %d more from the EviMed index; %d index records PubMed also returned were dropped as duplicates."
        % (len(pubmed_items), len(kept), dropped)
    )
    if ambiguous:
        result["data"]["identityChecks"] = ambiguous
    result["warnings"] = [
        *result["warnings"],
        *([_IDENTITY_CHECK_WARNING % ambiguous] if ambiguous else []),
        *(warning_text for warning_text in _list(index.get("warnings"))
          if warning_text not in result["warnings"]
          and warning_text != _IDENTITY_CHECK_WARNING % _dict(index.get("data")).get("identityChecks", 0)),
    ]
    result["next_actions"] = [_COMPACT_INDEX_WARNING] + result["next_actions"] + [
        action for action in _list(index.get("next_actions")) if action not in result["next_actions"]
    ]
    return result


_COMPACT_INDEX_WARNING = (
    "EviMed index records here are compact: the abstract is cut to %d characters and the AI summary is left out. "
    "Read a record whole from its url, or fetch the abstracts of the PubMed records you keep with literature_search pmids=[...] "
    "(preserved and quotable); databases: [\"internal\"] with fullRecords: true returns the index's whole payload." % COMPACT_ABSTRACT_CHARS
)


def guideline(arguments):
    left_out = []
    return _note_left_out(_guideline(arguments, left_out), left_out)


def _guideline(arguments, left_out):
    try:
        result = _evimed_guidelines(arguments)
        if result.get("data", {}).get("items"):
            return result
        evimed_warning = _evimed_empty_warning("guideline")
    except PublicSourceError as error:
        if isinstance(error, SourceNotConfigured):
            left_out.append(error)
            evimed_warning = "%s PubMed guideline records are returned instead." % error
        else:
            # A failed index is a status, not the end of the turn: the PubMed guideline records below stand in, and the answer says which it was.
            evimed_warning = "EviMed guideline %s was unavailable%s: %s. PubMed guideline records are returned instead%s." % (
                "text blocks" if arguments.get("mode") == "blocks" else "search",
                " after one retry" if getattr(error, "retried", False) else "", error,
                " (records, not guideline passages)" if arguments.get("mode") == "blocks" else "")
    query = arguments["query"]
    if arguments.get("jurisdiction"):
        query = "%s AND %s" % (query, arguments["jurisdiction"])
    query = "(%s) AND (guideline[Publication Type] OR practice guideline[Publication Type])" % query
    fallback = _bibliographic_metadata_only(
        _pubmed(query, arguments.get("limit", 10), source_name="pubmed-guideline")
    )
    fallback["warnings"].insert(0, evimed_warning)
    return fallback


def trials(arguments):
    left_out = []
    return _note_left_out(_trials(arguments, left_out), left_out)


TRIAL_REGISTRY_NAMES = {0: "ChiCTR", 1: "ClinicalTrials.gov", 2: "Cochrane CENTRAL"}
_OTHER_REGISTRIES = "This asked ClinicalTrials.gov only. registry 0 is ChiCTR (Chinese words); registry 2 is Cochrane CENTRAL (English words)."
# How many words of a query a named registry is asked one at a time, and how many records each word brings back.
TRIAL_TERM_FANOUT = 4
TRIAL_TERM_CANDIDATES = 50


def _trial_terms_to_ask(query):
    """The longest words of a query, at most TRIAL_TERM_FANOUT; the rest still count when the records are compared."""
    terms = _query_terms(query)
    return sorted(terms, key=len, reverse=True)[:TRIAL_TERM_FANOUT], terms


def _named_registry_records(arguments, registry):
    """A registry asked by name: the whole query, then word by word when it refused or found nothing.

    Measured through the platform on 2026-11-02: ChiCTR answered eight multi-word Chinese queries with HTTP 400 six times
    and nothing twice, while 「痛风」 alone returned ten records; CENTRAL returned nothing for five of eight long English
    queries with records in it. So the words are asked one by one and compared here. A record holding every word comes
    first, the ones holding some follow, and each says which it is.
    """
    whole_error, whole = None, None
    try:
        whole = _evimed_trial_records(arguments)
        if whole.get("data", {}).get("items"):
            return whole
    except SourceNotConfigured:
        raise
    except PublicSourceError as error:
        if error.retryable:
            raise
        whole_error = error
    asked, terms = _trial_terms_to_ask(arguments["query"])
    if len(terms) < 2:
        if whole_error is not None:
            raise whole_error
        return whole
    merged, order, failures, outage = {}, [], [], False
    for term in asked:
        try:
            page = _evimed_trial_records({**arguments, "query": term, "limit": TRIAL_TERM_CANDIDATES})
        except SourceNotConfigured:
            raise
        except PublicSourceError as error:
            failures.append("%s: %s" % (term, error))
            outage = outage or error.retryable
            continue
        for item, source in zip(page["data"]["items"], page["sources"]):
            if item["id"] not in merged:
                merged[item["id"]] = (item, source)
                order.append(item["id"])
    if not merged and failures:
        if outage:
            # The registry did not answer (HTTP 5xx, a timeout, a rate limit): that says nothing about the words, and nothing was found
            # or ruled out. Rewording will not help; asking again later may.
            raise PublicSourceError(
                "public_source_unavailable",
                "%s did not answer for any word of this query, so nothing is known about it yet: %s. This is the registry being unavailable, not a refusal of the query; ask again later."
                % (TRIAL_REGISTRY_NAMES[registry], "; ".join(failures)),
                True,
            )
        raise whole_error or PublicSourceError(
            "public_source_http_error", "%s could not be asked for any word of this query: %s" % (TRIAL_REGISTRY_NAMES[registry], "; ".join(failures)),
        )
    if not merged:
        return {"data": {"items": []}}
    records = [merged[identifier] for identifier in order]
    for item, _ in records:
        item["queryTermsFound"] = "%d/%d" % (_terms_found(terms, item), len(terms))
    records.sort(key=lambda pair: -int(pair[0]["queryTermsFound"].split("/")[0]))
    limit = min(arguments.get("limit", 10), 100)
    kept = records[:limit]
    return {
        "status": "warning",
        "summary": "Retrieved %d %s records, asked word by word." % (len(kept), TRIAL_REGISTRY_NAMES[registry]),
        "data": {
            "items": [item for item, _ in kept], "registry": registry,
            "queryMatch": {
                "terms": terms, "asked": asked,
                "allTerms": sum(1 for item, _ in records if item["queryTermsFound"] == "%d/%d" % (len(terms), len(terms))),
                "held": len(records),
            },
        },
        "sources": [source for _, source in kept],
        "warnings": [
            "%s answered nothing usable for the whole query, so it was asked for each of: %s. Records are in order of how many of the words they hold (queryTermsFound)."
            % (TRIAL_REGISTRY_NAMES[registry], "、".join(asked)),
            *(["Not asked: %s." % "; ".join(failures)] if failures else []),
        ],
        "next_actions": ["Verify the current registry record and protocol before using trial fields in an assessment."],
    }


def _trials_in_named_registry(arguments, registry):
    """ChiCTR or CENTRAL, asked by name, and only that.

    This used to fall through to ClinicalTrials.gov whenever the index had nothing: a run that asked ChiCTR received NCT
    records, listed them as ClinicalTrials.gov and never saw ChiCTR (2026-11-02). Another registry's records are not an
    answer about this one, so the answer here is these records or what stopped them, and the caller decides what to ask next.
    """
    from source_outcome import no_results, unavailable  # lazy: it imports this module
    name = TRIAL_REGISTRY_NAMES[registry]
    hint = {
        0: "ChiCTR records are in Chinese: ask in Chinese, one or two words (「痛风」).",
        2: "CENTRAL matches words strictly: ask one to three English words, then narrow with source if needed.",
    }[registry]
    try:
        result = _named_registry_records(arguments, registry)
    except SourceNotConfigured:
        raise
    except PublicSourceError as error:
        if error.code == "public_source_http_error" and not error.retryable:
            raise PublicSourceError(error.code, "%s refused this query. %s" % (name, hint), False)
        if error.code == "evimed_evidence_unconfigured":
            raise unavailable(
                "%s is reached through the EviMed index, which this deployment does not have." % name,
                scope=name, reason="index_unconfigured", retryable=False,
                how="Say that %s was not searched. ClinicalTrials.gov (registry 1) is separate and can still be asked." % name,
            )
        raise
    if result.get("data", {}).get("items"):
        return result
    return {
        "status": "warning",
        "summary": "%s returned no records for this query." % name,
        "data": {
            "items": [], "registry": registry,
            "outcome": no_results(reason="no_match", how="%s matched nothing. That is not evidence that no trial exists. %s" % (name, hint)),
        },
        "sources": [],
        "warnings": ["%s returned no records for this query; no other registry was asked in its place." % name],
        "next_actions": [hint, "ClinicalTrials.gov is registry 1; ask it separately if it is also relevant."],
    }


def _trials(arguments, left_out):
    registry = arguments.get("registry", 1)
    if registry in (0, 2) and not arguments.get("pageToken"):
        return _trials_in_named_registry(arguments, registry)
    if arguments.get("pageToken"):
        # A page token belongs to ClinicalTrials.gov's own list; the EviMed index cannot continue it.
        return _trials_registry(arguments, "pageToken continues ClinicalTrials.gov's own result list; the EviMed index was not asked.")
    try:
        result = _evimed_trial_records(arguments)
        if result.get("data", {}).get("items"):
            result.setdefault("status", "success")
            result["next_actions"] = [*_list(result.get("next_actions")), _OTHER_REGISTRIES]
            return result
        evimed_warning = _evimed_empty_warning("clinical-trial")
    except PublicSourceError as error:
        if isinstance(error, SourceNotConfigured):
            left_out.append(error)
            evimed_warning = "%s ClinicalTrials.gov records are returned instead; ChiCTR and Cochrane CENTRAL are not searched." % error
        else:
            evimed_warning = "EviMed clinical-trial search was unavailable: %s" % error
    return _trials_registry(arguments, evimed_warning)


def _trials_registry(arguments, evimed_warning):
    base = _base("EVIMED_CLINICAL_TRIALS_BASE_URL", "https://clinicaltrials.gov/api/v2")
    limit = min(arguments.get("limit", 10), 100)
    candidate_limit = limit
    params = {"query.term": arguments["query"], "pageSize": candidate_limit, "format": "json", "countTotal": "true"}
    if arguments.get("recruitmentStatus"):
        params["filter.overallStatus"] = arguments["recruitmentStatus"]
    if arguments.get("pageToken"):
        params["pageToken"] = arguments["pageToken"]
    url = _url(base, "studies", params)
    body = _get_json(url)
    records = body.get("studies", [])
    if not isinstance(records, list):
        records = []
    registry_total = body.get("totalCount") if isinstance(body.get("totalCount"), int) else None
    next_token = body.get("nextPageToken") if isinstance(body.get("nextPageToken"), str) and body.get("nextPageToken") else None
    items = []
    for record in records[:candidate_limit]:
        protocol = record.get("protocolSection", {}) if isinstance(record, dict) else {}
        identification = protocol.get("identificationModule", {})
        status = protocol.get("statusModule", {})
        conditions = protocol.get("conditionsModule", {})
        arms = protocol.get("armsInterventionsModule", {})
        nct_id = str(identification.get("nctId") or "").strip()
        if not nct_id:
            continue
        title = identification.get("briefTitle") or identification.get("officialTitle") or nct_id
        record_url = "https://clinicaltrials.gov/study/%s" % urllib.parse.quote(nct_id)
        items.append({
            "id": nct_id,
            "title": title,
            "status": status.get("overallStatus"),
            "conditions": conditions.get("conditions", []),
            "interventions": [item.get("name") for item in arms.get("interventions", []) if isinstance(item, dict) and item.get("name")],
            "url": record_url,
        })
    items = items[:limit]
    sources = [
        _source(item["id"], item.get("title"), item.get("url"), "clinicaltrials.gov")
        for item in items
    ]
    from source_outcome import complete, more_available, no_results  # lazy: it imports this module
    if next_token:
        outcome = more_available(
            returned=len(items), total=None, next_arguments={"pageToken": next_token},
            how="This page held %d of %s registry matches for the query; call again with pageToken to continue with the same query." % (len(records), registry_total if registry_total is not None else "an unknown number of"),
            pageSize=candidate_limit, **({"registryTotal": registry_total} if registry_total is not None else {}),
        )
    elif not records and not arguments.get("pageToken"):
        outcome = no_results(reason="no_match", how="ClinicalTrials.gov matched nothing for this query; that is not evidence that no trial exists. Broaden the terms or search the other registries.")
    else:
        outcome = complete(returned=len(items), **({"registryTotal": registry_total} if registry_total is not None else {}))
    return {
        "status": "warning",
        "summary": "Retrieved %d registered clinical trials." % len(items),
        "data": {"items": items, "outcome": outcome},
        "sources": sources,
        "warnings": [
            evimed_warning,
        ],
        "next_actions": ["Verify the current trial record and protocol before using registry fields in an assessment."],
    }


def _openfda_search(field, term):
    escaped = term.replace("\\", "\\\\").replace('"', '\\"')
    return '%s:"%s"' % (field, escaped)


def labels(arguments):
    left_out = []
    return _note_left_out(_labels(arguments, left_out), left_out)


def _labels(arguments, left_out):
    try:
        result = _evimed_instruction_records(arguments)
        if result.get("data", {}).get("items"):
            return result
        evimed_warning = "EviMed label search returned no records for the requested jurisdiction."
    except PublicSourceError as error:
        if isinstance(error, SourceNotConfigured):
            left_out.append(error)
            evimed_warning = "%s Only US (FDA) labels from openFDA are returned instead." % error
        else:
            evimed_warning = "EviMed label search was unavailable: %s" % error
    requested_jurisdiction = str(arguments.get("jurisdiction") or "").strip()
    if requested_jurisdiction and jurisdictions.registry_key(requested_jurisdiction) != "fda":
        return {
            "status": "warning",
            "summary": "The public label connector cannot retrieve the requested jurisdiction.",
            "data": {
                "items": [],
                "requestedJurisdiction": requested_jurisdiction,
                "availableJurisdiction": "United States (FDA)",
            },
            "warnings": [
                evimed_warning,
                "FDA labeling was not substituted for the requested jurisdiction.",
                "Missing jurisdictional label data is not evidence of approval, non-approval, or off-label status.",
            ],
            "next_actions": [
                "Configure a verified jurisdiction-specific EviMed label adapter or provide the current official label."
            ],
        }
    base = _base("EVIMED_OPENFDA_BASE_URL", "https://api.fda.gov")
    drug = arguments.get("product") or arguments["drug"]
    search = "(%s OR %s)" % (
        _openfda_search("openfda.generic_name", drug),
        _openfda_search("openfda.brand_name", drug),
    )
    limit = min(arguments.get("limit", 3), 3)
    url = _url(base, "drug/label.json", {"search": search, "limit": limit})
    records = _get_json(url, allow_not_found=True).get("results", [])
    if not isinstance(records, list):
        records = []
    items = []
    sources = []
    for record in records[:limit]:
        if not isinstance(record, dict):
            continue
        openfda = record.get("openfda") if isinstance(record.get("openfda"), dict) else {}
        set_id = str(record.get("set_id") or record.get("id") or "").strip()
        title = ", ".join(openfda.get("brand_name") or openfda.get("generic_name") or [drug])
        sections = {
            "indicationsAndUsage": record.get("indications_and_usage"),
            "dosageAndAdministration": record.get("dosage_and_administration"),
            "contraindications": record.get("contraindications"),
            "boxedWarnings": record.get("boxed_warning"),
            "warningsAndCautions": record.get("warnings_and_cautions"),
            "warnings": record.get("warnings"),
        }
        item = {
            "id": set_id or title,
            "title": title,
            "effectiveTime": record.get("effective_time"),
            "brandNames": openfda.get("brand_name", []),
            "genericNames": openfda.get("generic_name", []),
            **{key: _bounded_text_list(value) for key, value in sections.items()},
            "contentTruncated": any(_text_list_truncated(value) for value in sections.values()),
            "jurisdiction": "United States (FDA)",
        }
        items.append(item)
        source_url = "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=%s" % urllib.parse.quote(set_id) if set_id else url
        sources.append(_source(set_id or title, title, source_url, "openfda-label"))
    result = {
        "summary": "Retrieved %d FDA label records." % len(items),
        "data": {
            "items": items,
            "requestedJurisdiction": requested_jurisdiction or None,
            "labelJurisdiction": "United States (FDA)",
        },
        "sources": sources,
    }
    if not requested_jurisdiction:
        return {
            "status": "warning",
            **result,
            "warnings": [
                evimed_warning,
                "No jurisdiction was supplied; the returned FDA label must not be treated as a universal label."
            ],
            "next_actions": ["Specify the decision jurisdiction and verify its current official product label."],
        }
    return {
        "status": "warning",
        **result,
        "warnings": [
            evimed_warning,
            *(["No exact product was supplied; generic-name results may include different brands, formulations, strengths, or approved uses and cannot establish label status for the proposed use."] if not arguments.get("product") else []),
        ],
        "next_actions": ["Verify the exact product and current official label before making a label-status determination."],
    }


def _china_or_unspecified(arguments):
    requested = str(arguments.get("jurisdiction") or "").strip()
    return not requested or jurisdictions.registry_key(requested) == "nmpa"


def drug_label_lookup(arguments):
    """`drug_label_search`: the EviMed drug-label index first, then the label
    connectors `labels` has always used.

    With `labelId` it reads one label from the index, all sections at full
    length; the research server preserves them before a run sees any of it.
    Without, a Chinese or unspecified jurisdiction is searched in the index,
    and only a search the index cannot answer goes on to the EviMed label API
    and openFDA. `labels` itself is untouched: `biomedical_source_search` asks
    it for openFDA by name, and the drug workflows compose it."""
    try:
        if arguments.get("labelId"):
            path = drug_label_index.database_path()
            if path is None:
                raise PublicSourceError(
                    "drug_label_index_unconfigured",
                    "The EviMed drug-label index is not available in this deployment, so labels cannot be read by labelId.",
                    False,
                )
            return drug_label_index.read(arguments, path)
        note = None
        if _china_or_unspecified(arguments):
            path = drug_label_index.database_path()
            if path is not None:
                result = drug_label_index.search(arguments, path)
                if result["data"]["items"]:
                    return result
                note = "The EviMed drug-label index (%s) has no Chinese label for this search." % result["data"].get("indexRelease")
    except drug_label_index.DrugLabelIndexError as error:
        if arguments.get("labelId"):
            raise PublicSourceError(error.code, str(error), error.retryable) from error
        note = "The EviMed drug-label index could not be searched: %s" % error
    # The label connectors return whole label texts, so they keep the cap of
    # three they always had; the index returns summaries and may list ten.
    result = labels({**arguments, "limit": min(arguments.get("limit", 3), 3)})
    if note:
        result = {**result, "warnings": [note, *result.get("warnings", [])]}
    return result


def _date_clause(arguments):
    if not (arguments.get("dateFrom") or arguments.get("dateTo")):
        return None
    start = (arguments.get("dateFrom") or "2004-01-01").replace("-", "")
    end = (arguments.get("dateTo") or datetime.now(timezone.utc).date().isoformat()).replace("-", "")
    return "receivedate:[%s TO %s]" % (start, end)


def _event_search(arguments, include_event=True):
    parts = [_openfda_search("patient.drug.medicinalproduct", arguments["drug"])]
    event = arguments.get("adverseEvent")
    if include_event and event:
        parts.append(_openfda_search("patient.reaction.reactionmeddrapt", event))
    date_clause = _date_clause(arguments)
    if date_clause:
        parts.append(date_clause)
    # Keep the boolean operator semantic in the query value. ``urlencode``
    # will encode the surrounding spaces as ``+`` exactly once; embedding
    # literal plus signs here would turn them into ``%2B`` and make openFDA
    # search for a literal ``+AND+`` token instead of intersecting clauses.
    return " AND ".join(parts)


def adr_cases(arguments):
    base = _base("EVIMED_OPENFDA_BASE_URL", "https://api.fda.gov")
    requested_limit = int(arguments.get("limit", 25) or 25)
    effective_limit = min(requested_limit, _OPENFDA_PUBLIC_CASE_LIMIT)
    records = []
    search = _event_search(arguments)
    for offset in range(0, effective_limit, _OPENFDA_CASE_BATCH_SIZE):
        batch_limit = min(_OPENFDA_CASE_BATCH_SIZE, effective_limit - offset)
        url = _url(
            base,
            "drug/event.json",
            {"search": search, "limit": batch_limit, "skip": offset},
        )
        page = _get_json(url, allow_not_found=True).get("results", [])
        if not isinstance(page, list):
            page = []
        records.extend(page)
        if len(page) < batch_limit:
            break
    items = []
    sources = []
    seen_report_ids = set()
    for record in records[:effective_limit]:
        report_id = str(record.get("safetyreportid") or "").strip()
        if not report_id or report_id in seen_report_ids:
            continue
        seen_report_ids.add(report_id)
        patient = record.get("patient") if isinstance(record.get("patient"), dict) else {}
        reactions = patient.get("reaction") if isinstance(patient.get("reaction"), list) else []
        drugs = patient.get("drug") if isinstance(patient.get("drug"), list) else []
        items.append({
            "id": report_id,
            "receivedDate": record.get("receivedate"),
            "serious": record.get("serious"),
            "reactions": [item.get("reactionmeddrapt") for item in reactions if isinstance(item, dict) and item.get("reactionmeddrapt")],
            "drugs": [item.get("medicinalproduct") for item in drugs if isinstance(item, dict) and item.get("medicinalproduct")],
            "patientSex": patient.get("patientsex"),
            "patientAge": patient.get("patientonsetage"),
            "patientAgeUnit": patient.get("patientonsetageunit"),
        })
        source_url = "https://api.fda.gov/drug/event.json?search=safetyreportid:%s" % urllib.parse.quote(report_id)
        sources.append(_source("FAERS:%s" % report_id, "FAERS safety report %s" % report_id, source_url, "openfda-faers"))
    result = {
        "summary": "Retrieved %d de-identified FAERS reports." % len(items),
        "data": {
            "items": items,
            "requestedLimit": requested_limit,
            "effectiveLimit": effective_limit,
            "publicConnectorLimit": _OPENFDA_PUBLIC_CASE_LIMIT,
        },
        "sources": sources,
    }
    if requested_limit > effective_limit:
        return {
            "status": "warning",
            **result,
            "warnings": [
                "The public OpenFDA fallback caps de-identified case retrieval at %d records per task; configure the managed pharmacovigilance adapter for larger case sets."
                % _OPENFDA_PUBLIC_CASE_LIMIT
            ],
            "next_actions": [
                "Use the returned bounded case set for screening, or configure the managed pharmacovigilance adapter before requesting more than %d case records."
                % _OPENFDA_PUBLIC_CASE_LIMIT
            ],
        }
    return result


def _openfda_total(base, search=None):
    params = {"limit": 1}
    if search:
        params["search"] = search
    url = _url(base, "drug/event.json", params)
    payload = _get_json(url, allow_not_found=True)
    total = payload.get("meta", {}).get("results", {}).get("total", 0)
    return int(total or 0), url


def _openfda_term_candidates(base, field, term, limit=5):
    """Nearest real vocabulary terms for one that matched nothing.

    openFDA answers an unmatched term with 404, and ``allow_not_found`` turns
    that into a count of zero, so a misremembered MedDRA preferred term reads
    exactly like a genuine absence of reports. "Takotsubo cardiomyopathy"
    returns 0 while the real term, "Stress cardiomyopathy", has thousands --
    and a run would report the confident null. Search the term's own words and
    return what the vocabulary actually calls it.
    """
    tokens = [token for token in re.findall(r"[A-Za-z]{4,}", term or "")][:4]
    if not tokens:
        return [], None
    # Every word first, any word second. Requiring all of them puts the real
    # term at the top -- "oral AND paraesthesia" leads with PARAESTHESIA ORAL --
    # while requiring any of them returns a pool so large that the answer sits
    # below twenty commoner terms. The broad query is still worth asking when a
    # word is not in the vocabulary at all: "takotsubo AND cardiomyopathy"
    # matches nothing, and only the broad one reaches STRESS CARDIOMYOPATHY.
    url = None
    results = []
    for joiner in (" AND ", " OR "):
        if len(tokens) == 1 and joiner == " OR ":
            break
        url = _url(base, "drug/event.json", {
            "search": joiner.join("%s:%s" % (field, token.lower()) for token in tokens),
            "count": "%s.exact" % field,
            "limit": 20,
        })
        try:
            results = _get_json(url, allow_not_found=True).get("results", [])
        except PublicSourceError:
            return [], url
        if isinstance(results, list) and results:
            break
    if not isinstance(results, list):
        return [], url
    wanted = {token.lower() for token in tokens}
    candidates = []
    for record in results:
        name = record.get("term") if isinstance(record, dict) else None
        count = record.get("count") if isinstance(record, dict) else None
        if isinstance(name, str) and isinstance(count, int):
            present = len(wanted & {word.lower() for word in re.findall(r"[A-Za-z]{4,}", name)})
            candidates.append({"term": name, "reportCount": count, "_overlap": present})
    # Rank by how many of the searched words the term actually contains, then by
    # size. Ranking by size alone buries the answer: searching "Oral
    # paraesthesia" returns PARAESTHESIA (155623) far above the real preferred
    # term, PARAESTHESIA ORAL (14184).
    candidates.sort(key=lambda item: (-item["_overlap"], -item["reportCount"]))
    return [{"term": item["term"], "reportCount": item["reportCount"]} for item in candidates[:limit]], url


def adr_signal(arguments):
    base = _base("EVIMED_OPENFDA_BASE_URL", "https://api.fda.gov")
    event = arguments.get("adverseEvent")
    if not event:
        url = _url(base, "drug/event.json", {
            "search": _event_search(arguments, include_event=False),
            "count": "patient.reaction.reactionmeddrapt.exact",
            "limit": 100,
        })
        records = _get_json(url, allow_not_found=True).get("results", [])
        records = records if isinstance(records, list) else []
        source = _source("openfda-faers-reaction-count", "FAERS reaction counts for %s" % arguments["drug"], url, "openfda-faers")
        return {
            "status": "warning",
            "summary": "Returned reported reaction counts; an adverse event is required for disproportionality metrics.",
            "data": {"items": records[:100], "metricScope": "reporting counts, not incidence"},
            "sources": [source],
            "warnings": ["Spontaneous-report counts do not estimate incidence or prove causality."],
            "next_actions": ["Select a specific adverse event to calculate ROR, PRR, and crude IC."],
        }
    # All four counts share one date window and the managed engine's scope: the
    # reaction is the exact preferred term (a tokenised phrase also counted
    # "Back pain" for "Pain") and the drug is restricted to suspect reports
    # (drugcharacterization 1 = primary + secondary suspect; concomitant-only
    # reports are not exposure). Event marginal and grand total carry the
    # window but not the drug role.
    date_clause = _date_clause(arguments)
    suspect = "patient.drug.drugcharacterization:1"
    drug_part = _openfda_search("patient.drug.medicinalproduct", arguments["drug"])
    event_part = _openfda_search("patient.reaction.reactionmeddrapt.exact", event)

    def scoped(*parts):
        return " AND ".join(part for part in (*parts, date_clause) if part)

    drug_search = scoped(drug_part, suspect)
    joint_search = scoped(drug_part, suspect, event_part)
    event_search = scoped(event_part)
    total_search = scoped()
    # The four counts are independent reads of one API; asked one after another
    # from Beijing they took 10-15 s, at the edge of the tool's deadline (the
    # 2026-09-28 production tool probe timed out on its first call).
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        joint_f = pool.submit(_openfda_total, base, joint_search)
        drug_f = pool.submit(_openfda_total, base, drug_search)
        event_f = pool.submit(_openfda_total, base, event_search)
        total_f = pool.submit(_openfda_total, base, total_search or None)
        a, joint_url = joint_f.result()
        drug_total, drug_url = drug_f.result()
        event_total, event_url = event_f.result()
        total, total_url = total_f.result()
    b = max(drug_total - a, 0)
    c = max(event_total - a, 0)
    d = max(total - a - b - c, 0)
    metrics = arguments.get("metrics") or ["ror", "prr", "ic"]
    values = {}
    warnings = ["Disproportionality is a screening signal and does not establish causality or incidence."]
    estimable = a > 0 and drug_total > 0 and event_total > 0
    # A term that matches nothing anywhere in FAERS is a query that missed the
    # vocabulary, not a drug-event pair that was never reported. Those two used
    # to arrive as the same zero.
    unmatched = []
    candidates = {}
    if event_total == 0:
        unmatched.append("adverseEvent")
        found, candidate_url = _openfda_term_candidates(base, "patient.reaction.reactionmeddrapt", event)
        candidates["adverseEvent"] = {"searched": event, "candidates": found, "candidateQuery": candidate_url}
    if drug_total == 0:
        unmatched.append("drug")
        found, candidate_url = _openfda_term_candidates(base, "patient.drug.medicinalproduct", arguments["drug"])
        candidates["drug"] = {"searched": arguments["drug"], "candidates": found, "candidateQuery": candidate_url}
    for field in unmatched:
        found = candidates[field]["candidates"]
        suggestion = (
            " The vocabulary's nearest terms are: %s."
            % ", ".join("%s (%d reports)" % (item["term"], item["reportCount"]) for item in found[:5])
            if found else " No near term was found either."
        )
        warnings.append(
            "The %s term %r matched no FAERS record at all, so this is an unmatched query rather than an absence of "
            "reports; do not report it as a null finding.%s" % (field, candidates[field]["searched"], suggestion)
        )
    table = None
    if estimable:
        try:
            table = contingency_metrics(a, b, c, d)
        except ValueError as error:
            estimable = False
            warnings.append("The FAERS table has an empty row or column (%s), so the disproportionality metrics are not estimable and were not calculated." % error)
    if table:
        wanted = {
            "ror": ("ror", "ror95CI"),
            "prr": ("prr", "prr95CI", "chiSquared", "chiSquaredYates"),
            "ic": ("crudeIc", "shrunkIc", "ic025"),
        }
        for metric in metrics:
            for key in wanted.get(metric, ()):
                values[key] = table[key]
        # No continuity correction is applied silently (W2-8): a zero cell leaves the ratios that divide by it not
        # estimable, and the reply says which.
        if table["notEstimable"]:
            warnings.append("A contingency-table cell is zero, so %s %s not estimable without a continuity correction, and none "
                            "was applied; the signal verdict is withheld where the rule reads it." % (
                                ", ".join(table["notEstimable"]), "is" if len(table["notEstimable"]) == 1 else "are"))
    elif a == 0 and not unmatched:
        warnings.append("No suspect-role report of this drug with this reaction exists in the window (joint count 0), so the disproportionality metrics are not estimable and were not calculated.")
    unsupported = [item for item in metrics if item == "ebgm"]
    if unsupported:
        warnings.append("EBGM requires a validated empirical-Bayes implementation and was not calculated by this connector.")
    sources = [
        _source("openfda-faers-joint", "Joint drug-event FAERS count", joint_url, "openfda-faers"),
        _source("openfda-faers-drug", "Drug FAERS count", drug_url, "openfda-faers"),
        _source("openfda-faers-event", "Event FAERS count", event_url, "openfda-faers"),
        _source("openfda-faers-total", "Total FAERS count", total_url, "openfda-faers"),
    ]
    return {
        "status": "warning" if unsupported or not estimable else "success",
        "summary": "Calculated traceable FAERS disproportionality screening metrics." if estimable else "FAERS counts were retrieved, but disproportionality metrics were not estimable.",
        "data": {
            "drug": arguments["drug"],
            "adverseEvent": event,
            "cells": {"a": a, "b": b, "c": c, "d": d},
            "countScope": {
                "drugRoles": "suspect (openFDA drugcharacterization 1: primary and secondary suspect)",
                "drugField": "patient.drug.medicinalproduct",
                "reactionMatch": "exact MedDRA preferred term (case-sensitive)",
                "dateWindow": (
                    {"from": arguments.get("dateFrom"), "to": arguments.get("dateTo")}
                    if date_clause else "all time"
                ),
                "windowAppliesTo": "all four counts" if date_clause else None,
            },
            "metrics": values,
            **({
                "signal": table["signal"],
                "zeroCellCorrection": table["zeroCellCorrection"],
            } if table else {}),
            "signalRule": {
                "definition": SIGNAL_RULE,
                "drugMatch": "the product name as reported (patient.drug.medicinalproduct), suspect role only; the managed drug-safety engine matches the generic name, so its counts and verdicts can differ for brand names and aliases",
            },
            "metricStatus": (
                "term_unmatched" if unmatched else ("estimated" if estimable else "not_estimable")
            ),
            **({"unmatchedTerms": candidates} if unmatched else {}),
        },
        "sources": sources,
        **({"warnings": warnings, "next_actions": [
            "Correct the unmatched term to one the vocabulary actually uses, then re-run."
            if unmatched
            else "Broaden or correct the query until every contingency-table cell is non-zero, then interpret any signal with labels, trials, and clinical literature."
        ]} if unsupported or not estimable else {"warnings": warnings}),
    }


# The four searches of a drug evidence packet (labels, guidelines, trials, literature) used to run one after another,
# each with its own retries, so the packet waited for the sum of four slow sources and a source that failed became a
# bare string among the warnings: "the source was down" and "the source holds nothing" read alike (audit 2026-12-12).
# They run side by side now, at most COMPOSITE_MAX_WORKERS at once, under one deadline the four share; each keeps its
# own answer or failure, and one failing never fails the others.
COMPOSITE_MAX_WORKERS = 4
# Inside source_transport.MAX_DEADLINE_SECONDS (150 s) and the kernel's 180 s, so the packet's own answer is what a
# run sees. One drug_selection_evaluation call shares one such deadline across all its candidates.
COMPOSITE_DEADLINE_SECONDS = 120.0
_COMPOSITE_SEARCHES = ("labels", "guidelines", "trials", "literature")


def _search_entry(name, result=None, error=None, timed_out=False):
    """One search of a packet as data: whether it returned records, returned none, or could not be read, and why.

    `result` is `records` or `no_records` when the source answered, else one of the three failure names of
    source_outcome; "no_records" is a source that answered and held nothing, never one that could not be read."""
    import source_outcome  # lazy: it imports this module
    if timed_out:
        return {"search": name, "result": "timeout", "reason": "deadline", "retryable": True,
                "message": "The %s search did not finish within the packet's %d s." % (name, int(COMPOSITE_DEADLINE_SECONDS))}
    if error is not None:
        if isinstance(error, SourceNotConfigured):
            state, reason = "denied", "not_configured"
        elif isinstance(error, PublicSourceError):
            state = getattr(error, "state", None) or source_outcome.state_of(error.code) or "unavailable"
            reason = getattr(error, "reason", None) or error.code
        else:
            state, reason = "unavailable", "connector_error"
        return {
            "search": name, "result": state, "reason": reason,
            "retryable": bool(getattr(error, "retryable", False)),
            "message": str(error) if isinstance(error, PublicSourceError) else "%s failed: %s" % (name, type(error).__name__),
        }
    data = _dict(_dict(result).get("data"))
    items = _list(data.get("items"))
    entry = {"search": name, "result": "records" if items else "no_records", "returned": len(items)}
    if isinstance(data.get("outcome"), dict):
        entry["outcome"] = data["outcome"]
    if _list(data.get("notConfigured")):
        entry["notConfigured"] = list(data["notConfigured"])
    return entry


def _within_deadline(deadline_at, function, arguments):
    """Run one search in its own copied context with the shared deadline set, so every request it makes stops at it."""
    _OPERATION_DEADLINE.set(deadline_at)
    return function(arguments)


def _run_searches(plans, deadline_at):
    """`plans` as `[(name, function, arguments)]`, run at most COMPOSITE_MAX_WORKERS at a time until `deadline_at`.

    Returns `{name: (result, error, timed_out)}`. A search still running at the deadline is reported as timed out and
    left to end on its own: every request it would still make is refused by the deadline and the one in flight waits
    at most what was left of it, so nothing outlives the packet by more than one socket timeout's floor."""
    pool = concurrent.futures.ThreadPoolExecutor(
        max_workers=min(COMPOSITE_MAX_WORKERS, len(plans)) or 1, thread_name_prefix="evimed-packet",
    )
    try:
        futures = {
            name: pool.submit(contextvars.copy_context().run, _within_deadline, deadline_at, function, arguments)
            for name, function, arguments in plans
        }
        concurrent.futures.wait(futures.values(), timeout=max(0.0, deadline_at - time.monotonic()))
    finally:
        pool.shutdown(wait=False, cancel_futures=True)
    outcomes = {}
    for name, future in futures.items():
        if not future.done() or future.cancelled():
            outcomes[name] = (None, None, True)
            continue
        error = future.exception()
        if error is not None and not isinstance(error, PublicSourceError):
            # A defect, not a source outage: traceable on stderr, and the other searches still stand.
            print("Composite search %s failed (%s)" % (name, type(error).__name__), file=sys.stderr)
        outcomes[name] = (None, error, False) if error is not None else (future.result(), None, False)
    return outcomes


def _packet_outcome(entries, returned):
    """The packet's own outcome, from its searches': what came back, and which searches could not be read."""
    import source_outcome  # lazy: it imports this module
    failed = [
        source_outcome.failed_part(
            entry["search"], entry["result"], entry["reason"],
            "Retry the %s search on its own once; a search that could not be read is not evidence that nothing exists." % entry["search"]
            if entry["result"] != "denied" else "Do not retry the %s search unchanged; say it was not searched." % entry["search"],
            message=entry["message"],
        )
        for entry in entries if entry["result"] in source_outcome.FAILURE_STATES
    ]
    if returned:
        bounded = any(_dict(entry.get("outcome")).get("state") in ("more_available", "truncated") for entry in entries)
        block = source_outcome.truncated(
            kept=returned, limit=None, unit="records per search",
            how="Each search of this packet returns its first few records; call that search tool directly to read on.",
        ) if bounded else source_outcome.complete(returned=returned)
        return source_outcome.with_failures(block, failed)
    if len(failed) == len(entries):
        states = {entry["state"] for entry in failed}
        return {
            "state": "timeout" if states == {"timeout"} else ("denied" if states == {"denied"} else "unavailable"),
            "reason": "every_search_failed",
            "how": "No search of this packet could be read. That is not evidence that no label, guideline, trial or paper exists; retry once later.",
            "failed": failed,
        }
    return source_outcome.with_failures(source_outcome.no_results(
        reason="no_match",
        how="The searches that answered hold no record for this drug and question. That is not evidence that none exists; broaden the question.",
    ), failed)


def _composite(arguments, mode):
    warnings = []
    drug = arguments["drug"]
    indication = arguments.get("proposedUse") or arguments.get("indication") or ""
    query = "%s %s" % (drug, indication)
    plans = [
        ("labels", labels, {
            "drug": drug,
            "product": arguments.get("product"),
            "jurisdiction": arguments.get("jurisdiction"),
            "limit": 5,
        }),
        ("guidelines", guideline, {
            "query": query,
            "jurisdiction": arguments.get("jurisdiction"),
            "limit": 5,
        }),
        ("trials", trials, {
            "query": query,
            "limit": 5,
        }),
        ("literature", literature, {
            "query": query,
            "limit": 8,
            "databases": ["internal", "pubmed"],
        }),
    ]
    own_deadline = time.monotonic() + COMPOSITE_DEADLINE_SECONDS
    outer = _OPERATION_DEADLINE.get()
    outcomes = _run_searches(plans, own_deadline if outer is None else min(outer, own_deadline))
    results, entries, left_out = {}, [], []
    # In the packet's own order, whatever order the searches finished in.
    for name in _COMPOSITE_SEARCHES:
        result, error, timed_out = outcomes[name]
        entry = _search_entry(name, result, error, timed_out)
        entries.append(entry)
        results[name] = _dict(result)
        if result is not None:
            warnings.extend(_list(_dict(result).get("warnings")))
        else:
            warnings.append("The %s search could not be read (%s): %s" % (name, entry["result"], entry["message"]))
        if isinstance(error, SourceNotConfigured):
            left_out.append(error)
        left_out.extend(SourceNotConfigured(connector) for connector in entry.get("notConfigured", ()))
    sections = {
        name: _list(_dict(results[name].get("data")).get("items")) for name in _COMPOSITE_SEARCHES
    }
    sources = distinct_sources(
        source for name in _COMPOSITE_SEARCHES for source in _list(results[name].get("sources"))
    )
    returned = sum(len(items) for items in sections.values())
    searches = {entry["search"]: {key: value for key, value in entry.items() if key != "search"} for entry in entries}
    outcome = _packet_outcome(entries, returned)
    failed_names = [entry["search"] for entry in entries if entry["result"] not in ("records", "no_records")]
    if not sources:
        every_failed = len(failed_names) == len(entries)
        return _note_left_out({
            "status": "warning",
            "summary": (
                "No search of the managed evidence packet could be read; this is not evidence that no records exist."
                if every_failed else
                "Managed evidence sources returned no traceable records%s." % (
                    " (not searched: %s)" % ", ".join(failed_names) if failed_names else "")
            ),
            "data": {"items": [], "searches": searches, "outcome": outcome},
            "warnings": warnings or ["No traceable managed evidence was retrieved."],
            "next_actions": [
                "Retry once later, then say which sources could not be read."
                if every_failed else "Broaden the question or configure a private EviMed evidence adapter."
            ],
        }, _distinct_left_out(left_out))
    data = {
        "mode": mode,
        "drug": drug,
        "question": indication,
        "scope": {
            key: arguments.get(key)
            for key in (
                "product", "population", "dose", "route", "frequency", "duration", "formulation",
                "comparator", "jurisdiction", "outcomes", "careSetting", "timeHorizon", "decisionDate",
                "selectionDomains", "evaluationDomains", "scoringPolicyVersion",
            )
            if arguments.get(key)
        },
        **sections,
        "searches": searches,
        "outcome": outcome,
    }
    common_warnings = warnings + ["Retrieved-source coverage is not equivalent to a complete jurisdictional or HTA review."]
    return _note_left_out({
        "status": "warning",
        "summary": "Assembled a traceable managed evidence packet across labels, guidelines, trials, and literature%s." % (
            " (could not read: %s)" % ", ".join(failed_names) if failed_names else ""),
        "data": data,
        "sources": sources,
        "warnings": common_warnings,
        "next_actions": ["Resolve contradictory sources and state evidence gaps before drawing conclusions."],
    }, _distinct_left_out(left_out))


def _distinct_left_out(left_out):
    """One SourceNotConfigured per connector, the one that carries its display name first."""
    by_connector = {}
    for error in left_out:
        held = by_connector.get(error.connector)
        if held is None or (held.title == held.connector and error.title != error.connector):
            by_connector[error.connector] = error
    return list(by_connector.values())


def drug_selection(arguments):
    warnings = []
    not_configured = []
    candidates = arguments["candidateDrugs"][:10]
    records = []
    sources = []
    # One deadline for the whole comparison: ten candidates of four searches each used to be ten packets' worth of
    # waiting, past the kernel's limit, and a candidate not reached in time is said as such, not as zero records.
    token = _OPERATION_DEADLINE.set(time.monotonic() + COMPOSITE_DEADLINE_SECONDS)
    try:
        for drug in candidates:
            packet = _composite({
                "drug": drug,
                "indication": arguments["indication"],
                "population": arguments.get("population"),
                "jurisdiction": arguments.get("jurisdiction"),
            }, "drug-selection-evidence")
            packet_data = packet.get("data", {})
            searches = _dict(packet_data.get("searches"))
            records.append({
                "drug": drug,
                "labelRecords": len(packet_data.get("labels", [])),
                "guidelineRecords": len(packet_data.get("guidelines", [])),
                "trialRecords": len(packet_data.get("trials", [])),
                "literatureRecords": len(packet_data.get("literature", [])),
                # Per search: records, no_records, or the reason it could not be read. A zero count above is only
                # "nothing found" where this says no_records.
                "searches": {name: _dict(entry).get("result") for name, entry in searches.items()},
                "scores": None,
            })
            sources.extend(packet.get("sources", []))
            warnings.extend(packet.get("warnings", []))
            for connector in _list(packet_data.get("notConfigured")):
                if connector not in not_configured:
                    not_configured.append(connector)
    finally:
        _OPERATION_DEADLINE.reset(token)
    warnings.append("This public connector provides evidence coverage, not validated formulary scores or price data.")
    if len(arguments["candidateDrugs"]) > len(candidates):
        warnings.append("Only the first 10 candidate medicines were queried in this bounded public-source call.")
    if not sources:
        return {
            "status": "warning",
            "summary": "No traceable public evidence was retrieved for the candidate medicines.",
            # What each candidate's searches did, so "found nothing" and "could not read" stay apart.
            "data": {"items": [], "candidates": records, **({"notConfigured": not_configured} if not_configured else {})},
            "warnings": list(dict.fromkeys(warnings)),
            "next_actions": ["Broaden the indication or candidate list, or supply institution-specific evidence for these medicines."],
        }
    return {
        "status": "warning",
        "summary": "Retrieved a traceable evidence-coverage inventory for %d candidate medicines." % len(records),
        "data": {
            "items": records, "weights": arguments.get("selectionCriteria") or [], "budgetContext": arguments.get("budgetContext"),
            **({"notConfigured": not_configured} if not_configured else {}),
        },
        "sources": distinct_sources(sources),
        "warnings": list(dict.fromkeys(warnings)),
        "next_actions": ["Assess each domain from this evidence, then call evimed_drug_selection_evaluation with action=compile and an institution-supplied scoring rubric to obtain a transparent weighted score."],
    }


def _list(value):
    return value if isinstance(value, list) else []


def _dict(value):
    return value if isinstance(value, dict) else {}


def _first_text(*values):
    for value in values:
        if isinstance(value, str) and value.strip():
            return value.strip()[:2048]
    return "Untitled record"


def _clean_abstract(value):
    if not isinstance(value, str):
        return None
    text = " ".join(re.sub(r"<[^>]+>", " ", value).split())
    if not text:
        return None
    return text[:MAX_ABSTRACT_CHARS]


# What each of these connectors actually indexes, for the ones where the answer
# is not what the source's name suggests. A caller that phrases a question the
# way a paper would gets nothing back from them, so the empty result has to say
# which shape would have worked.
SOURCE_QUERY_HINTS = {
    "prospero": "searches registered reviews by the words of their record; use two or three core English terms ('gout colchicine'), which are joined with AND for you.",
    "cbioportal": "searches study names in the study catalogue, not mutations; query a cancer type such as 'glioma' rather than a gene symbol.",
    "gdc-tcga": "matches project and case identifiers; query a project id such as 'TCGA-LGG' on its own.",
    "string": "resolves protein identifiers; pass gene symbols only, and several are fine ('APP PSEN1 APOE').",
    "uniprot": "matches indexed protein text; use a gene or protein name ('IDH1 human'), not variant notation such as 'R132H'.",
    "ena": "matches study titles literally; use a short phrase rather than a full question.",
    "gwas-catalog-ebi": "indexes traits and variants separately; query either a trait ('idiopathic pulmonary fibrosis') or an rsID, not both together.",
    "jaspar": "matches transcription factor names; pass the factor symbol alone.",
    "dbsnp": "expects an rsID such as 'rs429358'.",
    "myvariant": "expects an rsID or HGVS identifier, not a gene name.",
    "ncbi-taxonomy": "expects an organism name such as 'Homo sapiens'.",
    "who-gho": "matches indicator names by substring; use a short indicator phrase.",
    # 2026-09-27: 'FARXIGA dapagliflozin tablets label' returned nothing, twice,
    # in a drug evaluation that needed a China label all along.
    "dailymed": "matches a drug name (brand or generic, such as 'dapagliflozin'), not a phrase such as 'tablets label'; it holds US labels only. For a label in another jurisdiction use drug_label_search.",
    "openfda": "matches a drug name (generic or brand) exactly; pass the name alone ('dapagliflozin'). It holds US labels only. For a label in another jurisdiction use drug_label_search.",
}


def _metadata_result(source_id, items, sources, limitation=None):
    warning_text = limitation or (
        "This connector returns source metadata and selected public fields; verify the primary record before scientific interpretation."
    )
    if not items:
        hint = SOURCE_QUERY_HINTS.get(source_id)
        return {
            "status": "warning",
            "summary": "No records in %s matched this query." % source_id,
            "data": {"source": source_id, "items": []},
            "sources": sources,
            "warnings": [
                "An empty result means this query matched nothing, not that the subject has no evidence."
                + (" This connector %s" % hint if hint else "")
            ],
            "next_actions": [
                "Retry with the query shape this connector indexes, or record that the source returned nothing before relying on another source.",
            ],
        }
    return {
        "status": "warning",
        "summary": "Retrieved %d traceable records from %s." % (len(items), source_id),
        "data": {"source": source_id, "items": items},
        "sources": sources,
        "warnings": [warning_text],
        "next_actions": ["Open and verify the cited primary record before using it in a material claim."],
    }


def _pubmed_article(article):
    """One `PubmedArticle` as the fields a record carries, or None without a PMID."""
    citation = article.find("MedlineCitation")
    if citation is None:
        return None
    pmid = (citation.findtext("PMID") or "").strip()
    if not pmid:
        return None
    node = citation.find("Article")
    title = " ".join("".join(node.find("ArticleTitle").itertext()).split()) if node is not None and node.find("ArticleTitle") is not None else ""
    sections = []
    for element in article.findall(".//Abstract/AbstractText"):
        text = " ".join("".join(element.itertext()).split())
        if not text:
            continue
        label = (element.get("Label") or "").strip()
        sections.append("%s: %s" % (label, text) if label else text)
    journal = (citation.findtext("Article/Journal/Title") or citation.findtext("MedlineJournalInfo/MedlineTA") or "").strip()
    year = (
        citation.findtext("Article/Journal/JournalIssue/PubDate/Year")
        or (citation.findtext("Article/Journal/JournalIssue/PubDate/MedlineDate") or "")[:4]
        or ""
    ).strip()
    identifiers = {
        (element.get("IdType") or "").strip().lower(): (element.text or "").strip()
        for element in article.findall("PubmedData/ArticleIdList/ArticleId")
    }
    publication_types = [
        " ".join((element.text or "").split())
        for element in citation.findall("Article/PublicationTypeList/PublicationType")
        if (element.text or "").strip()
    ]
    mesh = []
    for heading in citation.findall("MeshHeadingList/MeshHeading"):
        descriptor = heading.find("DescriptorName")
        if descriptor is None or not (descriptor.text or "").strip():
            continue
        name = " ".join(descriptor.text.split())
        major = descriptor.get("MajorTopicYN") == "Y" or any(
            qualifier.get("MajorTopicYN") == "Y" for qualifier in heading.findall("QualifierName")
        )
        mesh.append(name + ("*" if major else ""))
    return {
        "pmid": pmid,
        "title": title or "Untitled PubMed record",
        "sections": sections,
        "journal": journal,
        "year": year,
        "doi": identifiers.get("doi", ""),
        "pmcid": identifiers.get("pmc", ""),
        "publicationTypes": publication_types[:12],
        "meshHeadings": mesh[:30],
    }


def _pubmed_efetch_records(base, pmids):
    """Parsed PubMed records for these PMIDs, in E-utilities batches of 200."""
    records = {}
    for start in range(0, len(pmids), PUBMED_EFETCH_BATCH):
        batch = pmids[start:start + PUBMED_EFETCH_BATCH]
        fetch_url = _url(base, "efetch.fcgi", _ncbi_params({
            "db": "pubmed", "id": ",".join(batch), "rettype": "abstract", "retmode": "xml",
        }))
        try:
            root = ET.fromstring(_ncbi_get_text(fetch_url))
        except ET.ParseError as error:
            raise PublicSourceError("public_source_invalid_response", "PubMed returned invalid XML: %s." % error, True)
        for article in root.findall(".//PubmedArticle"):
            record = _pubmed_article(article)
            if record and record["pmid"] in batch:
                records[record["pmid"]] = record
    return records


def _pubmed_abstract_markdown(record):
    """The preserved rendering of one abstract: deterministic, so fetching the
    same record again reuses its capture instead of writing a new version."""
    lines = ["# " + record["title"], "", "- PMID: " + record["pmid"]]
    if record["doi"]:
        lines.append("- DOI: " + record["doi"].casefold())
    if record["journal"]:
        lines.append("- Journal: %s%s" % (record["journal"], (" (%s)" % record["year"]) if record["year"] else ""))
    if record["publicationTypes"]:
        lines.append("- Publication types: " + "; ".join(record["publicationTypes"]))
    lines.extend(["- Primary source: https://pubmed.ncbi.nlm.nih.gov/%s/" % record["pmid"], "", "## Abstract", ""])
    for section in record["sections"]:
        lines.extend([section, ""])
    return "\n".join(lines).rstrip() + "\n"


def _preserve_pubmed_abstract(record):
    """Preserve one abstract so a claim can quote it; None when it cannot be.

    Failure to write is never fatal, exactly as for guideline prose: the
    abstract is still returned, and the result says it cannot carry a claim."""
    try:
        payload = _pubmed_abstract_markdown(record).encode("utf-8")
        artifacts = _with_sidecar({"abstract.md": payload}, {
            "id": "PMID:%s" % record["pmid"], "title": record["title"],
            "url": "https://pubmed.ncbi.nlm.nih.gov/%s/" % record["pmid"],
            "publicationTypes": record["publicationTypes"], "tool": "literature_search", "source": "pubmed",
        })
        paths = preserve(managed_workspace(), Path(".evimed-sources") / "pubmed" / ("PMID%s" % record["pmid"]), artifacts)
        return {"path": paths["abstract.md"], "sha256": hashlib.sha256(payload).hexdigest()}
    except Exception:
        # isolated: evimed_pubmed_abstract_preservation_failures_total
        return None


def _compact_length(value):
    """The characters a value takes in a tool answer (the server writes compact JSON)."""
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")))


def _pubmed_abstract_path_length(pmid):
    """How long the preserved path of this record's abstract is: a version directory is the 64-character digest of its manifest."""
    return len(".evimed-sources/pubmed/PMID%s/" % pmid) + 64 + len("/abstract.md")


def _pubmed_entry(record, path, inline):
    """One record as the answer carries it: its item and its source.

    `inline` puts the abstract text (and the MeSH headings) in the item; otherwise an abstract is left to the file at `path`
    and the item says so. A record without an abstract has no file to read its headings in, so it keeps them."""
    pmid = record["pmid"]
    record_url = "https://pubmed.ncbi.nlm.nih.gov/%s/" % urllib.parse.quote(pmid)
    abstract = " ".join(record["sections"])
    item = {
        "id": "PMID:%s" % pmid,
        "pmid": pmid,
        "title": record["title"],
        "journal": record["journal"] or None,
        "year": record["year"] or None,
        "doi": record["doi"] or None,
        "pmcid": record["pmcid"] or None,
        "url": record_url,
        "publicationTypes": record["publicationTypes"],
        "evidenceLevel": "abstract" if abstract else "metadata",
    }
    if not abstract:
        item["meshHeadings"] = record["meshHeadings"]
    elif inline:
        item["abstract"] = abstract[:MAX_ABSTRACT_CHARS]
        if len(abstract) > MAX_ABSTRACT_CHARS:
            item["abstractTruncated"] = True
        item["meshHeadings"] = record["meshHeadings"]
    else:
        item["abstractInline"] = False
    source = _source("PMID:%s" % pmid, record["title"], record_url, "pubmed")
    if path:
        item["artifactPath"] = path
        source["artifactPath"] = path
        source["evidenceAccess"] = "abstract"
    return {key: value for key, value in item.items() if value not in (None, "", [])}, source


def _pubmed_entry_cost(item, source):
    """What an entry adds to the answer: its item, its source, and the path's two further appearances (artifacts, digests)."""
    cost = _compact_length(item) + _compact_length(source) + 2
    path = item.get("artifactPath")
    if path:
        cost += (len(path) + 3) + (len(path) + 3 + 64 + 2)
    return cost


def pubmed_abstracts(pmids):
    """`literature_search` with `pmids`: abstracts, publication types and MeSH
    headings for records a run chose, each abstract preserved as a source.

    The answer is held to `PUBMED_ANSWER_BUDGET` as a whole. Records are shown in
    full while the budget allows it, then in their lean form (the preserved file
    carries the text), and a record that does not fit even leanly is left out of
    the answer and out of the workspace and named in the next action, so the
    answer never lists a path it did not write and is never cut."""
    values = _list(pmids)
    if not values or len(values) > MAX_PUBMED_ABSTRACT_PMIDS:
        raise PublicSourceError("public_source_pmid_invalid", "Pass between 1 and %d PubMed ids." % MAX_PUBMED_ABSTRACT_PMIDS)
    requested = []
    for value in values:
        match = _PMID_PATTERN.match(str(value))
        if not match:
            raise PublicSourceError("public_source_pmid_invalid", "%r is not a PubMed id; pass digits, optionally prefixed PMID:." % value)
        if match.group(1) not in requested:
            requested.append(match.group(1))
    base = _base("EVIMED_PUBMED_BASE_URL", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils")
    records = _pubmed_efetch_records(base, requested)
    missing = [pmid for pmid in requested if pmid not in records]
    found = [pmid for pmid in requested if pmid in records]

    # Plan before anything is written: each record's lean and full weight, with the path it will have.
    plan = []
    for pmid in found:
        record = records[pmid]
        has_abstract = bool(" ".join(record["sections"]))
        placeholder = "x" * _pubmed_abstract_path_length(pmid) if has_abstract else None
        lean = _pubmed_entry_cost(*_pubmed_entry(record, placeholder, False))
        full = _pubmed_entry_cost(*_pubmed_entry(record, placeholder, True)) if has_abstract else lean
        plan.append({"pmid": pmid, "lean": lean, "full": full, "chars": min(len(" ".join(record["sections"])), MAX_ABSTRACT_CHARS)})
    room = max(0, PUBMED_ANSWER_BUDGET - PUBMED_ANSWER_ENVELOPE)
    kept, weight = 0, 0
    while kept < len(plan) and weight + plan[kept]["lean"] + _PUBMED_DEFERRED_PMID_CHARS * (len(plan) - kept - 1) <= room:
        weight += plan[kept]["lean"]
        kept += 1
    deferred = [entry["pmid"] for entry in plan[kept:]]
    spare = room - weight - _PUBMED_DEFERRED_PMID_CHARS * len(deferred)
    inline_budget = PUBMED_INLINE_ABSTRACT_BUDGET
    for entry in plan[:kept]:
        extra = entry["full"] - entry["lean"]
        entry["inline"] = bool(extra) and entry["chars"] <= inline_budget and extra <= spare
        if entry["inline"]:
            inline_budget -= entry["chars"]
            spare -= extra

    items, sources, artifact_sha256s = [], [], {}
    without_abstract, unpreserved, not_inline = [], [], []
    for entry in plan[:kept]:
        pmid = entry["pmid"]
        record = records[pmid]
        captured = _preserve_pubmed_abstract(record) if " ".join(record["sections"]) else None
        item, source = _pubmed_entry(record, captured["path"] if captured else None, entry["inline"])
        if not " ".join(record["sections"]):
            without_abstract.append(pmid)
        else:
            if captured:
                artifact_sha256s[captured["path"]] = captured["sha256"]
            else:
                unpreserved.append(pmid)
            if not entry["inline"]:
                not_inline.append(pmid)
        items.append(item)
        sources.append(source)
    # An abstract that is neither in the answer nor in a file is nowhere: it is asked for again, on its own.
    lost = [pmid for pmid in not_inline if pmid in unpreserved]
    saved_elsewhere = [pmid for pmid in not_inline if pmid not in unpreserved]
    warnings = []
    if missing:
        warnings.append("PubMed returned no record for PMID %s." % ", ".join(missing))
    if without_abstract:
        warnings.append("PubMed has no abstract for PMID %s; screen those by full text or leave them out." % ", ".join(without_abstract))
    if unpreserved:
        warnings.append("The abstract of PMID %s could not be preserved, so it cannot carry a claim." % ", ".join(unpreserved))
    if lost:
        warnings.append("The abstract of PMID %s is not in this answer either; ask for it again on its own." % ", ".join(lost))
    if deferred:
        warnings.append("%d record(s) did not fit one answer and were left out, not preserved: PMID %s." % (len(deferred), ", ".join(deferred)))
    notes = []
    if saved_elsewhere:
        notes.append("%d abstract(s) are not carried in this answer, to keep it whole: PMID %s. Each is preserved at its artifactPath — read it there (or grep across .evimed-sources/pubmed/) and quote from that file."
                     % (len(saved_elsewhere), ", ".join(saved_elsewhere)))
    if deferred:
        notes.append("Ask for PMID %s in a following call, at most %d ids at a time; a call that asks for more than one answer holds is answered in part and says so."
                     % (", ".join(deferred), max(kept, 1)))
    data = {"items": items, "artifactSha256s": artifact_sha256s, "requested": len(requested)}
    if deferred:
        data["deferred"] = deferred
    result = {
        "status": "warning" if warnings else "success",
        "summary": "Fetched %d PubMed abstract(s) for %d requested id(s); %d preserved as quotable sources."
        % (len(items) - len(without_abstract), len(requested), len(artifact_sha256s)),
        "data": data,
        "sources": sources,
        "artifacts": list(artifact_sha256s),
    }
    if warnings:
        result["warnings"] = warnings
    if warnings or notes:
        result["next_actions"] = notes + ["Quote an abstract only through its artifactPath, and read the full text before claiming what the abstract does not state."]
    return result


def _ncbi_database(source_id, query, limit):
    database_map = {
        "pmc": "pmc",
        "pubmed": "pubmed",
        "mesh": "mesh",
        "clinvar": "clinvar",
        "dbsnp": "snp",
        "ncbi-gene": "gene",
        "ncbi-geo": "gds",
        "ncbi-protein": "protein",
        "ncbi-taxonomy": "taxonomy",
        "sra": "sra",
    }
    database = database_map[source_id]
    base = _base("EVIMED_NCBI_EUTILS_BASE_URL", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils")
    search_url = _url(base, "esearch.fcgi", _ncbi_params({
        "db": database, "term": query, "retmax": limit, "retmode": "json", "sort": "relevance",
    }))
    found = _ncbi_get_json(search_url)
    ids = [str(value) for value in _list(_dict(found.get("esearchresult")).get("idlist"))[:limit] if str(value).strip()]
    if not ids:
        return _metadata_result(source_id, [], [])
    summary_url = _url(base, "esummary.fcgi", _ncbi_params({"db": database, "id": ",".join(ids), "retmode": "json"}))
    payload = _dict(_ncbi_get_json(summary_url).get("result"))
    items = []
    sources = []
    for identifier in ids:
        record = _dict(payload.get(identifier))
        title = _first_text(record.get("title"), record.get("caption"), record.get("name"), record.get("description"), identifier)
        record_url = "https://www.ncbi.nlm.nih.gov/%s/%s/" % (
            urllib.parse.quote(database), urllib.parse.quote(identifier)
        )
        item = {
            "id": identifier,
            "title": title,
            "url": record_url,
            "description": _first_text(record.get("description"), record.get("summary"), title)[:1500],
        }
        if source_id == "pubmed":
            item["publicationTypes"] = _esummary_publication_types(record)
            item["hasAbstract"] = "Has Abstract" in _list(record.get("attributes"))
            item["evidenceLevel"] = "metadata"
        items.append(item)
        sources.append(_source(identifier, title, record_url, source_id))
    result = _metadata_result(source_id, items, sources)
    if source_id == "pubmed":
        result["next_actions"].append(
            "Fetch the abstracts of the records you keep with literature_search pmids=[...]; they are preserved and quotable."
        )
    return result


def _arxiv(query, limit):
    base = _base("EVIMED_ARXIV_BASE_URL", "https://export.arxiv.org")
    url = _url(base, "api/query", {"search_query": "all:%s" % query, "start": 0, "max_results": limit})
    try:
        root = ET.fromstring(_get_text(url))
    except ET.ParseError as error:
        raise PublicSourceError("public_source_invalid_response", "arXiv returned invalid Atom XML: %s." % error)
    namespace = {"a": "http://www.w3.org/2005/Atom"}
    items = []
    sources = []
    for entry in root.findall("a:entry", namespace)[:limit]:
        record_url = _first_text(entry.findtext("a:id", namespaces=namespace))
        identifier = record_url.rstrip("/").rsplit("/", 1)[-1]
        title = " ".join(_first_text(entry.findtext("a:title", namespaces=namespace)).split())
        authors = [
            _first_text(author.findtext("a:name", namespaces=namespace))
            for author in entry.findall("a:author", namespace)
        ]
        items.append({
            "id": identifier, "title": title, "url": record_url,
            "published": entry.findtext("a:published", default="", namespaces=namespace),
            "authors": authors,
        })
        sources.append(_source(identifier, title, record_url, "arxiv"))
    return _metadata_result("arxiv", items, sources, "arXiv records may be preprints and are not necessarily peer reviewed.")


def _europe_pmc(query, limit):
    base = _base("EVIMED_EUROPE_PMC_BASE_URL", "https://www.ebi.ac.uk/europepmc/webservices/rest")
    url = _url(base, "search", {"query": query, "format": "json", "pageSize": limit, "resultType": "core"})
    records = _list(_dict(_get_json(url).get("resultList")).get("result"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("pmid"), record.get("pmcid"), record.get("id"))
        title = _first_text(record.get("title"), identifier)
        record_url = "https://europepmc.org/article/%s/%s" % (
            urllib.parse.quote(_first_text(record.get("source"), "MED")), urllib.parse.quote(identifier)
        )
        abstract = _clean_abstract(record.get("abstractText"))
        item = {
            "id": identifier, "title": title, "url": record_url,
            "doi": record.get("doi"), "year": record.get("pubYear"),
            "evidenceLevel": "abstract" if abstract else "metadata",
        }
        if abstract:
            item["abstract"] = abstract
        items.append(item)
        sources.append(_source(identifier, title, record_url, "europe-pmc"))
    return _metadata_result("europe-pmc", items, sources)


MAX_REFERENCE_LIST = 400
REFERENCE_PAGE_SIZE = 1000
_PMID_IDENTIFIER = re.compile(r"^\s*(?:PMID\s*:?\s*)?(\d{1,9})\s*$", re.I)
_PMCID_IDENTIFIER = re.compile(r"^\s*(PMC\d{3,10})\s*$", re.I)
_DOI_IDENTIFIER = re.compile(r"^\s*(?:doi\s*:?\s*|https?://(?:dx\.)?doi\.org/)?(10\.\d{4,9}/\S+)\s*$", re.I)


def _europe_pmc_address(identifier):
    """The (source, id) Europe PMC files a work under, from a PMID, a PMCID or a DOI.

    A DOI is looked up once: Europe PMC's citation network is addressed by its
    own record ids, not by DOI.
    """
    pmid = _PMID_IDENTIFIER.match(identifier)
    if pmid:
        return "MED", pmid.group(1)
    pmcid = _PMCID_IDENTIFIER.match(identifier)
    if pmcid:
        return "PMC", pmcid.group(1).upper()
    doi = _DOI_IDENTIFIER.match(identifier)
    if not doi:
        raise PublicSourceError("invalid_input", "identifier must be a PMID, a PMCID or a DOI.")
    base = _base("EVIMED_EUROPE_PMC_BASE_URL", "https://www.ebi.ac.uk/europepmc/webservices/rest")
    url = _url(base, "search", {"query": 'DOI:"%s"' % doi.group(1).rstrip(".,;"), "format": "json", "pageSize": 1, "resultType": "lite"})
    records = _list(_dict(_get_json(url).get("resultList")).get("result"))
    if not records:
        raise PublicSourceError("public_source_not_found", "Europe PMC has no record for this DOI.")
    record = _dict(records[0])
    if record.get("pmid"):
        return "MED", str(record["pmid"])
    return _first_text(record.get("source"), "MED"), _first_text(record.get("id"))


def reference_list(arguments):
    """What a paper cites, or what cites it, from Europe PMC's citation network.

    The deterministic half of tracing a field's landmark trials: a guideline's
    or a systematic review's reference list is where the trials a synthesis
    must not miss are named, and reading it out of a PDF by hand is the kind of
    bookkeeping a model does badly. The model picks from the list; this only
    reports it, in the paper's own citation order. A reference Europe PMC could
    not match to a record has no id and is kept, because it is still in the list.
    """
    identifier = str(arguments.get("identifier") or "").strip()
    direction = arguments.get("direction") or "references"
    if direction not in ("references", "cited_by"):
        raise PublicSourceError("invalid_input", "direction must be references or cited_by.")
    limit = max(1, min(MAX_REFERENCE_LIST, int(arguments.get("limit") or 200)))
    source, record_id = _europe_pmc_address(identifier)
    base = _base("EVIMED_EUROPE_PMC_BASE_URL", "https://www.ebi.ac.uk/europepmc/webservices/rest")
    endpoint, list_key, item_key = ("references", "referenceList", "reference") if direction == "references" else ("citations", "citationList", "citation")
    items, sources, total = [], [], None
    page = 1
    while len(items) < limit and page <= 5:
        url = _url(base, "%s/%s/%s" % (urllib.parse.quote(source), urllib.parse.quote(record_id), endpoint),
                   {"page": page, "pageSize": REFERENCE_PAGE_SIZE, "format": "json"})
        body = _get_json(url, allow_not_found=True)
        if total is None and body.get("hitCount") is not None:
            total = body.get("hitCount")
        records = _list(_dict(body.get(list_key)).get(item_key))
        for record in records:
            if len(items) >= limit:
                break
            record = _dict(record)
            record_source = _first_text(record.get("source"))
            pmid = str(record.get("id")) if record_source == "MED" and record.get("id") else None
            title = _first_text(record.get("title"))
            record_url = "https://pubmed.ncbi.nlm.nih.gov/%s/" % pmid if pmid else (
                "https://europepmc.org/article/%s/%s" % (urllib.parse.quote(record_source), urllib.parse.quote(str(record.get("id"))))
                if record_source and record.get("id") else None)
            item = {
                "order": record.get("citedOrder") if direction == "references" else len(items) + 1,
                "pmid": pmid,
                "id": None if pmid else (str(record.get("id")) if record.get("id") else None),
                "source": record_source or None,
                "title": title or None,
                "authors": _first_text(record.get("authorString")) or None,
                "journal": _first_text(record.get("journalAbbreviation")) or None,
                "year": record.get("pubYear"),
                "type": _first_text(record.get("citationType")) or None,
                "url": record_url,
            }
            if direction == "cited_by" and record.get("citedByCount") is not None:
                item["citedByCount"] = record.get("citedByCount")
            items.append({key: value for key, value in item.items() if value is not None})
            if pmid or record_url:
                sources.append(_source(pmid or record.get("id"), title, record_url, "europe-pmc"))
        if len(records) < REFERENCE_PAGE_SIZE:
            break
        page += 1
    result = _metadata_result(
        "europe-pmc-references" if direction == "references" else "europe-pmc-citations",
        items,
        sources,
        "Bibliographic metadata from Europe PMC's citation network. A reference list says what a paper cites, "
        "not that the cited work supports anything; fetch the abstracts you choose with literature_search pmids.",
    )
    result.setdefault("data", {})
    result["data"]["work"] = {"source": source, "id": record_id, "direction": direction, "total": total, "returned": len(items)}
    return result


def _openalex_abstract_text(inverted_index):
    if not isinstance(inverted_index, dict):
        return None
    words = {}
    for word, positions in inverted_index.items():
        if not isinstance(word, str) or not isinstance(positions, list):
            continue
        for position in positions:
            if isinstance(position, int) and not isinstance(position, bool) and position >= 0:
                words[position] = word
    if not words:
        return None
    return _clean_abstract(" ".join(words[index] for index in sorted(words)))


def _openalex(query, limit):
    base = _base("EVIMED_OPENALEX_BASE_URL", "https://api.openalex.org")
    url = _url(base, "works", {"search": query, "per-page": limit, "select": "id,doi,title,publication_year,type,primary_location,abstract_inverted_index"})
    records = _list(_get_json(url).get("results"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("id"))
        title = _first_text(record.get("title"), identifier)
        record_url = _first_text(record.get("doi"), identifier)
        abstract = _openalex_abstract_text(record.get("abstract_inverted_index"))
        item = {
            "id": identifier, "title": title, "url": record_url,
            "year": record.get("publication_year"), "type": record.get("type"),
            "evidenceLevel": "abstract" if abstract else "metadata",
        }
        if abstract:
            item["abstract"] = abstract
        items.append(item)
        sources.append(_source(identifier, title, record_url, "openalex"))
    return _metadata_result("openalex", items, sources)


def _dailymed(query, limit):
    base = _base("EVIMED_DAILYMED_BASE_URL", "https://dailymed.nlm.nih.gov/dailymed/services/v2")
    url = _url(base, "spls.json", {"drug_name": query, "pagesize": min(limit, 100)})
    records = _list(_get_json(url).get("data"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("setid"), record.get("spl_version"))
        title = _first_text(record.get("title"), record.get("drug_name"), identifier)
        record_url = "https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "publishedDate": record.get("published_date")})
        sources.append(_source(identifier, title, record_url, "dailymed"))
    return _metadata_result("dailymed", items, sources, "DailyMed content is jurisdiction-specific labeling; confirm the current label version and product scope.")


def _pubchem(query, limit):
    base = _base("EVIMED_PUBCHEM_BASE_URL", "https://pubchem.ncbi.nlm.nih.gov/rest/pug")
    path = "compound/name/%s/property/Title,MolecularFormula,MolecularWeight,CanonicalSMILES,InChIKey/JSON" % urllib.parse.quote(query, safe="")
    url = "%s/%s" % (base, path)
    records = _list(_dict(_get_json(url).get("PropertyTable")).get("Properties"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = str(record.get("CID") or "")
        title = _first_text(record.get("Title"), query)
        record_url = "https://pubchem.ncbi.nlm.nih.gov/compound/%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "molecularFormula": record.get("MolecularFormula"), "molecularWeight": record.get("MolecularWeight"), "canonicalSmiles": record.get("ConnectivitySMILES") or record.get("CanonicalSMILES"), "inchiKey": record.get("InChIKey")})
        sources.append(_source(identifier, title, record_url, "pubchem"))
    return _metadata_result("pubchem", items, sources)


def _ols(source_id, query, limit, ontology):
    base = _base("EVIMED_OLS_BASE_URL", "https://www.ebi.ac.uk/ols4/api")
    url = _url(base, "search", {"q": query, "ontology": ontology, "rows": limit})
    records = _list(_dict(_get_json(url).get("response")).get("docs"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("obo_id"), record.get("short_form"), record.get("iri"))
        title = _first_text(record.get("label"), identifier)
        record_url = _first_text(record.get("iri"), url)
        items.append({"id": identifier, "title": title, "url": record_url, "ontology": ontology, "description": _first_text(*_list(record.get("description")), title)[:1500]})
        sources.append(_source(identifier, title, record_url, source_id))
    return _metadata_result(source_id, items, sources)


def rxnorm_drug_concepts(name, limit=10):
    """Resolve a drug name to RxNorm concept records through the public RxNav API."""
    base = _base("EVIMED_RXNORM_BASE_URL", "https://rxnav.nlm.nih.gov/REST")
    url = _url(base, "drugs.json", {"name": name})
    groups = _list(_dict(_get_json(url).get("drugGroup")).get("conceptGroup"))
    records = [entry for group in groups for entry in _list(_dict(group).get("conceptProperties"))][:limit]
    concepts = []
    for record in records:
        record = _dict(record)
        rxcui = str(record.get("rxcui") or "").strip()
        concept_name = str(record.get("name") or "").strip()
        if not rxcui or not concept_name:
            continue
        concepts.append({
            "rxcui": rxcui,
            "name": concept_name,
            "synonym": str(record.get("synonym") or "").strip(),
            "tty": str(record.get("tty") or "").strip(),
        })
    return concepts


def rxnorm_resolve(term):
    """Resolve a drug term to its RxNorm ingredient concept and synonyms, or None."""
    concepts = rxnorm_drug_concepts(term, _RXNORM_RESOLVE_LIMIT)
    if not concepts:
        return None
    preferred_concept = next(
        (item for item in concepts if item["tty"] == "IN"),
        next((item for item in concepts if item["tty"] == "PIN"), concepts[0]),
    )
    synonyms = []
    for concept in concepts:
        for value in (concept["name"], concept["synonym"]):
            if value and value not in synonyms:
                synonyms.append(value)
    return {
        "rxcui": preferred_concept["rxcui"],
        "preferred": preferred_concept["name"],
        "synonyms": synonyms[:20],
    }


# WHO's fourteen ATC anatomical main groups: the first letter of every code,
# so a reader sees what "B01AC06" is for without a second lookup.
ATC_ANATOMICAL_GROUPS = {
    "A": "Alimentary tract and metabolism", "B": "Blood and blood forming organs", "C": "Cardiovascular system",
    "D": "Dermatologicals", "G": "Genito-urinary system and sex hormones",
    "H": "Systemic hormonal preparations, excluding sex hormones and insulins", "J": "Antiinfectives for systemic use",
    "L": "Antineoplastic and immunomodulating agents", "M": "Musculo-skeletal system", "N": "Nervous system",
    "P": "Antiparasitic products, insecticides and repellents", "R": "Respiratory system", "S": "Sensory organs",
    "V": "Various",
}
_ATC_CODE = re.compile(r"^[A-Z]\d{2}[A-Z]{2}\d{2}$")


def rxnorm_atc(rxcui):
    """The ATC codes RxNorm carries for one ingredient, with their class names.

    Two RxNav calls: the concept's ATC property gives the full seven-character
    codes (B01AC06), RxClass names the fourth-level class each belongs to
    (B01AC, platelet aggregation inhibitors). The codes are WHO's, as NLM
    redistributes them in RxNorm; nothing here assigns one. An ingredient with
    several (aspirin: A01AD05, B01AC06, N02BA01) keeps all of them, because the
    indication decides which applies and that is the report's judgement."""
    identifier = str(rxcui or "").strip()
    if not re.fullmatch(r"\d{1,10}", identifier):
        return []
    base = _base("EVIMED_RXNORM_BASE_URL", "https://rxnav.nlm.nih.gov/REST")
    properties = _list(_dict(_get_json(_url(base, "rxcui/%s/property.json" % identifier, {"propName": "ATC"})).get("propConceptGroup")).get("propConcept"))
    codes = []
    for record in properties:
        code = str(_dict(record).get("propValue") or "").strip().upper()
        if _ATC_CODE.match(code) and code not in codes:
            codes.append(code)
    if not codes:
        return []
    names = {}
    try:
        classes = _get_json(_url(base, "rxclass/class/byRxcui.json", {"rxcui": identifier, "relaSource": "ATC"}))
        info = _dict(classes.get("rxclassDrugInfoList"))
        for record in _list(info.get("rxclassDrugInfo")) or _list(info.get("rxclassMinConceptItem")):
            record = _dict(record)
            item = _dict(record.get("rxclassMinConceptItem")) or record
            if str(_dict(record.get("minConcept")).get("rxcui") or identifier) != identifier:
                continue
            class_id = str(item.get("classId") or "").strip().upper()
            if class_id:
                names[class_id] = str(item.get("className") or "").strip()
    except PublicSourceError:
        # The codes stand without their names: the classification is the fact,
        # the name only helps a reader.
        names = {}
    return [{
        "code": code,
        "class": code[:5],
        "className": names.get(code[:5]) or None,
        "anatomicalGroup": ATC_ANATOMICAL_GROUPS.get(code[0]),
    } for code in codes[:12]]


def mesh_descriptor(term, narrower_limit=20):
    """A free-text term mapped to its MeSH descriptor, for building a query.

    E-utilities, keyless, through the gateway: `esearch db=mesh` finds
    candidate records, `esummary` gives each record's entry terms, tree numbers
    and child descriptors. The record whose own entry terms contain the term
    wins; otherwise the first descriptor NCBI ranked. Returns None when MeSH
    has nothing — MeSH is English, so a Chinese term finds nothing and the
    caller says so rather than guessing a translation.

    What comes back is what a recall-oriented PubMed query is built from: the
    heading (which PubMed explodes to every narrower descriptor by default),
    its entry terms for the title/abstract field, the narrower descriptors by
    name, and one query string that combines them."""
    text = " ".join(str(term or "").strip().split())[:200]
    if not text:
        return None
    base = _base("EVIMED_PUBMED_BASE_URL", "https://eutils.ncbi.nlm.nih.gov/entrez/eutils")
    found = _ncbi_get_json(_url(base, "esearch.fcgi", _ncbi_params({"db": "mesh", "term": text, "retmax": 5, "retmode": "json"})))
    ids = [str(value) for value in _list(_dict(found.get("esearchresult")).get("idlist")) if str(value).strip()][:5]
    if not ids:
        return None
    summary = _dict(_ncbi_get_json(_url(base, "esummary.fcgi", _ncbi_params({"db": "mesh", "id": ",".join(ids), "retmode": "json"}))).get("result"))
    records = [_dict(summary.get(identifier)) for identifier in ids if str(_dict(summary.get(identifier)).get("ds_meshui") or "").startswith("D")]
    if not records:
        return None
    wanted = text.casefold()
    chosen = next(
        (record for record in records if any(str(name).casefold() == wanted for name in _list(record.get("ds_meshterms")))),
        records[0],
    )
    terms = [str(name).strip() for name in _list(chosen.get("ds_meshterms")) if str(name).strip()]
    heading = terms[0] if terms else text
    links = [_dict(link) for link in _list(chosen.get("ds_idxlinks"))]
    tree_numbers = [str(link.get("treenum")) for link in links if link.get("treenum")]
    child_ids = []
    for link in links:
        for child in _list(link.get("children")):
            child = str(child)
            # Descriptor uids are 68 followed by the D-number's digits; the
            # rest are supplementary concepts, which are not narrower headings.
            if child.startswith("68") and child not in child_ids:
                child_ids.append(child)
    narrower = []
    if child_ids and narrower_limit:
        try:
            children = _dict(_ncbi_get_json(_url(base, "esummary.fcgi", _ncbi_params({"db": "mesh", "id": ",".join(child_ids[:narrower_limit]), "retmode": "json"}))).get("result"))
            for child in child_ids[:narrower_limit]:
                names = _list(_dict(children.get(child)).get("ds_meshterms"))
                if names:
                    narrower.append({"descriptorUi": str(_dict(children.get(child)).get("ds_meshui") or ""), "name": str(names[0])})
        except PublicSourceError:
            narrower = []
    entry_terms = [name for name in terms[1:] if "," not in name][:15]
    query = " OR ".join(['"%s"[MeSH Terms]' % heading] + ['"%s"[tiab]' % name for name in [heading] + entry_terms[:8]])
    return {
        "descriptorUi": str(chosen.get("ds_meshui") or ""),
        "name": heading,
        "entryTerms": entry_terms,
        "treeNumbers": tree_numbers[:10],
        "narrower": narrower,
        "scopeNote": str(chosen.get("ds_scopenote") or "").strip()[:600] or None,
        "pubmedQuery": query,
        "url": "https://www.ncbi.nlm.nih.gov/mesh/%s" % urllib.parse.quote(str(chosen.get("uid") or "")),
    }


def _metadata_fallback_allowed(error):
    # A provider's alternate metadata surface is not a way around rate limits
    # or authorization. Only transport failures and explicit 5xx responses qualify.
    return error.code == "public_source_unavailable" or (
        error.code == "public_source_http_error" and re.search(r"\bHTTP 5\d\d\b", str(error)) is not None
    )


def _complete_metadata_index(payload, key, required):
    if not isinstance(payload, dict) or any(payload.get(name) for name in (
        "@odata.nextLink", "nextLink", "next", "nextPage", "next_page", "truncated", "hasMore", "has_more",
    )):
        raise PublicSourceError("public_source_invalid_response", "The official metadata index is not a complete single response.")
    records = payload.get(key)
    if not isinstance(records, list) or not records or any(
        not isinstance(record, dict) or any(not isinstance(record.get(field), str) or not record[field].strip() for field in required)
        for record in records
    ):
        raise PublicSourceError("public_source_invalid_response", "The official metadata index has an invalid record shape.")
    if any(name in payload and payload[name] != len(records) for name in ("@odata.count", "total", "totalCount")):
        raise PublicSourceError("public_source_invalid_response", "The official metadata index count does not cover the complete response.")
    return records


def _simple_json_source(source_id, query, limit):
    metadata_resolution = None
    if source_id == "cbioportal":
        base = _base("EVIMED_CBIOPORTAL_BASE_URL", "https://www.cbioportal.org/api")
        url = _url(base, "studies", {"keyword": query, "pageSize": limit, "pageNumber": 0})
        records = _list(_get_json_value(url))
        get_id = lambda r: r.get("studyId")
        get_title = lambda r: r.get("name")
        get_url = lambda r, i: "https://www.cbioportal.org/study/summary?id=%s" % urllib.parse.quote(i)
    elif source_id == "gdc-tcga":
        base = _base("EVIMED_GDC_BASE_URL", "https://api.gdc.cancer.gov")
        url = _url(base, "projects", {"size": 200, "pretty": "false", "fields": "project_id,name,disease_type,primary_site"})
        candidates = _list(_dict(_get_json(url).get("data")).get("hits"))
        needle = query.casefold()
        records = [record for record in candidates if needle in " ".join(str(_dict(record).get(key) or "") for key in ("project_id", "name", "disease_type", "primary_site")).casefold()][:limit]
        get_id = lambda r: r.get("project_id") or r.get("id")
        get_title = lambda r: r.get("name")
        get_url = lambda r, i: "https://portal.gdc.cancer.gov/projects/%s" % urllib.parse.quote(i)
    elif source_id == "monarch":
        base = _base("EVIMED_MONARCH_BASE_URL", "https://api.monarchinitiative.org/v3/api")
        url = _url(base, "search", {"q": query, "limit": limit})
        records = _list(_get_json(url).get("items"))
        get_id = lambda r: r.get("id")
        get_title = lambda r: r.get("name") or r.get("label")
        get_url = lambda r, i: "https://monarchinitiative.org/%s" % urllib.parse.quote(i, safe=":")
    elif source_id == "ena":
        base = _base("EVIMED_ENA_BASE_URL", "https://www.ebi.ac.uk/ena/portal/api")
        normalized_query = " ".join(query.replace('"', "").split())
        url = _url(base, "search", {
            "result": "study",
            "query": 'study_title="%s"' % normalized_query,
            "format": "json",
            "limit": limit,
        })
        records = _list(_get_json_value(url))
        get_id = lambda r: r.get("study_accession") or r.get("accession")
        get_title = lambda r: r.get("study_title") or r.get("description")
        get_url = lambda r, i: "https://www.ebi.ac.uk/ena/browser/view/%s" % urllib.parse.quote(i)
    elif source_id == "interpro":
        base = _base("EVIMED_INTERPRO_BASE_URL", "https://www.ebi.ac.uk/interpro/api")
        url = _url(base, "entry/all", {"search": query, "page_size": limit})
        records = _list(_get_json(url).get("results"))
        get_id = lambda r: _dict(r.get("metadata")).get("accession")
        get_title = lambda r: _dict(r.get("metadata")).get("name")
        get_url = lambda r, i: "https://www.ebi.ac.uk/interpro/entry/InterPro/%s/" % urllib.parse.quote(i)
    elif source_id == "jaspar":
        base = _base("EVIMED_JASPAR_BASE_URL", "https://jaspar.elixir.no/api/v1")
        url = _url(base, "matrix/", {"search": query, "page_size": limit})
        records = _list(_get_json(url).get("results"))
        get_id = lambda r: r.get("matrix_id")
        get_title = lambda r: r.get("name")
        get_url = lambda r, i: "https://jaspar.elixir.no/matrix/%s/" % urllib.parse.quote(i)
    elif source_id == "pride":
        base = _base("EVIMED_PRIDE_BASE_URL", "https://www.ebi.ac.uk/pride/ws/archive/v2")
        url = _url(base, "search/projects", {"keyword": query, "page": 0, "pageSize": limit})
        payload = _get_json_value(url)
        records = _list(payload) or _list(_dict(_dict(payload).get("_embedded")).get("projects")) or _list(_dict(payload).get("projects"))
        get_id = lambda r: r.get("accession")
        get_title = lambda r: r.get("title")
        get_url = lambda r, i: "https://www.ebi.ac.uk/pride/archive/projects/%s" % urllib.parse.quote(i)
    elif source_id == "quickgo":
        base = _base("EVIMED_QUICKGO_BASE_URL", "https://www.ebi.ac.uk/QuickGO/services")
        url = _url(base, "ontology/go/search", {"query": query, "limit": limit})
        records = _list(_get_json(url).get("results"))
        get_id = lambda r: r.get("id")
        get_title = lambda r: r.get("name")
        get_url = lambda r, i: "https://www.ebi.ac.uk/QuickGO/term/%s" % urllib.parse.quote(i, safe=":")
    elif source_id == "reactome":
        base = _base("EVIMED_REACTOME_BASE_URL", "https://reactome.org/ContentService")
        url = _url(base, "search/query", {"query": query, "species": "Homo sapiens", "cluster": "true"})
        groups = _list(_get_json(url).get("results"))
        records = [entry for group in groups for entry in _list(_dict(group).get("entries"))][:limit]
        get_id = lambda r: r.get("stId") or r.get("dbId")
        get_title = lambda r: r.get("name")
        get_url = lambda r, i: "https://reactome.org/content/detail/%s" % urllib.parse.quote(str(i))
    elif source_id == "string":
        base = _base("EVIMED_STRING_BASE_URL", "https://string-db.org/api")
        # STRING separates multiple identifiers with a carriage return. A gene
        # list joined by spaces or commas is read as one unknown identifier and
        # resolves to nothing, which is how a network query silently comes back
        # empty instead of returning the proteins it named.
        identifiers = "\r".join(part for part in re.split(r"[\s,;]+", query.strip()) if part)
        url = _url(base, "json/resolve", {"identifiers": identifiers or query, "species": 9606, "limit": limit})
        records = _list(_get_json_value(url))
        get_id = lambda r: r.get("stringId")
        get_title = lambda r: r.get("preferredName")
        get_url = lambda r, i: "https://string-db.org/network/%s" % urllib.parse.quote(i)
    elif source_id == "uniprot":
        base = _base("EVIMED_UNIPROT_BASE_URL", "https://rest.uniprot.org")
        url = _url(base, "uniprotkb/search", {"query": query, "format": "json", "size": limit})
        records = _list(_get_json(url).get("results"))
        get_id = lambda r: r.get("primaryAccession")
        get_title = lambda r: _dict(_dict(r.get("proteinDescription")).get("recommendedName")).get("fullName", {}).get("value") if isinstance(_dict(_dict(r.get("proteinDescription")).get("recommendedName")).get("fullName"), dict) else r.get("uniProtkbId")
        get_url = lambda r, i: "https://www.uniprot.org/uniprotkb/%s/entry" % urllib.parse.quote(i)
    elif source_id == "mygene":
        base = _base("EVIMED_MYGENE_BASE_URL", "https://mygene.info/v3")
        url = _url(base, "query", {"q": query, "size": limit, "fields": "symbol,name,entrezgene,taxid"})
        records = _list(_get_json(url).get("hits"))
        get_id = lambda r: r.get("_id")
        get_title = lambda r: r.get("name") or r.get("symbol")
        get_url = lambda r, i: "https://mygene.info/v3/gene/%s" % urllib.parse.quote(i)
    elif source_id == "myvariant":
        base = _base("EVIMED_MYVARIANT_BASE_URL", "https://myvariant.info/v1")
        url = _url(base, "query", {"q": query, "size": limit, "fields": "_id,dbsnp,clinvar,hg19,hg38"})
        records = _list(_get_json(url).get("hits"))
        get_id = lambda r: r.get("_id")
        get_title = lambda r: r.get("_id")
        get_url = lambda r, i: "https://myvariant.info/v1/variant/%s" % urllib.parse.quote(i, safe=":><")
    elif source_id == "who-gho":
        base = _base("EVIMED_WHO_GHO_BASE_URL", "https://ghoapi.azureedge.net/api")
        url = _url(base, "Indicator", {"$filter": "contains(IndicatorName,'%s')" % query.replace("'", ""), "$top": limit})
        try:
            records = _list(_get_json(url).get("value"))
        except PublicSourceError as error:
            if not _metadata_fallback_allowed(error):
                raise
            index_url = base + "/Indicator"
            index = _complete_metadata_index(_get_json(index_url), "value", ("IndicatorCode", "IndicatorName"))
            records = [record for record in index if query.casefold() in record["IndicatorName"].casefold()][:limit]
            metadata_resolution = {"mode": "complete-official-metadata-index", "url": index_url,
                                   "recordsInspected": len(index), "completeIndex": True,
                                   "queryMode": "indicator-name-substring"}
        get_id = lambda r: r.get("IndicatorCode")
        get_title = lambda r: r.get("IndicatorName")
        get_url = lambda r, i: "https://www.who.int/data/gho/indicator-metadata-registry/imr-details/%s" % urllib.parse.quote(i)
    elif source_id == "rxnorm":
        records = rxnorm_drug_concepts(query, limit)
        get_id = lambda r: r.get("rxcui")
        get_title = lambda r: r.get("name")
        get_url = lambda r, i: "https://mor.nlm.nih.gov/RxNav/search?searchBy=RXCUI&searchTerm=%s" % urllib.parse.quote(i)
    else:
        raise PublicSourceError("public_source_unsupported", "No public connector is available for %s." % source_id)

    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(get_id(record))
        title = _first_text(get_title(record), identifier)
        record_url = get_url(record, identifier)
        items.append({"id": identifier, "title": title, "url": record_url})
        sources.append(_source(identifier, title, record_url, source_id))
    result = _metadata_result(source_id, items, sources)
    if metadata_resolution is not None:
        result["data"]["resolution"] = metadata_resolution
        result["warnings"].append("The filtered WHO endpoint was unavailable; matching used its complete official indicator-name index. These are indicator metadata, not observation values.")
    return result


PROSPERO_SEARCH_URL = "https://www.crd.york.ac.uk/PROSPERO/api/search"
# The registry's own page size, so that a record's position names its page; and how far one query can be read: ten pages, the most the
# gateway admits (`PROSPERO_MAX_PAGE`, publicSourceGateway.mjs). Both are said in the answer, never left to be guessed from a count.
PROSPERO_PAGE_SIZE = 50
PROSPERO_REACHABLE = 500


def _prospero_term(query):
    """PROSPERO reads a bare `gout colchicine` as one phrase (1 hit, against 101 for `gout AND colchicine`, 2026-11-02),
    so words with no operator of their own are joined with AND. A query that already has operators or quotes goes as written."""
    text = " ".join(str(query or "").split())
    if '"' in text or re.search(r"\b(?:AND|OR|NOT)\b|:[A-Z]{2,}\b", text):
        return text
    return " AND ".join(text.split(" "))


def _prospero(query, limit, offset=0):
    """Registered systematic reviews: what a new Meta would collide with before anything is published.

    The search the registry's own public page sends (recorded 2026-11-02), anonymous; the request's token header is the
    gateway's to add (`publicSourceGateway.mjs`). Without this connector a duplicate check had no way to see a review in
    progress, and in one real test (2026-11-02) that was where most of the false gaps came from.

    The registry reports how many registrations match, and a read of ten of 101 is not an answer about the other ninety-one: a topic was
    called open on it. So the answer states how many were read of how many, says it is partial when it is, and names the `offset` that
    reads on; the registry is paged through (its own pages of 50) to reach the records asked for, up to `PROSPERO_REACHABLE`.
    """
    from source_outcome import complete, more_available, truncated  # lazy: it imports this module
    if offset + limit > PROSPERO_REACHABLE:
        raise PublicSourceError(
            "public_source_query_invalid",
            "PROSPERO can be read as far as its first %d registrations for one query; offset %d with limit %d goes past that. Narrow the query instead." % (PROSPERO_REACHABLE, offset, limit),
        )
    term = _prospero_term(query)
    first_page, last_page = offset // PROSPERO_PAGE_SIZE + 1, (offset + limit - 1) // PROSPERO_PAGE_SIZE + 1
    hits, total = [], None
    for page in range(first_page, last_page + 1):
        body = {"term": term, "actual": term, "line": 1, "page": page, "nperpage": PROSPERO_PAGE_SIZE, "sort": "score", "sortorder": "desc", "filters": [], "download": False}
        answer = _get_json_value(PROSPERO_SEARCH_URL, method="POST", json_body=body)
        line = answer[0] if isinstance(answer, list) and answer else {}
        if not isinstance(line, dict) or "retvals" not in line:
            message = _dict(answer).get("errormessage") if isinstance(answer, dict) else None
            raise PublicSourceError("public_source_invalid_response", "PROSPERO did not return a search result%s." % (": %s" % message if isinstance(message, str) else ""))
        total = line.get("hits") if isinstance(line.get("hits"), int) else total
        page_hits = _list(_dict(_dict(line.get("retvals")).get("hits")).get("hits"))
        hits.extend(page_hits)
        if len(page_hits) < PROSPERO_PAGE_SIZE:
            break
    asked = hits[offset - (first_page - 1) * PROSPERO_PAGE_SIZE:][:limit]
    items, sources = [], []
    for value in asked:
        record = _dict(_dict(value).get("_source"))
        identifier = str(record.get("accessionnumber") or "").strip()
        if not identifier:
            continue
        title = " ".join(re.sub(r"<[^>]+>", " ", html.unescape(str(record.get("title") or identifier))).split())
        record_url = "https://www.crd.york.ac.uk/PROSPERO/view/%s" % urllib.parse.quote(identifier)
        item = {
            "id": identifier, "title": title, "url": record_url, "reviewStatus": record.get("reviewstatus"),
            "year": record.get("yearfirstpublished"),
        }
        items.append({key: field for key, field in item.items() if field not in (None, "", [])})
        sources.append(_source(identifier, title, record_url, "prospero"))
    result = _metadata_result(
        "prospero", items, sources,
        "A registration records a planned review, not a finding; open the record for its question, status and dates.",
    )
    result["data"]["total"] = total
    result["data"]["term"] = term
    read = offset + len(asked)
    if items and isinstance(total, int) and read < total:
        if read >= PROSPERO_REACHABLE:
            outcome = truncated(
                kept=read, limit=PROSPERO_REACHABLE, unit="registrations", total=total,
                how="Only the first %d of %d matching registrations can be read for one query: narrow the query (a more specific condition or intervention) to see the rest." % (PROSPERO_REACHABLE, total),
            )
        else:
            outcome = more_available(
                returned=read, total=total, next_arguments={"offset": read},
                how="%d of %d matching registrations have been read; call again with offset=%d for the next ones." % (read, total, read),
            )
        result["data"]["outcome"] = outcome
        result["summary"] = "Read %d of %d matching PROSPERO registrations (a partial read; the rest have not been seen)." % (read, total)
        result["warnings"].append(
            "Do not conclude that no registered review covers this topic from a partial read: %d of %d registrations were read. %s"
            % (read, total, outcome["how"] if outcome["state"] == "truncated" else "Read on with offset=%d, or narrow the query." % read)
        )
    elif items:
        result["data"]["outcome"] = complete(returned=read, total=total)
    return result


def _isrctn(query, limit):
    base = _base("EVIMED_ISRCTN_BASE_URL", "https://www.isrctn.com")
    url = _url(base, "api/query/format/default", {"q": query, "limit": limit})
    try:
        root = ET.fromstring(_get_text(url))
    except ET.ParseError as error:
        raise PublicSourceError("public_source_invalid_response", "ISRCTN returned invalid XML: %s." % error)
    items, sources = [], []
    for wrapper in root.findall("{*}fullTrial")[:limit]:
        trial = wrapper.find("{*}trial")
        if trial is None:
            continue
        identifier = _first_text(trial.get("publicIdentifierCanonical"), trial.findtext("{*}isrctn"))
        title = _first_text(trial.findtext("{*}trialDescription/{*}title"), identifier)
        record_url = "https://www.isrctn.com/%s" % urllib.parse.quote(identifier)
        items.append({
            "id": identifier,
            "title": title,
            "url": record_url,
            "scientificTitle": _first_text(trial.findtext("{*}trialDescription/{*}scientificTitle"), title),
            "lastUpdated": trial.get("lastUpdated"),
        })
        sources.append(_source(identifier, title, record_url, "isrctn"))
    return _metadata_result("isrctn", items, sources, "Registry metadata does not establish trial quality, completion, or reported results.")


def _preprint(server, query, limit):
    doi = query.strip()
    if doi.casefold().startswith("https://doi.org/"):
        doi = doi[16:]
    if not re.fullmatch(r"10\.\d{4,9}/[-._;()/:A-Za-z0-9]+", doi):
        raise PublicSourceError(
            "public_source_query_invalid",
            "%s connector currently requires an exact DOI; broad text search is not exposed by the official API." % server,
        )
    base = _base("EVIMED_BIORXIV_BASE_URL", "https://api.biorxiv.org")
    url = "%s/details/%s/%s/na/json" % (base, server, urllib.parse.quote(doi, safe="/"))
    records = _list(_get_json(url).get("collection"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("doi"), doi)
        title = _first_text(record.get("title"), identifier)
        record_url = "https://doi.org/%s" % urllib.parse.quote(identifier, safe="/")
        items.append({
            "id": identifier, "doi": identifier, "title": title, "url": record_url,
            "date": record.get("date"), "version": record.get("version"),
            "category": record.get("category"), "license": record.get("license"),
        })
        sources.append(_source(identifier, title, record_url, server))
    return _metadata_result(server, items, sources, "%s records are preprints and may not be peer reviewed." % server)


def _chembl(query, limit):
    base = _base("EVIMED_CHEMBL_BASE_URL", "https://www.ebi.ac.uk/chembl/api/data")
    url = _url(base, "molecule/search.json", {"q": query, "limit": limit})
    records = _list(_get_json(url).get("molecules"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("molecule_chembl_id"))
        title = _first_text(record.get("pref_name"), identifier)
        record_url = "https://www.ebi.ac.uk/chembl/explore/compound/%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "maxPhase": record.get("max_phase"), "moleculeType": record.get("molecule_type")})
        sources.append(_source(identifier, title, record_url, "chembl"))
    return _metadata_result("chembl", items, sources)


def _bindingdb(query, limit):
    accession = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{6,10}(?:-\d+)?", accession):
        raise PublicSourceError("public_source_query_invalid", "BindingDB connector requires a UniProt accession.")
    base = _base("EVIMED_BINDINGDB_BASE_URL", "https://bindingdb.org/rest")
    url = _url(base, "getLigandsByUniprots", {"uniprot": accession, "cutoff": 10, "response": "application/json"})
    payload = _get_json(url)
    response = next((value for key, value in payload.items() if key.casefold().endswith("response") and isinstance(value, dict)), {})
    records = _list(response.get("affinities"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("monomerid"), record.get("doi"), record.get("pmid"))
        title = "%s %s=%s" % (_first_text(record.get("query"), accession), _first_text(record.get("affinity_type"), "affinity"), _first_text(record.get("affinity"), "not reported"))
        record_url = "https://www.bindingdb.org/rwd/bind/chemsearch/marvin/MolStructure.jsp?monomerid=%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "doi": record.get("doi"), "pmid": record.get("pmid"), "affinityType": record.get("affinity_type"), "affinity": record.get("affinity")})
        sources.append(_source(identifier, title, record_url, "bindingdb"))
    return _metadata_result("bindingdb", items, sources, "Binding measurements require assay-context, units, and primary-publication verification.")


def _clinpgx(query, limit):
    base = _base("EVIMED_CLINPGX_BASE_URL", "https://api.clinpgx.org/v1/data")
    url = _url(base, "chemical", {"name": query})
    records = _list(_get_json(url).get("data"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("id"))
        title = _first_text(record.get("name"), identifier)
        record_url = "https://www.clinpgx.org/chemical/%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "types": _list(record.get("types"))})
        sources.append(_source(identifier, title, record_url, "clinpgx-pharmgkb"))
    return _metadata_result("clinpgx-pharmgkb", items, sources, "Chemical records are entry points; verify the relevant guideline or annotation before clinical interpretation.")


def _gwas_catalog(query, limit):
    base = _base("EVIMED_GWAS_BASE_URL", "https://www.ebi.ac.uk/gwas/rest/api/v2")
    url = _url(base, "studies", {"diseaseTrait": query, "size": limit})
    records = _list(_dict(_get_json(url).get("_embedded")).get("studies"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("accession_id"))
        title = _first_text(record.get("disease_trait"), identifier)
        record_url = "https://www.ebi.ac.uk/gwas/studies/%s" % urllib.parse.quote(identifier)
        # Whether full summary statistics exist, and for whom, is what decides
        # if a study can be an MR source (mendelian_randomization gwas_catalog).
        items.append({"id": identifier, "title": title, "url": record_url, "pubmedId": record.get("pubmed_id"),
                      "initialSampleSize": record.get("initial_sample_size"),
                      "fullSummaryStatistics": record.get("full_summary_stats_available"),
                      "discoveryAncestry": record.get("discovery_ancestry")})
        sources.append(_source(identifier, title, record_url, "gwas-catalog-ebi"))
    return _metadata_result("gwas-catalog-ebi", items, sources, "GWAS associations require ancestry, phenotype, harmonization, and multiple-testing context.")


def _alphafold(query, limit):
    accession = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{6,10}(?:-\d+)?", accession):
        raise PublicSourceError("public_source_query_invalid", "AlphaFold DB connector requires a UniProt accession.")
    base = _base("EVIMED_ALPHAFOLD_BASE_URL", "https://alphafold.ebi.ac.uk/api")
    url = "%s/prediction/%s" % (base, urllib.parse.quote(accession))
    records = _list(_retry_json_value(url))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("modelEntityId"), accession)
        title = _first_text(record.get("uniprotDescription"), record.get("uniprotAccession"), identifier)
        record_url = "https://alphafold.ebi.ac.uk/entry/%s" % urllib.parse.quote(accession)
        items.append({"id": identifier, "title": title, "url": record_url, "uniprotAccession": record.get("uniprotAccession"), "modelVersion": record.get("latestVersion"), "globalMetricValue": record.get("globalMetricValue")})
        sources.append(_source(identifier, title, record_url, "alphafold-db-predicted-protein-structures"))
    return _metadata_result("alphafold-db-predicted-protein-structures", items, sources, "Predicted structures require confidence and experimental-context review.")


def _emdb(query, limit):
    base = _base("EVIMED_EMDB_BASE_URL", "https://www.ebi.ac.uk/emdb/api")
    normalized = " ".join(query.split())
    url = _url(base, "search/title:%s" % urllib.parse.quote(normalized, safe=""), {"rows": limit})
    records = _list(_get_json_value(url))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("emdb_id"), record.get("_id"))
        title = _first_text(_dict(record.get("admin")).get("title"), identifier)
        record_url = "https://www.ebi.ac.uk/emdb/%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "version": record.get("version")})
        sources.append(_source(identifier, title, record_url, "emdb-electron-microscopy-data-bank"))
    return _metadata_result("emdb-electron-microscopy-data-bank", items, sources)


def _encode(query, limit):
    base = _base("EVIMED_ENCODE_BASE_URL", "https://www.encodeproject.org")
    url = _url(base, "search/", {"type": "Experiment", "searchTerm": query, "limit": limit, "format": "json"})
    records = _list(_get_json(url).get("@graph"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("accession"), record.get("@id"))
        title = _first_text(record.get("description"), record.get("assay_title"), record.get("assay_term_name"), identifier)
        relative = _first_text(record.get("@id"), "/experiments/%s/" % identifier)
        record_url = urllib.parse.urljoin(base + "/", relative)
        items.append({"id": identifier, "title": title, "url": record_url, "assay": record.get("assay_title") or record.get("assay_term_name"), "status": record.get("status")})
        sources.append(_source(identifier, title, record_url, "encode-encyclopedia-of-dna-elements"))
    return _metadata_result("encode-encyclopedia-of-dna-elements", items, sources)


def _ensembl(query, limit):
    symbol = query.strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{1,64}", symbol):
        raise PublicSourceError("public_source_query_invalid", "Ensembl connector requires a gene symbol.")
    base = _base("EVIMED_ENSEMBL_BASE_URL", "https://rest.ensembl.org")
    url = _url(base, "lookup/symbol/homo_sapiens/%s" % urllib.parse.quote(symbol), {"expand": 0})
    record = _retry_json_value(url)
    if not isinstance(record, dict):
        raise PublicSourceError("public_source_invalid_response", "Ensembl returned a non-object JSON response.")
    records = [record]
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("id"))
        title = _first_text(record.get("display_name"), record.get("description"), symbol)
        record_url = "https://www.ensembl.org/Homo_sapiens/Gene/Summary?g=%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "description": record.get("description"), "assembly": record.get("assembly_name"), "biotype": record.get("biotype")})
        sources.append(_source(identifier, title, record_url, "ensembl"))
    return _metadata_result("ensembl", items, sources)


def _gtex(query, limit):
    base = _base("EVIMED_GTEX_BASE_URL", "https://gtexportal.org/api/v2")
    url = _url(base, "reference/gene", {"geneId": query, "pageSize": limit})
    records = _list(_get_json(url).get("data"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("gencodeId"), record.get("entrezGeneId"))
        title = _first_text(record.get("geneSymbol"), record.get("description"), identifier)
        record_url = "https://gtexportal.org/home/gene/%s" % urllib.parse.quote(_first_text(record.get("geneSymbol"), identifier))
        items.append({"id": identifier, "title": title, "url": record_url, "description": record.get("description"), "genomeBuild": record.get("genomeBuild")})
        sources.append(_source(identifier, title, record_url, "gtex-genotype-tissue-expression"))
    return _metadata_result("gtex-genotype-tissue-expression", items, sources)


def _human_protein_atlas(query, limit):
    base = _base("EVIMED_HPA_BASE_URL", "https://www.proteinatlas.org")
    url = _url(base, "api/search_download.php", {"search": query, "format": "json", "columns": "g,gs,up"})
    records = _list(_get_gzip_json(url))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("Gene"), record.get("gene"), record.get("Ensembl"), record.get("Uniprot"))
        title = _first_text(record.get("Gene synonym"), record.get("Gene name"), record.get("Gene"), identifier)
        record_url = "https://www.proteinatlas.org/%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "uniprot": record.get("Uniprot")})
        sources.append(_source(identifier, title, record_url, "human-protein-atlas-hpa"))
    return _metadata_result("human-protein-atlas-hpa", items, sources)


def _alliancemine(query, limit):
    # MouseMine was retired: www.mousemine.org still redirects port 80 to HTTPS
    # but its TLS listener resets, and the InterMine registry no longer lists it.
    # MGI's model-organism data now lives in the Alliance of Genome Resources'
    # AllianceMine, which serves the same InterMine search API.
    base = _base("EVIMED_ALLIANCEMINE_BASE_URL", "https://alliancemine.alliancegenome.org/alliancemine/service")
    url = _url(base, "search", {"q": query, "format": "json"})
    records = _list(_get_json(url).get("results"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record); fields = _dict(record.get("fields"))
        identifier = _first_text(fields.get("primaryIdentifier"), record.get("id"))
        title = _first_text(fields.get("symbol"), fields.get("name"), identifier)
        record_url = "https://alliancemine.alliancegenome.org/alliancemine/report.do?id=%s" % urllib.parse.quote(str(record.get("id") or identifier))
        # AllianceMine spans several model organisms, so the organism belongs on
        # every record; its search returns shortName where MouseMine gave commonName.
        organism = _first_text(fields.get("organism.shortName"), fields.get("organism.commonName"))
        items.append({"id": identifier, "title": title, "url": record_url, "type": record.get("type"), "organism": organism})
        sources.append(_source(identifier, title, record_url, "alliancemine-alliance-of-genome-resources-intermine-based"))
    return _metadata_result("alliancemine-alliance-of-genome-resources-intermine-based", items, sources)


def _metabolomics_workbench(query, limit):
    identifier = query.strip().upper()
    if not re.fullmatch(r"ST\d{6}", identifier):
        raise PublicSourceError("public_source_query_invalid", "Metabolomics Workbench connector requires a study identifier such as ST000001.")
    base = _base("EVIMED_METABOLOMICS_BASE_URL", "https://www.metabolomicsworkbench.org/rest")
    url = "%s/study/study_id/%s/summary" % (base, urllib.parse.quote(identifier))
    record = _get_json(url)
    record_id = _first_text(record.get("study_id"), identifier)
    title = _first_text(record.get("study_title"), record_id)
    record_url = _first_text(record.get("study_url"), "https://www.metabolomicsworkbench.org/data/DRCCMetadata.php?Mode=Study&StudyID=%s" % record_id)
    item = {"id": record_id, "title": title, "url": record_url, "species": record.get("species"), "analysisType": record.get("analysis_type"), "license": record.get("license")}
    return _metadata_result("metabolomics-workbench", [item][:limit], [_source(record_id, title, record_url, "metabolomics-workbench")])


def _rcsb_pdb(query, limit):
    identifier = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9]{4}", identifier):
        raise PublicSourceError("public_source_query_invalid", "RCSB PDB connector requires a four-character PDB identifier.")
    base = _base("EVIMED_RCSB_BASE_URL", "https://data.rcsb.org/rest/v1")
    url = "%s/core/entry/%s" % (base, urllib.parse.quote(identifier))
    record = _get_json(url)
    struct = _dict(record.get("struct")); info = _dict(record.get("rcsb_entry_info"))
    title = _first_text(struct.get("title"), identifier)
    record_url = "https://www.rcsb.org/structure/%s" % urllib.parse.quote(identifier)
    item = {"id": identifier, "title": title, "url": record_url, "resolution": info.get("resolution_combined"), "experimentalMethod": _list(info.get("experimental_method"))}
    return _metadata_result("rcsb-protein-data-bank-pdb", [item][:limit], [_source(identifier, title, record_url, "rcsb-protein-data-bank-pdb")])


def _ucsc(query, limit):
    base = _base("EVIMED_UCSC_BASE_URL", "https://api.genome.ucsc.edu")
    url = _url(base, "search", {"search": query, "genome": "hg38"})
    groups = _list(_get_json(url).get("positionMatches"))
    records = [(group, record) for group in groups for record in _list(_dict(group).get("matches"))][:limit]
    items, sources = [], []
    for group, record in records:
        group = _dict(group); record = _dict(record)
        identifier = _first_text(record.get("hgFindMatches"), record.get("position"))
        title = _first_text(record.get("posName"), record.get("description"), identifier)
        position = _first_text(record.get("position"))
        record_url = "https://genome.ucsc.edu/cgi-bin/hgTracks?db=hg38&position=%s" % urllib.parse.quote(position)
        items.append({"id": identifier, "title": title, "url": record_url, "position": position, "track": group.get("trackName"), "description": record.get("description")})
        sources.append(_source(identifier, title, record_url, "ucsc-genome-browser"))
    return _metadata_result("ucsc-genome-browser", items, sources)


def _wikipathways(query, limit):
    literal = query.replace("\\", "\\\\").replace('"', '\\"').replace("\n", " ").replace("\r", " ")
    sparql = 'SELECT ?pathway ?title WHERE { ?pathway a wp:Pathway ; dc:title ?title . FILTER(CONTAINS(LCASE(STR(?title)), LCASE("%s"))) } LIMIT %d' % (literal, limit)
    base = _base("EVIMED_WIKIPATHWAYS_BASE_URL", "https://sparql.wikipathways.org")
    url = _url(base, "sparql", {"query": sparql})
    try:
        payload = _get_json(url, accepted=("application/sparql-results+json", "application/json"))
    except PublicSourceError as error:
        if not _metadata_fallback_allowed(error):
            raise
        return _wikipathways_metadata(query, limit)
    records = _list(_dict(payload.get("results")).get("bindings"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(_dict(record.get("pathway")).get("value"))
        title = _first_text(_dict(record.get("title")).get("value"), identifier)
        items.append({"id": identifier, "title": title, "url": identifier})
        sources.append(_source(identifier, title, identifier, "wikipathways"))
    return _metadata_result("wikipathways", items, sources)


def _wikipathways_metadata(query, limit):
    index_url = "https://www.wikipathways.org/json/getPathwayInfo.json"
    index = _complete_metadata_index(_get_json(index_url), "pathwayInfo", ("id", "name", "url"))
    if any(not re.fullmatch(r"WP\d+", record["id"]) or record["url"] != "https://www.wikipathways.org/instance/" + record["id"] for record in index):
        raise PublicSourceError("public_source_invalid_response", "The official WikiPathways metadata index has an invalid pathway identity.")
    records = [record for record in index if query.casefold() in record["name"].casefold()][:limit]
    items = [{"id": record["id"], "title": record["name"], "url": record["url"],
              "species": record.get("species"), "revision": record.get("revision")} for record in records]
    result = _metadata_result("wikipathways", items, [_source(record["id"], record["name"], record["url"], "wikipathways") for record in records])
    result["data"]["resolution"] = {"mode": "complete-official-metadata-index", "url": index_url,
                                    "recordsInspected": len(index), "completeIndex": True,
                                    "queryMode": "pathway-title-substring"}
    result["warnings"].append("The SPARQL endpoint was unavailable; matching used the complete official WikiPathways title index. These are pathway metadata, not gene membership or interaction evidence.")
    return result


def _iuphar(query, limit):
    base = _base("EVIMED_IUPHAR_BASE_URL", "https://www.guidetopharmacology.org/services")
    url = _url(base, "targets", {"name": query})
    records = _list(_get_json_value(url, credential_profile="iuphar"))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        identifier = _first_text(str(record.get("targetId") or ""))
        title = _first_text(record.get("name"), identifier)
        record_url = "https://www.guidetopharmacology.org/GRAC/ObjectDisplayForward?objectId=%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "type": record.get("type"), "familyNames": _list(record.get("familyNames"))})
        sources.append(_source(identifier, title, record_url, "iuphar-bps-guide-to-pharmacology"))
    return _metadata_result("iuphar-bps-guide-to-pharmacology", items, sources)


def _human_cell_atlas(query, limit):
    identifier = query.strip().casefold()
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", identifier):
        raise PublicSourceError(
            "public_source_query_invalid",
            "Human Cell Atlas connector requires a project UUID.",
        )
    base = _base("EVIMED_HCA_BASE_URL", "https://service.azul.data.humancellatlas.org")
    filters = json.dumps({"projectId": {"is": [identifier]}}, separators=(",", ":"))
    url = _url(base, "index/projects", {"filters": filters, "size": min(limit, 50)})
    hits = _list(_get_json(url).get("hits"))
    projects = [
        project
        for hit in hits
        for project in _list(_dict(hit).get("projects"))
    ]
    items, sources = [], []
    for record in projects[:limit]:
        record = _dict(record)
        record_id = _first_text(record.get("projectId"), identifier)
        title = _first_text(record.get("projectTitle"), record_id)
        record_url = "https://explore.data.humancellatlas.org/projects/%s" % urllib.parse.quote(record_id)
        items.append({
            "id": record_id,
            "title": title,
            "url": record_url,
            "estimatedCellCount": record.get("estimatedCellCount"),
            "laboratory": record.get("laboratory"),
        })
        sources.append(_source(record_id, title, record_url, "human-cell-atlas"))
    return _metadata_result(
        "human-cell-atlas",
        items,
        sources,
        "Project metadata does not itself provide cell-level measurements; inspect the project files and their licenses before analysis.",
    )


def _thousand_genomes(query, limit):
    identifier = query.strip().upper()
    if not re.fullmatch(r"PRJ(?:EB|NA|DB)\d{3,12}", identifier):
        raise PublicSourceError(
            "public_source_query_invalid",
            "1000 Genomes connector requires an ENA/NCBI study accession such as PRJEB31736.",
        )
    base = _base("EVIMED_ENA_PORTAL_BASE_URL", "https://www.ebi.ac.uk/ena/portal/api")
    url = _url(base, "search", {
        "result": "study",
        "query": 'study_accession="%s"' % identifier,
        "fields": "study_accession,study_title,study_description",
        "format": "json",
        "limit": min(limit, 50),
    })
    records = _list(_get_json_value(url))
    items, sources = [], []
    for record in records[:limit]:
        record = _dict(record)
        record_id = _first_text(record.get("study_accession"), identifier)
        title = _first_text(record.get("study_title"), record_id)
        record_url = "https://www.ebi.ac.uk/ena/browser/view/%s" % urllib.parse.quote(record_id)
        items.append({
            "id": record_id,
            "title": title,
            "url": record_url,
            "description": record.get("study_description"),
        })
        sources.append(_source(record_id, title, record_url, "1000-genomes-project"))
    return _metadata_result(
        "1000-genomes-project",
        items,
        sources,
        "This connector resolves study metadata through ENA; cohort files, sample consent, ancestry context, and analysis-ready formats require separate review.",
    )


def _archs4(query, limit):
    normalized = query.strip()
    if not normalized or len(normalized) > 256 or any(character in normalized for character in "\r\n\0"):
        raise PublicSourceError("public_source_query_invalid", "ARCHS4 connector requires a short metadata query.")
    base = _base("EVIMED_ARCHS4_BASE_URL", "https://maayanlab.cloud/sigpy/meta")
    url = _url(base, "quicksearch", {"query": normalized, "species": "human"})
    payload = _get_json(url)
    sample_ids = [
        value for value in _list(payload.get("samples"))
        if isinstance(value, str) and re.fullmatch(r"GSM\d+", value)
    ][:limit]
    items, sources = [], []
    for identifier in sample_ids:
        record_url = "https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=%s" % urllib.parse.quote(identifier)
        title = "ARCHS4 human sample %s matching %s" % (identifier, normalized)
        items.append({
            "id": identifier,
            "title": title,
            "url": record_url,
            "species": payload.get("species"),
            "matchingSeriesCount": payload.get("series_count"),
        })
        sources.append(_source(identifier, title, record_url, "archs4"))
    return _metadata_result(
        "archs4",
        items,
        sources,
        "Quick-search results are metadata matches only; expression matrices, normalization choices, and original GEO study context must be verified before inference.",
    )


def _sider_cache_file():
    configured = os.environ.get("EVIMED_SIDER_CACHE_FILE", "").strip()
    path = configured or os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "sider-4.1.sqlite")
    if not os.path.isabs(path) or "\0" in path:
        raise PublicSourceError("public_source_dataset_unconfigured", "SIDER cache path must be absolute.")
    try:
        metadata = os.lstat(path)
    except OSError as error:
        raise PublicSourceError(
            "public_source_dataset_unconfigured",
            "The verified SIDER cache is not installed; run build_sider_cache.py during release preparation.",
        ) from error
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode) or metadata.st_size <= 0 or metadata.st_size > 64 * 1024 * 1024:
        raise PublicSourceError("public_source_dataset_invalid", "The verified SIDER cache is not a bounded regular file.")
    return path


def _sider(query, limit):
    normalized = query.strip().casefold()
    if not normalized or len(normalized) > 128 or any(character in normalized for character in "\r\n\0"):
        raise PublicSourceError("public_source_query_invalid", "SIDER connector requires a short drug name.")
    path = _sider_cache_file()
    uri = "file:%s?mode=ro&immutable=1" % urllib.parse.quote(path)
    try:
        connection = sqlite3.connect(uri, uri=True)
        release = connection.execute("SELECT value FROM metadata WHERE key = 'release'").fetchone()
        if release != ("SIDER 4.1 (2015-10-21)",):
            raise PublicSourceError("public_source_dataset_invalid", "The installed SIDER cache has an unexpected release.")
        matches = connection.execute(
            "SELECT compound_id, name FROM drug_names WHERE normalized_name = ? ORDER BY compound_id LIMIT 5",
            (normalized,),
        ).fetchall()
        if not matches:
            escaped = normalized.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            matches = connection.execute(
                "SELECT compound_id, name FROM drug_names WHERE normalized_name LIKE ? ESCAPE '\\' ORDER BY normalized_name, compound_id LIMIT 5",
                ("%%%s%%" % escaped,),
            ).fetchall()
        rows = []
        for compound, drug_name in matches:
            effects = connection.execute(
                "SELECT concept_id, effect_name FROM side_effects WHERE compound_id = ? ORDER BY effect_name, concept_id LIMIT ?",
                (compound, limit - len(rows)),
            ).fetchall()
            rows.extend((compound, drug_name, concept_id, effect_name) for concept_id, effect_name in effects)
            if len(rows) >= limit:
                break
    except (sqlite3.Error, OSError) as error:
        raise PublicSourceError("public_source_dataset_invalid", "The installed SIDER cache cannot be queried: %s." % error) from error
    finally:
        if "connection" in locals():
            connection.close()
    items, sources = [], []
    for compound, drug_name, concept_id, effect_name in rows:
        identifier = "%s|%s" % (compound, concept_id)
        record_url = "https://sideeffects.embl.de/drugs/%s/" % urllib.parse.quote(compound)
        title = "%s - %s" % (drug_name, effect_name)
        items.append({
            "id": identifier,
            "title": title,
            "url": record_url,
            "drug": drug_name,
            "compoundId": compound,
            "meddraConceptId": concept_id,
            "sideEffect": effect_name,
            "release": "SIDER 4.1 (2015-10-21)",
        })
        sources.append(_source(identifier, title, record_url, "sider"))
    return _metadata_result(
        "sider",
        items,
        sources,
        "SIDER 4.1 is a research-only 2015 label-derived dataset. It is not current clinical guidance and must not replace current product labels or pharmacovigilance review.",
    )


def _pharmacy_reference_file():
    configured = os.environ.get("EVIMED_PHARMACY_REFERENCE_DB", "").strip()
    if not configured or not os.path.isabs(configured) or "\0" in configured:
        raise PublicSourceError(
            "pharmacy_reference_unconfigured",
            "The private pharmacy reference database is not configured for this runtime.",
        )
    try:
        metadata = os.lstat(configured)
    except OSError as error:
        raise PublicSourceError(
            "pharmacy_reference_unconfigured",
            "The private pharmacy reference database is unavailable.",
        ) from error
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode) or metadata.st_size <= 0 or metadata.st_size > 256 * 1024 * 1024:
        raise PublicSourceError("pharmacy_reference_invalid", "The private pharmacy reference database is invalid.")
    return configured


def _pharmacy_fts_query(query):
    normalized = query.strip().casefold()
    if not normalized or len(normalized) > 512 or any(value in normalized for value in "\r\n\0"):
        raise PublicSourceError("public_source_query_invalid", "Pharmacy reference query is invalid.")
    tokens = re.findall(r"[a-z0-9][a-z0-9._-]{1,}|[\u3400-\u9fff]{2,}", normalized)
    expanded = []
    for token in tokens[:32]:
        if re.fullmatch(r"[\u3400-\u9fff]{3,}", token):
            expanded.extend(token[index:index + 2] for index in range(len(token) - 1))
        else:
            expanded.append(token)
    if not expanded:
        raise PublicSourceError("public_source_query_invalid", "Pharmacy reference query has no searchable term.")
    return " AND ".join('"%s"' % token.replace('"', '""') for token in dict.fromkeys(expanded))


def pharmacy_reference(arguments):
    path = _pharmacy_reference_file()
    limit = min(arguments.get("limit", 10), 50)
    uri = "file:%s?mode=ro&immutable=1" % urllib.parse.quote(path)
    try:
        connection = sqlite3.connect(uri, uri=True)
        release = connection.execute("SELECT value FROM metadata WHERE key = 'release'").fetchone()
        if release != ("evimed-pharmacy-reference-v1",):
            raise PublicSourceError("pharmacy_reference_invalid", "The private pharmacy reference release is unsupported.")
        rows = connection.execute(
            """
            SELECT r.dataset_id, r.row_number, r.content_json
            FROM records_fts JOIN records r ON r.id = records_fts.rowid
            WHERE records_fts MATCH ?
            ORDER BY bm25(records_fts), r.dataset_id, r.row_number
            LIMIT ?
            """,
            (_pharmacy_fts_query(arguments["query"]), limit),
        ).fetchall()
    except PublicSourceError:
        raise
    except (sqlite3.Error, OSError) as error:
        raise PublicSourceError("pharmacy_reference_invalid", "The private pharmacy reference database cannot be queried.") from error
    finally:
        if "connection" in locals():
            connection.close()
    items, sources = [], []
    for dataset_id, row_number, content_json in rows:
        try:
            content = json.loads(content_json)
        except (TypeError, json.JSONDecodeError) as error:
            raise PublicSourceError(
                "pharmacy_reference_invalid",
                "The private pharmacy reference database contains an invalid record.",
            ) from error
        identifier = "PHARMACY:%s:%s" % (dataset_id, row_number)
        title = "%s row %s" % (dataset_id, row_number)
        items.append({"id": identifier, "dataset": dataset_id, "rowNumber": row_number, "fields": content})
        sources.append({
            "id": identifier,
            "title": title,
            "source": "evimed-private-pharmacy-reference",
            "retrievedAt": _now(),
            "evidenceAccess": "user_provided_other",
        })
    return {
        "status": "warning",
        "summary": "Retrieved %d private pharmacy reference rows." % len(items),
        "data": {"items": items, "release": "evimed-pharmacy-reference-v1"},
        "sources": sources,
        "warnings": [
            "These curated rows are private decision-support references, may include institution-specific mappings, and are not proof of a current label, guideline, or patient-specific recommendation."
        ],
        "next_actions": [
            "Verify material rules against the current official label, pharmacopeia, guideline, and local governance policy before clinical use."
        ],
    }


OPEN_TARGETS_QUERY = "query EviMedOpenTargets($q:String!){ search(queryString:$q){ hits { id name entity } } }"
DGIDB_QUERY = "query EviMedDgidb($names:[String!]!){ genes(names:$names){ nodes { name conceptId interactions { drug { name conceptId } interactionScore } } } }"
GNOMAD_QUERY = "query EviMedGnomad($symbol:String!){ gene(gene_symbol:$symbol, reference_genome:GRCh38){ gene_id symbol } }"
OPENNEURO_QUERY = "query EviMedOpenNeuro($id:ID!){ dataset(id:$id){ id name } }"
CIVIC_QUERY = "query EviMedCivic($symbol:String!){ gene(entrezSymbol:$symbol){ id name entrezId } }"
RUMMAGEO_QUERY = "query EviMedRummaGeo($terms:[String]!, $first:Int!){ geneSetTermSearch(terms:$terms, first:$first, offset:0){ nodes { id term gse platform pmid publishedDate title geneSetById { nGeneIds species } } totalCount } }"


def _graphql(url, query, variables):
    payload = _get_json(url, method="POST", json_body={"query": query, "variables": variables})
    errors = payload.get("errors")
    if isinstance(errors, list) and errors:
        message = _first_text(*[item.get("message") for item in errors if isinstance(item, dict)])
        raise PublicSourceError("public_source_invalid_response", "GraphQL source returned an error: %s." % message)
    return _dict(payload.get("data"))


def _open_targets(query, limit):
    url = _base("EVIMED_OPEN_TARGETS_BASE_URL", "https://api.platform.opentargets.org/api/v4/graphql")
    hits = _list(_dict(_graphql(url, OPEN_TARGETS_QUERY, {"q": query}).get("search")).get("hits"))
    items, sources = [], []
    for record in hits[:limit]:
        record = _dict(record); identifier = _first_text(record.get("id")); title = _first_text(record.get("name"), identifier)
        entity = _first_text(record.get("entity"), "entity")
        record_url = "https://platform.opentargets.org/%s/%s" % (urllib.parse.quote(entity), urllib.parse.quote(identifier))
        items.append({"id": identifier, "title": title, "url": record_url, "entity": entity})
        sources.append(_source(identifier, title, record_url, "open-targets"))
    return _metadata_result("open-targets", items, sources, "Search hits are entity metadata; association claims require the relevant evidence records and scores.")


def _dgidb(query, limit):
    symbol = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9._-]{1,64}", symbol):
        raise PublicSourceError("public_source_query_invalid", "DGIdb connector requires a gene symbol.")
    url = _base("EVIMED_DGIDB_BASE_URL", "https://dgidb.org/api/graphql")
    genes = _list(_dict(_graphql(url, DGIDB_QUERY, {"names": [symbol]}).get("genes")).get("nodes"))
    items, sources = [], []
    for gene in genes:
        gene = _dict(gene); gene_id = _first_text(gene.get("conceptId"), gene.get("name"), symbol)
        for interaction in _list(gene.get("interactions")):
            interaction = _dict(interaction); drug = _dict(interaction.get("drug"))
            drug_id = _first_text(drug.get("conceptId"), drug.get("name"))
            identifier = "%s|%s" % (gene_id, drug_id); title = "%s - %s" % (_first_text(gene.get("name"), symbol), _first_text(drug.get("name"), drug_id))
            record_url = "https://dgidb.org/results?genes=%s" % urllib.parse.quote(symbol)
            items.append({"id": identifier, "title": title, "url": record_url, "gene": gene.get("name"), "drug": drug.get("name"), "interactionScore": interaction.get("interactionScore")})
            sources.append(_source(identifier, title, record_url, "dgidb"))
            if len(items) >= limit:
                break
        if len(items) >= limit:
            break
    return _metadata_result("dgidb", items, sources, "Aggregated drug-gene interactions are hypothesis-generating and require source-level verification.")


def _gnomad(query, limit):
    symbol = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9._-]{1,64}", symbol):
        raise PublicSourceError("public_source_query_invalid", "gnomAD connector requires a gene symbol.")
    url = _base("EVIMED_GNOMAD_BASE_URL", "https://gnomad.broadinstitute.org/api")
    record = _dict(_graphql(url, GNOMAD_QUERY, {"symbol": symbol}).get("gene"))
    if not record:
        return _metadata_result("gnomad", [], [])
    identifier = _first_text(record.get("gene_id"), symbol); title = _first_text(record.get("symbol"), identifier)
    record_url = "https://gnomad.broadinstitute.org/gene/%s?dataset=gnomad_r4" % urllib.parse.quote(identifier)
    item = {"id": identifier, "title": title, "url": record_url}
    return _metadata_result("gnomad", [item][:limit], [_source(identifier, title, record_url, "gnomad")], "Gene resolution alone does not provide variant frequency or constraint evidence.")


def _openneuro(query, limit):
    identifier = query.strip().casefold()
    if not re.fullmatch(r"ds\d{6,}", identifier):
        raise PublicSourceError("public_source_query_invalid", "OpenNeuro connector requires a dataset identifier such as ds000224.")
    url = _base("EVIMED_OPENNEURO_BASE_URL", "https://openneuro.org/crn/graphql")
    record = _dict(_graphql(url, OPENNEURO_QUERY, {"id": identifier}).get("dataset"))
    if not record:
        return _metadata_result("openneuro", [], [])
    record_id = _first_text(record.get("id"), identifier); title = _first_text(record.get("name"), record_id)
    record_url = "https://openneuro.org/datasets/%s" % urllib.parse.quote(record_id)
    item = {"id": record_id, "title": title, "url": record_url}
    return _metadata_result("openneuro", [item][:limit], [_source(record_id, title, record_url, "openneuro")])


def _civic(query, limit):
    symbol = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9._-]{1,64}", symbol):
        raise PublicSourceError("public_source_query_invalid", "CIViC connector requires an Entrez gene symbol.")
    url = _base("EVIMED_CIVIC_BASE_URL", "https://civicdb.org/api/graphql")
    record = _dict(_graphql(url, CIVIC_QUERY, {"symbol": symbol}).get("gene"))
    if not record:
        return _metadata_result("civic", [], [])
    identifier = _first_text(str(record.get("id") or ""), str(record.get("entrezId") or "")); title = _first_text(record.get("name"), symbol)
    record_url = "https://civicdb.org/genes/%s/summary" % urllib.parse.quote(identifier)
    item = {"id": identifier, "title": title, "url": record_url, "entrezId": record.get("entrezId")}
    return _metadata_result("civic", [item][:limit], [_source(identifier, title, record_url, "civic")], "Gene resolution is not a clinical interpretation; inspect variant, evidence-item, assertion, and evidence-level records.")


def _rummageo(query, limit):
    normalized = query.strip()
    if not normalized or len(normalized) > 256 or any(character in normalized for character in "\r\n\0"):
        raise PublicSourceError("public_source_query_invalid", "RummaGEO connector requires a short metadata query.")
    url = _base("EVIMED_RUMMAGEO_BASE_URL", "https://rummageo.com/graphql")
    result = _dict(_graphql(url, RUMMAGEO_QUERY, {"terms": [normalized], "first": limit}).get("geneSetTermSearch"))
    items, sources = [], []
    for record in _list(result.get("nodes"))[:limit]:
        record = _dict(record)
        identifier = _first_text(record.get("id"))
        title = _first_text(record.get("title"), record.get("term"), identifier)
        record_url = "https://rummageo.com/term-search?terms=%s" % urllib.parse.quote(normalized)
        gene_set = _dict(record.get("geneSetById"))
        items.append({
            "id": identifier,
            "title": title,
            "url": record_url,
            "term": record.get("term"),
            "gse": record.get("gse"),
            "platform": record.get("platform"),
            "pmid": record.get("pmid"),
            "publishedDate": record.get("publishedDate"),
            "species": gene_set.get("species"),
            "geneCount": gene_set.get("nGeneIds"),
        })
        sources.append(_source(identifier, title, record_url, "rummageo-geo-gene-set-enrichment-search"))
    return _metadata_result(
        "rummageo-geo-gene-set-enrichment-search",
        items,
        sources,
        "Term-search results are candidate GEO-derived gene sets; inspect contrasts, samples, organism, platform, and source study before enrichment claims.",
    )


def _keyless_public_params(profile):
    """Anonymous-access parameters for connectors with a keyless public tier, or None."""
    if profile == "semantic-scholar":
        return {}
    if profile == "unpaywall":
        email = os.environ.get("EVIMED_UNPAYWALL_EMAIL", "").strip()
        if email:
            return {"email": email}
    return None


def _keyless_public_active(profile):
    params = _keyless_public_params(profile)
    if params is None:
        return False
    if _gateway_settings() is not None:
        return False
    return _direct_credential(profile) is None


def _credentialed_json(url, profile, served=None):
    if _keyless_public_active(profile):
        params = _keyless_public_params(profile)
        if params:
            url = "%s%s%s" % (url, "&" if "?" in url else "?", urllib.parse.urlencode(params))
        return _get_json_value(url)
    return _get_json_value(url, credential_profile=profile, served=served)


def _semantic_scholar(query, limit):
    url = _url("https://api.semanticscholar.org/graph/v1", "paper/search", {
        "query": query, "limit": limit,
        "fields": "paperId,title,url,year,authors,externalIds,abstract,openAccessPdf",
    })
    served = {}
    records = _list(_dict(_credentialed_json(url, "semantic-scholar", served)).get("data"))
    # Through the gateway with no key configured, the request went to the
    # anonymous public tier: the gateway says so, and so does the result —
    # it used to report `managed` for every gateway call (audit I1-3).
    credential_mode = ("keyless-public"
                       if _keyless_public_active("semantic-scholar") or served.get("credentialMode") == "anonymous"
                       else "managed")
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        identifier = str(record.get("paperId") or "").strip()
        if not identifier:
            continue
        title = _first_text(record.get("title"), identifier)
        record_url = _first_text(record.get("url"), "https://www.semanticscholar.org/paper/%s" % urllib.parse.quote(identifier))
        external_ids = _dict(record.get("externalIds"))
        items.append({
            "id": identifier, "title": title, "url": record_url, "year": record.get("year"),
            "doi": external_ids.get("DOI"), "pmid": external_ids.get("PubMed"),
            "authors": [_first_text(_dict(author).get("name")) for author in _list(record.get("authors"))[:50]],
            "abstract": str(record.get("abstract") or "").strip()[:1500] or None,
            "openAccessPdf": _dict(record.get("openAccessPdf")).get("url"),
        })
        sources.append(_source(identifier, title, record_url, "semantic-scholar"))
    result = _metadata_result("semantic-scholar", items, sources, "Semantic Scholar is a discovery index; verify identifiers, metadata, and claims against the primary record.")
    result["data"]["credentialMode"] = credential_mode
    if credential_mode == "keyless-public":
        result["warnings"].append(
            "Semantic Scholar is used through its anonymous public tier, which applies shared rate limits; configure the server-managed credential for production throughput."
        )
    return result


def _core(query, limit):
    url = _url("https://api.core.ac.uk/v3", "search/works", {"q": query, "limit": limit})
    payload = _dict(_credentialed_json(url, "core"))
    records = _list(payload.get("results")) or _list(payload.get("data"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        identifier = str(record.get("id") or record.get("doi") or "").strip()
        if not identifier:
            continue
        title = _first_text(record.get("title"), identifier)
        record_url = _first_text(record.get("downloadUrl"), record.get("sourceFulltextUrls", [None])[0] if _list(record.get("sourceFulltextUrls")) else None, "https://core.ac.uk/works/%s" % urllib.parse.quote(identifier))
        items.append({
            "id": identifier, "title": title, "url": record_url, "doi": record.get("doi"),
            "year": record.get("yearPublished"), "authors": record.get("authors"),
            "fullTextAvailable": bool(record.get("fullText") or record.get("downloadUrl")),
        })
        sources.append(_source(identifier, title, record_url, "core"))
    return _metadata_result("core", items, sources, "CORE availability does not grant reuse rights; verify the primary record and its article-level license.")


def _unpaywall(query, limit):
    credential_mode = "keyless-public" if _keyless_public_active("unpaywall") else "managed"
    url = _url("https://api.unpaywall.org/v2", "search", {"query": query, "page": 1})
    payload = _dict(_credentialed_json(url, "unpaywall"))
    records = _list(payload.get("results"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(_dict(value).get("response")) or _dict(value)
        doi = str(record.get("doi") or "").strip()
        if not doi:
            continue
        identifier = "DOI:%s" % doi
        title = _first_text(record.get("title"), identifier)
        best_oa = _dict(record.get("best_oa_location"))
        record_url = _first_text(best_oa.get("url_for_landing_page"), record.get("doi_url"), "https://doi.org/%s" % urllib.parse.quote(doi))
        items.append({
            "id": identifier, "title": title, "url": record_url, "doi": doi,
            "isOa": record.get("is_oa"), "oaStatus": record.get("oa_status"),
            "license": best_oa.get("license"), "pdfUrl": best_oa.get("url_for_pdf"),
        })
        sources.append(_source(identifier, title, record_url, "unpaywall"))
    result = _metadata_result("unpaywall", items, sources, "Unpaywall reports open-access locations; verify the landing page, file integrity, and article-level license before reuse.")
    result["data"]["credentialMode"] = credential_mode
    if credential_mode == "keyless-public":
        result["warnings"].append(
            "Unpaywall is used through its keyless public tier identified by EVIMED_UNPAYWALL_EMAIL; configure the server-managed credential for production use."
        )
    return result


def _umls(query, limit):
    url = _url("https://uts-ws.nlm.nih.gov/rest", "search/current", {"string": query, "pageSize": min(limit, 50)})
    payload = _dict(_credentialed_json(url, "umls"))
    records = _list(_dict(payload.get("result")).get("results"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        identifier = str(record.get("ui") or "").strip()
        if not identifier:
            continue
        title = _first_text(record.get("name"), identifier)
        record_url = _first_text(record.get("uri"), "https://uts.nlm.nih.gov/uts/umls/concept/%s" % urllib.parse.quote(identifier))
        items.append({"id": identifier, "title": title, "url": record_url, "rootSource": record.get("rootSource"), "semanticTypes": record.get("semanticTypes")})
        sources.append(_source(identifier, title, record_url, "umls"))
    return _metadata_result("umls", items, sources, "UMLS mappings may include multiple vocabularies and obsolete or non-preferred concepts; verify source vocabulary and release.")


def _omim(query, limit):
    url = _url("https://api.omim.org/api", "entry/search", {"search": query, "limit": limit, "format": "json"})
    payload = _dict(_credentialed_json(url, "omim"))
    records = _list(_dict(_dict(payload.get("omim")).get("searchResponse")).get("entryList"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(_dict(value).get("entry")) or _dict(value)
        mim_number = str(record.get("mimNumber") or "").strip()
        if not mim_number:
            continue
        identifier = "MIM:%s" % mim_number
        title = _first_text(record.get("titles", {}).get("preferredTitle") if isinstance(record.get("titles"), dict) else None, record.get("title"), identifier)
        record_url = "https://omim.org/entry/%s" % urllib.parse.quote(mim_number) if mim_number else "https://omim.org"
        items.append({"id": identifier, "title": title, "url": record_url, "mimNumber": mim_number or None})
        sources.append(_source(identifier, title, record_url, "omim"))
    return _metadata_result("omim-online-mendelian-inheritance-in-man", items, sources, "OMIM content is licensed and descriptive; verify the current OMIM entry and permitted use before downstream reuse.")


def _addgene(query, limit):
    url = _url("https://api.developers.addgene.org", "catalog/plasmid/", {"name": query, "page_size": limit})
    payload = _dict(_credentialed_json(url, "addgene"))
    records = _list(payload.get("results"))
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        identifier = str(record.get("id") or "").strip()
        if not identifier:
            continue
        title = _first_text(record.get("name"), identifier)
        record_url = _first_text(record.get("details_url"), "https://www.addgene.org/%s/" % urllib.parse.quote(identifier))
        items.append({
            "id": identifier, "title": title, "url": record_url, "purpose": record.get("purpose"),
            "genes": record.get("genes"), "species": record.get("species"),
            "experimentalUse": record.get("experimental_use"), "vectorTypes": record.get("vector_types"),
        })
        sources.append(_source(identifier, title, record_url, "addgene-plasmid-repository"))
    return _metadata_result("addgene-plasmid-repository", items, sources, "Catalog metadata does not establish plasmid suitability, sequence identity, or material-transfer permissions; verify the Addgene record and terms.")


def _biogrid(query, limit):
    symbol = query.strip().upper()
    if not re.fullmatch(r"[A-Z0-9._*()-]{1,64}", symbol):
        raise PublicSourceError("public_source_query_invalid", "BioGRID connector requires a bounded gene name or identifier.")
    url = _url("https://webservice.thebiogrid.org", "interactions", {
        "searchNames": "true", "searchSynonyms": "true", "geneList": symbol,
        "includeInteractors": "true", "includeInteractorInteractions": "false",
        "taxId": "9606", "format": "json", "max": limit,
    })
    payload = _credentialed_json(url, "biogrid")
    records = list(payload.values()) if isinstance(payload, dict) else _list(payload)
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        identifier = str(record.get("BIOGRID_INTERACTION_ID") or record.get("BIOGRID_ID") or "").strip()
        if not identifier:
            continue
        interactor_a = _first_text(record.get("OFFICIAL_SYMBOL_A"), record.get("SYSTEMATIC_NAME_A"))
        interactor_b = _first_text(record.get("OFFICIAL_SYMBOL_B"), record.get("SYSTEMATIC_NAME_B"))
        title = "%s - %s" % (interactor_a, interactor_b)
        pubmed = str(record.get("PUBMED_ID") or "").strip()
        record_url = "https://thebiogrid.org/interaction/%s" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "interactorA": interactor_a, "interactorB": interactor_b, "experimentalSystem": record.get("EXPERIMENTAL_SYSTEM"), "pubmed": pubmed or None})
        sources.append(_source(identifier, title, record_url, "biogrid"))
    return _metadata_result("biogrid", items, sources, "BioGRID interactions are curated experimental records; verify organism, experimental system, throughput, and source publication.")


def _opengwas(query, limit):
    study_id = query.strip()
    if not re.fullmatch(r"[A-Za-z0-9._:-]{2,128}", study_id):
        raise PublicSourceError("public_source_query_invalid", "OpenGWAS connector requires a study identifier such as ieu-a-2.")
    url = _url("https://api.opengwas.io/api", "gwasinfo", {"id": study_id})
    payload = _credentialed_json(url, "opengwas")
    records = _list(payload) if isinstance(payload, list) else list(_dict(payload).values())
    items, sources = [], []
    for value in records[:limit]:
        record = _dict(value)
        identifier = _first_text(str(record.get("id") or study_id))
        title = _first_text(record.get("trait"), record.get("title"), identifier)
        record_url = "https://gwas.mrcieu.ac.uk/datasets/%s/" % urllib.parse.quote(identifier)
        items.append({"id": identifier, "title": title, "url": record_url, "sampleSize": record.get("sample_size"), "population": record.get("population"), "year": record.get("year")})
        sources.append(_source(identifier, title, record_url, "opengwas-ieu-gwas"))
    return _metadata_result("opengwas-ieu-gwas", items, sources, "OpenGWAS records require source-study verification and must retain OpenGWAS attribution; association data alone do not establish causality.")


BIOMEDICAL_SOURCE_IDS = (
    "arxiv", "cbioportal", "chebi", "clinvar", "crossref", "dailymed", "dbsnp", "ena",
    "europe-pmc", "gdc-tcga", "hpo", "interpro", "jaspar", "mesh", "monarch", "mygene",
    "myvariant", "ncbi-gene", "ncbi-geo", "ncbi-protein", "ncbi-taxonomy", "openalex", "openfda",
    "pmc", "pride", "pubchem", "pubmed", "quickgo", "reactome", "rxnorm", "sra", "string",
    "uniprot", "who-gho", "clinicaltrials-gov", "isrctn", "biorxiv", "medrxiv", "bindingdb",
    "chembl", "clinpgx-pharmgkb", "gwas-catalog-ebi", "alphafold-db-predicted-protein-structures",
    "emdb-electron-microscopy-data-bank", "encode-encyclopedia-of-dna-elements", "ensembl",
    "gtex-genotype-tissue-expression", "human-protein-atlas-hpa",
    "alliancemine-alliance-of-genome-resources-intermine-based", "metabolomics-workbench",
    "rcsb-protein-data-bank-pdb", "ucsc-genome-browser", "wikipathways",
    "open-targets", "dgidb", "gnomad", "openneuro", "civic",
    "human-cell-atlas", "1000-genomes-project", "archs4",
    "rummageo-geo-gene-set-enrichment-search",
    "sider",
    "prospero",
)
BUNDLED_DATASET_SOURCE_IDS = ("sider",)
CONDITIONAL_BIOMEDICAL_SOURCE_IDS = (
    "core", "semantic-scholar", "unpaywall", "umls",
    "omim-online-mendelian-inheritance-in-man", "addgene-plasmid-repository",
    "biogrid", "opengwas-ieu-gwas", "iuphar-bps-guide-to-pharmacology",
)
QUERYABLE_BIOMEDICAL_SOURCE_IDS = BIOMEDICAL_SOURCE_IDS + CONDITIONAL_BIOMEDICAL_SOURCE_IDS


def biomedical_search(arguments):
    source_id = arguments["source"]
    query = arguments["query"]
    limit = min(arguments.get("limit", 10), 50)
    offset = arguments.get("offset", 0)
    if offset and source_id != "prospero":
        raise PublicSourceError("public_source_query_invalid", "offset is read only for prospero, the register that pages; %s answers its first %d records." % (source_id, limit))
    credentialed_connectors = {
        "core": _core,
        "semantic-scholar": _semantic_scholar,
        "unpaywall": _unpaywall,
        "umls": _umls,
        "omim-online-mendelian-inheritance-in-man": _omim,
        "addgene-plasmid-repository": _addgene,
        "biogrid": _biogrid,
        "opengwas-ieu-gwas": _opengwas,
        "iuphar-bps-guide-to-pharmacology": _iuphar,
    }
    if source_id in credentialed_connectors:
        return credentialed_connectors[source_id](query, limit)
    if source_id in {"pmc", "pubmed", "mesh", "clinvar", "dbsnp", "ncbi-gene", "ncbi-geo", "ncbi-protein", "ncbi-taxonomy", "sra"}:
        return _ncbi_database(source_id, query, limit)
    if source_id == "arxiv":
        return _arxiv(query, limit)
    if source_id == "europe-pmc":
        return _europe_pmc(query, limit)
    if source_id == "openalex":
        return _openalex(query, limit)
    if source_id == "crossref":
        result = _crossref(query, limit)
        return _metadata_result("crossref", result["data"]["items"], result["sources"])
    if source_id == "clinicaltrials-gov":
        result = trials({"query": query, "limit": limit})
        normalized_sources = [{**item, "source": "clinicaltrials-gov"} for item in result["sources"]]
        return _metadata_result("clinicaltrials-gov", result["data"]["items"], normalized_sources)
    if source_id == "openfda":
        result = labels({"drug": query, "limit": min(limit, 3)})
        normalized_sources = [{**item, "source": "openfda"} for item in result["sources"]]
        return _metadata_result("openfda", result["data"]["items"], normalized_sources)
    if source_id == "dailymed":
        return _dailymed(query, limit)
    if source_id == "pubchem":
        return _pubchem(query, limit)
    if source_id == "chebi":
        return _ols("chebi", query, limit, "chebi")
    if source_id == "hpo":
        return _ols("hpo", query, limit, "hp")
    if source_id == "isrctn":
        return _isrctn(query, limit)
    if source_id == "prospero":
        return _prospero(query, limit, offset)
    if source_id in {"biorxiv", "medrxiv"}:
        return _preprint(source_id, query, limit)
    if source_id == "bindingdb":
        return _bindingdb(query, limit)
    if source_id == "chembl":
        return _chembl(query, limit)
    if source_id == "clinpgx-pharmgkb":
        return _clinpgx(query, limit)
    if source_id == "gwas-catalog-ebi":
        return _gwas_catalog(query, limit)
    if source_id == "alphafold-db-predicted-protein-structures":
        return _alphafold(query, limit)
    if source_id == "emdb-electron-microscopy-data-bank":
        return _emdb(query, limit)
    if source_id == "encode-encyclopedia-of-dna-elements":
        return _encode(query, limit)
    if source_id == "ensembl":
        return _ensembl(query, limit)
    if source_id == "gtex-genotype-tissue-expression":
        return _gtex(query, limit)
    if source_id == "human-protein-atlas-hpa":
        return _human_protein_atlas(query, limit)
    if source_id == "alliancemine-alliance-of-genome-resources-intermine-based":
        return _alliancemine(query, limit)
    if source_id == "metabolomics-workbench":
        return _metabolomics_workbench(query, limit)
    if source_id == "rcsb-protein-data-bank-pdb":
        return _rcsb_pdb(query, limit)
    if source_id == "ucsc-genome-browser":
        return _ucsc(query, limit)
    if source_id == "wikipathways":
        return _wikipathways(query, limit)
    if source_id == "open-targets":
        return _open_targets(query, limit)
    if source_id == "dgidb":
        return _dgidb(query, limit)
    if source_id == "gnomad":
        return _gnomad(query, limit)
    if source_id == "openneuro":
        return _openneuro(query, limit)
    if source_id == "civic":
        return _civic(query, limit)
    if source_id == "human-cell-atlas":
        return _human_cell_atlas(query, limit)
    if source_id == "1000-genomes-project":
        return _thousand_genomes(query, limit)
    if source_id == "archs4":
        return _archs4(query, limit)
    if source_id == "rummageo-geo-gene-set-enrichment-search":
        return _rummageo(query, limit)
    if source_id == "sider":
        return _sider(query, limit)
    return _simple_json_source(source_id, query, limit)


def call(name, arguments):
    if name == "biomedical_source_search":
        return biomedical_search(arguments)
    if name == "literature_search":
        return literature(arguments)
    if name == "guideline_search":
        return guideline(arguments)
    if name == "clinical_trial_search":
        return trials(arguments)
    if name == "patent_search":
        return patent(arguments)
    if name == "pharmacy_reference_search":
        return pharmacy_reference(arguments)
    if name == "drug_label_search":
        return drug_label_lookup(arguments)
    if name == "adr_case_query":
        return adr_cases(arguments)
    if name == "adr_signal_analysis":
        return adr_signal(arguments)
    if name == "offlabel_evidence_packet":
        return _composite(arguments, "off-label")
    if name == "comprehensive_drug_evaluation":
        return _composite(arguments, "comprehensive-drug-evaluation")
    if name == "drug_selection_evaluation":
        return drug_selection(arguments)
    if name == "reference_list":
        return reference_list(arguments)
    if name == "identifier_resolve":
        import identifier_links  # lazy: it imports this module
        return identifier_links.resolve(arguments)
    if name == "clinical_trial_snapshot":
        import trial_snapshots  # lazy: it imports this module
        return trial_snapshots.snapshot(arguments)
    if name == "dailymed_label":
        import label_snapshots  # lazy: it imports this module
        return label_snapshots.snapshot(arguments)
    raise PublicSourceError("public_source_unsupported", "No public connector is available for %s." % name)
