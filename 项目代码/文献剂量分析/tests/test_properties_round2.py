"""Property tests for the round-2 bibliometrics fixes (W3-8..W3-12, E2-15..E2-17).

Each test name carries the finding id; the original failing case is pinned with
``@example``. Run on the pre-fix code, every one of them fails (the reason is
named in the docstring).
"""

from __future__ import annotations

import json
import math
import random
from unittest import mock
from decimal import Decimal

import networkx as nx
import pandas as pd
import pytest
from hypothesis import example, given, settings, strategies as st

from bibliometric.analysis import burst_detector, network_analyzer, statistics
from bibliometric.analysis.frontier_detector import _recent_share_ratio
from bibliometric.config import Config
from bibliometric.insight.number_check import (
    SeenNumbers,
    check_narrative_numbers,
    number_tokens,
    unsupported_numbers,
)
from bibliometric.pubmed import connector as connector_module
from bibliometric.pubmed import search_strategy

from test_search_visibility import FakePubMed

SETTINGS = settings(max_examples=200, deadline=None)


def _config(**changes) -> Config:
    config = Config()
    config.rate_limit = 10_000.0
    for key, value in changes.items():
        setattr(config, key, value)
    return config


# ------------------------------------------------------------------ W3-8

_census = st.dictionaries(
    st.integers(1950, 2026), st.integers(1, 400), min_size=1, max_size=40
)


@SETTINGS
@given(census=_census, budget=st.integers(20, 5000))
@example(census={1990: 1000, 2025: 47213}, budget=10)  # the 48,213-record case, cut to 10
def test_W3_8_the_cut_is_stratified_by_year_and_every_year_is_stated(census, budget):
    """Old code: the first ``budget`` ids in relevance order (the oldest year here) and no census."""
    conn = FakePubMed(_config(), census)
    pmids = conn.search("topic", max_results=budget)
    meta = conn.last_search
    total = sum(census.values())

    assert meta["total_found"] == total
    assert meta["truncated"] is (total > budget)
    assert len(pmids) == len(set(pmids))
    assert meta["retrieved"] == len(pmids) == min(total, budget)
    if total <= budget:
        assert meta["sampling_rule"] == "complete"
        return
    # the census is exact and the sample follows it year by year
    assert {int(y): n for y, n in meta["year_census"].items()} == census
    quota = {int(y): n for y, n in meta["allocation"].items()}
    assert sum(quota.values()) == budget
    for year, n in census.items():
        share = budget * n / total
        assert math.floor(share) <= quota[year] <= math.ceil(share)
        assert quota[year] <= n
    by_year: dict[int, int] = {}
    for pmid in pmids:
        by_year[int(pmid[:4])] = by_year.get(int(pmid[:4]), 0) + 1
    assert by_year == {y: q for y, q in quota.items() if q}
    assert "year_stratified" in meta["sampling_rule"]


@SETTINGS
@given(census=_census, budget=st.integers(1, 6000))
def test_W3_8_allocation_sums_to_the_bound_and_never_exceeds_a_year(census, budget):
    quota = connector_module.allocate_by_year(census, budget)
    total = sum(census.values())
    assert sum(quota.values()) == min(budget, total)
    assert all(0 <= quota[y] <= census[y] for y in census)


@SETTINGS
@given(per_year=st.dictionaries(st.integers(2000, 2010), st.integers(1, 30), min_size=1, max_size=5),
       lo=st.integers(2000, 2010), hi=st.integers(2000, 2010))
def test_W3_8_a_date_bounded_census_stays_inside_the_bounds(per_year, lo, hi):
    lo, hi = min(lo, hi), max(lo, hi)
    conn = FakePubMed(_config(), per_year)
    conn.search("topic", date_from=str(lo), date_to=str(hi), max_results=5)
    inside = {y: n for y, n in per_year.items() if lo <= y <= hi}
    assert {int(y): n for y, n in conn.last_search["year_census"].items()} == (
        inside if sum(inside.values()) > 5 else {}
    )
    assert conn.last_search["total_found"] == sum(inside.values())


