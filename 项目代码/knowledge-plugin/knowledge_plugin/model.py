"""The shared vocabulary and the reader interfaces of the knowledge-source plugin.

Everything another module needs to agree on lives here, once: the closed vocabularies of the HTTP
contract (``contract/knowledge-plugin-openapi.yaml`` v1.5.0, whose enums these tuples copy value
for value), the whitelists that decide which adapter facts and enrichment fields exist past the
adapter (contract rule 4), and the dataclasses that pass between the scheduler, the protected
fetch, the adapters (package P2) and the store.

Hidden knowledge worth keeping next to the types:

- ``SourceState.last_ok_at`` doubles as the incremental-window signal. Adapters that read a
  rolling window compute ``since`` from it (``urltemplate.window_since``: last success minus a
  one-day overlap, never further back than the source's look-back). The scheduler asks for the
  daily 7-day full rescan (plan 10.2.2 "每天一次 7 天全扫补漏") by handing the adapter a state whose
  ``last_ok_at`` is ``None`` — the same state a source has on first contact — so no adapter needs
  to know that rescans exist.
- ``RequestSpec.api`` is the robots switch: an open API (Crossref, E-utilities, openFDA, …) is read
  under its provider's published rules and never consults robots.txt — E-utilities' own
  robots.txt says ``Disallow: /`` (plan 6.1, review finding 13 #2).
- Adapters never put credentials or the contact address into a URL. The fetcher injects them per
  host (NCBI ``tool``/``email``/``api_key``, openFDA ``api_key``, Unpaywall ``email``) so that
  secrets stay in one module and every logged URL can be redacted in one place.
- ``NormalizedEntry.identity_hint`` is how registry and database sources get event-level identity
  (plan 10.3.3): ``reg:<id>:<event>:<YYYY-MM-DD>`` for trial registries, ``fda:<application>:
  <supplement>`` for Drugs@FDA, ``wx:<biz>:<mid>:<idx>`` for WeChat. A key that stopped at the
  registry number would fold "results posted" into the years-old "registered" item.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Protocol, runtime_checkable

CONTRACT_VERSION = "1.7.0"   # 1.1.0 (2026-09-22): EntryText.enrichment.affiliation_countries;
                             # 1.2.0 (2026-09-22): Health.last_ok_fetch_at, Health.rate_limited_1h;
                             # 1.3.0 (2026-10-05): Source.platform_produced (flywheel F09);
                             # 1.4.0 (2026-10-10): Health.host_budget (today's use against each host's daily cap);
                             # 1.5.0 (2026-10-22): social posts — Entry.channel/platform/author/media/quoted/metrics,
                             #   EntryText.body_text, GET /v1/media/{id}, Health.providers and Health.discovery,
                             #   the read methods socialdata / dajiala / social-crawl;
                             # 1.5.1 (2026-10-22): EntryText.fetched_from openalex / landing / publisher-feed /
                             #   europepmc-fulltext / elsevier, and body_text's section titles ("## Title");
                             # 1.6.0 (2026-10-24, ct-mix): POST /v1/leads (addresses the platform found, read under the
                             #   plugin's rules), the read method `lead` (a lead source, never polled), Health.leads
                             # 1.7.0 (2026-10-25, c2-leads): GET /v1/hot-lists (the public hot lists' snapshots, kept
                             #   72 hours), Health.hot_lists, Manifest.capabilities.hot_lists
PLUGIN_NAME = "evimed-knowledge-plugin"

# ---------------------------------------------------------------------------------------------
# Contract vocabularies (normative: equal to the enums of the contract YAML; a test compares them). The exits, the read
# methods and EntryText.fetched_from leave out ``relay``, which the contract still lists: the exit it named (a TLS forward
# proxy outside mainland China) was retired on 2026-11-29, so this build never sends it and its registry refuses it.
# ---------------------------------------------------------------------------------------------

LANES = ("evidence", "guideline", "regulatory", "safety", "pipeline", "public-health", "research", "ai", "mixed")
SOURCE_TYPES = ("journal", "regulator", "evidence-body", "preprint", "company", "media")
EGRESSES = ("direct", "browser", "bridge", "api")
ACCESSES = (
    "crossref-issn", "eutils-query", "europepmc", "json-api", "rss", "atom", "html-list",
    "browser-list", "wechat-bridge", "evimed-api", "socialdata", "dajiala", "social-crawl", "lead",
)
LAUNCH_TIERS = ("P0", "P1", "P2")
HEALTH_STATES = ("new", "healthy", "degraded", "unreadable", "drifted", "disabled")
DATE_PRECISIONS = ("instant", "day", "inferred")
DEFECTS = (
    "no-date", "future-date", "truncated-summary", "short-summary", "no-summary", "encoding",
    "link-derived", "oversize-truncated",
)
# Entry.text_status as delivered. The table also stores 'unavailable' (enrichment gave up); the
# contract's Entry enum has no such value, so it is delivered as 'none' ("no text now").
ENTRY_TEXT_STATUSES = ("none", "pending", "available")
TEXT_STATUSES = ("available", "pending", "unavailable")          # EntryText.status
TEXT_KINDS = ("abstract", "excerpt", "full", "none")
FETCHED_FROM = ("pubmed", "europepmc", "crossref", "page", "browser", "evimed-api", "wechat", "x", "social",
                "openalex", "landing", "publisher-feed", "europepmc-fulltext", "elsevier")
# Contract 1.5.0: what kind of publication an entry is (decided by the registry and the adapter, never by a model), the
# platform a social post was made on, who wrote it, and the kinds of stored media.
CHANNELS = ("journal", "preprint", "news", "regulator", "registry", "guideline", "blog", "x", "wechat", "social")
PLATFORMS = ("x", "wechat", "xiaohongshu", "douyin", "zhihu", "weibo", "bilibili", "channels", "web")
AUTHOR_ROLES = ("organisation", "person")
MEDIA_KINDS = ("image", "video-poster")
OPEN_ACCESS = ("gold", "green", "bronze", "closed", "unknown")
TRIAL_EVENTS = ("registered", "results-posted", "terminated", "suspended", "updated")
ERROR_CODES = (
    "unauthorized", "not_found", "invalid_cursor", "invalid_params", "capability_unavailable",
    "upstream_unavailable", "rate_limited", "internal",
)

# The fetches.outcome vocabulary (plugin schema CHECK constraint). What each one means:
#   ok            200 with a body the adapter parsed (zero entries is 'empty', recorded by the scheduler)
#   not-modified  304, or a 200 whose body hash equals the last one (not parsed again)
#   empty         a body the adapter parsed to zero entries: a quiet day, a successful read
#   empty-body    a 204, or a 200 with nothing in it (zero bytes, or whitespace only): a broken edge, the source's failure.
#                 It was also called 'empty' until 2026-10-10 (review D-07), so the scheduler failed the source for a poll
#                 that the success list, the reliability count and the health stats took for a read.
#   challenge     a bot wall: Cloudflare / Ruishu 412-202 script page / WAF marker / empty shell page
#   blocked       refused before or by the server: 401/403/451, a private address, an egress this
#                 build does not have, a host outside the source's allowed_hosts
#   timeout       no complete answer within the host's timeout
#   http-error    any other failure: 4xx/5xx, 429 (which also pauses the host), connect/DNS errors
#   parse-error   the adapter could not read a 200 body
#   robots-denied robots.txt disallows the page (API requests never ask)
#   host-budget   the plugin's own budget refused to send: daily cap spent or the host is paused
#   too-large     the body passed the 16 MiB cap and the transfer was aborted
FETCH_OUTCOMES = (
    "ok", "not-modified", "empty", "empty-body", "challenge", "blocked", "timeout", "http-error", "parse-error",
    "robots-denied", "host-budget", "too-large",
)
# Outcomes that say nothing about the source itself: the plugin chose not to send the request.
NEUTRAL_OUTCOMES = frozenset({"host-budget"})
# The polls that read the source: health, the reliability count and /v1/health's stats take their successes from here.
# 'empty' is a page that parsed to no entries; 'empty-body' (a 204, a body with nothing in it) is not in it.
SUCCESS_OUTCOMES = frozenset({"ok", "not-modified", "empty"})

# Batch 1 (plan 14.6): the read methods and exits the first release implemented.
BATCH1_ACCESSES = frozenset({"crossref-issn", "eutils-query", "europepmc", "json-api", "rss", "atom", "html-list"})
BATCH1_EGRESSES = frozenset({"direct", "api"})
# What this build implements (batch 2 adds the headless browser and the team's EviMed API scans). An enabled source
# outside these sets fails the registry load test; a source an operator enables anyway is refused by name
# (egress_unavailable / adapter_unavailable), never guessed.
IMPLEMENTED_ACCESSES = BATCH1_ACCESSES | {"browser-list", "evimed-api", "socialdata", "dajiala", "social-crawl", "lead"}
# The social read methods (contract 1.5.0) are not polled by the scheduler's per-source loop: a paid search packs two dozen
# X accounts into one request, a WeChat account is read twice a day in priority order, and the six-platform monitor spreads
# its requests over the day. ``knowledge_plugin.social`` runs them, writes their entries through the same store and their
# polls into the same fetch log, so health, the stream and retention treat them like any other source.
SOCIAL_ACCESSES = frozenset({"socialdata", "dajiala", "social-crawl"})
# Contract 1.6.0 (ct-mix 2026-10-24): a lead source (``leads.py``) holds the pages the platform's lead triggers handed over;
# its entries are written by the leads loop, so the per-source loop never claims it either.
UNPOLLED_ACCESSES = SOCIAL_ACCESSES | {"lead"}
IMPLEMENTED_EGRESSES = BATCH1_EGRESSES | {"browser"}
# Refusals that are about this deployment, not about the source: the scheduler reschedules them
# without counting a failure (a missing exit or key must not turn 60 sources "unreadable").
NEUTRAL_DETAILS = {
    "adapter_unavailable": 3600,
    "egress_unavailable": 3600,
    "browser_unreachable": 600,
    "evimed_api_key_unconfigured": 3600,
    "evimed_unauthorized": 3600,   # the EviMed API refused the key: HTTP 200 {"code": 401} (P2, measured)
}

# Contract rule 4: Entry.facts keys and their JSON types. Anything else never leaves the adapter.
FACT_TYPES: dict[str, type] = {
    "crossref_type": str,
    "update_to": list,            # [{type, doi, date}] — each item filtered to those three string keys
    "author_count": int,
    "journal": str,
    "issn": str,
    "trial_phase": str,
    "trial_status": str,
    "trial_event": str,           # one of TRIAL_EVENTS
    "sponsor": str,
    "recall_class": str,
    "fda_application": str,
    "fda_supplement": str,
    "wx_biz": str,
    "wx_author": str,
    "wx_original": bool,
    "is_correction_notice": bool,
    "is_masthead": bool,
}
UPDATE_TO_KEYS = ("type", "doi", "date")

# Crossref ``update-to`` types by what the record that carries them is. The first four kinds make it a
# NOTICE about another work (``is_correction_notice``): a correction, a retraction, an expression of
# concern, a withdrawal — four states of their own, which the platform tells apart by this same type. Any
# other relation (``new_version``, ``new_edition``, ``addendum``, ``clarification``, a type not met yet) is
# an update of a work and says nothing against it: that record is an item like any other and was flagged a
# correction notice for carrying one, which dropped ordinary new versions from the feed.
NOTICE_UPDATE_KINDS: dict[str, str] = {
    "correction": "correction", "corrigendum": "correction", "erratum": "correction",
    "retraction": "retraction", "partial_retraction": "retraction",
    "expression_of_concern": "expression-of-concern",
    "withdrawal": "withdrawal", "removal": "withdrawal",
}


def update_to_notice_kind(update_type: object) -> str | None:
    """The notice kind one ``update_to`` relation's type names, or ``None`` for an update that is no notice."""
    return NOTICE_UPDATE_KINDS.get(str(update_type or "").strip().lower().replace("-", "_").replace(" ", "_"))

