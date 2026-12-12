"""Same-indication stratum: properties over synthetic report-level FAERS.

The fake openFDA client below answers every ``count_total`` by evaluating the
search string the pipeline sent against a small list of synthetic reports,
with openFDA's flattened report-level semantics (each clause on a drug field
is satisfied by *some* drug entry). The pipeline under test is the real one
(``AnalysisPipeline`` through ``ServiceContext``'s construction arguments), so
the properties hold for the queries the product actually composes.

The oracle counts the stratum directly from its definition:

    D(r)  = the drug predicate (name union AND role), no window
    E     = D and receivedate in the study window
    C     = receivedate in the background window and not D
    U_I   = (E ∪ C) ∩ {r : some drug entry lists the indication}

Properties:
  P1  every estimated stratum row equals the brute-force 2x2 over U_I;
  P2  the stratum never uses an unrestricted margin (N, background, drug);
  P3  without an indication no stratum query is sent and the main rows are
      identical; with one, the main rows are unchanged by it;
  P4  stratum and row statuses follow the oracle (empty, no comparators,
      not estimable) instead of a zero-corrected ratio;
  P5  a failed stratum keeps the main analysis and is named in the ledger;
  P6  stratum counts that are not a subset of the main universe are dropped;
  P7  the frozen tier and a non-Latin indication send no stratum query.
"""

from __future__ import annotations

import asyncio
import csv
import io
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import pytest
from hypothesis import HealthCheck, assume, event, given, settings
from hypothesis import strategies as st

import evimed_runner
from safety_agent.analysis.live_counts import LiveUniverse, build_live_universe
from safety_agent.analysis.pipeline import AnalysisPipeline
from safety_agent.analysis.runner import effective_scope, module_ledger
from safety_agent.core.exceptions import NoDataError, OpenFDAUnavailable
from safety_agent.faers import FrozenFAERSSnapshot
from safety_agent.openfda.client import CountTerm
from safety_agent.openfda.queries import FIELD_DRUG_INDICATION, indication_clause
from safety_agent.report.markdown import render_markdown, signal_table_csv

DRUG = "atorvastatin"
REACTIONS = ("nausea", "myalgia", "headache", "rhabdomyolysis")
INDICATIONS = (
    "hypercholesterolaemia",
    "prostate cancer",
    "metastatic prostate cancer",
    "type 2 diabetes mellitus",
)
OTHER_DRUGS = ("aspirin", "metformin")


# -- synthetic reports and a query evaluator ------------------------------------


@dataclass(frozen=True)
class Entry:
    name: str
    characterization: str
    indication: str | None


@dataclass(frozen=True)
class Report:
    date: str  # YYYYMMDD
    drugs: tuple[Entry, ...]
    reactions: frozenset[str]


_TOKEN = re.compile(
    r'\s*(?:(?P<open>\()|(?P<close>\))|(?P<op>AND|OR)\b'
    r'|(?P<atom>[A-Za-z0-9_.]+:(?:"(?:[^"\\]|\\.)*"|\[[^\]]*\]|[^\s()]+)))'
)


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.casefold())


def _phrase(needle: str, haystack: str) -> bool:
    want, have = _words(needle), _words(haystack)
    return bool(want) and any(have[i:i + len(want)] == want for i in range(len(have) - len(want) + 1))


def _atom(field_name: str, raw: str, report: Report) -> bool:
    value = raw[1:-1].replace('\\"', '"').replace("\\\\", "\\") if raw.startswith('"') else raw
    if field_name in (
        "patient.drug.openfda.generic_name",
        "patient.drug.activesubstance.activesubstancename",
        "patient.drug.medicinalproduct",
    ):
        return any(_phrase(value, entry.name) for entry in report.drugs)
    if field_name == "patient.drug.drugcharacterization":
        return any(entry.characterization == value for entry in report.drugs)
    if field_name == FIELD_DRUG_INDICATION:
        return any(entry.indication and _phrase(value, entry.indication) for entry in report.drugs)
    if field_name == "patient.reaction.reactionmeddrapt.exact":
        return value.casefold() in report.reactions
    if field_name == "patient.reaction.reactionmeddrapt":
        return any(_phrase(value, reaction) for reaction in report.reactions)
    if field_name == "receivedate":
        start, end = value.strip("[]").split(" TO ")
        return start <= report.date <= end
    return False  # fields the synthetic reports do not carry


