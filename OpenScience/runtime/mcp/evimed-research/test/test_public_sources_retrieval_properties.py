"""Property tests for literature identity, index paging and the evidence packet's searches (audit 2026-12-12).

R1  no input order makes two records with different PMIDs (or DOIs) one publication, or changes what is kept
R2  a record whose title fits publications that disagree is kept and labelled, never dropped on a guess
R3  the index never calls a page complete when one query's reach (100) cut it, or its own total says more exist
R4  paging the index by its next offsets reads every distinct record once, and an empty answer is no_results
R5  the packet's four searches run at most COMPOSITE_MAX_WORKERS at a time, under one shared deadline, each with its
    own outcome: a search that could not be read is never reported as one that found nothing
"""

import contextvars
import itertools
import pathlib
import sys
import threading
import time
import unittest
from unittest import mock

from hypothesis import example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import literature_identity
import public_sources as sources
import source_outcome


SETTINGS = settings(max_examples=200, deadline=None)
FEW = settings(max_examples=40, deadline=None)

# Small pools, so collisions (same title, same PMID, same DOI) are the common case, not the rare one.
records = st.lists(
    st.fixed_dictionaries({}, optional={
        "title": st.sampled_from(["Example study", "example  STUDY.", "Another trial", ""]),
        "pmid": st.sampled_from(["101", "102", "103"]),
        "doi": st.sampled_from(["10.1/a", "10.1/b", "https://doi.org/10.1/A"]),
    }),
    min_size=0, max_size=7,
)


def partition(rows, order):
    """`group` over `rows` taken in `order`, as order-free facts: the groups and the labels, by original position."""
    groups, labels = literature_identity.group([literature_identity.identity(rows[index]) for index in order])
    as_original = lambda members: frozenset(order[index] for index in members)
    group_of = {index: as_original(members) for members in groups for index in members}
    return (
        frozenset(as_original(members) for members in groups),
        frozenset((group_of[kept], label["status"], frozenset(group_of[other] for other in label["with"]))
                  for kept, label in labels.items()),
    )


class IdentityIsOrderFreeR1(unittest.TestCase):
    @SETTINGS
    @given(records, st.randoms(use_true_random=False))
    @example([{"title": "Example study"}, {"title": "Example study", "pmid": "101"}, {"title": "Example study", "pmid": "102"}], None)
    def test_R1_the_partition_and_labels_do_not_depend_on_order(self, rows, rng):
        order = list(range(len(rows)))
        expected = partition(rows, order)
        orders = itertools.permutations(order) if len(rows) <= 5 else [rng.sample(order, len(order)) for _ in range(20)]
        for permuted in orders:
            self.assertEqual(partition(rows, list(permuted)), expected, permuted)

    @SETTINGS
    @given(records)
    def test_R1_a_group_never_holds_two_pmids_or_two_dois(self, rows):
        identities = [literature_identity.identity(row) for row in rows]
        groups, _ = literature_identity.group(identities)
        self.assertEqual(sorted(index for members in groups for index in members), list(range(len(rows))))
        for members in groups:
            self.assertLessEqual(len({identities[index][0] for index in members if identities[index][0]}), 1)
            self.assertLessEqual(len({identities[index][1] for index in members if identities[index][1]}), 1)
            self.assertEqual(members[0], min(members, key=lambda index: literature_identity._rank(identities, index)))


def index_payload(rows, total="len"):
    def post(path, body):
        answered = list(rows)[:body["count"]]
        return {"list": answered, "total": len(rows) if total == "len" else total}, "https://index.invalid/" + path
    return post


def index_read(rows, total="len", **arguments):
    with mock.patch.object(sources, "_evimed_post", side_effect=index_payload(rows, total)):
        return sources._evimed_literature_records({"query": "example", "limit": 10, **arguments}, compact=True)["data"]


