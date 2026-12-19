"""Unified literature identity, retraction, license, and transitive study-family hygiene.

Single authoritative Python implementation shared by:
- ``evimed_candidates.py`` (offline EviMed/PubMed candidate discovery & quarantine)
- ``replication/check_sources.py`` (Crossref notice ranking)
- ``replication/replication.py`` (study-family isolation & dev-card retraction checks)
- ``method_suite.py`` (12-tool paper-method-manifest/3 hygiene gate)

Design invariants:
- Pure and deterministic (no network calls, no wall-clock calls unless explicitly requested).
- Order-independent transitive clustering via deterministic Union-Find.
- Fail-closed on retracted, expression-of-concern, stale, future-dated, or unknown status.
"""
from __future__ import annotations

import re
from collections import defaultdict
from datetime import date, datetime, timezone
from typing import Any, Callable, Iterable, Mapping

# Worst-status-wins precedence (lower index = stricter refusal).
RETRACTION_SEVERITY: dict[str, int] = {
    "retracted": 0,
    "expression-of-concern": 1,
    "unknown": 2,
    "unchecked": 2,
    "not-checked": 2,
    "corrected": 3,
    "new-version": 4,
    "updated": 5,
    "none-found": 6,
    "not-applicable-book": 7,
    "not-applicable-probe": 8,
}

CLEARED_RETRACTION = frozenset({"none-found", "not-applicable-book", "not-applicable-probe"})
PROMOTION_CLEARED_RETRACTION = frozenset({"none-found", "not-applicable-book"})
REFUSED_RETRACTION = frozenset({"retracted", "expression-of-concern"})
DEFAULT_RETRACTION_MAX_AGE_DAYS = 30

CROSSREF_UPDATE_STATUS: dict[str, str] = {
    "retraction": "retracted",
    "withdrawal": "retracted",
    "removal": "retracted",
    "correction": "corrected",
    "erratum": "corrected",
    "corrigendum": "corrected",
    "expression_of_concern": "expression-of-concern",
    "new_version": "new-version",
}

PUBMED_REVIEW_LINKS = frozenset({
    "RetractionIn",
    "RetractionOf",
    "ErratumIn",
    "ErratumFor",
    "ExpressionOfConcernIn",
    "ExpressionOfConcernFor",
    "UpdateIn",
    "UpdateOf",
    "CorrectedandRepublishedIn",
    "CorrectedandRepublishedFrom",
})

PUBMED_REVIEW_TYPES = frozenset({
    "Retracted Publication",
    "Retraction of Publication",
    "Published Erratum",
    "Expression of Concern",
    "Preprint",
    "Comment",
})

ALLOWED_OPEN_LICENSES = frozenset({
    "cc-by",
    "cc-by-3.0",
    "cc-by-4.0",
    "cc0",
    "cc0-1.0",
    "public-domain",
    "open-access-cc-by",
    "open-access-cc0",
    "pmc-oa-cc-by",
    "pmc-oa-cc0",
    "mit",
    "apache-2.0",
    "bsd-3-clause",
    "synthetic-fixture",
    "public-government-data",
})

RESTRICTED_LICENSE_MARKERS = frozenset({
    "restricted",
    "closed",
    "all-rights-reserved",
    "proprietary",
    "paywalled",
    "no-derivatives-restricted",
    "non-commercial-restricted",
})

_DOI_PREFIX_RE = re.compile(r"^(?:doi:\s*)?(?:https?://(?:dx\.)?doi\.org/)?", re.IGNORECASE)
_PMCID_RE = re.compile(r"^PMC\d+$", re.IGNORECASE)
_REGISTRATION_PATTERNS = (
    re.compile(r"\bNCT\d{6,}\b", re.IGNORECASE),
    re.compile(r"\bISRCTN\d{6,}\b", re.IGNORECASE),
    re.compile(r"\bChiCTR[A-Z0-9-]{6,}\b", re.IGNORECASE),
    re.compile(r"\bUMIN\d{6,}\b", re.IGNORECASE),
    re.compile(r"\bACTRN\d{10,}\b", re.IGNORECASE),
    re.compile(r"\bCRD\d{9,}\b", re.IGNORECASE),
    re.compile(r"\bEudraCT[\s-]?\d{4}-\d{6}-\d{2}\b", re.IGNORECASE),
    re.compile(r"\bDRKS\d{6,}\b", re.IGNORECASE),
    re.compile(r"\bjRCT[A-Z0-9-]{6,}\b", re.IGNORECASE),
    re.compile(r"\bCTRI/\d{4}/\d{2,3}/\d{5,}\b", re.IGNORECASE),
)


