"""The 2026-12-10 review's findings, integrated onto the mainline engine.

H3 (union exposure set), H2 (PT categories and clinical signals), M3 (the
target's own products and case-split indications), M4 (label-check spelling and
truncation), M5 (brand name to ingredient), M9 (an honest module ledger) and L2
(machine-readable CSV counts). Each finding has a counter-example (the input
that broke it) and, where the rule is general, a Hypothesis property. No test
reaches the network: every openFDA and LLM answer is a stub.
"""

from __future__ import annotations

import io
import json

import pytest
from hypothesis import given, settings, strategies as st

from safety_agent.analysis.models import CountBucket, SignalRow
from safety_agent.analysis.overview import merge_case_insensitive
from safety_agent.analysis.pipeline import AnalysisPipeline, _focus_reactions, _row_category
from safety_agent.analysis.runner import effective_scope, module_ledger
from safety_agent.analysis.top_pt_filter import (
    CATEGORY_LABELS_ZH,
    NON_REACTION_CATEGORIES,
    PT_CATEGORIES_PATH,
    REACTION,
    is_non_adr,
    load_pt_categories,
    pt_category,
)
from safety_agent.evidence.label_check import (
    LabelCheckReport,
    LabelCheckResult,
    _collect_sections,
    _LLMCheckOutput,
    check_label_coverage,
)
from safety_agent.evidence.models import EvidenceLayerResult
from safety_agent.normalize.drugs import normalize_drug
from safety_agent.normalize.vocabulary import american_variants, spelling_variants
from safety_agent.openfda.client import CountTerm, DrugLabel
from safety_agent.openfda.queries import (
    DRUG_FIELD_ACTIVESUBSTANCE,
    DRUG_FIELD_MEDICINALPRODUCT,
    DRUG_FIELD_OPENFDA_GENERIC,
    DRUG_FIELD_UNION,
    FIELD_DRUG_EXACT,
    LIVE_DRUG_FIELDS,
    LiveDrugScope,
    drug_clause,
)
from safety_agent.report.markdown import _plain_int, render_markdown, signal_table_csv


def _label(brands, generics, **sections) -> DrugLabel:
    base = dict(
        set_id="set-1", effective_time=None, brand_names=tuple(brands),
        generic_names=tuple(generics), boxed_warning=(), adverse_reactions=(),
        warnings=(), warnings_and_cautions=(),
    )
    base.update({key: tuple(value) for key, value in sections.items()})
    return DrugLabel(**base)


def _result(**overrides):
    from test_report import _result as report_result

    return report_result(**overrides)


def _row(reaction: str, *, is_signal: bool = True, source: str = "top-pt", **overrides) -> SignalRow:
    values = dict(
        reaction=reaction, source=source, a=10, b=90, c=20, d=1880, n=2000,
        haldane_anscombe_applied=False, ror=10.4, ror_ci95_lower=4.7, ror_ci95_upper=23.0,
        prr=9.5, prr_ci95_lower=4.6, prr_ci95_upper=19.8, chi2=51.5, ic=2.7, ic025=1.7,
        ebgm=6.4, eb05=3.4, is_signal=is_signal, pt_category=pt_category(reaction),
    )
    values.update(overrides)
    return SignalRow(**values)


# --------------------------------------------------------------------- H3

def test_the_default_exposure_set_is_the_union_of_three_name_fields():
    scope = LiveDrugScope(drug_name="atorvastatin")
    union = scope.search()
    for field in LIVE_DRUG_FIELDS:
        assert drug_clause("atorvastatin", field=field) in union
    assert " OR " in union


def test_aliases_ride_the_product_name_field_only():
    scope = LiveDrugScope(drug_name="darolutamide", aliases=("Nubeqa", "ODM-201"))
    union = scope.search(DRUG_FIELD_UNION)
    assert drug_clause("Nubeqa", field=DRUG_FIELD_MEDICINALPRODUCT) in union
    assert drug_clause("Nubeqa", field=DRUG_FIELD_OPENFDA_GENERIC) not in union
    assert drug_clause("Nubeqa", field=DRUG_FIELD_ACTIVESUBSTANCE) not in union
    # coverage of one field counts that field alone: no alias spill-over
    coverage = scope.coverage_searches()
    assert "medicinalproduct" not in coverage[DRUG_FIELD_OPENFDA_GENERIC]
    assert set(coverage) == {*LIVE_DRUG_FIELDS, DRUG_FIELD_UNION}