def _parse(search: str):
    tokens = []
    position = 0
    while position < len(search):
        match = _TOKEN.match(search, position)
        if match is None or match.end() == position:
            if search[position:].strip() == "":
                break
            raise AssertionError(f"unparseable search at {search[position:]!r}")
        tokens.append(match)
        position = match.end()

    index = 0

    def peek():
        return tokens[index] if index < len(tokens) else None

    def expression():
        nonlocal index
        parts = [term()]
        while peek() is not None and peek().group("op") == "OR":
            index += 1
            parts.append(term())
        return lambda report: any(part(report) for part in parts)

    def term():
        nonlocal index
        parts = [factor()]
        while peek() is not None and peek().group("op") == "AND":
            index += 1
            parts.append(factor())
        return lambda report: all(part(report) for part in parts)

    def factor():
        nonlocal index
        token = peek()
        index += 1
        if token.group("open"):
            inner = expression()
            assert peek() is not None and peek().group("close"), search
            index += 1
            return inner
        atom = token.group("atom")
        assert atom, f"unexpected token in {search!r}"
        field_name, raw = atom.split(":", 1)
        return lambda report: _atom(field_name, raw, report)

    predicate = expression()
    assert index == len(tokens), f"trailing tokens in {search!r}"
    return predicate


@dataclass
class SyntheticOpenFDA:
    """Duck-typed OpenFDAClient over synthetic reports; records every search."""

    reports: list[Report]
    searches: list[str | None] = field(default_factory=list)
    releases_used: set[str] = field(default_factory=set)

    def matching(self, search: str | None) -> list[Report]:
        if search is None:
            return list(self.reports)
        predicate = _parse(search)
        return [report for report in self.reports if predicate(report)]

    async def count_total(self, search: str | None = None) -> int:
        self.searches.append(search)
        return len(self.matching(search))

    async def count_terms(self, field_name: str, search: str | None = None, *, limit: int = 100):
        if field_name != "patient.reaction.reactionmeddrapt.exact":
            return []
        counts: dict[str, int] = {}
        for report in self.matching(search):
            for reaction in report.reactions:
                counts[reaction] = counts.get(reaction, 0) + 1
        ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))[:limit]
        return [CountTerm(term.upper(), count) for term, count in ranked]

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return []


# -- the oracle -------------------------------------------------------------------


def _in(date: str, window: tuple[str | None, str | None]) -> bool:
    start, end = window
    return (start is None or date >= start.replace("-", "")) and (
        end is None or date <= end.replace("-", "")
    )


def oracle_universe(reports, *, study, background, indication):
    """The report set U (or U_I) from its definition, with E marked."""

    def exposed_any_window(report: Report) -> bool:
        return any(_phrase(DRUG, e.name) for e in report.drugs) and any(
            e.characterization == "1" for e in report.drugs
        )

    universe = []
    for report in reports:
        if indication is not None and not any(
            e.indication and _phrase(indication, e.indication) for e in report.drugs
        ):
            continue
        exposed = exposed_any_window(report) and _in(report.date, study)
        comparator = _in(report.date, background) and not exposed_any_window(report)
        if exposed or comparator:
            universe.append((report, exposed))
    return universe


def oracle_table(universe, reactions: list[str]):
    a = sum(1 for r, e in universe if e and any(x in r.reactions for x in reactions))
    drug = sum(1 for _, e in universe if e)
    event = sum(1 for r, _ in universe if any(x in r.reactions for x in reactions))
    n = len(universe)
    return {"a": a, "b": drug - a, "c": event - a, "d": n - drug - event + a, "n": n}


# -- strategies -------------------------------------------------------------------

_dates = st.builds(
    lambda y, m: f"{y}{m:02d}15", st.integers(2015, 2024), st.integers(1, 12)
)
_entries = st.builds(
    Entry,
    name=st.sampled_from((DRUG, f"{DRUG} calcium", *OTHER_DRUGS)),
    characterization=st.sampled_from(("1", "2")),
    indication=st.one_of(st.none(), st.sampled_from(INDICATIONS)),
)
_reports = st.builds(
    Report,
    date=_dates,
    drugs=st.lists(_entries, min_size=1, max_size=3).map(tuple),
    reactions=st.frozensets(st.sampled_from(REACTIONS), min_size=1, max_size=3),
)
_windows = st.sampled_from((
    ((None, None), (None, None)),
    (("2019-01-01", "2024-12-31"), (None, None)),  # same window for both sides
    (("2019-01-01", "2024-12-31"), ("2015-01-01", "2024-12-31")),  # windows differ
))
#: Always one exposed report, so the main analysis has data to stratify.
_ANCHOR = Report(
    date="20200115",
    drugs=(Entry(DRUG, "1", "hypercholesterolaemia"),),
    reactions=frozenset({"nausea"}),
)


