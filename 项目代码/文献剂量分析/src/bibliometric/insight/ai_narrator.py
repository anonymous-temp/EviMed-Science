# [IN] articles, stats, networks, config
# [OUT] AI-generated narrative sections (intro, discussion, conclusion)
# [POS] src/bibliometric/insight/ai_narrator.py - LLM-powered report narratives

from __future__ import annotations

import json
import logging
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Optional

import pandas as pd

from bibliometric.analysis.network_analyzer import silhouette_text
from bibliometric.analysis.statistics import trend_coverage_note

from bibliometric.insight.templates import (
    describe_trend,
    template_results_authors,
    template_results_authors_zh,
    template_results_citation,
    template_results_citation_zh,
    template_results_clusters,
    template_results_clusters_zh,
    template_results_countries,
    template_results_countries_zh,
    template_results_frontiers,
    template_results_frontiers_zh,
    template_results_hotspots,
    template_results_hotspots_zh,
    template_results_institutions,
    template_results_institutions_zh,
    template_results_journals,
    template_results_journals_zh,
    template_results_keyword_network,
    template_results_keyword_network_zh,
    template_results_trends,
    template_results_trends_zh,
)

logger = logging.getLogger(__name__)


#: The narrative's sections, in three independent model calls. Each section is
#: written from the same data summary and none quotes another, so the calls can
#: run side by side: each is about a third of the output (a third of the time and
#: of the truncation risk), and one failing leaves the other two standing.
NARRATIVE_GROUPS: dict[str, tuple[str, ...]] = {
    "context": ("introduction", "results_trends", "results_authors", "results_institutions",
                "results_journals", "results_countries"),
    "network": ("results_keyword_network", "results_clusters", "results_hotspots",
                "results_frontiers", "results_citation"),
    "synthesis": ("discussion", "conclusion"),
}
_ALL_SECTIONS = tuple(key for keys in NARRATIVE_GROUPS.values() for key in keys)
#: What the last ``_try_deepseek_api`` call found, for ``generate_ai_narratives`` to label.
_last_outcome: dict = {}


def generate_ai_narratives(
    query: str,
    articles: list[dict],
    stats: dict,
    networks: dict,
    config=None,
    lang: str = "en",
) -> dict[str, str]:
    """Generate AI-enhanced narrative sections for the report.

    Tries DeepSeek V4 Pro, then fills what the model did not deliver with
    deterministic smart templates, and says which sections those are: the
    outcome is written to ``stats["narrative_generation"]`` and
    ``data/narrative_generation.json``, so a template is never taken for model
    text. lang: 'en' (default) | 'zh' (Chinese output)
    """
    data_summary = _build_data_summary(query, articles, stats, networks, _search_observation(config))

    # Try LLM APIs
    _last_outcome.clear()
    narratives = _try_deepseek_api(data_summary, config, lang=lang)
    outcome = dict(_last_outcome)
    template = None
    if not narratives:
        template = _smart_template_narratives(query, articles, stats, networks, lang=lang)
        narratives = dict(template)
        logger.info("Using template-based narratives (%s)", outcome.get("reason") or "no LLM API key found")
        generated: list[str] = []
    else:
        generated = [key for key in _ALL_SECTIONS if narratives.get(key)]
        missing = [key for key in _ALL_SECTIONS if not narratives.get(key)]
        if missing:
            template = _smart_template_narratives(query, articles, stats, networks, lang=lang)
            narratives = {**narratives, **{key: template[key] for key in missing if key in template}}
        logger.info("Generated AI-enhanced narratives via LLM (%d of %d sections)", len(generated), len(_ALL_SECTIONS))
        # The model's own sections are checked against the numbers it was shown;
        # template sections are built from those numbers and need no check.
        checked = _check_numbers(
            {key: narratives[key] for key in generated}, _build_llm_prompt(data_summary, lang=lang), articles, config, lang
        )
        narratives = {**narratives, **checked}

    template_sections = [key for key in _ALL_SECTIONS if key not in generated]
    record = {
        "mode": "llm" if not template_sections else ("template" if not generated else "partial_template"),
        "model_sections": generated,
        "template_sections": template_sections,
        "groups": outcome.get("groups", {}),
        "reason": outcome.get("reason", ""),
    }
    stats["narrative_generation"] = record
    output = getattr(config, "output_dir", None)
    if output is not None:
        try:
            data_dir = Path(output) / "data"
            data_dir.mkdir(parents=True, exist_ok=True)
            (data_dir / "narrative_generation.json").write_text(
                json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
            )
        except OSError as error:
            logger.warning("narrative_generation.json not written: %s", error)
    return narratives


def _check_numbers(narratives, shown_text, articles, config, lang):
    """Rewrite out numbers the model was not given, once; record what was found (W3-9)."""
    from bibliometric.insight.number_check import check_narrative_numbers

    years = [int(a["year"]) for a in articles if str(a.get("year", "")).isdigit()]
    span = range(min(years), max(years) + 1) if years else None

    def rewrite(sentences: list[str]) -> list[str]:
        from bibliometric.llm.client import DeepSeekClient

        client = DeepSeekClient.from_config(config) if config else DeepSeekClient()
        if not client.available:
            raise RuntimeError("no model available for the rewrite")
        ask = (
            "请把下面每个句子改写成不含任何数字的句子，保留原意与语言，不新增事实。"
            if lang == "zh" else
            "Rewrite each sentence below so that it contains no numbers, keeping its meaning and language and adding no facts."
        )
        answer = client.complete(
            messages=[{"role": "user", "content": ask + ' Return JSON {"sentences": [...]} with the same count and order.\n'
                       + json.dumps(sentences, ensure_ascii=False)}],
            tier="flash", max_tokens=4096, json_mode=True,
        )
        return client.parse_json(answer)["sentences"]

    checked, record = check_narrative_numbers(narratives, shown_text, rewrite, extra_integers=span)
    output = getattr(config, "output_dir", None)
    if output is not None:
        data_dir = Path(output) / "data"
        data_dir.mkdir(parents=True, exist_ok=True)
        (data_dir / "narrative_number_check.json").write_text(
            json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
        )
    return checked