_LATIN_NAMES = st.from_regex(r"[a-z]{4,12}( [a-z]{3,8})?", fullmatch=True)


@settings(max_examples=60, deadline=None)
@given(name=_LATIN_NAMES, aliases=st.lists(_LATIN_NAMES, max_size=3), roles=st.booleans())
def test_property_every_single_field_search_is_inside_the_union(name, aliases, roles):
    """Whatever the name, aliases and role filter, the union is a superset query:
    each field's clauses appear in it and the same filters apply to both."""
    scope = LiveDrugScope(
        drug_name=name, aliases=tuple(aliases),
        role_codes=frozenset({"PS"}) if roles else None,
    )
    union = scope.search(DRUG_FIELD_UNION)
    for field in LIVE_DRUG_FIELDS:
        for each in scope.names(field):
            assert drug_clause(each, field=field) in union
    for _, clause in scope.filters():
        assert clause in union


class _CoverageOpenFDA:
    """generic_name catches 40 reports, activesubstance 70, product name 90; union 100."""

    async def count_total(self, search=None):
        if search is None:
            return 50_000
        if "reactionmeddrapt" in search:
            return 8 if "medicinalproduct" in search else 400
        if " OR " in search:
            return 100
        if "openfda.generic_name" in search:
            return 40
        if "activesubstance" in search:
            return 70
        if "medicinalproduct" in search:
            return 90
        return 0

    async def count_terms(self, field, search=None, *, limit=100):
        if field == "patient.reaction.reactionmeddrapt.exact":
            return [CountTerm("Myalgia", 8)]
        return [CountTerm("us", 10)]

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return []


async def test_coverage_is_recorded_and_no_field_falls_back_to_another():
    result = await AnalysisPipeline(
        openfda=_CoverageOpenFDA(), llm=None, evidence=None, top_pt_count=1
    ).run("atorvastatin", ["myalgia"])
    assert result.drug_field_used == DRUG_FIELD_UNION
    assert result.overview.total_reports == 100
    assert result.drug_coverage == {
        "fields": {"openfda_generic": 40, "activesubstance": 70, "medicinalproduct": 90},
        "union": 100,
    }
    assert any("40.0%" in note and "并集" in note for note in result.degradation_notes)
    assert not any("已回退" in note for note in result.degradation_notes)
    assert effective_scope(result)["drugCoverage"]["union"] == 100
    assert "union:100" in signal_table_csv(result)
    assert "药名暴露集" in render_markdown(result)


# --------------------------------------------------------------------- H2

def test_the_shipped_table_is_closed_and_valid():
    document = json.loads(PT_CATEGORIES_PATH.read_text(encoding="utf-8"))
    assert set(document["categories"]) == set(NON_REACTION_CATEGORIES)
    table = load_pt_categories()
    assert table and set(table.values()) <= set(NON_REACTION_CATEGORIES)
    assert all(term == " ".join(term.casefold().split()) for term in table)
    assert set(CATEGORY_LABELS_ZH) == {REACTION, *NON_REACTION_CATEGORIES}


@pytest.mark.parametrize(
    "reaction",
    [
        # Textbook drug-caused reactions the first draft of the table hid (d5b6c4a42):
        "bladder cancer",  # pioglitazone
        "thyroid cancer",  # GLP-1 receptor agonists
        "squamous cell carcinoma of skin",  # hydrochlorothiazide
        "prostate cancer",  # testosterone
        "sudden cardiac death",  # QT-prolonging drugs
        "completed suicide",
        "congenital anomaly",  # teratogens
        "drug dependence",  # gabapentinoids
        "drug interaction",
        "rhabdomyolysis",
        "myalgia",
    ],
)
def test_a_reaction_a_drug_can_cause_is_never_filed_as_a_non_reaction(reaction):
    assert pt_category(reaction) == REACTION
    assert not is_non_adr(reaction)


