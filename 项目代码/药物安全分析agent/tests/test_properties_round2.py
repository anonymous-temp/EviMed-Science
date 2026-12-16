"""Property tests for the round-2 drug-safety fixes (W2-4a..W2-10, E2-14, D1-1..D1-7).

Every test name carries the finding id and the original failing case is pinned
with ``@example``. The live pipeline is driven against ``FakeFAERS``, an
in-memory report set that answers the exact query strings the engine builds,
so the cells the pipeline reports can be compared with a brute-force count
over the same reports.
"""

from __future__ import annotations

import asyncio
import math
import re
from dataclasses import dataclass, replace
from datetime import date

import pytest
from hypothesis import example, given, settings, strategies as st

from safety_agent.analysis.live_counts import LiveUniverse
from safety_agent.analysis.models import (
    CaseOverview,
    CountBucket,
    SignalRow,
)
from safety_agent.analysis.pipeline import AnalysisPipeline, explain_empty_scope
from safety_agent.analysis.top_pt_filter import NON_ADR_PTS, is_non_adr
from safety_agent.analysis.year_filter_check import collapsed_years
from safety_agent.core.exceptions import NoDataError
from safety_agent.faers import (
    DrugEntry,
    DrugScope,
    FrozenFAERSSnapshot,
    ReportRecord,
    SnapshotProvenance,
    SQLiteFAERSSnapshot,
    write_sqlite_snapshot,
)
from safety_agent.normalize.adr import normalize_adr
from safety_agent.openfda.client import CountTerm
from safety_agent.openfda.queries import LiveDrugScope
from safety_agent.report.markdown import render_markdown, signal_table_csv
from safety_agent.signals import (
    ContingencyTable2x2,
    analyze,
    analyze_dataframe,
    evaluate,
)

SETTINGS = settings(max_examples=200, deadline=None)
FEW = settings(max_examples=60, deadline=None)  # the end-to-end ones build a pipeline per example


# ------------------------------------------------------------ a tiny FAERS

@dataclass(frozen=True)
class Rep:
    rid: int
    day: int  # yyyymmdd
    target: bool  # carries the target drug (suspect, characterization 1)
    other: bool  # carries another drug
    reactions: frozenset[str]


_VALUE = r'(?:"(?:\\.|[^"\\])*"|\[[^\]]*\]|\w+|\*)'
_ATOM = re.compile(r'([\w.]+):(' + _VALUE + ')')
_TOKEN = re.compile(r'\(|\)|\bAND\b|\bOR\b|[\w.]+:' + _VALUE)


