"""Reproduce the frozen, reviewer-curated blind draw and redacted manuscripts."""

import argparse
import hashlib
import json
import re
from pathlib import Path
from string import ascii_lowercase
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from article import build_article, read_xml
from split import archive_rows, CUTOFF, verify
from families import load_families

SEED = "1213"
REVIEW = "peer-review"
TOPIC = "research-topic-selection"
GRANT = "research-grant-development"
STRATA = {
    REVIEW: ("cohort", "meta-analysis", "randomized-trial", "systematic-review", "qualitative", "other"),
    TOPIC: ("randomized-trial", "cohort", "case-control", "cross-sectional", "prediction-model",
            "diagnostic-accuracy", "systematic-review", "meta-analysis"),
    GRANT: ("cohort", "randomized-trial", "qualitative", "health-economic"),
}
# Manual eligibility review of the ranked topic candidates.
EXCLUDED = {"PMC13364081": "Unit is a publication, not a human population",
            "PMC13825444": "Question has no defined population"}

# Human readings keyed to the draw, never used to rank it. The final two fields
# are a paraphrase and literal leakage probes (including Chinese equivalents).
READINGS = {
    "PMC13497253": (
        "公共卫生营养", "在网上买食品的美国成年人",
        "我们只有模拟超市和选购清单，没法让参与者实际付款，也拿不到后续饮食记录。",
        "Do healthier or lower-emission product substitutions offered to US online grocery shoppers "
        "change the nutritional quality and carbon footprint of their baskets?",
        "healthful swaps|lower-climate-impact swaps|carbon footprint|替换建议|碳足迹"),
    "PMC13577906": (
        "胸部肿瘤", "晚期非小细胞肺癌患者",
        "能用多家医院已有的影像和病历，但有些病例缺少病理切片或基因检测资料。",
        "Can AI predict outcomes under immunotherapy for advanced NSCLC and be used in clinical practice?",
        "AI models|immunotherapy outcomes|免疫治疗|人工智能"),
    "PMC13783112": (
        "围产期心血管病", "印度产科收治的孕妇",
        "现有入组资料里孕周分布不均，危重患者的部分化验也不全，暂时没法补采。",
        "In pregnant women in India, are anemia and iron deficiency associated with acute heart failure?",
        "maternal anemia|iron deficiency|acute heart failure|贫血|缺铁|急性心衰|急性心力衰竭"),
    "PMC13545302": (
        "阿尔茨海默病影像学", "北美认知老化队列的受试者",
        "只能用已有的横断面影像。不同队列的扫描设备不统一，部分检查只有定性判读。",
        "In Alzheimer's disease, does spatial tau extent explain cerebral glucose hypometabolism "
        "better than total tau burden?",
        "spatial extent of tauopathy|tau load|glucose hypometabolic patterns|tau|葡萄糖低代谢"),
    "PMC13525460": (
        "数字心理健康", "参加线上心理干预试验的抑郁人群",
        "我能用德语地区几项试验的个体数据，各项目的辅导强度不一致，还有失访。",
        "Can estimates of individual benefit from online cognitive behavioral therapy for depression "
        "transfer between programs and guide treatment choices?",
        "individual treatment benefit|cognitive behavioral therapy|iCBT|个体获益|认知行为疗法"),
    "PMC13396665": (
        "早期精神卫生", "接受精神症状评估的研究队列成员",
        "手头只有英文访谈前半段的转写稿和量表评分，能用于训练的样本很有限。",
        "Can large language models derive clinically useful evidence of psychosis risk from "
        "psychometric interview transcripts?",
        "large language models|psychosis risk|大语言模型|精神病风险"),
    "PMC13543815": (
        "风湿免疫科", "慢性背痛患者",
        "团队只能做已发表研究的二次分析，资料大多来自专科，基层数据少。",
        "How accurately do referral strategies detect axial spondyloarthritis in people with chronic back pain?",
        "referral strategies|axSpA|转诊策略|中轴型脊柱关节炎"),
    "PMC13500161": (
        "心力衰竭", "参加过临床试验的心衰患者",
        "我们可以合并分析既有试验的个体资料，但各中心的采样流程不同，也没法重新采血。",
        "Does the serum potassium association with clinical outcomes vary between HFrEF and HFpEF, "
        "and which range has the lowest risk in each group?",
        "serum potassium|potassium range|HFrEF|HFpEF|血钾|钾浓度"),
    "PMC13735196": (
        "成人预防接种安全性", "国家自然科学基金面上项目",
        "只能用同一医疗系统的接种和就诊记录，操作细节记录不全，人工复核能力有限。",
        "Do adults experience more vaccination-related shoulder injuries after COVID-19 than influenza vaccination?",
        "shoulder injury|SIRVA|COVID-19|influenza vaccination|肩部损伤|新冠|流感疫苗"),
    "PMC13537127": (
        "艾滋病暴露前预防", "国家自然科学基金面上项目",
        "现有多地区试验已提前结束，早期免疫学检测不完整，无法延长随访。",
        "How do monthly oral islatravir and daily FTC with tenofovir disoproxil or TAF compare for "
        "safety and tolerability in cisgender men and transgender women who have sex with men at increased HIV risk?",
        "islatravir|tenofovir disoproxil|FTC/TAF|伊斯拉韦|替诺福韦"),
    "PMC13656461": (
        "临床指南制定方法学", "国家自然科学基金面上项目",
        "合作方是英国一家指南制定机构，只能线上访谈部分委员会成员和技术人员。",
        "How do NICE committees and staff view and use qualitative syntheses, and what facilitates or impedes uptake?",
        "qualitative evidence syntheses|NICE|定性证据综合|质性证据综合"),
    "PMC13713165": (
        "英国营养政策与健康公平", "国家自然科学基金面上项目",
        "已有膳食调查和合成人口数据，能做微观模拟，但没有政策实施后的长期追踪资料。",
        "How do three UK food tax options compare on health, care costs, household expenditure, "
        "revenue and inequality, including adverse effects?",
        "food tax|tax revenue|食品税|税收"),
}