def normalize_doi(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = _DOI_PREFIX_RE.sub("", value.strip()).strip().lower()
    if not cleaned or not cleaned.startswith("10.") or "/" not in cleaned:
        return None
    return cleaned


def normalize_pmid(value: Any) -> str | None:
    if value is None or isinstance(value, bool):
        return None
    text = str(value).strip()
    if text.lower().startswith("pmid:"):
        text = text[5:].strip()
    if not text.isascii() or not text.isdigit() or not (0 < len(text) <= 9) or text.startswith("0"):
        return None
    return text


def normalize_pmcid(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text.lower().startswith("pmcid:"):
        text = text[6:].strip()
    elif text.lower().startswith("pmc:"):
        text = "PMC" + text[4:].strip()
    if not _PMCID_RE.fullmatch(text):
        return None
    return text.upper()


def normalize_registration_id(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if text.lower().startswith("trial:"):
        text = text[6:].strip()
    if not text:
        return None
    for pattern in _REGISTRATION_PATTERNS:
        match = pattern.fullmatch(text)
        if match:
            return re.sub(r"\s+", "-", match.group(0)).upper()
    # Preserve explicit NCT shorthand used in compact fixtures (e.g. NCT123).
    if re.fullmatch(r"NCT\d+", text, re.IGNORECASE):
        return text.upper()
    return None


def extract_registration_ids(value: Any) -> set[str]:
    found: set[str] = set()
    if isinstance(value, str):
        direct = normalize_registration_id(value)
        if direct:
            found.add(direct)
        for pattern in _REGISTRATION_PATTERNS:
            for match in pattern.findall(value):
                found.add(re.sub(r"\s+", "-", match).upper())
    elif isinstance(value, (list, tuple, set, frozenset)):
        for item in value:
            found.update(extract_registration_ids(item))
    return found


def normalize_research_family(value: Any) -> str:
    """Match decide.mjs:researchFamilyKey — trimmed, lowercase, DOI resolver stripped."""
    text = str(value).strip().lower()
    if text.startswith("doi:"):
        body = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", text[4:].strip(), flags=re.IGNORECASE)
        return f"doi:{body}"
    return text


def rank_crossref_updates(update_types: Iterable[str]) -> str:
    """Map Crossref update-to types to the highest-severity notice status."""
    ranked = [CROSSREF_UPDATE_STATUS.get(str(t).strip().lower(), "updated") for t in update_types if t]
    if not ranked:
        return "none-found"
    return rank_retraction_status(ranked)


def rank_retraction_status(statuses: Iterable[str | None]) -> str:
    """Worst-status-wins aggregator across multiple authorities (Crossref, PubMed, manual).

    Unknown or missing statuses fail closed as ``'unknown'`` unless a stricter
    refusal (``'retracted'`` or ``'expression-of-concern'``) is present.
    """
    normalized: list[str] = []
    for raw in statuses:
        if raw is None:
            normalized.append("unknown")
            continue
        key = str(raw).strip().lower()
        normalized.append(key if key in RETRACTION_SEVERITY else "unknown")
    if not normalized:
        return "unknown"
    return min(normalized, key=lambda status: RETRACTION_SEVERITY[status])


def _parse_iso_date(value: Any) -> date | None:
    if isinstance(value, datetime):
        return value.astimezone(timezone.utc).date() if value.tzinfo else value.date()
    if isinstance(value, date):
        return value
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        if len(text) == 10 and text[4] == "-" and text[7] == "-":
            return date.fromisoformat(text)
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        return dt.astimezone(timezone.utc).date() if dt.tzinfo else dt.date()
    except ValueError:
        return None


def check_retraction_clearance(
    retraction: Any,
    *,
    as_of: date | datetime | str | None = None,
    max_age_days: int | None = DEFAULT_RETRACTION_MAX_AGE_DAYS,
    synthetic: bool = False,
) -> dict[str, Any]:
    """Verify retraction status and optional check-date freshness. Fail closed."""
    if isinstance(retraction, str):
        status = retraction.strip().lower()
        checked_at = None
    elif isinstance(retraction, Mapping):
        raw_status = retraction.get("status")
        status = str(raw_status).strip().lower() if isinstance(raw_status, str) and raw_status.strip() else "unknown"
        checked_at = retraction.get("checkedAt")
    else:
        return {"cleared": False, "status": "unknown", "reason": "retraction_unchecked"}

    if status == "retracted":
        return {"cleared": False, "status": status, "reason": "retraction_retracted"}
    if status == "expression-of-concern":
        return {"cleared": False, "status": status, "reason": "retraction_expression_of_concern"}
    if status == "not-applicable-book":
        return {"cleared": True, "status": status, "reason": None}
    if status == "not-applicable-probe":
        if synthetic:
            return {"cleared": True, "status": status, "reason": None}
        return {"cleared": False, "status": status, "reason": "retraction_probe_on_non_synthetic"}
    if status != "none-found":
        reason = "retraction_not_cleared" if status in {"corrected", "new-version", "updated"} else "retraction_unchecked"
        return {"cleared": False, "status": status, "reason": reason}

    if as_of is not None:
        reference_date = _parse_iso_date(as_of)
        if reference_date is None:
            return {"cleared": False, "status": status, "reason": "retraction_reference_date_invalid"}
        checked_date = _parse_iso_date(checked_at)
        if checked_date is None:
            return {"cleared": False, "status": status, "reason": "retraction_checked_at_missing"}
        age_days = (reference_date - checked_date).days
        if age_days < 0:
            return {"cleared": False, "status": status, "reason": "retraction_checked_at_future", "ageDays": age_days}
        if max_age_days is not None and age_days > max_age_days:
            return {"cleared": False, "status": status, "reason": "retraction_check_stale", "ageDays": age_days}
        return {"cleared": True, "status": status, "reason": None, "ageDays": age_days}

    return {"cleared": True, "status": status, "reason": None}


def check_license(source: Mapping[str, Any] | None, *, synthetic: bool = False) -> dict[str, Any]:
    """Fail-closed license check for full-text/table reuse."""
    if not isinstance(source, Mapping):
        return {"cleared": False, "license": None, "reason": "license_unknown"}
    raw = source.get("license") or source.get("licenseStatus") or source.get("access")
    if raw is None:
        if synthetic:
            return {"cleared": True, "license": "synthetic-fixture", "reason": None}
        return {"cleared": False, "license": None, "reason": "license_unknown"}
    norm = re.sub(r"[\s_]+", "-", str(raw).strip().lower())
    if any(marker in norm for marker in RESTRICTED_LICENSE_MARKERS) or "nc" in norm.split("-") or "nd" in norm.split("-"):
        return {"cleared": False, "license": norm, "reason": "license_restricted"}
    if norm in ALLOWED_OPEN_LICENSES or norm.startswith("cc-by"):
        return {"cleared": True, "license": norm, "reason": None}
    return {"cleared": False, "license": norm, "reason": "license_unknown"}


def union_find_components(keys: Iterable[str], groups: Iterable[Iterable[str]]) -> list[list[str]]:
    """Deterministic, order-independent connected components via Union-Find.

    Returns components sorted lexicographically by their minimum element, with
    each component itself sorted lexicographically.
    """
    parent: dict[str, str] = {}
    for key in keys:
        parent.setdefault(key, key)

    def find(item: str) -> str:
        root = item
        while parent[root] != root:
            root = parent[root]
        while parent[item] != root:
            nxt = parent[item]
            parent[item] = root
            item = nxt
        return root

    def union(a: str, b: str) -> None:
        ra, rb = find(a), find(b)
        if ra == rb:
            return
        if ra < rb:
            parent[rb] = ra
        else:
            parent[ra] = rb

    for group in groups:
        members = [m for m in group if m in parent]
        if len(members) < 2:
            continue
        anchor = min(members)
        for member in members:
            union(anchor, member)

    buckets: dict[str, list[str]] = defaultdict(list)
    for key in sorted(parent):
        buckets[find(key)].append(key)
    return [sorted(members) for _, members in sorted(buckets.items(), key=lambda kv: kv[0])]


def study_identity_keys(record: Mapping[str, Any], *, include_input_hash: bool = False) -> set[str]:
    """Extract every canonical bibliographic and study-overlap key from a case or candidate."""
    keys: set[str] = set()
    source = record.get("source") if isinstance(record.get("source"), Mapping) else record

    for candidate in (source.get("doi"), record.get("doi"), source.get("publicationId")):
        doi = normalize_doi(candidate)
        if doi:
            keys.add(f"doi:{doi}")

    pub_id = source.get("publicationId")
    if isinstance(pub_id, str) and pub_id.strip():
        norm_pub = normalize_research_family(pub_id)
        if not norm_pub.startswith("doi:"):
            keys.add(f"pub:{norm_pub}")

    for candidate in (source.get("pmid"), record.get("pmid")):
        pmid = normalize_pmid(candidate)
        if pmid:
            keys.add(f"pmid:{pmid}")

    for candidate in (source.get("pmcid"), source.get("pmc"), record.get("pmcid"), record.get("pmc")):
        pmcid = normalize_pmcid(candidate)
        if pmcid:
            keys.add(f"pmcid:{pmcid}")

    for field in ("trials", "registrations", "trialIds"):
        for container in (source, record):
            if field in container:
                for reg in extract_registration_ids(container[field]):
                    keys.add(f"trial:{reg.lower()}")

    for field in ("overlapIds", "cohortIds", "studyClusters"):
        for container in (source, record):
            val = container.get(field)
            if isinstance(val, (list, tuple, set, frozenset)):
                for item in val:
                    if isinstance(item, str) and item.strip():
                        keys.add(f"overlap:{item.strip().lower()}")
    for field in ("sharedCohort", "studyCluster"):
        for container in (source, record):
            val = container.get(field)
            if isinstance(val, str) and val.strip():
                keys.add(f"overlap:{val.strip().lower()}")

    if include_input_hash:
        digest = record.get("inputSha256")
        if isinstance(digest, str) and digest.strip():
            keys.add(f"input:{digest.strip().lower()}")

    return keys


def cluster_study_families(
    records: Iterable[Mapping[str, Any]],
    *,
    id_field: str = "id",
    include_input_hash: bool = False,
) -> list[dict[str, Any]]:
    """Cluster records transitively across all shared study-identity keys."""
    items = list(records)
    by_id: dict[str, Mapping[str, Any]] = {}
    groups_by_key: dict[str, set[str]] = defaultdict(set)
    keys_by_record: dict[str, set[str]] = {}

    for idx, rec in enumerate(items):
        rec_id = str(rec.get(id_field) or f"record-{idx}")
        by_id[rec_id] = rec
        id_keys = study_identity_keys(rec, include_input_hash=include_input_hash)
        if isinstance(rec.get("researchFamily"), str) and rec["researchFamily"].strip():
            id_keys.add(f"family:{normalize_research_family(rec['researchFamily'])}")
        keys_by_record[rec_id] = id_keys
        for key in id_keys:
            groups_by_key[key].add(rec_id)

    components = union_find_components(by_id.keys(), groups_by_key.values())
    clusters = []
    for members in components:
        shared = sorted(
            key
            for key, linked_members in groups_by_key.items()
            if len(linked_members & set(members)) > 1
        )
        all_keys = sorted(set().union(*(keys_by_record[m] for m in members)))
        clusters.append({
            "clusterId": members[0],
            "members": members,
            "sharedKeys": shared,
            "identityKeys": all_keys,
        })
    return clusters


def validate_family_isolation(
    cases: Iterable[Mapping[str, Any]],
    *,
    input_digest_fn: Callable[[Mapping[str, Any]], str | None] | None = None,
) -> list[dict[str, Any]]:
    """Verify no two distinct ``researchFamily`` values share any transitive study link.

    Checks:
    1. Canonicalized alias collisions (e.g. ``doi:10.1/A`` vs ``doi:https://doi.org/10.1/a``).
    2. Shared DOI, PMID, PMCID, trial/protocol registration (NCT/ISRCTN/ChiCTR/CRD/...),
       cohort/overlap ID, or identical task input digest (when ``input_digest_fn`` is given).
    3. Transitive chains (A shares trial with B, B shares PMID with C => A, B, C must
       share one ``researchFamily``).

    Raises ``ValueError('isolation_research_family_crossing: ...')`` on any violation.
    """
    case_list = list(cases)
    alias_spellings: dict[str, set[str]] = defaultdict(set)
    groups_by_key: dict[str, set[str]] = defaultdict(set)
    case_ids: list[str] = []
    family_of: dict[str, str] = {}

    for idx, case in enumerate(case_list):
        cid = str(case.get("id") or f"case-{idx}")
        raw_family = case.get("researchFamily")
        if not isinstance(raw_family, str) or not raw_family.strip():
            raise ValueError(f"isolation_missing_research_family: {cid}")
        norm_family = normalize_research_family(raw_family)
        alias_spellings[norm_family].add(raw_family)
        case_ids.append(cid)
        family_of[cid] = norm_family

        for key in study_identity_keys(case, include_input_hash=True):
            groups_by_key[key].add(cid)

        if input_digest_fn is not None:
            digest = input_digest_fn(case)
            if isinstance(digest, str) and digest:
                groups_by_key[f"input:{digest}"].add(cid)

    for norm_family, spellings in sorted(alias_spellings.items()):
        if len(spellings) > 1:
            raise ValueError(
                f"isolation_research_family_crossing: alias spellings {sorted(spellings)} normalize to {norm_family}"
            )

    components = union_find_components(case_ids, groups_by_key.values())
    result = []
    for members in components:
        families = sorted({family_of[cid] for cid in members})
        shared = sorted(
            key
            for key, linked in groups_by_key.items()
            if len(linked & set(members)) > 1
        )
        if len(families) > 1:
            raise ValueError(
                f"isolation_research_family_crossing: families {families} linked via {shared} (cases {members})"
            )
        result.append({
            "clusterId": members[0],
            "researchFamily": families[0],
            "members": members,
            "sharedKeys": shared,
        })
    return result


def check_exposure_leakage(
    clusters: Iterable[Mapping[str, Any]],
    exposed_identities: Iterable[str],
) -> list[dict[str, Any]]:
    """Propagate exposure quarantine across every transitive study cluster."""
    normalized_exposed: set[str] = set()
    for raw in exposed_identities:
        if not isinstance(raw, str) or not raw.strip():
            continue
        text = raw.strip().lower()
        normalized_exposed.add(text)
        normalized_exposed.add(normalize_research_family(text))
        doi = normalize_doi(text)
        if doi:
            normalized_exposed.add(f"doi:{doi}")
        pmid = normalize_pmid(text)
        if pmid:
            normalized_exposed.add(f"pmid:{pmid}")
        pmcid = normalize_pmcid(text)
        if pmcid:
            normalized_exposed.add(f"pmcid:{pmcid}")
        reg = normalize_registration_id(text)
        if reg:
            normalized_exposed.add(f"trial:{reg.lower()}")

    quarantined = []
    for cluster in clusters:
        keys = {str(k).lower() for k in cluster.get("identityKeys", ())}
        for member in cluster.get("members", ()):
            keys.add(str(member).lower())
        hits = sorted(keys & normalized_exposed)
        if hits:
            quarantined.append({
                "clusterId": cluster.get("clusterId"),
                "members": list(cluster.get("members", ())),
                "exposedVia": hits,
            })
    return quarantined