@pytest.mark.parametrize(
    "term, category",
    [
        ("off label use", "use_issue"),
        ("drug ineffective", "lack_of_efficacy"),
        ("death", "outcome"),
        ("disease progression", "disease_course"),
        ("product quality issue", "product_issue"),
        ("dose omission", "medication_error"),  # mainline's closed list is kept
        ("underlying disease", "disease_course"),
        ("Off Label  Use", "use_issue"),  # case and spacing never decide
    ],
)
def test_non_reaction_terms_have_their_category(term, category):
    assert pt_category(term) == category


def test_mainline_non_adr_terms_are_all_in_the_table():
    mainline = {
        "off label use", "product use in unapproved indication", "product use issue",
        "intentional product misuse", "intentional product use issue", "incorrect dose administered",
        "inappropriate schedule of product administration", "wrong technique in product usage process",
        "product dose omission issue", "dose omission", "drug dose omission", "medication error",
        "incorrect route of product administration", "product administration error", "no adverse event",
        "drug ineffective", "drug ineffective for unapproved indication", "therapeutic response decreased",
        "treatment failure", "therapy non-responder", "condition aggravated", "disease progression",
        "malignant neoplasm progression", "underlying disease", "death",
    }
    assert {term for term in mainline if not is_non_adr(term)} == set()


@settings(max_examples=80, deadline=None)
@given(
    reaction=st.one_of(st.sampled_from(sorted(load_pt_categories())), st.text(min_size=1, max_size=30)),
    is_signal=st.booleans(),
)
def test_property_a_clinical_signal_is_a_signal_on_a_reaction(reaction, is_signal):
    row = _row(reaction, is_signal=is_signal)
    assert row.clinical_signal == (row.is_signal and pt_category(reaction) == REACTION)
    if is_non_adr(reaction):
        assert not row.clinical_signal


def test_a_requested_non_reaction_is_computed_but_never_a_clinical_signal():
    death = _row("death", source="user-specified")
    assert death.is_signal and not death.clinical_signal
    assert death.pt_category == "outcome"
    # the person's own request stays in the narrative's focus; a top-PT one does not
    focus = _focus_reactions([death, _row("drug ineffective"), _row("rhabdomyolysis")], ["death"])
    assert focus == ["death", "rhabdomyolysis"]


def test_a_pooled_endpoint_is_a_reaction_when_any_member_is_one():
    assert _row_category("death OR myalgia", "user-pooled") == REACTION
    assert _row_category("death OR disability", "user-pooled") == "outcome"
    assert _row_category("death", "user-specified") == "outcome"


def test_the_report_and_csv_name_the_category_and_the_clinical_signal():
    result = _result(signals=[_row("myalgia", source="user-specified"), _row("death")])
    markdown = render_markdown(result)
    assert "| 类别 |" in markdown and "临床信号" in markdown
    assert "| death | 结局 |" in markdown
    frame = _csv_frame(result)
    assert list(frame["pt_category"]) == ["reaction", "outcome"]
    assert list(frame["clinical_signal"]) == ["yes", "no"]


# --------------------------------------------------------------------- M3

class _Nubeqa:
    async def count_total(self, search=None):
        return 5_894

    async def count_terms(self, field, search=None, *, limit=100):
        if field == FIELD_DRUG_EXACT:
            return [
                CountTerm("NUBEQA", 5_306), CountTerm("DAROLUTAMIDE", 4_000),
                CountTerm("LEUPROLIDE", 900), CountTerm("XGEVA", 300),
            ]
        if field == "patient.drug.drugindication.exact":
            return [
                CountTerm("PROSTATE CANCER", 25_815), CountTerm("Prostate cancer", 6_717),
                CountTerm("Hypertension", 139),
            ]
        if field == "patient.patientsex":
            return [CountTerm("1", 5_000)]
        return [CountTerm("us", 10)]

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return [_label(["NUBEQA"], ["DAROLUTAMIDE"])]


async def test_the_targets_own_label_brand_names_leave_the_other_products_list():
    result = await AnalysisPipeline(
        openfda=_Nubeqa(), llm=None, evidence=None, top_pt_count=0
    ).run("darolutamide", [])
    assert [b.term for b in result.overview.concomitant_drugs] == ["LEUPROLIDE", "XGEVA"]
    # one bucket for the two spellings of the indication, the larger one names it
    assert result.overview.indications[0] == CountBucket(term="PROSTATE CANCER", count=32_532)
    assert len([b for b in result.overview.indications if "prostate" in b.term.casefold()]) == 1