class FakeFAERS:
    """Duck-typed OpenFDAClient over generated reports (report-level semantics)."""

    TARGET = "atorvastatin"

    def __init__(self, reports):
        self.reports = list(reports)
        self.searches: list[str | None] = []

    # -- evaluation of the engine's own query strings
    def _atom(self, rep: Rep, field: str, value: str) -> bool:
        raw = value.strip('"').replace('\\"', '"')
        if field in (
            "patient.drug.medicinalproduct",
            "patient.drug.openfda.generic_name",
            "patient.drug.activesubstance.activesubstancename",
        ):
            names = ([self.TARGET] if rep.target else []) + (["aspirin"] if rep.other else [])
            return raw.casefold() in names
        if field.startswith("patient.reaction.reactionmeddrapt"):
            return raw.casefold() in rep.reactions
        if field == "receivedate":
            lo, hi = re.match(r"\[(\d+) TO (\d+)\]", value).groups()
            return int(lo) <= rep.day <= int(hi)
        if field == "patient.drug.drugcharacterization":
            return rep.target and value == "1"
        if field.startswith(("patient.patient", "occurcountry", "seriousness", "serious")):
            return False  # demographic and seriousness fields: the generated reports carry none
        raise AssertionError(f"FakeFAERS cannot evaluate {field}:{value}")

    def _eval(self, tokens, rep):
        def parse_or(i):
            left, i = parse_and(i)
            while i < len(tokens) and tokens[i] == "OR":
                right, i = parse_and(i + 1)
                left = left or right
            return left, i

        def parse_and(i):
            left, i = parse_atom(i)
            while i < len(tokens) and tokens[i] == "AND":
                right, i = parse_atom(i + 1)
                left = left and right
            return left, i

        def parse_atom(i):
            if tokens[i] == "(":
                value, i = parse_or(i + 1)
                assert tokens[i] == ")"
                return value, i + 1
            field, value = _ATOM.fullmatch(tokens[i]).groups()
            return self._atom(rep, field, value), i + 1

        value, i = parse_or(0)
        assert i == len(tokens), tokens
        return value

    def _match(self, search):
        if search is None:
            return list(self.reports)
        tokens = _TOKEN.findall(search)
        return [r for r in self.reports if self._eval(tokens, r)]

    async def count_total(self, search=None):
        self.searches.append(search)
        return len(self._match(search))

    async def count_terms(self, field, search=None, *, limit=100):
        if field == "patient.reaction.reactionmeddrapt.exact":
            counts: dict[str, int] = {}
            for rep in self._match(search):
                for term in rep.reactions:
                    counts[term] = counts.get(term, 0) + 1
            ranked = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
            return [CountTerm(t.upper(), n) for t, n in ranked[:limit]]
        if field == "patient.drug.openfda.generic_name.exact":
            n = len(self._match(search))
            return [CountTerm("ATORVASTATIN", n)] if n else []
        return []

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return []


_PTS = ["myalgia", "rhabdomyolysis", "myopathy", "nausea", "headache"]
_STUDY = (20180101, 20211231)
_BACKGROUND = (20150101, 20241231)


def _years(lo, hi):
    return st.integers(lo, hi)


rep_strategy = st.builds(
    lambda target, other, rs, y, m, d: (target, other, frozenset(rs), y * 10000 + m * 100 + d),
    st.booleans(), st.booleans(),
    st.sets(st.sampled_from(_PTS), min_size=1, max_size=3),
    st.integers(2015, 2024), st.integers(1, 12), st.integers(1, 28),
)
reports_strategy = st.lists(rep_strategy, min_size=3, max_size=60).map(
    lambda rows: [Rep(i, day, t, o or not t, rs) for i, (t, o, rs, day) in enumerate(rows)]
)


def _pipeline(client, **kw):
    kw.setdefault("drug_field", "medicinalproduct")
    kw.setdefault("study_date_from", "2018-01-01")
    kw.setdefault("study_date_to", "2021-12-31")
    kw.setdefault("background_date_from", "2015-01-01")
    kw.setdefault("background_date_to", "2024-12-31")
    kw.setdefault("top_pt_count", 0)
    return AnalysisPipeline(openfda=client, llm=None, evidence=None, **kw)


def _run(pipeline, reactions):
    return asyncio.run(pipeline.run("atorvastatin", reactions))


def _inside(rep, window):
    return window[0] <= rep.day <= window[1]


def _brute(reports, pts, study=_STUDY, background=_BACKGROUND):
    """The four cells over one report set, counted straight from the definition."""
    exposed = [r for r in reports if r.target and _inside(r, study)]
    comparators = [r for r in reports if not r.target and _inside(r, background)]
    event = lambda r: bool(r.reactions & set(pts))  # noqa: E731
    a = sum(event(r) for r in exposed)
    b = len(exposed) - a
    c = sum(event(r) for r in comparators)
    d = len(comparators) - c
    return a, b, c, d


# --------------------------------------------------- W2-6 / D1-1 (live cells)

