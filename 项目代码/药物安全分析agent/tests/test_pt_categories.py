"""H2 (deterministic half): which PTs are reactions, and what that changes."""

from __future__ import annotations

import csv
import io
import json

import pytest

from safety_agent.analysis.pipeline import AnalysisPipeline, _focus_reactions
from safety_agent.openfda.client import CountTerm
from safety_agent.openfda.queries import FIELD_REACTION, FIELD_REACTION_EXACT
from safety_agent.report.markdown import render_markdown, signal_table_csv
from safety_agent.signals import analyze, build_table_from_counts
from safety_agent.signals.pt_categories import (
    CATEGORIES,
    NON_REACTION_CATEGORIES,
    PT_CATEGORIES_PATH,
    load_pt_categories,
    pt_category,
)

DRUG_TOTAL = 5_894
GRAND = 21_054_159

# term -> (reports for the drug, reports in all of FAERS), from the review's
# darolutamide run where it gives one (death 456 / 862,371; fatigue 878 / 779,364 ...).
PTS = {
    "death": (456, 862_371),
    "fatigue": (878, 779_364),
    "hot flush": (662, 31_000),
    "asthenia": (373, 401_000),
    "product dose omission issue": (212, 98_000),
    "incorrect dose administered": (211, 120_000),
    "prostatic specific antigen increased": (248, 6_500),
    "drug ineffective": (150, 1_300_000),
    "diarrhoea": (241, 1_050_000),
    "arthralgia": (245, 560_000),
}


class RankingFAERS:
    """Drug-scoped and background PT counts; everything else is a stub."""

    async def count_total(self, search=None):
        if search is None:
            return GRAND
        if FIELD_REACTION in search:
            return 5  # user-specified rows are not the subject here
        return DRUG_TOTAL

    async def count_terms(self, field, search=None, *, limit=100):
        if field == FIELD_REACTION_EXACT:
            column = 0 if search else 1
            return sorted(
                (CountTerm(term.title(), counts[column]) for term, counts in PTS.items()),
                key=lambda t: -t.count,
            )
        return [CountTerm("us", 10)]

    async def search_labels(self, drug=None, *, search=None, limit=3):
        return []


def _pipeline(**kwargs):
    return AnalysisPipeline(openfda=RankingFAERS(), llm=None, evidence=None, **kwargs)


# ------------------------------------------------------------------- table

def test_the_table_is_closed_lower_case_and_uses_only_the_named_categories():
    document = json.loads(PT_CATEGORIES_PATH.read_text(encoding="utf-8"))
    assert set(document["categories"]) == set(NON_REACTION_CATEGORIES)
    table = load_pt_categories()
    assert len(table) > 200
    for term, category in document["terms"].items():
        assert term == term.casefold() == " ".join(term.split())
        assert category in NON_REACTION_CATEGORIES


def test_every_table_term_is_a_real_faers_pt():
    from safety_agent.normalize.vocabulary import load_vocabulary

    vocabulary = load_vocabulary()
    unknown = [term for term in load_pt_categories() if term not in vocabulary]
    assert unknown == []


@pytest.mark.parametrize(
    ("pt", "category"),
    [
        ("death", "outcome"),
        ("Death", "outcome"),
        ("product dose omission issue", "product_issue"),
        ("incorrect dose administered", "medication_error"),
        ("off label use", "use_issue"),
        ("drug ineffective", "lack_of_efficacy"),
        ("disease progression", "disease_course"),
        ("malignant neoplasm progression", "disease_course"),
        ("fatigue", "reaction"),
        ("hot flush", "reaction"),
        ("a pt nobody listed", "reaction"),
    ],
)
def test_pt_category(pt, category):
    assert pt_category(pt) == category
    assert category in CATEGORIES


# --------------------------------------------------------------- rows