def _search_observation(config) -> dict:
    """Read this run's preserved query metadata; absence remains unknown."""
    output = getattr(config, "output_dir", None)
    if output is None:
        return {}
    location = Path(output) / "data" / "search_metadata.json"
    if not location.exists():
        return {}
    try:
        if location.is_symlink() or location.stat().st_size > 128 * 1024:
            raise ValueError("search observation unavailable")
        value = json.loads(location.read_text(encoding="utf-8"))
        if not isinstance(value, dict):
            raise ValueError("search observation unavailable")
        fields = ["max_records", "total_found", "retrieved", "total_fetched", "truncated", "esearch_sort", "sampling_rule", "census_total", "fetch_failed_records", "search_strategy"]
        return {field: value[field] for field in fields if field in value}
    except (OSError, ValueError, UnicodeDecodeError):
        logger.warning("Preserved search observation unavailable; narrative coverage remains unknown")
        return {}


def _build_data_summary(query, articles, stats, networks, search_observation=None) -> str:
    """Build concise data summary for LLM prompt."""
    n = len(articles)
    years = sorted(set(str(a.get("year", "")) for a in articles if a.get("year")))

    summary_parts = [
        f"Topic: {query}",
        f"Total articles: {n}, Years: {years[0] if years else '?'}-{years[-1] if years else '?'}",
    ]
    summary_parts.append("[SEARCH OBSERVATION]\n" + json.dumps(search_observation or {}, ensure_ascii=False))

    # Top keywords
    kw_df = stats.get("top_keywords")
    if kw_df is not None and not kw_df.empty:
        top_kw = ", ".join(kw_df.head(10)["keywords_merged"].tolist())
        summary_parts.append(f"Top keywords: {top_kw}")

    # Top countries
    country_df = stats.get("top_countries")
    if country_df is not None and not country_df.empty:
        top_c = ", ".join(country_df.head(5)["countries"].tolist())
        summary_parts.append(f"Top countries: {top_c}")

    # Clusters
    cluster_labels = stats.get("cluster_labels", {})
    if cluster_labels:
        labels = [v.get("en_label", "") for v in cluster_labels.values()]
        summary_parts.append(f"Research clusters: {'; '.join(labels)}")

    # Insights
    insights = stats.get("insights", [])
    for ins in insights[:5]:
        summary_parts.append(f"Insight: {ins.get('title', '')}: {ins.get('description', '')}")

    # Frontiers
    frontiers = stats.get("frontiers", {})
    frontier_df = frontiers.get("frontier_topics")
    if frontier_df is not None and hasattr(frontier_df, "empty") and not frontier_df.empty:
        top_f = ", ".join(frontier_df.head(5)["topic"].tolist())
        summary_parts.append(f"Research frontiers: {top_f}")

    # Citation stats
    cite_stats = stats.get("citation_stats", {})
    if cite_stats:
        summary_parts.append(
            f"H-index: {cite_stats.get('h_index', 'N/A')}, "
            f"Total citations: {cite_stats.get('total_citations', 'N/A')}"
        )

    # Bib laws
    bib_laws = stats.get("bib_laws", {})
    lotka = bib_laws.get("lotka", {})
    if lotka.get("valid"):
        lotka_exp = lotka.get("exponent") or 0
        if lotka.get("gof") == "not_tested":
            summary_parts.append(
                f"Lotka's Law: not tested ({lotka.get('reason', '')}); make no statement on whether it holds"
            )
        else:
            summary_parts.append(
                f"Lotka's Law: discrete power-law MLE exponent={lotka_exp} "
                f"(bootstrap 95% interval {lotka.get('exponent_ci95')}), "
                f"KS distance={lotka.get('ks_distance')}, bootstrap p={lotka.get('p_value')}; "
                f"power law {'rejected' if lotka.get('gof') == 'rejected' else 'not rejected (not proof it holds)'}"
            )
        if lotka_exp > 3.0:
            pct_one = lotka.get("pct_one_paper", 0)
            summary_parts.append(
                f"[CROSS-CHECK WARNING] Lotka exponent={lotka_exp:.2f} indicates "
                f"extremely dispersed authorship ({pct_one:.0%} single-paper authors). "
                f"Do NOT describe this as 'concentrated' or 'dominated by a few'. "
                f"Use 'highly dispersed' or 'fragmented'."
            )

    # --- Per-section data blocks for Results narratives ---

    # [TRENDS DATA]
    year_df = stats.get("year_trend")
    if year_df is not None and not year_df.empty:
        rows = year_df.to_dict("records")
        trend_lines = []
        for r in rows:
            line = f"  {r.get('year')}: {int(r.get('count', 0))}"
            trend_lines.append(line)
        from bibliometric.analysis.growth_model import trend_sentence
        growth = trend_sentence(stats.get("growth_model"), "en")
        if growth:
            growth = ("\nTREND MODEL (the only permitted basis for any direction word such as rising, "
                      "falling or stable; do not compare raw counts yourself): " + growth)
        summary_parts.append(
            "[TRENDS DATA]\n" + "\n".join(trend_lines) + growth
            + "\n" + trend_coverage_note(stats)
            + "\nCoverage metadata: " + json.dumps(stats.get("trend_coverage", {}), ensure_ascii=False)
        )

    # [AUTHORS DATA]
    author_df = stats.get("top_authors")
    if author_df is not None and not author_df.empty:
        top = author_df.head(10).to_dict("records")
        summary_parts.append(
            "[AUTHORS DATA]\n"
            + "\n".join(
                f"  {r.get('authors_normalized', '?')}: {int(r.get('count', 0))}"
                for r in top
            )
        )

    # [INSTITUTIONS DATA]
    inst_df = stats.get("top_institutions")
    if inst_df is not None and not inst_df.empty:
        top = inst_df.head(10).to_dict("records")
        summary_parts.append(
            "[INSTITUTIONS DATA]\n"
            + "\n".join(
                f"  {r.get('institutions', '?')}: {int(r.get('count', 0))}"
                for r in top
            )
        )

    # [JOURNALS DATA]
    journal_df = stats.get("top_journals")
    if journal_df is not None and not journal_df.empty:
        top = journal_df.head(10).to_dict("records")
        summary_parts.append(
            "[JOURNALS DATA]\n"
            + "\n".join(
                f"  {r.get('journal', '?')}: {int(r.get('count', 0))}"
                for r in top
            )
        )

    # [COUNTRIES DATA]
    if country_df is not None and not country_df.empty:
        top = country_df.head(10).to_dict("records")
        summary_parts.append(
            "[COUNTRIES DATA]\n"
            + "\n".join(
                f"  {r.get('countries', '?')}: {int(r.get('count', 0))}"
                for r in top
            )
        )

    # [KEYWORD NETWORK DATA]
    kw_net = networks.get("keyword", {})
    if kw_net:
        quality = kw_net.get("quality", {})
        q_val = quality.get("modularity", 0)
        net_lines = [
            "[KEYWORD NETWORK DATA]",
            f"  Nodes: {kw_net.get('node_count', 0)}, "
            f"Edges: {kw_net.get('edge_count', 0)}",
            f"  Modularity Q: {q_val:.4f}, "
            f"Silhouette: {silhouette_text(quality)}",
            f"  Clusters: {quality.get('num_clusters', 0)}",
        ]
        if q_val < 0.1:
            net_lines.append(
                "  [WARNING] Modularity Q < 0.1: community structure is NOT significant. "
                "Clustering results should be interpreted with extreme caution. "
                "Do NOT describe this as 'tightly interwoven' or 'well-structured'. "
                "State that clustering is unreliable at this modularity level."
            )
        elif q_val < 0.3:
            net_lines.append(
                "  [NOTE] Modularity Q < 0.3: community structure is weak. "
                "Describe clusters cautiously; avoid overstating thematic separation."
            )
        summary_parts.append("\n".join(net_lines))

        # Add keyword centrality data for bridging term analysis
        kw_centrality = kw_net.get("centrality", {})
        if kw_centrality:
            top_between = sorted(kw_centrality.items(),
                                 key=lambda x: x[1].get("betweenness", 0),
                                 reverse=True)[:5]
            top_degree = sorted(kw_centrality.items(),
                                key=lambda x: x[1].get("weighted_degree", 0),
                                reverse=True)[:5]
            summary_parts.append(
                "[KEYWORD CENTRALITY — Top betweenness (bridging terms)]\n"
                + "\n".join(
                    f"  {n}: betweenness={m.get('betweenness',0):.4f}, "
                    f"degree={m.get('degree',0):.4f}, "
                    f"weighted_degree={m.get('weighted_degree',0):.0f}"
                    for n, m in top_between
                )
            )
            summary_parts.append(
                "[KEYWORD CENTRALITY — Top weighted degree (core terms)]\n"
                + "\n".join(
                    f"  {n}: weighted_degree={m.get('weighted_degree',0):.0f}, "
                    f"betweenness={m.get('betweenness',0):.4f}"
                    for n, m in top_degree
                )
            )

    # [CLUSTERS DATA]
    if cluster_labels:
        cluster_lines = []
        for cid, info in sorted(cluster_labels.items()):
            cluster_lines.append(
                f"  #{cid}: {info.get('en_label', 'N/A')} "
                f"({info.get('category', '')}, size={info.get('size', 0)})"
            )
        summary_parts.append("[CLUSTERS DATA]\n" + "\n".join(cluster_lines))

    # [HOTSPOTS DATA]
    burst_data = stats.get("bursts", {})
    burst_df = burst_data.get("burst_terms")
    if burst_df is not None and hasattr(burst_df, "empty") and not burst_df.empty:
        top_bursts = burst_df.head(10).to_dict("records")
        summary_parts.append(
            "[HOTSPOTS DATA]\n"
            + "\n".join(
                f"  {r.get('term', '?')}: strength={r.get('burst_strength', 0):.2f}, "
                f"{r.get('burst_start', '?')}-{r.get('burst_end', '?')}"
                for r in top_bursts
            )
        )

    # [FRONTIERS DATA]
    if frontier_df is not None and hasattr(frontier_df, "empty") and not frontier_df.empty:
        top_fr = frontier_df.head(10).to_dict("records")
        summary_parts.append(
            "[FRONTIERS DATA]\n"
            + "\n".join(
                f"  {r.get('topic', '?')}: score={r.get('frontier_score', 0):.3f}, "
                f"recent_share_ratio={r.get('recent_share_ratio', 0):.2f}, "
                f"novelty={r.get('novelty_score', 0):.2f}, "
                f"burst={r.get('burst_score', 0):.1f}"
                for r in top_fr
            )
        )

    # [AUTHOR NETWORK DATA]
    author_net = networks.get("author", {})
    if author_net and author_net.get("node_count", 0) > 0:
        a_nodes = author_net.get("node_count", 0)
        a_edges = author_net.get("edge_count", 0)
        a_density = 2 * a_edges / (a_nodes * (a_nodes - 1)) if a_nodes > 1 else 0
        a_components = author_net.get("components", [])
        a_centrality = author_net.get("centrality", {})
        net_lines = [
            "[AUTHOR NETWORK DATA]",
            f"  Selected graph scope: {json.dumps(author_net.get('scope', {}), ensure_ascii=False)}",
            f"  Distinct author names in the selected corpus: {len({name for article in articles for name in article.get('authors_normalized', [])})}. Names are not verified individual identities.",
            "  The selected graph cannot establish the presence or absence of communities among all authors.",
            f"  Nodes: {a_nodes}, Edges: {a_edges}, Density: {a_density:.4f}",
        ]
        if a_components:
            net_lines.append(
                f"  Components: {len(a_components)}, "
                f"largest: {a_components[0].get('size', 0)} nodes"
            )
        if a_centrality:
            top3 = sorted(a_centrality.items(),
                          key=lambda x: x[1].get("weighted_degree", 0),
                          reverse=True)[:3]
            net_lines.append(
                f"  Top collaborators: "
                + ", ".join(f"{n}(deg={m.get('weighted_degree',0):.0f})" for n, m in top3)
            )
        summary_parts.append("\n".join(net_lines))

    # [COUNTRY NETWORK DATA]
    country_net = networks.get("country", {})
    if country_net and country_net.get("node_count", 0) > 0:
        c_nodes = country_net.get("node_count", 0)
        c_edges = country_net.get("edge_count", 0)
        c_density = 2 * c_edges / (c_nodes * (c_nodes - 1)) if c_nodes > 1 else 0
        c_centrality = country_net.get("centrality", {})
        net_lines = [
            "[COUNTRY NETWORK DATA]",
            f"  Nodes: {c_nodes}, Edges: {c_edges}, Density: {c_density:.4f}",
        ]
        if c_centrality:
            top3 = sorted(c_centrality.items(),
                          key=lambda x: x[1].get("degree", 0),
                          reverse=True)[:3]
            net_lines.append(
                f"  Hub countries: "
                + ", ".join(f"{n}(deg={m.get('degree',0):.3f})" for n, m in top3)
            )
        summary_parts.append("\n".join(net_lines))

    # [CITATION DATA]
    if cite_stats:
        summary_parts.append(
            "[CITATION DATA]\n"
            f"  H-index: {cite_stats.get('h_index', 0)}, "
            f"Total: {cite_stats.get('total_citations', 0)}, "
            f"Mean: {cite_stats.get('mean_citations', 0)}, "
            f"Median: {cite_stats.get('median_citations', 0)}"
        )

    # [PUBLICATION TYPE DATA]
    pub_type_df = stats.get("pub_type_distribution")
    if pub_type_df is not None and not pub_type_df.empty:
        top_types = pub_type_df.head(8).to_dict("records")
        summary_parts.append(
            "[PUBLICATION TYPE DATA]\n"
            + "\n".join(
                f"  {r.get('pub_type', '?')}: {int(r.get('count', 0))}"
                for r in top_types
            )
        )

    return "\n".join(summary_parts)