@FEW
@given(reports=reports_strategy)
@example(reports=[  # the drug's own post-window reports with the event: old code put them in c
    Rep(0, 20190601, True, False, frozenset({"myalgia"})),
    Rep(1, 20230601, True, False, frozenset({"myalgia"})),
    Rep(2, 20230701, True, False, frozenset({"myalgia"})),
    Rep(3, 20200601, False, True, frozenset({"myalgia"})),
    Rep(4, 20200701, False, True, frozenset({"nausea"})),
])
def test_W2_6_D1_1_live_cells_are_counted_over_one_report_set(reports):
    """Old code: event/N from the background window, drug from the study window, so
    the drug's own out-of-window reports landed in c and d."""
    fake = FakeFAERS(reports)
    exposed = [r for r in reports if r.target and _inside(r, _STUDY)]
    event_in_background = [r for r in reports if "myalgia" in r.reactions and _inside(r, _BACKGROUND)]
    if not exposed or not event_in_background:
        return
    result = _run(_pipeline(fake), ["myalgia"])
    row = next(r for r in result.signals if r.reaction == "myalgia")
    a, b, c, d = _brute(reports, ["myalgia"])
    # the row keeps the observed cells; a zero cell is corrected only inside the statistics
    assert (row.a, row.b, row.c, row.d) == (a, b, c, d)
    assert row.n == a + b + c + d


@FEW
@given(reports=reports_strategy)
def test_W2_6_the_drugs_out_of_window_reports_belong_to_no_cell(reports):
    fake = FakeFAERS(reports)
    if not any(r.target and _inside(r, _STUDY) for r in reports):
        return
    if not any("myalgia" in r.reactions and _inside(r, _BACKGROUND) for r in reports):
        return
    row = next(r for r in _run(_pipeline(fake), ["myalgia"]).signals if r.reaction == "myalgia")
    outside = sum(1 for r in reports if r.target and not _inside(r, _STUDY))
    universe = sum(1 for r in reports if _inside(r, _BACKGROUND)) - outside_in_background(reports)
    assert row.n == universe
    assert row.n <= sum(1 for r in reports if _inside(r, _BACKGROUND))
    assert outside >= 0


def outside_in_background(reports):
    return sum(1 for r in reports if r.target and _inside(r, _BACKGROUND) and not _inside(r, _STUDY))


