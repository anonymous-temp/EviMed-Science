# [IN] tools/*, llm/client.py, models.py
# [OUT] MRAnalysisResult list
# [POS] mr_agent/analysis/pipeline.py - MR analysis orchestration
"""MR analysis pipeline - orchestrates the complete workflow."""

from __future__ import annotations

try:
    from evimed_judge import ask as judge_ask, ask_async as judge_ask_async
except ImportError:
    def judge_ask(*args, **kwargs):
        return None

    async def judge_ask_async(*args, **kwargs):
        return None


import logging
import os
import re
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Callable

from mr_agent.core.state import save_session
from mr_agent.analysis.delivery import EmptyInterpretationError, MRDeliveryError, require_report_ready
from mr_agent.llm.client import LLMClient
from mr_agent.llm.prompts import (
    GWAS_ID_SELECT,
    GWAS_ID_SCHEMA,
    MR_INTERPRET,
    SYSTEM_MR_SCIENTIST,
    TERM_TRANSLATE,
)
from mr_agent.models import (
    AnalysisSlots,
    DataSource,
    DataSourceType,
    ExposureOutcome,
    GWASEntry,
    InterpretationFailure,
    MRAnalysisResult,
    SessionState,
)
from mr_agent import source_notes
from mr_agent.tools import gwas, umls
from mr_agent.tools.gwas import sanitize_gwas_id
from mr_agent.tools.mr_executor import (
    check_r_environment,
    run_mr_analysis, run_mr_local,
    run_summary_forest,
)

logger = logging.getLogger(__name__)

ProgressCallback = Callable[..., None]


def pair_concurrency() -> int:
    """Exposure-outcome pairs run at once (EVIMED_MR_PAIR_CONCURRENCY, default 3, at least 1).

    Each is its own Rscript (about 120 s on OpenGWAS, mostly waiting for the
    API), so three at once cost three R sessions of memory and cut a six-pair job
    from about twelve minutes toward four.
    """
    try:
        value = int(os.getenv("EVIMED_MR_PAIR_CONCURRENCY", "").strip() or 3)
    except ValueError:
        return 3
    return max(1, value)

def interpret_concurrency() -> int:
    """Result interpretations run at once (EVIMED_MR_INTERPRET_CONCURRENCY, default 3, at least 1).

    Each is one LLM call bounded by the client's total deadline (EVIMED_MR_LLM_CALL_DEADLINE_SECONDS); they are
    independent, so a six-result job waits for about two calls instead of six."""
    try:
        value = int(os.getenv("EVIMED_MR_INTERPRET_CONCURRENCY", "").strip() or 3)
    except ValueError:
        return 3
    return max(1, value)


_CJK_RE = re.compile(r'[\u4e00-\u9fff\u3400-\u4dbf\uac00-\ud7af'
                      r'\u3040-\u309f\u30a0-\u30ff]')


def _contains_cjk(text: str) -> bool:
    """Check if text contains CJK characters."""
    return bool(_CJK_RE.search(text))