def _try_deepseek_api(
    data_summary: str,
    config=None,
    lang: str = "en",
) -> Optional[dict[str, str]]:
    """Generate the narrative sections with DeepSeek V4 Pro, one call per group, side by side.

    Returns the sections the model delivered (possibly not all) or None when it
    delivered none; why, per group, is left in ``_last_outcome`` so the caller
    can label what was filled by templates. A failed group never discards the
    others, and nothing here waits longer than the client's call deadline.
    """
    _last_outcome.clear()
    try:
        from bibliometric.llm.client import DeepSeekClient

        client = DeepSeekClient.from_config(config) if config else DeepSeekClient()
        if not client.available:
            _last_outcome.update(reason="no_api_key", groups={})
            return None
        max_tokens = config.llm_max_tokens if config else 12000
    except Exception as error:
        logger.warning("DeepSeek narrative generation failed: %s", error)
        _last_outcome.update(reason=f"client_unavailable: {error}", groups={})
        return None

    def one(item: tuple[str, tuple[str, ...]]):
        name, keys = item
        try:
            response = client.complete(
                messages=[{"role": "user", "content": _build_llm_prompt(data_summary, lang=lang, sections=keys)}],
                tier="pro",
                max_tokens=max_tokens,
                json_mode=True,
            )
            parsed = _parse_llm_response(response, required=keys)
            if not parsed:
                return name, None, "response_not_valid_json_or_incomplete"
            return name, {key: value for key, value in parsed.items() if key in keys}, ""
        except Exception as error:  # noqa: BLE001 - a failed group is labelled, not fatal
            logger.warning("DeepSeek narrative group %s failed: %s", name, error)
            return name, None, f"{type(error).__name__}: {str(error)[:160]}"

    with ThreadPoolExecutor(max_workers=len(NARRATIVE_GROUPS), thread_name_prefix="narrative") as pool:
        outcomes = list(pool.map(one, NARRATIVE_GROUPS.items()))
    merged: dict[str, str] = {}
    groups: dict[str, dict] = {}
    for name, sections, reason in outcomes:
        groups[name] = {"status": "ok" if sections else "failed", "sections": list(NARRATIVE_GROUPS[name])}
        if reason:
            groups[name]["reason"] = reason
        merged.update(sections or {})
    failed = [f"{name}: {info['reason']}" for name, info in groups.items() if info["status"] == "failed"]
    _last_outcome.update(groups=groups, reason="; ".join(failed))
    return merged or None


def _schema_subset(json_schema: str, keys: tuple[str, ...]) -> str:
    """The schema lines of ``keys`` only, in the schema's own order."""
    lines = [line for line in json_schema.splitlines() if any(line.strip().startswith(f'"{key}":') for key in keys)]
    lines = [line.rstrip().rstrip(",") + "," for line in lines]
    if lines:
        lines[-1] = lines[-1].rstrip(",")
    return "{\n" + "\n".join(lines) + "\n}"


def _build_llm_prompt(data_summary: str, lang: str = "en", sections: tuple[str, ...] | None = None) -> str:
    """Build prompt for LLM-powered narrative generation.

    ``sections`` restricts the requested JSON to those keys (one group of the
    narrative); everything else, the rules included, is unchanged.
    """
    if lang == "zh":
        lang_instruction = (
            "【⚠️ 强制语言要求】所有叙述正文必须使用简体中文（Simplified Chinese）书写。"
            "严禁输出韩文、日文、繁体中文或其他任何语言。"
            "学术术语优先使用中文，英文专有名词（药品通用名、基因名等）可在中文后括号内保留英文原词。"
            "JSON的key保持英文，value全部为中文正文。违反此规则的输出视为无效。\n\n"
        )
        task_desc = (
            "生成以下13个叙述段落，内容必须超越数字描述，结合领域专业知识解读数据含义：\n\n"
            "每节采用双层结构：\n"
            "第一层—数据描述（1-2句）：陈述关键定量发现。\n"
            "第二层—分析洞察（2-4句）：解释规律成因、领域意义与实践含义。\n"
        )
        json_schema = (
            "{\n"
            '  "introduction": "2-3段，介绍研究主题背景及开展文献计量分析的必要性，引用Pritchard(1969)、Chen(2006)等方法论文献",\n'
            '  "discussion": "4-5段，综合多维度数据发现，结合领域知识解读意义，讨论证据缺口、方法局限与未来方向",\n'
            '  "conclusion": "1-2段，总结主要发现，向研究者和政策制定者提出具体建议",\n'
            '  "results_trends": "描述选入记录的年度计数及覆盖局限；不能据此推断全领域增长或完整年度产出",\n'
            '  "results_authors": "描述作者产出分布，分析集中/分散模式对领域成熟度和知识领袖涌现的意义",\n'
            '  "results_institutions": "描述机构产出排名，分析机构产出的集中程度（只依据已给出的机构计数）",\n'
            '  "results_journals": "描述期刊分布，分析核心期刊谱揭示的学科定位和受众覆盖",\n'
            '  "results_countries": "描述地理分布，分析国家研究优先级的驱动因素，识别研究公平性差异",\n'
            '  "results_keyword_network": "描述网络指标，分析主题整合/碎片化结构，识别连接子领域的桥接关键词",\n'
            '  "results_clusters": "描述各聚类组成，分析每个聚类代表的研究方向及其相互关联",\n'
            '  "results_hotspots": "描述爆发词、爆发年份与强度，区分持续趋势与短暂峰值（只依据已给出的年份与强度，不推断触发事件）",\n'
            '  "results_frontiers": "描述前沿评分，分析顶级前沿主题的临床/科学意义及其重塑领域格局的潜力",\n'
            '  "results_citation": "描述引用指标，分析分布模式揭示的证据层级及哪类研究驱动领域影响力"\n'
            "}"
        )
        writing_guidelines = (
            "写作规范：\n"
            "- 学术风格，第三人称，流畅段落（正文不用项目符号）\n"
            "- 每个results_*节：4-8句（描述+洞察）\n"
            "- 总篇幅：约2500-3500字（中文字数）\n"
            "- 具体数据驱动，每个洞察须溯源至数据中的具体数字；只引用数据摘要中出现的数字，不自行计算比例、增长率或占比\n"
            "- 运用领域专业知识解释规律，而非仅描述现象\n"
            "- 仅输出JSON，不加Markdown代码围栏\n\n"
            "数据完整性规则（必须严格遵守）：\n"
            "- 若Modularity Q < 0.1：须说明聚类不可靠，禁用\"紧密交织\"或\"结构良好\"等美化表述\n"
            "- 若Modularity Q < 0.3：聚类结构描述须谨慎，避免夸大主题边界\n"
            "- 若出现[CROSS-CHECK WARNING]：严格按其指示执行\n"
            "- 按检索范围与年份来源解释样本计数；不得从当前月份推造年化值或完整年度覆盖\n"
            "- discussion与所有结果解释仅适用于选入、可能受上限截取的书目元数据；不得把全领域增长或完整年度趋势当作结论\n"
            "- 实际检索字段、排序、上限与回退以SEARCH OBSERVATION保存的检索式和记录为准；未知信息不得补造\n"
            "- 禁止捏造数据中未出现的具体研究名称、作者发现或临床试验结果\n"
            "- discussion中对解释性判断须使用模糊限定语（可能、提示、表明、有待验证）\n"
            "【最终提醒】输出语言=简体中文。禁止韩文，禁止日文，禁止英文正文。"
        )
    else:
        lang_instruction = ""
        task_desc = (
            "YOUR TASK: Generate narrative sections that go beyond describing numbers. "
            "For each section, follow this two-layer structure:\n\n"
            "LAYER 1 — DATA DESCRIPTION (1-2 sentences): State the key quantitative findings.\n"
            "LAYER 2 — ANALYTICAL INSIGHT (2-4 sentences): Explain WHY these patterns exist, "
            "what they MEAN for the field, and what IMPLICATIONS they carry. Draw on your "
            "domain knowledge to contextualize the data.\n"
        )
        json_schema = """{
  "introduction": "2-3 paragraphs introducing the topic and justifying the bibliometric study. Cite Pritchard 1969, Chen 2006. Include domain-specific context.",
  "discussion": "4-5 substantive paragraphs synthesizing findings with domain knowledge. Reference specific data. Discuss evidence gaps and future directions.",
  "conclusion": "1-2 paragraphs with specific recommendations for researchers and policymakers.",
  "results_trends": "Describe selected-record year counts and coverage limits, not field-wide growth or complete calendar-year output.",
  "results_authors": "Productivity distribution + analysis of concentration pattern and field maturity.",
  "results_institutions": "Institutional rankings + analysis of how concentrated output is (from the counts given only).",
  "results_journals": "Journal distribution + analysis of disciplinary identity and audience reach.",
  "results_countries": "Geographic distribution + analysis of national research drivers and equity gaps.",
  "results_keyword_network": "Network metrics + analysis of thematic integration vs fragmentation and bridging concepts.",
  "results_clusters": "Cluster composition + analysis of what each cluster represents as a research program.",
  "results_hotspots": "Burst terms with their years and strengths. Distinguish sustained trends from spikes; do not infer triggering events.",
  "results_frontiers": "Frontier scores + analysis of clinical/scientific significance and field-reshaping potential.",
  "results_citation": "Citation metrics + analysis of evidence hierarchy and influence drivers."
}"""
        writing_guidelines = (
            "WRITING GUIDELINES:\n"
            "- Academic tone, third person, flowing prose (no bullet points in text)\n"
            "- Each results_* section: 4-8 sentences total (description + insight)\n"
            "- Total length: 2500-3500 words\n"
            "- Be specific and data-grounded — every insight should trace back to a number in the data; quote only numbers that appear in the data summary and compute no shares, growth rates or percentages of your own\n"
            "- Use your domain knowledge to explain patterns, not just describe them\n"
            "- Return ONLY the JSON, no markdown fences\n\n"
            "DATA INTEGRITY RULES (must follow exactly):\n"
            "- If Modularity Q < 0.1: state clustering is unreliable, do NOT use 'tightly interwoven' or 'well-structured'\n"
            "- If Modularity Q < 0.3: describe community structure as 'weak' or 'modest'\n"
            "- If a [CROSS-CHECK WARNING] appears, follow its instructions exactly\n"
            "- Interpret selected counts using query bounds and recorded-year provenance; do not infer calendar coverage or annualize from the current month\n"
            "- Discussion and all interpretations concern selected, potentially capped bibliographic metadata, not field-wide growth or complete calendar-year trends\n"
            "- Actual query fields, sort, cap and fallbacks come from SEARCH OBSERVATION; never invent missing metadata\n"
            "- Do NOT fabricate specific study names, author findings, or clinical trial results not present in the data\n"
            "- In 'discussion', use hedging language (may, could, suggests, warrants) for interpretive claims"
        )

    role_desc = (
        "你是资深生物医学研究员和文献计量学专家，正在用简体中文为同行评审期刊撰写分析论文。"
        "你对下方研究主题有深刻的领域认知，能够从专业视角解读数据规律。"
        "本任务的输出语言为简体中文，禁止使用韩文（한국어）或日文（日本語）。\n\n"
        if lang == "zh"
        else (
            "You are a senior biomedical researcher and bibliometrics expert writing an "
            "analysis paper for a peer-reviewed journal. You have deep domain knowledge "
            "in the research topic below and can draw on your understanding of the field "
            "to provide meaningful interpretation.\n\n"
        )
    )

    count = len(sections) if sections else 13
    if sections:
        json_schema = _schema_subset(json_schema, sections)
        task_desc = task_desc.replace("13个", f"{count}个")
    data_label = "数据摘要：\n" if lang == "zh" else "DATA SUMMARY:\n"
    sections_label = (
        f"请生成以下{count}个章节的JSON（所有正文用中文）：\n" if lang == "zh"
        else f"Generate exactly these {count} sections in JSON format:\n"
    )

    return (
        f"{role_desc}"
        f"{lang_instruction}"
        f"{data_label}{data_summary}\n\n"
        f"{task_desc}\n"
        f"{sections_label}{json_schema}\n\n"
        f"{writing_guidelines}"
    )


def _parse_llm_response(text: str, required=None) -> Optional[dict[str, str]]:
    """Parse LLM response into sections dict; ``required`` are the keys that must be present."""
    _REQUIRED = set(required) if required else {"introduction", "discussion", "conclusion"}
    _ALL_KEYS = _REQUIRED | {
        "results_trends", "results_authors", "results_institutions",
        "results_journals", "results_countries", "results_keyword_network",
        "results_clusters", "results_hotspots", "results_frontiers",
        "results_citation",
    }

    try:
        # Strip markdown fences if present
        text = text.strip()
        if text.startswith("```"):
            parts = text.split("\n", 1)
            text = parts[1] if len(parts) > 1 else ""
        if text.endswith("```"):
            text = text.rsplit("```", 1)[0]
        text = text.strip()

        result = json.loads(text)
        if all(k in result for k in _REQUIRED):
            # Keep only recognized keys
            return {k: v for k, v in result.items() if k in _ALL_KEYS}
    except (json.JSONDecodeError, KeyError):
        pass

    # Try to extract sections from plain text
    sections = {}
    for section in sorted(_ALL_KEYS):
        start = text.lower().find(f'"{section}"')
        if start >= 0:
            val_start = text.find(":", start) + 1
            val_end = text.find('",', val_start)
            if val_end < 0:
                val_end = text.find('"}', val_start)
            if val_end > val_start:
                sections[section] = text[val_start:val_end].strip().strip('"')

    return sections if _REQUIRED.issubset(sections) else None


