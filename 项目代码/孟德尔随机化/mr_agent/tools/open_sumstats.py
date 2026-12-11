# [IN] GWAS Catalog REST API v2 + harmonised summary-statistics files on EBI FTP
# [OUT] instrument/outcome rows and their provenance for the local MR path
# [POS] mr_agent/tools/open_sumstats.py - token-free open GWAS data
"""Two-sample MR inputs from open GWAS Catalog summary statistics, without OpenGWAS.

OpenGWAS has required a 14-day JWT since 1 May 2024 and only an account owner
can issue one, so a deployment without a fresh token could not run a single
remote MR analysis. The NHGRI-EBI GWAS Catalog publishes full summary
statistics openly (terms: per-study licence, usually CC0/CC BY): study metadata
through its REST API v2, and harmonised files (GRCh38, alleles aligned) on its
FTP site. This module turns two catalogue studies into the two standard CSVs
the engine's existing local path already analyses, and records exactly what it
read so the report can name its sources.

Two ways to read a study's file, chosen by what the catalogue publishes:

* a bgzip file with a tabix index (every study harmonised since 2023): single
  variants are read with HTTP Range requests (about 70 KB each), so a 1.3 GB
  file is never downloaded;
* any other harmonised file: read once and filtered as it is parsed, keeping
  only the rows asked for; a byte ceiling bounds it. When the server states the
  file's size and serves byte ranges, the file is fetched as parallel ranges
  into a spool file first (``read_whole_file``); otherwise it is streamed.

Instrument selection for the exposure: every variant at p < 5e-8 (a genome scan
of a streamed file; for a tabix file, the study's curated lead associations in
the catalogue re-read from the file), then clumped — by PLINK against a local
LD reference when one is configured, otherwise by distance, keeping the most
significant variant per window. Which one ran is recorded; nothing here claims
LD independence it did not check.

No statistics are computed here beyond reading and filtering what the files
say. Identifiers come only from the catalogue: a study the catalogue does not
return, or a file it does not list, is an error, never a guess.

EBI is read direct. From Beijing one connection to it moves about 30 KB/s and
the total grows with the number of connections, so whole files and tabix
positions are read over several at once (``_FETCH_WORKERS``).
"""

from __future__ import annotations

import bisect
import contextlib
import copy
import csv
import errno
import gzip
import hashlib
import io
import json
import logging
import math
import os
import re
import shutil
import stat
import struct
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from concurrent.futures import ThreadPoolExecutor, as_completed
from concurrent.futures import TimeoutError as FuturesTimeout
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from http import client as http_client
from pathlib import Path
from typing import Any, Callable, Iterable, Iterator

from .ld_reference import LDReference, ReferenceUnavailable, ancestry_match, load_reference, resolve_population

import yaml

try:
    import fcntl
except ImportError:  # not POSIX: files are streamed, never spooled (see _Spool)
    fcntl = None  # type: ignore[assignment]

CATALOG_API = os.getenv("EVIMED_GWAS_CATALOG_API", "https://www.ebi.ac.uk/gwas/rest/api/v2").rstrip("/")
FTP_ROOT = os.getenv(
    "EVIMED_GWAS_CATALOG_FTP", "https://ftp.ebi.ac.uk/pub/databases/gwas/summary_statistics"
).rstrip("/")
USER_AGENT = "EviMed-MR/1.0 (+https://www.ebi.ac.uk/gwas/docs/methods/summary-statistics; open summary statistics)"
GENOME_WIDE_P = 5e-8
#: Clumping window when no LD reference is configured, and the window PLINK
#: clumps within when one is (TwoSampleMR's default clump_kb).
CLUMP_WINDOW_KB = 10_000
CLUMP_R2 = 0.001
_ACCESSION = re.compile(r"^GCST\d{6,9}$")
_PUBMED = re.compile(r"^\d{1,9}$")
_RSID = re.compile(r"^rs\d+$")
_ALLELE = re.compile(r"^[ACGT]+$")
_BGZF_MAX_BLOCK = 65536
#: Answers a retry can change; any other HTTP status is the server's answer.
_RETRY_STATUSES = (429, 500, 502, 503, 504)
_LOG = logging.getLogger(__name__)


class OpenSourceError(RuntimeError):
    """A stable, reportable failure of the open-data path.

    ``status`` is the HTTP status a server answered with, when one did: it is
    what tells a missing directory (404, a fact about the study) from an outage.
    """

    def __init__(self, code: str, message: str, *, status: int | None = None, partial_pair=None):
        super().__init__(message)
        self.code = code
        self.status = status
        self.partial_pair = partial_pair


class OpenSourceDown(OpenSourceError):
    """A host that never answered in this job and could not be connected to.

    The first request to it spent its bounded attempts; every later request in the
    job, from any thread, raises this at once instead of spending its own. One
    unreachable source is reported once, in about a minute, not once per range
    request after an hour (a run with no network waited 105 minutes for no
    computation on 2026-12-09).
    """


def _sleep(seconds: float) -> None:
    """A wait between attempts of one byte range (patched out in tests)."""
    time.sleep(seconds)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _int_env(name: str, default: int) -> int:
    try:
        value = int(os.getenv(name, "").strip() or default)
    except ValueError:
        return default
    return value if value > 0 else default


#: Largest summary-statistics file streamed whole (EVIMED_MR_OPEN_STREAM_MAX_BYTES).
#: Locke 2015 BMI is 89 MB and Nikpay 2015 CAD 369 MB; a larger file is refused
#: by name instead of tying a job up for an hour on a slow link.
def _stream_limit() -> int:
    return _int_env("EVIMED_MR_OPEN_STREAM_MAX_BYTES", 512 * 1024 * 1024)


def _timeout() -> int:
    """Seconds one connect or one socket read may take (EVIMED_MR_OPEN_HTTP_TIMEOUT_SECONDS, default 20).

    60 s made an unreachable host cost three minutes a request; a stream that is
    alive delivers bytes well inside 20 s even at the measured ~30 KB/s.
    """
    return _int_env("EVIMED_MR_OPEN_HTTP_TIMEOUT_SECONDS", 20)


#: Time a whole-file download is allowed beyond its size at the slowest tolerated rate.
_DEADLINE_SLACK_SECONDS = 120


def _min_bytes_per_second() -> int:
    """The slowest aggregate rate a whole-file download may sink to before it is given up
    (EVIMED_MR_OPEN_MIN_BYTES_PER_SECOND, default 20 KB/s; measured 270-503 KB/s over 6-16
    connections, 30 KB/s over one). A file's deadline is its size at this rate plus two minutes."""
    return _int_env("EVIMED_MR_OPEN_MIN_BYTES_PER_SECOND", 20 * 1024)


# --- Connections to EBI ------------------------------------------------------------
#
# Measured from the Beijing production host on 2026-11-29, direct to ftp.ebi.ac.uk
# with Range requests on a harmonised .h.tsv.gz: one stream moved ~30 KB/s (3 MB of
# an 8 MiB range in 100 s); 6 parallel 8 MiB ranges ~270 KB/s together (none done in
# 150 s); 16 parallel 4 MiB ranges ~503 KiB/s together, ~31 KB/s each (most not done
# in 120 s). Each connection is held to about 30 KB/s and the total grows about
# linearly with their number, so speed comes from parallelism.

#: Connections at once for one file's byte ranges, and for tabix positions: 16 is
#: the measured point (~500 KB/s together), and the most EVIMED_MR_OPEN_FETCH_WORKERS
#: may ask for; it may ask for fewer.
_FETCH_WORKERS = 16
#: Bytes per range of a whole-file fetch: ~70 s on the wire at ~30 KB/s, so every
#: range is a fresh connection that finishes in about a minute, the last round of a
#: file is short, and a range that drops is resumed, not read again (``_fetch_span``).
#: EVIMED_MR_OPEN_FETCH_CHUNK_BYTES sets another size within 64 KiB-64 MiB.
_FETCH_CHUNK_BYTES = 2 * 1024 * 1024
_FETCH_CHUNK_MIN, _FETCH_CHUNK_MAX = 64 * 1024, 64 * 1024 * 1024


def _fetch_workers() -> int:
    """Connections at once per file (EVIMED_MR_OPEN_FETCH_WORKERS, 1-16, default 16)."""
    return min(_int_env("EVIMED_MR_OPEN_FETCH_WORKERS", _FETCH_WORKERS), _FETCH_WORKERS)


def _fetch_chunk_bytes() -> int:
    """Bytes per range request (EVIMED_MR_OPEN_FETCH_CHUNK_BYTES, 64 KiB-64 MiB, default 2 MiB)."""
    chunk = _int_env("EVIMED_MR_OPEN_FETCH_CHUNK_BYTES", _FETCH_CHUNK_BYTES)
    return max(_FETCH_CHUNK_MIN, min(chunk, _FETCH_CHUNK_MAX))


