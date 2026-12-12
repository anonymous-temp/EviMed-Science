"""
内部数据库检索服务
优先使用内部知识库，PubMed 作为兜底。

接口地址: POST https://www.evimed.com/api-evimed/FineScreenController/interface/paper
请求体: {"query": "检索词"}
接口会自动拆分 PICO 并返回文献列表。
"""

import asyncio
import logging
import re
from typing import List, Optional

import aiohttp

from models.schemas import LiteratureRecord
from services.study_design import CLINICAL_DESIGNS, DesignRequest

logger = logging.getLogger(__name__)

import os
INTERNAL_DB_URL = os.getenv(
    "INTERNAL_DB_URL",
    "https://www.evimed.com/api-evimed/FineScreenController/interface/paper"
)
REQUEST_TIMEOUT = 30  # 秒
#: Tries of one search when the index times out, cannot be reached or answers 429/5xx, and the first wait.
INTERNAL_DB_ATTEMPTS = 2
INTERNAL_DB_RETRY_SECONDS = 2.0

# 原始 PublicationType / studyDesign → 标准研究设计类型
_PUBTYPE_TO_DESIGN = {
    "meta-analysis": "Meta-analysis",
    "systematic review": "Systematic Review",
    "randomized controlled trial": "RCT",
    "controlled clinical trial": "RCT",
    "clinical trial, phase i": "Clinical Trial",
    "clinical trial, phase ii": "Clinical Trial",
    "clinical trial, phase iii": "Clinical Trial",
    "clinical trial, phase iv": "Clinical Trial",
    "clinical trial": "Clinical Trial",
    "review": "Review",
    "case reports": "Case Report",
    "case report": "Case Report",
    "comparative study": "Comparative Study",
    "observational study": "Cohort",
    "cohort study": "Cohort",
    "case-control study": "Case-Control",
    "cross-sectional study": "Cross-sectional",
    "in vitro": "In Vitro",
    "animal study": "Animal Study",
    # 非研究设计类型 → None（后续用摘要/关键词推断）
    "journal article": None,
    "english abstract": None,
    "multicenter study": "Clinical Study",
    "letter": None,
    "editorial": None,
    "comment": None,
    "news": None,
    "other": None,
}

# 已经是标准类型则直接返回
_STANDARD_DESIGNS = {
    "Meta-analysis", "Systematic Review", "RCT", "Clinical Trial",
    "Non-randomized Trial", "Cohort", "Case-Control", "Cross-sectional",
    "Comparative Study", "Clinical Study", "Review", "Case Report",
    "Case Series", "Animal Study", "In Vitro", "Basic Research", "Other",
}


def _authoritative_design(raw: str) -> Optional[str]:
    """
    将原始 PublicationType 或 studyDesign 字段映射为标准研究设计类型（封闭词表）。
    词表没有给出的，返回 None，由判定模型读取标题、摘要和类型（services/study_design.py）；
    仍无法判断则为 "Other"，不按标题或摘要中的词推断。
    """
    if not raw:
        raw = ""

    if raw in _STANDARD_DESIGNS:
        return raw

    key = raw.strip().lower()
    authoritative = _PUBTYPE_TO_DESIGN.get(key)
    if authoritative:
        return authoritative
    # Fuzzy match on the publication-type vocabulary (a closed list of PubMed/Evimed type names).
    for pattern, design in _PUBTYPE_TO_DESIGN.items():
        if pattern and pattern in key and design:
            return design
    return None