@SETTINGS
@given(attempts=st.integers(1, 5))
def test_W3_8_a_failing_request_is_retried_a_bounded_number_of_times(attempts):
    import requests

    conn = connector_module.PubMedConnector(_config(max_retries=attempts, retry_delay=0.0))
    calls = []

    class Session:
        def get(self, *a, **k):
            calls.append(1)
            raise requests.ConnectionError("down")

    conn.session = Session()
    with mock.patch.object(connector_module.time, "sleep", lambda s: None):
        with pytest.raises(requests.ConnectionError):
            conn._request_with_retry("http://x", {})
    assert len(calls) == attempts


@SETTINGS
@given(n_batches=st.integers(1, 8), failing=st.sets(st.integers(0, 7)))
def test_W3_8_lost_batches_are_counted_and_the_rest_is_kept(n_batches, failing):
    import requests

    failing = {i for i in failing if i < n_batches}
    conn = connector_module.PubMedConnector(_config(batch_size=2))
    pmids = [str(i) for i in range(n_batches * 2)]

    def fetch(idx, chunk, total):
        if idx in failing:
            raise requests.ConnectionError("lost")
        return idx, f"<batch>{idx}</batch>"

    conn._fetch_batch = fetch
    if len(failing) == n_batches:
        with pytest.raises(RuntimeError):
            conn.fetch_details(pmids)
        return
    out = conn.fetch_details(pmids)
    assert len(out) == n_batches - len(failing)
    assert conn.last_fetch["failed_batches"] == len(failing)
    assert conn.last_fetch["failed_records"] == 2 * len(failing)


def _corpus(total, analysed, bound, rule, lost):
    return {"total_found": total, "analysed": analysed, "max_records": bound,
            "truncated": total > bound, "sampling_rule": rule, "fetch_failed_records": lost}


@SETTINGS
@given(total=st.integers(1, 10**6), analysed=st.integers(0, 5000), bound=st.integers(20, 5000),
       lost=st.integers(0, 100), lang=st.sampled_from(["en", "zh"]))
@example(total=48213, analysed=1000, bound=1000, lost=0, lang="en")
def test_W3_8_every_trend_note_states_the_analysed_count_against_the_total(total, analysed, bound, lost, lang):
    """Old code: the trend note never said how many of the matched records were analysed."""
    corpus = _corpus(total, analysed, bound, "year_stratified_proportional_relevance_within_year", lost)
    stats = statistics.compute_statistics([{"year": "2020"}], corpus=corpus)
    note = statistics.trend_coverage_note(stats, lang)
    assert f"{total:,}" in note and f"{analysed:,}" in note
    if total > bound:
        assert "year_census.csv" in note
    if lost:
        assert f"{lost:,}" in note


def _ledger(corpus):
    import evimed_runner

    class P:
        stats = {}
        search_strategy = {}

    P.corpus = corpus
    return evimed_runner._module_ledger(P(), True)["corpus"]


@SETTINGS
@given(total=st.integers(1, 10**6), analysed=st.integers(1, 5000), bound=st.integers(20, 5000), lost=st.integers(0, 50))
def test_W3_8_a_cut_or_lossy_corpus_is_a_degraded_ledger_entry(total, analysed, bound, lost):
    entry = _ledger(_corpus(total, analysed, bound, "year_stratified_proportional_relevance_within_year", lost))
    if total > bound or lost:
        assert entry["status"] == "degraded"
        if total > bound:
            assert f"{total:,}" in entry["reason"]
    else:
        assert entry["status"] == "ok"


def test_W3_8_a_missing_corpus_record_is_skipped_never_ok():
    assert _ledger({})["status"] == "skipped"