def _spool_wait_seconds() -> int:
    """How long a job waits for another job's download of the same file (EVIMED_MR_OPEN_SPOOL_WAIT_SECONDS)."""
    return _int_env("EVIMED_MR_OPEN_SPOOL_WAIT_SECONDS", 3600)


# --- Reuse across jobs ------------------------------------------------------------
#
# Measured from the Beijing production host on 2026-09-28: www.ebi.ac.uk answers
# an API call in 1.4 s, but ftp.ebi.ac.uk delivers 38-58 KB/s, so the one
# genome-wide scan of an 89 MB exposure file takes about 40 minutes, and a
# 1.8 MB tabix index 30 s. What a scan keeps is small (Locke 2015 BMI: 2,042
# variants at p < 5e-8), so it is kept, keyed by the file's URL and byte size,
# in EVIMED_MR_OPEN_CACHE_DIR when that is set: the next job on the same study
# reads it in no time, and the provenance says it was reused and when it was read.


def _cache_dir() -> Path | None:
    raw = os.getenv("EVIMED_MR_OPEN_CACHE_DIR", "").strip()
    if not raw or not os.path.isabs(raw):
        return None
    path = Path(raw)
    try:
        path.mkdir(parents=True, exist_ok=True, mode=0o700)
    except OSError:
        return None
    return path if path.is_dir() and not path.is_symlink() else None


def _cache_key(*parts: Any) -> str:
    return hashlib.sha256("\x1f".join(str(part) for part in parts).encode("utf-8")).hexdigest()


def _cache_read(key: str, suffix: str) -> bytes | None:
    directory = _cache_dir()
    if directory is None:
        return None
    target = directory / f"{key}{suffix}"
    try:
        if target.is_symlink() or not target.is_file():
            return None
        return target.read_bytes()
    except OSError:
        return None


def _cache_write(key: str, suffix: str, content: bytes) -> None:
    directory = _cache_dir()
    if directory is None:
        return
    target = directory / f"{key}{suffix}"
    temporary = directory / f".{key}{suffix}.{os.getpid()}.tmp"
    try:
        temporary.write_bytes(content)
        os.replace(temporary, target)
    except OSError:
        try:
            temporary.unlink()
        except OSError:
            pass


class _Http:
    """Every request this module makes, counted, with bounded retries. EBI is read direct."""

    def __init__(self, opener: Callable[..., Any] | None = None):
        self._open = opener or urllib.request.urlopen
        self.requests = 0
        self.bytes = 0
        #: Hosts that have answered at least once, and hosts that never did and could not be reached.
        self._reached: set[str] = set()
        self._down: dict[str, str] = {}
        # Range requests of one file and tabix positions run on several threads.
        self._lock = threading.Lock()

    def add_bytes(self, count: int) -> None:
        with self._lock:
            self.bytes += count

    def open(self, url: str, *, headers: dict[str, str] | None = None, attempts: int = 3):
        """One GET; a 429/5xx or a failed connection is tried again, up to ``attempts`` in all.

        ``_timeout()`` bounds each connect and each socket read, not the whole
        answer: a stream at ~30 KB/s (EBI from Beijing, 2026-11-29) keeps going
        as long as bytes keep arriving.
        """
        merged = {"User-Agent": USER_AGENT, **(headers or {})}
        host = urllib.parse.urlsplit(url).netloc
        with self._lock:
            known_down = self._down.get(host)
        if known_down is not None:
            raise OpenSourceDown("mr_open_source_unavailable", known_down)
        for attempt in range(attempts):
            with self._lock:
                self.requests += 1
            try:
                opened = self._open(urllib.request.Request(url, headers=merged), timeout=_timeout())
                with self._lock:
                    self._reached.add(host)
                return opened
            except urllib.error.HTTPError as error:
                with self._lock:
                    self._reached.add(host)
                if error.code in _RETRY_STATUSES and attempt < attempts - 1:
                    time.sleep(2 ** attempt)
                    continue
                raise OpenSourceError(
                    "mr_open_source_unavailable",
                    f"{urllib.parse.urlsplit(url).netloc} answered HTTP {error.code} for {url}.",
                    status=error.code,
                ) from None
            except (urllib.error.URLError, TimeoutError, OSError, http_client.HTTPException) as error:
                if attempt < attempts - 1:
                    time.sleep(2 ** attempt)
                    continue
                message = f"{host} could not be reached ({type(error).__name__})."
                with self._lock:
                    if host not in self._reached:
                        self._down[host] = message
                raise OpenSourceError("mr_open_source_unavailable", message) from None
        raise AssertionError("unreachable")

    def read(self, url: str, *, headers: dict[str, str] | None = None, limit: int = 64 * 1024 * 1024) -> bytes:
        """A whole (bounded) answer."""
        with self.open(url, headers=headers) as response:
            body = response.read(limit + 1)
        if len(body) > limit:
            raise OpenSourceError("mr_open_source_too_large", f"{url} exceeded {limit} bytes.")
        self.add_bytes(len(body))
        return body

    def json(self, url: str) -> Any:
        try:
            return json.loads(self.read(url, headers={"Accept": "application/json"}, limit=16 * 1024 * 1024))
        except ValueError:
            raise OpenSourceError("mr_open_source_unavailable", f"{url} did not return JSON.") from None


# --- Studies ------------------------------------------------------------------


@dataclass
class CatalogStudy:
    accession: str
    trait: str
    pubmed_id: str
    ancestry: list[Any]
    initial_sample_size: str
    efo_traits: list[str]
    summary_stats_url: str
    licence: str
    harmonised_url: str = ""
    index_url: str = ""
    harmonised_bytes: int | None = None
    metadata_url: str = ""
    samples: dict[str, Any] = field(default_factory=dict)

    def record(self) -> dict[str, Any]:
        return {
            "repository": "NHGRI-EBI GWAS Catalog",
            "accession": self.accession,
            "studyUrl": f"https://www.ebi.ac.uk/gwas/studies/{self.accession}",
            "trait": self.trait,
            "pubmedId": self.pubmed_id,
            "discoveryAncestry": self.ancestry,
            "initialSampleSize": self.initial_sample_size,
            "efoTraits": self.efo_traits,
            "licence": self.licence,
            "summaryStatisticsUrl": self.summary_stats_url,
            "harmonisedFile": self.harmonised_url,
            "harmonisedBytes": self.harmonised_bytes,
            "tabixIndex": self.index_url or None,
            "sampleMetadata": self.samples or None,
        }


def _study_from_payload(payload: dict[str, Any]) -> CatalogStudy:
    ancestry = payload.get("discovery_ancestry") or []
    efo = payload.get("efo_traits") or []
    return CatalogStudy(
        accession=str(payload.get("accession_id") or ""),
        trait=str(payload.get("disease_trait") or ""),
        pubmed_id=str(payload.get("pubmed_id") or ""),
        ancestry=copy.deepcopy(ancestry) if isinstance(ancestry, list) else [ancestry],
        initial_sample_size=str(payload.get("initial_sample_size") or ""),
        efo_traits=[
            str(item.get("efo_trait") if isinstance(item, dict) else item) for item in efo
        ] if isinstance(efo, list) else [],
        summary_stats_url=str(payload.get("full_summary_stats") or ""),
        licence=str(payload.get("terms_of_license") or ""),
    )


def resolve_study(source: dict[str, Any], http: _Http) -> CatalogStudy:
    """The catalogue's own record for an accession, or the one study a PubMed id names."""
    accession = str(source.get("accession") or "").strip().upper()
    pubmed_id = str(source.get("pubmedId") or "").strip()
    if accession:
        if not _ACCESSION.fullmatch(accession):
            raise OpenSourceError("mr_open_source_invalid", f"{accession} is not a GWAS Catalog accession.")
        payload = http.json(f"{CATALOG_API}/studies/{accession}")
        studies = (
            [_study_from_payload(payload)]
            if isinstance(payload, dict) and payload.get("full_summary_stats_available") is not False
            else []
        )
    elif _PUBMED.fullmatch(pubmed_id):
        payload = http.json(f"{CATALOG_API}/studies?pubmed_id={pubmed_id}&size=100")
        rows = ((payload or {}).get("_embedded") or {}).get("studies") or []
        studies = [
            _study_from_payload(row) for row in rows
            if isinstance(row, dict) and row.get("full_summary_stats_available")
        ]
        if len(studies) > 1:
            listed = "; ".join(
                f"{study.accession} ({study.trait}; {study.initial_sample_size})" for study in studies[:12]
            )
            raise OpenSourceError(
                "mr_open_source_ambiguous",
                f"PubMed {pubmed_id} has {len(studies)} GWAS Catalog studies with full summary statistics: "
                f"{listed}. Choose one and give its accession.",
            )
    else:
        raise OpenSourceError("mr_open_source_invalid", "A GWAS Catalog source needs an accession or a PubMed id.")
    if not studies or not studies[0].accession:
        raise OpenSourceError(
            "mr_open_source_not_found",
            f"The GWAS Catalog has no study with full summary statistics for {accession or 'PubMed ' + pubmed_id}.",
        )
    study = studies[0]
    if accession and study.accession != accession:
        raise OpenSourceError("mr_open_source_not_found", f"The GWAS Catalog did not return {accession}.")
    return study