@SETTINGS
@given(reports=reports_strategy)
def test_W2_6_the_frozen_snapshots_count_the_same_report_set_as_the_definition(reports, tmp_path_factory):
    provenance = SnapshotProvenance(
        snapshot_id="t", source="t", extracted_at="2026-01-01", deduplication="latest_case_version"
    )

    def record(r: Rep) -> ReportRecord:
        drugs = []
        if r.target:
            drugs.append(DrugEntry("atorvastatin", ("atorvastatin",), "PS"))
        if r.other:
            drugs.append(DrugEntry("aspirin", ("aspirin",), "PS"))
        return ReportRecord(
            primary_id=str(r.rid), case_id=f"c{r.rid}", case_version=1,
            received_date=date(r.day // 10000, r.day // 100 % 100, r.day % 100),
            drugs=tuple(drugs), reactions=tuple(sorted(r.reactions)),
        )

    records = [record(r) for r in reports if r.target or r.other]
    scope = DrugScope(
        names=("atorvastatin",), role_codes=frozenset({"PS"}),
        date_from="2018-01-01", date_to="2021-12-31",
        background_date_from="2015-01-01", background_date_to="2024-12-31",
    )
    memory = FrozenFAERSSnapshot(records, provenance)
    path = write_sqlite_snapshot(records, provenance, tmp_path_factory.mktemp("sq") / "s.sqlite")
    disk = SQLiteFAERSSnapshot.from_path(path)
    kept = [r for r in reports if r.target or r.other]
    a, b, c, d = _brute(kept, ["myalgia"])
    for snapshot in (memory, disk):
        counts = snapshot.contingency(scope, "myalgia")
        assert (counts.joint, counts.drug_total - counts.joint) == (a, b)
        assert counts.event_total - counts.joint == c
        assert counts.grand_total - counts.drug_total - c == d
    pooled = memory.contingency(scope, ["myalgia", "nausea"])
    assert pooled == disk.contingency(scope, ["myalgia", "nausea"])
    a2, *_ = _brute(kept, ["myalgia", "nausea"])
    assert pooled.joint == a2


def test_W2_6_the_universe_n_is_the_report_set_not_the_background():
    universe = LiveUniverse(
        drug_search="d", drug_total=10, background_search="w", grand_total=1000,
        background_drug_search="dw", background_drug_total=40,
    )
    assert universe.n == 1000 - 40 + 10
    assert universe.windows_differ


# ---------------------------------------------------------- E2-14 (Yates)

tables = st.tuples(*[st.integers(1, 3000)] * 4).map(lambda t: ContingencyTable2x2(*map(float, t)))


@SETTINGS
@given(table=tables)
@example(table=ContingencyTable2x2(4.0, 96.0, 400.0, 99500.0))
def test_E2_14_the_signal_flag_follows_the_stated_thresholds_with_yates_chi2(table):
    """Old code read the uncorrected chi2 for the PRR criterion labelled Evans et al. (2001)."""
    metrics = analyze(table)
    criteria = evaluate(metrics).criteria
    cases = int(table.a)
    expected = cases >= criteria.min_cases and (
        metrics.ror.ci95_lower > criteria.ror_ci_lower_gt
        or (metrics.prr.value >= criteria.prr_gte and metrics.chi2_yates.value >= criteria.chi2_gte)
    )
    assert evaluate(metrics).is_signal == expected
    assert metrics.chi2_yates.value <= metrics.chi2.value + 1e-9


def test_E2_14_a_table_that_only_the_uncorrected_chi2_lifts_over_4_is_not_a_signal():
    # PRR >= 2, ROR lower bound <= 1, uncorrected chi2 >= 4 but Yates-corrected < 4
    for a in range(3, 12):
        for b in range(1, 60):
            for c in range(1, 12):
                t = ContingencyTable2x2(float(a), float(b), float(c), 40.0)
                m = analyze(t)
                if m.prr.value >= 2 and m.ror.ci95_lower <= 1 and m.chi2.value >= 4 > m.chi2_yates.value:
                    assert evaluate(m).is_signal is False
                    return
    pytest.fail("no straddling table found")


# --------------------------------------------- statistics: stated properties

@SETTINGS
@given(x=st.integers(1, 200), y=st.integers(1, 200), z=st.integers(1, 200), w=st.integers(1, 200))
def test_stats_an_independent_table_has_ror_and_prr_one(x, y, z, w):
    t = ContingencyTable2x2(float(x * y), float(x * z), float(w * y), float(w * z))
    m = analyze(t)
    assert m.ror.value == pytest.approx(1.0, rel=1e-9)
    assert m.prr.value == pytest.approx(1.0, rel=1e-9)
    assert m.chi2.value == pytest.approx(0.0, abs=1e-6)


@SETTINGS
@given(table=tables)
def test_stats_each_interval_contains_its_estimate(table):
    m = analyze(table)
    for metric in (m.ror, m.prr):
        assert metric.ci95_lower <= metric.value <= metric.ci95_upper


@SETTINGS
@given(table=tables)
def test_stats_swapping_drug_and_comparator_inverts_ror(table):
    swapped = ContingencyTable2x2(table.c, table.d, table.a, table.b)
    m, s = analyze(table).ror, analyze(swapped).ror
    assert s.value == pytest.approx(1.0 / m.value, rel=1e-9)
    assert s.ci95_lower == pytest.approx(1.0 / m.ci95_upper, rel=1e-9)
    assert s.ci95_upper == pytest.approx(1.0 / m.ci95_lower, rel=1e-9)


@SETTINGS
@given(a=st.integers(0, 50), b=st.integers(0, 50), c=st.integers(0, 50), d=st.integers(0, 50))
@example(a=0, b=40, c=9, d=900)
def test_stats_a_zero_cell_is_corrected_named_and_never_infinite(a, b, c, d):
    table = ContingencyTable2x2(float(a), float(b), float(c), float(d))
    if table.n == 0 or (a + b) == 0 or (c + d) == 0 or (a + c) == 0 or (b + d) == 0:
        return  # an empty margin has no table to correct
    m = analyze(table)
    assert m.haldane_anscombe_applied is table.needs_correction
    if table.needs_correction:
        assert (m.table.a, m.table.b, m.table.c, m.table.d) == (a + 0.5, b + 0.5, c + 0.5, d + 0.5)
        with pytest.raises(ValueError):
            analyze(table, correct_zero_cells=False)
    for value in (m.ror.value, m.ror.ci95_lower, m.ror.ci95_upper, m.prr.value, m.chi2.value,
                  m.chi2_yates.value, m.ic.value, m.ic.ic025, m.ebgm.value, m.ebgm.eb05):
        assert math.isfinite(value)


@FEW
@given(rows=st.lists(st.tuples(*[st.integers(0, 40)] * 4), min_size=2, max_size=8), seed=st.integers(0, 1000))
def test_stats_the_batch_panel_does_not_depend_on_row_order(rows, seed):
    import pandas as pd

    rows = [r for r in rows if r[0] + r[1] > 0 and r[2] + r[3] > 0 and r[0] + r[2] > 0 and r[1] + r[3] > 0]
    if len(rows) < 2:
        return
    frame = pd.DataFrame(rows, columns=["a", "b", "c", "d"])
    frame["id"] = range(len(frame))
    shuffled = frame.sample(frac=1.0, random_state=seed)
    one = analyze_dataframe(frame).set_index("id").sort_index()
    two = analyze_dataframe(shuffled).set_index("id").sort_index()
    pd.testing.assert_frame_equal(one, two)


@SETTINGS
@given(k=st.integers(1, 6), dup=st.integers(0, 4), seed=st.integers(0, 10_000))
def test_stats_deduplication_is_explicit_counted_and_order_free(k, dup, seed):
    import random

    provenance = SnapshotProvenance("t", "t", "2026-01-01", "latest_case_version")
    base = ReportRecord("p1", "c1", 1, date(2020, 1, 1), (DrugEntry("a", ("a",), "PS"),), ("x",))
    reports = [replace(base, primary_id=f"p{i}", case_id=f"c{i}") for i in range(k)]
    duplicates = [replace(reports[0], primary_id=f"d{j}", case_version=1) for j in range(dup)]
    mixed = reports + duplicates
    random.Random(seed).shuffle(mixed)
    snapshot = FrozenFAERSSnapshot(mixed, provenance)
    assert len(snapshot.reports) == k
    assert snapshot.reports_received == k + dup
    assert snapshot.duplicates_removed == dup
    ordered = FrozenFAERSSnapshot(reports + duplicates, provenance)
    assert [r.case_id for r in snapshot.reports] == [r.case_id for r in ordered.reports]


# ------------------------------------------------------- W2-4a / D1-4 pooled

@FEW
@given(reports=reports_strategy, pts=st.lists(st.sampled_from(_PTS[:3]), min_size=2, max_size=3, unique=True))
@example(reports=[Rep(0, 20190101, True, False, frozenset({"myalgia"})),
                  Rep(1, 20190201, True, False, frozenset({"myopathy"})),
                  Rep(2, 20200101, False, True, frozenset({"myalgia", "myopathy"}))],
         pts=["myalgia", "myopathy"])
def test_W2_4a_D1_4_several_requested_pts_also_get_one_pooled_report_level_row(reports, pts):
    """Old code: one row per PT only; a broad endpoint was never a row of its own."""
    if not any(r.target and _inside(r, _STUDY) for r in reports):
        return
    if not all(any(pt in r.reactions and _inside(r, _BACKGROUND) for r in reports) for pt in pts):
        return
    result = _run(_pipeline(FakeFAERS(reports)), pts)
    pooled = [r for r in result.signals if r.source == "user-pooled"]
    assert len(pooled) == 1
    a, b, c, d = _brute(reports, pts)
    row = pooled[0]
    assert (row.a, row.b, row.c, row.d) == (a, b, c, d)
    singles = [r for r in result.signals if r.source == "user-specified"]
    assert max(s.a for s in singles) <= row.a  # a report counts once, however many PTs it carries
    assert row.a <= sum(s.a for s in singles)
    assert [r.source for r in result.signals][: len(singles)] == ["user-specified"] * len(singles)


@FEW
@given(case=st.sampled_from(["liver injury", "Liver Injury", "LIVER INJURY", "  liver   injury "]))
def test_W2_4a_liver_injury_is_the_pt_liver_injury_not_dili(case):
    assert normalize_adr(case).normalized == "liver injury"


# ------------------------------------------------------------ W2-5 aliases

_latin = st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=3, max_size=10)