class IndexListKeepsDistinctPublicationsR1R2(unittest.TestCase):
    def test_R2_the_audit_triplet_keeps_both_pmids_and_labels_the_title_only_record_in_every_order(self):
        triplet = [{"id": i, "title": "Example study", "url": "https://example.org/%d" % i, **({"pmid": str(100 + i)} if i else {})}
                   for i in range(3)]
        for permuted in itertools.permutations(triplet):
            data = index_read(permuted)
            self.assertEqual(sorted(item.get("pmid", "") for item in data["items"]), ["", "101", "102"])
            bare = next(item for item in data["items"] if "pmid" not in item)
            self.assertEqual(bare["identityCheck"], {"status": "unresolved", "with": ["EVIMED-LITERATURE:1", "EVIMED-LITERATURE:2"]})
            self.assertEqual(data["identityChecks"], 3)
            self.assertNotIn("duplicatesDropped", data)

    @SETTINGS
    @given(records)
    def test_R1_every_order_keeps_the_same_count_and_the_same_pmids(self, rows):
        rows = [{**row, "id": index} for index, row in enumerate(rows)]
        seen = set()
        for permuted in (itertools.permutations(rows) if len(rows) <= 4 else [rows, rows[::-1]]):
            data = index_read(permuted, limit=20)
            seen.add((len(data["items"]), data.get("duplicatesDropped", 0), data.get("identityChecks", 0)))
        self.assertEqual(len(seen), 1, seen)

    def test_R1_a_true_repeat_is_still_dropped(self):
        rows = [{"id": "a", "title": "Same paper", "pmid": "7"}, {"id": "b", "title": "same paper!", "url": "https://pubmed.ncbi.nlm.nih.gov/7/"},
                {"id": "c", "title": "Same Paper"}]
        data = index_read(rows)
        self.assertEqual((len(data["items"]), data["duplicatesDropped"]), (1, 2))
        self.assertEqual(data["items"][0]["id"], "EVIMED-LITERATURE:a")


class MergedDefaultKeepsAmbiguousIndexRecordsR2(unittest.TestCase):
    def merged(self, pubmed_items, index_items):
        pubmed = {"status": "warning", "summary": "s", "data": {"items": pubmed_items, "outcome": {"state": "complete", "returned": len(pubmed_items)}},
                  "sources": [{"id": item["id"], "source": "pubmed"} for item in pubmed_items], "warnings": [], "next_actions": []}
        index = {"status": "warning", "summary": "s", "data": {"items": index_items},
                 "sources": [{"id": item["id"], "source": "evimed-literature"} for item in index_items], "warnings": [], "next_actions": []}
        with mock.patch.object(sources, "_pubmed", return_value=pubmed), \
             mock.patch.object(sources, "_evimed_index_literature", return_value=(index, None)):
            return sources._literature_merged({"query": "q"}, [], "q", 10)

    PUBMED = [{"id": "PMID:101", "title": "Example study", "pmid": "101"}, {"id": "PMID:102", "title": "Example study", "pmid": "102"},
              {"id": "PMID:200", "title": "Unique paper", "pmid": "200"}]

    @FEW
    @given(st.permutations([
        {"id": "EVIMED-LITERATURE:t", "title": "Example study"},
        {"id": "EVIMED-LITERATURE:u", "title": "Unique paper"},
        {"id": "EVIMED-LITERATURE:p", "title": "Something", "pmid": "102"},
        {"id": "EVIMED-LITERATURE:n", "title": "New paper", "pmid": "300"},
    ]))
    def test_R2_each_index_record_is_judged_on_its_own_whatever_the_order(self, index_items):
        result = self.merged(self.PUBMED, index_items)
        kept = {item["id"]: item for item in result["data"]["items"] if item["id"].startswith("EVIMED")}
        self.assertEqual(set(kept), {"EVIMED-LITERATURE:t", "EVIMED-LITERATURE:n"})
        self.assertEqual(kept["EVIMED-LITERATURE:t"]["identityCheck"], {"status": "unresolved", "with": ["PMID:101", "PMID:102"]})
        self.assertEqual(result["data"]["identityChecks"], 1)
        self.assertIn("2 index records PubMed also returned were dropped", result["summary"])
        self.assertEqual([source["id"] for source in result["sources"]][-2:], [item["id"] for item in index_items if item["id"] in kept])

    def test_R2_an_index_record_conflicting_on_pmid_is_never_dropped_by_its_title(self):
        result = self.merged(self.PUBMED[2:], [{"id": "EVIMED-LITERATURE:x", "title": "Unique paper", "pmid": "999"}])
        self.assertIn("EVIMED-LITERATURE:x", [item["id"] for item in result["data"]["items"]])