def _ftp_directory(accession: str) -> str:
    number = int(accession[4:])
    low = (number - 1) // 1000 * 1000 + 1
    width = max(6, len(accession) - 4)
    return f"{FTP_ROOT}/GCST{low:0{width}d}-GCST{low + 999:0{width}d}/{accession}"


def locate_harmonised_file(study: CatalogStudy, http: _Http) -> CatalogStudy:
    """The study's harmonised file, and its tabix index when the catalogue has one."""
    directory = study.summary_stats_url.rstrip("/") if study.summary_stats_url.startswith("http") else ""
    directory = directory.replace("http://", "https://") or _ftp_directory(study.accession)
    try:
        listing = http.read(f"{directory}/harmonised/", limit=2 * 1024 * 1024).decode("utf-8", "replace")
    except OpenSourceError as error:
        if error.status != 404:
            raise
        # The catalogue says the study has full summary statistics, but EBI has
        # no harmonised directory for them (GCST006900, Yengo 2018 BMI, on
        # 2026-09-28). That is a fact about the study, not an outage: the run
        # chooses another study instead of retrying this one.
        raise OpenSourceError(
            "mr_open_source_unharmonised",
            f"{study.accession} has no harmonised summary-statistics directory at EBI "
            f"({directory}/harmonised/ answered HTTP 404); only a study with exactly one harmonised "
            "(GRCh38, allele-aligned) file is read. Choose another study of the same trait.",
        ) from None
    names = sorted(set(re.findall(r'href="([^"?/]+\.h\.tsv\.gz(?:\.tbi|-meta\.yaml)?)"', listing)))
    data = [name for name in names if name.endswith(".h.tsv.gz")]
    if len(data) != 1:
        raise OpenSourceError(
            "mr_open_source_unharmonised",
            f"{study.accession} has {len(data) or 'no'} harmonised summary-statistics file(s) in the catalogue; "
            "only a study with exactly one harmonised (GRCh38, allele-aligned) file is read.",
        )
    study.harmonised_url = f"{directory}/harmonised/{data[0]}"
    if f"{data[0]}.tbi" in names:
        study.index_url = f"{study.harmonised_url}.tbi"
    if f"{data[0]}-meta.yaml" in names:
        study.metadata_url = f"{study.harmonised_url}-meta.yaml"
    try:
        with http.open(study.harmonised_url, headers={"Range": "bytes=0-0"}) as response:
            total = response.headers.get("Content-Range", "").rsplit("/", 1)[-1]
            study.harmonised_bytes = int(total) if total.isdigit() else None
    except OpenSourceError:
        study.harmonised_bytes = None
    return study


def _sample_total(samples: list[Any], key: str) -> int | None:
    values = [sample.get(key) if isinstance(sample, dict) else None for sample in samples]
    if not values or not all(type(value) is int and value >= 0 for value in values):
        return None
    return sum(values)


def read_sample_metadata(study: CatalogStudy, http: _Http) -> dict[str, Any]:
    """The study's sample size and design, from the metadata beside its harmonised file.

    The catalogue's study record states sample size only as prose ("42,096
    European ancestry cases, ..."); the GWAS-SSF metadata file published with
    the harmonised summary statistics states it as numbers (`samples[]`:
    `sample_size`, `case_control_study`, `case_count`, `control_count`). A
    total is stated only when every sample gives it.
    """
    if not study.metadata_url:
        return {"source": None, "reason": "the catalogue publishes no metadata file beside the harmonised file"}
    try:
        payload = yaml.safe_load(http.read(study.metadata_url, limit=1024 * 1024))
    except OpenSourceError as error:
        return {"source": study.metadata_url, "reason": f"the metadata file could not be read ({error.code})"}
    except (yaml.YAMLError, UnicodeDecodeError):
        return {"source": study.metadata_url, "reason": "the metadata file is not readable YAML"}
    from mr_agent.source_context import repository_scale
    scale = repository_scale(payload if isinstance(payload, dict) else {}, source=study.metadata_url)
    samples = payload.get("samples") if isinstance(payload, dict) else None
    if not isinstance(samples, list) or not samples:
        return {"source": study.metadata_url, "reason": "the metadata file lists no samples", "effectScale": scale}
    designs = {sample.get("case_control_study") if isinstance(sample, dict) else None for sample in samples}
    record = {
        "source": study.metadata_url,
        "samples": len(samples),
        "effectScale": scale,
        "sampleSize": _sample_total(samples, "sample_size"),
        "caseControlStudy": designs.pop() if len(designs) == 1 and designs <= {True, False} else None,
        "caseCount": _sample_total(samples, "case_count"),
        "controlCount": _sample_total(samples, "control_count"),
        "ancestrySamples": [sample.get("sample_ancestry_category") if isinstance(sample, dict) else None for sample in samples],
    }
    if record["sampleSize"] is None:
        record["reason"] = "not every sample in the metadata file states its sample_size"
    return record


def with_study_sample_size(rows: list["Variant"], samples: dict[str, Any]) -> tuple[list["Variant"], dict[str, Any]]:
    """Rows without their own n take the study's total sample size.

    The per-variant sample size is what the Steiger test reads; a file without
    an n column left it empty, and the test failed. Filling a study-level value
    into each row is what TwoSampleMR's add_metadata() does for OpenGWAS.
    """
    from mr_agent.source_context import variant_sample_summary
    original_sizes = variant_sample_summary([row.n for row in rows], scope="selected_source_rows_before_catalogue_fill")
    total = samples.get("sampleSize")
    own = sum(1 for row in rows if row.n is not None)
    filled = [
        row if row.n is not None or total is None else replace(row, n=float(total))
        for row in rows
    ]
    return filled, {
        "rowsWithOwnSampleSize": own,
        "originalVariantSampleSizes": original_sizes,
        "rowsGivenStudySampleSize": 0 if total is None else len(rows) - own,
        "studySampleSize": total,
    }


# --- Rows ---------------------------------------------------------------------


@dataclass(frozen=True)
class Variant:
    snp: str
    chrom: str
    pos: int
    effect_allele: str
    other_allele: str
    beta: float
    se: float
    pval: float
    eaf: float | None
    n: float | None

    def row(self) -> dict[str, Any]:
        return {
            "SNP": self.snp, "beta": repr(self.beta), "se": repr(self.se),
            "effect_allele": self.effect_allele, "other_allele": self.other_allele,
            "eaf": "NA" if self.eaf is None else repr(self.eaf),
            "pval": repr(self.pval), "samplesize": "NA" if self.n is None else repr(self.n),
            "chr": self.chrom, "pos": str(self.pos),
        }


CSV_COLUMNS = ("SNP", "beta", "se", "effect_allele", "other_allele", "eaf", "pval", "samplesize", "chr", "pos")


def _number(value: Any) -> float | None:
    try:
        number = float(str(value).strip())
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


