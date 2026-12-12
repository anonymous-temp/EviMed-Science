"""CL-24..CL-28 (audit R-CLASS): the report says what each pair's numbers say, and wording never refuses a run.

Properties, not examples: a sentence the generator wrote about one pair is
delivered unchanged whatever another pair in the job says; nothing the release
step looks at is wording; a reviewer's feedback chooses sections by key, never by
the words it happens to use.
"""

from __future__ import annotations

import re
from unittest.mock import patch

from hypothesis import example, given, settings, strategies as st

import evimed_runner
from mr_agent import verdict
from mr_agent.models import (
    HeterogeneityResult,
    MRAnalysisResult,
    MRResult,
    PleiotopyResult,
    SessionState,
)
from mr_agent.paper.generator import PaperGenerator
from mr_agent.tools import gwas

P_VALUES = st.floats(min_value=1e-12, max_value=1.0, allow_nan=False)


def _pair(index, *, egger_p, q_p, intercept_row=True, overlap=False):
    return MRAnalysisResult(
        exposure_id=f"exp-{index}", outcome_id=f"out-{index}",
        exposure_name=f"Exposure {index}", outcome_name=f"Outcome {index}",
        n_instruments=40 + index,
        mr_results=[MRResult(method="Inverse variance weighted", nsnp=40 + index, beta=0.2, se=0.05, pval=1e-4,
                             or_value=1.22, ci_lower=1.1, ci_upper=1.35)],
        heterogeneity=[HeterogeneityResult(method="IVW", q=50.0, q_df=39, q_pval=q_p)] if q_p is not None else [],
        pleiotropy=PleiotopyResult(egger_intercept=0.01, se=0.004, pval=egger_p) if intercept_row else None,
        sample_overlap_warning=overlap,
        exposure_metadata={"gwas_id": f"exp-{index}", "trait": "T", "sample_size": 100000 + index,
                           "population": "European", "year": 2020},
        outcome_metadata={"gwas_id": f"out-{index}", "trait": "U", "sample_size": 200000 + index,
                          "population": "European", "year": 2021},
    )


def _generator(results, language):
    state = SessionState()
    state.slots.exposure, state.slots.outcome = "Exposure", "Outcome"
    state.analysis_results = results
    return PaperGenerator(llm=None, state=state, language=language)


def _count(text: str, phrase: str) -> int:
    return len(re.findall(re.escape(phrase), text))


pair_strategy = st.tuples(
    P_VALUES,                      # MR-Egger intercept p
    st.one_of(st.none(), P_VALUES),  # Cochran Q p, None = not assessed
    st.booleans(),                 # has an intercept row at all
)

PHRASES = {
    "en": {
        "results": {"directional": "this is evidence of directional pleiotropy",
                    "not_detected": "no significant directional pleiotropy was detected"},
        "discussion": {"directional": "suggested directional pleiotropy",
                       "not_detected": "did not detect significant directional pleiotropy",
                       "unavailable": "The MR-Egger intercept was unavailable"},
        "limitations": {"directional": "Directional pleiotropy remains uncertain",
                        "not_detected": "A non-significant MR-Egger intercept does not exclude"},
    },
    "zh": {
        "results": {"directional": "存在方向性多效性证据", "not_detected": "未检出显著方向性多效性"},
        "discussion": {"directional": "提示方向性多效性", "not_detected": "未检出显著方向性多效性",
                       "unavailable": "MR-Egger截距未提供"},
        "limitations": {"directional": "方向性多效性仍需审慎评估", "not_detected": "虽然MR-Egger截距未显著"},
    },
}
HET = {
    "en": {"discussion": {"significant": "Heterogeneity was statistically significant.",
                          "not_significant": "Heterogeneity was not statistically significant.",
                          "not_assessed": "Heterogeneity was not assessed."},
           "limitations": {"significant": "Heterogeneity was statistically significant.",
                           "not_significant": "Significant heterogeneity was not detected.",
                           "not_assessed": "Heterogeneity was not assessed."}},
    "zh": {"discussion": {"significant": "异质性检验显著。", "not_significant": "异质性检验未达统计学显著。",
                          "not_assessed": "未完成异质性检验。"},
           "limitations": {"significant": "异质性检验显著，", "not_significant": "未检出显著异质性，",
                           "not_assessed": "未完成异质性检验，"}},
}


def _sections(results, language):
    generator = _generator(results, language)
    return {
        "results": generator._grounded_results(results),
        "discussion": generator._grounded_discussion(results),
        "limitations": generator._grounded_limitations(results),
        "abstract": generator._grounded_abstract(results),
    }