@SETTINGS
@given(name=_latin, aliases=st.lists(_latin, min_size=1, max_size=4, unique=True))
@example(name="osimertinib", aliases=["tagrisso", "azd"])
def test_W2_5_aliases_reach_the_default_generic_name_query(name, aliases):
    """Old code: aliases rode medicinalproduct only, so the default mode dropped them silently."""
    scope = LiveDrugScope(drug_name=name, aliases=tuple(aliases))
    clause = scope.search("openfda_generic")
    assert f'patient.drug.openfda.generic_name:"{name}"' in clause
    for alias in dict.fromkeys(aliases):
        assert f'patient.drug.medicinalproduct:"{alias}"' in clause
    assert scope.search("medicinalproduct").count("medicinalproduct") >= 1


def test_W2_5_a_non_latin_alias_is_named_not_queried():
    scope = LiveDrugScope(drug_name="osimertinib", aliases=("泰瑞沙", "tagrisso"))
    assert scope.unsearchable_aliases == ("泰瑞沙",)
    assert "泰瑞沙" not in scope.search("openfda_generic")


@FEW
@given(reports=reports_strategy)
def test_W2_5_the_matched_generic_names_are_listed_in_the_result(reports):
    if not any(r.target and _inside(r, _STUDY) for r in reports):
        return
    if not any("myalgia" in r.reactions and _inside(r, _BACKGROUND) for r in reports):
        return
    result = _run(_pipeline(FakeFAERS(reports), drug_field="openfda_generic"), ["myalgia"])
    assert result.matched_product_names and result.matched_product_names[0].term == "ATORVASTATIN"