class _Columns:
    """Reads either catalogue layout: pre-2023 ``hm_*`` harmonised or GWAS-SSF."""

    def __init__(self, header: list[str]):
        index = {name.strip().lower(): position for position, name in enumerate(header)}
        self.legacy = "hm_rsid" in index

        def pick(*names: str) -> int | None:
            return next((index[name] for name in names if name in index), None)

        if self.legacy:
            self.snp, self.chrom, self.pos = pick("hm_rsid"), pick("hm_chrom"), pick("hm_pos")
            self.ea, self.oa = pick("hm_effect_allele"), pick("hm_other_allele")
            self.beta, self.odds = pick("hm_beta"), pick("hm_odds_ratio")
            self.ci_low, self.ci_high = pick("hm_ci_lower"), pick("hm_ci_upper")
            self.eaf = pick("hm_effect_allele_frequency")
        else:
            self.snp, self.chrom, self.pos = pick("rsid", "hm_rsid"), pick("chromosome"), pick("base_pair_location")
            self.ea, self.oa = pick("effect_allele"), pick("other_allele")
            self.beta, self.odds = pick("beta"), pick("odds_ratio")
            self.ci_low, self.ci_high = pick("ci_lower"), pick("ci_upper")
            self.eaf = pick("effect_allele_frequency")
        self.se = pick("standard_error")
        self.p = pick("p_value")
        self.mlog10p = pick("neg_log_10_p_value")
        self.n = pick("n")
        missing = [
            name for name, position in (
                ("rsid", self.snp), ("chromosome", self.chrom), ("position", self.pos),
                ("effect allele", self.ea), ("other allele", self.oa),
                ("beta or odds ratio", self.beta if self.beta is not None else self.odds),
                ("p-value", self.p if self.p is not None else self.mlog10p),
            ) if position is None
        ]
        if missing:
            raise OpenSourceError(
                "mr_open_source_format", f"The summary-statistics file has no {', '.join(missing)} column."
            )

    def variant(self, fields: list[str]) -> Variant | None:
        def cell(position: int | None) -> str:
            return fields[position].strip() if position is not None and position < len(fields) else ""

        snp = cell(self.snp)
        ea, oa = cell(self.ea).upper(), cell(self.oa).upper()
        if not _RSID.fullmatch(snp) or not _ALLELE.fullmatch(ea) or not _ALLELE.fullmatch(oa):
            return None
        pos = _number(cell(self.pos))
        chrom = cell(self.chrom).removeprefix("chr")
        if pos is None or not chrom:
            return None
        beta = _number(cell(self.beta))
        if beta is None:
            odds = _number(cell(self.odds))
            beta = math.log(odds) if odds is not None and odds > 0 else None
        se = _number(cell(self.se))
        if se is None:
            low, high = _number(cell(self.ci_low)), _number(cell(self.ci_high))
            if low is not None and high is not None and beta is not None and high > low:
                on_ratio = self.beta is None or _number(cell(self.beta)) is None
                if on_ratio:
                    # The interval is on the ratio scale and the SE belongs to the log
                    # odds ratio. A bound at or below 0 (a rounded "0.00") has no
                    # logarithm: the SE stays undefined and the variant is dropped, not
                    # given a ratio-scale width as if it were a log-scale one.
                    if low > 0:
                        se = (math.log(high) - math.log(low)) / (2 * 1.959963984540054)
                else:
                    se = (high - low) / (2 * 1.959963984540054)
        p = _number(cell(self.p))
        if p is None:
            mlog = _number(cell(self.mlog10p))
            p = 10 ** (-mlog) if mlog is not None else None
        if beta is None or se is None or se <= 0 or p is None or not 0 <= p <= 1:
            return None
        eaf = _number(cell(self.eaf))
        return Variant(
            snp=snp, chrom=chrom, pos=int(pos), effect_allele=ea, other_allele=oa,
            beta=beta, se=se, pval=p, eaf=eaf if eaf is not None and 0 <= eaf <= 1 else None,
            n=_number(cell(self.n)),
        )


class _CountingReader(io.RawIOBase):
    def __init__(self, response: Any, limit: int, url: str):
        self._response, self._limit, self._url = response, limit, url
        self.count = 0

    def readable(self) -> bool:
        return True

    def readinto(self, buffer: Any) -> int:
        data = self._response.read(len(buffer))
        self.count += len(data)
        if self.count > self._limit:
            raise OpenSourceError(
                "mr_open_source_too_large",
                f"{self._url} is larger than the {self._limit}-byte stream limit (EVIMED_MR_OPEN_STREAM_MAX_BYTES).",
            )
        buffer[: len(data)] = data
        return len(data)


def stream_variants(
    url: str, http: _Http, keep: Callable[[Variant], bool], *, source: Any = None,
) -> tuple[list[Variant], dict[str, Any]]:
    """Read a whole gzip file once, keeping the rows ``keep`` accepts.

    ``source`` is a complete local copy of ``url`` (a spool file from
    ``read_whole_file``) to parse instead of streaming ``url``.
    """
    started = time.monotonic()
    kept: list[Variant] = []
    rows = unreadable = 0
    digest = hashlib.sha256()
    with contextlib.nullcontext(source) if source is not None else http.open(url) as response:
        counter = _CountingReader(response, _stream_limit(), url)

        class _Hashing(io.RawIOBase):
            def readable(self) -> bool:
                return True

            def readinto(self, buffer: Any) -> int:
                size = counter.readinto(buffer)
                digest.update(memoryview(buffer)[:size])
                return size

        try:
            with gzip.GzipFile(fileobj=io.BufferedReader(_Hashing(), 1 << 20)) as unzipped:
                lines = io.TextIOWrapper(unzipped, encoding="utf-8", errors="replace", newline="")
                header = next(lines).rstrip("\r\n").split("\t")
                columns = _Columns(header)
                for line in lines:
                    rows += 1
                    variant = columns.variant(line.rstrip("\r\n").split("\t"))
                    if variant is None:
                        unreadable += 1
                    elif keep(variant):
                        kept.append(variant)
        except (OSError, EOFError, zlib.error, http_client.HTTPException) as error:
            # A connection that drops mid-file, or a file that is not gzip: named, with
            # what was read, rather than escaping as a bare socket error.
            way = "its local copy" if source is not None else "the stream"
            raise OpenSourceError(
                "mr_open_source_unavailable",
                f"Reading {url} stopped after {counter.count} bytes ({type(error).__name__}, {way}).",
            ) from None
    if source is None:
        http.add_bytes(counter.count)
    return kept, {
        "mode": "streamed",
        "url": url,
        "bytes": counter.count,
        "sha256": digest.hexdigest(),
        "rows": rows,
        "rowsUnreadable": unreadable,
        "seconds": round(time.monotonic() - started, 1),
    }


# --- Whole files: parallel byte ranges ----------------------------------------------
#
# One connection to EBI from Beijing moves ~30 KB/s and the total grows with the
# number of connections (2026-11-29, "Connections to EBI" above); a long-lived flow
# on a lossy link also loses its window and keeps it small (2026-09-28: one 388 MB
# stream fell to ~30 KB/s while fresh ranges kept their speed). So a file whose size
# the server stated (``locate_harmonised_file`` probes ``bytes=0-0``) and that spans
# more than one range is fetched as byte ranges of ``_FETCH_CHUNK_BYTES``, each on a
# fresh connection, by ``_FETCH_WORKERS`` workers, into a spool file, and then parsed
# by ``stream_variants`` as if it were the stream. Each range is retried on its own,
# from the first byte it does not have yet; every answer must be exactly the range
# asked for, of a file of the size first stated. A range that cannot be read fails
# the read with the stream's error codes: a partial file is never parsed as whole.
# The spool goes on the scan cache's volume when there is one (production: a named
# volume; the container's /tmp is a 512 MB tmpfs), else in the temp directory, and
# only where all of it fits; with no room, or a server that answers a range with
# anything but that range, the file is streamed as before, and the read record says
# why (``rangedSkipped``). The spool is deleted after the scan: what the scan found
# is what the cache keeps.

_SPAN_ATTEMPTS = 3
#: One read of a range's answer: ~2 s at ~30 KB/s, so a sibling's failure is seen
#: within seconds and a connection that drops mid-read loses at most this much.
_SPAN_READ = 64 * 1024
_SPOOL_HEADROOM = 64 * 1024 * 1024
_SPOOL_POLL_SECONDS = 0.2
_CONTENT_RANGE = re.compile(r"bytes (\d+)-(\d+)/(\d+)")
_NOFOLLOW = getattr(os, "O_NOFOLLOW", 0)


