# [POS] mr_agent/__init__.py - Package root
"""MR Analysis Agent - Conversational Mendelian Randomization Analysis."""

__version__ = "1.0.0"
__all__ = ["MRAgent", "LLMClient", "get_llm"]


def __getattr__(name: str):
    """Keep numerical verdicts usable without loading model, network or report clients."""
    if name == "MRAgent":
        from mr_agent.core.engine import MRAgent

        return MRAgent
    if name in ("LLMClient", "get_llm"):
        from mr_agent.llm import client

        return getattr(client, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
