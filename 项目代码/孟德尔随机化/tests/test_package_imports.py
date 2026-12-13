"""The standalone verdict and the full agent share one public package."""
import subprocess
import sys
from pathlib import Path


def test_verdict_is_independent_of_the_agent_and_public_exports_still_resolve():
    # A fresh interpreter avoids depending on what pytest collected first.
    subprocess.run(
        [sys.executable, "-c", """
import sys
from mr_agent.verdict import Finding
assert "mr_agent.core.engine" not in sys.modules
assert "mr_agent.llm.client" not in sys.modules
from mr_agent import MRAgent, LLMClient, get_llm
from mr_agent.core import engine
from mr_agent.llm import client
assert MRAgent is engine.MRAgent
assert LLMClient is client.LLMClient
assert get_llm is client.get_llm
"""],
        cwd=Path(__file__).resolve().parents[1],
        check=True,
        timeout=60,
    )
