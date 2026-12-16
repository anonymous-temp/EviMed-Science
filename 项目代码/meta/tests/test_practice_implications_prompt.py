"""cmd-1213 G3b: a review's practice implications never become a recommendation.

Counterexample (1b battery, meta-analysis C4): the manuscript advised considering
the drug within a perioperative window although certainty was incomplete and
safety unresolved. Every section the writing agent drafts runs under one system
prompt, and the claim map decides what a practice_implication may say; both now
state that a review makes no recommendation. This checks that the rule reaches
those prompts; whether a model follows it is judged by the paired behavioral
cases in OpenScience/evals/capability-audit/fixtures/drug-method-guidance.json.
"""
import inspect

from new_meta.agents.writing import claim_map
from new_meta.prompts import writing_prompts


RULE = "makes no recommendation"


def test_every_writing_call_carries_the_no_recommendation_rule():
    assert RULE in writing_prompts.SYSTEM_PROMPT
    for name in ("DISCUSSION_PROMPT", "NARRATIVE_DISCUSSION_PROMPT"):
        section = getattr(writing_prompts, name)
        # The practice item asks what the evidence means, never for advice.
        line = next(row for row in section.splitlines() if "Implications for practice" in row)
        assert "without a recommendation" in line, name
        assert "Clinical or policy relevance" not in line, name


def test_the_claim_map_defines_a_practice_implication_without_directives():
    source = inspect.getsource(claim_map)
    # Both claim-map prompts (initial and expansion) define the step.
    assert source.count("a review makes no recommendation") == 1
    assert source.count("never a dose, route, timing or") == 1
    # Positive control: the step itself is still requested, so the Discussion keeps its implications paragraph.
    assert "practice_implication, and future_research" in source