def _pipeline(client, windows, indication, **kwargs) -> AnalysisPipeline:
    (study_from, study_to), (bg_from, bg_to) = windows
    return AnalysisPipeline(
        openfda=client,
        llm=None,
        evidence=None,
        top_pt_count=3,
        study_date_from=study_from,
        study_date_to=study_to,
        background_date_from=bg_from,
        background_date_to=bg_to,
        indication=indication,
        **kwargs,
    )


def _run(client, windows, indication, reactions, **kwargs):
    return asyncio.run(_pipeline(client, windows, indication, **kwargs).run(DRUG, list(reactions)))


def _effective_windows(windows):
    (study_from, study_to), (bg_from, bg_to) = windows
    background = (bg_from or study_from, bg_to or study_to)
    return (study_from, study_to), background


def _main_rows(result):
    return [
        row.model_dump(exclude={"indication_stratum"}) for row in result.signals
    ]


# -- P1, P2, P3, P4 ----------------------------------------------------------------


@settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(
    reports=st.lists(_reports, min_size=6, max_size=40),
    windows=_windows,
    indication=st.sampled_from(("prostate cancer", "Hypercholesterolaemia", "type 2 diabetes mellitus")),
    requested=st.lists(st.sampled_from(REACTIONS), min_size=1, max_size=2, unique=True),
)
def test_stratum_rows_equal_the_brute_force_table_over_u_and_indication(
    reports, windows, indication, requested
):
    reports = [_ANCHOR, *reports]
    plain_client = SyntheticOpenFDA(reports)
    try:
        plain = _run(plain_client, windows, None, requested)
    except NoDataError:
        assume(False)
    client = SyntheticOpenFDA(reports)
    result = _run(client, windows, indication, requested)

    # P3: no indication, no stratum query and no stratum output.
    assert not any(s and FIELD_DRUG_INDICATION in s for s in plain_client.searches)
    assert plain.indication is None and plain.indication_stratum is None
    assert all(row.indication_stratum is None for row in plain.signals)
    # P3: asking for a stratum adds queries but never changes the main rows.
    assert _main_rows(result) == _main_rows(plain)
    assert {s for s in client.searches if not (s and FIELD_DRUG_INDICATION in s)} == set(
        plain_client.searches
    )

    study, background = _effective_windows(windows)
    stratum_set = oracle_universe(reports, study=study, background=background, indication=indication)
    main_set = oracle_universe(reports, study=study, background=background, indication=None)
    exposed = sum(1 for _, e in stratum_set if e)
    stratum = result.indication_stratum
    assert stratum is not None and stratum["indication"] == indication
    event(f"stratum={stratum['status']}, windows_differ={study != background}")

    # P2: every stratum margin is the oracle's U_I, never the unrestricted one.
    clause = indication_clause(indication)
    if stratum["status"] != "not_searchable":
        assert clause in stratum["drug_search"] and clause in stratum["background_search"]
        assert stratum["drug_total"] == exposed
        assert stratum["n"] == len(stratum_set)
        assert stratum["n"] <= len(main_set)

    # P4: whole-stratum statuses follow the oracle.
    if exposed == 0:
        assert stratum["status"] == "empty"
        assert all(row.indication_stratum is None for row in result.signals)
        return
    if len(stratum_set) == exposed:
        assert stratum["status"] == "no_comparators"
        return
    assert stratum["status"] == "computed"
    for row in result.signals:
        members = row.reaction.split(" OR ") if row.source == "user-pooled" else [row.reaction]
        expected = oracle_table(stratum_set, members)
        estimate = row.indication_stratum
        assert estimate is not None, row.reaction
        if expected["a"] + expected["c"] == 0:
            assert estimate.status == "not_estimable"
            event("row not_estimable")
            assert estimate.ror is None
            continue
        # P1: the estimate is the brute-force table, under the main rule.
        assert estimate.status == "ok", (row.reaction, estimate.reason)
        event(f"row ok, source={row.source}")
        assert {k: getattr(estimate, k) for k in ("a", "b", "c", "d", "n")} == expected
        assert estimate.a <= row.a and estimate.n <= row.n


# -- P2 at the unit: the restriction reaches every search --------------------------