def test_W3_8_the_default_bound_is_a_configuration_key():
    assert Config().max_records == 5000
    assert Config(max_records=123).max_records == 123


# ----------------------------------------------------------------- W3-12

@SETTINGS
@given(topic=st.text(alphabet="abcdefghij klm", min_size=1, max_size=30).filter(lambda t: t.strip()),
       found=st.integers(0, 50))
@example(topic="semaglutide misspelt", found=0)
def test_W3_12_an_empty_corpus_is_a_named_outcome_with_what_was_searched(topic, found, tmp_path_factory):
    """Old code: ``bibliometric_report_missing`` with no query and no count."""
    import evimed_runner

    out = tmp_path_factory.mktemp("w312")

    class Cfg:
        output_dir = out

    class Pipeline:
        def __init__(self, **kw):
            self.articles = []
            self.date_from, self.date_to = kw["date_from"], kw["date_to"]
            self.search_strategy = {"formal_query": '("x"[Title/Abstract])'}
            self.search_meta = {"total_found": found, "retrieved": found}

        def run(self):
            pass

    import bibliometric.config as cfg_mod
    import bibliometric.pipeline as pipe_mod

    orig = (cfg_mod.load_config, pipe_mod.AnalysisPipeline)
    cfg_mod.load_config = lambda output_dir: Cfg()
    pipe_mod.AnalysisPipeline = Pipeline
    try:
        request = out / "request.json"
        request.write_text(json.dumps({"topic": topic, "maxRecords": 20}), encoding="utf-8")
        assert evimed_runner.run(request, out) == 1
    finally:
        cfg_mod.load_config, pipe_mod.AnalysisPipeline = orig
    result = json.loads((out / "result.json").read_text(encoding="utf-8"))
    assert result["errorCode"] == "bibliometric_no_records"
    assert result["errorDetail"]["searched"]["formalQuery"] == '("x"[Title/Abstract])'
    assert result["errorDetail"]["searched"]["totalFound"] == found
    assert topic.strip() in result["error"]


# ----------------------------------------------------------------- W3-10

_words = st.text(alphabet="abcdefghijklmnopqrstuvwxyz", min_size=4, max_size=10).filter(
    lambda w: w not in {"with", "among", "versus", "effect", "effects", "impact", "impacts",
                        "role", "roles", "association", "relationship", "between"}
)


@SETTINGS
@given(phrases=st.lists(_words, min_size=2, max_size=7, unique=True))
@example(phrases=["microbiota", "depression", "adolescents"])  # the third concept used to vanish
def test_W3_10_every_concept_block_of_the_topic_is_kept(phrases):
    """Old code: ``[:2]`` kept two blocks, dropping population/setting/outcome silently."""
    blocks = search_strategy._split_query_into_concepts(" AND ".join(phrases))
    assert blocks == phrases


@SETTINGS
@given(phrases=st.lists(_words, min_size=3, max_size=6, unique=True), quoted=_words)
def test_W3_10_quoted_phrases_do_not_displace_other_concepts(phrases, quoted):
    blocks = search_strategy._split_query_into_concepts(f'"{quoted}" ' + " AND ".join(phrases))
    assert quoted in blocks and all(p in blocks for p in phrases)


# ------------------------------------------------------- W3-11 / E2-17 seed

class _RecordingLouvain:
    def __init__(self):
        self.kwargs = []

    def best_partition(self, G, weight="weight", **kw):
        self.kwargs.append(kw)
        return {n: i % 2 for i, n in enumerate(G.nodes())}


