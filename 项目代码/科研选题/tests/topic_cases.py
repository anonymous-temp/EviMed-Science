"""Seeded research-topic jobs run through the hosted entry with model stand-ins.

``run_case`` drives ``evimed_runner._analyze_with_service`` on a generated job: the retrieval, the
relevance judge, the six analysis modules and the model are stand-ins that answer by a hash of
what they are asked, so the same seed gives the same inputs on any tree. It records every file
the job writes, the report text the generator returned, and every call to the model and the judge.
The file of fixtures ``fixtures/topic_p_report_path_before.json`` was produced by this module on the
tree before the report path changed (HEAD 299dd03fc), by ``record_fixture`` below.
"""

import asyncio
import hashlib
import inspect
import json
from datetime import datetime
import random
import re
import sys
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]

DIRECTIONS = [
    "Identify actionable questions about missed dialysis sessions and adherence.",
    "Precision dosing of beta-lactams in critically ill adults",
    "老年多重用药与跌倒风险",
    "Gout: which meta-analysis topics are open?",
    "SGLT2 inhibitors and kidney outcomes in type 2 diabetes",
]
MODULES = [
    "M1_PROBLEM_LANDSCAPE", "M2_RESEARCH_ECOSYSTEM", "M3_EVIDENCE_SYSTEM",
    "M4_SCIENTIFIC_CONTRADICTION", "M5_BREAKTHROUGH_OPPORTUNITY", "M6_RESEARCH_AGENDA",
]
DESIGNS = ["RCT", "Cohort", "Review", "Meta-analysis", "Case Report", "Other", "Animal Study", "Cross-sectional"]
SUPPORTS = ["direct", "indirect", "speculative"]
WORDS = ["dose", "adherence", "outcome", "transport", "clinic", "renal", "safety", "cohort", "trend", "gap", "target"]
NUMBERS = ["6 g/day", "60-90 mL/min", "<5 mg/L", ">35mg", "12 例", "3%", "AUC/MIC >= 400"]