# EntryText.enrichment keys and their JSON types (the contract leaves the object open for additive
# growth, but rule 4 applies to it as much as to facts, so the plugin whitelists it too).
ENRICHMENT_TYPES: dict[str, type] = {
    "publication_types": list,
    "mesh": list,
    "journal": str,
    "authors_short": str,
    "open_access": str,           # one of OPEN_ACCESS
    "oa_pdf_url": str,            # absolute http(s) URI
    "impact_factor": float,
    "core_journal_tags": list,
    "preprint_of_doi": str,
    "published_version_doi": str,
    "trial_facts": dict,          # {phase: str, status: str, enrollment: int, sponsor: str}
    "drug_label_excerpt": str,
    "affiliation_countries": list,  # ISO 3166-1 alpha-2, upper case, de-duplicated (contract 1.1.0)
}
TRIAL_FACT_TYPES: dict[str, type] = {"phase": str, "status": str, "enrollment": int, "sponsor": str}

# Bounds the contract states or implies.
TITLE_MAX = 1000
SUMMARY_MAX = 20_000
URL_MAX = 2048
EXTERNAL_KEY_MAX = 512
BODY_EXCERPT_MAX = 20_000
BODY_TEXT_MAX = 40_000           # EntryText.body_text (contract 1.5.0): the full text, paragraphs separated by blank lines
MEDIA_MAX = 8                    # Entry.media items
QUOTED_MEDIA_MAX = 4             # Entry.quoted.media items
QUOTED_TEXT_MAX = 10_000
AUTHOR_NAME_MAX = 200
AUTHOR_HANDLE_MAX = 100
MEDIA_ALT_MAX = 1000
SOURCE_ID_MAX = 120
SHORT_SUMMARY_MIN = 80
ENTRIES_PAGE_MAX = 500
SOURCES_PAGE_MAX = 1000