@SETTINGS
@given(edges=st.lists(st.tuples(st.integers(0, 8), st.integers(0, 8), st.integers(1, 9)), min_size=3, max_size=20))
def test_W3_11_E2_17_louvain_is_seeded_and_the_seed_is_recorded(edges):
    """Old code: ``best_partition(G, weight='weight')`` with no random_state."""
    fake = _RecordingLouvain()
    frame = pd.DataFrame(
        [{"source": f"n{a}", "target": f"n{b}", "weight": w, "source_freq": 5, "target_freq": 5}
         for a, b, w in edges if a != b]
    )
    if frame.empty:
        return
    with mock.patch.object(network_analyzer, "community_louvain", fake, create=True), \
            mock.patch.object(network_analyzer, "HAS_LOUVAIN", True):
        result = network_analyzer._analyze_single_network(frame, 50)
    if result["node_count"] >= 3:
        assert fake.kwargs and all(k.get("random_state") == network_analyzer.LOUVAIN_RANDOM_STATE for k in fake.kwargs)
    assert result["scope"]["louvain_random_state"] == network_analyzer.LOUVAIN_RANDOM_STATE


# ------------------------------------------------------------------ E2-16b

def _two_cluster_graph(weights):
    G = nx.Graph()
    a, b = ["a0", "a1", "a2"], ["b0", "b1", "b2"]
    pairs = [(a[0], a[1]), (a[1], a[2]), (a[0], a[2]), (b[0], b[1]), (b[1], b[2]), (b[0], b[2]), (a[2], b[0])]
    for (u, v), w in zip(pairs, weights):
        G.add_edge(u, v, weight=w)
    return G, {0: a, 1: b}


@SETTINGS
@given(weights=st.lists(st.integers(1, 20), min_size=7, max_size=7), scale=st.integers(2, 50))
@example(weights=[1, 1, 1, 1, 1, 1, 1], scale=10)
def test_E2_16b_silhouette_is_independent_of_the_weight_unit_and_in_range(weights, scale):
    """Old code: 1/weight distances and a constant 2.0 for non-edges changed with the weight unit."""
    G, clusters = _two_cluster_graph(weights)
    s1 = network_analyzer._compute_silhouette(G, clusters)
    G2, _ = _two_cluster_graph([w * scale for w in weights])
    s2 = network_analyzer._compute_silhouette(G2, clusters)
    assert -1.0 <= s1 <= 1.0
    assert s1 == pytest.approx(s2, abs=1e-9)


@SETTINGS
@given(weights=st.lists(st.integers(1, 20), min_size=7, max_size=7), seed=st.integers(0, 10**6))
def test_E2_16b_silhouette_does_not_depend_on_node_or_edge_order(weights, seed):
    G, clusters = _two_cluster_graph(weights)
    rng = random.Random(seed)
    edges = list(G.edges(data=True))
    rng.shuffle(edges)
    H = nx.Graph()
    nodes = list(G.nodes())
    rng.shuffle(nodes)
    H.add_nodes_from(nodes)
    H.add_edges_from((u, v, d) for u, v, d in edges)
    assert network_analyzer._compute_silhouette(H, clusters) == pytest.approx(
        network_analyzer._compute_silhouette(G, clusters), abs=1e-9)


def test_E2_16b_an_undefined_silhouette_is_none_and_is_worded_as_undefined():
    G = nx.Graph([("a", "b"), ("b", "c"), ("a", "c")])
    assert network_analyzer._compute_silhouette(G, {0: ["a", "b", "c"]}) is None
    assert network_analyzer.silhouette_text({"silhouette": None}) == "undefined"
    assert network_analyzer.silhouette_text({"silhouette": None}, "zh") == "未定义"


# ----------------------------------------------------- E2-15 / W3-11 bursts

def _articles(per_year_terms):
    out = []
    for year, terms in per_year_terms.items():
        for kws in terms:
            out.append({"year": str(year), "keywords_merged": list(kws)})
    return out


@SETTINGS
@given(first=st.integers(1990, 2015), gap=st.integers(2, 8))
@example(first=2000, gap=4)
def test_W3_11_burst_years_are_every_calendar_year_including_empty_ones(first, gap, tmp_path_factory):
    """Old code: ``sorted(year_term_freq)`` skipped a year with no records."""
    out = tmp_path_factory.mktemp("burst")
    articles = _articles({first: [["t"]] * 4, first + gap: [["t"]] * 4})
    result = burst_detector.detect_bursts(articles, str(out), min_freq=1)
    assert result["years"] == [str(y) for y in range(first, first + gap + 1)]