class _SpoolUnusable(Exception):
    """The ranged fetch cannot be used for this file; ``reason`` says why, and the file is streamed."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


class _Stopped(Exception):
    """Another range of the same file failed; this one stops."""


class _Tally:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.requests = self.retries = self.bytes = 0

    def add(self, *, requests: int = 0, retries: int = 0, count: int = 0) -> None:
        with self._lock:
            self.requests += requests
            self.retries += retries
            self.bytes += count


def _check_span(response: Any, first: int, last: int, total: int, url: str) -> None:
    stated = _CONTENT_RANGE.fullmatch(str(response.headers.get("Content-Range") or "").strip())
    if stated is None:
        raise _SpoolUnusable("range_not_honoured")  # the whole file, or no statement of the range
    if int(stated.group(3)) != total:
        raise OpenSourceError(
            "mr_open_source_unavailable",
            f"{url} is {stated.group(3)} bytes by its range answer, not the {total} first stated: "
            "it changed while being read, or its size was misreported. Nothing of it was used.",
        )
    if (int(stated.group(1)), int(stated.group(2))) != (first, last):
        raise _SpoolUnusable("range_not_honoured")


def _write_at(descriptor: int, data: bytes, offset: int) -> None:
    view = memoryview(data)
    while view:
        try:
            written = os.pwrite(descriptor, view, offset)
        except OSError as error:
            full = error.errno in (errno.ENOSPC, errno.EDQUOT)
            raise _SpoolUnusable("no_room" if full else "spool_write_failed") from None
        view, offset = view[written:], offset + written


def _fetch_span(
    http: _Http, url: str, first: int, last: int, total: int, descriptor: int, stop: threading.Event, tally: _Tally,
) -> None:
    """Bytes ``first``..``last`` of ``url`` into the spool at the same offset, retried on their own.

    A retry asks only for the bytes still missing: at ~30 KB/s a range is about a
    minute on the wire, and a connection that drops near its end costs a new
    connection, not the minute again.
    """
    want = last - first + 1
    written = 0
    for attempt in range(_SPAN_ATTEMPTS):
        if stop.is_set():
            raise _Stopped()
        tally.add(requests=1, retries=1 if attempt else 0)
        start = first + written
        try:
            with http.open(url, headers={"Range": f"bytes={start}-{last}"}, attempts=1) as response:
                _check_span(response, start, last, total, url)
                while written < want:
                    if stop.is_set():
                        raise _Stopped()
                    data = response.read(min(_SPAN_READ, want - written))
                    if not data:
                        raise http_client.IncompleteRead(b"", want - written)
                    _write_at(descriptor, data, first + written)
                    written += len(data)
        except OpenSourceDown:
            raise
        except OpenSourceError as error:
            # http.open with one attempt: retried when a retry can change the answer, or there was none.
            if error.status not in (None, *_RETRY_STATUSES) or attempt == _SPAN_ATTEMPTS - 1:
                raise
        except (OSError, http_client.HTTPException) as error:
            if written < want and attempt == _SPAN_ATTEMPTS - 1:
                raise OpenSourceError(
                    "mr_open_source_unavailable",
                    f"Bytes {first}-{last} of {url} could not be read in {_SPAN_ATTEMPTS} attempts "
                    f"({type(error).__name__} after {written} of {want} bytes).",
                ) from None
        if written == want:  # every byte is in the spool, even if closing the answer failed
            http.add_bytes(want)
            tally.add(count=want)
            return
        _sleep(2 ** attempt)
    raise AssertionError("unreachable")


def _fetch_ranges(url: str, size: int, http: _Http, descriptor: int, chunk: int, workers: int) -> dict[str, Any]:
    """All of ``url`` into ``descriptor`` as parallel ranges, or an exception and nothing to use."""
    started = time.monotonic()
    spans = [(start, min(start + chunk, size) - 1) for start in range(0, size, chunk)]
    workers = min(workers, len(spans))
    stop, tally = threading.Event(), _Tally()
    pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="evimed-mr-range")
    # The whole file has a deadline: its size at the slowest tolerated aggregate rate, plus two minutes.
    allowed = size / _min_bytes_per_second() + _DEADLINE_SLACK_SECONDS
    try:
        futures = [pool.submit(_fetch_span, http, url, a, b, size, descriptor, stop, tally) for a, b in spans]
        try:
            for future in as_completed(futures, timeout=allowed):
                future.result()
        except FuturesTimeout:
            raise OpenSourceError(
                "mr_open_source_unavailable",
                f"{url}: {tally.bytes} of {size} bytes arrived in {int(allowed)} s, below the "
                f"{_min_bytes_per_second() // 1024} KB/s this download is held to. Nothing of it was used.",
            ) from None
    except BaseException:
        stop.set()  # the first failure is the one reported; the others stop at their next read
        raise
    finally:
        pool.shutdown(wait=True, cancel_futures=True)
    if tally.bytes != size or os.fstat(descriptor).st_size != size:
        raise OpenSourceError(
            "mr_open_source_unavailable",
            f"{url}: {tally.bytes} bytes were assembled, not the {size} stated. Nothing of it was used.",
        )
    return {
        "workers": workers, "chunkBytes": chunk, "chunks": len(spans),
        "rangeRequests": tally.requests, "rangeRetries": tally.retries,
        "bytesFetched": tally.bytes, "fetchSeconds": round(time.monotonic() - started, 1),
    }


def _free_bytes(directory: Path) -> int:
    try:
        return shutil.disk_usage(directory).free
    except OSError:
        return 0


def _flock(path: Path, wait: float) -> int | None:
    """An exclusive flock on ``path`` within ``wait`` seconds: its descriptor, or None."""
    assert fcntl is not None
    descriptor = os.open(path, os.O_RDWR | os.O_CREAT | _NOFOLLOW, 0o600)
    deadline = time.monotonic() + wait
    while True:
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return descriptor
        except BlockingIOError:
            if time.monotonic() >= deadline:
                os.close(descriptor)
                return None
            time.sleep(_SPOOL_POLL_SECONDS)


class _Spool:
    """A complete local copy of one remote file, shared by the jobs that read it at the same time.

    In the spool directory, keyed by URL and size: ``<key>.spool`` is a complete
    copy (renamed into place only after every byte was checked);
    ``.<key>.*.part`` one being written; ``<key>.spool.lock`` is held (flock,
    exclusive) while the copy is looked for, written or deleted, so a job that
    finds another one downloading waits for it (at most
    EVIMED_MR_OPEN_SPOOL_WAIT_SECONDS, then streams) and reads its copy;
    ``<key>.spool.users`` is held shared by every job that wants the copy, from
    before it waits, so only the last one out deletes it. flock locks die with
    their process: a crashed job never leaves one held, its part file is removed
    by the next writer, and a complete copy it left is read and deleted by the
    next job on the same file.
    """

    def __init__(self, file: Any, users: int, directory: Path, key: str, record: dict[str, Any]):
        self.file, self.record = file, record
        self._users, self._directory, self._key = users, directory, key

    @staticmethod
    def _place(key: str, size: int) -> tuple[str, Path] | None:
        """The cache volume, else the temp directory: the first that has the copy, its writer, or room."""
        places: list[tuple[str, Path]] = []
        cache = _cache_dir()
        if cache is not None:
            places.append(("cache_volume", cache))
        places.append(("temp_dir", Path(tempfile.gettempdir())))
        for label, directory in places:
            if not os.access(directory, os.W_OK | os.X_OK):
                continue
            if (directory / f"{key}.spool").is_file() or _Spool._busy(directory / f"{key}.spool.lock"):
                return label, directory
            if _free_bytes(directory) >= size + _SPOOL_HEADROOM:
                return label, directory
        return None

    @staticmethod
    def _busy(lock: Path) -> bool:
        assert fcntl is not None
        try:
            descriptor = os.open(lock, os.O_RDWR | _NOFOLLOW)
        except OSError:
            return False
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return False
        except BlockingIOError:
            return True
        finally:
            os.close(descriptor)

    @staticmethod
    def _complete(final: Path, size: int) -> Any:
        try:
            descriptor = os.open(final, os.O_RDONLY | _NOFOLLOW)
        except OSError:
            return None
        info = os.fstat(descriptor)
        if stat.S_ISREG(info.st_mode) and info.st_size == size:
            return os.fdopen(descriptor, "rb")
        os.close(descriptor)
        return None

    @classmethod
    def fetch(cls, url: str, size: int, http: _Http, *, chunk: int, workers: int) -> "_Spool | str":
        """The copy (fetched now, or completed by another job), or why there is none."""
        if fcntl is None:
            return "spool_unavailable"
        key = _cache_key("spool", url, size)
        place = cls._place(key, size)
        if place is None:
            return "no_room"
        label, directory = place
        final = directory / f"{key}.spool"
        try:
            users = os.open(directory / f"{key}.spool.users", os.O_RDWR | os.O_CREAT | _NOFOLLOW, 0o600)
        except OSError:
            return "spool_unavailable"
        try:
            fcntl.flock(users, fcntl.LOCK_SH)
            lock = _flock(directory / f"{key}.spool.lock", _spool_wait_seconds())
        except OSError:
            os.close(users)
            return "spool_unavailable"
        if lock is None:
            os.close(users)
            return "spool_busy"
        try:
            file = cls._complete(final, size)
            if file is not None:
                record: dict[str, Any] = {"spool": label, "spoolReused": True, "bytesFetched": 0}
            else:
                for stale in directory.glob(f".{key}.*.part"):
                    stale.unlink(missing_ok=True)
                if _free_bytes(directory) < size + _SPOOL_HEADROOM:
                    raise _SpoolUnusable("no_room")
                part = directory / f".{key}.{os.getpid()}.{threading.get_ident()}.part"
                descriptor = os.open(part, os.O_RDWR | os.O_CREAT | os.O_EXCL | _NOFOLLOW, 0o600)
                try:
                    try:
                        os.posix_fallocate(descriptor, 0, size)  # the room, taken now
                    except AttributeError:
                        pass
                    except OSError as error:
                        if error.errno in (errno.ENOSPC, errno.EDQUOT):
                            raise _SpoolUnusable("no_room") from None
                        # A file system that cannot reserve space: the free-space check stands.
                    record = {"spool": label, "spoolReused": False,
                              **_fetch_ranges(url, size, http, descriptor, chunk, workers)}
                    os.replace(part, final)
                except BaseException:
                    part.unlink(missing_ok=True)
                    raise
                finally:
                    os.close(descriptor)
                file = cls._complete(final, size)
                if file is None:
                    raise _SpoolUnusable("spool_write_failed")
        except _SpoolUnusable as unusable:
            os.close(users)
            return unusable.reason
        except BaseException:
            os.close(users)
            raise
        finally:
            os.close(lock)  # releases it
        return cls(file, users, directory, key, record)

    def close(self) -> None:
        """Stop reading; the last job reading this copy deletes it."""
        assert fcntl is not None
        inode = os.fstat(self.file.fileno()).st_ino
        self.file.close()
        final = self._directory / f"{self._key}.spool"
        try:
            lock = _flock(self._directory / f"{self._key}.spool.lock", 60)
        except OSError:
            lock = None
        try:
            fcntl.flock(self._users, fcntl.LOCK_UN)
            try:
                fcntl.flock(self._users, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return  # another job reads or waits for this copy; the last one deletes it
            try:
                if os.stat(final, follow_symlinks=False).st_ino == inode:
                    final.unlink()
            except FileNotFoundError:
                pass
        finally:
            os.close(self._users)
            if lock is not None:
                os.close(lock)


def read_whole_file(
    url: str, http: _Http, keep: Callable[[Variant], bool], *, size: int | None = None,
) -> tuple[list[Variant], dict[str, Any]]:
    """A whole harmonised file, keeping the rows ``keep`` accepts: parallel ranges into a
    spool when the server stated its ``size`` and serves ranges, else one stream."""
    limit = _stream_limit()
    if size is not None and size > limit:
        raise OpenSourceError(
            "mr_open_source_too_large",
            f"{url} is {size} bytes, larger than the {limit}-byte limit (EVIMED_MR_OPEN_STREAM_MAX_BYTES).",
        )
    chunk, workers = _fetch_chunk_bytes(), _fetch_workers()
    if not size:
        skipped = "size_unknown"
    elif size <= chunk:
        skipped = "single_chunk"
    else:
        started = time.monotonic()
        spool = _Spool.fetch(url, size, http, chunk=chunk, workers=workers)
        if isinstance(spool, _Spool):
            try:
                kept, read = stream_variants(url, http, keep, source=spool.file)
            finally:
                spool.close()
            read.update(mode="ranged", seconds=round(time.monotonic() - started, 1), ranged=spool.record)
            return kept, read
        skipped = spool
        _LOG.info("%s is streamed, not fetched by ranges (%s).", url, skipped)
    kept, read = stream_variants(url, http, keep)
    read["rangedSkipped"] = skipped
    return kept, read


# --- Remote tabix ---------------------------------------------------------------


def _bgzf_blocks(data: bytes) -> Iterator[tuple[int, bytes]]:
    """(offset within ``data``, inflated bytes) for each complete BGZF block."""
    position = 0
    while position + 18 <= len(data):
        if data[position:position + 4] != b"\x1f\x8b\x08\x04":
            raise OpenSourceError("mr_open_source_format", "The summary-statistics file is not BGZF.")
        size = struct.unpack_from("<H", data, position + 16)[0] + 1
        if position + size > len(data):
            return
        yield position, zlib.decompress(data[position + 18:position + size - 8], -15)
        position += size


def _reg2bins(begin: int, end: int) -> list[int]:
    bins = [0]
    end -= 1
    for shift, offset in ((26, 1), (23, 9), (20, 73), (17, 585), (14, 4681)):
        bins.extend(range(offset + (begin >> shift), offset + (end >> shift) + 1))
    return bins


class TabixIndex:
    """A parsed .tbi: which compressed byte ranges can hold a region."""

    def __init__(self, raw: bytes):
        data = gzip.decompress(raw)
        if data[:4] != b"TBI\x01":
            raise OpenSourceError("mr_open_source_format", "The tabix index is not a TBI file.")
        (n_ref, _fmt, col_seq, col_beg, col_end, meta, skip, l_nm) = struct.unpack_from("<8i", data, 4)
        self.col_seq, self.col_beg, self.skip, self.meta = col_seq - 1, col_beg - 1, skip, chr(meta)
        names = data[36:36 + l_nm].split(b"\0")[:n_ref]
        self.names = [name.decode() for name in names]
        position = 36 + l_nm
        self.refs: list[tuple[dict[int, list[tuple[int, int]]], list[int]]] = []
        for _ in range(n_ref):
            (n_bin,) = struct.unpack_from("<i", data, position)
            position += 4
            bins: dict[int, list[tuple[int, int]]] = {}
            for _ in range(n_bin):
                bin_id, n_chunk = struct.unpack_from("<Ii", data, position)
                position += 8
                chunks = list(struct.iter_unpack("<QQ", data[position:position + 16 * n_chunk]))
                position += 16 * n_chunk
                bins[bin_id] = chunks
            (n_intv,) = struct.unpack_from("<i", data, position)
            position += 4
            linear = [value for (value,) in struct.iter_unpack("<Q", data[position:position + 8 * n_intv])]
            position += 8 * n_intv
            self.refs.append((bins, linear))

    def chunks(self, chrom: str, begin: int, end: int) -> list[tuple[int, int]]:
        name = next((n for n in (chrom, f"chr{chrom}", chrom.removeprefix("chr")) if n in self.names), None)
        if name is None:
            return []
        bins, linear = self.refs[self.names.index(name)]
        minimum = linear[min(begin >> 14, len(linear) - 1)] if linear else 0
        found = sorted(
            (start, stop) for bin_id in _reg2bins(begin, end) for start, stop in bins.get(bin_id, [])
            if stop > minimum
        )
        merged: list[tuple[int, int]] = []
        for start, stop in found:
            start = max(start, minimum)
            if merged and start <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(merged[-1][1], stop))
            else:
                merged.append((start, stop))
        return merged


class RemoteTabix:
    """Single-position reads of a bgzip + tabix file over HTTP Range requests."""

    def __init__(self, url: str, index_url: str, http: _Http, *, data_bytes: int | None = None):
        self.url, self.http = url, http
        key = _cache_key("tbi", index_url, data_bytes) if data_bytes else None
        raw = _cache_read(key, ".tbi") if key else None
        self.index_cached = raw is not None
        if raw is None:
            raw = http.read(index_url, limit=64 * 1024 * 1024)
        self.index = TabixIndex(raw)
        if key and not self.index_cached:
            _cache_write(key, ".tbi", raw)
        self.header: list[str] | None = None
        self.columns: _Columns | None = None
        self.ranges = 0
        self._count = threading.Lock()

    def _read_header(self) -> None:
        data = self.http.read(self.url, headers={"Range": f"bytes=0-{_BGZF_MAX_BLOCK * 2}"}, limit=_BGZF_MAX_BLOCK * 3)
        text = b"".join(block for _, block in _bgzf_blocks(data)).decode("utf-8", "replace")
        first = text.split("\n", 1)[0].rstrip("\r")
        self.header = first.split("\t")
        self.columns = _Columns(self.header)

    def fetch(self, chrom: str, pos: int) -> list[Variant]:
        if self.columns is None:
            self._read_header()
        assert self.columns is not None
        found: list[Variant] = []
        for start, stop in self.index.chunks(chrom, pos - 1, pos):
            first, last = start >> 16, stop >> 16
            data = self.http.read(
                self.url,
                headers={"Range": f"bytes={first}-{last + _BGZF_MAX_BLOCK}"},
                limit=last - first + 2 * _BGZF_MAX_BLOCK,
            )
            with self._count:
                self.ranges += 1
            pieces = []
            for offset, block in _bgzf_blocks(data):
                absolute = first + offset
                if absolute > last:
                    break
                begin = (start & 0xFFFF) if absolute == first else 0
                stop_at = (stop & 0xFFFF) if absolute == last else len(block)
                pieces.append(block[begin:stop_at])
            for line in b"".join(pieces).decode("utf-8", "replace").split("\n"):
                fields = line.rstrip("\r").split("\t")
                if len(fields) <= max(self.index.col_seq, self.index.col_beg) or line.startswith(self.index.meta):
                    continue
                if fields[self.index.col_seq].removeprefix("chr") != chrom.removeprefix("chr"):
                    continue
                try:
                    if int(fields[self.index.col_beg]) != pos:
                        continue
                except ValueError:
                    continue
                variant = self.columns.variant(fields)
                if variant is not None:
                    found.append(variant)
        return found


# --- Instrument selection -------------------------------------------------------


def distance_clump(variants: list[Variant], window_kb: int = CLUMP_WINDOW_KB) -> list[Variant]:
    """Most significant first; drop any variant within ``window_kb`` of one kept."""
    kept: list[Variant] = []
    by_chrom: dict[str, list[int]] = {}
    for variant in sorted(variants, key=lambda item: (item.pval, -abs(item.beta / item.se), item.snp)):
        positions = by_chrom.setdefault(variant.chrom, [])
        at = bisect.bisect_left(positions, variant.pos)
        window = window_kb * 1000
        near = (at < len(positions) and positions[at] - variant.pos <= window) or (
            at > 0 and variant.pos - positions[at - 1] <= window
        )
        if near:
            continue
        positions.insert(at, variant.pos)
        kept.append(variant)
    return kept


def ld_reference(choice: dict[str, Any]) -> tuple[LDReference | None, str | None]:
    """Select an observed population prefix, never an unlabelled global BFILE."""
    directory = os.getenv("EVIMED_MR_LD_REFERENCE_DIR", "").strip()
    legacy = os.getenv("EVIMED_MR_LD_BFILE", "").strip()
    plink = os.getenv("EVIMED_MR_PLINK_BIN", "").strip() or shutil.which("plink1.9") or shutil.which("plink")
    reference, reason = load_reference(choice, directory or (str(Path(legacy).parent) if legacy else None), plink)
    if reference and not directory and legacy and Path(legacy).resolve() != Path(reference.bfile):
        return None, "ld_reference_population_mismatch"
    return reference, reason


def plink_clump(variants: list[Variant], plink: str, bfile: str) -> tuple[list[Variant], int]:
    """PLINK 1.9 clumping (r2 < 0.001 within 10 Mb); returns (index variants, variants absent from the panel)."""
    with tempfile.TemporaryDirectory(prefix="evimed-mr-clump-") as scratch:
        assoc = Path(scratch) / "assoc.txt"
        assoc.write_text(
            "SNP\tP\n" + "".join(f"{variant.snp}\t{variant.pval!r}\n" for variant in variants), encoding="utf-8"
        )
        completed = subprocess.run(
            [plink, "--bfile", bfile, "--clump", str(assoc), "--clump-p1", "1", "--clump-p2", "1",
             "--clump-r2", str(CLUMP_R2), "--clump-kb", str(CLUMP_WINDOW_KB), "--out", str(Path(scratch) / "out")],
            capture_output=True, text=True, timeout=600, check=False,
        )
        result = Path(scratch) / "out.clumped"
        if completed.returncode != 0 or not result.is_file():
            raise OpenSourceError("mr_open_clumping_failed", "PLINK clumping against the LD reference failed.")
        index = set()
        for line in result.read_text(encoding="utf-8").splitlines()[1:]:
            fields = line.split()
            if len(fields) > 2:
                index.add(fields[2])
        with open(f"{bfile}.bim", encoding="utf-8") as bim:
            wanted = {variant.snp for variant in variants}
            present = {fields[1] for fields in (line.split() for line in bim) if len(fields) > 1 and fields[1] in wanted}
    return [variant for variant in variants if variant.snp in index], len(wanted - present)


def curated_leads(accession: str, http: _Http) -> list[tuple[str, str, int]]:
    """(rsid, chromosome, GRCh38 position) of the study's curated associations."""
    leads: dict[str, tuple[str, str, int]] = {}
    page, pages = 0, 1
    while page < pages and page < 20:
        payload = http.json(f"{CATALOG_API}/associations?accession_id={accession}&size=1000&page={page}")
        pages = int(((payload or {}).get("page") or {}).get("totalPages") or 1)
        for row in ((payload or {}).get("_embedded") or {}).get("associations") or []:
            alleles = row.get("snp_allele") or []
            locations = row.get("locations") or []
            for allele in alleles if isinstance(alleles, list) else []:
                rsid = str((allele or {}).get("rs_id") or "")
                if not _RSID.fullmatch(rsid):
                    continue
                for location in locations if isinstance(locations, list) else []:
                    chrom, _, pos = str(location).partition(":")
                    if pos.isdigit():
                        leads.setdefault(rsid, (rsid, chrom, int(pos)))
        page += 1
    return list(leads.values())