async def test_a_combination_label_never_removes_its_other_ingredient():
    class Combination(_Nubeqa):
        async def count_terms(self, field, search=None, *, limit=100):
            if field == FIELD_DRUG_EXACT:
                return [CountTerm("GLIMEPIRIDE", 50), CountTerm("DUETACT", 40)]
            return await super().count_terms(field, search, limit=limit)

        async def search_labels(self, drug=None, *, search=None, limit=3):
            return [_label(["DUETACT"], ["PIOGLITAZONE", "GLIMEPIRIDE"])]

    result = await AnalysisPipeline(
        openfda=Combination(), llm=None, evidence=None, top_pt_count=0
    ).run("pioglitazone", [])
    assert [b.term for b in result.overview.concomitant_drugs] == ["GLIMEPIRIDE", "DUETACT"]


bucket_terms = st.sampled_from(["Prostate cancer", "PROSTATE CANCER", "prostate  cancer", "Hypertension", "HYPERTENSION", "Pain"])


@settings(max_examples=80, deadline=None)
@given(st.lists(st.builds(CountBucket, term=bucket_terms, count=st.integers(0, 10_000)), max_size=12))
def test_property_case_insensitive_merge_keeps_every_report_and_one_bucket_per_term(buckets):
    merged = merge_case_insensitive(buckets)
    assert sum(b.count for b in merged) == sum(b.count for b in buckets)
    keys = [" ".join(b.term.casefold().split()) for b in merged]
    assert len(keys) == len(set(keys))
    assert [b.count for b in merged] == sorted((b.count for b in merged), reverse=True)


def test_live_headings_do_not_claim_role_bound_comedication():
    live = render_markdown(_result())
    assert "同报告中出现的其他药品" in live and "不区分角色" in live
    assert "### 3.5 合并用药" not in live
    frozen = render_markdown(_result(data_source="frozen_faers", suspect_binding="same_drug_object"))
    assert "### 3.5 合并用药(top 10" in frozen


def test_the_narrative_context_names_live_co_reported_products_as_what_they_are():
    from safety_agent.analysis.interpret import build_interpretation_context

    result = _result()
    kwargs = dict(
        drug="x", overview=result.overview, signals=[], label_check=None, focus_reactions=[],
    )
    live = build_interpretation_context(**kwargs, scope={"data_source": "openfda_live"})
    assert "top_other_products_in_same_reports" in live and "top_concomitant_drugs" not in live
    frozen = build_interpretation_context(**kwargs, scope={"data_source": "frozen_faers"})
    assert "top_concomitant_drugs" in frozen


# --------------------------------------------------------------------- M4

def test_label_hit_windows_find_the_american_spelling_beyond_the_head():
    """The review's case: PT "diarrhoea", label text "diarrhea" at 3,683."""
    text = "x" * 3_600 + " The most common adverse reaction was diarrhea in 12% of patients. " + "y" * 3_000
    sections, truncated = _collect_sections([_label(["B"], ["G"], adverse_reactions=[text])], ["diarrhoea"])
    assert "diarrhea in 12%" in sections["adverse_reactions"]
    assert truncated is True  # a head of 2,000 characters never reached it


def test_label_hit_windows_use_the_content_words_of_a_multiword_pt():
    text = "a" * 4_000 + " Hyperplasia of the prostatic tissue was seen. " + "b" * 3_000
    sections, _ = _collect_sections([_label(["X"], ["Y"], warnings=[text])], ["prostatic specific antigen increased"])
    assert "prostatic tissue" in sections["warnings"]
    # words that name no reaction ("increased") pull no window in
    noise = "c" * 4_000 + " levels increased slightly " + "d" * 3_000
    sections, _ = _collect_sections([_label(["X"], ["Y"], warnings=[noise])], ["fall increased"])
    assert "levels increased slightly" not in sections["warnings"]


