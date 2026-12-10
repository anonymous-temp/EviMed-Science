"""The c5-sources batch (2026-10-26): 71 verified rows switched on, one dead channel retired, two walled newsrooms kept off with
their reason; seven of the rows were on the overseas relay exit and went off with it on 2026-11-29. The rows are in
``registry/extra-sources.json``, each switched on by an ``overrides.json`` ``enabled`` that says why, and each recorded in
``registry/research/source-expansion-2026-10-26.json`` (what was read, once under a browser identity and once under the
honest one, from a development box outside mainland China)."""

from __future__ import annotations

import json
from collections import Counter
from datetime import date, timedelta
from pathlib import Path
from urllib.parse import urlsplit

import pytest

ROOT = Path(__file__).resolve().parent.parent
REGISTRY = ROOT / "registry"
WHY = "_why_enabled_20261026"
AT = date(2026, 10, 26)
# The Beijing probe of 2026-10-26 (python -m knowledge_plugin.probe inside the production plugin container), the row's own exit
# first: 56 read directly, these through the headless browser, two on none, and seven only through the overseas relay exit —
# off since that exit was retired; the Beijing re-probe of 2026-11-29 read none of them on the direct or the browser exit.
BEIJING_EXIT = {sid: "browser" for sid in ("uni-washu-medicine-news", "uni-cambridge-clinical-medicine-news", "uni-weill-cornell-news",
                                           "uni-unc-health-news", "uni-njmu-research", "pharmaceutical-business-review")}
BEIJING_OFF = {"uni-vumc-news", "uni-gzhmu-research"}
OFF_SINCE_20261129 = {
    **{sid: "probe_beijing_unreachable" for sid in ("pl-urpl-aktualnosci", "pl-urpl-komunikaty-produkty-lecznicze",
                                                    "sk-sukl-aktuality", "uni-nyu-langone-research", "uni-imperial-medicine-news")},
    **{sid: "probe_beijing_refused" for sid in ("medcity-news", "drug-discovery-trends")},
}


def read(name):
    return json.loads((REGISTRY / name).read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def rows():
    return {row["id"]: row for row in read("sources.json")["sources"]}


@pytest.fixture(scope="module")
def record():
    return read("research/source-expansion-2026-10-26.json")


@pytest.fixture(scope="module")
def batch(record):
    return [row["id"] for row in record["rows"]]


def test_the_record_names_the_batch_by_group(record, batch):
    scope = record["scope"]
    assert len(batch) == len(set(batch)) == scope["rows"] == 71
    assert Counter(row["group"] for row in record["rows"]) == {
        "cn-provincial-regulator": scope["provincialRegulators"], "eu-regulator": scope["euRegulators"],
        "university": scope["universities"], "deals-media": scope["dealsMedia"]}
    assert (scope["provincialRegulators"], scope["euRegulators"], scope["universities"], scope["dealsMedia"]) == (21, 17, 23, 10)


def test_every_row_of_the_batch_is_on_with_its_reason_and_was_read_by_the_rule_it_was_admitted_under(rows, record, batch):
    overrides = read("overrides.json")
    for entry in record["rows"]:
        sid = entry["id"]
        row = rows[sid]
        if sid in BEIJING_OFF:
            # the Beijing probe of 2026-10-26 read it on no exit: off, with the reason, never counted as reachable
            assert row["enabled"] is False and row["disabled_reason"] == "probe_beijing_unreachable" and overrides[sid]["_why_off_20261026"], sid
            continue
        if sid in OFF_SINCE_20261129:
            assert (row["enabled"], row["egress"], row["disabled_reason"]) == (False, "direct", OFF_SINCE_20261129[sid]), sid
            assert overrides[sid]["_why_disabled_20261129"].startswith("Beijing re-probe 2026-11-29"), sid
            continue
        assert row["enabled"] is True and row["disabled_reason"] is None, sid
        assert overrides[sid]["enabled"] is True and "robots.txt allows it" in overrides[sid][WHY], sid
        # the exit is the one the Beijing probe read it through: direct, else the headless browser
        assert row["egress"] == BEIJING_EXIT.get(sid, "direct"), sid
        assert row["egress"] == "direct" or overrides[sid]["_why_egress_20261026"].startswith("Beijing probe 2026-10-26"), sid
        assert row["launch_tier"] == "P2" and row["access"] in ("html-list", "rss"), sid
        assert urlsplit(row["config"]["url"]).hostname in row["config"]["allowed_hosts"], sid
        # the rule of the research: >= 5 items, >= 90 % dated, the newest within 30 days, robots.txt allows it, honest identity reads it
        assert entry["entries"] >= 5 and entry["dated"] >= 0.9 * entry["entries"], sid
        assert AT - date.fromisoformat(entry["newest"]) <= timedelta(days=30), sid
        assert entry["robotsAllowed"] is True and entry["honestIdentityRead"] is True, sid


def test_held_back_rows_stay_out_except_documented_provincial_readmissions(rows, record):
    held = {row["id"] for row in record["heldBack"]}
    # The province expansion retains six official sections omitted only because
    # their provinces already had another list. Their historical read remains
    # distinct from a fresh live acceptance; every other held row stays out.
    readmitted = {
        "cn-bj-mpa-tz", "cn-sh-mpa-ylqx", "cn-hb-mpa-dt",
        "cn-hb-mpa-zlgg", "cn-hn-mpa-dt", "cn-yn-mpa-gsgg",
    }
    overrides = read("overrides.json")
    assert len(held) == 34 and held & set(rows) == readmitted
    assert {sid for sid, value in overrides.items() if isinstance(value, dict) and "_why_readmitted_20261113" in value} == readmitted
    for entry in record["heldBack"]:
        if entry["id"] in readmitted:
            row = rows[entry["id"]]
            assert entry["status"] == "yes" and entry["reason"] == "second list for a province already covered by the main set"
            assert row["region"] == "CN" and row["source_type"] == "regulator" and row["province"]
            assert overrides[entry["id"]]["_why_readmitted_20261113"]
    # read and verified, then left out because production's discovery already polls the same feed
    assert {row["id"] for row in record["heldBack"] if row["status"] == "duplicate"} == {"dk-dkma-news", "pharmaphorum-news"}


def test_only_a_pure_safety_list_of_an_official_agency_is_a_safety_feed_and_the_trim_is_the_one_cadence(rows, batch):
    safety = sorted(sid for sid in batch if rows[sid]["safety_feed"])
    assert safety == ["cz-sukl-stahovani-pozastaveni", "pl-urpl-komunikaty-produkty-lecznicze"]
    assert all(rows[sid]["lane"] == "safety" and rows[sid]["source_type"] == "regulator" for sid in safety)
    # ANSM's list is made of device notices and PEI's carries general Meldungen: lane safety, typed by the edit, never every item an alert
    overrides = read("overrides.json")
    for sid in ("fr-ansm-informations-securite", "de-pei-sicherheitsinformationen"):
        assert rows[sid]["lane"] == "safety" and rows[sid]["safety_feed"] is False and overrides[sid]["_why_not_safety_feed_20261026"], sid
    # a slow section with an ~880 KB feed is read four times a day, not twelve; no other row of the batch was given a cadence of its own
    slow = rows["uni-harvard-gazette-health"]
    assert (slow["poll_floor_s"], slow["poll_ceiling_s"]) == (21600, 86400)
    assert read("overrides.json")["uni-harvard-gazette-health"]["_why_cadence_20261026"]
    assert {rows[sid]["poll_floor_s"] for sid in batch if sid != "uni-harvard-gazette-health"} == {3600, 7200}


def test_the_dead_channel_is_retired_and_the_walled_newsrooms_stay_off_with_the_reason(rows):
    # 36氪's medical channel answers 404: the probe row is not loaded (egress none), the plugin retires a row missing from the file
    assert "36kr-medical" not in rows
    probe = {row["id"]: row for row in read("probe-sources.json")}
    assert probe["36kr-medical"]["egress"] == "none" and "404" in probe["36kr-medical"]["note"]
    for sid in ("hopkins-medicine-newsroom", "mayo-clinic-news"):
        assert rows[sid]["enabled"] is False and rows[sid]["disabled_reason"] == "probe_cloudflare", sid
        assert "403" in read("overrides.json")[sid]["_why"]


def test_清华大学医学院_is_in_the_batch_because_its_date_can_now_be_read(rows):
    row = rows["uni-tsinghua-med-research"]
    assert row["enabled"] and row["config"]["selectors"]["date"] == "div.con span" and "date_format" not in row["config"]


def test_a_trim_the_research_suggested_and_the_batch_did_not_take_says_why_and_the_universities_share_one_ceiling(rows):
    overrides = read("overrides.json")
    for sid in ("at-basg-whatsnew", "uni-vumc-news", "uni-columbia-mailman-news"):
        assert "has no content filter" in overrides[sid]["_why_untrimmed_20261026"], sid
    assert {rows[sid]["poll_ceiling_s"] for sid in rows if sid.startswith("uni-") and sid != "uni-harvard-gazette-health"} == {43200}
    # AEMPS: list summaries of 29 to 36 characters wait for the page text, and the pages answered 200 on 2026-10-26: the row stays on
    assert rows["es-aemps-notas-medicamentos"]["enabled"] and "usableSummary" in overrides["es-aemps-notas-medicamentos"][WHY]