def _map_record(item: dict, idx: int) -> Optional[LiteratureRecord]:
    """将内部接口返回的单条记录映射为 LiteratureRecord，与 PubMed 路径保持一致"""
    try:
        source_id = str(item.get("id") or item.get("paperId") or item.get("pmid") or f"internal_{idx}")
        raw_pmid = str(item.get("pmid") or "").strip()
        # PubMed identifiers are decimal numbers.  Internal compound IDs must
        # remain provenance IDs and must never be rendered as fake PMIDs.
        pmid = raw_pmid if re.fullmatch(r"[1-9][0-9]{0,8}", raw_pmid) else None
        title = item.get("title") or item.get("paperTitle") or "Unknown Title"
        abstract = item.get("abstract") or item.get("paperAbstract") or None
        if abstract:
            abstract = abstract[:2000]

        authors_raw = item.get("authors") or item.get("authorList") or []
        if isinstance(authors_raw, str):
            authors = [a.strip() for a in authors_raw.split(";") if a.strip()]
        else:
            authors = [str(a) for a in authors_raw]

        journal = item.get("journal") or item.get("journalName") or None

        # 年份：兼容 publication_year（下划线）、publicationYear（驼峰）、year、publishYear
        year_raw = (item.get("publication_year")
                    or item.get("year")
                    or item.get("publicationYear")
                    or item.get("publishYear"))
        try:
            publication_year = int(year_raw) if year_raw else None
        except (ValueError, TypeError):
            publication_year = None

        doi = item.get("doi") or None

        keywords_raw = item.get("keywords") or item.get("keyword") or []
        if isinstance(keywords_raw, str):
            keywords = [k.strip() for k in keywords_raw.split(";") if k.strip()]
        else:
            keywords = [str(k) for k in keywords_raw]
        keywords = keywords[:10]

        # mesh_terms：内部数据库可能有，尽量提取
        mesh_raw = item.get("meshTerms") or item.get("mesh_terms") or item.get("mesh") or []
        if isinstance(mesh_raw, str):
            mesh_terms = [m.strip() for m in mesh_raw.split(";") if m.strip()]
        else:
            mesh_terms = [str(m) for m in mesh_raw]
        mesh_terms = mesh_terms[:20]

        # 研究设计：封闭词表先定；词表没有给出的交给判定模型（服务层统一在去重和相关性筛选之后询问）
        raw_design = item.get("studyDesign") or item.get("study_design") or ""
        study_design = _authoritative_design(raw_design)
        is_clinical_raw = item.get("is_clinical")
        request = None
        if study_design is None:
            request = DesignRequest(
                payload={"title": title, "abstract": abstract or "", "publicationTypes": [raw_design]},
                clinical_given=None if is_clinical_raw is None else bool(is_clinical_raw),
            )

        # is_clinical：优先使用 JSON 里的直接值，否则从 study_design 推导
        if is_clinical_raw is not None:
            is_clinical = bool(is_clinical_raw)
        else:
            is_clinical = study_design in CLINICAL_DESIGNS

        # language：默认英文（与 PubMed 一致）
        language = item.get("language") or "en"

        record = LiteratureRecord(
            id=f"internal_{source_id}",
            title=title,
            abstract=abstract,
            authors=authors[:10],
            journal=journal,
            publication_year=publication_year,
            doi=doi,
            pmid=pmid,
            keywords=keywords,
            mesh_terms=mesh_terms,
            study_design=study_design,
            is_clinical=is_clinical,
            language=language,
            citations=int(item.get("citations") or item.get("citationCount") or 0),
        )
        record._design_request = request
        return record
    except Exception as e:
        logger.warning(f"内部数据库记录映射失败(idx={idx}): {e}")
        return None


async def search_internal_db(query: str) -> List[LiteratureRecord]:
    """The records only; see ``search_internal_db_with_status`` for why none came back."""
    records, _ = await search_internal_db_with_status(query)
    return records


async def search_internal_db_with_status(query: str) -> tuple:
    """Search the internal index and say why it returned nothing, when it did.

    Returns ``(records, unavailable)``: ``unavailable`` is ``None`` when the
    index answered (even with no hits) and a short Chinese reason when it
    could not be asked — a timeout, a network error, a non-200 answer, an
    unreadable body. The index is supplementary to PubMed, so its outage never
    fails a job; it is named in the job's diagnosis instead of reading as
    "found nothing" (2026-09-27, the same class as PubMed throttling).

    A request that timed out, could not connect or was answered 429 / 5xx is asked
    again, ``INTERNAL_DB_ATTEMPTS`` times in all, waiting ``INTERNAL_DB_RETRY_SECONDS``
    and then twice that between tries; every request carries ``REQUEST_TIMEOUT``.
    """
    for attempt in range(INTERNAL_DB_ATTEMPTS):
        records, unavailable, transient = await _ask_index_once(query)
        if unavailable is None or not transient or attempt == INTERNAL_DB_ATTEMPTS - 1:
            return records, unavailable
        await asyncio.sleep(INTERNAL_DB_RETRY_SECONDS * 2 ** attempt)
    return [], "内部库检索异常"  # unreachable: the loop returns on its last attempt


async def _ask_index_once(query: str) -> tuple:
    """One request: ``(records, unavailable, transient)``; ``transient`` says another try may be answered."""
    try:
        timeout = aiohttp.ClientTimeout(total=REQUEST_TIMEOUT)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.post(
                INTERNAL_DB_URL,
                json={"query": query},
                headers={"Content-Type": "application/json"},
            ) as resp:
                if resp.status != 200:
                    logger.warning(f"内部数据库接口返回非200状态: {resp.status}")
                    return [], f"内部库接口返回 HTTP {resp.status}", resp.status == 429 or resp.status >= 500
                data = await resp.json(content_type=None)

        # 兼容多种响应结构
        if isinstance(data, list):
            items = data
        elif isinstance(data, dict):
            items = (
                data.get("data")
                or data.get("records")
                or data.get("papers")
                or data.get("result")
                or []
            )
            if not items:
                logger.warning(f"内部数据库响应dict但未找到有效列表，顶层keys: {list(data.keys())}")
        else:
            logger.warning(f"内部数据库接口返回未知格式: {type(data)}")
            return [], "内部库返回了无法识别的格式", False

        logger.info(f"内部数据库原始返回条数: {len(items)}")
        records = []
        for idx, item in enumerate(items):
            record = _map_record(item, idx)
            if record:
                records.append(record)

        logger.info(f"内部数据库检索成功，映射后有效文献: {len(records)}/{len(items)} 篇")
        return records, None, False

    except asyncio.TimeoutError:
        logger.warning(f"内部数据库接口超时（>{REQUEST_TIMEOUT}s）")
        return [], f"内部库接口超时（>{REQUEST_TIMEOUT} 秒）", True
    except aiohttp.ClientError as e:
        logger.warning(f"内部数据库接口网络错误: {e}")
        return [], "内部库接口网络错误", True
    except Exception as e:
        logger.warning(f"内部数据库检索异常: {e}")
        return [], "内部库检索异常", False
