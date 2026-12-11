# [IN] narrative sections written by the model, the text the model was shown
# [OUT] the same sections with unsupported numbers rewritten out once, and a record of what was found
# [POS] src/bibliometric/insight/number_check.py - a label on the narrative, never a delivery condition

"""Numbers in the narrative must be numbers the model was given.

The model writes thirteen sections from a data summary. A figure that is not
among the values it was shown (an invented share, a miscopied percentage) is a
fault of the narrative, and a format check can find it: every number token in
a section is compared with the number tokens of the text the model saw.

What the check does with a finding is fixed by the owner's ruling for W3-9:
the number is **labelled** (recorded in the result) and its sentence is
**rewritten without the number once** by the model; a sentence the rewrite
could not repair stays as written and is recorded as unresolved. Nothing is
withheld and nothing is retried.
"""

from __future__ import annotations

import re
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal
from typing import Callable

# A number as printed: digits with optional thousands separators and decimals,
# optionally followed by a percent sign. A format, not language.
_NUMBER = re.compile(r"(?<![\w.])\d[\d,]*(?:\.\d+)?%?")
# Sentence boundaries for Chinese and English prose, kept with the sentence.
_SENTENCE_END = re.compile(r"(?<=[。！？!?；;])|(?<=[.])(?=\s)")


def _parse(token: str) -> tuple[Decimal, int, bool] | None:
    """(value, decimals, is_percent) of a number token, or None."""
    percent = token.endswith("%")
    text = token.rstrip("%").replace(",", "")
    try:
        value = Decimal(text)
    except Exception:  # noqa: BLE001 - not a number after all
        return None
    decimals = len(text.split(".", 1)[1]) if "." in text else 0
    return value, decimals, percent


def number_tokens(text: str) -> list[str]:
    return _NUMBER.findall(text)


class SeenNumbers:
    """The values of a text, to ask whether a token was among them."""

    def __init__(self, shown_text: str, extra_integers: range | None = None):
        self.exact: set[Decimal] = set()
        self.values: list[Decimal] = []
        for token in number_tokens(shown_text):
            parsed = _parse(token)
            if parsed is not None:
                self.exact.add(parsed[0])
                self.values.append(parsed[0])
        for year in extra_integers or ():
            self.exact.add(Decimal(year))

    def supports(self, token: str) -> bool:
        parsed = _parse(token)
        if parsed is None:
            return True
        value, decimals, percent = parsed
        candidates = [value] + ([value / 100] if percent else [])
        for candidate in candidates:
            if candidate in self.exact:
                return True
        if decimals == 0:
            return False
        # A decimal the model rounded from a longer value it was shown.
        quantum = Decimal(1).scaleb(-decimals)
        for shown in self.values:
            for rounding in (ROUND_HALF_UP, ROUND_HALF_EVEN):  # either way a writer may round
                for candidate in candidates:
                    if shown.quantize(quantum, rounding=rounding) == candidate:
                        return True
                if percent and (shown * 100).quantize(quantum, rounding=rounding) == value:
                    return True
        return False


def split_sentences(text: str) -> list[str]:
    parts = [p for p in _SENTENCE_END.split(text) if p]
    return parts or [text]


def unsupported_numbers(text: str, seen: SeenNumbers) -> list[str]:
    return [t for t in number_tokens(text) if not seen.supports(t)]


Rewrite = Callable[[list[str]], list[str]]


def check_narrative_numbers(
    narratives: dict[str, str],
    shown_text: str,
    rewrite: Rewrite | None,
    *,
    extra_integers: range | None = None,
) -> tuple[dict[str, str], dict]:
    """Return the narratives with unsupported numbers rewritten out, and the record.

    ``rewrite`` takes the offending sentences and returns the same sentences
    without the numbers (one model call for all of them, made once); None, a
    failure, or an answer that still carries an unsupported number leaves the
    sentence as written and records it as unresolved.
    """
    seen = SeenNumbers(shown_text, extra_integers)
    findings: list[dict] = []
    for section, text in narratives.items():
        if not isinstance(text, str):
            continue
        for sentence in split_sentences(text):
            bad = unsupported_numbers(sentence, seen)
            if bad:
                findings.append({"section": section, "sentence": sentence, "numbers": bad})

    record = {
        "checked_sections": sum(isinstance(v, str) for v in narratives.values()),
        "unsupported_sentences": len(findings),
        "rewritten": 0,
        "unresolved": [],
    }
    if not findings:
        return dict(narratives), record

    replacements: list[str] | None = None
    if rewrite is not None:
        try:
            answer = rewrite([f["sentence"] for f in findings])
            if isinstance(answer, list) and len(answer) == len(findings):
                replacements = [str(a) for a in answer]
        except Exception:  # noqa: BLE001 - the narrative stands; the label says so
            replacements = None

    result = dict(narratives)
    for index, finding in enumerate(findings):
        new = replacements[index] if replacements else None
        if new is not None and new.strip() and not unsupported_numbers(new, seen):
            result[finding["section"]] = result[finding["section"]].replace(finding["sentence"], new, 1)
            record["rewritten"] += 1
        else:
            record["unresolved"].append(
                {"section": finding["section"], "numbers": finding["numbers"]}
            )
    return result, record