# ---------------------------------------------------------------------------------------------
# The reader interface (SPEC A.1, normative)
# ---------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class SourceConfig:
    """One runtime-registry row (``registry/sources.json``), as the scheduler hands it to an adapter.

    ``config`` is the adapter's own configuration: ``url`` (a template with ``{since}``,
    ``{until}``, ``{today}``, ``{cursor}``, ``{issn}`` … placeholders — never a literal date),
    ``params``, ``selectors`` ``{item, title, link, date, summary}``, ``date_field``,
    ``id_field``, ``allowed_hosts``, ``page_size``, ``max_pages``, ``date_format``,
    ``link_template``, ``family`` (json-api), ``lookback_days``/``overlap_days`` (windows).
    """

    id: str
    name: str
    homepage: str | None
    lane: str
    source_type: str
    access: str
    egress: str
    authority: int
    safety_feed: bool
    owner_entity: str
    launch_tier: str
    language: str | None
    region: str | None
    poll_floor_s: int
    poll_ceiling_s: int
    config: dict
    #: The content is produced by the platform that consumes this plugin (contract 1.3.0): EviMed's own evidence
    #: cards, read from a public feed like any other publisher's. A label the platform shows and a reason it never
    #: counts the source as independent corroboration; the plugin treats the source like every other one.
    platform_produced: bool = False
    province: str | None = None