# -------------------------------------------------------------- W2-8 top PTs

_non_adr = st.sampled_from(sorted(NON_ADR_PTS))


@FEW
@given(extra=st.lists(_non_adr, min_size=1, max_size=4, unique=True), n=st.integers(1, 8))
@example(extra=["off label use", "drug ineffective", "death"], n=3)
def test_W2_8_the_automatic_panel_never_contains_non_adr_terms_and_names_them(extra, n):
    """Old code: the 10 most frequent PTs unfiltered; 'off label use' and 'death' became signals."""
    reports = []
    for i in range(n * 3):
        reports.append(Rep(i, 20190101 + i, True, False, frozenset(extra) | {"nausea"}))
    reports += [Rep(100 + i, 20190101 + i, False, True, frozenset({"nausea", "headache"})) for i in range(5)]
    result = _run(_pipeline(FakeFAERS(reports), top_pt_count=5), [])
    panel = {r.reaction for r in result.signals if r.source == "top-pt"}
    assert not any(is_non_adr(term) for term in panel)
    assert set(extra) <= set(result.top_pt_excluded)
    assert "nausea" in panel
    note = " ".join(result.degradation_notes)
    assert all(term in note for term in extra)


def test_W2_8_a_term_the_person_asked_for_is_never_filtered():
    reports = [Rep(i, 20190101 + i, True, False, frozenset({"death", "nausea"})) for i in range(4)]
    reports += [Rep(10 + i, 20190201 + i, False, True, frozenset({"nausea"})) for i in range(6)]
    # "death" is a vocabulary term; the person asked for it, so it stays a requested row
    result = _run(_pipeline(FakeFAERS(reports), top_pt_count=0), ["death"])
    assert [r.reaction for r in result.signals if r.source == "user-specified"] == ["death"]