def test_E2_15_burst_strength_is_the_kleinberg_weight_not_the_count():
    """Old code: strength = the sum of counts in the burst (25 here, for both terms)."""
    freqs = [1, 1, 1, 8, 9, 8, 1, 1, 1]
    years = [str(2000 + i) for i in range(9)]
    common = burst_detector._kleinberg_burst(freqs, [1000] * 9, years)
    rare = burst_detector._kleinberg_burst(freqs, [40] * 9, years)
    assert common and rare
    assert common[0]["frequency_in_burst"] == rare[0]["frequency_in_burst"] == 25
    assert common[0]["burst_strength"] != 25 and rare[0]["burst_strength"] != 25
    # the same counts against different backgrounds are different bursts; a count sum cannot tell
    assert common[0]["burst_strength"] != rare[0]["burst_strength"]


@SETTINGS
@given(freqs=st.lists(st.integers(0, 30), min_size=3, max_size=14),
       base=st.integers(30, 500))
def test_E2_15_burst_weights_are_non_negative_and_ranked_on_the_weight(freqs, base):
    years = [str(2000 + i) for i in range(len(freqs))]
    bursts = burst_detector._kleinberg_burst(freqs, [max(base, f) for f in freqs], years)
    for b in bursts:
        assert b["burst_strength"] >= -1e-9
        assert 0 <= b["frequency_in_burst"] <= sum(freqs)
        assert b["duration"] >= 1


@SETTINGS
@given(seed=st.integers(0, 10**6))
def test_W3_11_burst_ranking_does_not_depend_on_record_order(seed, tmp_path_factory):
    rng = random.Random(seed)
    arts = _articles({2000 + i: [["a", "b"]] * (1 + (i * 7) % 5) + [["a"]] * (i % 3) for i in range(10)})
    shuffled = arts[:]
    rng.shuffle(shuffled)
    d1, d2 = tmp_path_factory.mktemp("b1"), tmp_path_factory.mktemp("b2")
    r1 = burst_detector.detect_bursts(arts, str(d1), min_freq=1)["burst_terms"]
    r2 = burst_detector.detect_bursts(shuffled, str(d2), min_freq=1)["burst_terms"]
    pd.testing.assert_frame_equal(r1.reset_index(drop=True), r2.reset_index(drop=True))


# ----------------------------------------------------------------- E2-16a

@SETTINGS
@given(per_year=st.lists(st.integers(1, 40), min_size=4, max_size=12))
@example(per_year=[1, 2, 4, 8, 16, 32])
def test_E2_16a_a_keyword_in_every_record_follows_the_corpus_exactly(per_year):
    """Old code: recent/total = the corpus's own recent share (< 1), read as growth."""
    arts = [{"year": str(2000 + i), "keywords_merged": ["all"]} for i, n in enumerate(per_year) for _ in range(n)]
    cutoff = str(2000 + len(per_year) - 3)
    ratio = _recent_share_ratio(arts, cutoff)
    assert ratio["all"] == pytest.approx(1.0)


@SETTINGS
@given(per_year=st.lists(st.integers(3, 30), min_size=4, max_size=10))
def test_E2_16a_a_keyword_only_in_the_recent_period_exceeds_the_corpus_share(per_year):
    arts = []
    for i, n in enumerate(per_year):
        arts += [{"year": str(2000 + i), "keywords_merged": ["old"]} for _ in range(n)]
    cutoff = str(2000 + len(per_year) - 3)
    arts += [{"year": str(2000 + len(per_year) - 1), "keywords_merged": ["new"]} for _ in range(3)]
    ratio = _recent_share_ratio(arts, cutoff)
    assert ratio["new"] > 1.0 and ratio["new"] > ratio["old"]


