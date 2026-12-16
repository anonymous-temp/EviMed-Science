"""Build an entirely synthetic archive and replay hand-authored cards through stage 1."""

import argparse
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from extract import FakeClient, Reply, run_batch, zstandard


@dataclass(frozen=True)
class Scenario:
    tools: tuple[str, ...]
    design: str
    topic: str
    names: tuple[str, ...]
    purpose: str
    condition: str
    method: str
    finding: str
    pitfall: str
    problem: str


SCENARIOS = (
    Scenario(("meta-analysis", "clinical-evidence-synthesis"), "meta-analysis", "Blood pressure",
             ("Random-effects meta-analysis", "Random effects metaanalysis"),
             "Pool comparable treatment effects", "Between-study variation was expected",
             "We pooled mean differences under a random-effects model because effects could vary across settings.",
             "The sensitivity analysis retained {n} comparisons.",
             "Repeated reports can double-count the same comparison.",
             "The effect of different follow-up windows remains uncertain."),
    Scenario(("meta-analysis",), "meta-analysis", "Blood pressure",
             ("Random-effects meta-analyses", "Random-effects meta-analysis"),
             "Pool comparable treatment effects", "Between-study variation was expected",
             "Random effects allowed the mean difference to vary across clinics.",
             "The primary analysis included {n} eligible contrasts.",
             "Repeated reports can double-count the same comparison.",
             "The effect of different follow-up windows remains uncertain."),
    Scenario(("meta-analysis",), "systematic-review", "Treatment adherence",
             ("Hartung-Knapp adjustment", "Hartung Knapp adjustment"),
             "Adjust uncertainty of a pooled estimate", "Few studies contributed to the pooled estimate",
             "The Hartung-Knapp adjustment was applied to reflect uncertainty across the available studies.",
             "The confidence interval was reconstructed for {n} contrasts.",
             "Some trials provided only rounded uncertainty estimates.",
             "Transfer to settings with unequal study sizes remains uncertain."),
    Scenario(("meta-analysis",), "network-meta-analysis", "Treatment adherence",
             ("Design-by-treatment interaction", "Design by treatment interaction"),
             "Check network inconsistency", "Direct and indirect comparisons were both available",
             "The design-by-treatment interaction was used to compare direct and indirect evidence.",
             "The network contained {n} direct links.",
             "Sparse loops limit assessment of inconsistency.",
             "Agreement between comparison designs warrants further study."),
    Scenario(("statistical-analysis",), "cohort", "Missing data",
             ("Multiple imputation", "MULTIPLE IMPUTATION"),
             "Handle missing covariate measurements", "Patterns allowed a missing-at-random analysis",
             "We imputed missing baseline covariates using chained equations.",
             "Complete results were available for {n} measured outcomes.",
             "The assumed missingness process could not be verified.",
             "Sensitivity to departures from missing at random requires study."),
    Scenario(("statistical-analysis", "peer-review"), "randomized-trial", "Outcome measurement",
             ("Paired test", "Paired tests"),
             "Compare repeated measurements", "Observations came from the same participant",
             "A paired test compared baseline and follow-up measurements from the same participant.",
             "The paired comparison used {n} complete records.",
             "Dropout can make the analyzed pairs unrepresentative.",
             "Better handling of incomplete outcome pairs is needed."),
    Scenario(("adr-analysis",), "pharmacovigilance", "Reporting bias",
             ("Reporting odds ratio", "Reporting odds ratios"),
             "Measure disproportional reporting", "Spontaneous reports had a comparison group",
             "Disproportionality was measured with the reporting odds ratio against other reported events.",
             "The sensitivity dataset retained {n} coded reports.",
             "Disproportionality is sensitive to reporting intensity.",
             "Changes in reporting intensity require external validation."),
    Scenario(("mendelian-randomization",), "mendelian-randomization", "Instrument strength",
             ("Weighted median estimator", "Weighted median estimators"),
             "Assess sensitivity to invalid instruments", "Candidate instruments had different precisions",
             "A weighted median estimator was used for the sensitivity analysis.",
             "The analysis retained {n} instrumental variables.",
             "Correlated instruments can distort uncertainty estimates.",
             "Sensitivity to correlated instruments needs further work."),
    Scenario(("bibliometric-analysis",), "bibliometric", "Citation coverage",
             ("Citation network analysis", "Citation network analyses"),
             "Describe connections between publications", "Citation links were recorded",
             "The citation network represented publications as nodes and citations as directed edges.",
             "The filtered graph contained {n} connected components.",
             "Incomplete citation records can omit cross-journal connections.",
             "Coverage of regional journals should be measured."),
    Scenario(("research-topic-selection",), "qualitative", "Outcome measurement",
             ("Framework analysis", "FRAMEWORK ANALYSIS"),
             "Compare recurring interview categories", "Interviews were analyzed against a common framework",
             "Framework analysis grouped coded excerpts in a topic-by-interview matrix.",
             "The matrix retained {n} categories after review.",
             "The framework may obscure experiences outside the interview guide.",
             "Outcome preferences in unrepresented settings remain unknown."),
)