async def test_every_row_has_a_category_and_clinical_signal_needs_a_reaction():
    result = await _pipeline().run("darolutamide", ["death", "fatigue"])
    rows = {row.reaction: row for row in result.signals}
    assert rows["death"].pt_category == "outcome"
    assert rows["death"].is_signal is True       # the statistical rule alone
    assert rows["death"].clinical_signal is False
    assert rows["fatigue"].pt_category == "reaction"
    assert rows["fatigue"].clinical_signal is rows["fatigue"].is_signal
    dumped = rows["death"].model_dump()
    assert dumped["pt_category"] == "outcome" and dumped["clinical_signal"] is False


async def test_automatic_candidates_exclude_non_reactions_and_rank_by_ic025_not_by_count():
    result = await _pipeline(top_pt_count=4).run("darolutamide", [])
    top = [row for row in result.signals if row.source == "top-pt"]
    assert [row.reaction for row in top][0] != "fatigue"  # the most reported PT is not first
    assert len(top) == 4
    assert all(row.pt_category == "reaction" for row in top)
    # PSA increased is left to the same-indication stratum: for testosterone it is a real reaction.
    assert not {row.reaction for row in top} & {
        "death", "product dose omission issue", "incorrect dose administered", "drug ineffective",
    }
    # the order is IC025 descending, whatever the counts
    ic025 = [row.ic025 for row in top]
    assert ic025 == sorted(ic025, reverse=True)
    expected = sorted(
        (
            analyze(build_table_from_counts(a, DRUG_TOTAL, event, GRAND)).ic.ic025
            for term, (a, event) in PTS.items()
            if pt_category(term) == "reaction"
        ),
        reverse=True,
    )[:4]
    assert ic025 == pytest.approx(expected)
    counts = [row.a for row in top]
    assert counts != sorted(counts, reverse=True)
    # what was set aside is named, with its category
    note = next(n for n in result.degradation_notes if "非反应类" in n)
    assert "death(结局)" in note and "product dose omission issue(产品问题)" in note


def test_the_focus_list_for_the_model_excludes_non_reactions():
    from safety_agent.analysis.models import SignalRow
    from safety_agent.signals import evaluate

    def row(pt, ic025):
        table = build_table_from_counts(300, DRUG_TOTAL, 20_000, GRAND)
        metrics = analyze(table)
        from safety_agent.analysis.models import signal_row_from_analysis

        built = signal_row_from_analysis(
            pt, "top-pt", table, metrics, evaluate(metrics), gps_prior_id=None
        )
        return built.model_copy(update={"ic025": ic025})

    signals = [row("death", 9.0), row("product dose omission issue", 8.0), row("fatigue", 1.0)]
    focus = _focus_reactions(signals, user_pts=["incorrect dose administered"])
    assert focus == ["incorrect dose administered", "fatigue"]  # a user's own PT stays


async def test_report_and_csv_show_the_category():
    result = await _pipeline(top_pt_count=2).run("darolutamide", ["death"])
    rows = list(csv.reader(io.StringIO(signal_table_csv(result))))
    header = rows[1]
    by_reaction = {cells[0]: cells for cells in rows[2:]}
    assert by_reaction["death"][header.index("pt_category")] == "outcome"
    assert by_reaction["death"][header.index("clinical_signal")] == "no"
    assert by_reaction["death"][header.index("is_signal")] == "yes"
    report = render_markdown(result)
    assert "| 类别 |" in report
    assert "| death | 结局 |" in report
    assert "临床信号" in report


@pytest.mark.parametrize(
    "pt",
    [
        "bladder cancer",            # pioglitazone
        "papillary thyroid cancer",  # GLP-1 receptor agonists
        "skin cancer",               # hydrochlorothiazide
        "endometrial cancer",        # tamoxifen
        "prostate cancer",           # testosterone
        "prostatic specific antigen increased",
        "completed suicide",         # isotretinoin, montelukast
        "sudden cardiac death",      # QT-prolonging drugs
        "congenital anomaly",        # teratogens
        "drug dependence",           # gabapentinoids, benzodiazepines
        "drug interaction",
    ],
)
def test_reactions_a_drug_can_cause_are_never_excluded(pt):
    """A static table must not hide a real safety signal; a drug's own indication is the same-indication stratum's job."""
    from safety_agent.signals.pt_categories import pt_category

    assert pt_category(pt) == "reaction"