@settings(max_examples=60, deadline=None)
@given(rows=st.lists(pair_strategy, min_size=1, max_size=4), language=st.sampled_from(["en", "zh"]))
@example(rows=[(0.01, 0.4, True), (0.40, 0.4, True)], language="en")  # CL-24: one pair directional, one not
@example(rows=[(0.01, 0.4, True), (0.40, 0.4, True)], language="zh")
def test_CL_24_every_pair_is_described_by_its_own_numbers_in_every_section(rows, language):
    results = [_pair(i, egger_p=p, q_p=q, intercept_row=has) for i, (p, q, has) in enumerate(rows, start=1)]
    states = [verdict.pleiotropy_state(r) for r in results]
    hets = [verdict.heterogeneity_state(r) for r in results]
    assert states == [("unavailable" if not has else "directional" if p < 0.05 else "not_detected")
                      for p, _, has in rows]
    text = _sections(results, language)
    for section in ("results", "discussion", "limitations"):
        for state, phrase in PHRASES[language][section].items():
            # The limitation for "a non-significant intercept" is its own; a directional or
            # absent intercept leaves the question open, which one sentence says.
            expected = (states.count("directional") + states.count("unavailable")
                        if section == "limitations" and state == "directional" else states.count(state))
            assert _count(text[section], phrase) == expected, (section, state)
    for section in ("discussion", "limitations"):
        for state, phrase in HET[language][section].items():
            assert _count(text[section], phrase) == hets.count(state), (section, state)
    # Each pair's results block carries its own intercept sentence and not the other kind's.
    if language == "en":
        blocks = re.split(r"(?m)^### \d+\. ", text["results"])[1:]
        assert len(blocks) == len(results)
        for block, state in zip(blocks, states):
            for other, phrase in PHRASES["en"]["results"].items():
                assert (phrase in block) == (other == state)


@settings(max_examples=60, deadline=None)
@given(rows=st.lists(pair_strategy, min_size=1, max_size=4), language=st.sampled_from(["en", "zh"]))
def test_CL_24_a_job_with_mixed_pleiotropy_is_delivered_whole(rows, language):
    """The report built from the generator's own sentences carries no release refusal and no label."""
    results = [_pair(i, egger_p=p, q_p=q, intercept_row=has) for i, (p, q, has) in enumerate(rows, start=1)]
    generator = _generator(results, language)
    # Plot inspection needs PIL/PyPDF2 and real files; the sentences under test do not.
    plots = {name: {"status": "missing"} for name in ("scatter_plot", "forest_plot", "funnel_plot", "loo_plot")}
    with patch("mr_agent.analysis.delivery.diagnostic_plot_checks", return_value=plots):
        paper = generator._enforce_structured_grounding({"introduction": "Intro. " * 100})
    markdown = evimed_runner._paper_markdown(paper, "Exposure", "Outcome")
    evimed_runner._check_sources(results)
    assert evimed_runner._release_labels(markdown, results) == []


@settings(max_examples=100, deadline=None)
@given(noise=st.text(max_size=300), picked=st.lists(st.sampled_from([
    "未检出显著方向性多效性", "no significant directional pleiotropy was detected", "完整代码已存档于GitHub。",
    "通过PhenoScanner数据库排除所有混杂因素", "[insert funding]", "两个数据集在样本构成上不存在重叠",
    "MR-PRESSO global test p = 0.31, no evidence of outliers", "Radial MR found no evidence of outliers",
    "MR-PRESSO could not be run (fewer than 4 SNPs); Cochran's Q showed no evidence of heterogeneity",
    "径向MR未发现异常工具变量", "污染混合模型未发现显著偏倚",
]), max_size=6))
@example(noise="", picked=["MR-PRESSO could not be run (fewer than 4 SNPs); Cochran's Q showed no evidence of heterogeneity"])
def test_CL_25_CL_26_no_wording_changes_what_is_delivered(noise, picked):
    """Whatever the prose says, the release step reads numbers and identifiers only."""
    results = [_pair(1, egger_p=0.01, q_p=0.001, overlap=True)]
    base = "exp-1 out-1 100001 200001 " + "padding text " * 60
    assert evimed_runner._release_labels(base, results) == []
    assert evimed_runner._release_labels(base + noise + " ".join(picked), results) == []


@settings(max_examples=100, deadline=None)
@given(drop=st.lists(st.sampled_from(["exp-1", "out-1", "100001", "200001"]), unique=True, max_size=4))
def test_CL_25_a_missing_identifier_or_count_is_a_label_and_nothing_else(drop):
    results = [_pair(1, egger_p=0.5, q_p=0.5)]
    tokens = ["exp-1", "out-1", "100001", "200001"]
    paper = " ".join(token for token in tokens if token not in drop) + " " + "padding text " * 60
    labels = evimed_runner._release_labels(paper, results)
    codes = sorted((row["code"], row["detail"].split()[1]) for row in labels)
    expected = sorted(
        (code, side) for token, code, side in (
            ("exp-1", "paper_omits_gwas_id", "exposure"), ("out-1", "paper_omits_gwas_id", "outcome"),
            ("100001", "paper_omits_sample_size", "exposure"), ("200001", "paper_omits_sample_size", "outcome"),
        ) if token in drop
    )
    assert codes == expected


def test_CL_26_a_short_report_is_labelled_and_still_delivered():
    labels = evimed_runner._release_labels("short", [_pair(1, egger_p=0.5, q_p=0.5)])
    assert "report_short" in [row["code"] for row in labels]


