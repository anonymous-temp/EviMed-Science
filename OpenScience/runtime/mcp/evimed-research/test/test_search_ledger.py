"""W1-15a: the run's own search ledger, and the explicit empty / failed / truncated answer of every search tool."""

import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

from hypothesis import example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import search_ledger


def ok(items, **data):
    return {"status": "warning", "summary": "x", "data": {"items": items, **data}}


class SearchLedgerW115a(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.patch = mock.patch.dict(os.environ, {"OPEN_SCIENCE_WORKSPACE_DIR": self.temp.name})
        self.patch.start()
        self.path = pathlib.Path(self.temp.name) / ".evimed-run" / "search-ledger.jsonl"

    def tearDown(self):
        self.patch.stop()
        self.temp.cleanup()

    def lines(self):
        return [json.loads(line) for line in self.path.read_text(encoding="utf-8").splitlines()]

    @settings(max_examples=100, deadline=None)
    @given(st.lists(st.tuples(st.sampled_from(sorted(search_ledger.LEDGERED_TOOLS)), st.lists(st.text(min_size=1, max_size=6), max_size=8),
                              st.one_of(st.none(), st.integers(0, 10_000))), min_size=1, max_size=12))
    @example([("literature_search", ["PMID:1", "PMID:2"], 1284)])
    def test_W1_15a_every_search_call_is_one_line_with_its_returned_count(self, calls):
        if self.path.exists():
            self.path.unlink()
        for tool, ids, total in calls:
            search_ledger.record(tool, {"query": "metformin"}, ok([{"id": value} for value in ids], **({"total": total} if total is not None else {})))
        written = self.lines()
        self.assertEqual(len(written), len(calls))
        for line, (tool, ids, total) in zip(written, calls):
            self.assertEqual((line["tool"], line["returned"], line["reached"]), (tool, len(ids), True))
            self.assertEqual(line["asked"], {"query": "metformin"})
            self.assertEqual(line.get("ids", []), ids)
            self.assertEqual(line.get("sourceTotal"), total)

    def test_W1_15a_zero_hits_and_a_source_that_could_not_be_reached_are_different_lines(self):
        search_ledger.record("clinical_trial_search", {"query": "x", "registry": 1}, ok([]))
        search_ledger.record("clinical_trial_search", {"query": "x", "registry": 1}, {
            "status": "error", "summary": "down", "error": {"code": "public_source_unavailable", "message": "m", "retryable": True, "stopReason": "s"},
        })
        empty, failed = self.lines()
        self.assertEqual((empty["reached"], empty["returned"]), (True, 0))
        self.assertEqual((failed["reached"], failed["failure"]["code"]), (False, "public_source_unavailable"))

    def test_W1_15a_the_open_web_search_answers_in_results_and_is_covered_too(self):
        empty = search_ledger.with_outcome("web_search", {"query": "zzz"}, {"status": "warning", "data": {"results": [], "query": "zzz"}})
        self.assertEqual(empty["data"]["outcome"]["state"], "no_results")
        self.assertEqual(empty["data"]["outcome"]["searched"], {"tool": "web_search", "asked": {"query": "zzz"}})
        line = search_ledger.record("web_search", {"query": "zzz"}, empty)
        self.assertEqual(line["returned"], 0)

    def test_W1_15a_a_page_of_a_larger_answer_says_how_many_of_how_many(self):
        page = search_ledger.with_outcome(
            "literature_search", {"query": "x", "offset": 10}, ok([{"id": str(i)} for i in range(10)], total=57),
            tool_properties={"offset": {}},
        )
        outcome = page["data"]["outcome"]
        self.assertEqual((outcome["state"], outcome["returned"], outcome["total"], outcome["remaining"]), ("more_available", 10, 57, 47))
        self.assertEqual(outcome["next"]["arguments"]["offset"], 20)
        unpaged = search_ledger.with_outcome("patent_search", {"query": "x"}, ok([{"id": "1"}], total=9))
        self.assertIsNone(unpaged["data"]["outcome"]["next"]["arguments"])
        self.assertIn("1 of 9", unpaged["data"]["outcome"]["next"]["how"])

    def test_W1_15a_an_error_result_is_left_alone_so_could_not_ask_is_never_nothing_found(self):
        failed = {"status": "error", "summary": "down", "error": {"code": "x", "message": "m", "retryable": True, "stopReason": "s"}}
        self.assertEqual(search_ledger.with_outcome("literature_search", {"query": "x"}, dict(failed)), failed)

    def test_W1_15a_only_search_tools_are_recorded_and_a_ledger_that_cannot_be_written_never_fails_the_call(self):
        self.assertIsNone(search_ledger.record("research_calculate", {"query": "x"}, ok([])))
        self.assertFalse(self.path.exists())
        with mock.patch.dict(os.environ, {"OPEN_SCIENCE_WORKSPACE_DIR": "relative/path"}):
            self.assertIsNone(search_ledger.record("literature_search", {"query": "x"}, ok([])))

    def test_W1_15a_the_ledger_is_written_by_call_tool_beside_the_result(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("evimed_server_ledger_test", ROOT / "server.py")
        server = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(server)
        with mock.patch.object(server, "_dispatch", return_value=ok([{"id": "PMID:9", "title": "t"}], total=40)):
            result = server.call_tool("literature_search", {"query": "metformin pcos"})
        self.assertEqual(result["data"]["items"][0]["id"], "PMID:9")
        (line,) = self.lines()
        self.assertEqual((line["tool"], line["returned"], line["sourceTotal"], line["ids"]), ("literature_search", 1, 40, ["PMID:9"]))


if __name__ == "__main__":
    unittest.main()
