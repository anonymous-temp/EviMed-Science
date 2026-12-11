"""openFDA search-clause builder tests."""

from __future__ import annotations

import pytest

from safety_agent.core.exceptions import SafetyAgentError
from safety_agent.openfda.queries import (
    age_years_range_clause,
    date_range_clause,
    drug_clause,
    outcome_clause,
    quoted_term,
    reaction_clause,
)


def test_drug_clause_uses_fully_qualified_path():
    # openFDA drug/event 404s on bare ``medicinalproduct:...`` queries.
    assert drug_clause("atorvastatin") == 'patient.drug.medicinalproduct:"atorvastatin"'


def test_reaction_clause():
    assert reaction_clause("myalgia") == 'patient.reaction.reactionmeddrapt:"myalgia"'


def test_quoting_escapes_quotes_and_backslashes():
    assert quoted_term("f", 'we"ird\\name') == 'f:"we\\"ird\\\\name"'


def test_empty_term_rejected():
    with pytest.raises(SafetyAgentError):
        quoted_term("f", "   ")


def test_date_range_defaults_and_normalization():
    assert date_range_clause("2020-01-01", "2020-12-31") == "receivedate:[20200101 TO 20201231]"
    assert date_range_clause(None, None).startswith("receivedate:[20040101 TO ")


def test_invalid_date_range_rejected():
    with pytest.raises(SafetyAgentError):
        date_range_clause("2021-01-01", "2020-01-01")


def test_age_years_range_clause_binds_each_value_to_its_unit():
    clause = age_years_range_clause(18, 44)
    assert "patient.patientonsetageunit:800" in clause
    assert "patient.patientonsetage:[2 TO 4]" in clause
    assert "patient.patientonsetageunit:801" in clause
    assert "patient.patientonsetage:[18 TO 44]" in clause
    assert "patient.patientonsetageunit:802" in clause
    assert "patient.patientonsetage:[216 TO 539]" in clause
    with pytest.raises(SafetyAgentError):
        age_years_range_clause(65, 18)


def test_outcome_clause():
    assert outcome_clause("death") == "seriousnessdeath:1"
    with pytest.raises(SafetyAgentError):
        outcome_clause("everything")
