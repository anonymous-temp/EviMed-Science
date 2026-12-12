"""Trial identities merge transitively (fix 517d487c2, fix-ledger row E6-517d487c2).

A publication is one trial with another when its checked source names the same registry id or trial name, or when an included
model decision says so; the relation is an equivalence, so a chain of shared identities across fields and decisions is one trial,
whatever order the studies and decisions arrive in. A unit only mentioned in passing, or an identity its own source does not
carry, merges nothing.
"""
from itertools import permutations
from types import SimpleNamespace

import new_meta.core.autonomous_analysis as analysis


def _study(study_id, *units):
    trial_units = [SimpleNamespace(role=role, registry_id=registry, trial_name=name) for role, registry, name in units]
    verification = SimpleNamespace(trial_units=trial_units)
    proof = SimpleNamespace(assessment=SimpleNamespace(verification=verification))
    return SimpleNamespace(characteristics=SimpleNamespace(pmid=study_id, study_id=study_id),
                           outcomes=[SimpleNamespace(primary_analysis_alignment=proof)])


SOURCES = {
    "1001": "Registered as NCT00000001.",
    "1002": "The ALPHA trial (NCT00000001) randomised 400 patients.",
    "1003": "In ALPHA, the primary outcome was mortality.",
    "1004": "A separate cohort; the BETA trial is only cited.",
    "1005": "An unrelated study.",
}


def _aliases(monkeypatch, studies, decisions=()):
    monkeypatch.setattr(analysis, "_source", lambda project, study, index: SOURCES[analysis._study_id(study)])
    return analysis._trial_aliases(None, studies, decisions)


def test_shared_registry_ids_and_trial_names_merge_transitively_in_any_order(monkeypatch):
    studies = [
        _study("1001", ("primary", "NCT00000001", "")),
        _study("1002", ("primary", "NCT00000001", "ALPHA")),
        _study("1003", ("primary", "", "ALPHA")),
        # Mentioned only, and a name its source does not carry: neither joins the trial.
        _study("1004", ("mentioned_only", "", "ALPHA"), ("primary", "NCT00000001", "BETA")),
        _study("1005"),
    ]
    seen = 0
    for order in permutations(studies):
        aliases = _aliases(monkeypatch, list(order))
        seen += 1
        assert aliases["1001"] == aliases["1002"] == aliases["1003"] == "1001"
        assert aliases["1004"] == "1004"
        assert aliases["1005"] == "1005"
    assert seen == 120


def test_an_included_decision_joins_a_source_backed_group_and_an_excluded_one_does_not(monkeypatch):
    studies = [_study("1001", ("primary", "NCT00000001", "")), _study("1002", ("primary", "NCT00000001", "ALPHA")),
               _study("1004"), _study("1005")]
    decisions = [{"include": True, "study_id": "1004", "trial_id": "1002"},
                 {"include": False, "study_id": "1005", "trial_id": "1001"},
                 {"include": True, "study_id": "unknown", "trial_id": "1001"}]
    seen = 0
    for order in permutations(decisions):
        aliases = _aliases(monkeypatch, studies, order)
        seen += 1
        assert aliases["1004"] == aliases["1002"] == aliases["1001"] == "1001"
        assert aliases["1005"] == "1005"
        assert "unknown" not in aliases
    assert seen == 6