# --- The pair -------------------------------------------------------------------


@dataclass
class OpenPair:
    exposure_rows: list[Variant]
    outcome_rows: list[Variant]
    record: dict[str, Any] = field(default_factory=dict)


def _scan_significant(
    study: CatalogStudy, http: _Http, p_threshold: float
) -> tuple[list[Variant], dict[str, Any]]:
    """Every variant under ``p_threshold`` in a streamed file, reused when already read."""
    key = (
        _cache_key("scan", study.harmonised_url, study.harmonised_bytes, repr(p_threshold))
        if study.harmonised_bytes else None
    )
    cached = _cache_read(key, ".json") if key else None
    if cached is not None:
        try:
            stored = json.loads(cached)
            variants = [Variant(**row) for row in stored["variants"]]
            return variants, {**stored["read"], "reusedFromCache": True}
        except (ValueError, TypeError, KeyError):
            pass
    variants, read = read_whole_file(
        study.harmonised_url, http, lambda variant: variant.pval < p_threshold, size=study.harmonised_bytes,
    )
    read["candidateSource"] = "genome-wide scan of the harmonised file"
    read["readAt"] = _now()
    if key:
        _cache_write(key, ".json", json.dumps({
            "read": read, "variants": [variant.__dict__ for variant in variants],
        }).encode("utf-8"))
    return variants, read