def _smart_template_narratives(
    query: str, articles: list[dict], stats: dict, networks: dict, lang: str = "en"
) -> dict[str, str]:
    """Generate intelligent template-based narratives from data patterns."""
    n = len(articles)
    years = sorted(set(str(a.get("year", "")) for a in articles if a.get("year")))
    year_range = f"{years[0]}–{years[-1]}" if years else "the study period"

    # Analyze data patterns for context
    kw_net = networks.get("keyword", {})
    n_clusters = len(kw_net.get("clusters", {}))
    quality = kw_net.get("quality", {})
    q_val = quality.get("modularity", 0)

    cluster_labels = stats.get("cluster_labels", {})
    cluster_names = [v.get("en_label", "") for v in cluster_labels.values()]

    country_df = stats.get("top_countries")
    top_country = ""
    if country_df is not None and not country_df.empty:
        top_country = country_df.iloc[0]["countries"]

    insights = stats.get("insights", [])
    maturity_insight = next(
        (i for i in insights if i.get("category") == "maturity"), None
    )
    stage = "unassessed"
    if maturity_insight:
        stage = maturity_insight.get("evidence", {}).get("stage", "") or "unassessed"

    kw_df = stats.get("top_keywords")
    top_keywords = []
    if kw_df is not None and not kw_df.empty:
        top_keywords = kw_df.head(5)["keywords_merged"].tolist()

    frontiers = stats.get("frontiers", {})
    frontier_df = frontiers.get("frontier_topics")
    frontier_topics = []
    if frontier_df is not None and hasattr(frontier_df, "empty") and not frontier_df.empty:
        frontier_topics = frontier_df.head(3)["topic"].tolist()

    cite_stats = stats.get("citation_stats", {})
    h_index = cite_stats.get("h_index", 0)

    # Describe this corpus without inventing field-wide growth or a research gap.
    intro = (
        f'This analysis describes the selected corpus on "{query}": {n} publications '
        f'with recorded years {year_range}. Bibliometric methods summarize its '
        "publication counts and observed cooccurrence structure. "
        + trend_coverage_note(stats)
    )

    # Build discussion
    disc_parts = []

    # A sample-based heuristic remains a hypothesis in every consumer.
    disc_parts.append(
        f"The selected corpus contains {n} publications with {describe_trend(stats)} distribution across recorded years. "
        + (f"The {stage} maturity label is a sample-based hypothesis, not a measured field-wide stage. "
           if stage != "unassessed" else "Field maturity was not evaluated. ")
        + trend_coverage_note(stats)
    )
    if top_country:
        disc_parts.append(f"Within the selected records, {top_country} is the most frequently represented country.")

    # Paragraph 2: Knowledge structure
    if n_clusters > 0 and cluster_names:
        cluster_desc = ", ".join(f'"{c}"' for c in cluster_names[:4])
        if q_val < 0.1:
            modularity_desc = "unreliable (Q < 0.1)"
            cluster_caveat = (
                "However, the extremely low modularity (Q = {:.4f}) indicates "
                "that these clusters lack statistical significance and should be "
                "interpreted with caution rather than as distinct research streams."
            ).format(q_val)
        elif q_val < 0.3:
            modularity_desc = "weak"
            cluster_caveat = (
                "The modest modularity (Q = {:.4f}) suggests that thematic "
                "boundaries between clusters are not sharply defined."
            ).format(q_val)
        else:
            modularity_desc = "well-defined"
            cluster_caveat = (
                "The betweenness centrality analysis highlights bridging terms "
                "that connect these clusters, potentially representing integrative "
                "research themes or underexplored connections between subfields."
            )
        disc_parts.append(
            f"Network analysis identified {n_clusters} research clusters "
            f"({cluster_desc}), with {modularity_desc} community structure "
            f"(Q = {q_val:.4f}). {cluster_caveat}"
        )

    # Paragraph 3: Hotspots and frontiers
    if top_keywords:
        kw_str = ", ".join(top_keywords[:5])
        disc_parts.append(
            f"The high-frequency keyword analysis identifies {kw_str} as the "
            f"dominant research foci. "
            + (
                f"Notably, the frontier analysis highlights "
                f"{', '.join(frontier_topics)} in the selected sample's score ranking. "
                "Ranking alone establishes neither field-wide growth nor future research importance."
                if frontier_topics
                else "Further investigation of emerging subtopics within these "
                f"broad themes would be valuable."
            )
        )

    # Paragraph 4: Implications
    if h_index > 0:
        disc_parts.append(
            f"The h-index of {h_index} over the articles with observed citations "
            "describes this citation snapshot, not growth over time. "
            f"These findings have several practical implications: researchers "
            f"entering this field should consider the identified knowledge gaps "
            f"and emerging frontiers; funding agencies can use the cluster analysis "
            f"to assess portfolio balance; and systematic reviewers can leverage "
            f"the thematic mapping to define review scope."
        )

    discussion = "\n\n".join(disc_parts)

    # Build conclusion
    frontier_sentence = ""
    if frontier_topics:
        frontier_sentence = (
            "The identification of " + ", ".join(frontier_topics)
            + " as research frontiers provides direction for future investigation. "
        )
    conclusion = (
        f"This bibliometric analysis describes the selected corpus on "
        f"\"{query}\": {n} publications with recorded years {year_range}. "
        "Its counts and selected networks describe this sample, not the whole field. "
        f"{frontier_sentence}"
        f"As the field continues to evolve, periodic bibliometric reassessment "
        f"will be valuable for tracking progress and emerging directions.\n\n"
        f"Future studies should consider integrating citation data from multiple "
        f"databases (Scopus, Web of Science) and employing co-citation analysis "
        f"to further elucidate the intellectual structure of this field."
    )

    if lang == "zh":
        return _smart_template_narratives_zh(query, articles, stats, networks, stage, n, year_range,
                                             n_clusters, q_val, cluster_names, top_keywords,
                                             frontier_topics, h_index, top_country)

    return {
        "introduction": intro,
        "discussion": discussion,
        "conclusion": conclusion,
        "results_trends": template_results_trends(stats),
        "results_authors": template_results_authors(stats),
        "results_institutions": template_results_institutions(stats),
        "results_journals": template_results_journals(stats),
        "results_countries": template_results_countries(stats),
        "results_keyword_network": template_results_keyword_network(networks),
        "results_clusters": template_results_clusters(stats),
        "results_hotspots": template_results_hotspots(stats),
        "results_frontiers": template_results_frontiers(stats),
        "results_citation": template_results_citation(stats),
    }