@pytest.mark.parametrize(
    "background_search, background_drug_search",
    [(None, None), ("receivedate:[20190101 TO 20241231]", None),
     ("receivedate:[20150101 TO 20241231]", "(drug) AND (receivedate:[20150101 TO 20241231])")],
)
async def test_within_restricts_every_search_including_the_grand_total(
    background_search, background_drug_search
):
    seen: list[str | None] = []

    async def count(search):
        seen.append(search)
        return 7

    main = LiveUniverse(
        drug_search="drug", drug_total=10, background_search=background_search,
        grand_total=100, background_drug_search=background_drug_search,
        background_drug_total=12 if background_drug_search else 10,
    )
    clause = indication_clause("prostate cancer")
    stratum = await main.within(count, clause)
    seen_before_rows = list(seen)
    await stratum.table(count, 'patient.reaction.reactionmeddrapt.exact:"nausea"')
    assert seen and all(s is not None and clause in s for s in seen)
    assert stratum.background_search is not None  # never "all of FAERS"
    assert len(seen_before_rows) == (3 if background_drug_search else 2)


# -- P5, P6, P7 -------------------------------------------------------------------

_FIXED_REPORTS = [
    _ANCHOR,
    Report("20200301", (Entry(DRUG, "1", "prostate cancer"),), frozenset({"myalgia", "nausea"})),
    Report("20210301", (Entry(DRUG, "1", "prostate cancer"),), frozenset({"headache"})),
    Report("20210401", (Entry("aspirin", "1", "prostate cancer"),), frozenset({"myalgia"})),
    Report("20220401", (Entry("metformin", "1", "prostate cancer"),), frozenset({"nausea"})),
    Report("20220501", (Entry("metformin", "1", None),), frozenset({"myalgia"})),
]
_SAME = ((None, None), (None, None))


class FailingStratumOpenFDA(SyntheticOpenFDA):
    async def count_total(self, search=None):
        if search and FIELD_DRUG_INDICATION in search:
            raise OpenFDAUnavailable("openFDA unavailable", status_code=503)
        return await super().count_total(search)


class DriftingStratumOpenFDA(SyntheticOpenFDA):
    """The stratum's grand total exceeds the main one (a release changed mid-run)."""

    async def count_total(self, search=None):
        total = await super().count_total(search)
        if search and FIELD_DRUG_INDICATION in search and "AND" not in search:
            return total + 10_000
        return total


def test_a_failed_stratum_keeps_the_main_analysis_and_names_itself_in_the_ledger():
    plain = _run(SyntheticOpenFDA(list(_FIXED_REPORTS)), _SAME, None, ["myalgia"])
    result = _run(FailingStratumOpenFDA(list(_FIXED_REPORTS)), _SAME, "prostate cancer", ["myalgia"])

    assert _main_rows(result) == _main_rows(plain) and result.signals
    assert result.indication_stratum["status"] == "failed"
    assert all(row.indication_stratum is None for row in result.signals)
    ledger = module_ledger(result)
    assert ledger["indicationStratum"]["status"] == "failed"
    assert ledger["disproportionality"]["status"] == "ok"
    assert "indicationStratum" not in module_ledger(plain)
    assert any("同适应证对照" in note and "主分析不受影响" in note for note in result.degradation_notes)


def test_stratum_counts_that_are_not_a_subset_of_the_main_universe_are_dropped():
    result = _run(DriftingStratumOpenFDA(list(_FIXED_REPORTS)), _SAME, "prostate cancer", ["myalgia"])

    assert result.indication_stratum["status"] == "inconsistent"
    assert "grand_total" in result.indication_stratum["reason"]
    assert all(row.indication_stratum is None for row in result.signals)
    assert module_ledger(result)["indicationStratum"]["status"] == "degraded"


def test_a_non_latin_indication_sends_no_stratum_query():
    client = SyntheticOpenFDA(list(_FIXED_REPORTS))
    result = _run(client, _SAME, "前列腺癌", ["myalgia"])

    assert result.indication_stratum["status"] == "not_searchable"
    assert not any(s and FIELD_DRUG_INDICATION in s for s in client.searches)
    assert module_ledger(result)["indicationStratum"]["status"] == "skipped"