def _fetch_many(reader: RemoteTabix, wanted: Iterable[tuple[str, str, int]]) -> dict[str, Variant]:
    """Each wanted position read from the tabix file, several at a time.

    One position is one ~70 KB Range request: a few seconds from Beijing at
    ~30 KB/s per connection, plus the connection itself (2026-11-29). Read one
    after another, a study with a few hundred lead variants takes many minutes
    while the link has room for more. The reads are independent, so they run on
    the same worker bound as a whole-file fetch (``_FETCH_WORKERS``), each on its
    own connection. The answer does not depend on the order the reads finish in:
    results are collected in the order asked.
    """
    items = list(wanted)
    if not items:
        return {}
    if reader.columns is None:
        reader._read_header()  # once, before the workers share the reader

    def one(item: tuple[str, str, int]) -> tuple[str, Variant | None]:
        rsid, chrom, pos = item
        for variant in reader.fetch(chrom, pos):
            if variant.snp == rsid:
                return rsid, variant
        return rsid, None

    workers = min(_fetch_workers(), len(items))
    if workers <= 1:
        results = [one(item) for item in items]
    else:
        with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="evimed-mr-tabix") as pool:
            results = list(pool.map(one, items))
    found: dict[str, Variant] = {}
    for rsid, variant in results:
        if variant is not None and rsid not in found:
            found[rsid] = variant
    return found


