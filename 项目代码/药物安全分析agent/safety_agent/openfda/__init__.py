"""openFDA data layer: async client + search-clause builders."""

from .client import (
    CountTerm,
    DrugLabel,
    OpenFDAClient,
)
from .queries import (
    DRUG_FIELD_ACTIVESUBSTANCE,
    DRUG_FIELD_MEDICINALPRODUCT,
    DRUG_FIELD_OPENFDA_GENERIC,
    DRUG_FIELD_UNION,
    FIELD_DRUG,
    FIELD_DRUG_EXACT,
    FIELD_REACTION,
    FIELD_REACTION_EXACT,
    date_range_clause,
    drug_clause,
    outcome_clause,
    quoted_term,
    reaction_any_clause,
    reaction_clause,
)

__all__ = [
    "CountTerm",
    "DRUG_FIELD_ACTIVESUBSTANCE",
    "DRUG_FIELD_MEDICINALPRODUCT",
    "DRUG_FIELD_OPENFDA_GENERIC",
    "DRUG_FIELD_UNION",
    "DrugLabel",
    "FIELD_DRUG",
    "FIELD_DRUG_EXACT",
    "FIELD_REACTION",
    "FIELD_REACTION_EXACT",
    "OpenFDAClient",
    "date_range_clause",
    "drug_clause",
    "outcome_clause",
    "quoted_term",
    "reaction_any_clause",
    "reaction_clause",
]
