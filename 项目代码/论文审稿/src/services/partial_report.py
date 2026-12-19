"""What a review that stopped after the checklist stage can still hand over.

The checklist stage is the bulk of a review (every item of every applicable
checklist, judged against the manuscript). If a later stage fails (cognitive
review, meta fusion, quote verification, narrative), the item verdicts are
still valid model output that passed the same schema as in a full review. They
are shipped as a labelled partial report instead of being discarded with the
failure. Nothing here is generated: it is a projection of the verdicts, with the
stage that failed and the reason stated, and no recommendation, severity grading
or narrative, because those are exactly what did not run.
"""

from __future__ import annotations

from typing import Any

_TEXT = {
    "zh": {
        "title": "部分审稿结果（未完成）",
        "banner": "本文件只包含审稿清单的逐条判定。{stage} 阶段未能完成（{error}），因此没有认知审查、Meta 融合、引文核验与叙述报告；"
                  "不含推荐意见，也没有问题分级。逐条判定本身经过与完整审稿相同的结构校验，可以引用，但未经后续阶段复核。",
        "checklists": "适用清单",
        "item": "条目", "verdict": "判定", "status": "执行状态", "gap": "缺失或不足", "quote": "稿件引文",
        "failed_items": "未能评估的条目", "statistical": "统计精查已完成的发现（未经 Meta 融合与引文核验）",
        "no_items": "没有任何清单条目被评估。",
        "stages": {"cognitive": "认知审查", "meta": "Meta 融合", "statistical": "统计精查",
                   "quotes": "引文核验", "narrative": "叙述生成", "unknown": "后续"},
    },
    "en": {
        "title": "Partial review (incomplete)",
        "banner": "This file holds only the checklist item verdicts. The {stage} stage did not complete ({error}), so there is no cognitive review, "
                  "meta fusion, quote verification or narrative report, and no recommendation or severity grading. "
                  "The verdicts passed the same schema checks as in a full review and can be cited, but no later stage has reviewed them.",
        "checklists": "Checklists applied",
        "item": "Item", "verdict": "Verdict", "status": "Execution", "gap": "Missing or inadequate", "quote": "Manuscript quote",
        "failed_items": "Items that could not be evaluated", "statistical": "Statistical findings completed (not meta-fused or quote-verified)",
        "no_items": "No checklist item was evaluated.",
        "stages": {"cognitive": "cognitive review", "meta": "meta fusion", "statistical": "statistical review",
                   "quotes": "quote verification", "narrative": "narrative generation", "unknown": "later"},
    },
}


def _value(field: Any) -> str:
    return str(getattr(field, "value", field) or "")


def _cell(text: Any, limit: int = 160) -> str:
    return " ".join(str(text or "").replace("|", "/").split())[:limit]


def render_partial_markdown(partial: dict, *, stage: str, error: str, language: str = "zh") -> str:
    words = _TEXT["en" if str(language).startswith("en") else "zh"]
    title = partial.get("document_title") or "?"
    lines = [
        f"# {title} — {words['title']}",
        "",
        "> " + words["banner"].format(stage=words["stages"].get(stage, words["stages"]["unknown"]), error=_cell(error, 240) or "?"),
        "",
    ]
    checklists = partial.get("checklists") or []
    if checklists:
        lines += [f"## {words['checklists']}", ""]
        lines += [f"- {row['name']} ({row['id']}): {row['items']}" + (f", {row['items_failed']} ✗" if row.get("items_failed") else "") for row in checklists]
        lines.append("")
    rows = 0
    failed: list[str] = []
    for rubric, blocks in (partial.get("rubric_results") or {}).items():
        table = [f"## {rubric}", "", f"| {words['item']} | {words['verdict']} | {words['status']} | {words['gap']} | {words['quote']} |", "|---|---|---|---|---|"]
        for block in blocks or []:
            for item in getattr(block, "results", []) or []:
                item_id = getattr(item, "item_id", "")
                status = _value(getattr(item, "status", ""))
                quotes = list(getattr(item, "evidence_quote", None) or [])
                table.append(
                    f"| {_cell(item_id, 60)} | {_value(item.verdict)} | {status} | "
                    f"{_cell(getattr(item, 'missing_detail', ''))} | {_cell(quotes[0] if quotes else '')} |"
                )
                rows += 1
                if status.upper() == "EXECUTION_FAILED":
                    failed.append(f"{rubric}: {item_id}")
        if len(table) > 4:
            lines += table + [""]
    if not rows:
        lines += [words["no_items"], ""]
    if failed:
        lines += [f"## {words['failed_items']}", ""] + [f"- {name}" for name in failed] + [""]
    issues = partial.get("statistical_issues") or []
    if issues:
        lines += [f"## {words['statistical']}", ""]
        lines += [f"- [{getattr(issue, 'severity', '')}] {_cell(getattr(issue, 'title', ''), 200)}" for issue in issues]
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"