def example(scenario, variant):
    finding = scenario.finding.format(n=12 + variant)
    question = f"This report assessed {scenario.topic.lower()}."
    unit = f"Reviewers recorded {24 + variant} entries."
    limitation = "External validation was unavailable in the study period."
    root = ET.Element("article")
    front = ET.SubElement(root, "front")
    meta = ET.SubElement(front, "article-meta")
    titles = ET.SubElement(meta, "title-group")
    ET.SubElement(titles, "article-title").text = f"Synthetic report on {scenario.topic.lower()}"
    body = ET.SubElement(root, "body")
    sections = (
        ("Methods", (question, unit, scenario.method)),
        ("Results", (finding,)),
        ("Discussion", (limitation, scenario.pitfall, scenario.problem)),
    )
    for title, paragraphs in sections:
        sec = ET.SubElement(body, "sec")
        ET.SubElement(sec, "title").text = title
        for paragraph in paragraphs:
            ET.SubElement(sec, "p").text = paragraph
    card = {
        "design": scenario.design, "topics": [scenario.topic if variant % 2 else scenario.topic.lower()],
        "question": {"text": question, "quote": question},
        "units": [{"what": "Recorded entries", "n": 24 + variant, "quote": unit}],
        "methods": [{"name": scenario.names[variant % len(scenario.names)], "purpose": scenario.purpose,
                     "conditions": scenario.condition, "quote": scenario.method, "section": "Methods"}],
        "findings": [{"statement": finding, "numbers": [str(12 + variant)], "quote": finding,
                      "section": "Results"}],
        "limitations": [{"statement": limitation, "quote": limitation}],
        "pitfalls": [{"statement": scenario.pitfall, "quote": scenario.pitfall}],
        "openProblems": [{"statement": scenario.problem, "quote": scenario.problem}],
        "tools": [{"tool": tool, "why": "The article includes a procedure relevant to this tool."}
                  for tool in scenario.tools if not (scenario is SCENARIOS[-1] and variant == 3)],
    }
    return ET.tostring(root, encoding="utf-8"), card


def replay(archive, out):
    (archive / "bodies").mkdir(parents=True, exist_ok=True)
    cards = []
    with sqlite3.connect(archive / "archive.db") as db:
        db.executescript("""
            CREATE TABLE docs(id, pmcid, family, journal, pubdate, sha, receipts);
            CREATE TABLE holds(pmcid PRIMARY KEY);
        """)
        for index, scenario in enumerate(SCENARIOS):
            for variant in range(4):
                xml, card = example(scenario, variant)
                cards.append(card)
                article = len(cards)
                pmcid = f"PMC9000000{article:02d}"
                # The main report and first secondary report carry one family ID.
                family = f"synthetic-{index}-{max(0, variant - 1)}"
                journal = ("Synthetic Methods", "Synthetic Evidence", "Synthetic Reviews")[variant % 3]
                date = f"{2021 + variant}-01-01"
                path = archive / "bodies" / f"{pmcid}.xml.zst"
                if zstandard is not None:
                    path.write_bytes(zstandard.ZstdCompressor().compress(xml))
                else:
                    with path.open("wb") as stream:
                        subprocess.run(["zstd", "-qc"], input=xml, stdout=stream, check=True, timeout=10)
                db.execute("INSERT INTO docs VALUES (?, ?, ?, ?, ?, ?, ?)",
                           (article, pmcid, family, journal, date, sha256(xml).hexdigest(),
                            json.dumps({"license": "CC0-1.0"})))
    remaining = iter(cards)

    def client(request):
        return Reply("ok", FakeClient()(request).usage, next(remaining))

    result = run_batch(archive, out, client, concurrency=1, dry_run=True)
    if result["statuses"] != {"ok": len(cards)}:
        raise ValueError("fixture_extraction_incomplete")
    return result["statuses"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(replay(args.archive, args.out)))