class MRPipeline:
    """Orchestrates the complete MR analysis workflow."""

    def __init__(
        self,
        llm: LLMClient,
        state: SessionState,
        on_progress: ProgressCallback | None = None,
        language: str = "en",
    ):
        self.llm = llm
        self.state = state
        self.on_progress = on_progress or (lambda *args: None)
        self.language = language
        self._progress_lock = threading.Lock()

    def run(self) -> list[MRAnalysisResult]:
        """Execute the full MR pipeline.

        Steps: 1=identify_pairs, 3=data_retrieval, 4=build_and_execute,
               5=complete (2 was the PubMed check for an existing MR study; its
               answer only went to the log, so it was removed and the numbers kept)
        Completed step number is persisted so we can resume after crash.
        """
        slots = self.state.slots
        if not self._validate_slots(slots):
            return []
        # P2-3: R environment check
        r_ok, r_msg = check_r_environment()
        if not r_ok:
            logger.error(f"R environment check failed: {r_msg}")
            self.state.errors.append(r_msg)
            self.on_progress(r_msg, 0.0)
            return []
        # P0-2: Translate CJK terms to English
        self._translate_terms(slots)
        output_dir = self._ensure_output_dir()
        self.on_progress("开始MR分析流程...", 0.0)
        if slots.has_local_sources():
            return self._run_local_path(slots, output_dir)

        done = self.state.last_completed_step

        # Step 1: identify pairs
        if done >= 1:
            eo_pairs = self.state.eo_pairs
        else:
            eo_pairs = self._step1_identify_pairs(slots)
            self.state.eo_pairs = eo_pairs
            self.state.last_completed_step = 1
            save_session(self.state)

        # Step 3: data retrieval (synonyms, GWAS search, GWAS selection)
        if done >= 3:
            merged = self.state.selected_gwas_ids
        else:
            merged = self._run_data_retrieval(eo_pairs, slots)
            self.state.selected_gwas_ids = merged
            self.state.last_completed_step = 3
            save_session(self.state)

        # Step 4: build pairs + execute MR + interpret
        pairs = self._build_pairs(eo_pairs, merged)
        if not pairs:
            return []
        results = self._run_mr_and_interpret(pairs, output_dir, slots)
        self.state.analysis_results = results
        self.state.last_completed_step = 5
        save_session(self.state)
        self.on_progress("MR分析完成!", 1.0)
        return results

    def _run_local_path(
        self, slots: AnalysisSlots, output_dir: Path,
    ) -> list[MRAnalysisResult]:
        """Run pipeline with local data (skips GWAS search steps)."""
        self.on_progress("使用本地数据执行MR分析...", 0.10)
        exp_source = slots.exposure_source or DataSource(
            source_type=DataSourceType.OPENGWAS,
            trait_name=slots.exposure or "",
        )
        out_source = slots.outcome_source or DataSource(
            source_type=DataSourceType.OPENGWAS,
            trait_name=slots.outcome or "",
        )
        self.on_progress("执行MR分析...", 0.30)
        result = self._run_single_with_sources(
            exp_source, out_source, output_dir, slots,
        )
        result.exposure_name = slots.exposure or exp_source.trait_name
        result.outcome_name = slots.outcome or out_source.trait_name
        results = [result]
        results = self._local_bidirectional(
            results, out_source, exp_source, output_dir, slots,
        )
        self.on_progress("解读分析结果...", 0.80)
        results = self._step9_interpret(results)
        require_report_ready(results)
        self.state.analysis_results = results
        self.on_progress("MR分析完成!", 1.0)
        return results

    def _local_bidirectional(
        self, results, out_source, exp_source, output_dir, slots,
    ) -> list[MRAnalysisResult]:
        """Run reverse MR if bidirectional enabled (local path)."""
        if not slots.bidirectional:
            return results
        self.on_progress("反向分析...", 0.60)
        if slots.reverse_exposure_source and slots.reverse_outcome_source:
            reverse_exposure, reverse_outcome = slots.reverse_exposure_source, slots.reverse_outcome_source
        else:
            reverse_exposure, reverse_outcome = out_source, exp_source
        rev = self._run_single_with_sources(
            reverse_exposure, reverse_outcome, output_dir, slots,
        )
        rev.exposure_name = slots.outcome or out_source.trait_name
        rev.outcome_name = slots.exposure or exp_source.trait_name
        results.append(rev)
        return results

    def _run_single_with_sources(
        self, exp_source: DataSource, out_source: DataSource,
        output_dir: Path, slots: AnalysisSlots,
    ) -> MRAnalysisResult:
        """Run MR for a single pair using DataSource objects."""
        pair_dir = output_dir / f"{exp_source.display_id()}_{out_source.display_id()}"
        return run_mr_local(
            exposure_source=exp_source,
            outcome_source=out_source,
            output_dir=pair_dir,
            gwas_token=slots.gwas_token or "",
        )

    def _validate_slots(self, slots: AnalysisSlots) -> bool:
        """Validate that required slots are filled."""
        if not slots.exposure or not slots.outcome:
            logger.error("Missing exposure or outcome in slots")
            self.state.errors.append("暴露变量或结局变量缺失，无法执行分析。")
            return False
        return True

    def _translate_terms(self, slots: AnalysisSlots) -> None:
        """Translate CJK terms to English for GWAS search compatibility."""
        if slots.exposure and _contains_cjk(slots.exposure):
            slots.exposure = self._translate_single(slots.exposure)
        if slots.outcome and _contains_cjk(slots.outcome):
            slots.outcome = self._translate_single(slots.outcome)
        translated = []
        for o in slots.additional_outcomes:
            translated.append(self._translate_single(o) if _contains_cjk(o) else o)
        slots.additional_outcomes = translated

    def _translate_single(self, term: str) -> str:
        """Translate a single term from CJK to English via LLM."""
        try:
            prompt = TERM_TRANSLATE.format(term=term)
            result = self.llm.chat(
                messages=[{"role": "user", "content": prompt}],
                system=SYSTEM_MR_SCIENTIST,
                max_tokens=100,
                model_tier="flash",
            )
            translated = result.strip().strip('"').strip("'")
            if translated:
                self.on_progress(f"翻译: {term} → {translated}", 0.02)
                return translated
        except Exception as e:
            logger.warning(f"Translation failed for '{term}': {e}")
        return term

    def _run_data_retrieval(
        self, eo_pairs: list[ExposureOutcome], slots: AnalysisSlots,
    ) -> dict[str, list[str]]:
        """Steps 3-5: synonyms, GWAS search, GWAS selection."""
        self.on_progress("扩展同义词...", 0.20)
        synonyms = self._step3_expand_synonyms(eo_pairs, slots)
        self.on_progress("检索GWAS数据...", 0.30)
        gwas_map = self._step4_check_gwas(synonyms)
        self.on_progress("选择最佳GWAS ID...", 0.40)
        selected = self._step5_select_gwas(gwas_map)
        return self._merge_synonym_ids(selected, synonyms)

    def _build_pairs(
        self, eo_pairs: list[ExposureOutcome], merged: dict[str, list[str]],
    ) -> list[tuple[str, str, str, str]]:
        """Step 6: generate pairs or handle empty."""
        self.on_progress("生成分析对...", 0.50)
        pairs = self._step6_generate_pairs(eo_pairs, merged)
        if not pairs:
            self._handle_no_pairs(merged)
        return pairs

    def _run_mr_and_interpret(
        self, pairs, output_dir: Path, slots: AnalysisSlots,
    ) -> list[MRAnalysisResult]:
        """Steps 7-9: execute MR, bidirectional, interpret, summary forest."""
        self.on_progress("执行MR分析...", 0.55)
        if slots.bidirectional:
            # Reverse pairs do not read the forward results: both directions share one pool instead of the
            # reverse runs waiting for every forward R run to finish (engines-perf #5).
            results = self._execute_both_directions(pairs, output_dir, slots)
        else:
            results = self._step7_execute_mr(pairs, output_dir, slots)
        self.on_progress("解读分析结果...", 0.85)
        results = self._step9_interpret(results)
        require_report_ready(results)
        if len(results) >= 2:
            self.on_progress("生成汇总Forest Plot...", 0.95)
            run_summary_forest(results, output_dir)
        return results

    def _ensure_output_dir(self) -> Path:
        tmp = Path(tempfile.mkdtemp(prefix="mr_analysis_"))
        self.state.output_dir = tmp
        return tmp

    def _step1_identify_pairs(self, slots: AnalysisSlots) -> list[ExposureOutcome]:
        """Step 1: the exposure-outcome pairs asked for (the primary outcome and every additional one)."""
        return [
            ExposureOutcome(exposure=slots.exposure, outcome=outcome)
            for outcome in slots.all_outcomes()
        ]

    def _step3_expand_synonyms(
        self, pairs: list[ExposureOutcome], slots: AnalysisSlots,
    ) -> dict[str, list[str]]:
        """Step 3: Expand medical synonyms (limit to 3 per term to avoid excessive searches)."""
        if not slots.use_synonyms:
            return {}
        all_terms = set()
        for p in pairs:
            all_terms.add(p.exposure)
            all_terms.add(p.outcome)
        syn_map = {}
        for term in all_terms:
            if not term or not term.strip():
                continue
            syns, unused = umls.lookup_synonyms_umls(term)
            if unused:
                # Said in the result and the methods text, not only in the log:
                # the search terms came from the language model, not from UMLS.
                self.state.note_source_not_used(source_notes.row("umls", "UMLS", unused, "umlsSynonyms", "llm"))
            if not syns:
                syns = umls.get_synonyms_llm(term, self.llm)
            # 只取前3个同义词，避免产生过多 GWAS 搜索请求
            syn_map[term] = syns[:3]
        return syn_map

    def _step4_check_gwas(self, synonyms: dict[str, list[str]]) -> dict[str, list[GWASEntry]]:
        """Step 4: Check GWAS data availability (concurrent searches)."""
        gwas_map: dict[str, list[GWASEntry]] = {}
        slots = self.state.slots
        all_terms: set[str] = set()
        if slots.exposure:
            all_terms.add(slots.exposure)
        if slots.outcome:
            all_terms.add(slots.outcome)
        for term_syns in synonyms.values():
            all_terms.update(s for s in term_syns if s)

        valid_terms = [t for t in all_terms if t and t.strip()]
        logger.info(f"GWAS搜索词列表({len(valid_terms)}): {valid_terms}")
        self.on_progress(f"并发搜索 {len(valid_terms)} 个词的GWAS数据...", 0.30)

        def _search_one(term: str) -> tuple[str, list[GWASEntry]]:
            try:
                results = gwas.search_gwas_ids(term, max_pages=3)
                logger.info(f"GWAS搜索 '{term}' → {len(results)} 条")
                return term, results
            except gwas.OpenGwasAuthError:
                # A refused credential is not a search that found nothing, and
                # every other term will be refused too. Let it out so the run
                # reports the token rather than the research question.
                raise
            except Exception as e:
                logger.warning(f"GWAS search failed for '{term}': {e}")
                return term, []

        with ThreadPoolExecutor(max_workers=5) as pool:
            futures = {pool.submit(_search_one, t): t for t in valid_terms}
            for future in as_completed(futures):
                try:
                    term, entries = future.result()
                except gwas.OpenGwasAuthError as error:
                    self.state.errors.append(str(error))
                    raise
                self.on_progress(f"正在搜索 {term} 的GWAS数据...", 0.30)
                if entries:
                    gwas_map[term] = entries
                else:
                    logger.warning(f"GWAS搜索 '{term}' 返回0条结果，该词将被跳过")

        self.state.gwas_entries = gwas_map
        return gwas_map

    def _step5_select_gwas(self, gwas_map: dict[str, list[GWASEntry]]) -> dict[str, list[str]]:
        """Step 5: LLM selects best GWAS IDs."""
        selected: dict[str, list[str]] = {}
        for term, entries in gwas_map.items():
            if not entries:
                continue
            available = {entry.gwas_id for entry in entries}
            submitted = {entry.gwas_id for entry in entries[:50]}
            def original_selection(term=term, entries=tuple(entries), available=frozenset(available)):
                result = self.llm.chat_structured(
                    prompt=GWAS_ID_SELECT.format(trait=term, datasets=gwas.format_gwas_for_llm(entries)),
                    schema=GWAS_ID_SCHEMA, system=SYSTEM_MR_SCIENTIST,
                )
                raw_ids = result.get("selected_ids") or result.get("selected_gwas_ids") or []
                return {"selectedIds": [gid for gid in self._validate_selected_ids(raw_ids) if gid in available]}

            judgment = judge_ask("J9", {"trait": term, "candidates": [
                {"id": entry.gwas_id, "trait": entry.trait, "description": f"Population: {entry.population}; sample size: {entry.sample_size}; year: {entry.year}"} for entry in entries[:50]
            ]}, baseline=original_selection)
            ids = []
            if isinstance(judgment, dict) and isinstance(judgment.get("candidates"), list):
                ranked = [row for row in judgment["candidates"] if isinstance(row, dict)
                          and isinstance(row.get("id"), str) and row.get("id") in submitted and isinstance(row.get("relevance"), (float, int))
                          and not isinstance(row.get("relevance"), bool) and 0.9 <= row["relevance"] <= 1]
                counts = {}
                for row in judgment["candidates"]:
                    if isinstance(row, dict) and isinstance(row.get("id"), str):
                        counts[row["id"]] = counts.get(row["id"], 0) + 1
                ranked = [row for row in ranked if counts[row["id"]] == 1]
                ranked.sort(key=lambda row: row["relevance"], reverse=True)
                ids = [row["id"] for row in ranked[:1]]
            if not ids:
                try:
                    ids = original_selection()["selectedIds"]
                except Exception:
                    ids = []
            if not ids:
                exact = entries[0] if entries[0].trait.strip().casefold() == term.strip().casefold() else None
                if exact:
                    ids = [exact.gwas_id]
                else:
                    self.on_progress(f"未能可靠匹配 {term} 的GWAS，跳过该性状", 0.40)
            if ids:
                selected[term] = ids
                self.on_progress(f"已选择 {term} 的GWAS: {', '.join(ids)}", 0.40)
        return selected

    def _validate_selected_ids(self, ids: list) -> list[str]:
        """Validate and sanitize selected GWAS IDs."""
        valid = []
        for gid in ids:
            try:
                valid.append(sanitize_gwas_id(str(gid)))
            except ValueError:
                logger.warning(f"Skipping invalid GWAS ID: {gid}")
        return valid

    def _merge_synonym_ids(
        self, selected: dict[str, list[str]],
        synonyms: dict[str, list[str]],
    ) -> dict[str, list[str]]:
        """Merge GWAS IDs from synonyms back to original terms."""
        merged = dict(selected)
        for original, syns in synonyms.items():
            if original not in merged:
                merged[original] = []
            for syn in syns:
                self._merge_syn_ids(merged, original, syn, selected)
        return merged

    def _merge_syn_ids(self, merged, original, syn, selected) -> None:
        """Merge IDs from a single synonym into the merged dict."""
        if syn not in selected or syn == original:
            return
        for gid in selected[syn]:
            if gid not in merged[original]:
                merged[original].append(gid)

    def _step6_generate_pairs(
        self, eo_pairs: list[ExposureOutcome], selected: dict[str, list[str]],
    ) -> list[tuple[str, str, str, str]]:
        """Step 6: Generate (exp_id, out_id, exp_name, out_name) pairs."""
        pairs = []
        seen: set[tuple[str, str]] = set()
        for eo in eo_pairs:
            exp_ids = selected.get(eo.exposure, [])
            out_ids = selected.get(eo.outcome, [])
            if not exp_ids or not out_ids:
                continue
            # Use best outcome ID; try up to 3 exposure IDs as fallback candidates.
            # All are appended — _step7 runs them in parallel and keeps valid results.
            oid = out_ids[0]
            for eid in exp_ids[:3]:
                if eid == oid:
                    continue
                key = (eid, oid)
                if key in seen:
                    continue
                seen.add(key)
                pairs.append((eid, oid, eo.exposure, eo.outcome))
        return pairs

    def _handle_no_pairs(self, selected: dict[str, list[str]]) -> None:
        """Log and record error when no valid GWAS pairs found."""
        exp = self.state.slots.exposure
        out = self.state.slots.outcome
        exp_found = exp in selected
        out_found = out in selected
        msg = f"无法找到有效的GWAS数据对。"
        if not exp_found:
            msg += f" 暴露变量'{exp}'无匹配GWAS数据。"
        if not out_found:
            msg += f" 结局变量'{out}'无匹配GWAS数据。"
        logger.error(msg)
        self.state.errors.append(msg)

    def _step7_execute_mr(
        self, pairs: list[tuple[str, str, str, str]],
        output_dir: Path, slots: AnalysisSlots,
    ) -> list[MRAnalysisResult]:
        """Step 7: Execute MR analysis for each exposure-outcome combination.

        Pairs may include fallback IDs for the same E-O combination: they are
        tried in order and the rest are skipped once one gives a valid result
        (n_instruments > 0). Different E-O combinations are independent R runs
        in their own directories, so they run concurrently (at most
        ``pair_concurrency()``, 3 by default); the returned list is in the
        order of ``pairs``, exactly as the serial loop returned it.
        """
        groups = self._forward_groups(pairs)
        workers = min(pair_concurrency(), len(groups)) or 1
        if workers <= 1:
            collected = [item for indexes in groups.values() for item in self._run_group(pairs, indexes, output_dir, slots)]
        else:
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="evimed-mr-pair") as pool:
                collected = [item for batch in pool.map(lambda indexes: self._run_group(pairs, indexes, output_dir, slots),
                                                        groups.values()) for item in batch]
        return [result for _, result in sorted(collected, key=lambda item: item[0])]

    @staticmethod
    def _forward_groups(pairs: list[tuple[str, str, str, str]]) -> dict[tuple[str, str], list[int]]:
        """Pair indexes by exposure-outcome combination; fallback ids of one combination stay in one group."""
        groups: dict[tuple[str, str], list[int]] = {}
        for index, (_eid, _oid, exp_name, out_name) in enumerate(pairs):
            groups.setdefault((exp_name, out_name), []).append(index)
        return groups

    def _run_group(self, pairs, indexes: list[int], output_dir: Path, slots: AnalysisSlots) -> list[tuple[int, MRAnalysisResult]]:
        """One combination's candidates in order, skipping the rest once one has instruments."""
        total = len(pairs)
        produced: list[tuple[int, MRAnalysisResult]] = []
        for position, index in enumerate(indexes):
            eid, oid, exp_name, out_name = pairs[index]
            if position and any(result.n_instruments > 0 for _, result in produced):
                logger.info(f"跳过备选 {eid}→{oid}，同E-O对已有有效结果")
                continue
            pct = 0.55 + (0.2 * (index / max(total, 1)))
            self._progress(f"分析 {eid} → {oid} ({index + 1}/{total})", pct)
            result = self._run_single(eid, oid, exp_name, out_name, output_dir, slots)
            if result.n_instruments > 0:
                self._progress(f"{eid} → {oid}: {result.n_instruments} IVs", pct)
            produced.append((index, result))
        return produced

    def _run_reverse(self, pairs, item: tuple[int, tuple[str, str, str, str]], output_dir: Path,
                     slots: AnalysisSlots) -> MRAnalysisResult:
        i, (eid, oid, exp_name, out_name) = item
        total = len(pairs)
        self._progress(f"反向分析 {oid} → {eid} ({i + 1}/{total})", 0.75 + (0.1 * (i / max(total, 1))))
        return self._run_single(oid, eid, out_name, exp_name, output_dir, slots)

    def _execute_both_directions(self, pairs, output_dir: Path, slots: AnalysisSlots) -> list[MRAnalysisResult]:
        """Steps 7 and 8 in one pool of ``pair_concurrency()`` workers; the list is the forward results in pair order
        followed by the reverse results in pair order, exactly as the two steps returned it one after the other."""
        groups = self._forward_groups(pairs)
        workers = min(pair_concurrency(), len(groups) + len(pairs)) or 1
        if workers <= 1:
            forward = [item for indexes in groups.values() for item in self._run_group(pairs, indexes, output_dir, slots)]
            reverse = [self._run_reverse(pairs, item, output_dir, slots) for item in enumerate(pairs)]
        else:
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="evimed-mr-pair") as pool:
                forward_jobs = [pool.submit(self._run_group, pairs, indexes, output_dir, slots) for indexes in groups.values()]
                reverse_jobs = [pool.submit(self._run_reverse, pairs, item, output_dir, slots) for item in enumerate(pairs)]
                forward = [item for job in forward_jobs for item in job.result()]
                reverse = [job.result() for job in reverse_jobs]
        return [result for _, result in sorted(forward, key=lambda item: item[0])] + reverse

    def _progress(self, message: str, pct: float) -> None:
        """Progress from any pair thread, one at a time (the callback is the caller's, not thread-safe)."""
        with self._progress_lock:
            self.on_progress(message, pct)

    def _step8_bidirectional(
        self, results: list[MRAnalysisResult],
        pairs: list[tuple[str, str, str, str]],
        output_dir: Path, slots: AnalysisSlots,
    ) -> list[MRAnalysisResult]:
        """Step 8: Run reverse MR if bidirectional is enabled (concurrently, results in pair order)."""
        if not slots.bidirectional:
            return results
        total = len(pairs)
        workers = min(pair_concurrency(), total) or 1
        if workers <= 1:
            results.extend(self._run_reverse(pairs, item, output_dir, slots) for item in enumerate(pairs))
        else:
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="evimed-mr-pair") as pool:
                results.extend(pool.map(lambda item: self._run_reverse(pairs, item, output_dir, slots), enumerate(pairs)))
        return results

    def _run_single(
        self, eid: str, oid: str, exp_name: str, out_name: str,
        output_dir: Path, slots: AnalysisSlots,
    ) -> MRAnalysisResult:
        """Run MR for a single exposure-outcome GWAS ID pair."""
        pair_dir = output_dir / f"{eid}_{oid}"
        exposure_metadata = self._metadata_for_gwas_id(eid)
        outcome_type = self._metadata_for_gwas_id(oid).get("effect_type") or "unknown"
        result = run_mr_analysis(
            exposure_id=eid, outcome_id=oid,
            output_dir=pair_dir, gwas_token=slots.gwas_token or "",
            outcome_effect_type=outcome_type,
            exposure_effect_type=exposure_metadata.get("effect_type") or "unknown",
            exposure_population=exposure_metadata.get("population"),
        )
        result.exposure_name = exp_name
        result.outcome_name = out_name
        result.exposure_metadata = self._metadata_for_gwas_id(eid)
        result.outcome_metadata = self._metadata_for_gwas_id(oid)
        from mr_agent.source_context import unknown_scale
        result.exposure_scale = result.exposure_metadata.get("effect_scale") or unknown_scale()
        result.outcome_scale = result.outcome_metadata.get("effect_scale") or unknown_scale()
        result.sample_size_exposure = result.exposure_metadata.get("sample_size")
        result.sample_size_outcome = result.outcome_metadata.get("sample_size")
        return result

    def _metadata_for_gwas_id(self, gwas_id: str) -> dict:
        for entries in self.state.gwas_entries.values():
            for entry in entries:
                if entry.gwas_id == gwas_id:
                    return entry.model_dump(mode="json")
        return {"gwas_id": gwas_id}

    def _step9_interpret(self, results: list[MRAnalysisResult]) -> list[MRAnalysisResult]:
        """Step 9: LLM interprets each result, at most ``interpret_concurrency()`` at once.

        The interpretations are independent, so they run side by side (each call bounded by the client's own total
        deadline) instead of one after another; every result is attempted, and a failure in any is reported after all
        have run, so a later result's work is kept rather than abandoned.
        """
        # Keep the completed numerical work when generation fails afterwards.
        self.state.analysis_results = results
        pending = []
        for r in results:
            if r.analysis_status != "completed":
                r.interpretation_status = "not_applicable"
                continue
            if not r.mr_results:
                r.interpretation_status = "not_applicable"
                r.interpretation = (
                    "分析未产生有效结果，可能原因：工具变量不足或数据不可用。"
                    if self.language == "zh"
                    else "Analysis produced no valid results — insufficient instruments or data unavailable."
                )
                continue
            pending.append(r)
        workers = min(interpret_concurrency(), len(pending)) or 1
        if workers <= 1:
            outcomes = [self._interpret_record(r) for r in pending]
        else:
            with ThreadPoolExecutor(max_workers=workers, thread_name_prefix="evimed-mr-interpret") as pool:
                outcomes = list(pool.map(self._interpret_record, pending))
        if not all(outcomes):
            raise MRDeliveryError("mr_interpretation_failed", "interpretation") from None
        return results

    def _interpret_record(self, r: MRAnalysisResult) -> bool:
        """Interpret one result and record the outcome on it; True when it succeeded."""
        try:
            interpretation = self._interpret_single(r)
            if not isinstance(interpretation, str) or not interpretation.strip():
                raise EmptyInterpretationError("Empty interpretation")
            r.interpretation = interpretation
            r.interpretation_status = "succeeded"
            r.interpretation_error_code = ""
            r.interpretation_failure = None
        except Exception as error:
            r.interpretation = ""
            r.interpretation_status = "failed"
            r.interpretation_error_code = "mr_interpretation_failed"
            error_type = type(error).__name__
            if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", error_type):
                error_type = "Exception"
            try:
                status_code = getattr(error, "status_code", None)
                finish_reason = getattr(error, "finish_reason", None)
            except Exception:
                status_code = finish_reason = None
            if type(status_code) is not int or not 100 <= status_code <= 599:
                status_code = None
            if not isinstance(finish_reason, str) or finish_reason not in {
                "stop", "length", "content_filter", "tool_calls", "function_call",
            }:
                finish_reason = None
            try:
                diagnostic = getattr(error, "mr_diagnostics", {})
                diagnostic = {key: diagnostic[key] for key in ("category", "sdk_call_attempts", "calls")
                              if isinstance(diagnostic, dict) and key in diagnostic}
                failure = InterpretationFailure(
                    error_type=error_type, status_code=status_code, finish_reason=finish_reason,
                    **diagnostic,
                )
            except (ValueError, TypeError, AttributeError):
                failure = InterpretationFailure(error_type=error_type, status_code=status_code,
                                                finish_reason=finish_reason)
            if failure.calls:
                failure.finish_reason = failure.calls[-1].finish_reason
                failure.status_code = failure.calls[-1].status_code
            r.interpretation_failure = failure
            logger.warning("MR interpretation failed: mr_interpretation_failed; type=%s; status=%s; finish=%s",
                error_type, status_code, finish_reason)
            return False
        return True

    def _interpret_single(self, r: MRAnalysisResult) -> str:
        """Get LLM interpretation of a single MR result."""
        from mr_agent.llm.prompts import LANGUAGE_INSTRUCTION
        mr_text = _format_mr_for_prompt(r)
        het_text = _format_het_for_prompt(r)
        plt_text = _format_plt_for_prompt(r)
        prompt = MR_INTERPRET.format(
            exposure=r.exposure_name, outcome=r.outcome_name,
            mr_results=mr_text or "No results",
            heterogeneity=het_text or "N/A", pleiotropy=plt_text,
            n_ivs=r.n_instruments,
            f_stat=f"{r.f_statistic_mean:.2f}" if r.f_statistic_mean else "N/A",
        )
        from mr_agent.source_context import scientific_context_prompt
        prompt += scientific_context_prompt(r)
        lang_instr = LANGUAGE_INSTRUCTION.get(self.language, "")
        if lang_instr:
            prompt += lang_instr
        if self.language == "zh":
            system = (
                SYSTEM_MR_SCIENTIST
                + "\n\n【强制语言要求】请用中文撰写解读内容，"
                "统计方法缩写（IVW、OR、CI、MR-Egger、SNP等）保留英文。"
            )
        else:
            system = (
                SYSTEM_MR_SCIENTIST
                + "\n\nLANGUAGE REQUIREMENT: Write ENTIRELY in English. No Chinese characters."
            )
        return self.llm.chat(
            messages=[{"role": "user", "content": prompt}],
            system=system, max_tokens=2000,
        )


def _format_mr_for_prompt(r: MRAnalysisResult) -> str:
    """Format MR results for the interpretation prompt, led by the code-decided verdict."""
    from mr_agent import verdict as rules
    from mr_agent.paper.sections import _estimate_line
    lines = []
    primary = rules.finding(r)
    if primary is not None:
        lines.append(rules.key_findings_line(f"{r.exposure_name} → {r.outcome_name}", primary))
    for m in r.mr_results:
        lines.append(f"{m.method}: {_estimate_line(m, with_se=True)}")
    return "\n".join(lines)


def _format_het_for_prompt(r: MRAnalysisResult) -> str:
    """Format heterogeneity for the interpretation prompt."""
    return "\n".join(
        f"{h.method}: Q={h.q:.2f}, df={h.q_df}, p={h.q_pval:.4f}"
        for h in r.heterogeneity
    )


def _format_plt_for_prompt(r: MRAnalysisResult) -> str:
    """Format pleiotropy for the interpretation prompt."""
    if not r.pleiotropy:
        return "N/A"
    p = r.pleiotropy
    return f"Intercept={p.egger_intercept:.4f}, SE={p.se:.4f}, p={p.pval:.4f}"
