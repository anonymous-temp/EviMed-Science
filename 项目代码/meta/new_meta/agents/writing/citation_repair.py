"""Inline citation backfill, density control and figure or table notes."""
from __future__ import annotations

from collections import Counter
import math
import re

from new_meta.core.manuscript_text_metrics import main_publication_word_count
from new_meta.core.reference_classification import reference_entry_looks_like_numeric_effect_source

from new_meta.agents.writing.contracts import (
    PUBLICATION_CITATION_DENSITY_MIN_WORDS,
    PUBLICATION_CITATION_DENSITY_PER_1000,
    PUBLICATION_CITATION_MAX_DENSITY_PER_1000,
    PUBLICATION_CITATION_MECHANICAL_MAX_MARKERS_PER_35_UNITS,
    PUBLICATION_CITATION_MECHANICAL_MIN_MARKERS,
    PUBLICATION_CITATION_MIN_SUBSTANTIAL_PARAGRAPH_WORDS,
    PUBLICATION_CITATION_MIN_UNIQUE_REFERENCES,
    PUBLICATION_INTERPRETIVE_CITED_PARAGRAPH_RATE,
    PUBLICATION_SECTION_CONTEXT_MIN_REFERENCES,
)


class CitationRepairMixin:
    """Inline citation backfill, density control and figure or table notes."""

    @staticmethod
    def _reference_entries_from_references_section(manuscript: str) -> list[dict[str, object]]:
        match = CitationRepairMixin._reference_heading_match(manuscript)
        if not match:
            return []
        remainder = manuscript[match.end():]
        next_heading = re.search(r"^#{1,6}\s+", remainder, flags=re.M)
        refs = remainder[: next_heading.start()] if next_heading else remainder
        entries: list[dict[str, object]] = []
        for match in re.finditer(r"^[\[［](\d+)[\]］]\s*(.+)$", refs, flags=re.M):
            try:
                number = int(match.group(1))
            except ValueError:
                continue
            entries.append({"number": number, "text": match.group(2).strip()})
        return sorted(entries, key=lambda item: int(item["number"]))

    @staticmethod
    def _reference_heading_match(manuscript: str) -> re.Match[str] | None:
        reference_heading = (
            r"(?:"
            r"References?|Bibliography|Literature\s+Cited|Works\s+Cited|"
            r"参考文献|参考资料|引用文献|文献"
            r")"
        )
        return re.search(rf"^#{{1,6}}\s+{reference_heading}\s*[:：]?\s*$", str(manuscript or ""), flags=re.I | re.M)

    @staticmethod
    def _publication_block_boundary_match(text: str) -> re.Match[str] | None:
        raw = str(text or "")
        matches = list(
            re.finditer(
                r"^#{1,6}\s+(?:Tables|Figures|Supplementary Materials?|Supplementary|Declarations|表格|图表|补充材料|声明)\s*[:：]?\s*$",
                raw,
                flags=re.I | re.M,
            )
        )
        reference_match = CitationRepairMixin._reference_heading_match(raw)
        if reference_match:
            matches.append(reference_match)
        return min(matches, key=lambda item: item.start()) if matches else None

    @staticmethod
    def _numeric_effect_source_reference_numbers(entries: list[dict[str, object]]) -> list[int]:
        matches: list[int] = []
        for item in entries:
            number = int(item.get("number", 0) or 0)
            if number <= 0 or number in matches:
                continue
            if reference_entry_looks_like_numeric_effect_source(str(item.get("text") or "")):
                matches.append(number)
        return matches

    @staticmethod
    def _sentence_has_numeric_effect_claim(sentence: str) -> bool:
        raw = str(sentence or "")
        if not re.search(r"\d", raw):
            return False
        patterns = [
            r"\b(?:pooled|summary|combined)\s+(?:estimate|effect|OR|RR|HR|MD|SMD|RD|IRR)\b",
            r"\b(?:OR|RR|HR|MD|SMD|RD|IRR|NNT|NNH)\s*(?:=|was|were|of|:)?\s*[<>=]?\s*\d",
            r"\b95%\s*(?:CI|confidence\s+interval|CrI|credible\s+interval)\b",
            r"\bP\s*(?:=|<|>|≤|≥)\s*0?\.\d+",
            r"\bI(?:²|2)\s*(?:=|of)?\s*\d+%?",
            r"\btau(?:²|2)?\s*(?:=|of)?\s*\d",
            r"\bfewer events per 1000\b",
            r"\babsolute effects?\s+(?:range|ranges|ranged|was|were|correspond)",
            r"(?:合并|汇总).{0,12}(?:OR|RR|HR|MD|SMD|效应|估计)",
            r"(?:95%\s*(?:CI|置信区间)|P\s*(?:=|<|>|≤|≥)\s*0?\.\d+|I(?:²|2)\s*(?:=|为)?\s*\d+%?|每1000人|绝对效应)",
        ]
        return any(re.search(pattern, raw, flags=re.I) for pattern in patterns)

    @staticmethod
    def _main_text_before_reference_section(manuscript: str) -> str:
        match = CitationRepairMixin._reference_heading_match(manuscript)
        return manuscript[: match.start()] if match else str(manuscript or "")

    @staticmethod
    def _main_manuscript_word_count(text: str) -> int:
        main = CitationRepairMixin._main_text_before_supplement(text)
        return len(re.findall(r"[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)?|[\u4e00-\u9fff]|[%./+-]+", main))

    @staticmethod
    def _main_text_before_supplement(text: str) -> str:
        raw = str(text or "")
        cut_points = []
        for heading in (
            "## Supplementary Materials",
            "## Supplementary material",
            "## Supplementary",
            "## 补充材料",
        ):
            index = raw.find(heading)
            if index >= 0:
                cut_points.append(index)
        reference_match = CitationRepairMixin._reference_heading_match(raw)
        if reference_match:
            cut_points.append(reference_match.start())
        return raw[: min(cut_points)] if cut_points else raw

    @staticmethod
    def _citation_for_reference_patterns(refs_text: str, patterns: list[str]) -> str:
        """Return a citation cluster for reference entries matching any pattern."""
        if not refs_text or not patterns:
            return ""
        numbers: list[int] = []
        entry_pattern = re.compile(
            r"^(?:\[(\d+)\]|［(\d+)］)\s+([\s\S]*?)(?=^(?:\[\d+\]|［\d+］)\s+|\Z)",
            flags=re.MULTILINE,
        )
        for match in entry_pattern.finditer(str(refs_text)):
            number = int(match.group(1) or match.group(2) or 0)
            if number <= 0:
                continue
            entry = match.group(0)
            if any(re.search(pattern, entry, flags=re.IGNORECASE) for pattern in patterns):
                numbers.append(number)
        return CitationRepairMixin._citation_cluster(numbers)

    @staticmethod
    def _citation_cluster(reference_numbers: list[int]) -> str:
        numbers = sorted({number for number in reference_numbers if number > 0})
        if not numbers:
            return ""
        if len(numbers) == 1:
            return f"[{numbers[0]}]"
        if len(numbers) == 2:
            return f"[{numbers[0]},{numbers[1]}]"
        parts: list[str] = []
        start = prev = numbers[0]
        for number in numbers[1:] + [None]:
            if number == prev + 1:
                prev = number
                continue
            if prev - start >= 2:
                parts.append(f"{start}-{prev}")
            elif prev > start:
                parts.extend([str(start), str(prev)])
            else:
                parts.append(str(start))
            if number is not None:
                start = prev = number
        return "[" + ",".join(parts) + "]"

    @staticmethod
    def _paragraph_has_citable_line(paragraph: str) -> bool:
        if "```" in str(paragraph or ""):
            return False
        for line in str(paragraph or "").splitlines():
            stripped = line.strip()
            if (
                not stripped
                or stripped.startswith("#")
                or stripped.startswith("|")
                or stripped.startswith("![")
                or re.match(r"^[-*]\s+", stripped)
            ):
                continue
            return True
        return False

    @staticmethod
    def _text_unit_count(text: str) -> int:
        return len(re.findall(r"[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)?|[\u4e00-\u9fff]|[%./+-]+", str(text or "")))

    @staticmethod
    def _citation_numbers_from_text(text: str) -> list[int]:
        numbers: list[int] = []
        for match in re.finditer(r"[\[［]([0-9\s,，、;；\-–—至]+)[\]］]", str(text or "")):
            token = match.group(1)
            for part in re.split(r"\s*(?:,|，|、|;|；)\s*", token):
                if re.search(r"[-–—]|至", part):
                    bounds = [item.strip() for item in re.split(r"[-–—]|至", part, maxsplit=1)]
                    if len(bounds) != 2 or not bounds[0].isdigit() or not bounds[1].isdigit():
                        continue
                    start, end = int(bounds[0]), int(bounds[1])
                    if end >= start:
                        numbers.extend(range(start, end + 1))
                elif part.strip().isdigit():
                    numbers.append(int(part.strip()))
        return numbers

    @staticmethod
    def _append_citation_to_first_paragraph(body: str, citation: str, *, heading: str = "") -> str:
        parts = re.split(r"(\n\s*\n)", body)
        if not parts:
            return body
        for part_index in range(0, len(parts), 2):
            paragraph = parts[part_index]
            if not paragraph.strip():
                continue
            lines = paragraph.splitlines()
            for index, line in enumerate(lines):
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or stripped.startswith("|") or re.match(r"^[-*]\s+", stripped):
                    continue
                lines[index] = CitationRepairMixin._append_citation_to_sentence(line, citation)
                parts[part_index] = "\n".join(lines)
                return "".join(parts)
        return body


    @staticmethod
    def _append_citation_to_sentence(line: str, citation: str) -> str:
        trailing = line.rstrip()
        suffix = line[len(trailing):]
        display_citation = CitationRepairMixin._display_citation_for_text(citation, trailing)
        if trailing.endswith(display_citation):
            return line
        if trailing.endswith((".", "。")):
            spacer = "" if display_citation.startswith("［") else " "
            return trailing[:-1].rstrip() + f"{spacer}{display_citation}" + trailing[-1] + suffix
        spacer = "" if display_citation.startswith("［") else " "
        return trailing + f"{spacer}{display_citation}" + suffix

    @staticmethod
    def _display_citation_for_text(citation: str, text: str) -> str:
        raw = str(citation or "")
        if not raw:
            return raw
        body = str(text or "")
        uses_full_width_citation = bool(re.search(r"［[0-9\s,，、;；\-–—至]+］", body))
        cjk_chars = len(re.findall(r"[\u4e00-\u9fff]", body))
        latin_words = len(re.findall(r"\b[A-Za-z][A-Za-z'-]*\b", body))
        if not uses_full_width_citation and cjk_chars <= latin_words:
            return raw
        match = re.fullmatch(r"\[([0-9,\-]+)\]", raw)
        if not match:
            return raw
        localized = match.group(1).replace(",", "，")
        return f"［{localized}］"

    @staticmethod
    def _normalize_citation_marker_style(manuscript: str, *, lang: str = "en") -> str:
        raw = str(manuscript or "")
        if str(lang or "").strip().lower() not in {"zh", "cn", "chinese", "中文"}:
            parts = re.split(r"(```[\s\S]*?```)", raw)

            def normalize_english_segment(segment: str) -> str:
                normalized_segment = re.sub(
                    r"(?<=[A-Za-z0-9%)\]])(?=\[[0-9][0-9,\s;\-–—]*\])",
                    " ",
                    segment,
                )
                normalized_segment = re.sub(
                    r"[ \t]{2,}(?=\[[0-9][0-9,\s;\-–—]*\])",
                    " ",
                    normalized_segment,
                )
                return normalized_segment

            return "".join(
                part if part.startswith("```") else normalize_english_segment(part)
                for part in parts
            )
        parts = re.split(r"(```[\s\S]*?```)", raw)

        def normalize_text_segment(segment: str) -> str:
            def replace(match: re.Match[str]) -> str:
                body = match.group(1)
                normalized = re.sub(r"\s+", "", body)
                normalized = normalized.replace("，", ",").replace("、", ",")
                normalized = normalized.replace(";", ",").replace("；", ",")
                normalized = normalized.replace(",", "，")
                return f"［{normalized}］"

            normalized_segment = re.sub(r"\[([0-9][0-9,\s;；、，\-–—]*)\]", replace, segment)
            normalized_segment = re.sub(
                r"(?<=[A-Za-z0-9\u4e00-\u9fff%）)])[ \t]+(?=［[0-9])",
                "",
                normalized_segment,
            )

            def ensure_terminal_punctuation(match: re.Match[str]) -> str:
                line = match.group(0)
                stripped = line.rstrip()
                suffix = line[len(stripped):]
                if stripped.endswith(("。", "！", "？", ".", "!", "?")):
                    return line
                return stripped + "。" + suffix

            return re.sub(
                r"(?m)^(?!\s*(?:#|\||!|\[|［\d+］)).*?［[0-9][0-9，、,;；\s\-–—至]+］[ \t]*$",
                ensure_terminal_punctuation,
                normalized_segment,
            )

        normalized_parts = [
            part if part.startswith("```") else normalize_text_segment(part)
            for part in parts
        ]
        return "".join(normalized_parts)

    @staticmethod
    def _backfill_after_fact_repair(manuscript: str) -> str:
        """Restore publication cross-references that fact repair may remove with process-framed text."""
        manuscript = CitationRepairMixin._backfill_publication_figure_references(manuscript)
        manuscript = CitationRepairMixin._backfill_publication_figure_legends(manuscript)
        manuscript = CitationRepairMixin._backfill_publication_table_notes(manuscript)
        return manuscript

    @staticmethod
    def _backfill_publication_figure_references(manuscript: str) -> str:
        """Mention numbered figures in Results when figure captions exist but main text omits them."""
        figure_numbers = CitationRepairMixin._defined_figure_numbers(manuscript)
        if not figure_numbers:
            return manuscript
        main_text = CitationRepairMixin._main_text_before_figures(manuscript)
        mentioned = set(CitationRepairMixin._numbered_label_refs(main_text, "Figure"))
        missing = [number for number in figure_numbers if number not in mentioned]
        if not missing:
            return manuscript
        zh = bool(re.search(r"^#{1,4}\s+图\s*\d+\b", manuscript, flags=re.M))
        label = CitationRepairMixin._figure_reference_label_zh(missing) if zh else CitationRepairMixin._figure_reference_label(missing)
        if zh:
            if set(missing) >= {1, 2, 3, 4}:
                sentence = "图1显示筛选流程，图2显示主要合并效应，图3显示偏倚风险概要，图4显示逐一剔除敏感性分析。"
            else:
                sentence = f"{label}显示与主要结果相关的图形信息。"
        else:
            sentence = (
                f"{label} provide additional graphical information for the primary result; the tabular estimates "
                "remain the numeric reference for effect size, precision, and study weight."
            )
        return CitationRepairMixin._append_sentence_to_section(manuscript, "结果" if zh else "Results", sentence)

    @staticmethod
    def _backfill_publication_figure_legends(manuscript: str) -> str:
        """Add explanatory legends below numbered figures when only an image is present."""
        raw = str(manuscript or "")
        matches = list(re.finditer(r"^#{1,4}\s+(Figure|图)\s*(\d+)\.?\s*(.*)$", raw, flags=re.I | re.M))
        if not matches:
            return manuscript
        pieces: list[str] = []
        cursor = 0
        changed = False
        for index, match in enumerate(matches):
            end = len(raw)
            if index + 1 < len(matches):
                end = matches[index + 1].start()
            section_match = CitationRepairMixin._publication_block_boundary_match(raw[match.end():end])
            if section_match:
                end = match.end() + section_match.start()
            block = raw[match.start():end]
            pieces.append(raw[cursor:match.start()])
            if CitationRepairMixin._figure_block_has_legend(block):
                pieces.append(block)
            else:
                legend = CitationRepairMixin._figure_legend_for_title(match.group(3), zh=match.group(1) == "图")
                separator = "\n" if block.endswith("\n") else "\n\n"
                pieces.append(block.rstrip() + separator + legend + "\n")
                changed = True
            cursor = end
        pieces.append(raw[cursor:])
        return "".join(pieces) if changed else manuscript

    @staticmethod
    def _figure_block_has_legend(block: str) -> bool:
        return bool(
            re.search(
                r"(^|\n)\s*(?:\*\*)?(?:Legend|Caption|Note|图注|说明)(?:\*\*)?\s*[:：.]",
                str(block or ""),
                flags=re.I,
            )
        )

    @staticmethod
    def _figure_legend_for_title(title: str, *, zh: bool = False) -> str:
        lowered = str(title or "").lower()
        if zh:
            if "prisma" in lowered or "流程" in str(title or "") or "flow" in lowered:
                return "图注：该流程图概述记录识别、去重、筛选、全文评估、排除原因以及纳入定性和定量综合的研究。"
            if "森林" in str(title or "") or "forest" in lowered:
                return "图注：森林图展示各研究效应量及其95%置信区间，并显示预设Meta分析模型得到的合并估计值。CI=置信区间。"
            if "敏感" in str(title or "") or "leave-one-out" in lowered or "sensitivity" in lowered:
                return "图注：敏感性分析图展示逐一剔除单项研究后的合并估计值及置信区间，用于评估主要结果是否依赖单个研究。"
            if "偏倚" in str(title or "") or "risk" in lowered or "rob" in lowered or "bias" in lowered:
                return "图注：偏倚风险图展示纳入研究的领域级判断，并用于支持证据确定性解释。"
            return "图注：该图提供相应分析的可视化摘要，应结合表格估计值和带来源链接的提取记录解释。"
        if "prisma" in lowered or "flow" in lowered:
            return (
                "Legend: The diagram summarizes record identification, duplicate removal, screening, "
                "full-text assessment, exclusions, and studies included in the qualitative and quantitative synthesis."
            )
        if "forest" in lowered:
            return (
                "Legend: The forest plot displays study-specific effect estimates and 95% CIs with the pooled "
                "estimate from the prespecified meta-analysis model. CI=confidence interval."
            )
        if "leave-one-out" in lowered or "sensitivity" in lowered:
            return (
                "Legend: The sensitivity plot shows the pooled estimate after omitting one study at a time, "
                "with confidence intervals used to assess whether the primary result depends on a single study."
            )
        if "risk" in lowered or "rob" in lowered or "bias" in lowered:
            return (
                "Legend: The risk-of-bias summary displays domain-level judgments for included studies and "
                "supports interpretation of the certainty assessment."
            )
        return (
            "Legend: The figure provides a visual summary of the corresponding analysis; the tabular estimates "
            "and source-linked extraction records provide the numeric reference."
        )

    @staticmethod
    def _backfill_publication_table_notes(manuscript: str) -> str:
        """Add concise explanatory notes below numbered tables when the draft omits them."""
        raw = str(manuscript or "")
        matches = list(re.finditer(r"^#{1,4}\s+(Table|表)\s*(\d+)\.?\s*(.*)$", raw, flags=re.I | re.M))
        if not matches:
            return manuscript
        pieces: list[str] = []
        cursor = 0
        changed = False
        for index, match in enumerate(matches):
            end = len(raw)
            if index + 1 < len(matches):
                end = matches[index + 1].start()
            section_match = CitationRepairMixin._publication_block_boundary_match(raw[match.end():end])
            if section_match:
                end = match.end() + section_match.start()
            block = raw[match.start():end]
            pieces.append(raw[cursor:match.start()])
            if CitationRepairMixin._table_block_has_note(block):
                pieces.append(block)
            else:
                note = CitationRepairMixin._table_note_for_block(block, zh=match.group(1) == "表")
                separator = "\n" if block.endswith("\n") else "\n\n"
                pieces.append(block.rstrip() + separator + note + "\n")
                changed = True
            cursor = end
        pieces.append(raw[cursor:])
        return "".join(pieces) if changed else manuscript

    @staticmethod
    def _table_block_has_note(block: str) -> bool:
        return bool(
            re.search(
                r"(^|\n)\s*(?:\*\*)?(?:Note|Notes|Abbreviation|Abbreviations|Footnote|Footnotes|注|缩写)(?:\*\*)?\s*[:：.]",
                str(block or ""),
                flags=re.I,
            )
        )

    @staticmethod
    def _table_note_for_block(block: str, *, zh: bool = False) -> str:
        definitions = CitationRepairMixin._table_abbreviation_definitions(block, zh=zh)
        if definitions:
            return ("注：" if zh else "Note: ") + "; ".join(definitions) + ("。" if zh else ".")
        return "注：数值为原始研究报告值或按预设统计方法计算值。" if zh else "Note: Values are from source reports or prespecified statistical calculations."

    @staticmethod
    def _table_abbreviation_definitions(block: str, *, zh: bool = False) -> list[str]:
        text = str(block or "")
        candidates = [
            ("OR", r"\bOR\b", "OR=优势比" if zh else "OR=odds ratio"),
            ("RR", r"\bRR\b", "RR=风险比" if zh else "RR=risk ratio"),
            ("HR", r"\bHR\b", "HR=风险比" if zh else "HR=hazard ratio"),
            ("MD", r"\bMD\b", "MD=均数差" if zh else "MD=mean difference"),
            ("SMD", r"\bSMD\b", "SMD=标准化均数差" if zh else "SMD=standardized mean difference"),
            ("CI", r"\bCI\b", "CI=置信区间" if zh else "CI=confidence interval"),
            ("SE", r"\bSE\b", "SE=标准误" if zh else "SE=standard error"),
            ("SD", r"\bSD\b", "SD=标准差" if zh else "SD=standard deviation"),
            ("GRADE", r"\bGRADE\b", "GRADE=推荐意见分级、评估、制定和评价" if zh else "GRADE=Grading of Recommendations Assessment, Development and Evaluation"),
            ("RoB", r"\bRoB\b", "RoB=偏倚风险" if zh else "RoB=risk of bias"),
            ("NR", r"\bNR\b", "NR=未报告" if zh else "NR=not reported"),
            ("I2", r"\bI\s*(?:²|\^2|2)\b", "I²=不一致性统计量" if zh else "I²=inconsistency statistic"),
        ]
        definitions: list[str] = []
        seen: set[str] = set()
        for key, pattern, definition in candidates:
            if key in seen:
                continue
            if re.search(pattern, text):
                definitions.append(definition)
                seen.add(key)
        return definitions

    @staticmethod
    def _defined_figure_numbers(manuscript: str) -> list[int]:
        numbers = []
        for match in re.finditer(r"^#{1,4}\s+(?:Figure\s+|图\s*)(\d+)\b", str(manuscript or ""), flags=re.I | re.M):
            try:
                numbers.append(int(match.group(1)))
            except ValueError:
                continue
        return sorted(set(numbers))

    @staticmethod
    def _main_text_before_figures(manuscript: str) -> str:
        raw = str(manuscript or "")
        positions = [
            match.start()
            for match in re.finditer(
                r"^#{1,6}\s+(?:Tables|Figures|Supplementary Materials|Declarations|表格|图表|参考文献|补充材料|声明)\s*[:：]?\s*$",
                raw,
                flags=re.I | re.M,
            )
        ]
        reference_match = CitationRepairMixin._reference_heading_match(raw)
        if reference_match:
            positions.append(reference_match.start())
        return raw[:min(positions)] if positions else raw

    @staticmethod
    def _numbered_label_refs(text: str, label: str) -> list[int]:
        numbers: list[int] = []
        raw = str(text or "")
        english_raw = re.sub(
            rf"(?<=\d)\s*(,|and|[-–])\s*{re.escape(label)}s?\s*(?=\d)",
            lambda match: f" {match.group(1)} ",
            raw,
            flags=re.I,
        )
        for match in re.finditer(rf"\b{re.escape(label)}s?\s+(\d+(?:\s*(?:,|and|[-–])\s*\d+)*)", english_raw, flags=re.I):
            token = match.group(1)
            for part in re.split(r"\s*,\s*|\s+and\s+", token):
                if re.search(r"[-–]", part):
                    bounds = [item.strip() for item in re.split(r"[-–]", part, maxsplit=1)]
                    if len(bounds) != 2:
                        continue
                    try:
                        start = int(bounds[0])
                        end = int(bounds[1])
                    except ValueError:
                        continue
                    if end >= start:
                        numbers.extend(range(start, end + 1))
                else:
                    try:
                        numbers.append(int(part))
                    except ValueError:
                        continue
        chinese_label = "图" if label.lower() == "figure" else "表" if label.lower() == "table" else ""
        if chinese_label:
            chinese_raw = re.sub(
                rf"(?<=\d)\s*(,|，|、|和|及|与|至|[-–])\s*{chinese_label}\s*(?=\d)",
                lambda match: match.group(1),
                raw,
            )
            token_pattern = r"\d+(?:\s*(?:,|，|、|和|及|与|至|[-–])\s*\d+)*"
            for match in re.finditer(rf"{chinese_label}\s*({token_pattern})", chinese_raw, flags=re.I):
                token = match.group(1)
                for part in re.split(r"\s*(?:,|，|、|和|及|与)\s*", token):
                    if re.search(r"[-–]|至", part):
                        bounds = [item.strip() for item in re.split(r"[-–]|至", part, maxsplit=1)]
                        if len(bounds) != 2:
                            continue
                        try:
                            start = int(bounds[0])
                            end = int(bounds[1])
                        except ValueError:
                            continue
                        if end >= start:
                            numbers.extend(range(start, end + 1))
                    else:
                        try:
                            numbers.append(int(part))
                        except ValueError:
                            continue
        return numbers

    @staticmethod
    def _figure_reference_label(numbers: list[int]) -> str:
        ordered = sorted({number for number in numbers if number > 0})
        if not ordered:
            return "The figures"
        if len(ordered) == 1:
            return f"Figure {ordered[0]}"
        if ordered == list(range(ordered[0], ordered[-1] + 1)):
            return f"Figures {ordered[0]}-{ordered[-1]}" if len(ordered) > 2 else f"Figure {ordered[0]} and Figure {ordered[-1]}"
        return "Figures " + ", ".join(str(number) for number in ordered[:-1]) + f", and Figure {ordered[-1]}"

    @staticmethod
    def _figure_reference_label_zh(numbers: list[int]) -> str:
        ordered = sorted({number for number in numbers if number > 0})
        if not ordered:
            return "图表"
        if len(ordered) == 1:
            return f"图{ordered[0]}"
        if ordered == list(range(ordered[0], ordered[-1] + 1)):
            return f"图{ordered[0]}至图{ordered[-1]}"
        return "图" + "、图".join(str(number) for number in ordered)

    @staticmethod
    def _figure_results_summary(numbers: list[int], *, zh: bool = False) -> str:
        ordered = sorted({number for number in numbers if number > 0})
        if not ordered:
            return "未提供可用图表文件。" if zh else "No figure files were available."
        if zh:
            labels = {
                1: "研究筛选流程",
                2: "主要效应森林图",
                3: "偏倚风险概要",
                4: "逐一剔除敏感性分析",
            }
            described = [labels.get(number, f"图{number}") for number in ordered]
            return f"{CitationRepairMixin._figure_reference_label_zh(ordered)}分别展示" + "、".join(described) + "。"
        labels = {
            1: "study-selection flow",
            2: "the primary forest plot",
            3: "the risk-of-bias summary",
            4: "leave-one-out sensitivity analysis",
        }
        described = [labels.get(number, f"Figure {number}") for number in ordered]
        if len(described) == 1:
            detail = described[0]
        else:
            detail = ", ".join(described[:-1]) + f", and {described[-1]}"
        return f"{CitationRepairMixin._figure_reference_label(ordered)} show {detail}."

    @staticmethod
    def _append_sentence_to_section(manuscript: str, heading: str, sentence: str) -> str:
        pattern = rf"(^##\s+{re.escape(heading)}\s*$)([\s\S]*?)(?=^##\s+|\Z)"
        match = re.search(pattern, manuscript, flags=re.M)
        if not match:
            return manuscript
        body = match.group(2).rstrip()
        suffix = match.group(2)[len(body):]
        addition = ("\n\n" if body.strip() else "\n") + sentence
        return manuscript[:match.start(2)] + body + addition + suffix + manuscript[match.end(2):]