@pytest.mark.parametrize(
    "american",
    ["diarrhea", "anemia", "edema", "hemorrhage", "dyspnea", "esophagitis", "tumor", "hospitalization"],
)
def test_american_variants_invert_the_meddra_spelling(american):
    british = [variant for variant in spelling_variants(american) if variant != american][0]
    assert american in american_variants(british)


@settings(max_examples=80, deadline=None)
@given(st.text(alphabet="abcdefghijklmnopqrstuvwxyz ", min_size=1, max_size=30))
def test_property_american_variants_are_distinct_rewrites(term):
    variants = american_variants(term)
    assert term not in variants
    assert len(variants) == len(set(variants))


class _OneLabel:
    def __init__(self, label):
        self._label = label

    async def search_labels(self, drug=None, *, search=None, limit=2):
        return [self._label]


class _Unlabeled:
    async def complete_json(self, messages, *, schema, tier, **kwargs):
        return _LLMCheckOutput(checks=[LabelCheckResult(reaction="fall", status="unlabeled")])


async def test_nothing_found_in_a_truncated_label_is_undetermined_not_unlabeled():
    long_label = _label(["B"], ["G"], adverse_reactions=["z" * 20_000])
    report = await check_label_coverage(_OneLabel(long_label), _Unlabeled(), "g", ["fall"])
    assert report.status == "ok"
    assert report.checks[0].status == "undetermined"
    assert "未确定" in report.note

    # counter-example: the whole label was read, so "unlabeled" stands
    short_label = _label(["B"], ["G"], adverse_reactions=["Short text, no mention."])
    report = await check_label_coverage(_OneLabel(short_label), _Unlabeled(), "g", ["fall"])
    assert report.checks[0].status == "unlabeled"


def test_the_report_names_an_undetermined_check():
    result = _result(
        label_check=LabelCheckReport(
            drug="x", status="ok", checks=[LabelCheckResult(reaction="fall", status="undetermined")],
        )
    )
    assert "未确定" in render_markdown(result)


# --------------------------------------------------------------------- M5

class _BrandOpenFDA:
    """openFDA counts the product name and its label names the ingredient."""

    def __init__(self, labels):
        self._labels = labels

    async def count_total(self, search=None):
        return 5_308

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return self._labels


async def test_a_brand_name_openfda_confirms_becomes_its_generic_ingredient():
    result = await normalize_drug("Nubeqa", client=_BrandOpenFDA([_label(["NUBEQA"], ["DAROLUTAMIDE"])]))
    assert result.normalized == "darolutamide"
    assert result.method == "brand-label-generic"
    assert result.mapped_from == "nubeqa"
    assert result.confidence == pytest.approx(0.9)


async def test_a_generic_name_or_a_combination_label_is_left_alone():
    generic = _BrandOpenFDA([_label(["Glucophage"], ["METFORMIN HYDROCHLORIDE"])])
    result = await normalize_drug("metformin", client=generic)
    assert (result.normalized, result.mapped_from) == ("metformin", None)

    combination = _BrandOpenFDA([_label(["DUETACT"], ["PIOGLITAZONE", "GLIMEPIRIDE"])])
    result = await normalize_drug("duetact", client=combination)
    assert (result.normalized, result.mapped_from) == ("duetact", None)

    assert (await normalize_drug("nubeqa", client=_BrandOpenFDA([]))).normalized == "nubeqa"


async def test_two_labels_that_disagree_on_the_ingredient_leave_the_name_alone():
    client = _BrandOpenFDA([_label(["XYZ"], ["ALPHA"]), _label(["XYZ"], ["BETA"])])
    assert (await normalize_drug("xyz", client=client)).normalized == "xyz"


async def test_a_failing_label_lookup_never_fails_normalization():
    class Broken(_BrandOpenFDA):
        async def search_labels(self, drug=None, *, search=None, limit=3):
            raise RuntimeError("label endpoint down")

    result = await normalize_drug("nubeqa", client=Broken([]))
    assert (result.normalized, result.mapped_from) == ("nubeqa", None)


# --------------------------------------------------------------------- M9