class IndexPagingAndCoverageR3R4(unittest.TestCase):
    @SETTINGS
    @given(st.integers(0, 260), st.integers(1, 100), st.sampled_from(["len", None, "more"]))
    @example(100, 100, 250)
    @example(100, 100, None)
    @example(100, 100, "len")
    @example(0, 10, "len")
    def test_R3_R4_paging_reads_each_record_once_and_ends_in_an_honest_state(self, size, limit, total):
        rows = [{"id": index, "title": "Paper %d" % index, "pmid": str(1000 + index)} for index in range(size)]
        stated = size + 50 if total == "more" else total
        read, offset, outcome = [], 0, None
        for _ in range(200):
            data = index_read(rows, stated, limit=limit, offset=offset)
            read.extend(item["id"] for item in data["items"])
            outcome = data["outcome"]
            if outcome["state"] != "more_available":
                break
            self.assertEqual(outcome["next"]["arguments"]["databases"], ["internal"])
            self.assertGreater(outcome["next"]["arguments"]["offset"], offset)
            offset = outcome["next"]["arguments"]["offset"]
        reach = min(size, sources.INDEX_REACHABLE_RESULTS)
        self.assertEqual(read, ["EVIMED-LITERATURE:%d" % index for index in range(reach)])
        if size == 0 and total != "more":
            self.assertEqual((outcome["state"], outcome["reason"]), ("no_results", "no_match"))
            return
        more_exists = size > sources.INDEX_REACHABLE_RESULTS or total == "more" or (isinstance(total, int) and total > size)
        if more_exists:
            self.assertEqual(outcome["state"], "truncated", outcome)
            self.assertEqual((outcome["kept"], outcome["limit"], outcome["unit"]), (reach, 100, "results reachable"))
        elif size == sources.INDEX_REACHABLE_RESULTS and total is None:
            self.assertEqual(outcome["state"], "truncated", "a full page of 100 with no total is not complete")
        else:
            self.assertEqual(outcome["state"], "complete", outcome)

    def test_R4_past_the_end_and_language_filtered_empty_pages_are_no_results(self):
        rows = [{"id": 1, "title": "Paper"}]
        self.assertEqual(index_read(rows, offset=5)["outcome"]["reason"], "past_the_end")
        english_only = index_read([{"id": 1, "title": "An English title"}], language="zh")
        self.assertEqual((english_only["outcome"]["state"], english_only["excludedForLanguage"]), ("no_results", 1))


def fixed(result):
    return lambda _arguments: result


def answered(name, count):
    items = [{"id": "%s-%d" % (name, index), "title": name} for index in range(count)]
    return {"status": "warning", "summary": "s", "data": {"items": items},
            "sources": [{"id": item["id"], "source": name, "url": "https://example.org/%s" % item["id"]} for item in items],
            "warnings": ["%s said something" % name], "next_actions": []}


BEHAVIOURS = st.sampled_from(["records", "empty", "unavailable", "not_configured", "timeout", "defect"])
SEARCH_TOOLS = {"labels": "labels", "guidelines": "guideline", "trials": "trials", "literature": "literature"}


def behaving(name, behaviour, delay):
    def call(_arguments):
        time.sleep(delay)
        if behaviour == "records":
            return answered(name, 2)
        if behaviour == "empty":
            return answered(name, 0)
        if behaviour == "unavailable":
            raise sources.PublicSourceError("public_source_unavailable", "Public source is unavailable: down.", True)
        if behaviour == "not_configured":
            raise sources.SourceNotConfigured("evimed-evidence", "EviMed evidence")
        if behaviour == "timeout":
            raise source_outcome.timed_out("The source did not answer in time.", scope="s")
        raise KeyError("a defect in the connector")
    return call