def digest(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def sentence(rng: random.Random, number_chance: float = 0.2) -> str:
    words = " ".join(rng.choice(WORDS) for _ in range(rng.randint(4, 9)))
    return words + (f" ({rng.choice(NUMBERS)})" if rng.random() < number_chance else "") + "."


def build_case(seed: int) -> dict:
    """A job: direction, optional context, retrieved records, the six module outputs, the judge's unrelated titles."""
    rng = random.Random(seed)
    records = []
    for index in range(rng.randint(4, 40)):
        records.append({
            "id": f"pubmed_{1000 + index}", "pmid": str(1000 + index),
            "title": f"Study {index} of {rng.choice(WORDS)} and {rng.choice(WORDS)}",
            "abstract": sentence(rng, 0.4) + " " + sentence(rng, 0.4),
            "authors": [f"Author{rng.randint(1, 30)}"], "journal": f"Journal {rng.randint(1, 5)}",
            "publication_year": rng.randint(2015, 2026), "doi": f"10.1000/{seed}.{index}",
            "keywords": [rng.choice(WORDS)], "study_design": rng.choice(DESIGNS),
            "is_clinical": rng.random() < 0.5, "publication_types": ["Journal Article"],
            "publication_status": "active",
        })
    pmids = [record["pmid"] for record in records]

    def evidence(count):
        return [
            {"pmid": pmid, "title": next(r["title"] for r in records if r["pmid"] == pmid), "authors": ["A"],
             "year": 2020, "journal": "J", "doi": None, "relevance_score": 0.5, "excerpt": sentence(rng)}
            for pmid in rng.sample(pmids, min(count, len(pmids)))
        ]

    modules = {}
    for module_id in MODULES[:3]:
        modules[module_id] = {
            "data": {"summary": sentence(rng), "llm_deep_analysis": sentence(rng, 0.5), "count": rng.randint(1, 9)},
            "key_insights": [sentence(rng, 0.5) for _ in range(rng.randint(2, 6))],
            "supporting_evidence": evidence(rng.randint(0, 4)),
        }
    sides = rng.sample(pmids, min(len(pmids), 4))
    half = len(sides) // 2
    modules["M4_SCIENTIFIC_CONTRADICTION"] = {
        "data": {"identified_contradictions": [{
            "contradiction_id": "C1", "title": "待复核证据冲突：" + sentence(rng),
            "evidence_A_pmids": sides[:half] or sides, "evidence_B_pmids": sides[half:] or sides,
        }]},
        "key_insights": [sentence(rng) for _ in range(rng.randint(1, 3))],
        "supporting_evidence": evidence(2),
    }
    opportunities = []
    for number in range(rng.randint(1, 4)):
        level = rng.choice(SUPPORTS)
        opportunities.append({
            "opportunity_id": f"BOM{number + 1}",
            "title": ("待验证：" if level == "speculative" else "") + sentence(rng),
            "evidence_pmids": rng.sample(pmids, min(len(pmids), rng.randint(1, 3))),
            "support_level": level, "support_rationale": sentence(rng),
        })
    modules["M5_BREAKTHROUGH_OPPORTUNITY"] = {
        "data": {"opportunities": opportunities},
        "key_insights": [sentence(rng) for _ in range(len(opportunities))],
        "supporting_evidence": evidence(3),
    }
    topics = [{
        "topic_id": f"T{index + 1}", "title": sentence(rng), "source_opportunity_id": item["opportunity_id"],
        "source_evidence_pmids": item["evidence_pmids"], "support_level": item["support_level"],
        "hypothesis": "待验证：" + sentence(rng), "study_design": {"type": rng.choice(["Cohort", "RCT"])},
    } for index, item in enumerate(opportunities)]
    modules["M6_RESEARCH_AGENDA"] = {
        "data": {"research_topics": topics},
        "key_insights": [sentence(rng) for _ in range(len(topics))],
        "supporting_evidence": evidence(2),
    }
    request = {"researchDirection": rng.choice(DIRECTIONS), "outputLanguage": rng.choice(["en", "zh"])}
    if rng.random() < 0.5:
        request["population"] = "Adults receiving maintenance hemodialysis"
        request["resourceConstraints"] = ["Six months", "One part-time analyst"]
    referenced = {pmid for item in opportunities for pmid in item["evidence_pmids"]} | set(sides)
    referenced |= {item["pmid"] for spec in modules.values() for item in spec["supporting_evidence"]}
    unrelated = {
        record["title"] for record in records if record["pmid"] not in referenced and rng.random() < 0.3
    }
    return {"seed": seed, "request": request, "records": records, "modules": modules, "unrelated": sorted(unrelated)}


VOLATILE = {"report_id", "generated_at", "taskId", "task_id", "usage"}


def scrub(value):
    """A JSON value without the fields that differ between two runs of the same job."""
    if isinstance(value, dict):
        return {key: scrub(item) for key, item in value.items() if key not in VOLATILE}
    if isinstance(value, list):
        return [scrub(item) for item in value]
    return value


def make_service(task_service_module, narrative: bool):
    """A TaskService; the tree before this lane has no ``narrative_report`` (its report is always narrative)."""
    if "narrative_report" in inspect.signature(task_service_module.TaskService.__init__).parameters:
        return task_service_module.TaskService(narrative_report=narrative)
    return task_service_module.TaskService()


def run_case(case: dict, *, narrative: bool, delay_seed=None, workdir=None, model_delay: float = 0.0, model_slots: int = 4) -> dict:
    """Run one job; return files (name -> text), captured report text and chapters, and the calls made."""
    import evimed_runner
    from models.schemas import LiteratureRecord, ModuleOutput, SupportingEvidence
    from services import task_service as task_service_module
    from services.llm_service import llm_service
    from services.pubmed_service import PubMedSearchResult, SubQueryOutcome

    workdir = Path(workdir or tempfile.mkdtemp(prefix="topic-case-"))
    records = [LiteratureRecord(**item) for item in case["records"]]
    calls = {"model": [], "judge": []}
    captured = {"content": None, "chapters": []}
    delays = random.Random(delay_seed) if delay_seed is not None else None
    slots = {}
    service = make_service(task_service_module, narrative)

    async def understand(_preprocessed):
        return {
            "pico_entities": {"population": [], "intervention": [], "comparison": [], "outcome": []},
            "synonyms": {}, "logical_structure": "", "concept_groups": [], "sub_queries": ["(q[Title/Abstract])"],
        }

    async def internal(_text):
        return [], None

    async def pubmed(sub_queries, max_results, date_range):
        return PubMedSearchResult(
            records=[record.model_copy(deep=True) for record in records],
            outcomes=[SubQueryOutcome(query=query, status="ok", attempts=1) for query in sub_queries],
        )

    async def module(module_id, **_kwargs):
        spec = case["modules"][module_id]
        return ModuleOutput(
            module_id=module_id, status="success", data=json.loads(json.dumps(spec["data"])),
            key_insights=list(spec["key_insights"]),
            supporting_evidence=[SupportingEvidence(**item) for item in spec["supporting_evidence"]],
        )

    def judge(site, payload):
        calls["judge"].append((site, payload.get("title")))
        return {"relation": "unrelated" if payload.get("title") in case["unrelated"] else "related"}

    async def complete(prompt, *args, **kwargs):
        calls["model"].append(digest(prompt)[:12])
        if delays is not None:
            await asyncio.sleep(delays.random() * 0.01)
        if model_delay:
            # A model client that holds ``model_slots`` requests at once, each taking ``model_delay`` seconds.
            async with slots.setdefault("sem", asyncio.Semaphore(model_slots)):
                await asyncio.sleep(model_delay)
        if "章节大纲" in prompt and "输出格式（JSON）" in prompt:
            return json.dumps({m: {"chapter_title": m, "subsections": [
                {"title": f"sub {m}", "key_argument": "arg", "evidence_needed": "x"}]} for m in MODULES})
        heading = re.search(r'固定写为"## (\d+)\. ([^"]+)"', prompt)
        if heading:
            number, name = heading.groups()
            return f"## {number}. {name}\n\n### {number}.1 Body\n\nChapter text {digest(prompt)[:16]}."
        return ""

    real_generate = service.report_generator.generate
    real_chapter = service.report_generator._generate_chapter

    async def generate(**kwargs):
        report = await real_generate(**kwargs)
        captured["content"] = report.content
        return report

    async def chapter(**kwargs):
        text = await real_chapter(**kwargs)
        captured["chapters"].append((kwargs["chapter_num"], text))
        return text

    service.report_generator.generate = generate
    service.report_generator._generate_chapter = chapter
    # The cover prints the day the report was written, and the fixtures hold digests of whole reports: the day is held at
    # the one the fixtures were captured on (2026-12-11), or every digest changes at midnight (it did, on 2026-12-12).
    from core import new_report_generator as report_module

    class CapturedDay(datetime):
        @classmethod
        def now(cls, tz=None):
            return cls(2026, 12, 11, 12, 0, 0, tzinfo=tz)

    patches = [
        (report_module, "datetime", CapturedDay),
        (llm_service, "analyze_query_structure", understand), (llm_service, "complete", complete),
        (task_service_module, "search_internal_db_with_status", internal),
        (service.pubmed_service, "search_with_subqueries", pubmed),
        (service.analysis_engine, "execute_module", module), (task_service_module, "judge_ask", judge),
    ]
    saved = [(target, name, getattr(target, name)) for target, name, _ in patches]
    for target, name, replacement in patches:
        setattr(target, name, replacement)
    started = time.perf_counter()
    try:
        result = asyncio.run(evimed_runner._analyze_with_service(dict(case["request"]), workdir, service))
    finally:
        for target, name, original in saved:
            setattr(target, name, original)
    elapsed = time.perf_counter() - started
    files = {path.name: path.read_text(encoding="utf-8") for path in sorted(workdir.iterdir())}
    captured["chapters"].sort()
    return {"elapsed": elapsed, "result": result, "files": files, "content": captured["content"],
            "chapters": [text for _number, text in captured["chapters"]], "calls": calls}


def record_fixture(path: Path, seeds, tree: Path) -> None:
    """Run every seed on the tree at ``tree`` (the code before the change) and write what the new code must match."""
    sys.path.insert(0, str(tree))
    fixture = {}
    for seed in seeds:
        out = run_case(build_case(seed), narrative=True)
        content, chapters = out["content"], out["chapters"]
        first, last = content.index(chapters[0]), content.rindex(chapters[-1])
        before, after = content[:first], content[last + len(chapters[-1]):]
        files = out["files"]
        run = scrub(json.loads(files["research-topic-run.json"]))
        core = {key: value for key, value in run.items() if key not in {"content", "releaseReview"}}
        fixture[str(seed)] = {
            "content_sha": digest(content),
            "before": {"length": len(before), "sha": digest(before)},
            "after": {"length": len(after), "sha": digest(after)},
            "unchanged": {name: digest(files[name]) for name in (
                "evidence-records.json", "evidence-stats.json", "module-outputs.json", "research-portfolio.json")},
            "result": scrub(out["result"]),
            "run_sha": digest(json.dumps(run, sort_keys=True, ensure_ascii=False)),
            "run_core_sha": digest(json.dumps(core, sort_keys=True, ensure_ascii=False)),
            "release_review": run["releaseReview"],
            "model_calls": len(out["calls"]["model"]),
            "judge_calls": len(out["calls"]["judge"]),
        }
    path.write_text(json.dumps(fixture, ensure_ascii=False, indent=1), encoding="utf-8")


if __name__ == "__main__":
    # python tests/topic_cases.py <tree> <out.json> <count>   (run with the tree's own interpreter environment)
    record_fixture(Path(sys.argv[2]), range(int(sys.argv[3])), Path(sys.argv[1]).resolve())
