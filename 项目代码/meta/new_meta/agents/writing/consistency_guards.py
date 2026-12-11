"""Post-write consistency, plausibility and language guards."""
from __future__ import annotations

import math
import re

from new_meta.schemas.protocol import ResearchProtocol
from new_meta.schemas.study import ExtractedStudy
from new_meta.schemas.risk_of_bias import StudyRoB
from new_meta.schemas.grade import GRADEProfile
from new_meta.tools.utils import first_author_lastname as _first_author


class ConsistencyGuardsMixin:
    """Post-write consistency, plausibility and language guards."""

    def _auto_consistency_check(
        self,
        manuscript: str,
        studies: list[ExtractedStudy],
        grade_profile: GRADEProfile = None,
        rob_results: list[StudyRoB] = None,
    ) -> str:
        """Label what the manuscript says against what ran; the text is returned as written.

        Three findings, each recorded as a label: a small evidence base, a GRADE
        rating stated when no GRADE assessment ran (the rating line is quoted), and
        studies that supplied no quantitative effect data. Nothing is inserted into
        or deleted from the prose, and no follow-up threshold of any one review is
        applied to all of them (eligibility criteria belong to the protocol).
        """
        n_studies = self._included_count or len(studies)
        if n_studies <= 2:
            self._record_manuscript_label("small_evidence_base", n_studies=n_studies)

        has_grade = grade_profile is not None and hasattr(grade_profile, 'outcomes') and len(grade_profile.outcomes) > 0
        if not has_grade:
            grade_claim_pattern = (
                r'(?:GRADE\s*(?:评级|评价|评估|certainty|assessment|rating|等级)\s*[为:=：]\s*'
                r'(?:高|中|低|很高|High|Moderate|Low|Very\s*low))'
            )
            for line in manuscript.split('\n'):
                if re.search(grade_claim_pattern, line, re.IGNORECASE):
                    self._record_manuscript_label("grade_rating_without_grade_assessment", line=line.strip()[:200])

        if not self._narrative_mode and studies:
            missing_stats = []
            for s in studies:
                has_effect = any(
                    o.effect_size is not None or
                    (o.mean_intervention is not None and o.sd_intervention is not None) or
                    (o.events_intervention is not None and o.total_intervention is not None)
                    for o in s.outcomes
                )
                if not has_effect:
                    first = _first_author(s.characteristics.authors)
                    missing_stats.append(f"{first} {s.characteristics.year}")
            if missing_stats:
                self._record_manuscript_label("studies_without_extractable_effect_data", studies=missing_stats)
        return manuscript

    def _fix_prisma_checklist_consistency(
        self,
        manuscript: str,
        rob_results: list[StudyRoB],
        grade_profile: GRADEProfile = None,
    ) -> str:
        """Fix PRISMA checklist N/A markings to match actual work performed."""
        has_rob = bool(rob_results)
        has_grade = grade_profile is not None and hasattr(grade_profile, 'outcomes') and len(grade_profile.outcomes) > 0
        na_zh = "未适用"
        na_en = "N/A"

        # If RoB was done but PRISMA says N/A for RoB items, fix it
        if has_rob:
            if self._zh:
                manuscript = manuscript.replace(
                    "| 偏倚风险 | 11 | 描述偏倚风险评估方法 | 未适用 |",
                    "| 偏倚风险 | 11 | 描述偏倚风险评估方法 | 方法 |",
                )
                manuscript = manuscript.replace(
                    "| 偏倚风险 | 18 | 报告偏倚风险评估结果 | 未适用 |",
                    "| 偏倚风险 | 18 | 报告偏倚风险评估结果 | 结果，图4 |",
                )
            else:
                manuscript = manuscript.replace(
                    "| Study risk of bias | 11 | Describe methods for assessing risk of bias | N/A |",
                    "| Study risk of bias | 11 | Describe methods for assessing risk of bias | Methods |",
                )
                manuscript = manuscript.replace(
                    "| Risk of bias in studies | 18 | Report results of risk of bias assessments | N/A |",
                    "| Risk of bias in studies | 18 | Report results of risk of bias assessments | Results, Figure 4 |",
                )

        # If GRADE was done but PRISMA says N/A for GRADE items
        if has_grade and self._narrative_mode:
            if self._zh:
                manuscript = manuscript.replace(
                    "| 证据确定性 | 21 | 报告每个结局的 GRADE 评级 | 未适用 |",
                    "| 证据确定性 | 21 | 报告每个结局的 GRADE 评级 | 结果 |",
                )
            else:
                manuscript = manuscript.replace(
                    "| Certainty of evidence | 21 | Report GRADE certainty for each outcome | N/A |",
                    "| Certainty of evidence | 21 | Report GRADE certainty for each outcome | Results |",
                )

        return manuscript

    # Numeric placeholders the engine itself leaves behind when a value was never computed. They are
    # number shapes (a p-value of exactly 0.0000, an effect of exactly 0.00, a zero-width interval), not
    # wording, and they are labelled and never edited out: a Fisher exact p = 1.000 is a real value.
    _STATISTICAL_PLACEHOLDER_SHAPES = (
        (r'(?:p|P)\s*[=＝]\s*[01]\.0{4,}(?!\d)', "p_value_placeholder"),
        (r'(?:OR|RR|HR|MD|SMD|WMD|Hedges?\'?\s*g?)\s*[=＝]\s*0\.00\b', "zero_effect_size"),
        (r'95%\s*CI\s*[:：]?\s*0\.00\s*[-–—to至]\s*0\.00', "zero_width_interval"),
        (r'I²\s*[=＝]\s*0\.0?%[^\n]*?Q\s*[=＝]\s*0\.00[^\n]*?p\s*[=＝]\s*1\.0000', "placeholder_heterogeneity_bundle"),
    )

    def _label_statistical_placeholders(self, manuscript: str) -> str:
        """Label placeholder-shaped statistics, with their sentence; the text is not edited."""
        for pattern, kind in self._STATISTICAL_PLACEHOLDER_SHAPES:
            for match in re.finditer(pattern, manuscript, flags=re.IGNORECASE):
                self._record_manuscript_label(
                    "statistical_placeholder",
                    shape=kind,
                    value=match.group(0)[:80],
                    sentence=self._sentence_around(manuscript, match.start(), match.end()),
                )
        return manuscript

    _CITED_SECTION_HEADINGS = frozenset({
        "introduction", "discussion", "引言", "讨论",
    })

    def _label_sections_without_citations(self, manuscript: str) -> str:
        """Label template sections of the main text that carry no citation marker; nothing is added.

        A citation is attached to a sentence by the claim map the writer produced (claim -> source
        ids), never by words in the sentence; a section whose sentences could not be tied to a
        source stays as written and is listed here.
        """
        sections: list[str] = []
        for heading, body in re.findall(r'^##\s+(.+?)\s*\n([\s\S]*?)(?=^##\s|\Z)', manuscript, flags=re.M):
            if heading.strip().lower() not in self._CITED_SECTION_HEADINGS or not body.strip():
                continue
            if not re.search(r'[\[［]\s*\d+', body):
                sections.append(heading.strip())
        if sections:
            self._record_manuscript_label("sections_without_citations", sections=sections)
        return manuscript

    def _fix_statistical_expressions(self, manuscript: str) -> str:
        """Write the placeholder p = 0.0 as p < 0.001 (a number format; no wording is touched)."""
        # p=0.0 → p<0.001 (catch all variants)
        new = re.sub(r'(?:p|P)\s*[=＝]\s*0\.0+(?!\d)', 'p<0.001', manuscript)
        if new != manuscript:
            self.log("统计修复: p=0.0 → p<0.001", level="warning")
            manuscript = new

        return manuscript

    def _fix_prisma_certainty_labels(
        self, manuscript: str, rob_results: list, grade_profile: GRADEProfile = None,
    ) -> str:
        """Fix PRISMA certainty labels for narrative mode."""
        if not self._narrative_mode:
            return manuscript

        has_grade = (
            grade_profile is not None
            and hasattr(grade_profile, 'outcomes')
            and len(grade_profile.outcomes) > 0
        )
        zh = self._zh

        # Narrative mode without GRADE: if evidence assessment text exists in supplementary
        if not has_grade:
            has_certainty_text = bool(re.search(
                r'(?:证据确定性|定性证据|certainty\s+of\s+evidence|qualitative\s+evidence)',
                manuscript, re.IGNORECASE,
            ))
            if has_certainty_text:
                if zh:
                    manuscript = manuscript.replace(
                        "| 证据确定性 | 15 | 描述证据确定性评估方法 | 未适用 |",
                        "| 证据确定性 | 15 | 描述证据确定性评估方法 | 未进行Meta分析合并 |",
                    )
                    manuscript = manuscript.replace(
                        "| 证据确定性 | 21 | 报告每个结局的 GRADE 评级 | 未适用 |",
                        "| 证据确定性 | 21 | 报告每个结局的 GRADE 评级 | 未进行Meta分析合并 |",
                    )
                else:
                    manuscript = manuscript.replace(
                        "| Certainty assessment | 15 | Describe methods for assessing certainty (GRADE) | N/A |",
                        "| Certainty assessment | 15 | Describe methods for assessing certainty (GRADE) | Qualitative assessment (non-GRADE) |",
                    )
                    manuscript = manuscript.replace(
                        "| Certainty of evidence | 21 | Report GRADE certainty for each outcome | N/A |",
                        "| Certainty of evidence | 21 | Report GRADE certainty for each outcome | Qualitative assessment (non-GRADE) |",
                    )

        return manuscript

    def _fix_table_study_names(self, manuscript: str, studies: list) -> str:
        """Replace PMID-as-study-name in tables with Author (Year) format."""
        # Build PMID → "Author Year" mapping
        pmid_map = {}
        for s in studies:
            c = s.characteristics
            pmid = c.pmid
            if not pmid:
                continue
            first = _first_author(c.authors)
            year = c.year or ""
            if first:
                pmid_map[pmid] = f"{first} ({year})" if year else first

        if not pmid_map:
            return manuscript

        lines = manuscript.split('\n')
        changed = False
        result = []
        for line in lines:
            # Only process table rows
            if line.strip().startswith('|'):
                new_line = line
                for pmid, label in pmid_map.items():
                    # Replace PMID that appears as a standalone cell value
                    # Pattern: | PMID | or |PMID|
                    new_line = re.sub(
                        rf'\|\s*{re.escape(pmid)}\s*\|',
                        f'| {label} |',
                        new_line,
                    )
                if new_line != line:
                    changed = True
                    self.log(f"表格研究名替换: PMID → {list(pmid_map.values())[0]}", level="warning")
                    line = new_line
            result.append(line)

        if changed:
            manuscript = '\n'.join(result)
        return manuscript

    def _fix_structure(self, manuscript: str) -> str:
        """Fix structural issues: duplicate headings at all levels, empty sections, bare repeats."""
        seen = {}
        lines = manuscript.split('\n')
        cleaned = []
        for line in lines:
            stripped = line.strip()
            if re.match(r'^#{1,3}\s+', stripped):
                if stripped in seen:
                    seen[stripped] += 1
                    if seen[stripped] > 1:
                        self.log(f"清除重复标题: {stripped[:50]}", level="warning")
                        continue
                else:
                    seen[stripped] = 1
            cleaned.append(line)

        manuscript = '\n'.join(cleaned)

        # Remove empty sections (heading followed by only whitespace then another heading)
        manuscript = re.sub(
            r'(#{2,3}\s+[^\n]+)\n{2,}(#{2,3}\s+)',
            r'\1\n\2',
            manuscript,
        )

        # P8: Detect bare section name repeats after ## heading
        # e.g., "## 结果\n...text...\n结果\n" where LLM echoed the heading as plain text
        section_names = ["结果", "Results", "方法", "Methods", "讨论", "Discussion",
                         "结论", "Conclusion", "引言", "Introduction", "摘要", "Abstract"]
        for name in section_names:
            # Match: ## {Name} followed by content, then a bare {Name} on its own line
            pattern = rf'(##\s*{re.escape(name)}[^\n]*\n)((?:.*\n)*?)({re.escape(name)}\s*$)'
            def _remove_bare(m):
                heading = m.group(1)
                body = m.group(2)
                return heading + body
            new_ms = re.sub(pattern, _remove_bare, manuscript, flags=re.MULTILINE)
            if new_ms != manuscript:
                self.log(f"Removed bare duplicate section name: {name}", level="warning")
                manuscript = new_ms

        return manuscript

    _ZH_HEADING_KEYWORDS = {"摘要", "引言", "方法", "结果", "讨论", "结论", "补充材料", "表格", "图表", "参考文献"}

    _EN_HEADING_KEYWORDS = {"abstract", "introduction", "methods", "results", "discussion", "conclusion",
                            "supplementary", "tables", "figures", "references"}

    def _check_language_uniformity(self, manuscript: str) -> str:
        """Check structural elements (headings) for language mixing and log warning."""
        lines = manuscript.split('\n')
        zh_structural = 0
        en_structural = 0

        for line in lines:
            stripped = line.strip()
            if re.match(r'^#{1,3}\s+', stripped):
                if any(kw in stripped for kw in self._ZH_HEADING_KEYWORDS):
                    zh_structural += 1
                elif any(kw.lower() in stripped.lower() for kw in self._EN_HEADING_KEYWORDS):
                    en_structural += 1

        if zh_structural > 0 and en_structural > 0:
            self.log(f"语言混合检测: {zh_structural} 中文标题 + {en_structural} 英文标题", level="warning")

        return manuscript

    _POOLED_EFFECT_PLACEHOLDER = re.compile(
        r"\b(?:OR|RR|HR|IRR|RD|MD|SMD)?\s*NR\s*\(\s*95%\s*CI\s*[:=]?\s*NR\s*(?:to|[-–])\s*NR\s*\)",
        flags=re.IGNORECASE,
    )

    def _label_narrative_placeholder_effects(self, manuscript: str) -> str:
        """Label a leaked pooled-effect template token ("RR NR (95% CI NR to NR)"); the text is not edited.

        The token is a closed placeholder the pipeline's own template leaves when no pooled estimate
        was computed; the sentence around it is recorded so a reader can see where it stands.
        """
        for match in self._POOLED_EFFECT_PLACEHOLDER.finditer(manuscript):
            self._record_manuscript_label(
                "pooled_effect_placeholder_in_narrative_report",
                token=match.group(0)[:80],
                sentence=self._sentence_around(manuscript, match.start(), match.end()),
            )
        return manuscript

    def _clean_duplicate_headings(self, manuscript: str) -> str:
        """Remove duplicate section headings (e.g., '## Results' appearing twice)."""
        seen_headings = set()
        lines = manuscript.split('\n')
        cleaned = []
        for line in lines:
            stripped = line.strip()
            if stripped.startswith('## ') and not stripped.startswith('### '):
                if stripped in seen_headings:
                    self.log(f"清除重复标题: {stripped}", level="warning")
                    continue
                seen_headings.add(stripped)
            cleaned.append(line)
        return '\n'.join(cleaned)

    # ------------------------------------------------------------------
    # Labels. A check that compares the manuscript with a fact never edits the
    # prose the writer produced: it records a labelled finding next to the
    # manuscript (``manuscript/manuscript_labels.json``) and the log, and the
    # text is delivered as written. Wording is the writer's (the generation
    # prompt carries the register rules); numbers come from the fact table.
    # ------------------------------------------------------------------

    def _manuscript_label_records(self) -> list[dict]:
        records = self.__dict__.get("_manuscript_labels")
        if records is None:
            records = []
            self._manuscript_labels = records
        return records

    def _reset_manuscript_labels(self) -> None:
        self._manuscript_labels = []

    def _record_manuscript_label(self, kind: str, **detail) -> None:
        self._manuscript_label_records().append({"kind": kind, **detail})
        shown = "; ".join(f"{key}={value}" for key, value in detail.items())[:300]
        self.log(f"Manuscript label {kind}: {shown}", level="warning")

    @staticmethod
    def _sentence_around(text: str, start: int, end: int) -> str:
        """The sentence (or table row) of ``text`` that contains ``text[start:end]``."""
        left = max(text.rfind(mark, 0, start) for mark in ("\n", "。", ". ", "! ", "? ", "；"))
        right_candidates = [
            index for index in (text.find(mark, end) for mark in ("\n", "。", ". ", "! ", "? ", "；"))
            if index != -1
        ]
        right = min(right_candidates) if right_candidates else len(text)
        return text[left + 1:right + 1].strip()[:240]

    def _check_report_state_consistency(self, manuscript: str) -> str:
        """Compare the manuscript with the report state; edit only structure and a number.

        A count sentence that differs from the fact table is labelled with its
        sentence and both numbers and left as written (a cited prior review
        legitimately counts other trials). The one edit kept is the removal of
        a repeated Results heading (structure), and, in a narrative report, the
        replacement of an I² figure the engine never recorded by the statement
        that none was recorded (a number, checked against the fact table).
        """
        rs = getattr(self, '_report_state', None)
        if rs is None:
            return manuscript

        # 1. Repeated "## 结果" / "## Results" headings (structure).
        for pattern_str in [r'^##+\s*结果\b', r'^##+\s*Results?\b']:
            p = re.compile(pattern_str, re.MULTILINE | re.IGNORECASE)
            matches = list(p.finditer(manuscript))
            if len(matches) > 1:
                for m in reversed(matches[1:]):
                    line_end = manuscript.find('\n', m.end())
                    manuscript = manuscript[:m.start()] + manuscript[line_end + 1:]
                self.log(f"Consistency check: removed repeated heading ({pattern_str})", level="warning")

        # 2. Count sentences against the fact table: a label, never a substitution.
        correct_n = rs.n_direct_eligible
        count_patterns = (
            re.compile(r'(?<!\d)纳入\s*(\d+)\s*项\s*(?:研究|RCT|随机对照)'),
            re.compile(r'\b(?:included|include)\s*(\d+)\s*(?:studies|RCTs)\b', re.IGNORECASE),
        )
        for pattern in count_patterns:
            for match in pattern.finditer(manuscript):
                claimed = int(match.group(1))
                if claimed != correct_n:
                    self._record_manuscript_label(
                        "study_count_differs_from_fact_table",
                        claimed=claimed,
                        fact_table=correct_n,
                        sentence=self._sentence_around(manuscript, match.start(), match.end()),
                    )

        # 3. Evidence-gap report: a sentence that claims included RCTs is labelled.
        if rs.report_type == "evidence_gap":
            for pattern in (
                re.compile(r'纳入\s*\d+\s*项\s*(?:RCT|随机对照)'),
                re.compile(r'\d+\s*RCTs?\s+were\s+included', re.IGNORECASE),
            ):
                for match in pattern.finditer(manuscript):
                    self._record_manuscript_label(
                        "evidence_gap_report_states_included_trials",
                        sentence=self._sentence_around(manuscript, match.start(), match.end()),
                    )

        # 4. Narrative report: an I² figure the engine never recorded.
        if rs.report_type == "narrative":
            # Review/readiness mode is not evidence that a recorded calculation
            # never ran. Zero is a valid computed value, not missing data.
            primary = (getattr(self, "_manuscript_facts", None) or {}).get("primary_effect")
            primary = primary if isinstance(primary, dict) else {}
            pooled = primary.get("pooled_effect")
            count = primary.get("n_studies")
            calculated = type(count) is int and count >= 2 and type(pooled) in (int, float) and math.isfinite(pooled)
            i_squared = primary.get("i_squared")
            recorded_i_squared = type(i_squared) in (int, float) and math.isfinite(i_squared)
            if not calculated or not recorded_i_squared:
                missing = '(定量异质性结果未记录)' if self._zh else '(quantitative heterogeneity not recorded)'
                updated = re.sub(r'I²\s*=\s*\d+\.?\d*%', missing, manuscript, flags=re.IGNORECASE)
                if updated != manuscript:
                    self.log("Consistency check: replaced an unrecorded I² figure", level="warning")
                    manuscript = updated

        # 5. Reported-but-not-extractable outcomes: the count is a fact, recorded.
        ot = rs.outcome_tiers or {}
        reported_not_ext_count = sum(1 for t in ot.values() if t == "outcome_reported_but_not_extractable")
        if reported_not_ext_count > 0:
            self._record_manuscript_label(
                "outcome_reported_but_not_extractable",
                studies=reported_not_ext_count,
            )

        return manuscript

    def _final_consistency_check(self, manuscript: str, report_state, prisma_data: dict) -> tuple[str, list[str]]:
        """Compare the finished manuscript with the report state. Returns (manuscript, issues).

        Every finding is an issue in the returned list (and a label); the text
        is returned exactly as it was written.
        """
        issues = []

        # P1: PRISMA records_identified vs full_text_assessed
        ri = prisma_data.get("identification", {}).get("records_identified", 0)
        fta = prisma_data.get("eligibility", {}).get("full_text_assessed", 0)
        if ri == 0 and fta > 0:
            # Check if source explanation exists
            if "用户上传" not in manuscript and "user upload" not in manuscript.lower() and "user-supplied" not in manuscript.lower():
                issues.append("PRISMA: records_identified=0 but full_text_assessed>0 without source explanation")

        # P3: evidence_gap should not have Table 1 or "纳入RCT" claims
        if report_state.n_direct_eligible == 0:
            if "纳入研究基本特征" in manuscript:
                issues.append("Evidence gap report contains '纳入研究基本特征' (Table 1)")
            rct_match = re.search(r'纳入\s*\d+\s*项\s*RCT', manuscript)
            if rct_match:
                issues.append(f"Evidence gap report contains RCT inclusion claim: '{rct_match.group()}'")

        # P5: evidence_gap should not have RoB main table
        if report_state.n_direct_eligible == 0:
            if re.search(r'偏倚风险评估.*\|.*\|.*\|', manuscript, re.DOTALL):
                issues.append("Evidence gap report contains RoB table")

        # P6: n=0 should not claim "低确定性" or "very low certainty"
        if report_state.n_direct_eligible == 0:
            bad_patterns = ["确定性可能为低", "证据总体确定性", "certainty: possibly low",
                            "very low certainty", "GRADE评级.*低"]
            for bp in bad_patterns:
                if re.search(bp, manuscript, re.IGNORECASE):
                    issues.append(f"Zero studies but claims certainty: '{bp}'")

        # P7: Study count consistency — "X项研究/X studies" vs the fact table
        count_patterns = re.findall(
            r'(?:纳入|共|包括|total\s+of\s+)?(\d+)\s*(?:项|个)?\s*(?:研究|studies|RCT|trials)',
            manuscript, re.IGNORECASE
        )
        if count_patterns and report_state.n_direct_eligible > 0:
            declared_counts = [int(c) for c in count_patterns if int(c) > 0]
            if declared_counts:
                most_common = max(set(declared_counts), key=declared_counts.count)
                actual_n = report_state.n_direct_eligible
                if most_common != actual_n and actual_n > 0:
                    for old_c in sorted(set(declared_counts)):
                        if old_c != actual_n:
                            issues.append(
                                f"P7: Study count mismatch — declared {old_c}, fact table {actual_n} (text left as written)."
                            )

        # P8: Duplicate headings at any level
        headings = re.findall(r'^(#{1,4}\s+.+)$', manuscript, re.MULTILINE)
        heading_counts: dict[str, int] = {}
        for h in headings:
            h_clean = re.sub(r'^#+\s+', '', h).strip().lower()
            heading_counts[h_clean] = heading_counts.get(h_clean, 0) + 1
        for h_clean, count in heading_counts.items():
            if count > 1:
                issues.append(f"Duplicate heading: '{h_clean}' appears {count} times")

        # P9: evidence_gap mode should not have individual study results in main Results section
        if report_state.n_direct_eligible == 0:
            results_section = re.search(r'##\s*结果(.*?)(?=##\s|$)', manuscript, re.DOTALL)
            if results_section:
                section_text = results_section.group(1)
                if len(section_text) > 2000 and re.search(r'\d{4}\s*\[\d+\]', section_text):
                    issues.append("Evidence gap report has lengthy individual study descriptions in Results section")

        # Evidence gap forbidden phrases
        if report_state.n_direct_eligible == 0:
            forbidden = ["疗效趋势", "方向性结果", "跨研究比较", "pooled effect", "forest plot"]
            for fb in forbidden:
                if fb in manuscript.lower():
                    issues.append(f"Evidence gap report contains forbidden phrase: '{fb}'")

        for issue in issues:
            self._record_manuscript_label("final_consistency_check", issue=issue)
        return manuscript, issues

    # Exact bracketed tokens a template or a writer leaves behind when a slot
    # was never filled. A closed list of the tokens themselves: nothing around
    # them is touched, and a word that merely contains one ("Todorov",
    # "insertion/deletion", "见原文") is not a token.
    _UNRESOLVED_PLACEHOLDER_TOKENS = re.compile(
        r"\[\[?(?:待补充|待完善|见原文|见前述|TODO|TBD|Date of search|"
        r"INSERT[ :][^\[\]\n]{0,80}|CRD编号[：:]?[^\[\]\n]{0,40})\]\]?"
    )

    def _label_unresolved_placeholders(self, manuscript: str) -> str:
        """Label bracketed template tokens that were never filled; the text is not edited."""
        found: list[str] = []
        for line in manuscript.split("\n"):
            if "](data:image/" in line:
                continue
            found.extend(match.group(0) for match in self._UNRESOLVED_PLACEHOLDER_TOKENS.finditer(line))
        if found:
            self._record_manuscript_label("unresolved_placeholder_tokens", tokens=sorted(set(found)), count=len(found))
        return manuscript

    def _validate_consistency(self, manuscript: str) -> str:
        """Post-write checks that run in every mode: numeric placeholders, token labels, duplicate headings."""
        # Phase 1: placeholder statistics (a number the engine never produced) are labelled
        manuscript = self._label_statistical_placeholders(manuscript)

        # Phase 2: unfilled template tokens are labelled, never cut out
        manuscript = self._label_unresolved_placeholders(manuscript)

        # Phase 3: duplicate heading check (structure)
        manuscript = self._clean_duplicate_headings(manuscript)

        return manuscript

    def _label_pooled_effect_directions(self, meta_results) -> None:
        """Record, per pooled outcome, on which side of the null the engine's estimate lies.

        The direction is a property of the computed number (ratio measures are
        compared with 1, differences with 0); the label sits next to the
        manuscript for a reader who wants to set the prose against it.
        """
        if self._narrative_mode or meta_results is None:
            return
        outcomes = []
        primary = getattr(meta_results, 'primary_outcome', None)
        if primary:
            outcomes.append(primary)
        outcomes.extend(getattr(meta_results, 'secondary_outcomes', None) or [])
        from new_meta.core.study_direction import effect_side_of_null
        for pooled in outcomes:
            side = effect_side_of_null(
                getattr(pooled, 'effect_measure', ''),
                getattr(pooled, 'pooled_effect', None),
                getattr(pooled, 'ci_lower', None),
                getattr(pooled, 'ci_upper', None),
            )
            if side:
                self._record_manuscript_label(
                    "pooled_effect_direction",
                    outcome=getattr(pooled, 'outcome_name', '') or '',
                    effect_measure=getattr(pooled, 'effect_measure', '') or '',
                    **side,
                )

    def _label_study_direction_agreement(self) -> None:
        """Narrative reports: label how many studies lie on each side of the null (a count, not a verdict)."""
        primary = (getattr(self, "_manuscript_facts", None) or {}).get("primary_effect")
        if not isinstance(primary, dict):
            return
        from new_meta.core.study_direction import study_direction_summary
        summary = study_direction_summary(primary.get("effect_measure"), primary.get("studies") or [])
        if summary:
            self._record_manuscript_label("study_direction_summary", **summary)

    def _check_outliers(self, manuscript: str, extracted_studies: list) -> str:
        """Label rows with an unusually large effect value; the manuscript is not touched."""
        if self._narrative_mode:
            return manuscript
        outliers = []
        for s in extracted_studies:
            for o in s.outcomes:
                es = getattr(o, 'effect_size', None)
                if es is not None and abs(es) > 5:
                    first = _first_author(s.characteristics.authors)
                    outliers.append(f"{first} {s.characteristics.year} (effect={es:.2f})")
        if outliers:
            self._record_manuscript_label("large_effect_values", studies=outliers)
        return manuscript

    def _check_dose_groups(self, manuscript: str, extracted_studies: list) -> str:
        """Label studies that share first author and year (possible dose groups); the manuscript is not touched."""
        if self._narrative_mode:
            return manuscript
        author_year_map: dict[str, list] = {}
        for s in extracted_studies:
            c = s.characteristics
            key = f"{_first_author(c.authors)}_{c.year}"
            author_year_map.setdefault(key, []).append(s)
        names = [key for key, group in author_year_map.items() if len(group) > 1]
        if names:
            self._record_manuscript_label("same_author_year_studies", studies=names)
        return manuscript