@dataclass
class SourceState:
    """What the scheduler knows about a source when it plans a poll.

    ``last_ok_at`` is ``None`` on first contact and whenever the scheduler wants the full look-back
    window (the daily rescan of incremental queries); see the module docstring. ``cursor`` is
    adapter-private and survives between polls (the value of ``ParseOutput.cursor`` of the last
    successful poll).
    """

    etag: str | None
    last_modified: str | None
    last_content_sha256: str | None
    last_ok_at: datetime | None
    first_contact_at: datetime | None
    cursor: dict


@dataclass(frozen=True)
class RequestSpec:
    """One HTTP request an adapter wants made.

    ``conditional`` lets the scheduler attach the source's stored ``If-None-Match`` /
    ``If-Modified-Since`` validators (only to the first request of a poll, and only when its URL is
    the one the validators came from). ``api`` marks an open API: robots.txt is not consulted.
    """

    url: str
    method: str = "GET"
    headers: dict = field(default_factory=dict)
    body: bytes | None = None
    conditional: bool = True
    api: bool = False
    # Discovery may follow only the publisher origin already admitted; ordinary readers retain their existing redirect policy.
    same_origin_redirects: bool = False
    # c3-primary 2026-10-25: "high" is a request for an entry the platform waits on most (a top journal's research paper): it may
    # spend the share of a host's daily cap that ``HostRule.reserved`` keeps back from every other request.
    priority: str = "normal"


@dataclass(frozen=True)
class FetchResult:
    """A completed HTTP exchange. ``headers`` keys are lower-case; ``body`` is at most 16 MiB."""

    request: RequestSpec
    final_url: str
    status: int
    headers: dict
    body: bytes
    fetched_at: datetime
    not_modified: bool = False


@dataclass
class NormalizedEntry:
    """What an adapter emits; ``normalize.py`` finishes it (identity, defects, whitelist, hash).

    ``date_precision``: ``instant`` (a timestamp with a time of day), ``day`` (a calendar date the
    source gave without a time) or ``inferred`` (set by normalisation, never by an adapter).
    ``facts`` may only carry ``FACT_TYPES`` keys; others are dropped and counted.
    ``identity_hint``: the event-level key for registries and databases (see module docstring).
    """

    external_key: str
    url: str
    title: str
    summary: str | None = None
    published_at: datetime | None = None
    date_precision: str = "instant"
    language: str = "und"
    doi: str | None = None
    pmid: str | None = None
    registry_ids: list[str] = field(default_factory=list)
    lane_hint: str | None = None
    facts: dict = field(default_factory=dict)
    defects: list[str] = field(default_factory=list)
    identity_hint: str | None = None
    # Contract 1.5.0, set by the social adapters (and ``channel`` by normalisation for every other source). ``author``
    # ``{name, handle?, url?, role?}``; ``media`` items ``{id, kind, width?, height?, alt?, original_url}`` whose bytes the
    # media store already holds; ``quoted`` ``{author: {name, handle?}, text, url, lang?, media?}``; ``metrics``
    # ``{likes?, reposts?, replies?, views?, observed_at}``; ``body_text`` the full post or article, served by ``/text``.
    channel: str | None = None
    platform: str | None = None
    author: dict | None = None
    media: list = field(default_factory=list)
    quoted: dict | None = None
    metrics: dict | None = None
    body_text: str | None = None
    body_from: str | None = None     # EntryText.fetched_from of ``body_text`` (``x``, ``wechat``, ``social``)
    body_kind: str = "full"          # ``full``: served as body_text (and its head as body_excerpt); ``excerpt``: a part only
    # Internal, never serialized: images explicitly carried by this same feed/API record. The media worker validates
    # and caches their bytes before they can become contract ``media`` items.
    media_candidates: list[dict] = field(default_factory=list)