# ------------------------------------------------------- W2-7 / D1-7 context

@SETTINGS
@given(haldane=st.booleans(), source=st.sampled_from(["openfda_live", "frozen_faers"]))
def test_W2_7_D1_7_the_interpretation_context_carries_the_scope_and_the_zero_cell_flag(haldane, source):
    from safety_agent.analysis.interpret import build_interpretation_context

    row = SignalRow(reaction="myalgia", source="user-specified", a=0.5 if haldane else 5, b=10, c=3, d=100, n=114,
                    haldane_anscombe_applied=haldane, ror=1, ror_ci95_lower=.5, ror_ci95_upper=2, prr=1,
                    prr_ci95_lower=.5, prr_ci95_upper=2, chi2=0, ic=0, ic025=-1, ebgm=1, eb05=.5, is_signal=False)
    scope = {"data_source": source, "study_window": ["2018-01-01", "2021-12-31"]}
    context = build_interpretation_context(
        drug="x", overview=CaseOverview(total_reports=1), signals=[row], label_check=None,
        focus_reactions=["myalgia"], scope=scope, notes=["note"],
    )
    assert context["signal_table"][0]["haldane_anscombe_applied"] is haldane
    assert context["scope"] == scope and context["notes"] == ["note"]


def test_W2_7_the_report_labels_the_bias_as_indication_and_protopathic():
    from safety_agent.report.markdown import _BASE_LIMITATIONS

    text = " ".join(_BASE_LIMITATIONS)
    assert "原病偏倚" in text and "刺激性报告" in text and "masking" in text


# ------------------------------------------------------------------ W2-10

@FEW
@given(reports=reports_strategy, binding=st.booleans())
def test_W2_10_the_live_report_says_counts_are_reports_not_deduplicated_cases(reports, binding):
    if not any(r.target and _inside(r, _STUDY) for r in reports):
        return
    if not any("myalgia" in r.reactions and _inside(r, _BACKGROUND) for r in reports):
        return
    result = _run(_pipeline(FakeFAERS(reports), ps_only=binding), ["myalgia"])
    assert "未按病例去重" in render_markdown(result)


# ------------------------------------------------------------------- D1-5

@FEW
@given(reports=reports_strategy)
@example(reports=[Rep(0, 20190101, True, False, frozenset({"myalgia", "myopathy"})),
                  Rep(1, 20190102, True, False, frozenset({"myalgia"})),
                  Rep(2, 20200101, False, True, frozenset({"myopathy"}))])
def test_D1_5_each_pair_of_requested_events_has_a_co_reporting_count(reports):
    if not any(r.target and _inside(r, _STUDY) for r in reports):
        return
    if not all(any(pt in r.reactions and _inside(r, _BACKGROUND) for r in reports) for pt in ("myalgia", "myopathy")):
        return
    result = _run(_pipeline(FakeFAERS(reports)), ["myalgia", "myopathy"])
    expected = sum(1 for r in reports if r.target and _inside(r, _STUDY) and {"myalgia", "myopathy"} <= r.reactions)
    [overlap] = result.event_overlaps
    assert overlap.reports == expected
    singles = {r.reaction: r.a for r in result.signals if r.source == "user-specified"}
    assert overlap.reports <= min(singles.values())
    assert "共同报告数" in render_markdown(result)