def test_the_frozen_tier_does_not_pretend_to_stratify():
    snapshot = FrozenFAERSSnapshot.from_path(Path(__file__).parent / "data" / "faers_report_binding.json")
    client = SyntheticOpenFDA([
        Report("20200101", (Entry("metformin", "1", None),), frozenset({"nausea"})),
    ])
    pipeline = AnalysisPipeline(
        openfda=client, llm=None, evidence=None, faers_snapshot=snapshot, top_pt_count=0,
        study_date_from="2020-01-01", study_date_to="2020-12-31", indication="prostate cancer",
    )
    result = asyncio.run(pipeline.run("metformin", ["nausea"]))

    assert result.data_source == "frozen_faers" and result.signals
    assert result.indication_stratum["status"] == "not_computed_frozen_tier"
    assert all(row.indication_stratum is None for row in result.signals)
    assert not any(s and FIELD_DRUG_INDICATION in s for s in client.searches)
    assert module_ledger(result)["indicationStratum"]["status"] == "skipped"

def test_indication_input_is_bounded_and_blank_means_none():
    assert _pipeline(SyntheticOpenFDA([]), _SAME, "  ")._indication is None
    assert _pipeline(SyntheticOpenFDA([]), _SAME, " prostate   cancer ")._indication == "prostate cancer"
    with pytest.raises(ValueError):
        _pipeline(SyntheticOpenFDA([]), _SAME, "x" * 201)


# -- report, CSV, scope: present only when requested --------------------------------


def test_outputs_carry_the_stratum_only_when_one_was_requested():
    plain = _run(SyntheticOpenFDA(list(_FIXED_REPORTS)), _SAME, None, ["myalgia", "nausea"])
    result = _run(SyntheticOpenFDA(list(_FIXED_REPORTS)), _SAME, "prostate cancer", ["myalgia", "nausea"])
    assert result.indication_stratum["status"] == "computed"
    assert result.indication_stratum["rows"] == {"ok": len(result.signals)}
    # A computed stratum is a result, not a degradation of the run.
    assert not any("同适应证" in note for note in result.degradation_notes)
    assert module_ledger(result)["indicationStratum"]["status"] == "ok"

    plain_header = list(csv.reader(io.StringIO(signal_table_csv(plain))))[1]
    rows = list(csv.reader(io.StringIO(signal_table_csv(result))))
    assert "a_same_indication" not in plain_header
    assert rows[1][: len(plain_header)] == plain_header
    stratified = dict(zip(rows[1], rows[2]))
    estimate = result.signals[0].indication_stratum
    assert stratified["indication_status"] == estimate.status
    if estimate.status == "ok":
        assert stratified["a_same_indication"] == str(int(estimate.a))
        assert float(stratified["ROR_same_indication"]) == estimate.ror

    assert "4.3 同适应证对照" not in render_markdown(plain)
    markdown = render_markdown(result)
    assert "4.3 同适应证对照(敏感性分析:prostate cancer)" in markdown
    assert "不使用全库分母" in markdown and "报告级适应证限定" in markdown

    assert "indication" not in effective_scope(plain)
    scope = effective_scope(result)
    assert scope["indication"] == "prostate cancer"
    assert scope["indicationStratum"]["n"] == result.indication_stratum["n"]
    assert "drug_search" not in scope["indicationStratum"]


# -- the specialist runner passes the request through ------------------------------


def test_evimed_runner_passes_the_indication_and_echoes_it(tmp_path, monkeypatch):
    observed = {}

    async def capture(drug, reactions, **kwargs):
        observed.update(kwargs)
        path = kwargs["outdir"] / "safety-report.md"
        path.write_text("# report", encoding="utf-8")
        return {"markdown": path}

    monkeypatch.setattr(evimed_runner, "run_to_files", capture)
    request = tmp_path / "request.json"
    request.write_text(json.dumps({"drug": DRUG, "indication": "  prostate   cancer "}), encoding="utf-8")
    assert evimed_runner.run(request, tmp_path / "out") == 0
    assert observed["indication"] == "prostate cancer"
    result = json.loads((tmp_path / "out" / "result.json").read_text(encoding="utf-8"))
    assert result["scope"]["indication"] == "prostate cancer"

    observed.clear()
    request.write_text(json.dumps({"drug": DRUG}), encoding="utf-8")
    assert evimed_runner.run(request, tmp_path / "out2") == 0
    assert observed["indication"] is None
    assert "indication" not in json.loads(
        (tmp_path / "out2" / "result.json").read_text(encoding="utf-8")
    )["scope"]

    for bad in (["prostate cancer"], "x" * 201):
        request.write_text(json.dumps({"drug": DRUG, "indication": bad}), encoding="utf-8")
        assert evimed_runner.run(request, tmp_path / "bad") == 1