# ------------------------------------------------------------------ W3-9

@SETTINGS
@given(shown=st.lists(st.integers(0, 10**5), min_size=1, max_size=10),
       invented=st.integers(10**6, 10**7))
@example(shown=[1000, 48213], invented=5000000)
def test_W3_9_a_number_the_model_was_not_given_is_found_and_rewritten_once(shown, invented):
    """Old code: no comparison of narrative numbers with the data existed."""
    shown_text = "Counts: " + ", ".join(f"{n:,}" for n in shown)
    text = f"There were {shown[0]:,} records. About {invented:,} authors took part."
    calls = []

    def rewrite(sentences):
        calls.append(list(sentences))
        return ["Many authors took part."] * len(sentences)

    out, record = check_narrative_numbers({"results_authors": text}, shown_text, rewrite)
    assert len(calls) == 1  # once
    assert record["unsupported_sentences"] == 1 and record["rewritten"] == 1 and not record["unresolved"]
    assert f"{invented:,}" not in out["results_authors"]
    assert f"{shown[0]:,} records" in out["results_authors"]


@SETTINGS
@given(shown=st.lists(st.integers(0, 10**5), min_size=1, max_size=10))
def test_W3_9_supported_numbers_never_trigger_a_rewrite(shown):
    shown_text = "Values: " + "; ".join(str(n) for n in shown)
    text = " ".join(f"The count was {n:,}." for n in shown)
    out, record = check_narrative_numbers({"s": text}, shown_text, lambda s: pytest.fail("no rewrite expected"))
    assert out == {"s": text} and record["unsupported_sentences"] == 0


@SETTINGS
@given(invented=st.integers(10**6, 10**7), has_rewriter=st.booleans())
def test_W3_9_a_failed_rewrite_leaves_the_sentence_and_labels_it(invented, has_rewriter):
    """The check labels; it never withholds or deletes."""
    text = f"The share was {invented:,} units."

    def failing(sentences):
        raise RuntimeError("model down")

    out, record = check_narrative_numbers({"s": text}, "1 2 3", failing if has_rewriter else None)
    assert out == {"s": text}
    assert record["unresolved"] == [{"section": "s", "numbers": [f"{invented:,}"]}]


@SETTINGS
@given(value=st.decimals(min_value=Decimal("0.001"), max_value=Decimal("1000"), places=4, allow_nan=False, allow_infinity=False),
       decimals=st.integers(1, 3))
def test_W3_9_a_rounded_display_value_is_supported(value, decimals):
    shown = f"ratio={value}"
    rounded = f"{value:.{decimals}f}"
    assert not unsupported_numbers(f"It was {rounded}.", SeenNumbers(shown))
    assert number_tokens("62.5% of 1,234") == ["62.5%", "1,234"]


# ----------------------------------------------- missing is not zero (stats)

_record = st.fixed_dictionaries({
    "year": st.sampled_from(["", "2019", "2020", "2021"]),
    "authors_normalized": st.lists(st.sampled_from(["A", "B", "C"]), max_size=3, unique=True),
    "keywords_merged": st.lists(st.sampled_from(["k1", "k2"]), max_size=2, unique=True),
    "countries": st.lists(st.sampled_from(["CN", "US"]), max_size=2, unique=True),
    "institutions": st.lists(st.sampled_from(["I1", "I2"]), max_size=2, unique=True),
    "journal": st.sampled_from([{}, {"title": "J1"}, {"title": "J2"}]),
})


