import json

from new_meta.tools.registry_seed import load_seed_trials, search_seed_records, seed_to_record


def _seed_file(tmp_path):
    path = tmp_path / "seed.json"
    path.write_text(json.dumps([{
        "nct_id": "NCT00000002",
        "title": "Intraoperative lidocaine infusion for postoperative ileus",
        "aliases": ["LIDO-ILEUS"],
        "brief_summary": "Randomized trial of lidocaine infusion after colorectal surgery.",
        "conditions": ["Postoperative ileus", "Colorectal surgery"],
        "interventions": ["Lidocaine infusion", "Saline placebo"],
        "year": 2021,
    }]), encoding="utf-8")
    return path


def test_registry_seed_loads_only_the_operator_supplied_file(tmp_path) -> None:
    seeds = load_seed_trials(_seed_file(tmp_path))

    assert {seed["nct_id"] for seed in seeds} == {"NCT00000002"}
    assert all("expected_events_intervention" not in seed for seed in seeds)
    # No topic data ships in the package: without a supplied file there is nothing to match.
    assert load_seed_trials(tmp_path / "missing.json") == []


def test_registry_seed_search_matches_on_shared_terms_without_event_counts(tmp_path) -> None:
    records, status = search_seed_records(
        '("postoperative ileus"[tiab]) AND ("lidocaine infusion"[tiab]) AND ("colorectal surgery"[tiab])',
        year_range=(2020, 2022),
        seed_path=_seed_file(tmp_path),
    )

    record = {item["nct_id"]: item for item in records}["NCT00000002"]
    assert status["n_records"] == 1
    assert record["source"] == "registry_seed"
    assert record["source_type"] == "registry_seed"
    assert record["metadata_only"] is True
    assert record["text_availability"] == "metadata_only"
    assert record["needs_user_full_text"] is True
    assert "LIDO-ILEUS" in record["abstract"]
    assert "events_intervention" not in record
    assert "expected_events_intervention" not in record


def test_registry_seed_search_does_not_match_an_unrelated_query(tmp_path) -> None:
    records, status = search_seed_records(
        '("knee osteoarthritis") AND ("hyaluronic acid injection")', seed_path=_seed_file(tmp_path),
    )

    assert records == [] and status["n_records"] == 0


def test_seed_to_record_preserves_registry_identity() -> None:
    record = seed_to_record({
        "nct_id": "NCT00000001",
        "title": "Example Trial",
        "aliases": ["Example Alias"],
        "brief_summary": "Randomized trial.",
        "conditions": ["Condition"],
        "interventions": ["Intervention", "Control"],
        "year": 2020,
        "source_url": "https://example.org/NCT00000001",
        "source_urls": [
            "https://clinicaltrials.gov/study/NCT00000001",
            "https://example.org/result-page",
        ],
    })

    assert record["trial_registration"] == "NCT00000001"
    assert record["nct_id"] == "NCT00000001"
    assert record["url"] == "https://example.org/NCT00000001"
    assert record["source_urls"] == [
        "https://clinicaltrials.gov/study/NCT00000001",
        "https://example.org/result-page",
    ]
    assert record["source_warning"] == "registry_seed_metadata_only"
    assert record["text_availability"] == "metadata_only"