@dataclass
class ParseOutput:
    """An adapter's reading of one response.

    ``next`` asks for another request within the same poll (pagination; the scheduler stops at the
    source's ``max_pages``). ``cursor`` replaces the stored adapter cursor when the poll succeeds
    (``None`` keeps the old one). ``notes`` are short machine-readable remarks (logged, counted).
    """

    entries: list[NormalizedEntry]
    next: RequestSpec | None = None
    cursor: dict | None = None
    notes: list[str] = field(default_factory=list)


@dataclass
class EntryTextResult:
    """What ``knowledge_plugin.enrich.enrich`` returns for one entry (package P2 implements it).

    ``status``: ``available`` (something to show: an abstract, an excerpt or enrichment facts),
    ``pending`` (try again later: PubMed has not indexed it yet, a page was temporarily
    unreadable) or ``unavailable`` (nothing will come). ``retry_after_s`` lets a pending result
    suggest its own retry delay; the text worker bounds it (12 h cadence, 14-day horizon).
    ``enrichment`` may only carry ``ENRICHMENT_TYPES`` keys.
    """

    status: str
    text_kind: str = "none"
    abstract: str | None = None
    body_excerpt: str | None = None
    fetched_from: str | None = None
    fetched_at: datetime | None = None
    enrichment: dict = field(default_factory=dict)
    retry_after_s: int | None = None
    notes: list[str] = field(default_factory=list)
    body_text: str | None = None     # contract 1.5.0: the readable full text, at most BODY_TEXT_MAX characters
    media: list[dict] = field(default_factory=list)  # Internal enrichment output; stored on Entry, never EntryText's wire.


class FetchError(Exception):
    """A request that did not produce a usable response, classified into ``FETCH_OUTCOMES``.

    ``detail`` is a short snake_case reason (``private_address``, ``egress_unavailable``,
    ``http_404``, ``cloudflare`` …) and never contains a URL query, a key or the contact address.
    ``retry_after_s`` is set when the upstream said when to come back (429/503 ``Retry-After``).
    """

    def __init__(self, outcome: str, detail: str, *, status: int | None = None,
                 retry_after_s: float | None = None, final_url: str | None = None,
                 bytes_read: int = 0) -> None:
        if outcome not in FETCH_OUTCOMES:
            raise ValueError(f"unknown fetch outcome: {outcome}")
        super().__init__(f"{outcome}: {detail}")
        self.outcome = outcome
        self.detail = detail[:200]
        self.status = status
        self.retry_after_s = retry_after_s
        self.final_url = final_url
        self.bytes_read = bytes_read


@runtime_checkable
class Fetcher(Protocol):
    """The protected fetch (``knowledge_plugin.fetch.ProtectedFetcher``).

    Honours per-host budgets, robots.txt for non-API page requests, DNS pinning and the address
    policy; raises ``FetchError``. ``source_id`` is used for accounting and the source's
    ``allowed_hosts``; enrichment requests pass the entry's source id.
    """

    async def fetch(self, spec: RequestSpec, *, source_id: str | None = None, egress: str = "direct") -> FetchResult: ...


class Enricher(Protocol):
    """``knowledge_plugin.enrich`` exposes ``async def enrich(entry_row, fetcher, settings)``.

    ``entry_row`` is the stored entry joined with its source: keys ``entry_id``, ``revision``,
    ``source_id``, ``external_key``, ``identity_key``, ``url``, ``canonical_url``, ``doi``,
    ``pmid``, ``registry_ids``, ``title``, ``summary``, ``lang``, ``published_at``, ``facts``,
    ``first_seen_at``, and the source's ``source_access``, ``source_egress``, ``source_type``,
    ``source_config``, plus ``attempts`` (how many enrichment attempts came before this one).
    """

    async def __call__(self, entry_row: dict[str, Any], fetcher: Fetcher, settings: Any) -> EntryTextResult: ...
