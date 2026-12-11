# [IN] llm/client.py, llm/prompts.py, models.py
# [OUT] Paper section text
# [POS] mr_agent/paper/sections.py - The introduction writer (every other section is built from the results)
"""The one paper section the model writes, and the estimate line the prompts and tables share."""

from __future__ import annotations

import re

from mr_agent.llm.client import LLMClient
from mr_agent.llm.prompts import (
    LANGUAGE_INSTRUCTION,
    PAPER_INTRODUCTION,
    SYSTEM_MR_SCIENTIST,
)
from mr_agent.models import PaperReference
from mr_agent.paper.references import build_reference_context

_SUBSECTION_RE = re.compile(r'^(### )\d+\.', re.MULTILINE)
_TABLE_BOLD_RE = re.compile(r'\*\*([^*]+)\*\*')


def _strip_table_header_bold(text: str) -> str:
    """Remove bold markers from table header rows (lines starting with |).

    LLMs often bold the first row of markdown tables despite instructions.
    This post-processor strips ** from any pipe-delimited table row.
    """
    result = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped.startswith("|") and "**" in line:
            line = _TABLE_BOLD_RE.sub(r'\1', line)
        result.append(line)
    return "\n".join(result)


def _renumber_subsections(text: str) -> str:
    """Reset ### subsection numbers to 1, 2, 3... in order of appearance.

    LLMs routinely start the counter from the parent section number
    (e.g., ### 2. Data Sources inside Methods section 2) or from a hidden
    first paragraph they treat as subsection 1.  This post-processor
    corrects the numbering regardless of what the LLM produced.
    """
    counter = 0

    def _replace(m: re.Match) -> str:
        nonlocal counter
        counter += 1
        return f"{m.group(1)}{counter}."

    return _SUBSECTION_RE.sub(_replace, text)





def write_introduction(
    llm: LLMClient,
    exposure: str,
    outcome: str,
    refs: list[PaperReference],
    language: str = "en",
) -> str:
    """Generate Introduction section with citations."""
    lit_context = build_reference_context(refs)
    prompt = PAPER_INTRODUCTION.format(
        exposure=exposure,
        outcome=outcome,
        literature=lit_context,
    )
    return _generate_section(llm, prompt, max_tokens=3000, language=language)


def _generate_section(
    llm: LLMClient, prompt: str, max_tokens: int = 2000, language: str = "en",
) -> str:
    """Common LLM call for section generation."""
    lang_instruction = LANGUAGE_INSTRUCTION.get(language, "")
    if lang_instruction:
        prompt += lang_instruction
    if language == "zh":
        system = (
            SYSTEM_MR_SCIENTIST
            + "\n\n【强制语言要求】请始终用中文撰写所有正文内容。"
            "专有名词（IVW、MR-Egger、OR、CI、SNP、beta、GWAS ID等缩写）保留英文，"
            "其余所有句子、段落必须为中文，禁止出现完整英文句子。"
        )
    else:
        system = (
            SYSTEM_MR_SCIENTIST
            + "\n\nLANGUAGE REQUIREMENT (strictly enforced): "
            "Write ENTIRELY in English. "
            "Do NOT include any Chinese characters anywhere in your response. "
            "All section text, headings, table content, and footnotes must be in English only."
        )
    raw = llm.chat(
        messages=[{"role": "user", "content": prompt}],
        system=system,
        max_tokens=max_tokens,
        temperature=0.4,
    )
    return _renumber_subsections(_strip_leading_heading(_strip_table_header_bold(raw)))


def _strip_leading_heading(text: str) -> str:
    """Remove the first line if it is a markdown heading (starts with #).

    Section titles are added by the assembler; if the LLM also outputs one at
    the top, the result contains a duplicate heading.
    """
    lines = text.lstrip("\n").splitlines()
    if lines and lines[0].lstrip().startswith("#"):
        lines = lines[1:]
        # also drop a blank line immediately after the stripped heading
        if lines and not lines[0].strip():
            lines = lines[1:]
    return "\n".join(lines)


def _estimate_line(m, *, with_se: bool = False) -> str:
    """One estimator's numbers as recorded: the ratio interval for a binary outcome, the beta interval otherwise."""
    line = f"beta={m.beta:.4f}" + (f", SE={m.se:.4f}" if with_se else "") + f", p={m.pval:.2e}"
    if m.or_value is not None:
        ci_lo = f"{m.ci_lower:.3f}" if m.ci_lower is not None else "N/A"
        ci_hi = f"{m.ci_upper:.3f}" if m.ci_upper is not None else "N/A"
        return line + f", OR={m.or_value:.3f} (95% CI: {ci_lo}-{ci_hi})"
    if m.beta_ci_lower is not None and m.beta_ci_upper is not None:
        return line + f", 95% CI: {m.beta_ci_lower:.4f} to {m.beta_ci_upper:.4f}"
    return line + ", 95% CI not recorded"