def test_the_ledger_reports_the_evidence_layer_as_disabled_failed_or_ok():
    def evidence(**kwargs):
        return module_ledger(_result(evidence=EvidenceLayerResult(**kwargs)))["evidenceRetrieval"]

    assert evidence(enabled=False, status="disabled", note="n/a")["status"] == "disabled"
    failed = evidence(enabled=True, status="failed", note="检索失败")
    assert (failed["status"], failed["reason"]) == ("failed", "检索失败")
    assert evidence(enabled=True, status="ok", note="3 条")["status"] == "ok"
    assert module_ledger(_result(evidence=None))["evidenceRetrieval"]["status"] == "disabled"


def test_the_ledger_reports_the_label_check_from_its_actual_status():
    def with_status(status, note=""):
        return module_ledger(_result(label_check=LabelCheckReport(drug="x", status=status, note=note)))["labelCheck"]

    assert with_status("ok")["status"] == "ok"
    assert with_status("no_label_data", "none")["status"] == "degraded"
    assert with_status("llm_unavailable", "llm")["status"] == "degraded"
    assert with_status("unavailable", "openFDA down")["status"] == "failed"
    skipped = module_ledger(_result(label_check=None, llm_status="not_configured"))["labelCheck"]
    assert skipped["status"] == "skipped"


async def test_a_run_with_no_evidence_layer_says_disabled_and_failed_evidence_says_failed():
    from safety_agent.core.exceptions import EvidenceSearchError

    class Failing:
        enabled = True

        async def search_guidelines(self, query, count=5):
            raise EvidenceSearchError("upstream 503")

    for evidence, expected in ((None, "disabled"), (Failing(), "failed")):
        result = await AnalysisPipeline(
            openfda=_CoverageOpenFDA(), llm=None, evidence=evidence, top_pt_count=0
        ).run("atorvastatin", ["myalgia"])
        assert module_ledger(result)["evidenceRetrieval"]["status"] == expected
        assert module_ledger(result)["labelCheck"]["status"] == "skipped"


def test_the_effective_scope_is_what_the_numbers_were_computed_under():
    scope = effective_scope(
        _result(
            suspect_roles=["PS", "SS"], administration_routes=["oral"],
            study_date_from="2020-01-01", background_date_to="2024-09-30",
            drug_field_used="union",
        )
    )
    assert scope["suspectRoles"] == ["PS", "SS"]
    assert scope["administrationRoutes"] == ["oral"]
    assert scope["studyDateFrom"] == "2020-01-01"
    assert scope["backgroundDateTo"] == "2024-09-30"
    assert scope["drugFieldUsed"] == "union"
    assert scope["drugNormalized"] == "atorvastatin"


# --------------------------------------------------------------------- L2

def _csv_frame(result):
    import pandas as pd

    return pd.read_csv(io.StringIO(signal_table_csv(result)), skiprows=1)


def test_csv_count_columns_read_back_as_integers():
    import pandas as pd

    frame = _csv_frame(_result())
    for column in ("a", "b", "c", "d", "N"):
        assert pd.api.types.is_integer_dtype(frame[column]), (column, frame[column].dtype)
    assert frame.loc[0, "d"] == 1880 and frame.loc[0, "N"] == 2000
    # the formatted numbers are separate display columns
    assert frame.loc[0, "d_display"] == "1,880"
    assert frame.loc[0, "N_display"] == "2,000"
    assert pd.api.types.is_float_dtype(frame["ROR"])


@settings(max_examples=100, deadline=None)
@given(st.one_of(st.integers(0, 10**9).map(float), st.floats(0, 1e9, allow_nan=False, allow_infinity=False)))
def test_property_a_plain_count_reads_back_as_the_same_number(value):
    text = _plain_int(value)
    assert "," not in text
    assert float(text) == value


async def test_a_failed_coverage_count_never_fails_the_analysis():
    from safety_agent.core.exceptions import OpenFDAError

    class CoverageDown(_CoverageOpenFDA):
        async def count_total(self, search=None):
            if search and "activesubstance" in search and " OR " not in search:
                raise OpenFDAError("upstream 503")
            return await super().count_total(search)

    result = await AnalysisPipeline(
        openfda=CoverageDown(), llm=None, evidence=None, top_pt_count=0
    ).run("atorvastatin", ["myalgia"])
    assert result.drug_coverage is None
    assert result.signals  # the analysis stands
    assert any("覆盖" in note and "不影响信号计算" in note for note in result.degradation_notes)
