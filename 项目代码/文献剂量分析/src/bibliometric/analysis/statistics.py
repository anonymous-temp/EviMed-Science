# [IN] list of normalized article dicts
# [OUT] dict of statistical summaries (year_trend, top_authors, etc.)
# [POS] src/bibliometric/analysis/statistics.py - basic descriptive stats

from __future__ import annotations

import json
import logging
from collections import Counter

import pandas as pd

logger = logging.getLogger(__name__)


def compute_statistics(
    articles: list[dict], date_to: str = "", *, date_from: str = "", corpus: dict | None = None
) -> dict:
    """Compute all basic statistics from normalized articles.

    ``corpus`` is what the search recorded (PubMed's total, the bound, the
    sampling rule, the per-year census); it travels with the trend so every
    place that prints a count can state the analysed number against the total.
    """
    stats = {
        "total_articles": len(articles),
        "year_trend": _year_trend(articles),
        "year_census": _year_census_table(corpus),
        "trend_coverage": {
            "status": "selected_records", "query_from": date_from, "query_to": date_to,
            "query_date_field": "pdat" if date_from or date_to else "unrestricted",
            "year_basis_counts": dict(Counter(a.get("year_basis") or "unknown" for a in articles)),
            "corpus": dict(corpus) if corpus else None,
            "year_missing": sum(1 for a in articles if not a.get("year")),
        },
        "missing_counts": _missing_counts(articles),
        "top_authors": _top_items(articles, "authors_normalized", 20),
        "top_institutions": _top_items(articles, "institutions", 20),
        "top_journals": _top_journal(articles, 20),
        "top_countries": _top_items(articles, "countries", 20),
        "top_keywords": _top_items(articles, "keywords_merged", 30),
        "pub_type_distribution": _pub_type_dist(articles),
    }
    logger.info("Computed statistics for %d articles", len(articles))
    return stats


def _year_trend(articles: list[dict]) -> pd.DataFrame:
    """Count observed bibliographic years without guessing calendar coverage."""
    years = [str(a["year"]) for a in articles if a.get("year")]
    return pd.DataFrame(sorted(Counter(years).items()), columns=["year", "count"])


def _missing_counts(articles: list[dict]) -> dict[str, int]:
    """Records without a value, per field: missing, never counted as zero."""
    def journal_name(a):
        j = a.get("journal", {})
        return j if isinstance(j, str) else (j.get("title", "") or j.get("iso", ""))

    return {
        "year": sum(1 for a in articles if not a.get("year")),
        "authors": sum(1 for a in articles if not a.get("authors_normalized")),
        "institutions": sum(1 for a in articles if not a.get("institutions")),
        "countries": sum(1 for a in articles if not a.get("countries")),
        "journal": sum(1 for a in articles if not journal_name(a)),
        "keywords": sum(1 for a in articles if not a.get("keywords_merged")),
    }


def _year_census_table(corpus: dict | None) -> pd.DataFrame | None:
    """PubMed's own count per publication year next to the records taken from it.

    Only a cut set has one: a complete set's year trend is the census.
    """
    census = (corpus or {}).get("year_census") or {}
    if not census:
        return None
    taken = (corpus or {}).get("allocation") or {}
    return pd.DataFrame(
        [(year, int(n), int(taken.get(year, 0))) for year, n in sorted(census.items())],
        columns=["year", "pubmed_count", "retrieved_count"],
    )


def corpus_statement(corpus: dict | None, lang: str = "en") -> str:
    """The analysed count against the total found, and the rule when it was cut."""
    if not corpus or "total_found" not in corpus:
        return ("未记录检索总量，无法说明分析记录占 PubMed 匹配总量的比例。" if lang == "zh"
                else "The PubMed total was not recorded, so the analysed share of it cannot be stated.")
    total, analysed = int(corpus["total_found"]), int(corpus.get("analysed", 0))
    rule = corpus.get("sampling_rule") or "unrecorded"
    lost = int(corpus.get("fetch_failed_records") or 0)
    if lang == "zh":
        text = f"本次分析 {analysed:,} 条记录，PubMed 共匹配 {total:,} 条。"
        if corpus.get("truncated"):
            text += (f"匹配数超过资源上限 {int(corpus.get('max_records', 0)):,}，"
                     f"取样规则：{_rule_text(rule, 'zh')}；各年份的 PubMed 总量见 year_census.csv，"
                     "以下年度趋势以样本计，不是全量。")
        if lost:
            text += f"另有 {lost:,} 条记录因 PubMed EFetch 失败未获取。"
        return text
    text = f"{analysed:,} records were analysed out of {total:,} that PubMed matched. "
    if corpus.get("truncated"):
        text += (f"The match count exceeded the resource bound of {int(corpus.get('max_records', 0)):,}; "
                 f"sampling rule: {_rule_text(rule, 'en')}. PubMed's per-year totals are in year_census.csv, "
                 "and the year trend below describes the sample, not the whole set. ")
    if lost:
        text += f"{lost:,} further records were not obtained because PubMed EFetch failed. "
    return text.rstrip()