@SETTINGS
@given(records=st.lists(_record, min_size=0, max_size=30))
@example(records=[{"year": "", "authors_normalized": [], "keywords_merged": [], "countries": [], "institutions": [], "journal": {}}])
def test_W3_8_year_totals_plus_missing_years_equal_the_analysed_count(records):
    """Old code: records without a year vanished from the trend with no count of them."""
    stats = statistics.compute_statistics(records)
    assert int(stats["year_trend"]["count"].sum()) + stats["trend_coverage"]["year_missing"] == len(records)
    assert stats["missing_counts"]["year"] == stats["trend_coverage"]["year_missing"]


@SETTINGS
@given(records=st.lists(_record, min_size=0, max_size=30))
def test_W3_8_displayed_counts_equal_the_counts_recomputed_from_the_records(records):
    stats = statistics.compute_statistics(records)
    for field, key in [("authors_normalized", "top_authors"), ("countries", "top_countries"),
                       ("institutions", "top_institutions"), ("keywords_merged", "top_keywords")]:
        expected: dict[str, int] = {}
        for r in records:
            for item in r[field]:
                expected[item] = expected.get(item, 0) + 1
        frame = stats[key]
        shown = dict(zip(frame[field], frame["count"])) if len(frame) else {}
        assert shown == {k: v for k, v in expected.items() if k in shown}
        assert sum(shown.values()) <= sum(expected.values())
        # the missing count is the records with no value, never a zero row
        assert stats["missing_counts"][{"authors_normalized": "authors", "countries": "countries",
                                        "institutions": "institutions", "keywords_merged": "keywords"}[field]] == \
            sum(1 for r in records if not r[field])


@SETTINGS
@given(seed=st.integers(0, 10**6), n=st.integers(6, 40))
def test_W3_8_network_measures_do_not_depend_on_record_order(seed, n):
    from bibliometric.analysis.matrix_builder import build_matrices

    rng = random.Random(seed)
    pool = ["k%d" % i for i in range(8)]
    arts = [{"keywords_merged": rng.sample(pool, rng.randint(1, 4)), "authors_normalized": [],
             "institutions": [], "countries": []} for _ in range(n)]
    shuffled = arts[:]
    rng.shuffle(shuffled)

    def measures(records):
        m = build_matrices(records)["keyword_cooccurrence"]
        if m.empty:
            return {}
        c = network_analyzer._compute_centrality(network_analyzer._build_graph(m, 50))
        return {k: tuple(v.values()) for k, v in sorted(c.items())}

    assert measures(arts) == measures(shuffled)


# ------------------------------------------- the standalone service's search

@SETTINGS
@given(found=st.lists(st.integers(1, 10**6), min_size=0, max_size=30, unique=True),
       internal=st.lists(st.integers(1, 10**6), min_size=1, max_size=30, unique=True),
       bound=st.integers(20, 40))
@example(found=[1, 2, 3], internal=[3, 9], bound=20)
def test_W3_8_internal_pmids_come_first_are_counted_and_respect_the_bound(found, internal, bound, tmp_path_factory):
    """The standalone service overrode the search step and called ``_save_metadata`` with
    one argument (a TypeError). The internal-database priority now lives in the pipeline."""
    from bibliometric.pipeline import AnalysisPipeline

    out = tmp_path_factory.mktemp("internal")
    pipeline = AnalysisPipeline(Config(output_dir=out), query="q", max_records=bound,
                                extra_pmids=tuple(str(i) for i in internal))
    pmids = [str(i) for i in found]
    meta = {"total_found": len(found), "retrieved": len(found), "truncated": False}
    merged = pipeline._with_internal_pmids(pmids, meta)
    added = [str(i) for i in internal if str(i) not in set(pmids)]
    assert merged == (added + pmids)[:bound]
    assert len(merged) <= bound and len(set(merged)) == len(merged)
    assert meta["internal_pmids_added"] == len(added)
    assert meta["total_found"] == len(found) + len(added)
    pipeline.articles = [{"pmid": p} for p in merged]
    pipeline._save_metadata(meta, len(merged))  # the call the service path now reaches
    assert pipeline.corpus["total_found"] == len(found) + len(added)
