# [IN] Config, query params
# [OUT] complete analysis results in output directory
# [POS] src/bibliometric/pipeline.py - orchestrates the full analysis pipeline

from __future__ import annotations

import json
import logging
import time
from datetime import datetime, timezone

import pandas as pd
from rich.console import Console
from rich.progress import Progress, SpinnerColumn, TextColumn

from bibliometric.config import Config

logger = logging.getLogger(__name__)
console = Console()


def _search_with_fallback(connector, formal_query, user_query, date_from, date_to, max_records):
    pmids = connector.search(formal_query, date_from, date_to, max_records)
    if pmids or formal_query.strip() == user_query.strip():
        return pmids, None
    logger.warning("Formal PubMed strategy returned zero records; retrying the original topic.")
    return connector.search(user_query, date_from, date_to, max_records), user_query


class AnalysisPipeline:
    """Orchestrates the full bibliometric analysis pipeline."""

    def __init__(self, config: Config, query: str, date_from: str = "",
                 date_to: str = "", max_records: int = 0,
                 modules: str = "all", lang: str = "en", extra_pmids: tuple = (),
                 author_normalization: str = "last_fore_or_initials"):
        from bibliometric.cleaning.normalizer import AUTHOR_NORMALIZATION_MODES
        if author_normalization not in AUTHOR_NORMALIZATION_MODES:
            raise ValueError(f"Unsupported author_normalization: {author_normalization!r}")
        self.config = config
        self.query = query
        self.date_from = date_from
        self.date_to = date_to
        self.max_records = max_records or config.max_records
        self.modules = self._parse_modules(modules)
        self.output_dir = config.output_dir
        self.lang = lang
        self.author_normalization = author_normalization
        self.articles = []
        self.stats = {}
        self.networks = {}
        self.search_meta: dict = {}
        self.cleaning_methods: dict = {}
        self.ror_report: dict = {}
        self.methods: dict = {}
        # PMIDs from an internal database (the standalone service): they come
        # first in the retrieval order and count towards the bound.
        self.extra_pmids = tuple(extra_pmids)

    def _parse_modules(self, modules: str) -> set[str]:
        """Parse module selection string."""
        if modules == "all":
            return {"trend", "network", "burst", "timeline",
                    "frontier", "insight", "report", "citation"}
        return set(modules.split(","))

    def run(self):
        """Execute the full pipeline."""
        self._setup_dirs()
        start = time.time()

        with Progress(
            SpinnerColumn(),
            TextColumn("[progress.description]{task.description}"),
            console=console,
        ) as progress:
            self._step_search(progress)
            if not self.articles:
                console.print("[bold red]No articles found. Aborting.[/]")
                return
            self._step_clean(progress)
            if not self.articles:
                console.print("[bold red]No articles after cleaning. Aborting.[/]")
                return
            self._step_statistics(progress)
            self._step_growth(progress)
            self._step_bib_laws(progress)
            if self._need("citation"):
                self._step_citations(progress)
            self._step_charts(progress)

            # Auto-enable dependencies: timeline/frontier need network+burst
            if self._need("timeline") or self._need("frontier"):
                self.modules.add("network")
                self.modules.add("burst")

            if self._need("network"):
                self._step_network(progress)
                self._step_network_charts(progress)
                self._step_vosviewer(progress)

            if self._need("burst"):
                self._step_burst(progress)

            if self._need("timeline") or self._need("frontier"):
                self._step_timeline(progress)

            if self._need("frontier"):
                self._step_frontier(progress)

            if self._need("insight"):
                self._step_insight(progress)

            if self._need("report"):
                self._step_ai_narratives(progress)
                self._step_report(progress)

        elapsed = time.time() - start
        console.print(
            f"\n[bold green]Analysis complete![/] "
            f"({elapsed:.1f}s, {len(self.articles)} articles)"
        )
        console.print(f"Output: {self.output_dir}")

    def _publish(self, phase: str, percent: int, first_look: str | None = None, **counts) -> None:
        """Tell the managed adapter where the job is (best effort; a no-op outside a managed job)."""
        from bibliometric import job_runtime

        job_runtime.write_job_progress(phase, counts or None, percent=percent, first_look=first_look)

    def _need(self, module: str) -> bool:
        return module in self.modules

    def _setup_dirs(self):
        for sub in ["data", "figures", "tables", "vosviewer"]:
            (self.output_dir / sub).mkdir(parents=True, exist_ok=True)

    def _ensure_data_dir(self):
        """Ensure the data subdirectory exists before writing files."""
        (self.output_dir / "data").mkdir(parents=True, exist_ok=True)

    def _step_search(self, progress):
        task = progress.add_task("Searching PubMed...", total=None)
        self._publish("检索 PubMed", 5)

        # Build formal search strategy with MeSH terms
        from bibliometric.pubmed.search_strategy import build_search_strategy
        self.search_strategy = build_search_strategy(
            self.query,
            date_from=self.date_from,
            date_to=self.date_to,
            api_key=self.config.ncbi_api_key or "",
            email=self.config.ncbi_email or "",
        )
        formal_query = self.search_strategy["formal_query"]
        console.print(f"  Search strategy: [dim]{formal_query[:120]}...[/]")

        from bibliometric.pubmed.connector import PubMedConnector
        connector = PubMedConnector(self.config)
        connector.progress = lambda phase, counts: self._publish("下载文献记录", 15, **counts)
        pmids, fallback_query = _search_with_fallback(
            connector, formal_query, self.query,
            self.date_from, self.date_to, self.max_records,
        )
        if fallback_query:
            self.search_strategy["fallback_query"] = fallback_query
            self.search_strategy["fallback_reason"] = "formal_query_zero_results"
        last_search = dict(getattr(connector, "last_search", {}) or {})
        pmids = self._with_internal_pmids(pmids, last_search)
        self._publish("下载文献记录", 15, retrieved=len(pmids), matched=int(last_search.get("total_found", len(pmids))))
        xml_chunks = connector.fetch_details(pmids)
        progress.update(task, completed=True)

        from bibliometric.pubmed.parser import parse_articles
        self.articles = parse_articles(xml_chunks)
        self._save_metadata(last_search, len(pmids), getattr(connector, "last_fetch", {}) or {})
        self._save_raw(self.articles)
        console.print(f"  Retrieved [bold]{len(self.articles)}[/] articles")

    def _with_internal_pmids(self, pmids: list[str], last_search: dict) -> list[str]:
        """Internal-database PMIDs first (deduplicated), cut to the bound; the cut is recorded."""
        if not self.extra_pmids:
            return pmids
        seen = set(pmids)
        added = [p for p in dict.fromkeys(self.extra_pmids) if p not in seen]
        merged = (added + pmids)[: self.max_records]
        last_search["internal_pmids_added"] = len(added)
        last_search["retrieved"] = len(merged)
        last_search["total_found"] = int(last_search.get("total_found", len(pmids))) + len(added)
        last_search["truncated"] = last_search["total_found"] > self.max_records
        return merged

    def _step_clean(self, progress):
        task = progress.add_task("Cleaning data...", total=None)
        self._publish("清洗与去重", 30)
        from bibliometric.cleaning.normalizer import (
            cleaning_methods_summary,
            normalize_articles,
        )
        from bibliometric.cleaning.dedup import deduplicate

        self.articles = normalize_articles(
            self.articles,
            author_normalization=self.author_normalization,
        )
        self.articles = deduplicate(self.articles)

        # Attempt ROR-based institution resolution (network-optional)
        ror_resolved = 0
        try:
            from bibliometric.cleaning.ror_lookup import resolve_institutions, apply_ror_mapping
            if self.config.ror_top_n > 0:
                self.ror_report = {}
                ror_map = resolve_institutions(
                    self.articles, top_n=self.config.ror_top_n, report=self.ror_report,
                )
                apply_ror_mapping(self.articles, ror_map)
                ror_resolved = len(ror_map or {})
        except Exception as exc:
            logger.debug("ROR lookup skipped: %s", exc)

        self.cleaning_methods = cleaning_methods_summary(
            self.author_normalization,
            articles=self.articles,
            ror_resolved=ror_resolved,
        )
        self.methods = self._build_methods_record()
        progress.update(task, completed=True)
        self._save_cleaned()
        self._update_metadata_after_dedup()
        # The first thing a reader can open: the cleaned record table.
        self._publish("清洗完成", 35, first_look="data/cleaned_records.csv", articles=len(self.articles))
        console.print(f"  After cleaning: [bold]{len(self.articles)}[/] articles")

    def _build_methods_record(self) -> dict:
        """Exact cleaning and network parameters applied in this run."""
        return {
            "cleaning": self.cleaning_methods,
            "network": {
                "min_count": 2,
                "max_nodes": {
                    "keyword": self.config.network_max_nodes_keyword,
                    "author": self.config.network_max_nodes_author,
                    "institution": self.config.network_max_nodes_institution,
                    "country": self.config.network_max_nodes_country,
                },
                "selection": "top_frequency_nodes_then_remove_isolates",
                "louvain_random_state": 0,
            },
        }

    def _step_statistics(self, progress):
        task = progress.add_task("Computing statistics...", total=None)
        self._publish("统计分析", 40)
        from bibliometric.analysis.statistics import compute_statistics, save_statistics

        self.stats = compute_statistics(
            self.articles, date_to=self.date_to, date_from=self.date_from, corpus=self.corpus,
        )
        save_statistics(self.stats, self.output_dir)
        self._publish("统计完成", 42, first_look="tables/year_trend.csv")
        progress.update(task, completed=True)

    def _growth_series(self) -> tuple[list[int], list[int], str]:
        """Complete years and their counts: PubMed's census when the bound cut the set, else the sample's."""
        corpus = self.corpus or {}
        census = corpus.get("year_census") or {}
        if corpus.get("truncated") and census:
            # The sample is allocated in proportion to PubMed's own counts, so it is not a
            # Poisson sample of anything; the census (what PubMed matched per year) is.
            by_year = {int(y): int(n) for y, n in census.items() if str(y).isdigit()}
            source = "pubmed_census_by_publication_date"
        else:
            frame = self.stats.get("year_trend")
            by_year = {}
            if frame is not None and not frame.empty:
                by_year = {int(y): int(n) for y, n in zip(frame["year"], frame["count"]) if str(y).isdigit()}
            source = "selected_records_by_recorded_year"
        this_year = datetime.now(timezone.utc).year
        by_year = {y: n for y, n in by_year.items() if 1781 <= y < this_year}  # the running year is partial
        if not by_year:
            return [], [], source
        years = list(range(min(by_year), max(by_year) + 1))  # a year with no record is a real zero
        return years, [by_year.get(y, 0) for y in years], source

    def _step_growth(self, progress):
        """Annual percent change relative to PubMed's own growth; the only source of trend words."""
        task = progress.add_task("Fitting the growth model...", total=None)
        self._publish("拟合发文趋势模型", 45)
        from bibliometric.analysis.growth_model import fit_growth

        years, counts, source = self._growth_series()
        background: list[int] | None = None
        totals_meta: dict = {}
        if len(years) >= 5:
            try:
                from bibliometric.pubmed.connector import PubMedConnector
                connector = PubMedConnector(self.config)
                totals = connector.year_totals(years)
                totals_meta = dict(connector.last_totals)
                if len(totals) >= max(5, len(years) // 2 + 1):
                    background = [totals.get(y, 0) for y in years]  # an unread year has no weight
            except Exception as error:  # noqa: BLE001 - the model degrades to raw counts, labelled
                totals_meta = {"error": f"{type(error).__name__}: {error}"[:200]}
                logger.warning("PubMed annual totals unavailable: %s", error)
        model = fit_growth(years, counts, background)
        model["response"] = source
        model["background"] = totals_meta
        self.stats["growth_model"] = model
        self._ensure_data_dir()
        (self.output_dir / "data" / "growth_model.json").write_text(
            json.dumps({**model, "years": years, "counts": counts, "background_totals": background},
                       indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        progress.update(task, completed=True)

    def _step_bib_laws(self, progress):
        task = progress.add_task("Testing bibliometric laws...", total=None)
        self._publish("检验文献计量定律", 50)
        from bibliometric.analysis.bib_laws import test_bibliometric_laws

        self.stats["bib_laws"] = test_bibliometric_laws(
            self.articles, self.stats, author_normalization=self.author_normalization,
        )
        progress.update(task, completed=True)

    def _step_charts(self, progress):
        task = progress.add_task("Generating charts...", total=None)
        self._publish("生成图表", 65)
        from bibliometric.visualization.trend_charts import generate_trend_charts

        generate_trend_charts(self.stats, str(self.output_dir),
                              lang=getattr(self, "_report_lang", self.lang))
        progress.update(task, completed=True)

    def _step_network(self, progress):
        task = progress.add_task("Building networks...", total=None)
        self._publish("构建合作与共现网络", 72)
        from bibliometric.analysis.matrix_builder import build_matrices, save_matrices
        from bibliometric.analysis.network_analyzer import analyze_networks

        matrices = build_matrices(self.articles)
        save_matrices(matrices, self.output_dir)
        self.networks = analyze_networks(
            matrices, self.output_dir,
            max_nodes={
                "keyword": self.config.network_max_nodes_keyword,
                "author": self.config.network_max_nodes_author,
                "institution": self.config.network_max_nodes_institution,
                "country": self.config.network_max_nodes_country,
            },
        )
        progress.update(task, completed=True)

    def _step_network_charts(self, progress):
        task = progress.add_task("Visualizing networks...", total=None)
        from bibliometric.visualization.network_charts import generate_network_charts

        generate_network_charts(self.networks, str(self.output_dir),
                                lang=getattr(self, "_report_lang", self.lang))
        progress.update(task, completed=True)

    def _step_vosviewer(self, progress):
        task = progress.add_task("Exporting VOSviewer files...", total=None)
        from bibliometric.export.vosviewer import export_vosviewer

        export_vosviewer(self.networks, str(self.output_dir))
        progress.update(task, completed=True)

    def _step_burst(self, progress):
        task = progress.add_task("Detecting bursts...", total=None)
        self._publish("检测突现词", 80)
        from bibliometric.analysis.burst_detector import detect_bursts

        self.stats["bursts"] = detect_bursts(
            self.articles, str(self.output_dir),
            lang=getattr(self, "_report_lang", self.lang),
        )
        progress.update(task, completed=True)

    def _step_timeline(self, progress):
        task = progress.add_task("Building timeline...", total=None)
        self._publish("构建主题时间线", 84)
        from bibliometric.analysis.cluster_labeler import label_clusters
        from bibliometric.analysis.timeline_engine import build_timeline

        kw_net = self.networks.get("keyword", {})
        clusters = kw_net.get("clusters", {})
        self.stats["cluster_labels"] = label_clusters(
            clusters, self.articles
        )
        self.stats["timeline"] = build_timeline(
            clusters, self.articles, self.stats.get("cluster_labels", {}),
            str(self.output_dir),
            lang=getattr(self, "_report_lang", self.lang),
        )
        progress.update(task, completed=True)

    def _step_frontier(self, progress):
        task = progress.add_task("Identifying frontiers...", total=None)
        self._publish("识别研究前沿", 87)
        from bibliometric.analysis.frontier_detector import detect_frontiers

        self.stats["frontiers"] = detect_frontiers(
            self.articles,
            self.stats.get("bursts", {}),
            self.stats.get("cluster_labels", {}),
            self.networks.get("keyword", {}),
            str(self.output_dir),
            query=self.query,
            lang=getattr(self, "_report_lang", self.lang),
        )
        progress.update(task, completed=True)

    def _step_insight(self, progress):
        task = progress.add_task("Mining insights...", total=None)
        self._publish("挖掘洞察", 89)
        from bibliometric.insight.miner import mine_insights

        self.stats["insights"] = mine_insights(
            self.articles, self.stats, self.networks
        )
        progress.update(task, completed=True)

    def _step_citations(self, progress):
        task = progress.add_task("Fetching citations...", total=None)
        self._publish("获取被引数据", 55)
        from bibliometric.analysis.citations import (
            build_bibliographic_coupling_pairs,
            build_cocitation_pairs,
            compute_citation_statistics,
            fetch_citations,
        )

        self.articles, coverage = fetch_citations(
            self.articles,
            openalex_api_key=getattr(self.config, "openalex_api_key", "") or None,
        )
        self.stats["citation_stats"] = compute_citation_statistics(self.articles)
        self.stats["citation_coverage"] = dict(coverage)
        self.stats["cocitation_pairs"] = build_cocitation_pairs(self.articles)
        self.stats["bibliographic_coupling_pairs"] = build_bibliographic_coupling_pairs(
            self.articles
        )
        self._save_citation_artifacts(coverage)
        progress.update(task, completed=True)

    def _save_citation_artifacts(self, coverage: dict) -> None:
        """Write the citation ledger and the two reference-relation tables."""
        self._ensure_data_dir()
        path = self.output_dir / "data" / "citation_coverage.json"
        with open(path, "w", encoding="utf-8") as handle:
            json.dump(dict(coverage), handle, indent=2, ensure_ascii=False)
        table_dir = self.output_dir / "tables"
        table_dir.mkdir(parents=True, exist_ok=True)
        for name, key in (
            ("cocitation_pairs", "cocitation_pairs"),
            ("bibliographic_coupling_pairs", "bibliographic_coupling_pairs"),
        ):
            frame = self.stats.get(key)
            if frame is not None and not frame.empty:
                frame.to_csv(table_dir / f"{name}.csv", index=False)

    def _step_ai_narratives(self, progress):
        task = progress.add_task("Generating AI narratives...", total=None)
        self._publish("撰写分析叙述", 92)
        from bibliometric.insight.ai_narrator import generate_ai_narratives

        self.stats["ai_narratives"] = generate_ai_narratives(
            self.query, self.articles, self.stats, self.networks,
            config=self.config, lang=getattr(self, "_report_lang", self.lang),
        )
        progress.update(task, completed=True)

    def _step_report(self, progress):
        task = progress.add_task("Generating report...", total=None)
        self._publish("生成报告", 97)
        from bibliometric.report.generator import generate_report

        _lang = getattr(self, "_report_lang", self.lang)
        generate_report(
            query=self.query,
            date_from=self.date_from,
            date_to=self.date_to,
            articles=self.articles,
            stats=self.stats,
            networks=self.networks,
            output_dir=str(self.output_dir),
            lang=_lang,
            methods=self.methods or None,
        )
        progress.update(task, completed=True)
        console.print(f"  Report: {self.output_dir / 'report.md'}")

    @property
    def corpus(self) -> dict:
        """What was found, what the bound let through and what is analysed now.

        Every output that prints a count states the analysed number against
        ``total_found``; when the bound cut the set, ``sampling_rule`` says how.
        """
        meta = self.search_meta
        if not meta:
            return {}
        return {
            "total_found": meta["total_found"],
            "retrieved": meta["retrieved"],
            "fetched": meta["total_fetched"],
            "analysed": len(self.articles),
            "max_records": meta["max_records"],
            "truncated": meta["truncated"],
            "sampling_rule": meta["sampling_rule"],
            "year_census": meta["year_census"],
            "allocation": meta["allocation"],
            "fetch_failed_records": meta["fetch_failed_records"],
        }

    def _save_metadata(self, last_search: dict, retrieved: int, fetch: dict | None = None):
        """Record identification and retrieval separately.

        ``total_found`` is what PubMed matched; ``retrieved`` is what the
        max_records bound let through. Collapsing the two made the PRISMA
        identification row always equal the cap.
        """
        self._ensure_data_dir()
        fetch = fetch or {}
        total_found = int(last_search.get("total_found", retrieved))
        meta = {
            "query": self.query,
            "date_from": self.date_from,
            "date_to": self.date_to,
            "max_records": self.max_records,
            "total_found": total_found,
            "retrieved": retrieved,
            "truncated": bool(last_search.get("truncated", total_found > retrieved)),
            "esearch_sort": last_search.get("sort", ""),
            "internal_pmids_added": last_search.get("internal_pmids_added", 0),
            "sampling_rule": last_search.get("sampling_rule", "complete" if total_found <= retrieved else "unrecorded"),
            "year_census": last_search.get("year_census", {}),
            "census_total": last_search.get("census_total", 0),
            "allocation": last_search.get("allocation", {}),
            "fetch_failed_batches": int(fetch.get("failed_batches", 0)),
            "fetch_failed_records": int(fetch.get("failed_records", 0)),
            "searched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            # When PubMed answered (public index metadata: counts and records are as of then).
            "pubmed_fetched_at": {
                "search": last_search.get("fetched_at", ""),
                "records": fetch.get("fetched_at", ""),
            },
            "census_incomplete": last_search.get("census_incomplete", ""),
            "failed_years": last_search.get("failed_years", {}),
            "total_fetched": len(self.articles),
            "search_strategy": getattr(self, "search_strategy", {}),
            "record_field_semantics": {
                "raw_records.json.country": "pubmed_journal_publication_country",
                "cleaned_records.csv.countries": "countries_inferred_from_author_affiliations",
            },
        }
        self.search_meta = meta
        path = self.output_dir / "data" / "search_metadata.json"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(meta, f, indent=2, ensure_ascii=False)

    def _update_metadata_after_dedup(self):
        """Update search metadata with post-dedup article count and applied methods."""
        self._ensure_data_dir()
        path = self.output_dir / "data" / "search_metadata.json"
        try:
            meta = json.loads(path.read_text(encoding="utf-8"))
            meta["after_dedup"] = len(self.articles)
            if getattr(self, "ror_report", None):
                meta["ror"] = self.ror_report
            if self.methods:
                meta["methods"] = self.methods
            self.search_meta = meta
            with open(path, "w", encoding="utf-8") as f:
                json.dump(meta, f, indent=2, ensure_ascii=False)
        except Exception:
            pass

    def _save_raw(self, articles: list[dict]):
        self._ensure_data_dir()
        path = self.output_dir / "data" / "raw_records.json"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(articles, f, indent=2, ensure_ascii=False, default=str)

    def _save_cleaned(self):
        self._ensure_data_dir()
        rows = []
        for a in self.articles:
            rows.append({
                "pmid": a.get("pmid", ""),
                "title": a.get("title", ""),
                "year": a.get("year", ""),
                "journal": a.get("journal", {}).get("title", ""),
                "authors": "; ".join(a.get("authors_normalized", [])),
                "institutions": "; ".join(a.get("institutions", [])),
                "countries": "; ".join(a.get("countries", [])),
                "keywords": "; ".join(a.get("keywords_merged", [])),
                "doi": a.get("doi", ""),
            })
        df = pd.DataFrame(rows)
        df.to_csv(self.output_dir / "data" / "cleaned_records.csv", index=False)