def test_CL_24_the_release_step_has_no_check_that_reads_prose():
    source = open(evimed_runner.__file__, encoding="utf-8").read()
    for removed in ("denials", "unsupported_runtime_claims", "unsupported_overlap_claims", "unavailable_tests",
                    "within_sentence"):
        assert removed not in source


# ------------------------------------------------------------------ CL-27

@settings(max_examples=200, deadline=None)
@given(trait=st.from_regex(r"[A-Za-z][A-Za-z0-9]{1,6}( [A-Za-z0-9]{1,8}){0,3}", fullmatch=True),
       other=st.lists(st.from_regex(r"[a-z]{4,10}( [a-z]{4,10}){0,2}", fullmatch=True), max_size=5))
@example(trait="T2D", other=[])
@example(trait="BMI", other=["body mass index"])
def test_CL_27_a_trait_asked_for_by_its_own_name_is_among_the_hits_whatever_its_word_lengths(trait, other):
    database = {f"ieu-a-{i}": {"trait": name, "sample_size": 1000, "year": 2020} for i, name in enumerate(other)}
    database["ieu-a-target"] = {"trait": trait, "sample_size": 10, "year": 2000}
    hits = gwas._parse_dict_response(database, trait, 50)
    assert "ieu-a-target" in [hit.gwas_id for hit in hits]


def test_CL_27_the_unused_keyword_filter_is_gone():
    assert not hasattr(gwas, "_filter_and_parse")


# ------------------------------------------------------------------ CL-28

class _Reviewer:
    """A model stand-in: the review answers with JSON, a revision returns the text it was given a mark on."""

    def __init__(self, review):
        self.review = review
        self.revised: list[str] = []

    def chat_json(self, messages, system="", temperature=0.1, max_tokens=4096, model_tier="pro"):
        return self.review

    def chat(self, messages, system="", temperature=0.1, max_tokens=4096, model_tier="pro", json_mode=False):
        content = messages[0]["content"]
        name = re.search(r"Section name: (\w+)", content).group(1)
        self.revised.append(name)
        return f"REVISED {name}"


SECTION_KEYS = ["introduction", "methods", "results", "discussion", "limitations", "conclusion"]


@settings(max_examples=100, deadline=None)
@given(
    named=st.lists(st.sampled_from(SECTION_KEYS), unique=True, max_size=6),
    unknown=st.lists(st.sampled_from(["摘要", "references", "Table 2", "结果部分", ""]), max_size=3),
    issue=st.text(min_size=1, max_size=80).filter(lambda t: t.strip()),
)
@example(named=["results"], unknown=["结果部分"], issue="结果部分与摘要数字不一致")
def test_CL_28_the_review_changes_the_introduction_when_it_names_it_and_nothing_else(named, unknown, issue):
    """MR-P1: code builds every other section, so the introduction is the only section a review can revise."""
    paper = {key: f"original {key}" for key in SECTION_KEYS}
    review = {"issues": [{"section": key, "issue": issue} for key in named]
              + [{"section": key, "issue": issue} for key in unknown]}
    reviewer = _Reviewer(review)
    generator = PaperGenerator(llm=reviewer, state=SessionState(), language="en")
    introduction = generator._review_coherence(paper)
    assert reviewer.revised == (["introduction"] if "introduction" in named else [])
    assert introduction == ("REVISED introduction" if "introduction" in named else "original introduction")
    assert paper["introduction"] == introduction
    for key in SECTION_KEYS[1:]:
        assert paper[key] == f"original {key}"


def test_CL_28_a_consistent_draft_or_an_unreadable_review_changes_nothing():
    paper = {key: f"original {key}" for key in SECTION_KEYS}
    for review in ({"issues": []}, {}, [], "no inconsistencies", {"issues": "results"}, {"issues": [None, 3]}):
        reviewer = _Reviewer(review)
        generator = PaperGenerator(llm=reviewer, state=SessionState(), language="en")
        assert generator._review_coherence(dict(paper)) == "original introduction"
        assert reviewer.revised == []


# ------------------------------------------------------------------ prompts

def test_the_writing_instruction_states_each_requirement_as_something_to_write():
    from mr_agent.llm.prompts import LANGUAGE_INSTRUCTION

    zh, en = LANGUAGE_INSTRUCTION["zh"], LANGUAGE_INSTRUCTION["en"]
    for needed in ("「提示」", "(Burgess, 2013)", "路线图", "`### 1. 小节名称`", "全角标点"):
        assert needed in zh
    # Sections that code builds are no longer asked of the model (MR-P1): their instructions are gone.
    for gone in ("`背景：`", "`关键词：`", "`| 特征 | 暴露 | 结局 |`", "作者声明不存在任何竞争性利益", "`### 1. 研究设计`"):
        assert gone not in zh
    for needed in ("hedged causal language", "(Author, Year)", "ASCII punctuation", "### 1. Subsection Name",
                   "plain text"):
        assert needed in en
    for prohibition in ("禁止", "严禁", "不得", "Do NOT", "NEVER", "never"):
        assert prohibition not in zh + en