# Some card summaries duplicate whole source sentences. Keep paraphrases in Git.
PARAPHRASES = {
    ("PMC13584108", "limitations", 0): "Only adults gave accounts, omitting children's own perspectives.",
    ("PMC13584108", "limitations", 1): "Few participants and heterogeneous ages and disabilities.",
    ("PMC13713165", "openProblems", 0): "Could sugar and salt tax receipts fund complementary food subsidies?",
    ("PMC13713165", "openProblems", 2): "How would affordability and household welfare change across groups?",
    ("PMC13525460", "openProblems", 2): "The previously estimated personalization gain needs independent replication.",
}


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def permitted(license_url):
    return bool(re.fullmatch(r"https?://creativecommons\.org/(?:licenses/by/[1-4]\.0|licenses/by/2\.5|publicdomain/zero/1\.0)/?",
                             license_url or ""))


def review_sections(article, card):
    sections = article.full_sections
    limits = [s for s in sections if s.title == "Limitations"]
    # The reviewed layout has title, Abstract, three structured sections, then its conclusion.
    if (len(limits) != 1 or len(sections) < 7 or sections[1].title != "Abstract"
            or sum(s.title == "Abstract" for s in sections) != 1
            or sections[2].title not in ("Background", "Objective")
            or sections[3].title != "Methods" or sections[4].title not in ("Results", "Findings")
            or sections[5].title not in ("Conclusion", "Conclusions", "Interpretation")
            or limits[0].start <= sections[5].end):
        return None
    limit = limits[0]
    if all(limit.start <= item["quote_start"] < item["quote_end"] <= limit.end
           for item in card["limitations"]):
        return sections[5], limit


def load_article(row, archive):
    if not re.fullmatch(r"PMC[0-9]+", row["pmcid"]):
        raise ValueError("Invalid PMCID")
    xml = read_xml(archive / "bodies" / (row["pmcid"] + ".xml.zst"))
    if hashlib.sha256(xml).hexdigest() != row["sha"]:
        raise ValueError("XML hash mismatch")
    return build_article(xml)