# ------------------------------------------------------------------- D1-3

shares = st.lists(st.integers(20, 400), min_size=4, max_size=18)


@SETTINGS
@given(unfiltered=shares, pct=st.integers(30, 100))
def test_D1_3_a_uniform_filter_flags_no_year(unfiltered, pct):
    years = [str(2008 + i) for i in range(len(unfiltered))]
    full = [CountBucket(term=y, count=n) for y, n in zip(years, unfiltered)]
    kept = [CountBucket(term=y, count=max(1, n * pct // 100)) for y, n in zip(years, unfiltered)]
    # integer rounding can differ by a hair between years; the rule's margin is a factor of two
    assert collapsed_years(kept, full) == []


@SETTINGS
@given(unfiltered=shares, victim=st.integers(0, 17), left=st.integers(0, 3))
@example(unfiltered=[3400, 3600, 3900, 4100], victim=3, left=151 // 100)  # the 2025 = 151 case
def test_D1_3_a_year_the_filter_nearly_empties_is_named(unfiltered, victim, left):
    victim %= len(unfiltered)
    years = [str(2008 + i) for i in range(len(unfiltered))]
    full = [CountBucket(term=y, count=n * 10) for y, n in zip(years, unfiltered)]
    kept = [CountBucket(term=y, count=n * 7) for y, n in zip(years, unfiltered)]
    kept[victim] = CountBucket(term=years[victim], count=left)
    flagged = collapsed_years(kept, full)
    assert [f["year"] for f in flagged] == [years[victim]]
    assert flagged[0]["filtered"] == left and flagged[0]["unfiltered"] == unfiltered[victim] * 10


@FEW
@given(reports=reports_strategy)
def test_D1_3_the_live_overview_carries_the_unfiltered_yearly_counts(reports):
    if not any(r.target and _inside(r, _STUDY) for r in reports):
        return
    if not any("myalgia" in r.reactions and _inside(r, _BACKGROUND) for r in reports):
        return
    result = _run(_pipeline(FakeFAERS(reports)), ["myalgia"])
    assert result.overview.yearly_unfiltered  # the role filter is on by default
    filtered = {b.term: b.count for b in result.overview.yearly}
    for bucket in result.overview.yearly_unfiltered:
        assert bucket.count >= filtered.get(bucket.term, 0)


# ------------------------------------------------------------- empty inputs

@SETTINGS
@given(name=_latin)
def test_empty_drug_ends_as_a_named_no_data_outcome_with_what_was_searched(name):
    async def nothing(search):
        return 0

    scope = LiveDrugScope(drug_name=name, aliases=("zzzalias",))
    message = asyncio.run(explain_empty_scope(nothing, scope, "openfda_generic"))
    assert name in message and "任何报告" in message


@FEW
@given(reports=reports_strategy)
def test_empty_a_pair_with_no_reports_is_not_reported_as_no_signal(reports):
    reports = [r for r in reports if "rhabdomyolysis" not in r.reactions or not r.target]
    reports.append(Rep(999, 20200101, False, True, frozenset({"rhabdomyolysis"})))
    reports.append(Rep(998, 20200101, True, False, frozenset({"nausea"})))
    result = _run(_pipeline(FakeFAERS(reports)), ["rhabdomyolysis"])
    row = next(r for r in result.signals if r.reaction == "rhabdomyolysis")
    assert row.a == 0 and row.haldane_anscombe_applied
    markdown = render_markdown(result)
    assert "无该组合报告" in markdown
    assert "chi2_yates" in signal_table_csv(result)


def test_empty_no_drug_reports_raises_no_data():
    with pytest.raises(NoDataError):
        _run(_pipeline(FakeFAERS([Rep(1, 20200101, False, True, frozenset({"nausea"}))])), ["myalgia"])