def build_pair(
    exposure_source: dict[str, Any],
    outcome_source: dict[str, Any],
    *,
    http: _Http | None = None,
    p_threshold: float = GENOME_WIDE_P,
) -> OpenPair:
    """Exposure instruments and their outcome rows, read from two catalogue studies."""
    http = http or _Http()
    started = time.monotonic()
    exposure = locate_harmonised_file(resolve_study(exposure_source, http), http)
    outcome = locate_harmonised_file(resolve_study(outcome_source, http), http)
    if exposure.accession == outcome.accession:
        raise OpenSourceError("mr_open_source_invalid", "Exposure and outcome are the same GWAS Catalog study.")

    if exposure.index_url:
        reader = RemoteTabix(exposure.harmonised_url, exposure.index_url, http, data_bytes=exposure.harmonised_bytes)
        leads = curated_leads(exposure.accession, http)
        candidates = [variant for variant in _fetch_many(reader, leads).values() if variant.pval < p_threshold]
        exposure_read = {
            "mode": "tabix", "url": exposure.harmonised_url, "index": exposure.index_url,
            "candidateSource": "GWAS Catalog curated associations for the study, re-read from its harmonised file",
            "candidatesListed": len(leads), "rangeRequests": reader.ranges,
        }
    else:
        candidates, exposure_read = _scan_significant(exposure, http, p_threshold)
    # One row per rsid: a duplicated rsid keeps its most significant row.
    unique: dict[str, Variant] = {}
    for variant in sorted(candidates, key=lambda item: item.pval):
        unique.setdefault(variant.snp, variant)
    candidates = list(unique.values())
    # One instrument gives a Wald ratio and two give the inverse-variance weighted
    # estimate: only a study with none at all has nothing to analyse. The methods
    # that need more instruments are declined by name in the analysis.
    if len(candidates) < 1:
        raise OpenSourceError(
            "mr_open_no_instruments",
            f"{exposure.accession} has no variant at p < {p_threshold:g}; at least 1 is needed.",
            partial_pair=OpenPair(candidates, [], {"schemaVersion": 1, "analysisStatus": "not_computed",
                "exposure": {**exposure.record(), "read": exposure_read}, "outcome": outcome.record(),
                "instrumentSelection": {"stage": "candidates_before_clumping", "ldChecked": False, "pThreshold": p_threshold, "genomeWideSignificantVariants": len(candidates)}}),
        )

    exposure.samples = read_sample_metadata(exposure, http)
    outcome.samples = read_sample_metadata(outcome, http)
    exposure_population = resolve_population(exposure.samples, exposure.ancestry)
    outcome_population = resolve_population(outcome.samples, outcome.ancestry)
    reference, fallback_reason = ld_reference(exposure_population)
    clumping = None
    if reference is not None:
        try:
            reference.assert_current()
            instruments, absent = plink_clump(candidates, reference.plink, reference.bfile)
            reference.assert_current()
            clumping = {
                "method": "plink_ld_clumping", "r2": CLUMP_R2, "windowKb": CLUMP_WINDOW_KB,
                "reference": reference.population, "referenceReceipt": reference.record(),
                "referenceSelection": exposure_population, "variantsAbsentFromReference": absent,
                "ldChecked": True,
            }
        except (OpenSourceError, ReferenceUnavailable, OSError, subprocess.SubprocessError) as error:
            fallback_reason = error.code if isinstance(error, OpenSourceError) else str(error) if isinstance(error, ReferenceUnavailable) else "mr_open_clumping_failed"
    if clumping is None:
        instruments = distance_clump(candidates)
        clumping = {
            "method": "distance_pruning", "windowKb": CLUMP_WINDOW_KB, "ldChecked": False,
            "fallbackReason": fallback_reason, "referenceSelection": exposure_population,
            **({"attemptedReference": reference.record()} if reference else {}),
            "note": "No usable ancestry-matched LD operation completed; the most significant variant per "
                    "10,000 kb window was kept as an approximation. Distance pruning does not measure LD "
                    "or establish instrument independence.",
        }
    if len(instruments) < 1:
        raise OpenSourceError(
            "mr_open_no_instruments", "No instrument remained after clumping; at least 1 is needed.",
            partial_pair=OpenPair(instruments, [], {"schemaVersion": 1, "analysisStatus": "not_computed",
                "exposure": {**exposure.record(), "read": exposure_read}, "outcome": outcome.record(),
                "instrumentSelection": {"stage": "selected_after_clumping", "pThreshold": p_threshold, "genomeWideSignificantVariants": len(candidates), "afterClumping": len(instruments), **clumping}})
        )

    wanted = [(variant.snp, variant.chrom, variant.pos) for variant in instruments]
    if outcome.index_url:
        reader = RemoteTabix(outcome.harmonised_url, outcome.index_url, http, data_bytes=outcome.harmonised_bytes)
        matches = _fetch_many(reader, wanted)
        outcome_read = {"mode": "tabix", "url": outcome.harmonised_url, "index": outcome.index_url,
                        "rangeRequests": reader.ranges}
    else:
        names = {variant.snp for variant in instruments}
        rows, outcome_read = read_whole_file(
            outcome.harmonised_url, http, lambda variant: variant.snp in names, size=outcome.harmonised_bytes,
        )
        matches = {}
        for variant in rows:
            matches.setdefault(variant.snp, variant)
    outcome_rows = [matches[variant.snp] for variant in instruments if variant.snp in matches]
    missing = [variant.snp for variant in instruments if variant.snp not in matches]
    instruments, exposure_sizes = with_study_sample_size(instruments, exposure.samples)
    outcome_rows, outcome_sizes = with_study_sample_size(outcome_rows, outcome.samples)

    record = {
        "schemaVersion": 1,
        "dataSource": "gwas_catalog",
        "retrievedAt": _now(),
        "ancestryMatch": ancestry_match(population_label(exposure.record()), population_label(outcome.record())),
        "exposure": {**exposure.record(), "read": exposure_read, "sampleSize": exposure_sizes, "referencePopulation": exposure_population},
        "outcome": {**outcome.record(), "read": outcome_read, "sampleSize": outcome_sizes, "referencePopulation": outcome_population},
        "instrumentSelection": {
            "pThreshold": p_threshold,
            "genomeWideSignificantVariants": len(candidates),
            "afterClumping": len(instruments),
            **clumping,
        },
        "outcomeLookup": {
            "instrumentsFound": len(outcome_rows),
            "instrumentsUnavailableInOutcome": len(missing),
            "unavailableVariants": missing[:500],
            "proxies": "none — a variant absent from the outcome file is dropped, not replaced",
        },
        "http": {"requests": http.requests, "bytes": http.bytes, "seconds": round(time.monotonic() - started, 1)},
    }
    return OpenPair(exposure_rows=instruments, outcome_rows=outcome_rows, record=record)


def csv_bytes(variants: list[Variant]) -> bytes:
    """The standard columns the engine's local path reads, one row per variant."""
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=CSV_COLUMNS, lineterminator="\n")
    writer.writeheader()
    for variant in variants:
        writer.writerow(variant.row())
    return buffer.getvalue().encode("utf-8")


def selection_record(record: dict[str, Any]) -> dict[str, Any]:
    """What instrument-selection.json says for an open-data run."""
    selection = record["instrumentSelection"]
    return {
        "mode": "gwas_catalog",
        "source": record["exposure"]["accession"],
        "provenance": provenance_sentence(record),
        "ld_rechecked": bool(selection.get("ldChecked")),
        **{key: selection[key] for key in (
            "method", "pThreshold", "genomeWideSignificantVariants", "afterClumping", "windowKb", "ldChecked",
            "referenceReceipt", "referenceSelection", "fallbackReason", "attemptedReference", "variantsAbsentFromReference", "note",
        ) if key in selection},
        **({"r2": selection["r2"], "reference": selection["reference"]}
           if selection.get("method") == "plink_ld_clumping" else {}),
        # With a tabix index the candidates are the study's curated associations,
        # not a genome-wide scan: the methods say which.
        **({"candidateSource": record["exposure"]["read"]["candidateSource"],
            "candidatesListed": record["exposure"]["read"].get("candidatesListed")}
           if (record["exposure"].get("read") or {}).get("candidateSource") else {}),
        **({"ancestryMatch": record["ancestryMatch"]} if record.get("ancestryMatch") else {}),
    }


def provenance_sentence(record: dict[str, Any]) -> str:
    """The clumping provenance the local engine records with preclumped instruments."""
    exposure = record["exposure"]
    selection = record["instrumentSelection"]
    if selection["method"] == "plink_ld_clumping":
        how = (f"PLINK clumping r2<{selection['r2']} within {selection['windowKb']} kb against the "
               f"{selection['reference']} LD reference")
    else:
        how = (f"distance pruning, one variant per {selection['windowKb']} kb window, LD not measured "
               f"({selection.get('fallbackReason') or 'reference unavailable'})")
    return (
        f"GWAS Catalog {exposure['accession']} (PMID {exposure['pubmedId']}), harmonised file "
        f"{exposure['harmonisedFile']}; variants at p<{selection['pThreshold']:g} "
        f"({selection['genomeWideSignificantVariants']}) selected by {how} "
        f"({selection['afterClumping']} kept); read {record['retrievedAt']}."
    )


def population_label(study: dict[str, Any]) -> str | None:
    """Retain observed sample groups in downstream reports, including mixtures."""
    samples = study.get("sampleMetadata") or {}
    groups = samples.get("ancestrySamples")
    if isinstance(groups, list) and any(group is not None for group in groups):
        labels = []
        for group in groups:
            values = group if isinstance(group, list) else [group]
            labels.append(" / ".join(value if isinstance(value, str) else "unknown" for value in values) or "unknown")
        return "; ".join(dict.fromkeys(labels))[:1000] or None
    values = study.get("discoveryAncestry") or []
    return "; ".join(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False) for value in values)[:1000] or None