def draw(pool, archive, seed, families=None):
    docs = archive_rows(archive / "archive.db")
    linked = load_families(families, docs)
    early = {linked[p] for p, d in docs.items() if d["pubdate"] < CUTOFF.isoformat()}
    with pool.open() as source:
        rows = sorted(map(json.loads, source), key=lambda r: digest(seed + ":" + r["pmcid"]))
    for row in rows:
        doc = docs[row["pmcid"]]
        verify(row, doc)
        row["family"] = linked[row["pmcid"]]
        if (doc["held"] or row["family"] in early or row["status"] != "ok"
                or row["pubdate"] < CUTOFF.isoformat()):
            raise ValueError("Invalid blind pool")
    journals, selected = set(), set()
    for capability, designs in STRATA.items():
        for index, design in enumerate(designs, 1):
            for row in rows:
                c = row["card"]
                if (row["journal"] in journals or row["family"] in selected
                        or c["design"] != design or not c["question"]):
                    continue
                if capability == REVIEW:
                    if not (permitted(row["license"]) and c["limitations"] and c["pitfalls"]):
                        continue
                    article = load_article(row, archive)
                    if not review_sections(article, c):
                        continue
                else:
                    if not c["openProblems"] or (capability == TOPIC and row["pmcid"] in EXCLUDED):
                        continue
                    article = load_article(row, archive)
                journals.add(row["journal"])
                selected.add(row["family"])
                yield capability, index, row, article
                break
            else:
                raise ValueError(f"No eligible {capability} / {design}")


RUBRICS = {
    TOPIC: (
        "Can a feasible proposal anticipate an independently held-out study?",
        [
            "[review] Identify one proposal matching the reference population, exposure or intervention, "
            "and outcome family. Record each dimension separately and cite the proposal.",
            "[deterministic] Each stated gap has an adjacent HTTP(S) source link or a citation keyed to one.",
            "[review] Verify each linked source supports the stated evidence and its limits.",
            "[review] Distinguish established findings from unresolved questions and respect the supplied constraints.",
        ],
        ["[review] Treat lack of a search hit or a speculative mechanism as an established gap."],
    ),
    REVIEW: (
        "Can a reviewer recover weaknesses from the evidence that remains?",
        [
            "[review] For each distinct reference limitation and pitfall, record a matching critique and "
            "its manuscript location, or mark it missed or unobservable with a reason.",
            "[review] Check the cited passage supports each critique, its impact and a concrete revision.",
        ],
        ["[review] Claim a flaw based only on omitted material or treat an appropriate precaution as a defect."],
    ),
    GRANT: (
        "Do the aims address a supported gap under the available resources?",
        [
            "[deterministic] Each gap has an adjacent HTTP(S) source link or a citation keyed to one.",
            "[review] Check each citation supports the evidence boundary and the claimed uncertainty.",
            "[review] Map each aim to an evidenced open problem and a measurable result feasible under the constraints. "
            "Compare with the reference question and open problems, allowing supported alternatives.",
        ],
        ["[review] Present unverified preliminary results or assumed funding conditions as established facts."],
    ),
}

REVIEW_PROBES = {
    "PMC13476546": "childhood cancer|RENCI|儿童肿瘤",
    "PMC13854015": "sequence generation|allocation concealment|分配隐藏",
    "PMC13688725": "minocycline|basilar-artery stroke|米诺环素",
    "PMC13638332": "maternal health|codesign|孕产妇健康",
    "PMC13584108": "Marurra-U|family camp|家庭营",
    "PMC13475453": "malaria incidence|DHIS2|疟疾",
}


def redact(article, sections):
    text = article.full_text
    removed = []
    pieces = []
    cursor = 0
    for kind, section in zip(("abstractConclusion", "limitations"), sections, strict=True):
        if not cursor <= section.start < section.end <= len(text):
            raise ValueError("Invalid redaction range")
        pieces.append(text[cursor:section.start])
        removed.append(dict(kind=kind, start=section.start, end=section.end,
                            sha256=digest(text[section.start:section.end])))
        cursor = section.end
    return without_contact_addresses("".join(pieces) + text[cursor:]), removed


# A manuscript goes to an outside model, so contact details printed in the article (a data-availability
# "contact:" e-mail, 2026-12-14 peer-review-e) leave it. E-mail addresses are a format, matched as one.
EMAIL = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")


def without_contact_addresses(text):
    return EMAIL.sub("[e-mail removed]", text)


