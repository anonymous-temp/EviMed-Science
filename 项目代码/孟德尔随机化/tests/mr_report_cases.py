"""Seeded MR report inputs and a marking model stand-in, shared by the report-path tests.

``case(seed)`` builds the analysis results, the language and the model's behaviour
from one integer, so a case can be re-run on another tree (the audit's MR-P1 check
ran the tree before the change on the same seeds and pinned what it produced in
``fixtures/mr_p1_report_path.json``).

``MarkingModel`` answers every call with text that names the call it answers:
``⟦<kind>⟧``. A marker that appears in the report therefore says which call
wrote that part of it. It tells the calls apart by the opening words of each prompt
template, so it works on a tree whose prompts are not importable any more.
"""
from __future__ import annotations

import random
import re
from types import SimpleNamespace

from mr_agent.models import (
    HeterogeneityResult,
    MRAnalysisResult,
    MRPressoCorrection,
    MRResult,
    PaperReference,
    PleiotopyResult,
    SessionState,
)

#: Opening words of each prompt template -> the kind of call. Order matters (first match wins).
PROMPT_KINDS = (
    ("Write an Introduction section", "introduction"),
    ("Write a complete Methods section", "methods"),
    ("Write a complete Results section", "results"),
    ("Write a complete Discussion section", "discussion"),
    ("Write a Conclusion section", "conclusion"),
    ("Write a complete Limitations section", "limitations"),
    ("Generate a data source characteristics table", "table1"),
    ("Generate a comprehensive MR results summary table", "table2"),
    ("Write a complete structured abstract", "abstract"),
    ("Write a Data Availability Statement", "data_availability"),
    ("Write an Ethics Statement", "ethics_statement"),
    ("Revise the following paper section", "revise"),
    ("precise numerical consistency checker", "number_consistency"),
    ("checklist items are NOT", "strobe_fix"),
    ("Evaluate this MR paper against the STROBE-MR checklist", "strobe_check"),
    ("Review this MR paper draft for coherence", "coherence_review"),
)

#: Kinds whose output reached a reader of the report before the change (the introduction and what refines it).
KEPT_KINDS = frozenset({"introduction", "coherence_review", "strobe_check", "revise", "strobe_fix"})

SECTIONS = ("introduction", "methods", "results", "discussion", "limitations", "conclusion")
STROBE_IDS = ("1a", "1b", "2", "3", "4", "5", "6a", "6b", "7", "8", "9", "10", "11", "12a", "12b", "13a", "13b",
              "14", "15", "16", "17", "18", "19", "20", "21")

MARK = re.compile(r"⟦([a-z_0-9:]+)⟧")


class MarkingModel:
    """A model client whose every answer names the call it answers."""

    def __init__(self, behaviour: random.Random, down: bool = False):
        self.behaviour = behaviour
        self.down = down
        self.calls: list[str] = []
        self.review_sections = [s for s in SECTIONS if behaviour.random() < 0.5]
        self.strobe_addressed = {i for i in STROBE_IDS if behaviour.random() < 0.5}

    def _kind(self, messages) -> str:
        content = messages[-1]["content"] if messages else ""
        for opening, kind in PROMPT_KINDS:
            if opening in content:
                return kind
        return "other"

    def _record(self, kind: str, section: str = "") -> str:
        if self.down:
            raise RuntimeError("model unavailable")
        label = f"{kind}:{section}" if section else kind
        self.calls.append(label)
        return f"⟦{label}⟧"

    def chat(self, messages, system="", temperature=0.1, max_tokens=4096, model_tier="pro", json_mode=False, **_):
        kind = self._kind(messages)
        content = messages[-1]["content"] if messages else ""
        section = ""
        if kind in {"revise", "strobe_fix"}:
            section = re.search(r"Section name: (\w+)", content).group(1)
        mark = self._record(kind, section)
        if kind == "strobe_check":
            lines = [f"{i} | {'YES' if i in self.strobe_addressed else 'NO'} | methods | {mark}" for i in STROBE_IDS]
            return "\n".join(lines)
        if kind == "introduction":
            # A citation of the kind the numbering pass rewrites.
            return f"# Introduction\n\n{mark} Burgess (2013) reported the method (Bowden, 2015).\n\n### 4. Background\n\n{mark}"
        # Long enough that the passes which skip a short section (the number check) run, as they do on a real draft.
        return f"{mark} " + "text " * 20

    def chat_json(self, messages, system="", temperature=0.1, max_tokens=4096, model_tier="pro", **_):
        kind = self._kind(messages)
        mark = self._record(kind)
        return {"issues": [{"section": s, "issue": mark} for s in self.review_sections]}


def references() -> list[PaperReference]:
    def one(authors, year, title):
        return PaperReference(authors=authors, year=year, title=title, journal="J", pmid=str(year))
    return [one("Burgess S, Thompson S", 2013, "Mendelian randomization"), one("Bowden J, Davey Smith G", 2015, "MR-Egger")]


def _row(rng: random.Random, method: str, binary: bool, nsnp: int) -> MRResult:
    import math
    beta = round(rng.uniform(-1.2, 1.2), 4)
    se = round(rng.uniform(0.02, 0.6), 4)
    z = abs(beta / se)
    p = math.erfc(z / math.sqrt(2))
    row = dict(method=method, nsnp=nsnp, beta=beta, se=se, pval=p, beta_ci_lower=beta - 1.96 * se,
               beta_ci_upper=beta + 1.96 * se, ci_distribution="z")
    if binary:
        row.update(or_value=math.exp(beta), ci_lower=math.exp(beta - 1.96 * se), ci_upper=math.exp(beta + 1.96 * se))
    return MRResult(**row)


