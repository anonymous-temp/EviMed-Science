"""The drug-label index: built from exports, searched, read, preserved, quoted.

Built for real from small workbooks in both export layouts (label_fixtures),
then exercised through the module, the research server and `locate_quote`."""

import hashlib
import importlib.util
import json
import os
import pathlib
import shutil
import stat
import sqlite3
import sys
import tempfile
import unittest
from unittest import mock

from hypothesis import example, given, settings, strategies as st

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "test"))

import build_drug_label_index as builder  # noqa: E402
import drug_label_index as labels  # noqa: E402
import label_fixtures  # noqa: E402

ASPIRIN = "国药准字J20130078"


def load_server():
    spec = importlib.util.spec_from_file_location("evimed_research_mcp_labels", ROOT / "server.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BuiltIndex(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.directory = pathlib.Path(cls.temporary.name)
        cls.path, cls.report = label_fixtures.build_index(cls.directory)

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def label_row(self, approval):
        connection = sqlite3.connect(self.path)
        try:
            connection.row_factory = sqlite3.Row
            return dict(connection.execute("SELECT * FROM labels WHERE approval = ?", (approval,)).fetchone())
        finally:
            connection.close()

    def section_text(self, approval, section):
        connection = sqlite3.connect(self.path)
        try:
            row = connection.execute(
                "SELECT t.body, s.flags FROM sections s JOIN labels l ON l.id = s.label JOIN texts t ON t.id = s.text "
                "WHERE l.approval = ? AND s.section = ?", (approval, section),
            ).fetchone()
            return row
        finally:
            connection.close()


class AlternateVersionDifferencesD18(BuiltIndex):
    """D1-8: a label published in two versions says which sections the versions disagree on."""

    def test_D1_8_the_index_records_which_sections_of_the_other_version_differ(self):
        connection = sqlite3.connect(self.path)
        try:
            found = connection.execute("SELECT differences_json FROM alternate_differences WHERE approval = ?", (ASPIRIN,)).fetchone()
            none_for_single = connection.execute(
                "SELECT COUNT(*) FROM alternate_differences d JOIN labels l ON l.approval = d.approval WHERE l.alternates = 0"
            ).fetchone()[0]
        finally:
            connection.close()
        differences = json.loads(found[0])
        self.assertEqual(len(differences), 1)
        self.assertEqual(differences[0]["origin"], "yaozs")
        listed = set(differences[0]["differingSections"]) | set(differences[0]["missingFromAlternate"]) | set(differences[0]["onlyInAlternate"])
        self.assertTrue(listed, "the other copy is not the same text")
        self.assertEqual(none_for_single, 0, "a label with one version has no differences row")

    def test_D1_8_the_label_a_run_reads_carries_the_differences(self):
        result = labels.read({"labelId": labels.label_id(ASPIRIN)}, str(self.path))
        label = result["data"]["label"]
        self.assertEqual(label["alternateVersions"], 1)
        self.assertEqual(label["alternateVersionDifferences"][0]["origin"], "yaozs")
        self.assertTrue(any("disagrees with this one on" in warning for warning in result["warnings"]))

    def test_D1_8_an_index_built_before_the_differences_were_recorded_still_reads(self):
        old = self.directory / "old-index.sqlite"
        shutil.copyfile(self.path, old)
        connection = sqlite3.connect(old)
        try:
            connection.execute("DROP TABLE alternate_differences")
            connection.commit()
        finally:
            connection.close()
        result = labels.read({"labelId": labels.label_id(ASPIRIN)}, str(old))
        label = result["data"]["label"]
        self.assertEqual(label["alternateVersions"], 1)
        self.assertFalse(any("disagrees" in warning for warning in result["warnings"]))
        self.assertNotIn("alternateVersionDifferences", label)


class AlternateDifferencesProperty(unittest.TestCase):
    @settings(max_examples=200, deadline=None)
    @given(
        st.dictionaries(st.sampled_from(("indications", "contraindications", "dosage", "warnings", "precautions", "composition")), st.text(min_size=1, max_size=8), min_size=1),
        st.dictionaries(st.sampled_from(("indications", "contraindications", "dosage", "warnings", "precautions", "composition")), st.text(min_size=1, max_size=8), min_size=1),
    )
    @example({"contraindications": "heart failure", "dosage": "1 tab"}, {"contraindications": "none", "dosage": "1 tab"})
    def test_D1_8_every_section_on_which_two_versions_disagree_is_named_exactly_once(self, kept, other):
        scratch = sqlite3.connect(":memory:")
        scratch.execute("CREATE TABLE candidates(approval TEXT, completeness INT, origin_rank INT, total_chars INT, group_version TEXT, source_id TEXT, source_row INT, origin TEXT, record_json TEXT)")
        scratch.execute("INSERT INTO candidates(rowid, approval, completeness, origin_rank, total_chars, group_version, origin, record_json) VALUES (1, 'A', 6, 0, 10, 'kept', 'x', ?)", (json.dumps({"sections": kept}),))
        scratch.execute("INSERT INTO candidates(rowid, approval, completeness, origin_rank, total_chars, group_version, origin, record_json) VALUES (2, 'A', 3, 1, 5, 'alt', 'y', ?)", (json.dumps({"sections": other}),))
        result = builder._alternate_differences(scratch, "A", 1, "kept", kept)
        if kept == other:
            self.assertEqual(result[0]["differingSections"] + result[0]["missingFromAlternate"] + result[0]["onlyInAlternate"], [])
            return
        entry = result[0]
        named = entry["differingSections"] + entry["missingFromAlternate"] + entry["onlyInAlternate"]
        self.assertEqual(len(named), len(set(named)))
        expected = {name for name in {*kept, *other} if kept.get(name) != other.get(name)}
        self.assertEqual(set(named), expected)


class BuilderTests(BuiltIndex):
    def test_peak_memory_report_respects_operating_system_units(self):
        import resource
        for platform, peak in (("darwin", 64 * 1024 * 1024), ("linux", 64 * 1024)):
            with self.subTest(platform=platform), mock.patch.object(sys, "platform", platform), mock.patch.object(
                resource, "getrusage", return_value=mock.Mock(ru_maxrss=peak)
            ):
                _, report = label_fixtures.build_index(self.directory / ("peak-" + platform))
                self.assertEqual(report["peakMemoryMB"], 64.0)

    def test_rows_are_kept_or_counted_out_with_a_reason(self):
        rows = self.report["rows"]
        self.assertEqual(rows["read"], 10)
        self.assertEqual(rows["kept"], 7)
        self.assertEqual(rows["hiddenInSource"], 1, "a row hidden by the export's filter is still a label")
        self.assertEqual(rows["excludedReasons"], {
            "not a drug approval: 国食健注G9{8}": 1,
            "not a drug approval: (none)": 1,
            "no label text": 1,
        })
        self.assertEqual(self.report["labels"], 4)
        self.assertLess(self.report["peakMemoryMB"], 1024)

    def test_one_label_per_approval_the_fuller_copy_first_then_the_newer_export(self):
        aspirin = self.label_row(ASPIRIN)
        self.assertEqual(aspirin["origin"], "315jiage", "six core sections beat three")
        self.assertEqual(aspirin["alternates"], 1, "two identical 315jiage rows and one yaozs copy are two versions")
        aliases = json.loads(aspirin["aliases_json"])
        self.assertEqual(aliases["tradeNames"], ["拜阿司匹林"])
        self.assertEqual(aliases["manufacturers"], ["拜耳医药保健有限公司(进口)"])
        self.assertEqual(aspirin["generic_name"], "阿司匹林肠溶片", "the brand in brackets is not part of the name")
        self.assertEqual(aspirin["national_code"], "86900000000001", "a code stored as a number keeps its digits")
        warfarin = self.label_row("国药准字H31022123")
        self.assertEqual(warfarin["origin"], "yaozs", "the fuller copy wins even from the older export")
        self.assertEqual(self.label_row("H20140973")["generic_name"], "氯吡格雷片", "注册证号 wording is not part of the number")

    def test_cells_are_read_as_a_reader_sees_them(self):
        self.assertEqual(self.section_text(ASPIRIN, "adverse-reactions")[0], "胃肠道不适。\n可能增加出血风险。")
        self.assertEqual(self.section_text(ASPIRIN, "precautions")[0], "与其他抗凝药合用时应监测出血。", "rich-text runs join")
        self.assertEqual(self.section_text("国药准字H31020644", "dosage")[0], "每周1次。\n具体剂量遵医嘱。", "| is a line break")
        body, flags = self.section_text("国药准字H31020644", "precautions")
        self.assertEqual(len(body), 200)
        self.assertEqual(flags, "possibly-truncated")
        self.assertIsNone(self.section_text(ASPIRIN, "description"))

    def test_the_release_is_the_hash_of_the_content_and_the_file_is_read_only(self):
        again, report = label_fixtures.build_index(self.directory / "again")
        self.assertEqual(report["release"], self.report["release"])
        self.assertTrue(self.report["release"].startswith("drug-labels-"))
        self.assertEqual(stat.S_IMODE(os.stat(self.path).st_mode), 0o444)
        with self.assertRaises(FileExistsError):
            builder.build(self.directory / "exports", self.path, datasets=label_fixtures.DATASETS)
        metadata = dict(sqlite3.connect(again).execute("SELECT key, value FROM metadata"))
        self.assertEqual(metadata["schema"], labels.SCHEMA)
        self.assertEqual(json.loads(metadata["snapshots_json"])["315jiage"], "www.315jiage.cn, exported 2025-12-17")
        self.assertEqual(sorted(path.name for path in again.parent.iterdir() if path.name.startswith(".")), [], "no scratch left behind")

    def test_an_export_with_another_layout_is_refused_by_name(self):
        exports = self.directory / "changed"
        label_fixtures.write_exports(exports)
        headers = [name for name in label_fixtures.LABEL_COLUMNS if name != "禁忌"] + ["编号", "新列"]
        label_fixtures.write_workbook(exports / "labels(1).xlsx", headers, [])
        with self.assertRaisesRegex(builder.BuildError, "unexpected: 新列; missing: 禁忌"):
            builder.build(exports, self.directory / "changed.sqlite", datasets=label_fixtures.DATASETS)
        self.assertFalse((self.directory / "changed.sqlite").exists())

    def test_the_bounds_hold(self):
        with mock.patch.object(builder, "MAX_ROWS", 3):
            with self.assertRaisesRegex(builder.BuildError, "more rows"):
                builder.build(self.directory / "exports", self.directory / "bounded.sqlite", datasets=label_fixtures.DATASETS)
        with mock.patch.object(builder, "MAX_CELL_CHARS", 50):
            with self.assertRaisesRegex(builder.BuildError, "longer than 50"):
                builder.build(self.directory / "exports", self.directory / "bounded.sqlite", datasets=label_fixtures.DATASETS)
        self.assertFalse((self.directory / "bounded.sqlite").exists())

    def test_the_shipped_registry_maps_only_known_sections(self):
        for dataset in builder.DATASETS:
            for header, target in dataset["columns"].items():
                if target.startswith("section:"):
                    self.assertIn(target[len("section:"):], labels.SECTION_TITLES, header)
            self.assertFalse(set(dataset["columns"]) & set(dataset["ignored"]))


class IdentifierTests(unittest.TestCase):
    def test_approval_numbers_have_one_spelling(self):
        self.assertEqual(labels.canonical_approval(" 国药准字 h19990280 "), "国药准字H19990280")
        self.assertEqual(labels.canonical_approval("注册证号 H20140973"), "H20140973")
        self.assertEqual(labels.canonical_approval("国药准字ＨＪ２０２５０１０９"), "国药准字HJ20250109")
        for value in ("国食健注G20230831", "卫食健字(2001)第0424号", "-", "", None, "国药准字H1999028"):
            self.assertIsNone(labels.canonical_approval(value), value)

    def test_label_ids_parse_with_slugs_or_headings(self):
        self.assertEqual(labels.parse_label_id("label:国药准字H19990280#禁忌"), ("国药准字H19990280", "contraindications"))
        self.assertEqual(labels.parse_label_id("国药准字H19990280"), ("国药准字H19990280", None))
        self.assertEqual(labels.parse_label_id("label:H20140973#adverse-reactions"), ("H20140973", "adverse-reactions"))
        with self.assertRaises(labels.DrugLabelIndexError) as caught:
            labels.parse_label_id("label:aspirin")
        self.assertEqual(caught.exception.code, "drug_label_id_invalid")
        with self.assertRaises(labels.DrugLabelIndexError) as caught:
            labels.parse_label_id("label:国药准字H19990280#warnings")
        self.assertEqual(caught.exception.code, "drug_label_section_unknown")

    def test_query_terms_split_scripts_and_chinese_runs(self):
        self.assertEqual(labels.fts_query("维C银翘片"), '"维" AND "c" AND "银翘" AND "翘片"')
        self.assertEqual(labels.fts_query("amoxi", "丹参"), '"amoxi"* AND "丹参"')
        self.assertIsNone(labels.fts_query("  ", "!!"))


class ReaderTests(BuiltIndex):
    def search(self, **arguments):
        return labels.search(arguments, str(self.path))

    def test_search_by_name_brand_number_pinyin_and_holder(self):
        self.assertEqual(self.search(drug="阿司匹林肠溶片")["data"]["items"][0]["labelId"], "label:" + ASPIRIN)
        self.assertEqual([item["approvalNumber"] for item in self.search(drug="拜阿司匹林")["data"]["items"]], [ASPIRIN], "a second brand finds the label")
        self.assertEqual([item["approvalNumber"] for item in self.search(drug="国药准字 J20130078")["data"]["items"]], [ASPIRIN])
        self.assertEqual([item["approvalNumber"] for item in self.search(drug="H20140973")["data"]["items"]], ["H20140973"])
        self.assertEqual([item["approvalNumber"] for item in self.search(drug="amosipilin")["data"]["items"]], [ASPIRIN])
        narrowed = self.search(drug="华法林", manufacturer="上药信谊")["data"]["items"]
        self.assertEqual([item["approvalNumber"] for item in narrowed], ["国药准字H31022123"], "an alias holder narrows too")

    def test_a_search_item_says_what_can_be_read(self):
        result = self.search(drug="阿司匹林")
        item = result["data"]["items"][0]
        self.assertEqual(item["id"], item["labelId"])
        self.assertIn("contraindications", item["sections"])
        self.assertEqual(item["snapshot"], "www.315jiage.cn, exported 2025-12-17")
        self.assertEqual(item["otherNames"]["tradeNames"], ["拜阿司匹林"])
        self.assertEqual(result["status"], "warning")
        self.assertIn("snapshot of public label databases", result["warnings"][0])
        self.assertEqual(result["sources"][0]["id"], "label:" + ASPIRIN)

    def test_a_product_that_narrows_to_nothing_widens_and_says_so(self):
        result = self.search(drug="阿司匹林", product="不存在的商品名")
        self.assertEqual(len(result["data"]["items"]), 1)
        self.assertIn("for the drug alone", result["warnings"][0])
        self.assertEqual(self.search(drug="不存在的药")["data"]["items"], [])

    def test_a_read_returns_every_section_at_full_length(self):
        result = labels.read({"labelId": "label:国药准字H31020644", "sections": ["注意事项"]}, str(self.path))
        label = result["data"]["label"]
        self.assertEqual(label["requestedSections"], ["precautions"])
        by_section = {entry["section"]: entry for entry in label["sections"]}
        self.assertEqual(list(by_section), ["indications", "dosage", "contraindications", "precautions"], "label order")
        self.assertEqual(by_section["precautions"]["sectionId"], "label:国药准字H31020644#precautions")
        self.assertTrue(by_section["precautions"]["possiblyTruncated"])
        self.assertEqual(by_section["dosage"]["text"], "每周1次。\n具体剂量遵医嘱。")
        self.assertEqual(label["indexRelease"], self.report["release"])

    def test_reads_that_cannot_be_answered_say_why(self):
        for arguments, code in (
            ({"labelId": "label:国药准字H99999999"}, "drug_label_not_found"),
            ({"labelId": "aspirin"}, "drug_label_id_invalid"),
            ({"labelId": "label:" + ASPIRIN, "sections": ["boxed-warning"]}, "drug_label_section_unknown"),
        ):
            with self.assertRaises(labels.DrugLabelIndexError) as caught:
                labels.read(arguments, str(self.path))
            self.assertEqual(caught.exception.code, code)

    def test_the_file_is_found_or_refused_never_guessed(self):
        with mock.patch.dict(os.environ, {labels.DATABASE_ENV: ""}):
            self.assertIsNone(labels.database_path())
        with mock.patch.dict(os.environ, {labels.DATABASE_ENV: str(self.directory / "absent.sqlite")}):
            self.assertIsNone(labels.database_path(), "not shipped yet is not an error")
        link = self.directory / "link.sqlite"
        if not link.exists():
            link.symlink_to(self.path)
        for value in ("relative.sqlite", str(link)):
            with mock.patch.dict(os.environ, {labels.DATABASE_ENV: value}):
                with self.assertRaises(labels.DrugLabelIndexError):
                    labels.database_path()
        other = self.directory / "other.sqlite"
        if not other.exists():
            connection = sqlite3.connect(other)
            connection.executescript("CREATE TABLE metadata(key TEXT, value TEXT); INSERT INTO metadata VALUES ('schema', 'something-else');")
            connection.close()
        with self.assertRaises(labels.DrugLabelIndexError) as caught:
            labels.search({"drug": "阿司匹林"}, str(other))
        self.assertEqual(caught.exception.code, "drug_label_index_invalid")
        with mock.patch.dict(os.environ, {labels.DATABASE_ENV: str(self.path)}):
            self.assertEqual(labels.status(), {"configured": True, "release": self.report["release"], "labels": 4,
                                               "builtAt": labels.status()["builtAt"]})


class ServerTests(BuiltIndex):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.server = load_server()

    def setUp(self):
        self.workspace_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.workspace_directory.cleanup)
        self.workspace = pathlib.Path(self.workspace_directory.name).resolve()
        environment = mock.patch.dict(os.environ, {
            labels.DATABASE_ENV: str(self.path),
            "OPEN_SCIENCE_WORKSPACE_DIR": str(self.workspace),
            "EVIMED_DRUG_LABEL_SEARCH_URL": "",
            "EVIMED_PUBLIC_CONNECTORS_ENABLED": "true",
        })
        environment.start()
        self.addCleanup(environment.stop)

    def read(self, **arguments):
        return self.server.call_tool("drug_label_search", arguments)

    def test_a_read_preserves_the_whole_label_and_shows_what_was_asked(self):
        result = self.read(labelId="label:" + ASPIRIN, sections=["contraindications"])
        self.assertEqual(result["status"], "warning", result.get("error"))
        label = result["data"]["label"]
        root = labels.capture_root(ASPIRIN)
        by_section = {entry["section"]: entry for entry in label["sections"]}
        self.assertEqual(by_section["contraindications"]["text"], "对阿司匹林过敏者禁用。活动性消化性溃疡者禁用。")
        self.assertNotIn("text", by_section["dosage"], "a section not asked for is listed, not shown")
        hashes = result["data"]["artifactSha256s"]
        for entry in label["sections"]:
            path = self.workspace / entry["artifactPath"]
            self.assertTrue(entry["artifactPath"].startswith(root + "/"))
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), hashes[entry["artifactPath"]])
        self.assertEqual(sorted(hashes), result["artifacts"])
        names = sorted(pathlib.PurePosixPath(path).name for path in result["artifacts"])
        self.assertEqual(names, sorted(["label.json", "source.json", *("%s.md" % entry["section"] for entry in label["sections"])]))
        sidecar = json.loads((self.workspace / label["labelFile"]).with_name("source.json").read_text(encoding="utf-8"))
        self.assertEqual(sidecar["sourceType"], "label")
        metadata = json.loads((self.workspace / label["labelFile"]).read_text(encoding="utf-8"))
        self.assertEqual(metadata["approvalNumber"], ASPIRIN)
        self.assertEqual(metadata["indexRelease"], self.report["release"])
        self.assertEqual(result["sources"][0]["sourceType"], "label")
        again = self.read(labelId="label:" + ASPIRIN)
        self.assertEqual(again["artifacts"], result["artifacts"], "one label text is one capture however it is read")
        self.assertIn("text", {entry["section"]: entry for entry in again["data"]["label"]["sections"]}["dosage"])

    def test_a_preserved_section_is_what_locate_quote_checks(self):
        self.read(labelId="label:" + ASPIRIN)
        found = self.server.call_tool("locate_quote", {"sourceId": "label:%s#contraindications" % ASPIRIN, "quote": "活动性消化性溃疡者禁用"})
        self.assertEqual(found["status"], "success", found)
        self.assertTrue(found["data"]["found"])
        self.assertEqual(found["data"]["matches"][0]["match"], "exact")
        anywhere = self.server.call_tool("locate_quote", {"sourceId": "label:" + ASPIRIN, "quote": "可能增加出血风险"})
        self.assertTrue(anywhere["data"]["found"], "a bare label id searches every preserved section")
        self.assertTrue(anywhere["data"]["matches"][0]["artifactPath"].endswith("/adverse-reactions.md"))
        heading = self.server.call_tool("locate_quote", {"sourceId": "label:%s#禁忌" % ASPIRIN, "quote": "对阿司匹林过敏者禁用"})
        self.assertTrue(heading["data"]["found"])

    def test_indexed_quotes_verify_words_but_never_label_currency(self):
        label = self.read(labelId="label:" + ASPIRIN)["data"]["label"]
        for entry in label["sections"]:
            for source in (entry["sectionId"], entry["artifactPath"]):
                with self.subTest(source=source):
                    result = self.server.call_tool("locate_quote", {"sourceId": source, "quote": entry["text"]})
                    self.assertTrue(result["data"]["found"])
                    self.assertEqual(result["data"]["currentLabelVerified"], False)
                    self.assertIn("snapshot", result["summary"])
        self.assertIs(label["currentLabelVerified"], False)
        # The same words outside the index carry no inferred label status.
        path = ".evimed-sources/other/passage.md"
        (self.workspace / path).parent.mkdir(parents=True)
        (self.workspace / path).write_text(label["sections"][0]["text"], encoding="utf-8")
        result = self.server.call_tool("locate_quote", {"sourceId": path, "quote": label["sections"][0]["text"]})
        self.assertTrue(result["data"]["found"])
        self.assertNotIn("currentLabelVerified", result["data"])

    def test_the_budget_lists_what_it_cannot_show(self):
        with mock.patch.object(self.server, "MAX_LABEL_TEXT_CHARS", 30):
            result = self.read(labelId="label:" + ASPIRIN)
        shown = [entry for entry in result["data"]["label"]["sections"] if "text" in entry]
        omitted = [entry for entry in result["data"]["label"]["sections"] if "omitted" in entry]
        self.assertTrue(shown and omitted)
        self.assertLessEqual(sum(len(entry["text"]) for entry in shown), 30)

    def test_a_section_the_label_lacks_is_named(self):
        result = self.read(labelId="label:国药准字H31020644", sections=["overdose", "dosage"])
        self.assertEqual(result["data"]["label"]["missingSections"], ["overdose"])

    def test_search_answers_from_the_index_for_china_and_elsewhere_from_the_connectors(self):
        result = self.read(drug="阿司匹林")
        self.assertEqual(result["data"]["items"][0]["sourceType"], "label")
        self.assertEqual(result["artifacts"] if "artifacts" in result else [], [], "a search preserves nothing")
        sentinel = {"status": "warning", "summary": "FDA labels.", "data": {"items": []}, "sources": [],
                    "warnings": ["fda"], "next_actions": ["verify"]}
        with mock.patch.object(self.server.public_sources, "labels", return_value=sentinel) as connectors, \
             mock.patch.object(labels, "search", wraps=labels.search) as index_search:
            self.read(drug="aspirin", jurisdiction="US")
            index_search.assert_not_called()
            self.assertEqual(connectors.call_args.args[0]["limit"], 3)
            nothing = self.read(drug="不存在的药", limit=10)
            self.assertEqual(connectors.call_count, 2)
            self.assertIn("has no Chinese label", nothing["warnings"][0])
            self.assertEqual(connectors.call_args.args[0]["limit"], 3, "the connectors keep their cap of three")

    def test_openfda_through_the_catalogue_never_reads_the_index(self):
        with mock.patch.object(labels, "search") as index_search, \
             mock.patch.object(self.server.public_sources, "_get_json", return_value={"results": []}), \
             mock.patch.object(self.server.public_sources, "_evimed_instruction_records",
                               side_effect=self.server.public_sources.PublicSourceError("evimed_evidence_unconfigured", "x", False)):
            self.server.public_sources.biomedical_search({"source": "openfda", "query": "aspirin"})
        index_search.assert_not_called()

    def test_refusals_name_the_fix(self):
        self.assertEqual(self.read()["error"]["code"], "invalid_input")
        self.assertEqual(self.read(labelId="aspirin")["error"]["code"], "drug_label_id_invalid")
        self.assertEqual(self.read(labelId="label:国药准字H99999999")["error"]["code"], "drug_label_not_found")
        with mock.patch.dict(os.environ, {labels.DATABASE_ENV: ""}):
            self.assertEqual(self.read(labelId="label:" + ASPIRIN)["error"]["code"], "drug_label_index_unconfigured")
        with mock.patch.dict(os.environ, {"OPEN_SCIENCE_WORKSPACE_DIR": ""}):
            self.assertEqual(self.read(labelId="label:" + ASPIRIN)["error"]["code"], "drug_label_preservation_failed")

    def test_a_remote_adapter_answer_is_preserved_here(self):
        # The container runtime has no index file: the adapter answers, and
        # this process writes the capture.
        server = self.server

        def adapter(name, arguments):
            body = server.public_sources.call(name, arguments)
            return server._normalize_tool_result(name, body, arguments, server._scope())

        with mock.patch.object(server, "_adapter_call", side_effect=adapter) as remote, \
             mock.patch.dict(os.environ, {labels.DATABASE_ENV: ""}):
            with mock.patch.dict(os.environ, {labels.DATABASE_ENV: str(self.path)}):
                result = self.read(labelId="label:%s#禁忌" % ASPIRIN)
        self.assertEqual(remote.call_args.args[1], {"labelId": "label:" + ASPIRIN, "sections": ["contraindications"]})
        self.assertTrue(all((self.workspace / path).is_file() for path in result["artifacts"]))

        def other_label(name, arguments):
            body = server.public_sources.call(name, {"labelId": "label:H20140973"})
            return server._normalize_tool_result(name, body, arguments, server._scope())

        with mock.patch.object(server, "_adapter_call", side_effect=other_label):
            refused = self.read(labelId="label:" + ASPIRIN)
        self.assertEqual(refused["error"]["code"], "adapter_contract_invalid")

    def test_health_reports_the_index(self):
        health = self.server.call_tool("health", {})
        self.assertEqual(health["data"]["drugLabelIndex"]["release"], self.report["release"])
        with mock.patch.dict(os.environ, {labels.DATABASE_ENV: ""}):
            self.assertEqual(self.server.call_tool("health", {})["data"]["drugLabelIndex"], {"configured": False})