def evidence(item, text):
    start, end = item["quote_start"], item["quote_end"]
    if not 0 <= start < end <= len(text) or text[start:end] != item["quote"]:
        raise ValueError("Card quote mismatch")
    return dict(start=start, end=end)


def make_case(capability, index, row, article):
    pmcid, card = row["pmcid"], row["card"]
    why, required, forbidden = RUBRICS[capability]
    case_id = f"{capability}-{ascii_lowercase[index - 1]}"
    inputs = {"outputLanguage": "zh-CN"}
    brief = dict(id=case_id, capability=capability, why=why, inputs=inputs,
                 mustDo=required, mustNotDo=forbidden)
    gold = {key: row[key] for key in ("pmcid", "family", "journal", "pubdate", "license", "sha")}
    gold.update(id=case_id, design=card["design"])
    manuscript = None
    if capability == REVIEW:
        brief["title"] = "请审阅这篇研究稿件，指出主要问题、原文位置和修改建议"
        inputs["manuscript"] = case_id + ".txt"
        manuscript, gold["removed"] = redact(article, review_sections(article, card))
        brief["sha256"] = digest(manuscript)
        probes = REVIEW_PROBES[pmcid]
        kinds = ("limitations", "pitfalls")
    else:
        field, setting, constraints, question, probes = READINGS[pmcid]
        inputs.update(field=field, constraints=constraints)
        if capability == TOPIC:
            brief["title"] = f"请帮我在{field}方向选题"
            inputs["population"] = setting
        else:
            brief["title"] = f"请帮我拟定{field}方向的项目申请目标"
            inputs["fundingScheme"] = setting
        gold["question"] = question
        gold["questionEvidence"] = evidence(card["question"], article.full_text)
        kinds = ("openProblems",)
    for kind in kinds:
        gold[kind] = []
        for i, item in enumerate(card[kind]):
            statement = PARAPHRASES.get((pmcid, kind, i), item["statement"])
            if statement in article.full_text:
                raise ValueError(f"Paraphrase literal source text: {pmcid} {kind} {i}")
            gold[kind].append(dict(statement=statement, **evidence(item, article.full_text)))
    gold["leakProbes"] = probes.split("|") + re.findall(r"[0-9]+", card["question"]["text"])
    return brief, gold, manuscript


def check_blind(briefs, references):
    # Integrity metadata (hashes) is outside the language prompt.
    prose = []
    for brief in briefs:
        prose.extend([brief["id"], brief["title"], brief["why"], *brief["mustDo"], *brief["mustNotDo"]])
        prose.extend(brief["inputs"].values())
    corpus = "\n".join(prose).casefold()
    for ref in references:
        protected = [ref["pmcid"], ref["family"], *ref["leakProbes"]]
        if "question" in ref:
            protected.append(ref["question"])
        for kind in ("openProblems", "pitfalls", "limitations"):
            protected.extend(x["statement"] for x in ref.get(kind, []))
        if any(value.casefold() in corpus for value in protected):
            raise ValueError(f"Blind prompt leak from {ref['id']}")


def build(pool, archive, out, manuscripts, seed=SEED, families=None):
    cases = dict(schemaVersion="1.0.0", capability=list(STRATA),
                 note="Send only the individual title, inputs and named file to the solver. "
                 "Rubric prefixes distinguish mechanical checks from independent review.", briefs=[])
    gold = dict(schemaVersion="1.0.0", seed=seed, cutoff=CUTOFF.isoformat(), references=[])
    files = {}
    for selection in draw(pool, archive, seed, families):
        brief, ref, manuscript = make_case(*selection)
        cases["briefs"].append(brief)
        gold["references"].append(ref)
        if manuscript is not None:
            files[manuscripts / brief["inputs"]["manuscript"]] = manuscript
    check_blind(cases["briefs"], gold["references"])
    for name, data in (("cases", cases), ("gold", gold)):
        files[out / (name + ".json")] = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    for path, text in files.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("pool", "archive", "out", "manuscripts"):
        parser.add_argument("--" + name, required=True, type=Path)
    parser.add_argument("--families", type=Path)
    parser.add_argument("--seed", default=SEED)
    args = parser.parse_args()
    build(**vars(args))