def _rule_text(rule: str, lang: str) -> str:
    if rule.startswith("year_stratified_proportional_"):
        order = rule[len("year_stratified_proportional_"):].removesuffix("_within_year")
        return (f"按发表年份分层，各年份按 PubMed 年度计数比例分配名额，年内按 PubMed {order} 顺序取" if lang == "zh"
                else f"stratified by publication year, quota per year proportional to PubMed's count for that year, taken in PubMed {order} order within the year")
    if rule.startswith("first_"):
        return ("无法读取年度计数，按 PubMed 返回顺序取前若干条（不具时间代表性）" if lang == "zh"
                else "the year census could not be read, so the first records in PubMed's own order were taken (not time-representative)")
    return rule


def trend_coverage_note(stats: dict, lang: str = "en") -> str:
    """Describe the query and the selected sample, never a calendar census."""
    coverage = stats.get("trend_coverage")
    if not isinstance(coverage, dict):
        return ("按记录年份汇总样本文献；检索日期边界和年份来源未记录，年度覆盖程度未知。"
                if lang == "zh" else "Selected records are grouped by recorded year; query date bounds and year provenance were not recorded. Calendar coverage is unknown.")
    start = _coverage_bound(coverage, "query_from", lang)
    end = _coverage_bound(coverage, "query_to", lang)
    stated = corpus_statement(coverage.get("corpus"), lang)
    missing = int(coverage.get("year_missing") or 0)
    if missing:
        stated += (f" 另有 {missing:,} 条记录没有出版年份，不在年度计数内。" if lang == "zh"
                   else f" {missing:,} records have no publication year and are not in the year counts.")
    if lang == "zh":
        window = f"检索日期范围：{start}—{end}。"
        return (stated + "按记录年份汇总本次选入样本文献。" + window
                + "记录年份可来自期刊出版年、Medline日期或索引完成年，与检索日期字段不同。"
                + "年度覆盖程度未经确认；以上为实际记录数，不作全年外推。")
    window = f"Query date bounds: {start} to {end}. "
    return (stated + " Counts describe selected records grouped by recorded year. " + window
            + "Recorded years may use journal issue dates, Medline dates or indexing completion, distinct from the query date field. "
            + "Calendar coverage is unverified; observed counts are not extrapolated.")


def _coverage_bound(coverage: dict, key: str, lang: str) -> str:
    value = coverage.get(key)
    if not isinstance(value, str):
        return "未知" if lang == "zh" else "unknown"
    if value == "":
        return "未限定" if lang == "zh" else "unbounded"
    return value


def _top_items(
    articles: list[dict], field: str, top_n: int
) -> pd.DataFrame:
    """Count top-N items from a list-valued field."""
    counter = Counter()
    for art in articles:
        items = art.get(field, [])
        if isinstance(items, list):
            for item in items:
                if item:
                    counter[item] += 1
    top = counter.most_common(top_n)
    return pd.DataFrame(top, columns=[field, "count"])


def _top_journal(articles: list[dict], top_n: int) -> pd.DataFrame:
    """Count top journals by title."""
    counter = Counter()
    for art in articles:
        journal = art.get("journal", {})
        if isinstance(journal, str):
            name = journal
        else:
            name = journal.get("title", "") or journal.get("iso", "")
        if name:
            counter[name] += 1
    top = counter.most_common(top_n)
    return pd.DataFrame(top, columns=["journal", "count"])


def _pub_type_dist(articles: list[dict]) -> pd.DataFrame:
    """Distribution of publication types."""
    counter = Counter()
    for art in articles:
        for pt in art.get("pub_types", []):
            counter[pt] += 1
    top = counter.most_common(20)
    return pd.DataFrame(top, columns=["pub_type", "count"])


def save_statistics(stats: dict, output_dir) -> None:
    """Save statistical tables as CSV files."""
    from pathlib import Path

    tables_dir = Path(output_dir) / "tables"
    tables_dir.mkdir(parents=True, exist_ok=True)

    for key in ["top_authors", "top_institutions", "top_journals",
                 "top_countries", "top_keywords", "pub_type_distribution"]:
        df = stats.get(key)
        if df is not None and isinstance(df, pd.DataFrame) and not df.empty:
            filename = f"{key}.csv"
            df.to_csv(tables_dir / filename, index=False)
            logger.info("Saved %s", filename)

    (tables_dir / "missing_counts.json").write_text(
        json.dumps(stats.get("missing_counts", {}), indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    census_df = stats.get("year_census")
    if census_df is not None and not census_df.empty:
        census_df.to_csv(tables_dir / "year_census.csv", index=False)

    year_df = stats.get("year_trend")
    if year_df is not None and not year_df.empty:
        year_df.to_csv(tables_dir / "year_trend.csv", index=False)
        (tables_dir / "year_trend_coverage.json").write_text(
            json.dumps(stats.get("trend_coverage", {"status": "unknown"}), indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )
