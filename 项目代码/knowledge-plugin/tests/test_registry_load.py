"""The registry load test (plan 10.2.9, last bullet): every row loads into the ``sources``
definition; a missing field, a value outside the vocabulary or a literal date in a URL fails."""

from __future__ import annotations

import copy
from datetime import datetime, timedelta
import json
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from knowledge_plugin import model
from knowledge_plugin.registry import FEED_URL_UNSET, RegistryError, load_registry, parse_registry, resolve_env_url, row_sha256, sync_registry, validate_row

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "registry" / "sources.json"
CONTRACT = ROOT / "contract" / "knowledge-plugin-openapi.yaml"
DOCS_CONTRACT = ROOT.parent.parent / "docs/superpowers/specs/2026-09-21-medical-frontier-feed-assets/contract/knowledge-plugin-openapi.yaml"


@pytest.fixture(scope="module")
def document():
    return json.loads(REGISTRY.read_text(encoding="utf-8"))


def test_the_committed_registry_is_a_fresh_deterministic_build():
    done = subprocess.run([sys.executable, str(ROOT / "tools" / "build_registry.py"), "--check"], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


def test_every_row_validates(document):
    rows = load_registry(REGISTRY, {})
    # 722 before 2026-10-10; the single arXiv discovery query is replaced by the 28 ai-discovery rows (tests/adapters/test_ai_discovery.py)
    # ct-src 2026-10-24: six NMPA lists (755); c5-sources 2026-10-26: 71 rows in, 36kr-medical out (825)
    # Province expansion 2026-11-12: 161 additional official regulator sections.
    assert len(rows) == len(document["sources"]) == 1014
    assert sum(r.enabled for r in rows) >= 256


def test_aihot_enable_has_a_dated_protected_fetch_acceptance(document):
    record = json.loads((ROOT / "registry/research/source-expansion-2026-11-13.json").read_text())
    assert {row["id"] for row in record["rows"]} == {"aihot-news"}
    accepted = record["rows"][0]
    source = next(row for row in document["sources"] if row["id"] == accepted["id"])
    assert source["enabled"] and accepted["decision"] == "enabled"
    assert accepted["url"] == source["config"]["url"] and accepted["status"] == 200
    assert accepted["protectedFetchSucceeded"] is True
    assert accepted["entries"] >= 5 and accepted["dated"] >= 0.9 * accepted["entries"]
    checked = datetime.fromisoformat(accepted["checkedAt"])
    newest = datetime.fromisoformat(accepted["newest"])
    assert checked.date().isoformat() == record["at"]
    assert timedelta(0) <= checked - newest <= timedelta(days=30)
    assert len(accepted["bodySha256"]) == 64 and set(accepted["bodySha256"]) <= set("0123456789abcdef")


def test_the_plan_decisions_hold(document):
    sources = document["sources"]
    ids = {s["id"] for s in sources}
    # the three enrichment endpoints are settings, not sources; egress none / paid / login are not loaded
    assert not ids & {"pubmed-eutils-esummary", "europepmc-doi-abstract-enrich", "unpaywall-oa-status"}
    assert all(s["egress"] != "none" for s in sources)
    assert {s["lane"] for s in sources} <= set(model.LANES) and "news" not in {s["lane"] for s in sources}
    overrides = json.loads((ROOT / "registry/overrides.json").read_text(encoding="utf-8"))
    # read on production on the evening of 2026-09-22 after its first polls failed: MIT News's AI feed through the browser
    verified_on_production = {"mit-news-ai"}
    # read from Beijing on 2026-11-29, each through the exit its override names, after the overseas relay exit was retired
    reprobed = {sid for sid, row in overrides.items() if isinstance(row, dict) and "_why_exit_20261129" in row}
    verified_on_production |= reprobed
    verified_on_production |= {row["id"] for row in json.loads((ROOT / "registry/research/source-expansion-2026-09-29.json").read_text())["rows"] if row.get("enabledAfterProbe") or (row["group"] == "p1" and row["outcome"] == "ok")}
    verified_on_production |= {row["id"] for row in json.loads((ROOT / "registry/research/source-expansion-2026-09-30.json").read_text())["rows"] if row["decision"] == "enabled"}
    verified_on_production |= {row["id"] for row in json.loads((ROOT / "registry/research/source-expansion-2026-10-26.json").read_text())["rows"] if row["decision"] == "enabled"}
    # A dedicated deployment-host acceptance keeps its exact vantage and date;
    # it does not claim that the source or this code was deployed in production.
    accepted_deployment_reads = {row["id"] for row in json.loads((ROOT / "registry/research/source-expansion-2026-11-13.json").read_text())["rows"] if row["decision"] == "enabled"}
    assert "google-health-blog" in verified_on_production
    for s in sources:
        if s["enabled"]:
            assert s["egress"] in model.IMPLEMENTED_EGRESSES and s["access"] in model.IMPLEMENTED_ACCESSES
            # batch 2: P0; lists and EviMed scans of P1; what a production probe read
            assert (s["launch_tier"] == "P0" or s["id"] in verified_on_production or s["id"] in accepted_deployment_reads
                    or (s["launch_tier"] == "P1" and s["access"] in ("html-list", "browser-list", "evimed-api")))
        else:
            assert s["disabled_reason"]
    by_id = {s["id"]: s for s in sources}
    assert by_id["openfda-drug-enforcement-api"]["safety_feed"] is True
    assert by_id["j-0028-4793"]["authority"] == 5
    assert by_id["eyjlr"]["access"] == "wechat-bridge"
    assert "{since" in by_id["openfda-drugsfda-api"]["config"]["url"]
    # the controller's batch-2 decisions (2026-09-22)
    for sid in ("pubmed-rss-created-headlessly", "the-decoder", "aga-clinical-guidance", "health-affairs-journal"):
        assert by_id[sid]["enabled"] is False and by_id[sid]["disabled_reason"] == "robots_disallow"
    # production, first evening: sources that answer a browser and refuse the crawler's HTTP client —
    # ClinicalTrials.gov's API (a Google load balancer's bot rule), Endpoints (refused through Tokyo
    # too), Fastly's client challenge on CIDRAP and MIT News, PubMed's trending page
    browser_read = ("ctgov-phase3-new-registrations", "ctgov-results-first-posted", "ctgov-china-interventional",
                    "ctgov-tcm-interventions", "ctgov-stopped-phase3", "endpoints-news", "endpoints-news-ai",
                    "cidrap-news", "mit-news-ai", "pubmed-trending-page")
    for sid in browser_read:
        assert by_id[sid]["egress"] == "browser" and by_id[sid]["enabled"], sid
    # 2026-11-29: the relay exit is gone. The Beijing re-probe read 20 of its sources directly and Google's health blog through
    # the browser; the rest are off with the reason, and no row names the exit.
    assert len(reprobed) == 21 and all(by_id[sid]["enabled"] for sid in reprobed)
    assert {sid for sid in reprobed if by_id[sid]["egress"] != "direct"} == {"google-health-blog"}
    assert by_id["google-health-blog"]["egress"] == "browser"
    for sid in ("google-deepmind-blog", "google-keyword-ai", "bbc-health", "ai-discovery-hf-blog"):
        assert (by_id[sid]["enabled"], by_id[sid]["disabled_reason"]) == (False, "probe_beijing_unreachable"), sid
    for sid in ("nice-news", "cms-newsroom", "medcity-news"):
        assert (by_id[sid]["enabled"], by_id[sid]["disabled_reason"]) == (False, "probe_beijing_refused"), sid
    assert all(s["egress"] != "relay" and s["disabled_reason"] != "relay_not_accepted" for s in sources)
    # 2026-09-28: walls no exit of this build passes, each with its measurement in research/probe-2026-09-28.jsonl
    research = {json.loads(line)["id"]: json.loads(line) for line in (ROOT / "registry/research/probe-2026-09-28.jsonl")
                .read_text(encoding="utf-8").splitlines() if line.strip()}
    for sid, reason in (("fierce-biotech", "challenge_cloudflare"), ("fierce-pharma", "challenge_cloudflare"),
                        ("cde-breakthrough-therapy", "waf_refuses_crawler_identity")):
        assert by_id[sid]["enabled"] is False and by_id[sid]["disabled_reason"] == "owner_excluded", sid
        assert research[sid]["verdict"] == "blocked", sid
    assert not by_id["fierce-healthcare"]["enabled"] and by_id["fierce-healthcare"]["disabled_reason"] == "owner_excluded"
    star = by_id["star-guideline-rating-cn"]
    assert star["poll_floor_s"] == 86400 and star["config"]["max_pages"] == 3           # a daily poll reads 3 pages
    assert star["config"]["full_walk_every_s"] == 604800 and star["config"]["full_walk_max_pages"] == 160
    assert by_id["evimed-chictr"]["access"] == by_id["evimed-guides"]["access"] == "evimed-api"
    assert len(by_id["evimed-chictr"]["config"]["terms"]) == 20 and len(by_id["evimed-guides"]["config"]["publisher_groups"]) == 30
    assert by_id["nmpa-label-revision-announcements"]["poll_floor_s"] == 1800 and by_id["cde-guidance-principles"]["poll_floor_s"] == 7200
    # round 3: the general NMPA 药品公告通告 column is mixed, so it is not a safety feed (the edit's
    # safety-notice type makes an item an alert); label revisions stay one; 21 pure safety feeds
    other = by_id["nmpa-other-drug-announcements"]
    assert other["safety_feed"] is False and other["enabled"] and other["poll_floor_s"] == 1800
    assert other["lane"] == "mixed"               # a safety lane would pin its 参比制剂目录 notices to 药物安全
    assert by_id["nmpa-label-revision-announcements"]["safety_feed"] is True
    # production, first hour: FDA's recall feed mixes foods and cosmetics with drugs and devices,
    # so it is mixed too; 20 pure safety feeds remain
    recalls = by_id["fda-recalls-safety-alerts"]
    assert recalls["safety_feed"] is False and recalls["lane"] == "mixed"
    # ct-src 2026-10-24: NMPA's device recall list is one more (every row of it is a recall notice)
    assert by_id["nmpa-device-recalls"]["safety_feed"] is True and by_id["nmpa-device-recalls"]["lane"] == "safety"
    # c5-sources 2026-10-26: two more official safety lists — SÚKL's recalls and suspensions and URPL's DHPC communications. ANSM's list
    # (all 20 rows on the day it was read were devices) and PEI's (general Meldungen beside the Rote-Hand-Briefe) are lane safety but
    # not safety feeds: every item of a safety feed is an alert, pinned in 精选 and pushed, and the edit types these notices itself
    for sid in ("cz-sukl-stahovani-pozastaveni", "pl-urpl-komunikaty-produkty-lecznicze"):
        assert by_id[sid]["safety_feed"] is True and by_id[sid]["lane"] == "safety", sid
    for sid in ("de-pei-sicherheitsinformationen", "fr-ansm-informations-securite"):
        assert by_id[sid]["safety_feed"] is False and by_id[sid]["lane"] == "safety", sid
    assert sum(1 for s in sources if s["safety_feed"]) == 23
    assert by_id["evimed-chictr"]["config"]["url"].endswith("/ai-api/review/api/clinical-trial")   # v1: sponsor present
    for sid in ("natcm-notices", "most-tztg", "nmpa-gd-mirror", "csco-news", "gd-pharm-society-notifications", "cntcm-news",
                "nhsa-policy-regulations", "cdr-adr-notices", "zhongguokexuebao", "chinacdc-notifiable-disease", "china-cdc-news"):
        assert by_id[sid]["enabled"] and by_id[sid]["launch_tier"] == "P1" and by_id[sid]["access"] == "html-list"


FEED = "https://www.evimed.test/evidence/feed.json"


def test_the_platforms_own_feed_is_one_ordinary_source_that_waits_for_its_address(document):
    by_id = {s["id"]: s for s in document["sources"]}
    row = by_id["evimed-evidence"]
    # In the file it names the variable and is marked the platform's own; every other row says nothing of either.
    assert row["platform_produced"] is True and row["config"]["url_env"] == "EVIMED_EVIDENCE_FEED_URL" and "url" not in row["config"]
    assert row["access"] == "json-api" and row["config"]["family"] == "evimed-evidence"
    assert [s["id"] for s in document["sources"] if "platform_produced" in s] == ["evimed-evidence"], "no row carries the label but its own"
    assert row["authority"] == 3, "no boost: the middle of the scale, like a source nobody vouched for"
    assert validate_row(row) == []

    def loaded(environ):
        (found,) = [r for r in load_registry(REGISTRY, environ) if r.source.id == "evimed-evidence"]
        return found

    # No address: loaded, disabled by name, nothing to poll.
    for environ in ({}, {"EVIMED_EVIDENCE_FEED_URL": ""}, {"EVIMED_EVIDENCE_FEED_URL": "  "}, {"EVIMED_EVIDENCE_FEED_URL": "not a url"},
                    {"EVIMED_EVIDENCE_FEED_URL": "ftp://www.evimed.test/feed.json"}):
        waiting = loaded(environ)
        assert waiting.enabled is False and waiting.disabled_reason == FEED_URL_UNSET, environ
        assert waiting.source.platform_produced is True, "the label is the source's, address or none"
    # An address: enabled, polled at that URL, and only that host.
    reading = loaded({"EVIMED_EVIDENCE_FEED_URL": FEED})
    assert reading.enabled is True and reading.disabled_reason is None
    assert reading.source.config["url"] == FEED and reading.source.config["allowed_hosts"] == ["www.evimed.test"]
    assert reading.source.platform_produced is True
    # A moved address is a changed source: its hash moves, so its cursor starts again.
    moved = loaded({"EVIMED_EVIDENCE_FEED_URL": "https://other.evimed.test/evidence/feed.json"})
    assert moved.sha256 != reading.sha256
    assert loaded({"EVIMED_EVIDENCE_FEED_URL": FEED}).sha256 == reading.sha256
    # A row with no url_env is untouched, so no other source's hash moved.
    plain = good_row(document)
    assert resolve_env_url(plain, {}) is plain
    assert row_sha256(plain) == [r for r in load_registry(REGISTRY, {}) if r.source.id == plain["id"]][0].sha256


def test_the_platform_label_and_the_address_variable_are_validated(document):
    row = copy.deepcopy(next(s for s in document["sources"] if s["id"] == "evimed-evidence"))
    assert validate_row({**row, "platform_produced": "yes"}) and any("wrong type" in p for p in validate_row({**row, "platform_produced": "yes"}))
    bad_name = copy.deepcopy(row)
    bad_name["config"]["url_env"] = "lower case"
    assert any("environment variable" in p for p in validate_row(bad_name))
    unnamed = copy.deepcopy(row)
    del unnamed["config"]["url_env"]
    assert any("enabled without config.url" in p for p in validate_row(unnamed))


@pytest.mark.db
async def test_the_platform_label_and_the_wait_for_an_address_reach_the_table(pool):
    from datetime import datetime, timezone
    now = datetime(2026, 10, 5, tzinfo=timezone.utc)
    async with pool.connection() as conn:
        rows = [r for r in load_registry(REGISTRY, {}) if r.source.id in ("evimed-evidence", "fda-press-announcements")]
        await sync_registry(conn, rows, now)
        stored = {r["id"]: r for r in await (await conn.execute(
            "SELECT id, platform_produced, enabled, disabled_reason, health FROM evimed_knowledge.sources")).fetchall()}
        assert stored["evimed-evidence"] == {"id": "evimed-evidence", "platform_produced": True, "enabled": False,
                                              "disabled_reason": FEED_URL_UNSET, "health": "disabled"}
        assert stored["fda-press-announcements"]["platform_produced"] is False
        # The address arrives (a restart with the variable set): the source is on and its cursor is its own to start.
        rows = [r for r in load_registry(REGISTRY, {"EVIMED_EVIDENCE_FEED_URL": FEED}) if r.source.id == "evimed-evidence"]
        await sync_registry(conn, rows, now)
        reading = await (await conn.execute("SELECT enabled, disabled_reason, host, platform_produced FROM evimed_knowledge.sources WHERE id = 'evimed-evidence'")).fetchone()
        assert reading == {"enabled": True, "disabled_reason": None, "host": "www.evimed.test", "platform_produced": True}


@pytest.mark.db
async def test_sync_inserts_every_row_and_retires_missing_ones(pool):
    """Every row goes through the real table and its CHECK constraints (egress, tier, authority,
    cadence bounds, health); then the operator switch and retirement rules hold."""
    from datetime import datetime, timezone
    rows = load_registry(REGISTRY, {})
    async with pool.connection() as conn:
        counts = await sync_registry(conn, rows, datetime.now(timezone.utc))
        assert counts == {"rows": len(rows), "enabled": sum(r.enabled for r in rows), "retired": 0}
        stored = await (await conn.execute(
            "SELECT count(*) AS n, count(*) FILTER (WHERE enabled) AS enabled, count(*) FILTER (WHERE health = 'disabled') AS off FROM evimed_knowledge.sources"
        )).fetchone()
        assert stored["n"] == len(rows) and stored["enabled"] == counts["enabled"] and stored["off"] == len(rows) - counts["enabled"]
        # an operator's switch survives a reload
        await conn.execute("UPDATE evimed_knowledge.sources SET operator_enabled = false WHERE id = 'j-0028-4793'")
        await sync_registry(conn, rows[:-1], datetime.now(timezone.utc))
        row = await (await conn.execute("SELECT enabled, disabled_reason FROM evimed_knowledge.sources WHERE id = 'j-0028-4793'")).fetchone()
        assert row == {"enabled": False, "disabled_reason": "operator"}
        retired = await (await conn.execute("SELECT id FROM evimed_knowledge.sources WHERE retired_at IS NOT NULL")).fetchall()
        assert [r["id"] for r in retired] == [rows[-1].source.id]


def good_row(document):
    return copy.deepcopy(next(s for s in document["sources"] if s["id"] == "fda-press-announcements"))


@pytest.mark.parametrize("mutate, expected", [
    (lambda r: r.pop("owner_entity"), "missing field owner_entity"),
    (lambda r: r.update(lane="news"), "lane='news' is outside the contract vocabulary"),
    (lambda r: r.update(access="wechat"), "access='wechat' is outside the contract vocabulary"),
    (lambda r: r.update(egress="none"), "egress='none' is outside the contract vocabulary"),
    # the exit retired on 2026-11-29 does not load, switched on or off
    (lambda r: r.update(egress="relay"), "egress='relay' is outside the contract vocabulary"),
    (lambda r: r.update(enabled=False, disabled_reason="off", egress="relay"), "egress='relay' is outside the contract vocabulary"),
    (lambda r: r.update(authority=7), "authority must be 1-5"),
    (lambda r: r["config"].update(url="https://api.fda.gov/drug/enforcement.json?search=report_date:[20260801+TO+20260930]"), "literal date"),
    (lambda r: r["config"].update(url="https://x.example/{yesterday}"), "unknown template field"),
    (lambda r: r.update(enabled=True, egress="bridge"), "egress bridge that this build does not implement"),
    (lambda r: r.update(enabled=True, egress="direct", access="html-list"), "without a list configuration"),
    (lambda r: r.update(enabled=True, egress="browser", access="browser-list"), "without a list configuration"),
    (lambda r: r.update(poll_floor_s=60), "poll_floor_s"),
    (lambda r: r.update(surprise=1), "unknown field"),
    (lambda r: r["config"].update(abstract_feed=["http://feeds.example.org/rss"]), "one to four https URLs"),
    (lambda r: r["config"].update(abstract_feed="https://feeds.example.org/rss"), "journal entries only"),
])
def test_the_validator_catches(document, mutate, expected):
    row = good_row(document)
    mutate(row)
    problems = validate_row(row)
    assert any(expected in p for p in problems), problems


def test_the_journal_feeds_the_paper_text_chain_reads(document):
    """rt-papers (2026-10-22): the journals whose publishers' feeds carry text name them (``config.abstract_feed``),
    each measured (``tools/measure_abstract_feeds.py``); The Lancet's, NEJM's, the AHA's, ACP's, JACC's, RSNA's, ASCO's
    and the AAN's feeds are disallowed by their robots.txt, LWW's answer a challenge, and none is named."""
    rows = {s["id"]: s for s in document["sources"] if (s.get("config") or {}).get("abstract_feed")}
    assert len(rows) == 58 and all(r["source_type"] == "journal" and r["enabled"] for r in rows.values())
    assert rows["j-0098-7484"]["config"]["abstract_feed"][0] == "https://jamanetwork.com/rss/site_3/onlineFirst_67.xml"
    assert rows["j-0016-5085"]["config"]["abstract_feed"] == ["https://www.gastrojournal.org/inpress.rss",
                                                              "https://www.gastrojournal.org/current.rss"]
    disallowed = ("thelancet.com/rss", "nejm.org/action", "ahajournals.org/action", "acpjournals.org/action",
                  "jacc.org/action", "pubs.rsna.org/action", "ascopubs.org/action", "neurology.org/action",
                  "journals.lww.com")
    assert not any(part in url for r in rows.values() for url in r["config"]["abstract_feed"] for part in disallowed)


def test_duplicate_ids_are_refused(document):
    row = good_row(document)
    with pytest.raises(RegistryError) as refused:
        parse_registry({"sources": [row, copy.deepcopy(row)]})
    assert any("duplicate id" in p for p in refused.value.problems)


def test_enabled_rows_pass_the_adapters_own_checks():
    adapters = pytest.importorskip("knowledge_plugin.adapters")
    validate_config = getattr(adapters, "validate_config", None)
    if validate_config is None:
        pytest.skip("this build's adapters expose no validate_config")
    problems = [f"{r.source.id}: {p}" for r in load_registry(REGISTRY) if r.enabled for p in validate_config(r.source)]
    assert problems == []


def test_vocabularies_equal_the_contract():
    spec = yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))
    schemas = spec["components"]["schemas"]
    assert tuple(schemas["Lane"]["enum"]) == model.LANES
    assert tuple(schemas["SourceType"]["enum"]) == model.SOURCE_TYPES
    # The contract (a copy shared with the platform) still lists the relay exit retired on 2026-11-29; this build's
    # vocabularies leave it out (model.py), so a registry row that names it does not load.
    def built(values):
        return tuple(value for value in values if value != "relay")
    assert built(schemas["Egress"]["enum"]) == model.EGRESSES and "relay" not in model.EGRESSES
    assert built(schemas["Access"]["enum"]) == model.ACCESSES and "relay" not in model.ACCESSES
    assert tuple(schemas["LaunchTier"]["enum"]) == model.LAUNCH_TIERS
    assert tuple(schemas["Health_State"]["enum"]) == model.HEALTH_STATES
    assert tuple(schemas["DatePrecision"]["enum"]) == model.DATE_PRECISIONS
    assert tuple(schemas["Entry"]["properties"]["defects"]["items"]["enum"]) == model.DEFECTS
    assert tuple(schemas["Error"]["properties"]["code"]["enum"]) == model.ERROR_CODES
    assert set(schemas["Entry"]["properties"]["facts"]["properties"]) == set(model.FACT_TYPES)
    assert set(schemas["EntryText"]["properties"]["enrichment"]["properties"]) == set(model.ENRICHMENT_TYPES)
    assert built(schemas["EntryText"]["properties"]["fetched_from"]["enum"]) == model.FETCHED_FROM
    assert spec["info"]["version"] == model.CONTRACT_VERSION


def test_the_vendored_contract_matches_the_plan_copy():
    if not DOCS_CONTRACT.exists():
        pytest.skip("outside the monorepo: the vendored contract is the only copy")
    assert CONTRACT.read_bytes() == DOCS_CONTRACT.read_bytes()


def test_the_schema_starts_with_the_normative_draft():
    draft = ROOT.parent.parent / "docs/superpowers/specs/2026-09-21-medical-frontier-feed-assets/tools/knowledge-plugin-schema.sql"
    if not draft.exists():
        pytest.skip("outside the monorepo")
    from knowledge_plugin.db import schema_sql
    assert schema_sql().startswith(draft.read_text(encoding="utf-8"))


@pytest.mark.db
async def test_the_migration_moves_every_stored_row_off_the_retired_relay_exit(pool):
    """notokyo 2026-11-29 (schema.sql): a database written while the relay exit existed — its CHECKs admitting it, rows of
    every channel on it — comes out of the migration with no row on it, the measured sources on the exit that read them,
    every other discovered source off with the reason, and CHECKs that refuse it; a second run changes nothing."""
    from datetime import datetime, timezone

    import psycopg
    from psycopg.types.json import Jsonb

    from knowledge_plugin.db import schema_sql
    from knowledge_plugin.dynamic_registry import discovered_rows

    now = datetime(2026, 11, 29, tzinfo=timezone.utc)
    kept, refused = "discovered-c5938b667d4df109717e", "discovered-09a2bca8c9883847d61c"

    def row(sid):
        return {"id": sid, "name": sid, "homepage": f"https://{sid}.example.org/", "lane": "mixed", "source_type": "media",
                "access": "rss", "egress": "relay", "authority": 2, "safety_feed": False, "owner_entity": sid,
                "launch_tier": "P2", "language": "en", "region": None, "poll_floor_s": 21600, "poll_ceiling_s": 86400,
                "enabled": True, "disabled_reason": None, "category": "discovered",
                "config": {"url": f"https://{sid}.example.org/feed", "allowed_hosts": [f"{sid}.example.org"]}}

    async with pool.connection() as conn:
        async with conn.transaction():
            # the CHECKs as the normative draft writes them, before this build replaced them
            await conn.execute("ALTER TABLE evimed_knowledge.sources DROP CONSTRAINT sources_egress_check")
            await conn.execute("""ALTER TABLE evimed_knowledge.sources ADD CONSTRAINT sources_egress_check
                                    CHECK (egress IN ('direct', 'browser', 'relay', 'bridge', 'api'))""")
            await conn.execute("ALTER TABLE evimed_knowledge.entry_texts DROP CONSTRAINT entry_texts_fetched_from_check")
            await conn.execute("""ALTER TABLE evimed_knowledge.entry_texts ADD CONSTRAINT entry_texts_fetched_from_check
                                    CHECK (fetched_from IN ('pubmed', 'europepmc', 'crossref', 'page', 'browser', 'relay',
                                    'evimed-api', 'wechat', 'x', 'social', 'openalex', 'landing', 'publisher-feed',
                                    'europepmc-fulltext', 'elsevier'))""")
        for sid, retired in (("fda-press-announcements", False), ("google-health-blog", False), (kept, False),
                             (refused, False), ("bbc-health", True)):
            await conn.execute(
                """INSERT INTO evimed_knowledge.sources (id, name, lane, source_type, access, egress, owner_entity, launch_tier,
                       registry_sha256, poll_interval_s, poll_floor_s, poll_ceiling_s, enabled, registry_enabled, retired_at)
                   VALUES (%s, %s, 'mixed', 'media', 'rss', 'relay', %s, 'P2', %s, 21600, 21600, 86400, true, true, %s)""",
                (sid, sid, sid, "0" * 64, now if retired else None))
        for number, (sid, state) in enumerate(((kept, "admitted"), (refused, "trial"))):
            await conn.execute(
                """INSERT INTO evimed_knowledge.source_candidates (id, line, key, first_seen_at, last_seen_at, state, state_at,
                       source_id, row) VALUES (%s, 'outbound', %s, %s, %s, %s, %s, %s, %s)""",
                (f"c-{number}", f"https://{sid}.example.org/", now, now, state, now, sid, Jsonb(row(sid))))
        await conn.execute(
            """INSERT INTO evimed_knowledge.source_candidates (id, line, key, first_seen_at, last_seen_at, state_at, evidence)
               VALUES ('c-request', 'request', 'row:requested', %s, %s, %s, %s)""",
            (now, now, now, Jsonb({"kind": "row", "hint": {"row": row("requested")}})))
        await conn.execute("""INSERT INTO evimed_knowledge.lead_sources (id, key, row, created_at)
                              VALUES ('lead-x', 'site:x.example.org', %s, %s)""", (Jsonb(row("lead-x")), now))

        async def state():
            sources = {r["id"]: r for r in await (await conn.execute(
                "SELECT id, egress, enabled, disabled_reason, health, retired_at FROM evimed_knowledge.sources")).fetchall()}
            candidates = {r["id"]: r for r in await (await conn.execute(
                "SELECT id, row, evidence FROM evimed_knowledge.source_candidates")).fetchall()}
            lead = await (await conn.execute("SELECT row FROM evimed_knowledge.lead_sources")).fetchone()
            checks = {r["conname"]: r["definition"] for r in await (await conn.execute(
                """SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
                    WHERE conname IN ('sources_egress_check', 'entry_texts_fetched_from_check')""")).fetchall()}
            return sources, candidates, lead, checks

        for _ in range(2):
            async with conn.transaction():
                await conn.execute(schema_sql())
            sources, candidates, lead, checks = await state()
            assert {sid: r["egress"] for sid, r in sources.items()} == {
                "fda-press-announcements": "direct", "google-health-blog": "browser", kept: "direct", refused: "direct",
                "bbc-health": "direct"}
            assert sources[kept]["enabled"] and sources["fda-press-announcements"]["enabled"]
            assert (sources[refused]["enabled"], sources[refused]["health"], sources[refused]["disabled_reason"]) == (
                False, "disabled", "probe_beijing_refused")
            assert sources["bbc-health"]["retired_at"] is not None, "a retired row stays retired, on an exit that exists"
            assert candidates["c-0"]["row"]["egress"] == "direct" and candidates["c-0"]["row"]["enabled"] is True
            assert (candidates["c-1"]["row"]["egress"], candidates["c-1"]["row"]["enabled"],
                    candidates["c-1"]["row"]["disabled_reason"]) == ("direct", False, "probe_beijing_refused")
            assert candidates["c-request"]["evidence"]["hint"]["row"]["egress"] == "direct"
            assert lead["row"]["egress"] == "direct"
            assert all("relay" not in definition for definition in checks.values()) and len(checks) == 2
        # the composition loads both discovered rows again, as the migration left them
        composed = {r.source.id: r for r in await discovered_rows(conn, set())}
        assert composed[kept].enabled and composed[kept].source.egress == "direct"
        assert not composed[refused].enabled and composed[refused].disabled_reason == "probe_beijing_refused"
        with pytest.raises(psycopg.errors.CheckViolation):
            await conn.execute("UPDATE evimed_knowledge.sources SET egress = 'relay' WHERE id = %s", (kept,))


@pytest.mark.db
async def test_owner_exclusion_overrides_an_older_operator_enable(pool):
    rows = [row for row in load_registry(REGISTRY) if row.source.id == 'fierce-healthcare']
    from datetime import datetime, timezone
    now = datetime(2026, 9, 29, tzinfo=timezone.utc)
    async with pool.connection() as conn:
        await sync_registry(conn, rows, now)
        await conn.execute("UPDATE evimed_knowledge.sources SET operator_enabled = true, enabled = true WHERE id = 'fierce-healthcare'")
        await sync_registry(conn, rows, now)
        record = await (await conn.execute("SELECT enabled, disabled_reason, health, operator_enabled FROM evimed_knowledge.sources WHERE id = 'fierce-healthcare'")).fetchone()
        assert record == {'enabled': False, 'disabled_reason': 'owner_excluded', 'health': 'disabled', 'operator_enabled': True}