class LabelSafetySectionsAndRenalBoundsTests(unittest.TestCase):
    """Counterexamples and positive controls for structured contraindications, cross-references and renal bounds."""

    XREF_APPROVAL = "国药准字H20990001"
    BULK_APPROVAL = "国药准字H20990002"
    PRECAUTION_RENAL_APPROVAL = "国药准字H20990003"
    MISSING_CI_APPROVAL = "国药准字H20990004"
    OPEN_RENAL_APPROVAL = "国药准字H20990005"
    CONTROL_APPROVAL = "国药准字H20990006"

    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory()
        cls.directory = pathlib.Path(cls.temporary.name)
        exports = cls.directory / "exports"
        exports.mkdir()
        bulk_adverse = ("常见轻度胃肠道不适与皮疹。" * 800)[:9000]
        rows = [
            {
                "产品名称": "甲磺酸例药胶囊",
                "批准文号": cls.XREF_APPROVAL,
                "生产厂家": "示例药业一厂",
                "功能主治/适应症": "用于示例适应证的成年患者。",
                "包装规格": "110mg*30粒",
                "用法用量": (
                    "成人推荐剂量150mg每日两次。"
                    "轻、中度肾功能不全患者无需调整剂量，对于中度肾功能不全者（肌酐清除率为30～50ml/min），应当每年至少进行一次肾功能评估。"
                    "尚无数据支持在重度肾功能受损患者（CrCL＜30mL/min）中用药；不推荐在这些人群中给予本品治疗（参见【禁忌】）。"
                ),
                "禁忌": "1. 活动性病理性出血；2. 重度肾功能损害（CrCL＜30mL/min）禁用；3. 机械人工心脏瓣膜。",
                "注意事项": "出血风险较高者应密切监测。",
            },
            {
                "产品名称": "乙啶例药片",
                "批准文号": cls.BULK_APPROVAL,
                "生产厂家": "示例药业二厂",
                "功能主治/适应症": "用于示例心血管适应证。",
                "包装规格": "20mg*7片",
                "用法用量": (
                    "成人推荐剂量20mg每日一次。\n"
                    "中度（肌酐清除率30-49mL/min）或重度肾功能损害（肌酐清除率15-29mL/min）患者，推荐下列剂量：\n"
                    "推荐剂量为15mg每日一次。不建议肌酐清除率＜15mL/min的患者使用本品。"
                ),
                "不良反应": bulk_adverse,
                "禁忌": "1. 对本品过敏者；2. 有临床明显活动性出血的患者；3. Child-Pugh B及C级肝硬化患者。",
                "注意事项": "肾功能监测见用法用量。",
            },
            {
                "产品名称": "丙沙例药片",
                "批准文号": cls.PRECAUTION_RENAL_APPROVAL,
                "生产厂家": "示例药业三厂",
                "功能主治/适应症": "用于骨科术后静脉血栓预防。",
                "包装规格": "2.5mg*14片",
                "用法用量": "口服，一次2.5mg，一日两次，或遵医嘱。",
                "禁忌": "对本品过敏者及凝血功能异常者禁用。",
                "注意事项": "重度肾损害（肌酐清除率15 - 29 mL/min）者慎用。不推荐肌酐清除率<15 mL/min者及血液透析患者使用。",
            },
            {
                "产品名称": "丁磺例药片",
                "批准文号": cls.MISSING_CI_APPROVAL,
                "生产厂家": "示例药业四厂",
                "功能主治/适应症": "用于示例适应证。",
                "用法用量": "每日一次，禁用人群详见【禁忌】。",
                "注意事项": "定期随访。",
            },
            {
                "产品名称": "戊吡例药片",
                "批准文号": cls.OPEN_RENAL_APPROVAL,
                "生产厂家": "示例药业五厂",
                "功能主治/适应症": "用于示例代谢适应证。",
                "用法用量": "血清肌酐≥1.5 mg/dL且合并高龄者减量至每日2.5mg。",
                "禁忌": "对本品活性成分过敏者禁用。",
            },
            {
                "产品名称": "己酸例药软膏",
                "批准文号": cls.CONTROL_APPROVAL,
                "生产厂家": "示例药业六厂",
                "功能主治/适应症": "用于局部皮肤轻度炎症。",
                "包装规格": "10g/支",
                "用法用量": "外用，涂于患处，每日两次。",
                "禁忌": "局部皮肤破溃或感染处禁用。",
                "注意事项": "避免接触眼部黏膜。",
            },
        ]
        detail_headers = [*label_fixtures.DETAIL_COLUMNS, "价格"]
        label_fixtures.write_workbook(exports / "detail.xlsx", detail_headers, rows, shared=True, modified="2025-12-17T15:44:47Z")
        label_fixtures.write_workbook(exports / "labels(1).xlsx", [*label_fixtures.LABEL_COLUMNS, "编号"], [])
        cls.path = cls.directory / "synthetic-labels.sqlite"
        builder.build(exports, cls.path, datasets=label_fixtures.DATASETS)
        cls.server = load_server()

    @classmethod
    def tearDownClass(cls):
        cls.temporary.cleanup()

    def setUp(self):
        self.workspace_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.workspace_directory.cleanup)
        self.workspace = pathlib.Path(self.workspace_directory.name).resolve()
        environment = mock.patch.dict(os.environ, {
            labels.DATABASE_ENV: str(self.path),
            "OPEN_SCIENCE_WORKSPACE_DIR": str(self.workspace),
            "EVIMED_DRUG_LABEL_SEARCH_URL": "",
            "EVIMED_PUBLIC_CONNECTORS_ENABLED": "true",
        })
        environment.start()
        self.addCleanup(environment.stop)

    def read(self, **arguments):
        return self.server.call_tool("drug_label_search", arguments)

    def test_partial_read_resolves_contraindications_cross_reference_and_renal_bounds(self):
        # Counterexample for R3 #13: partial read of indications/specification/dosage where dosage cites （参见【禁忌】）.
        result = self.read(
            labelId="label:" + self.XREF_APPROVAL,
            sections=["indications", "specification", "dosage"],
        )
        label = result["data"]["label"]
        by_section = {entry["section"]: entry for entry in label["sections"]}

        self.assertEqual(label["contraindications"]["status"], "present")
        self.assertEqual(label["contraindications"]["sectionId"], f"label:{self.XREF_APPROVAL}#contraindications")
        self.assertIn("机械人工心脏瓣膜", label["contraindications"]["text"])
        self.assertIn("text", by_section["contraindications"])
        self.assertEqual(by_section["contraindications"]["includedBecause"], "cross_referenced")
        self.assertEqual(by_section["contraindications"]["crossReferencedBy"], ["dosage"])
        self.assertEqual(
            [(item["fromSection"], item["targetSection"]) for item in label["resolvedCrossReferences"]],
            [("dosage", "contraindications")],
        )

        renal = label["renalDosing"]
        self.assertEqual(renal["status"], "present")
        self.assertEqual(renal["sectionsWithRenalGuidance"], ["dosage", "contraindications"])
        self.assertEqual(renal["lowestClearanceBound"]["operator"], "<")
        self.assertEqual(renal["lowestClearanceBound"]["value"], 30)
        self.assertEqual(renal["lowestClearanceBound"]["unit"], "mL/min")
        self.assertTrue(any(item["kind"] == "range" and item["min"] == 30 and item["max"] == 50 for item in renal["thresholds"]))
        for passage in renal["passages"]:
            located = self.server.call_tool("locate_quote", {"sourceId": passage["sectionId"], "quote": passage["text"]})
            self.assertTrue(located["data"]["found"], passage)
            self.assertEqual(located["data"]["matches"][0]["match"], "exact")

    def test_partial_read_surfaces_renal_stop_boundary_from_precautions_and_companion_contraindications(self):
        # Counterexample for R3 #14 + #13: dosage has zero renal limits while precautions carries CrCl 15-29 and <15 + dialysis.
        result = self.read(
            labelId="label:" + self.PRECAUTION_RENAL_APPROVAL,
            sections=["indications", "specification", "dosage"],
        )
        label = result["data"]["label"]
        by_section = {entry["section"]: entry for entry in label["sections"]}

        self.assertEqual(label["contraindications"]["status"], "present")
        self.assertIn("凝血功能异常者禁用", label["contraindications"]["text"])
        self.assertEqual(by_section["contraindications"]["includedBecause"], "safety_companion")
        self.assertIn("text", by_section["contraindications"])

        renal = label["renalDosing"]
        self.assertEqual(renal["status"], "present")
        self.assertEqual(renal["sectionsWithRenalGuidance"], ["precautions"])
        self.assertTrue(renal["dialysisMentioned"])
        self.assertEqual(renal["lowestClearanceBound"]["operator"], "<")
        self.assertEqual(renal["lowestClearanceBound"]["value"], 15)
        self.assertEqual(renal["lowestClearanceBound"]["section"], "precautions")
        self.assertTrue(any(item["kind"] == "range" and item["min"] == 15 and item["max"] == 29 for item in renal["thresholds"]))
        for passage in renal["passages"]:
            located = self.server.call_tool("locate_quote", {"sourceId": passage["sectionId"], "quote": passage["text"]})
            self.assertTrue(located["data"]["found"], passage)

    def test_safety_sections_are_not_starved_by_bulk_adverse_reactions_and_colon_doses_stay_attached(self):
        with mock.patch.object(self.server, "MAX_LABEL_TEXT_CHARS", 1200):
            result = self.read(labelId="label:" + self.BULK_APPROVAL)
        label = result["data"]["label"]
        by_section = {entry["section"]: entry for entry in label["sections"]}
        for critical in ("contraindications", "indications", "dosage", "precautions"):
            self.assertIn("text", by_section[critical], f"{critical} must fit before bulk adverse-reactions")
        self.assertIn("omitted", by_section["adverse-reactions"])

        renal = label["renalDosing"]
        self.assertEqual(renal["lowestClearanceBound"]["value"], 15)
        self.assertTrue(any("推荐剂量为15mg每日一次" in passage["text"] for passage in renal["passages"]))
        self.assertTrue(any(item["kind"] == "range" and item["min"] == 30 and item["max"] == 49 for item in renal["thresholds"]))
        self.assertTrue(any(item["kind"] == "range" and item["min"] == 15 and item["max"] == 29 for item in renal["thresholds"]))

    def test_missing_contraindications_and_open_ended_renal_threshold_are_flagged_explicitly(self):
        missing_ci = self.read(labelId="label:" + self.MISSING_CI_APPROVAL, sections=["dosage"])
        label = missing_ci["data"]["label"]
        self.assertEqual(label["contraindications"]["status"], "absent_from_index")
        self.assertEqual(label["unresolvedCrossReferences"][0]["targetSection"], "contraindications")
        self.assertTrue(any("absent from the indexed snapshot" in item for item in missing_ci["warnings"]))

        open_renal = self.read(labelId="label:" + self.OPEN_RENAL_APPROVAL, sections=["dosage"])
        renal = open_renal["data"]["label"]["renalDosing"]
        self.assertEqual(renal["status"], "present")
        self.assertIsNone(renal["lowestClearanceBound"])
        self.assertTrue(any(item["measure"] == "SCr" and item["operator"] == ">=" and item["value"] == 1.5 for item in renal["thresholds"]))
        self.assertIn("without an explicit lower clearance boundary", renal["boundaryNote"])

    def test_positive_control_non_renal_label_has_no_spurious_renal_or_cross_reference_fields(self):
        result = self.read(labelId="label:" + self.CONTROL_APPROVAL, sections=["indications", "dosage"])
        label = result["data"]["label"]
        self.assertEqual(label["contraindications"]["status"], "present")
        self.assertIn("局部皮肤破溃", label["contraindications"]["text"])
        self.assertEqual(label["renalDosing"]["status"], "not_found_in_label_sections")
        self.assertEqual(label["renalDosing"]["passages"], [])
        self.assertEqual(label["renalDosing"]["thresholds"], [])
        self.assertIsNone(label["renalDosing"]["lowestClearanceBound"])
        self.assertFalse(label["renalDosing"]["dialysisMentioned"])
        self.assertNotIn("boundaryNote", label["renalDosing"])
        self.assertNotIn("resolvedCrossReferences", label)
        self.assertNotIn("unresolvedCrossReferences", label)

        ci_only = self.read(labelId="label:" + self.CONTROL_APPROVAL, sections=["contraindications"])
        by_section = {entry["section"]: entry for entry in ci_only["data"]["label"]["sections"]}
        self.assertNotIn("text", by_section["dosage"], "reading contraindications alone still omits unrequested dosage")

    def test_continuation_stop_boundary_repeated_units_and_giant_contraindications_budget(self):
        # Continuation sentence carries only the unit-anchored cutoff without repeating the renal term.
        egfr_text = "肾小球滤过率30 mL/(min·1.73m²)～59 mL/(min·1.73m²)者减半。＜15 mL/(min·1.73m²)者禁用。"
        renal = labels.extract_renal_dosing(
            [{"section": "precautions", "title": "注意事项", "sectionId": "label:国药准字H20990098#precautions", "text": egfr_text}],
            {"precautions.md": ".evimed-sources/drug-labels/y/precautions.md"},
        )
        self.assertEqual(renal["passages"][0]["text"], egfr_text)
        self.assertTrue(any(item["kind"] == "range" and item["min"] == 30 and item["max"] == 59 and item["unit"] == "mL/min/1.73m2" for item in renal["thresholds"]))
        self.assertEqual(renal["lowestClearanceBound"]["operator"], "<")
        self.assertEqual(renal["lowestClearanceBound"]["value"], 15)
        self.assertEqual(renal["lowestClearanceBound"]["unit"], "mL/min/1.73m2")

        # Giant contraindications text stays in sections without being duplicated in the top-level field.
        giant = "禁用条款。" * (labels.MAX_CONTRAINDICATIONS_INLINE_CHARS // 4)
        synthetic = {
            "approvalNumber": "国药准字H20990097",
            "sections": [
                {"section": "dosage", "title": "用法用量", "sectionId": "label:国药准字H20990097#dosage", "chars": 6, "text": "每日一次。"},
                {"section": "contraindications", "title": "禁忌", "sectionId": "label:国药准字H20990097#contraindications", "chars": len(giant), "text": giant},
            ],
        }
        paths = {"dosage.md": "p/dosage.md", "contraindications.md": "p/contraindications.md", labels.LABEL_METADATA_NAME: "p/label.json"}
        shown, _warnings = labels.format_label_read(synthetic, paths, ["dosage"], 30_000)
        by_section = {entry["section"]: entry for entry in shown["sections"]}
        self.assertEqual(by_section["contraindications"]["text"], giant)
        self.assertEqual(shown["contraindications"]["status"], "present")
        self.assertTrue(shown["contraindications"]["inSection"])
        self.assertNotIn("text", shown["contraindications"])

    def test_half_open_ranges_chinese_units_and_non_renal_numbers_are_not_misclassified(self):
        # Half-open interval 15至<30 mL/min must stay a range (not a false <30 stop bound), and mL/分钟 normalizes to mL/min.
        half_open = "肌酐清除率≥15至<30 mL/分钟者减半；CrCl<15 mL/分钟者禁用。"
        renal = labels.extract_renal_dosing(
            [{"section": "dosage", "title": "用法用量", "sectionId": "label:国药准字H20990096#dosage", "text": half_open}],
            {"dosage.md": ".evimed-sources/drug-labels/z/dosage.md"},
        )
        ranges = [item for item in renal["thresholds"] if item["kind"] == "range"]
        self.assertEqual(len(ranges), 1)
        self.assertEqual((ranges[0]["min"], ranges[0]["max"], ranges[0]["unit"]), (15, 30, "mL/min"))
        self.assertTrue(ranges[0].get("maxExclusive"))
        self.assertEqual(renal["lowestClearanceBound"]["operator"], "<")
        self.assertEqual(renal["lowestClearanceBound"]["value"], 15)

        # Positive control against false positives: infusion rates (mL/min) and bilirubin (mg/dL) in a renal sentence are ignored.
        non_renal_nums = "肾功能不全者静脉滴注速度不超过5 mL/min，且血清胆红素>3.0 mg/dL禁用。"
        spurious = labels.extract_renal_dosing(
            [{"section": "precautions", "title": "注意事项", "sectionId": "label:国药准字H20990095#precautions", "text": non_renal_nums}],
            {"precautions.md": ".evimed-sources/drug-labels/w/precautions.md"},
        )
        self.assertEqual(spurious["status"], "present")
        self.assertEqual(spurious["thresholds"], [])
        self.assertIsNone(spurious["lowestClearanceBound"])
        self.assertNotIn("boundaryNote", spurious)

        # Cross-reference inside a safety-companion contraindications section also resolves on a partial dosage read.
        chained = {
            "approvalNumber": "国药准字H20990094",
            "sections": [
                {"section": "dosage", "title": "用法用量", "sectionId": "label:国药准字H20990094#dosage", "chars": 6, "text": "每日一次。"},
                {"section": "contraindications", "title": "禁忌", "sectionId": "label:国药准字H20990094#contraindications", "chars": 15, "text": "过敏者禁用，详见【注意事项】。"},
                {"section": "precautions", "title": "注意事项", "sectionId": "label:国药准字H20990094#precautions", "chars": 12, "text": "监测凝血与肾功能指标。"},
            ],
        }
        paths = {
            "dosage.md": "p/dosage.md",
            "contraindications.md": "p/contraindications.md",
            "precautions.md": "p/precautions.md",
            labels.LABEL_METADATA_NAME: "p/label.json",
        }
        shown, _warnings = labels.format_label_read(chained, paths, ["dosage"], 30_000)
        by_section = {entry["section"]: entry for entry in shown["sections"]}
        self.assertIn("text", by_section["contraindications"])
        self.assertIn("text", by_section["precautions"])
        self.assertEqual(by_section["precautions"]["includedBecause"], "cross_referenced")
        self.assertEqual(by_section["precautions"]["crossReferencedBy"], ["contraindications"])

    @settings(max_examples=100, deadline=None)
    @given(
        lo=st.integers(min_value=15, max_value=45),
        span=st.integers(min_value=5, max_value=30),
        stop=st.integers(min_value=5, max_value=30),
        target=st.sampled_from(("禁忌", "注意事项", "老年用药", "药物相互作用")),
    )
    def test_extracted_renal_passages_are_always_exact_substrings_and_cross_refs_resolve_cleanly(self, lo, span, stop, target):
        hi = lo + span
        dosage_text = f"成人常用量每次10mg。肌酐清除率{lo}-{hi} mL/min减半；CrCl<{stop} mL/min停用（参见【{target}】）。"
        refs = labels.section_cross_references("dosage", dosage_text)
        self.assertEqual(refs, [labels.section_slug(target)])
        sections = [{"section": "dosage", "title": "用法用量", "sectionId": "label:国药准字H20990099#dosage", "text": dosage_text}]
        renal = labels.extract_renal_dosing(sections, {"dosage.md": ".evimed-sources/drug-labels/x/dosage.md"})
        self.assertEqual(renal["status"], "present")
        self.assertTrue(renal["passages"])
        for passage in renal["passages"]:
            self.assertIn(passage["text"], dosage_text)
        self.assertEqual(renal["lowestClearanceBound"]["operator"], "<")
        self.assertEqual(renal["lowestClearanceBound"]["value"], stop)


if __name__ == "__main__":
    unittest.main()