def _smart_template_narratives_zh(
    query, articles, stats, networks, stage, n, year_range,
    n_clusters, q_val, cluster_names, top_keywords, frontier_topics, h_index, top_country
) -> dict[str, str]:
    """中文智能模板叙述（无 LLM 时兜底）。"""
    stage_zh = {"emerging": "新兴", "growing": "快速发展", "mature": "成熟", "stable": "稳定"}.get(stage, "发展中")
    kw_df = stats.get("top_keywords")
    burst_data = stats.get("bursts", {})
    burst_df = burst_data.get("burst_terms")
    frontiers = stats.get("frontiers", {})
    frontier_df = frontiers.get("frontier_topics")
    cite_stats = stats.get("citation_stats", {})

    intro = (
        f'本分析围绕「{query}」选入{n}篇样本文献，记录年份为{year_range}。'
        "文献计量方法用于概括样本文献数量及其已观测的共现关系。"
        + trend_coverage_note(stats, "zh")
    )

    disc_parts = [
        f"本次样本包含{n}篇文献。"
        + (f"{stage_zh}阶段的判断属于基于样本模式的假设，不代表已测定的领域整体阶段。"
           if stage != "unassessed" else "本次未评估领域整体成熟阶段。")
        + trend_coverage_note(stats, "zh")
    ]
    if top_country:
        disc_parts.append(f"在本次选入样本文献中，{top_country}出现频次最高。")

    if n_clusters > 0 and cluster_names:
        cluster_desc = "、".join(f'\"{c}\"' for c in cluster_names[:4])
        if q_val < 0.1:
            mod_desc = "不可靠（Q < 0.1）"
            caveat = f"然而，极低的模块度（Q = {q_val:.4f}）表明这些聚类缺乏统计显著性，须谨慎解读，不宜视为独立研究方向。"
        elif q_val < 0.3:
            mod_desc = "较弱"
            caveat = f"模块度（Q = {q_val:.4f}）较低，提示各聚类间的主题边界并不清晰。"
        else:
            mod_desc = "较为清晰"
            caveat = "中介中心性分析识别出连接各聚类的桥接关键词，可能代表具有整合潜力的跨领域研究方向。"
        disc_parts.append(
            f"网络分析识别出{n_clusters}个研究聚类（{cluster_desc}），"
            f"社区结构{mod_desc}（Q = {q_val:.4f}）。{caveat}"
        )

    if top_keywords:
        kw_str = "、".join(top_keywords[:5])
        if frontier_topics:
            frontier_str = "、".join(frontier_topics)
            disc_parts.append(
                f"高频关键词分析显示，{kw_str}是当前主要研究焦点。"
                f"本次样本的前沿评分排序列出{frontier_str}等方向；"
                "排序本身不能证明全领域增长或未来研究重要性。"
            )
        else:
            disc_parts.append(f"高频关键词分析显示，{kw_str}是当前核心研究焦点，建议后续深入探索其中的新兴子主题。")

    if h_index > 0:
        disc_parts.append(
            f"在取得引用观测值的文献上，本次 h 指数为 {h_index}；它描述引用快照，不能证明随时间增长。"
            f"上述发现具有多方面实践价值：进入该领域的研究者应重点关注已识别的知识缺口与前沿方向；"
            f"资助机构可借助聚类分析评估研究组合的均衡性；"
            f"系统综述团队可利用主题图谱合理界定综述范围。"
        )

    discussion = "\n\n".join(disc_parts)

    if frontier_topics:
        frontier_sentence = f"识别出{', '.join(frontier_topics)}等研究前沿，为后续研究方向提供了重要参考。"
    else:
        frontier_sentence = ""
    conclusion = (
        f"本次文献计量分析梳理了「{query}」的{n}篇样本文献，记录年份为{year_range}，"
        "描述了样本中的名称频次及选入网络的连接结构；这些结果不能代表领域全貌。"
        f"{frontier_sentence}"
        f"随着领域的持续演进，定期开展文献计量再评估对追踪研究进展具有重要意义。\n\n"
        f"未来研究可考虑整合Scopus、Web of Science等多数据库的引用数据，"
        f"并引入共被引分析以进一步厘清该领域的知识结构。"
    )

    # Results sections — Chinese template functions
    return {
        "introduction": intro,
        "discussion": discussion,
        "conclusion": conclusion,
        "results_trends": template_results_trends_zh(stats),
        "results_authors": template_results_authors_zh(stats),
        "results_institutions": template_results_institutions_zh(stats),
        "results_journals": template_results_journals_zh(stats),
        "results_countries": template_results_countries_zh(stats),
        "results_keyword_network": template_results_keyword_network_zh(networks),
        "results_clusters": template_results_clusters_zh(stats),
        "results_hotspots": template_results_hotspots_zh(stats),
        "results_frontiers": template_results_frontiers_zh(stats),
        "results_citation": template_results_citation_zh(stats),
    }
