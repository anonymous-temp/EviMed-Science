"""The language a run writes its report in (the request's ``outputLanguage``).

The engine's prompts are written in Chinese and ask for Chinese values. A request
for another language is honoured at the one place every model call passes through
(``LLMService._request_kwargs``): the rule below is appended to the system
message, so the model writes every text value in that language while JSON keys,
ids and quoted source text stay as they are. Language is the model's judgement;
no code rewrites prose.
"""

from contextvars import ContextVar
from typing import Dict, List

_OUTPUT_LANGUAGE: ContextVar[str] = ContextVar("evimed_output_language", default="zh")

_RULES = {
    "en": (
        "Output language: write every text value and all report prose in English, "
        "whatever language the instructions above ask for. Keep JSON keys, identifiers "
        "(PMIDs, DOIs, module ids) and quoted source text exactly as they are."
    ),
}


def normalise_language(value) -> str:
    """``en``/``en-US``/``English`` -> ``en``; anything else (or nothing) -> ``zh``."""
    return "en" if str(value or "").strip().lower().startswith("en") else "zh"


def set_output_language(value) -> str:
    language = normalise_language(value)
    _OUTPUT_LANGUAGE.set(language)
    return language


def output_language() -> str:
    return _OUTPUT_LANGUAGE.get()


def apply_output_language(messages: List[Dict[str, str]]) -> List[Dict[str, str]]:
    """The messages with the language rule added to the system message (a copy)."""
    rule = _RULES.get(output_language())
    if not rule:
        return messages
    result = [dict(message) for message in messages]
    for message in result:
        if message.get("role") == "system":
            message["content"] = f"{message.get('content', '')}\n\n{rule}"
            return result
    return [{"role": "system", "content": rule}, *result]