def _pair(rng: random.Random, index: int) -> MRAnalysisResult:
    binary = rng.random() < 0.5
    nsnp = rng.randint(3, 60)
    methods = ["Inverse variance weighted"]
    methods += [m for m in ("MR Egger", "Weighted median", "Weighted mode", "Simple mode") if rng.random() < 0.5]
    result = MRAnalysisResult(
        exposure_id=f"ieu-a-{100 + index}", outcome_id=f"ieu-b-{200 + index}",
        exposure_name=f"exposure {index}", outcome_name=f"outcome {index}",
        mr_results=[_row(rng, m, binary, nsnp) for m in methods],
        n_instruments=nsnp, f_statistic_mean=round(rng.uniform(10, 90), 2),
        outcome_effect_type="binary" if binary else "continuous",
        exposure_metadata={"gwas_id": f"ieu-a-{100 + index}", "trait": f"exposure {index}", "sample_size": rng.randint(5000, 900000),
                           "population": rng.choice(["European", "East Asian"]), "year": 2018},
        outcome_metadata={"gwas_id": f"ieu-b-{200 + index}", "trait": f"outcome {index}", "sample_size": rng.randint(5000, 900000),
                          "population": "European", "year": 2020},
        analysis_status="completed", interpretation="interpretation", interpretation_status="succeeded",
    )
    if rng.random() < 0.7:
        result.heterogeneity = [HeterogeneityResult(method="Inverse variance weighted", q=round(rng.uniform(1, 80), 2),
                                                    q_df=nsnp - 1, q_pval=round(rng.uniform(0, 1), 4))]
    if "MR Egger" in methods and rng.random() < 0.8:
        result.pleiotropy = PleiotopyResult(egger_intercept=round(rng.uniform(-0.05, 0.05), 4), se=0.01,
                                            pval=round(rng.uniform(0, 1), 4))
    if rng.random() < 0.3:
        result.presso_global_pval = round(rng.uniform(0, 1), 3)
        result.presso_correction = MRPressoCorrection(n_distributions=10000, outlier_resolution=0.0001, reason="no outlier")
    if rng.random() < 0.4:
        result.steiger_correct = rng.random() < 0.8
        result.steiger_pval = 0.001
        result.steiger_status = "computed"
        result.steiger_scale = "quantitative"
    return result


def case(seed: int, *, down: bool = False):
    """The analysis results, language and model stand-in of one seeded report job."""
    rng = random.Random(seed)
    language = rng.choice(["en", "zh"])
    results = [_pair(rng, i) for i in range(rng.randint(1, 3))]
    state = SessionState(analysis_results=results)
    state.slots.exposure, state.slots.outcome = "exposure 0", "outcome 0"
    state.slots.bidirectional = rng.random() < 0.3
    model = MarkingModel(random.Random(seed * 7919 + 1), down=down)
    return SimpleNamespace(results=results, language=language, state=state, model=model)


_PLOTS_OK = {name: {"status": "ok"} for name in ("scatter_plot", "forest_plot", "funnel_plot", "loo_plot")}


def run(seed: int, *, down: bool = False, behaviour_seed: int | None = None) -> dict:
    """The report path of one seeded job: ``PaperGenerator.generate()`` against the marking model.

    Plot checks and the PubMed reference search are replaced (no files, no network);
    nothing else is: the grounded builders, the reviews, the numbering of citations
    and the release labels all run as in a job. ``behaviour_seed`` changes only what
    the model answers (which sections its review names, which checklist items it
    calls addressed), never the analysis.
    """
    from unittest import mock

    from mr_agent.paper import generator as module

    job = case(seed, down=down)
    if behaviour_seed is not None:
        job.model = MarkingModel(random.Random(behaviour_seed), down=down)
    with mock.patch("mr_agent.analysis.delivery.require_report_ready", lambda results: None), \
            mock.patch("mr_agent.analysis.delivery.diagnostic_plot_checks", lambda result: _PLOTS_OK), \
            mock.patch.object(module.pubmed, "search_papers", lambda *a, **k: references()), \
            mock.patch.object(module.pubmed, "search_mr_studies", lambda *a, **k: []):
        generator = module.PaperGenerator(job.model, job.state, language=job.language)
        paper = generator.generate()
    report = generator.strobe_report
    return {
        "seed": seed, "language": job.language, "results": job.results, "paper": list(paper.items()),
        "assembled": generator._assemble_paper(paper), "calls": job.model.calls,
        "strobe": None if report is None else {
            "addressed": [item.item_id for item in report.items if item.addressed], "pct": report.compliance_pct},
    }


def digest(row: dict) -> dict:
    """What a reader receives, as hashes, for pinning: the paper's sections, the assembled text, the runner's markdown and labels."""
    import hashlib
    import json

    import evimed_runner

    def sha(value) -> str:
        return hashlib.sha256(json.dumps(value, ensure_ascii=False).encode("utf-8")).hexdigest()

    markdown = evimed_runner._paper_markdown(dict(row["paper"]), "exposure 0", "outcome 0")
    return {
        "seed": row["seed"], "paper": sha(row["paper"]), "assembled": sha(row["assembled"]), "markdown": sha(markdown),
        "notices": evimed_runner._release_labels(markdown, row["results"]), "strobe": row["strobe"],
        "calls": len(row["calls"]),
    }