def packet(behaviours, delays=None):
    patches = [
        mock.patch.object(sources, SEARCH_TOOLS[name], side_effect=behaving(name, behaviour, (delays or {}).get(name, 0)))
        for name, behaviour in behaviours.items()
    ]
    with patches[0], patches[1], patches[2], patches[3], mock.patch.object(sources.sys, "stderr"):
        return sources._composite({"drug": "d", "indication": "i"}, "off-label")


class PacketSearchesDegradeIndependentlyR5(unittest.TestCase):
    @FEW
    @given(st.fixed_dictionaries({name: BEHAVIOURS for name in sources._COMPOSITE_SEARCHES}),
           st.fixed_dictionaries({name: st.sampled_from([0, 0.005, 0.02]) for name in sources._COMPOSITE_SEARCHES}))
    def test_R5_each_search_keeps_its_own_outcome_and_unavailable_is_never_no_records(self, behaviours, delays):
        result = packet(behaviours, delays)
        searches = result["data"]["searches"]
        expected = {"records": "records", "empty": "no_records", "unavailable": "unavailable",
                    "not_configured": "denied", "timeout": "timeout", "defect": "unavailable"}
        self.assertEqual({name: entry["result"] for name, entry in searches.items()},
                         {name: expected[behaviour] for name, behaviour in behaviours.items()})
        # Provenance: in the packet's own order, from the searches that answered, whatever order they finished in.
        self.assertEqual([source["source"] for source in result.get("sources", [])],
                         [name for name in sources._COMPOSITE_SEARCHES if behaviours[name] == "records" for _ in range(2)])
        outcome = result["data"]["outcome"]
        failed = sorted(part["scope"] for part in outcome.get("failed", []))
        self.assertEqual(failed, sorted(name for name, b in behaviours.items() if b not in ("records", "empty")))
        if any(b == "records" for b in behaviours.values()):
            self.assertIn(outcome["state"], ("complete", "truncated"))
        elif all(b not in ("records", "empty") for b in behaviours.values()):
            self.assertEqual(outcome["reason"], "every_search_failed")
            self.assertIn("could be read", result["summary"])
        else:
            self.assertEqual((outcome["state"], outcome["reason"]), ("no_results", "no_match"))
        if "not_configured" in behaviours.values():
            self.assertEqual(result["data"]["notConfigured"], ["evimed-evidence"])
            self.assertTrue(any("设置 → 数据源" in action for action in result["next_actions"]))

    def test_R5_a_stalled_search_times_out_at_the_shared_deadline_and_the_rest_stand(self):
        release = threading.Event()
        deadlines = {}

        def stalled(_arguments):
            release.wait(5)
            return answered("trials", 1)

        def observing(name):
            def call(_arguments):
                deadlines[name] = sources._OPERATION_DEADLINE.get()
                return answered(name, 1)
            return call

        started = time.monotonic()
        with mock.patch.object(sources, "COMPOSITE_DEADLINE_SECONDS", 0.3), \
             mock.patch.object(sources, "labels", side_effect=observing("labels")), \
             mock.patch.object(sources, "guideline", side_effect=observing("guidelines")), \
             mock.patch.object(sources, "trials", side_effect=stalled), \
             mock.patch.object(sources, "literature", side_effect=observing("literature")):
            result = sources._composite({"drug": "d", "indication": "i"}, "off-label")
        release.set()
        self.assertLess(time.monotonic() - started, 2.0)
        self.assertEqual(result["data"]["searches"]["trials"]["result"], "timeout")
        self.assertEqual(result["data"]["trials"], [])
        self.assertEqual(len(result["data"]["literature"]), 1)
        self.assertEqual(len(set(deadlines.values())), 1, "the three searches share one deadline")
        self.assertIsNone(sources._OPERATION_DEADLINE.get(), "the deadline never leaks into the caller's context")

    def test_R5_never_more_than_the_worker_cap_at_once(self):
        live, peak, lock = [0], [0], threading.Lock()

        def counted(name):
            def call(_arguments):
                with lock:
                    live[0] += 1
                    peak[0] = max(peak[0], live[0])
                time.sleep(0.05)
                with lock:
                    live[0] -= 1
                return answered(name, 1)
            return call

        with mock.patch.object(sources, "COMPOSITE_MAX_WORKERS", 2), \
             mock.patch.object(sources, "labels", side_effect=counted("labels")), \
             mock.patch.object(sources, "guideline", side_effect=counted("guidelines")), \
             mock.patch.object(sources, "trials", side_effect=counted("trials")), \
             mock.patch.object(sources, "literature", side_effect=counted("literature")):
            result = sources._composite({"drug": "d", "indication": "i"}, "off-label")
        self.assertEqual(peak[0], 2)
        self.assertTrue(all(entry["result"] == "records" for entry in result["data"]["searches"].values()))

    def test_R5_a_request_after_the_shared_deadline_is_refused_before_anything_is_sent(self):
        def call():
            sources._OPERATION_DEADLINE.set(time.monotonic() - 1)
            return sources._open_remote("https://api.example.org/x", ("application/json",))

        with mock.patch.dict("os.environ", {"EVIMED_PUBLIC_SOURCE_GATEWAY_URL": ""}), \
             mock.patch.object(sources.fixtures, "fixtures_dir", return_value=None), \
             mock.patch.object(sources._OPENER, "open", side_effect=AssertionError("nothing is sent")):
            with self.assertRaises(source_outcome.SourceError) as raised:
                contextvars.copy_context().run(call)
        self.assertEqual((raised.exception.code, raised.exception.state, raised.exception.reason),
                         ("source_timeout", "timeout", "deadline_before_attempt"))

    def test_R5_the_private_index_is_asked_at_most_two_at_a_time_and_with_its_own_credential(self):
        live, peak, lock, profiles = [0], [0], threading.Lock(), set()

        def slow(url, **kwargs):
            profiles.add(kwargs.get("credential_profile"))
            with lock:
                live[0] += 1
                peak[0] = max(peak[0], live[0])
            time.sleep(0.05)
            with lock:
                live[0] -= 1
            return {"code": 200, "data": {"list": []}}

        with mock.patch.object(sources, "evimed_evidence_configured", return_value=True), \
             mock.patch.object(sources, "_get_json", side_effect=slow):
            threads = [threading.Thread(target=sources._evimed_post, args=("review/api/literature", {"query": "q"})) for _ in range(6)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(5)
        self.assertEqual(peak[0], sources.EVIMED_INDEX_MAX_CONCURRENT)
        self.assertEqual(profiles, {"evimed-evidence"})

    def test_R5_drug_selection_shares_one_deadline_and_keeps_each_candidates_search_results(self):
        seen = []

        def composite(arguments, mode):
            seen.append(sources._OPERATION_DEADLINE.get())
            return {"data": {"labels": [], "searches": {"labels": {"result": "unavailable"}}, "notConfigured": ["chictr"]},
                    "sources": [], "warnings": ["w"]}

        with mock.patch.object(sources, "_composite", side_effect=composite):
            result = sources.drug_selection({"candidateDrugs": ["a", "b"], "indication": "i"})
        self.assertEqual(len(set(seen)), 1)
        self.assertIsNotNone(seen[0])
        self.assertIsNone(sources._OPERATION_DEADLINE.get())
        self.assertEqual(result["data"]["items"], [])
        self.assertEqual([candidate["searches"] for candidate in result["data"]["candidates"]], [{"labels": "unavailable"}] * 2)
        self.assertEqual(result["data"]["notConfigured"], ["chictr"])


if __name__ == "__main__":
    unittest.main()
