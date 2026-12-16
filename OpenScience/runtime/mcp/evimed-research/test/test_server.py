import contextlib
import importlib.util
import io
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest import mock


ROOT = pathlib.Path(__file__).resolve().parents[1]
SERVER_FILE = ROOT / "server.py"


def load_server():
    spec = importlib.util.spec_from_file_location("evimed_research_mcp", SERVER_FILE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ToolContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = load_server()

    def test_nullable_union_types_keep_each_branch_constraints(self):
        schema = {"type": ["string", "null"], "maxLength": 3}
        for value in [None, "yes"]:
            self.server._validate(value, schema, "value")
        for value in [17, True, [], {}, "long"]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                self.server._validate(value, schema, "value")
        self.server._validate(2.5, {"type": ["integer", "number"]}, "value")
        self.server._validate(None, {"type": "null"}, "value")
        with self.assertRaises(ValueError):
            self.server._validate("null", {"type": "null"}, "value")

    def test_topic_schema_accepts_only_bounded_research_context(self):
        schema = self.server.TOOLS["research_topic_selection"]["inputSchema"]
        request = {"action": "start", "researchDirection": "Dialysis adherence",
                   "availableData": "x" * 4000, "population": "x" * 1000,
                   "studySetting": "x" * 1000, "resourceConstraints": ["x" * 200] * 20}
        self.server._validate(request, schema, "request")
        self.server._validate({**request, "jobId": "topic-dialysis-followup-001"}, schema, "request")
        for invalid in ({"availableData": {}}, {"population": "x" * 1001},
                        {"resourceConstraints": "six months"}, {"resourceConstraints": ["x"] * 21},
                        {"resourceConstraints": ["x" * 201]}, {"command": "unsupported"}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.server._validate({**request, **invalid}, schema, "request")

    def assert_contract(self, result):
        allowed = {
            "status",
            "summary",
            "data",
            "sources",
            "warnings",
            "next_actions",
            "artifacts",
            "error",
        }
        self.assertLessEqual(set(result), allowed)
        self.assertIn(result["status"], {"success", "warning", "error"})
        self.assertIsInstance(result["summary"], str)
        if "error" in result:
            self.assertEqual(
                set(result["error"]) - {"stopReason"},
                {"code", "message", "retryable"},
            )

    def test_registry_exposes_manifest_tools_with_narrow_object_schemas(self):
        tools = self.server.list_tools()
        by_name = {tool["name"]: tool for tool in tools}
        expected = {
            "health",
            "data_source_catalog",
            "biomedical_source_search",
            "web_read",
            "open_access_full_text",
            "web_search",
            "locate_quote",
            "geo_visibility_probe",
            "term_normalize",
            "drug_term_normalize",
            "evidence_deduplicate",
            "literature_search",
            "evidence_answer",
            "guideline_search",
            "clinical_trial_search",
            "patent_search",
            "pharmacy_reference_search",
            "research_knowledge_search",
            "drug_label_search",
            "adr_case_query",
            "adr_signal_analysis",
            "offlabel_evidence_packet",
            "comprehensive_drug_evaluation",
            "drug_selection_evaluation",
            "meta_analysis",
            "research_calculate",
            "mendelian_randomization",
            "bibliometric_analysis",
            "research_topic_selection",
            # The seven first-party science connectors, mounted from
            # `science_connectors.py`. They were tested and reachable by
            # nothing before: the module ran as a standalone stdio bridge
            # that no deployment starts, so not one of them appeared in
            # `tools/list`, and therefore not one was callable.
            "search_papers",
            "search_biomedical_records",
            "search_materials",
            "get_fred_series",
            "get_space_weather_alerts",
            "get_weather",
            "get_usgs_water_data",
            "peer_review",
            "drug_safety_analysis",
            # The researcher's own knowledge base, through the server's index
            # (`kb_search.py`, 2026-09-20).
            "kb_search",
            # The same knowledge base as a tree -- the documents, the wiki compiled
            # from them, the knowledge graph -- through the server's browse
            # gateway (`kb_browse.py`, 2026-10-13).
            "kb_browse",
            # The feed of recent medical developments, 「前沿动态」, through the
            # server's gateway (`frontier_search.py`, 2026-09-22).
            "frontier_search",
            # A paper's reference list or its citing papers, from Europe PMC's
            # citation network (2026-09-23): landmark-trial tracing.
            "reference_list",
            # Linked identifiers, a trial's record kept as snapshots and a US label
            # by version (2026-10-04): each preserves what it read and names how
            # the retrieval ended.
            "identifier_resolve",
            "clinical_trial_snapshot",
            "dailymed_label",
            # The NCBI Gene Expression Omnibus workflow (2026-10-04, N17): a series
            # preserved and identity-checked, and the differential-expression
            # computation (`gene_expression_tools.py`). Not 「循证 GEO」.
            "gene_expression_series",
            "gene_expression_differential",
            # 「循证 GEO」's platform data and its social channel, through the
            # server's gateway (`geo_platform.py`, 2026-09-25).
            "geo_read",
            "geo_write",
            "social_posts_search",
            # 「虚拟临床研究」's study data, its deterministic engine behind a
            # submit/poll pair, and the two evidence tools it parameterizes
            # from (`vcr_platform.py`, 2026-09-28). `vcr_simulate` queues a
            # frozen scenario and answers with a job id: the model never
            # computes, and never writes a number it did not read back.
            "vcr_read",
            "vcr_write",
            "vcr_simulate",
            "trial_registry_record",
            "curve_digitize",
            "evidence_pool",
            # What a project's datasets mean, and the deterministic checks of
            # its files against that (`data_semantics.py`, 2026-10-04).
            "dataset_semantics",
            # Clinical scales and multi-step clinical formulas computed from their
            # published definitions (`clinical_scores.py`, 2026-11-02).
            "clinical_score",
        }
        self.assertEqual(set(by_name), expected)
        for tool in tools:
            schema = tool["inputSchema"]
            self.assertEqual(schema["type"], "object")
            self.assertFalse(schema["additionalProperties"])
            self.assertIn("properties", schema)
        # Ten index summaries; the label connectors behind it still return at
        # most three full labels (public_sources.drug_label_lookup).
        label_schema = by_name["drug_label_search"]["inputSchema"]
        self.assertEqual(label_schema["properties"]["limit"]["maximum"], 10)
        self.assertEqual(set(label_schema["properties"]) >= {"drug", "labelId", "sections", "manufacturer"}, True)
        self.assertEqual(label_schema.get("required", []), [])
        for name in {
            "meta_analysis",
            "mendelian_randomization",
            "bibliometric_analysis",
            "research_topic_selection",
            "peer_review",
            "drug_safety_analysis",
        }:
            wait_schema = by_name[name]["inputSchema"]["properties"]["waitSeconds"]
            wait_bounds = dict(wait_schema)
            description = wait_bounds.pop("description")
            self.assertEqual(wait_bounds, {"type": "integer", "minimum": 0, "maximum": 45})
            self.assertIn("action=status", description)
            self.assertIn("Omit on start", description)
            self.assertIn("actual jobId", by_name[name]["inputSchema"]["properties"]["jobId"]["description"])
        self.assertEqual(
            set(by_name["biomedical_source_search"]["inputSchema"]["properties"]["source"]["enum"]),
            set(self.server.public_sources.QUERYABLE_BIOMEDICAL_SOURCE_IDS),
        )
        self.assertTrue(
            set(self.server.public_sources.BIOMEDICAL_SOURCE_IDS).isdisjoint(
                self.server.public_sources.CONDITIONAL_BIOMEDICAL_SOURCE_IDS,
            )
        )

    def test_managed_status_wait_reuses_one_tool_call_until_terminal(self):
        statuses = iter(["running", "running", "succeeded"])

        def status_call(arguments):
            self.assertNotIn("waitSeconds", arguments)
            job_status = next(statuses)
            return {
                "status": "warning" if job_status == "running" else "success",
                "summary": job_status,
                "data": {"jobStatus": job_status},
            }

        with mock.patch.object(self.server.time, "monotonic", side_effect=[0, 0, 0.2, 0.4, 0.6]), mock.patch.object(
            self.server.time, "sleep"
        ) as sleep:
            result = self.server._managed_status_with_wait(
                status_call, {"action": "status", "jobId": "job", "waitSeconds": 1}
            )

        self.assertEqual(result["data"]["jobStatus"], "succeeded")
        self.assertEqual(sleep.call_count, 2)

    def test_catalog_is_searchable_and_never_turns_blocked_sources_into_evidence(self):
        active = self.server.call_tool("data_source_catalog", {"status": "connected_public", "limit": 124})
        blocked = self.server.call_tool("data_source_catalog", {"status": "blocked_license", "limit": 124})
        self.assert_contract(active)
        self.assert_contract(blocked)
        self.assertEqual(active["status"], "success")
        self.assertGreater(len(active["data"]["items"]), 20)
        self.assertTrue(all(item["connectionState"] == "connected_public" for item in active["data"]["items"]))
        self.assertTrue(all(item["status"] == "connected_public" for item in active["data"]["items"]))
        self.assertTrue(all(item["catalogStatus"] == "active_tool" for item in active["data"]["items"]))
        summary = active["data"]["integrationSummary"]
        registered = set(self.server.public_sources.BIOMEDICAL_SOURCE_IDS)
        self.assertEqual(summary["reviewedTotal"], 124)
        self.assertEqual(summary["connectedPublic"], len(registered))
        self.assertEqual(summary["skillGuidanceOnly"], 13)
        self.assertEqual(summary["viaEvimedIndex"], 8)
        self.assertEqual(summary["notConnected"], 124 - len(registered) - 13 - 8)
        self.assertEqual({item["connector"] for item in active["data"]["items"]}, registered)
        self.assertEqual(summary["productionConnectorRoute"], "controlled_connector_routes")
        self.assertEqual(
            summary["productionConnectorRoutes"],
            ["bundled_verified_dataset", "server_allowlisted_gateway"],
        )
        self.assertFalse(summary["runtimeArbitraryEgress"])
        self.assertTrue(all(item["status"] == "blocked_license" for item in blocked["data"]["items"]))
        self.assertTrue(all(item.get("blocker") for item in blocked["data"]["items"]))
        self.assertNotIn("sources", blocked)

    def test_the_catalog_says_who_supplies_a_key_as_it_is_now(self):
        # Until 2026-10-04 every credentialed source read "provide X_API_KEY and
        # pass a live probe" with the probe state `blocked_missing_operator_credential`:
        # a key was the operator's to supply. It is the deployment's, or the
        # researcher's own, saved under 设置 → 数据源 and asked for at the moment of use.
        ready = self.server.call_tool("data_source_catalog", {"status": "ready_credentials", "limit": 124})
        self.assert_contract(ready)
        rows = ready["data"]["items"]
        self.assertEqual({row["id"] for row in rows}, {
            "core", "semantic-scholar", "unpaywall", "umls", "omim-online-mendelian-inheritance-in-man",
            "addgene-plasmid-repository", "biogrid", "opengwas-ieu-gwas", "iuphar-bps-guide-to-pharmacology",
        })
        for row in rows:
            self.assertIn("设置 → 数据源", row["blocker"], row["id"])
            self.assertIn("研究者", row["blocker"], row["id"])
            self.assertEqual(row["validation"]["liveProbe"], "blocked_missing_credential", row["id"])
        everything = self.server.call_tool("data_source_catalog", {"limit": 124})
        self.assertNotIn("operator credential", json.dumps(everything["data"], ensure_ascii=False).lower().replace("_", " "))

    def test_an_empty_us_label_search_says_what_the_source_matches_and_where_labels_are(self):
        # 2026-09-27: a drug evaluation asked DailyMed for "FARXIGA dapagliflozin
        # tablets label" twice and was told only that nothing matched.
        for source in ("dailymed", "openfda"):
            with mock.patch.object(self.server.public_sources, "_get_json", return_value={"data": [], "results": []}):
                result = self.server.call_tool(
                    "biomedical_source_search", {"source": source, "query": "FARXIGA dapagliflozin tablets label"}
                )
            self.assertNotEqual(result["status"], "error", result)
            warnings = " ".join(result.get("warnings", []))
            self.assertIn("drug name", warnings, source)
            self.assertIn("drug_label_search", warnings, source)

    def test_biomedical_search_rejects_unregistered_source_before_network(self):
        result = self.server.call_tool(
            "biomedical_source_search", {"source": "unreviewed-web-scraper", "query": "observed"}
        )
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "invalid_input")

    def test_health_and_term_normalization_are_deterministic(self):
        scope = {
            "tenantId": "user-1",
            "userId": "user-1",
            "projectId": "project-1",
            "workspaceDir": "/workspace",
        }
        with mock.patch.dict(os.environ, {
            "OPEN_SCIENCE_TENANT_ID": scope["tenantId"],
            "OPEN_SCIENCE_USER_ID": scope["userId"],
            "OPEN_SCIENCE_PROJECT_ID": scope["projectId"],
            "OPEN_SCIENCE_WORKSPACE_DIR": scope["workspaceDir"],
        }):
            first = self.server.call_tool("health", {})
            second = self.server.call_tool("health", {})
            drug_arguments = {"term": "  acetaminophen  "}
            event_arguments = {"term": "心肌梗死", "domain": "adverse_event"}
            with mock.patch.object(self.server.public_sources, "rxnorm_resolve", return_value=None):
                drug = self.server.call_tool("drug_term_normalize", drug_arguments)
            event = self.server.call_tool("term_normalize", event_arguments)
        self.assert_contract(first)
        self.assertEqual(first, second)
        self.assertEqual(first["data"]["service"], "evimed-research")
        self.assertEqual(first["data"]["dataSourceCatalog"]["reviewedTotal"], 124)
        self.assertIn("pubmed", first["data"]["dataSourceCatalog"]["activeConnectorIds"])
        self.assertNotIn("retrievedAt", first["data"])
        self.assertEqual(first["data"]["provenance"], {
            "tool": "health",
            "arguments": {},
            "scope": scope,
        })
        self.assertEqual(drug["data"]["preferred"], "paracetamol")
        self.assertIn("acetaminophen", drug["data"]["synonyms"])
        self.assertEqual(drug["data"]["provenance"], {
            "tool": "drug_term_normalize",
            "arguments": drug_arguments,
            "scope": scope,
        })
        self.assertEqual(event["data"]["preferred"], "myocardial infarction")
        self.assertEqual(event["data"]["provenance"], {
            "tool": "term_normalize",
            "arguments": event_arguments,
            "scope": scope,
        })

    def test_term_normalize_stays_offline_unless_annotation_is_asked_for(self):
        with mock.patch.object(self.server.public_sources, "pubtator3_annotate") as annotate:
            plain = self.server.call_tool("term_normalize", {"term": "心肌梗死", "domain": "adverse_event"})
        annotate.assert_not_called()
        self.assertNotIn("annotations", plain["data"])

        annotations = [{"conceptId": "@DISEASE_Myocardial_Infarction", "biotype": "disease"}]
        with mock.patch.object(self.server.public_sources, "pubtator3_annotate", return_value=annotations):
            annotated = self.server.call_tool(
                "term_normalize", {"term": "心肌梗死", "domain": "adverse_event", "annotate": True}
            )
        self.assert_contract(annotated)
        self.assertEqual(annotated["status"], "success")
        self.assertEqual(annotated["data"]["preferred"], "myocardial infarction")
        self.assertEqual(annotated["data"]["annotations"], annotations)

    def test_an_annotation_outage_leaves_the_normalization_standing(self):
        # Principle 19: the deterministic half succeeded, so it is delivered.
        # Swallowing the failure silently would be the other defect — the run
        # would be left with no identifier and no reason.
        unavailable = self.server.public_sources.PublicSourceError("public_source_unavailable", "offline", True)
        with mock.patch.object(self.server.public_sources, "pubtator3_annotate", side_effect=unavailable):
            result = self.server.call_tool("term_normalize", {"term": "心肌梗死", "annotate": True})
        self.assert_contract(result)
        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["preferred"], "myocardial infarction")
        self.assertTrue(any("PubTator3" in text for text in result["warnings"]))

    def test_a_relation_query_is_refused_rather_than_answered_by_keyword_search(self):
        with mock.patch.object(self.server.public_sources, "enabled", return_value=False):
            with mock.patch.object(self.server, "_adapter_call") as adapter:
                refused = self.server.call_tool("literature_search", {
                    "query": "metformin", "relation": {"subject": "@CHEMICAL_Metformin"},
                })
        adapter.assert_not_called()
        self.assertEqual(refused["status"], "error")
        self.assertEqual(refused["error"]["code"], "public_source_unsupported")

    def test_a_relation_query_bypasses_a_configured_private_adapter(self):
        # The adapter is the normal route for literature_search and takes
        # precedence over the public connector. A relation is addressed by
        # concept identifiers no private adapter knows, so this one call has to
        # leave that route rather than be answered by a search that dropped it.
        with mock.patch.dict(os.environ, {"EVIMED_LITERATURE_SEARCH_URL": "https://adapter.invalid/search"}):
            with mock.patch.object(self.server, "_public_adapter_call", return_value={"status": "success"}) as public, \
                 mock.patch.object(self.server, "_adapter_call") as adapter:
                self.server.call_tool("literature_search", {
                    "query": "metformin", "relation": {"subject": "@CHEMICAL_Metformin"},
                })
        adapter.assert_not_called()
        self.assertEqual(public.call_args.args[0], "literature_search")

    def test_drug_term_normalize_prefers_the_rxnorm_vocabulary(self):
        resolution = {"rxcui": "1191", "preferred": "Aspirin", "synonyms": ["Aspirin", "Acetylsalicylic Acid"]}
        with mock.patch.object(self.server.public_sources, "rxnorm_resolve", return_value=resolution), \
             mock.patch.object(self.server.public_sources, "rxnorm_atc", return_value=[]):
            result = self.server.call_tool("drug_term_normalize", {"term": "aspirin"})
        self.assert_contract(result)
        self.assertEqual(result["status"], "success")
        self.assertIn("RxNorm", result["summary"])
        self.assertEqual(result["data"]["preferred"], "Aspirin")
        self.assertEqual(result["data"]["synonyms"], ["Aspirin", "Acetylsalicylic Acid"])
        self.assertEqual(result["data"]["rxcui"], "1191")
        self.assertEqual(result["data"]["vocabulary"], "rxnorm")
        self.assertEqual(result["data"]["domain"], "drug")

    def test_drug_term_normalize_falls_back_to_the_curated_table_without_rxnorm_match(self):
        with mock.patch.object(self.server.public_sources, "rxnorm_resolve", return_value=None):
            result = self.server.call_tool("drug_term_normalize", {"term": "acetaminophen"})
        self.assert_contract(result)
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["data"]["preferred"], "paracetamol")
        self.assertEqual(result["data"]["vocabulary"], "curated-local")
        self.assertNotIn("rxcui", result["data"])

    def test_drug_term_normalize_tolerates_rxnorm_outages(self):
        unavailable = self.server.public_sources.PublicSourceError("public_source_unavailable", "offline", True)
        with mock.patch.object(self.server.public_sources, "rxnorm_resolve", side_effect=unavailable):
            result = self.server.call_tool("drug_term_normalize", {"term": "acetaminophen"})
        self.assert_contract(result)
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["data"]["preferred"], "paracetamol")
        self.assertEqual(result["data"]["vocabulary"], "curated-local")

    def test_drug_term_normalize_passes_unknown_terms_through_with_a_warning(self):
        with mock.patch.object(self.server.public_sources, "rxnorm_resolve", return_value=None):
            result = self.server.call_tool("drug_term_normalize", {"term": "Unregistered Compound"})
        self.assert_contract(result)
        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["preferred"], "unregistered compound")
        self.assertEqual(result["data"]["vocabulary"], "unresolved")

    def test_deduplicate_uses_identifiers_then_normalized_titles(self):
        arguments = {
            "items": [
                {"id": "a", "title": "A Trial", "doi": "https://doi.org/10.1/ABC"},
                {"id": "b", "title": "Different", "doi": "doi:10.1/abc"},
                {"id": "c", "title": "  Same: evidence!  "},
                {"id": "d", "title": "same evidence"},
                {"id": "e", "title": "Unique"},
            ]
        }
        scope = {
            "tenantId": "user-1",
            "userId": "user-1",
            "projectId": "project-1",
            "workspaceDir": "/workspace",
        }
        with mock.patch.dict(os.environ, {
            "OPEN_SCIENCE_TENANT_ID": scope["tenantId"],
            "OPEN_SCIENCE_USER_ID": scope["userId"],
            "OPEN_SCIENCE_PROJECT_ID": scope["projectId"],
            "OPEN_SCIENCE_WORKSPACE_DIR": scope["workspaceDir"],
        }):
            result = self.server.call_tool("evidence_deduplicate", arguments)
        self.assert_contract(result)
        self.assertEqual([item["id"] for item in result["data"]["items"]], ["a", "c", "e"])
        self.assertEqual(result["data"]["duplicates"], [
            {"duplicateId": "b", "canonicalId": "a", "matchedBy": "doi"},
            {"duplicateId": "d", "canonicalId": "c", "matchedBy": "title"},
        ])
        self.assertEqual(result["data"]["provenance"], {
            "tool": "evidence_deduplicate",
            "arguments": arguments,
            "scope": scope,
        })

    def test_deduplicate_ignores_placeholder_identifiers(self):
        result = self.server.call_tool("evidence_deduplicate", {
            "items": [
                {"id": "a", "title": "ACC chest pain", "pmid": "N/A"},
                {"id": "b", "title": "Cochrane Suxiao", "pmid": "N/A"},
                {"id": "c", "title": "Regulatory notice", "doi": "unknown"},
                {"id": "d", "title": "ACC chest pain", "pmid": "none"},
            ],
        })

        self.assert_contract(result)
        self.assertEqual([item["id"] for item in result["data"]["items"]], ["a", "b", "c"])
        self.assertEqual(result["data"]["duplicates"], [
            {"duplicateId": "d", "canonicalId": "a", "matchedBy": "title"},
        ])

    def test_invalid_input_returns_actionable_tool_error(self):
        result = self.server.call_tool("term_normalize", {"term": "", "extra": True})
        self.assert_contract(result)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "invalid_input")
        self.assertFalse(result["error"]["retryable"])
        self.assertTrue(result["error"]["stopReason"])
        self.assertTrue(result["next_actions"])

    def test_legacy_business_adapters_are_declared_and_fail_honestly_when_unconfigured(self):
        cases = [
            (
                "comprehensive_drug_evaluation",
                {"drug": "dapagliflozin", "indication": "chronic kidney disease"},
                "EVIMED_COMPREHENSIVE_DRUG_EVALUATION_URL",
            ),
            (
                "drug_selection_evaluation",
                {"candidateDrugs": ["drug-a", "drug-b"], "indication": "hypertension"},
                "EVIMED_DRUG_SELECTION_EVALUATION_URL",
            ),
        ]
        for tool, arguments, env_name in cases:
            with self.subTest(tool=tool), mock.patch.dict(os.environ, {
                "EVIMED_PUBLIC_CONNECTORS_ENABLED": "false",
            }, clear=False):
                os.environ.pop(env_name, None)
                result = self.server.call_tool(tool, arguments)
                self.assert_contract(result)
                self.assertEqual(result["status"], "error")
                self.assertEqual(result["error"]["code"], "adapter_unconfigured")
                self.assertIn(env_name, result["summary"])
                self.assertNotIn("data", result)
                self.assertNotIn("sources", result)


class AdapterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = load_server()

    def setUp(self):
        self.old_env = os.environ.copy()
        self.server._ADAPTER_CIRCUITS.clear()
        self.token_dir = tempfile.TemporaryDirectory()
        self.token_file = pathlib.Path(self.token_dir.name) / "evimed-workload.token"
        self.token_file.write_text("test-only.signed.workload-token\n", encoding="utf-8")
        self.token_file.chmod(0o600)
        os.environ["EVIMED_WORKLOAD_TOKEN_FILE"] = str(self.token_file)
        os.environ.pop("EVIMED_WORKLOAD_TOKEN", None)

    def tearDown(self):
        os.environ.clear()
        os.environ.update(self.old_env)
        self.token_dir.cleanup()

    def call_with_response(self, body, arguments=None):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                self.rfile.read(length)
                payload = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            os.environ["EVIMED_LITERATURE_SEARCH_URL"] = (
                f"http://127.0.0.1:{httpd.server_port}/search"
            )
            return self.server.call_tool(
                "literature_search", arguments or {"query": "observed"}
            )
        finally:
            httpd.shutdown()
            thread.join()
            httpd.server_close()

    def test_nonretryable_adapter_error_preserves_bounded_safe_detail(self):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                self.rfile.read(length)
                payload = json.dumps({"detail": "jobId conflicts with an existing scoped job"}).encode()
                self.send_response(422)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            os.environ["EVIMED_RESEARCH_TOPIC_SELECTION_URL"] = (
                f"http://127.0.0.1:{httpd.server_port}/topic"
            )
            result = self.server.call_tool("research_topic_selection", {
                "action": "start", "researchDirection": "Dialysis adherence",
            })
        finally:
            httpd.shutdown()
            thread.join()
            httpd.server_close()

        self.assertEqual(result["error"]["code"], "adapter_http_error")
        self.assertIn("jobId conflicts with an existing scoped job", result["error"]["message"])

    def assert_contract_rejection(self, result):
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "adapter_contract_invalid")
        self.assertFalse(result["error"]["retryable"])
        self.assertTrue(result["error"]["stopReason"])
        self.assertTrue(result["next_actions"])
        self.assertNotIn("data", result)
        self.assertNotIn("sources", result)

    def test_adapter_timeout_covers_managed_status_wait_budget(self):
        with mock.patch.dict(os.environ, {"EVIMED_ADAPTER_TIMEOUT_SECONDS": "15"}):
            self.assertEqual(
                self.server._adapter_timeout_seconds(
                    {"action": "status", "jobId": "job", "waitSeconds": 45}
                ),
                50,
            )
            self.assertEqual(
                self.server._adapter_timeout_seconds(
                    {"action": "status", "jobId": "job", "waitSeconds": 5}
                ),
                15,
            )
            self.assertEqual(
                self.server._adapter_timeout_seconds({"action": "start"}),
                15,
            )

        with mock.patch.dict(os.environ, {"EVIMED_ADAPTER_TIMEOUT_SECONDS": "invalid"}):
            self.assertEqual(
                self.server._adapter_timeout_seconds(
                    {"action": "status", "jobId": "job", "waitSeconds": 45}
                ),
                50,
            )

    def test_adr_signal_analysis_gets_the_time_it_is_measured_to_take(self):
        # 2026-09-28: 10-15 s measured against the 15 s default; the production
        # tool probe timed out on its first call.
        with mock.patch.dict(os.environ, {"EVIMED_ADAPTER_TIMEOUT_SECONDS": "15"}):
            self.assertEqual(self.server._adapter_timeout_seconds({}, "adr_signal_analysis"), 45)
            self.assertEqual(self.server._adapter_timeout_seconds({}, "adr_case_query"), 15)
        with mock.patch.dict(os.environ, {"EVIMED_ADAPTER_TIMEOUT_SECONDS": "15", "EVIMED_ADAPTER_TIMEOUT_SECONDS_ADR_SIGNAL_ANALYSIS": "30"}):
            self.assertEqual(self.server._adapter_timeout_seconds({}, "adr_signal_analysis"), 30)

    def test_drug_safety_publishes_an_optional_bounded_indication(self):
        definition = next(
            tool for tool in self.server.TOOL_DEFINITIONS if tool["name"] == "drug_safety_analysis"
        )
        schema = definition["inputSchema"]
        self.assertEqual(schema["properties"]["indication"]["maxLength"], 200)
        self.assertNotIn("indication", schema.get("required", ()))
        result = self.server.call_tool(
            "drug_safety_analysis",
            {"action": "start", "drug": "darolutamide", "indication": "x" * 201},
        )
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "invalid_input")

    def test_managed_status_rejects_waits_that_compete_with_mcp_deadline(self):
        result = self.server.call_tool(
            "drug_safety_analysis",
            {"action": "status", "jobId": "safety-12345678", "waitSeconds": 60},
        )

        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "invalid_input")

    def test_unconfigured_adapter_fails_without_fabricated_evidence(self):
        os.environ.pop("EVIMED_LITERATURE_SEARCH_URL", None)
        os.environ["EVIMED_PUBLIC_CONNECTORS_ENABLED"] = "false"
        result = self.server.call_tool("literature_search", {"query": "osimertinib"})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "adapter_unconfigured")
        self.assertFalse(result["error"]["retryable"])
        self.assertNotIn("data", result)
        self.assertNotIn("sources", result)

    def test_public_pubmed_connector_is_real_traceable_and_needs_no_private_token(self):
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_GET(self):
                requests.append({"path": self.path, "authorization": self.headers.get("authorization")})
                if self.path.startswith("/esearch.fcgi"):
                    body = {"esearchresult": {"idlist": ["12345"]}}
                elif self.path.startswith("/esummary.fcgi"):
                    body = {
                        "result": {
                            "12345": {
                                "uid": "12345",
                                "title": "Observed rituximab evidence",
                                "fulljournalname": "Evidence Journal",
                                "pubdate": "2026",
                                "authors": [{"name": "Researcher A"}],
                                "articleids": [{"idtype": "doi", "value": "10.1/observed"}],
                            }
                        }
                    }
                else:
                    self.send_response(404)
                    self.end_headers()
                    return
                payload = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            os.environ.pop("EVIMED_LITERATURE_SEARCH_URL", None)
            os.environ.pop("EVIMED_WORKLOAD_TOKEN_FILE", None)
            os.environ["EVIMED_PUBLIC_CONNECTORS_ENABLED"] = "true"
            os.environ["EVIMED_PUBMED_BASE_URL"] = f"http://127.0.0.1:{httpd.server_port}"
            os.environ["OPEN_SCIENCE_USER_ID"] = "user-public"
            os.environ["OPEN_SCIENCE_PROJECT_ID"] = "project-public"
            os.environ["OPEN_SCIENCE_WORKSPACE_DIR"] = "/workspace/public"
            result = self.server.call_tool(
                "literature_search",
                {"query": "rituximab", "limit": 3, "databases": ["pubmed"]},
            )
        finally:
            httpd.shutdown()
            thread.join()
            httpd.server_close()

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["data"]["items"][0]["pmid"], "12345")
        self.assertEqual(result["sources"][0]["source"], "pubmed")
        self.assertTrue(any("bibliographic metadata only" in item for item in result["next_actions"]))
        self.assertTrue(any("abstract or full text" in item for item in result["next_actions"]))
        self.assertEqual(result["data"]["provenance"]["scope"]["userId"], "user-public")
        self.assertEqual(len(requests), 2)
        self.assertTrue(all(item["authorization"] is None for item in requests))

    def test_documented_evimed_endpoints_are_exposed_through_managed_public_tools(self):
        os.environ["EVIMED_PUBLIC_CONNECTORS_ENABLED"] = "true"
        for env_name in (
            "EVIMED_LITERATURE_SEARCH_URL", "EVIMED_GUIDELINE_SEARCH_URL",
            "EVIMED_CLINICAL_TRIAL_SEARCH_URL", "EVIMED_PATENT_SEARCH_URL",
        ):
            os.environ.pop(env_name, None)
        responses = {
            "review/api/literature": {"code": 200, "data": {"total": 1, "list": [{"id": "p1", "title": "Observed paper", "url": {"Pubmed": "https://pubmed.ncbi.nlm.nih.gov/1/"}}]}},
            "review/api/guide-block": {"code": 200, "data": {"total": 1, "guides": [{"guideId": "g1", "title": "Observed guideline", "blocks": ["Verified recommendation block"], "url": "https://www.evimed.com/guide/g1"}]}},
            "review/api/clinical-trial": {"code": 200, "data": {"total": 1, "list": [{"registrationNo": "NCT1", "title": "Observed trial", "url": "https://clinicaltrials.gov/study/NCT1"}]}},
            "review/api/patent": {"code": 200, "data": {"total": 1, "list": [{"id": "pt1", "title": "Observed patent", "patentNumber": "WO-1", "url": "https://example.invalid/patent/1"}]}},
        }
        calls = []

        def fake_get_json(url, **kwargs):
            if "eutils.ncbi.nlm.nih.gov" in url:
                # literature_search asks PubMed beside the index by default; here PubMed matches nothing.
                return {"esearchresult": {"count": "0", "idlist": []}}
            calls.append((url, kwargs))
            return next(value for suffix, value in responses.items() if url.endswith(suffix))

        with mock.patch.object(self.server.public_sources, "evimed_evidence_configured", return_value=True), \
             mock.patch.object(self.server.public_sources, "_get_json", side_effect=fake_get_json):
            literature = self.server.call_tool("literature_search", {"query": "observed", "limit": 2})
            guideline = self.server.call_tool("guideline_search", {"query": "observed", "mode": "blocks", "publisher": "NCCN"})
            trial = self.server.call_tool("clinical_trial_search", {"query": "observed", "registry": 1})
            patent = self.server.call_tool("patent_search", {"query": "observed"})

        self.assertEqual(literature["data"]["items"][0]["id"], "EVIMED-LITERATURE:p1")
        self.assertEqual(guideline["data"]["items"][0]["blocks"], ["Verified recommendation block"])
        self.assertEqual(trial["data"]["items"][0]["id"], "NCT1")
        self.assertEqual(patent["data"]["items"][0]["patentNumber"], "WO-1")
        self.assertTrue(all(kwargs["credential_profile"] == "evimed-evidence" for _, kwargs in calls))

    def test_public_connector_retryable_failure_participates_in_the_circuit_breaker(self):
        os.environ.pop("EVIMED_LITERATURE_SEARCH_URL", None)
        os.environ["EVIMED_PUBLIC_CONNECTORS_ENABLED"] = "true"
        os.environ["EVIMED_ADAPTER_CIRCUIT_FAILURES"] = "2"
        error = self.server.public_sources.PublicSourceError(
            "public_source_unavailable", "source down", True
        )
        with mock.patch.object(self.server.public_sources, "call", side_effect=error):
            first = self.server.call_tool("literature_search", {"query": "one"})
            second = self.server.call_tool("literature_search", {"query": "two"})
            third = self.server.call_tool("literature_search", {"query": "three"})
        self.assertEqual(first["error"]["code"], "public_source_unavailable")
        self.assertEqual(second["error"]["code"], "public_source_unavailable")
        self.assertEqual(third["error"]["code"], "adapter_circuit_open")

    def test_a_source_nobody_configured_is_told_plainly_and_never_retried_or_tripped(self):
        # 2026-10-04: a data source the deployment holds no credential for is
        # the researcher's to configure when they use it. The result says which
        # source, that the user can add it, that retrying cannot help, and that
        # the rest of the request goes on — instead of "Public source returned
        # HTTP 503", which the model read as an outage and retried.
        os.environ["EVIMED_PUBLIC_CONNECTORS_ENABLED"] = "true"
        os.environ["EVIMED_ADAPTER_CIRCUIT_FAILURES"] = "1"
        error = self.server.public_sources.SourceNotConfigured("umls", "UMLS")

        def public_call(_name, arguments):
            if arguments["source"] == "umls":
                raise error
            return {"summary": "No records.", "data": {"items": []}, "sources": []}

        with mock.patch.object(self.server.public_sources, "call", side_effect=public_call) as call:
            first = self.server.call_tool("biomedical_source_search", {"source": "umls", "query": "aspirin"})
            second = self.server.call_tool("biomedical_source_search", {"source": "umls", "query": "metformin"})
            other = self.server.call_tool("biomedical_source_search", {"source": "pubmed", "query": "aspirin"})
        self.assertEqual(set(first), {"status", "summary", "next_actions", "error"}, "the ToolResult contract's error shape")
        self.assertEqual(set(first["error"]), {"code", "message", "retryable", "stopReason"})
        self.assertEqual(first["status"], "error")
        self.assertEqual(first["error"]["code"], "public_source_umls_credential_missing")
        self.assertIs(first["error"]["retryable"], False)
        self.assertIn("UMLS is not configured", first["error"]["message"])
        self.assertIn("设置 → 数据源", first["error"]["message"])
        self.assertIn("retrying cannot change", first["error"]["stopReason"])
        actions = " ".join(first["next_actions"])
        self.assertIn("Do not retry UMLS", actions)
        self.assertIn("continue the request with the other sources", actions)
        self.assertIn("Tell the user that UMLS was left out", actions)
        self.assertIn("设置 → 数据源", actions)
        # Not an outage: the circuit stays closed, so the next ask reaches the
        # source (and is told the same), and an unrelated source is untouched.
        self.assertEqual(second["error"]["code"], "public_source_umls_credential_missing")
        self.assertEqual(other["status"], "warning")
        self.assertEqual(call.call_count, 3)

    def test_the_science_connectors_tell_an_unconfigured_source_the_same_way(self):
        error = self.server.public_sources.SourceNotConfigured("materials-project", "Materials Project")
        with mock.patch.object(self.server.science_connectors, "direct_query", side_effect=error):
            result = self.server.call_tool("search_materials", {"formula": "Fe2O3"})
        self.assertEqual(result["error"]["code"], "public_source_materials_project_credential_missing")
        self.assertIs(result["error"]["retryable"], False)
        self.assertIn("Do not retry Materials Project", " ".join(result["next_actions"]))

    def test_biomedical_source_circuits_isolate_unrelated_upstreams(self):
        os.environ["EVIMED_PUBLIC_CONNECTORS_ENABLED"] = "true"
        os.environ["EVIMED_ADAPTER_CIRCUIT_FAILURES"] = "1"
        unavailable = self.server.public_sources.PublicSourceError(
            "public_source_unavailable", "source down", True
        )

        def public_call(_name, arguments):
            if arguments["source"] == "pubchem":
                raise unavailable
            return {"summary": "No records.", "data": {"items": []}, "sources": []}

        with mock.patch.object(self.server.public_sources, "call", side_effect=public_call) as call:
            failed = self.server.call_tool(
                "biomedical_source_search", {"source": "pubchem", "query": "aspirin"}
            )
            paused = self.server.call_tool(
                "biomedical_source_search", {"source": "pubchem", "query": "metformin"}
            )
            unrelated = self.server.call_tool(
                "biomedical_source_search", {"source": "pubmed", "query": "aspirin"}
            )

        self.assertEqual(failed["error"]["code"], "public_source_unavailable")
        self.assertEqual(paused["error"]["code"], "adapter_circuit_open")
        self.assertEqual(unrelated["status"], "warning")
        self.assertEqual(call.call_count, 2)

    def test_public_adr_signal_uses_a_traceable_contingency_table_without_inventing_ebgm(self):
        public = self.server.public_sources

        # adr_signal asks for the four counts from a thread pool, so the order
        # the mock is called in is not fixed. Answer by the query asked, not
        # by call order (an order-based side_effect swapped b and c at random).
        def total(_base, search=None):
            has_drug = bool(search) and "patient.drug.medicinalproduct" in search
            has_event = bool(search) and "patient.reaction.reactionmeddrapt" in search
            if has_drug and has_event:
                return 10, "https://example.test/joint"
            if has_drug:
                return 100, "https://example.test/drug"
            if has_event:
                return 1000, "https://example.test/event"
            return 10000, "https://example.test/all"

        with mock.patch.object(public, "_openfda_total", side_effect=total):
            result = public.adr_signal({
                "drug": "observed-drug",
                "adverseEvent": "observed-event",
                "metrics": ["ror", "prr", "ic", "ebgm"],
            })

        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["cells"], {"a": 10, "b": 90, "c": 990, "d": 8910})
        self.assertAlmostEqual(result["data"]["metrics"]["ror"], 1.0)
        self.assertAlmostEqual(result["data"]["metrics"]["prr"], 1.0)
        self.assertNotIn("ebgm", result["data"]["metrics"])
        self.assertEqual(len(result["sources"]), 4)
        self.assertTrue(any("EBGM requires" in item for item in result["warnings"]))
        self.assertTrue(any("does not establish causality or incidence" in item for item in result["warnings"]))

    def test_public_specialist_packets_preserve_evidence_domains_and_never_fabricate_scores(self):
        public = self.server.public_sources

        def observed(source):
            return {
                "summary": "Observed source.",
                "data": {"items": [{"id": source}]},
                "sources": [{
                    "id": source,
                    "source": source,
                    "retrievedAt": "2026-07-17T00:00:00Z",
                }],
            }

        with (
            mock.patch.object(public, "labels", side_effect=lambda _args: observed("label")),
            mock.patch.object(public, "guideline", side_effect=lambda _args: observed("guideline")),
            mock.patch.object(public, "trials", side_effect=lambda _args: observed("trial")),
            mock.patch.object(public, "literature", side_effect=lambda _args: observed("literature")),
        ):
            offlabel = public.call("offlabel_evidence_packet", {
                "drug": "observed-drug",
                "proposedUse": "observed-use",
            })
            comprehensive = public.call("comprehensive_drug_evaluation", {
                "drug": "observed-drug",
                "indication": "observed-indication",
            })
            selection = public.call("drug_selection_evaluation", {
                "candidateDrugs": ["drug-a", "drug-b"],
                "indication": "observed-indication",
            })

        for packet, mode in (
            (offlabel, "off-label"),
            (comprehensive, "comprehensive-drug-evaluation"),
        ):
            self.assertEqual(packet["status"], "warning")
            self.assertEqual(packet["data"]["mode"], mode)
            for domain in ("labels", "guidelines", "trials", "literature"):
                self.assertEqual(len(packet["data"][domain]), 1)
            self.assertEqual(len(packet["sources"]), 4)
            self.assertTrue(any("not equivalent to a complete" in item for item in packet["warnings"]))

        self.assertEqual(selection["status"], "warning")
        self.assertEqual(len(selection["data"]["items"]), 2)
        self.assertTrue(all(item["scores"] is None for item in selection["data"]["items"]))
        self.assertTrue(any("not validated formulary scores" in item for item in selection["warnings"]))

    def test_frozen_research_knowledge_is_optional_and_proxied(self):
        name = "research_knowledge_search"
        env = "EVIMED_RESEARCH_KNOWLEDGE_SEARCH_URL"
        self.assertIn(name, self.server.OPTIONAL_TOOLS)
        with mock.patch.dict(os.environ, {"EVIMED_DISABLED_TOOLS": name}):
            enabled = {tool["name"] for tool in self.server.list_tools()}
            self.assertNotIn(name, enabled)
            self.assertIn("literature_search", enabled)
        description = next(tool["description"] for tool in self.server.list_tools() if tool["name"] == name)
        self.assertIn("without tool by default", description)
        self.assertIn("weak suggestion", description)
        schema = next(tool["inputSchema"] for tool in self.server.list_tools() if tool["name"] == name)
        self.assertEqual(schema["required"], ["query"])
        self.assertEqual(set(schema["properties"]), {"query", "tool", "kind", "since", "limit"})
        args = dict(query="bias", tool="meta-analysis", kind="pitfall", since=2023, limit=20)
        for invalid in ({}, dict(args, limit=0), dict(args, limit=21), dict(args, kind="finding"),
                        dict(args, since=True), dict(args, tool=42)):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.server._validate(invalid, schema, "arguments")
        os.environ.pop(env, None)
        missing = self.server.call_tool(name, args)
        self.assertEqual(missing["error"]["code"], "adapter_unconfigured")
        self.assertIn(env, missing["summary"])
        os.environ[env] = "http://adapter.internal/api/v1/evimed/research-knowledge-search"
        source = dict(id="PMC1", source="PMC archive", url="https://pmc.ncbi.nlm.nih.gov/articles/PMC1/",
                      retrievedAt="2026-12-13T00:00:00Z")
        with mock.patch.object(self.server.NO_REDIRECT_OPENER, "open") as send:
            response = send.return_value.__enter__.return_value
            response.headers.get_content_type.return_value = "application/json"
            response.read.return_value = json.dumps(dict(
                status="success", summary="Archive matches", sources=[source],
                data={"items": [{"family_count": 3}], "status": "ok"})).encode()
            result = self.server.call_tool(name, args)
            request = send.call_args.args[0]
            self.assertEqual(request.full_url, os.environ[env])
            self.assertEqual(request.get_method(), "POST")
            self.assertEqual(json.loads(request.data), args)
            self.assertEqual(result["data"]["items"], [{"family_count": 3}])
            self.assertEqual(result["sources"][0]["url"], source["url"])
            for state in ("empty", "unavailable"):
                response.read.return_value = json.dumps(dict(
                    status="warning", summary=state, warnings=[state], next_actions=["Continue."],
                    data={"status": state, "items": []})).encode()
                self.assertEqual(self.server.call_tool(name, args)["data"]["status"], state)

    def test_adapter_passes_scoped_context_and_preserves_sources(self):
        captured = {}

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                captured["body"] = json.loads(self.rfile.read(length))
                captured["headers"] = dict(self.headers)
                response = {
                    "data": {"items": [{"id": "PMID:1", "title": "Observed evidence"}]},
                    "sources": [
                        {
                            "id": "PMID:1",
                            "title": "Observed evidence",
                            "url": "https://pubmed.ncbi.nlm.nih.gov/1/",
                            "source": "pubmed",
                            "retrievedAt": "2026-07-16T00:00:00Z",
                        }
                    ],
                }
                payload = json.dumps(response).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            os.environ["EVIMED_LITERATURE_SEARCH_URL"] = (
                f"http://127.0.0.1:{httpd.server_port}/search"
            )
            os.environ["OPEN_SCIENCE_USER_ID"] = "user-1"
            os.environ["OPEN_SCIENCE_PROJECT_ID"] = "project-1"
            os.environ["OPEN_SCIENCE_WORKSPACE_DIR"] = "/workspace"
            result = self.server.call_tool(
                "literature_search", {"query": "observed", "limit": 5}
            )
        finally:
            httpd.shutdown()
            thread.join()
            httpd.server_close()

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["sources"][0]["source"], "pubmed")
        self.assertEqual(result["data"]["provenance"], {
            "tool": "literature_search",
            "arguments": {"query": "observed", "limit": 5},
            "scope": {
                "tenantId": "user-1",
                "userId": "user-1",
                "projectId": "project-1",
                "workspaceDir": "/workspace",
            },
        })
        self.assertEqual(captured["body"], {"query": "observed", "limit": 5})
        self.assertEqual(
            captured["headers"]["Authorization"],
            "Bearer test-only.signed.workload-token",
        )
        self.assertNotIn("X-Open-Science-User", captured["headers"])
        self.assertNotIn("X-Open-Science-Project", captured["headers"])
        self.assertNotIn("X-Open-Science-Workspace", captured["headers"])

    def test_adapter_requires_a_server_minted_workload_token(self):
        os.environ.pop("EVIMED_WORKLOAD_TOKEN_FILE")
        os.environ["EVIMED_WORKLOAD_TOKEN"] = "caller-controlled-token-must-be-ignored"
        os.environ["EVIMED_LITERATURE_SEARCH_URL"] = "https://evidence.internal/search"
        result = self.server.call_tool("literature_search", {"query": "observed"})
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "adapter_workload_token_unavailable")
        self.assertFalse(result["error"]["retryable"])

    def test_adapter_rereads_rotated_workload_token_without_process_restart(self):
        authorizations = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                self.rfile.read(length)
                authorizations.append(self.headers.get("authorization"))
                payload = json.dumps({
                    "data": {"items": [{"id": "PMID:1"}]},
                    "sources": [{
                        "id": "PMID:1",
                        "source": "pubmed",
                        "retrievedAt": "2026-07-16T00:00:00Z",
                    }],
                }).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            os.environ["EVIMED_LITERATURE_SEARCH_URL"] = (
                f"http://127.0.0.1:{httpd.server_port}/search"
            )
            first = self.server.call_tool("literature_search", {"query": "first"})
            self.token_file.write_text("rotated.signed.workload-token\n", encoding="utf-8")
            self.token_file.chmod(0o600)
            second = self.server.call_tool("literature_search", {"query": "second"})
        finally:
            httpd.shutdown()
            thread.join()
            httpd.server_close()

        self.assertEqual(first["status"], "success")
        self.assertEqual(second["status"], "success")
        self.assertEqual(authorizations, [
            "Bearer test-only.signed.workload-token",
            "Bearer rotated.signed.workload-token",
        ])

    def _serve_adapter(self, answers):
        """An adapter that answers each POST with the next of `answers` and records the
        Authorization it was given. Returns (authorizations, shutdown)."""
        authorizations = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                self.rfile.read(length)
                authorizations.append(self.headers.get("authorization"))
                payload = json.dumps(answers[min(len(authorizations) - 1, len(answers) - 1)]).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        os.environ["EVIMED_LITERATURE_SEARCH_URL"] = f"http://127.0.0.1:{httpd.server_port}/search"

        def shutdown():
            httpd.shutdown()
            thread.join()
            httpd.server_close()

        return authorizations, shutdown

    @staticmethod
    def _admission_refused():
        message = "The model gateway did not admit this job: the control plane refused the job's model credential (HTTP 401, evimed_workload_token_invalid)."
        return {
            "status": "error",
            "summary": message,
            "next_actions": ["Retry once."],
            "error": {"code": "specialist_model_gateway_unavailable", "message": message, "retryable": True, "stopReason": "Stop after one retry."},
        }

    @staticmethod
    def _evidence():
        return {
            "data": {"items": [{"id": "PMID:1"}]},
            "sources": [{"id": "PMID:1", "source": "pubmed", "retrievedAt": "2026-07-16T00:00:00Z"}],
        }

    def test_adapter_is_asked_again_when_the_token_was_replaced_while_the_job_was_admitted(self):
        # The platform rewrites the token file every half lifetime; the token this call
        # read and the adapter forwarded can be superseded before it is checked.
        authorizations, shutdown = self._serve_adapter([self._admission_refused(), self._evidence()])
        original = self.server._read_workload_token
        reads = []

        def reading():
            token = original()
            reads.append(token)
            # The wrapper's read, then the call's own read (the token that goes out): the
            # file is rewritten after the call read it, before the wrapper reads again.
            if len(reads) == 2:
                self.token_file.write_text("rotated.signed.workload-token\n", encoding="utf-8")
                self.token_file.chmod(0o600)
            return token

        self.server._read_workload_token = reading
        try:
            result = self.server.call_tool("literature_search", {"query": "observed"})
        finally:
            self.server._read_workload_token = original
            shutdown()
        self.assertEqual(result["status"], "success")
        self.assertEqual(authorizations, [
            "Bearer test-only.signed.workload-token",
            "Bearer rotated.signed.workload-token",
        ])

    def test_adapter_is_not_asked_again_when_the_file_still_holds_the_token_that_was_refused(self):
        refused = self._admission_refused()
        authorizations, shutdown = self._serve_adapter([refused, self._evidence()])
        try:
            result = self.server.call_tool("literature_search", {"query": "observed"})
        finally:
            shutdown()
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "specialist_model_gateway_unavailable")
        self.assertEqual(authorizations, ["Bearer test-only.signed.workload-token"])

    def test_adapter_is_asked_only_once_more_and_only_for_this_refusal(self):
        for label, answers, expected_calls in (
            ("another admission refusal", [{**self._admission_refused(), "error": {**self._admission_refused()["error"], "message": "The model gateway did not admit this job: HTTP 503."}}], 1),
            ("a second refusal", [self._admission_refused(), self._admission_refused(), self._evidence()], 2),
        ):
            with self.subTest(label=label):
                self.token_file.write_text("test-only.signed.workload-token\n", encoding="utf-8")
                self.token_file.chmod(0o600)
                authorizations, shutdown = self._serve_adapter(answers)
                original = self.server._read_workload_token
                state = {"reads": 0}

                def reading(original=original, state=state):
                    token = original()
                    state["reads"] += 1
                    if state["reads"] == 2:
                        self.token_file.write_text("rotated.signed.workload-token\n", encoding="utf-8")
                        self.token_file.chmod(0o600)
                    return token

                self.server._read_workload_token = reading
                try:
                    self.server.call_tool("literature_search", {"query": "observed"})
                finally:
                    self.server._read_workload_token = original
                    shutdown()
                self.assertEqual(len(authorizations), expected_calls)

    def test_workload_token_file_rejects_missing_symlink_and_oversize_files(self):
        outside = pathlib.Path(self.token_dir.name) / "outside.token"
        outside.write_text("outside.signed.token\n", encoding="utf-8")
        outside.chmod(0o600)
        cases = []

        self.token_file.unlink()
        cases.append(("missing", self.token_file))

        symlink_file = pathlib.Path(self.token_dir.name) / "symlink.token"
        symlink_file.symlink_to(outside)
        cases.append(("symlink", symlink_file))

        oversized_file = pathlib.Path(self.token_dir.name) / "oversized.token"
        oversized_file.write_bytes(b"x" * (8 * 1024 + 1))
        oversized_file.chmod(0o600)
        cases.append(("oversized", oversized_file))

        os.environ["EVIMED_LITERATURE_SEARCH_URL"] = "https://evidence.internal/search"
        for label, token_file in cases:
            with self.subTest(label=label):
                os.environ["EVIMED_WORKLOAD_TOKEN_FILE"] = str(token_file)
                result = self.server.call_tool(
                    "literature_search", {"query": "observed"}
                )
                self.assertEqual(result["status"], "error")
                self.assertEqual(
                    result["error"]["code"], "adapter_workload_token_unavailable"
                )
                self.assertFalse(result["error"]["retryable"])

    def test_empty_adapter_result_is_an_explicit_warning(self):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                self.rfile.read(length)
                payload = b'{"data":{"items":[]},"sources":[]}'
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        try:
            os.environ["EVIMED_GUIDELINE_SEARCH_URL"] = (
                f"http://127.0.0.1:{httpd.server_port}/search"
            )
            result = self.server.call_tool("guideline_search", {"query": "rare"})
        finally:
            httpd.shutdown()
            thread.join()
            httpd.server_close()

        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["items"], [])
        # the empty answer says what was searched and that the source did answer
        self.assertEqual(result["data"]["outcome"]["state"], "no_results")
        self.assertEqual(result["data"]["outcome"]["searched"], {"tool": "guideline_search", "asked": {"query": "rare"}})
        self.assertTrue(result["warnings"])
        self.assertTrue(result["next_actions"])

    def test_http_failure_reports_root_cause_retry_and_stop_condition(self):
        os.environ["EVIMED_ADR_CASE_QUERY_URL"] = "http://127.0.0.1:1/cases"
        result = self.server.call_tool(
            "adr_case_query", {"drug": "osimertinib", "limit": 20}
        )
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "adapter_unavailable")
        self.assertTrue(result["error"]["retryable"])
        self.assertTrue(result["error"]["stopReason"])
        self.assertTrue(result["next_actions"])
        self.assertNotIn("data", result)

    def test_repeated_retryable_failures_open_a_visible_adapter_circuit(self):
        os.environ["EVIMED_ADAPTER_CIRCUIT_FAILURES"] = "2"
        os.environ["EVIMED_ADAPTER_CIRCUIT_COOLDOWN_SECONDS"] = "60"
        os.environ["EVIMED_ADR_CASE_QUERY_URL"] = "http://127.0.0.1:1/cases"
        arguments = {"drug": "osimertinib", "limit": 20}

        first = self.server.call_tool("adr_case_query", arguments)
        second = self.server.call_tool("adr_case_query", arguments)
        third = self.server.call_tool("adr_case_query", arguments)
        health = self.server.call_tool("health", {})

        self.assertEqual(first["error"]["code"], "adapter_unavailable")
        self.assertEqual(second["error"]["code"], "adapter_unavailable")
        self.assertEqual(third["error"]["code"], "adapter_circuit_open")
        connector = next(
            item for item in health["data"]["adapters"]
            if item["tool"] == "adr_case_query"
        )
        self.assertEqual(connector["state"], "open")
        self.assertEqual(connector["failures"], 2)
        self.assertGreater(connector["retryAfterSeconds"], 0)

    def test_prewrapped_success_requires_strict_contract_and_traceable_sources(self):
        invalid = [
            {
                "status": "ok",
                "summary": "Evidence returned.",
                "data": {"items": [{"id": "PMID:1"}]},
                "sources": [{
                    "id": "PMID:1",
                    "source": "pubmed",
                    "retrievedAt": "2026-07-16T00:00:00Z",
                }],
            },
            {"status": "success", "summary": " ", "data": {"items": []}},
            {"status": "success", "summary": "Empty.", "data": {"items": []}, "extra": True},
            {
                "status": "success",
                "summary": "Evidence returned.",
                "data": {"items": [{"id": "PMID:1"}]},
                "sources": [],
            },
        ]
        for body in invalid:
            with self.subTest(body=body):
                self.assert_contract_rejection(self.call_with_response(body))

    def test_prewrapped_warning_requires_actions_warnings_and_provenance_for_evidence(self):
        source = {
            "id": "PMID:1",
            "source": "pubmed",
            "retrievedAt": "2026-07-16T00:00:00Z",
        }
        invalid = [
            {
                "status": "warning",
                "summary": "Partial evidence.",
                "data": {"items": []},
                "sources": [],
                "warnings": [],
                "next_actions": ["Broaden the query."],
            },
            {
                "status": "warning",
                "summary": "Partial evidence.",
                "data": {"items": []},
                "sources": [],
                "warnings": ["Coverage is incomplete."],
                "next_actions": [],
            },
            {
                "status": "warning",
                "summary": "Partial evidence.",
                "data": {"items": [{"id": "PMID:1"}]},
                "sources": [],
                "warnings": ["Coverage is incomplete."],
                "next_actions": ["Broaden the query."],
            },
            {
                "status": "warning",
                "summary": "Partial evidence.",
                "data": {"items": [{"id": "PMID:1"}]},
                "sources": [source],
                "warnings": [""],
                "next_actions": ["Broaden the query."],
            },
        ]
        for body in invalid:
            with self.subTest(body=body):
                self.assert_contract_rejection(self.call_with_response(body))

    def test_prewrapped_error_requires_exact_actionable_error_contract(self):
        invalid = [
            {
                "status": "error",
                "summary": "Upstream failed.",
                "next_actions": ["Check upstream."],
            },
            {
                "status": "error",
                "summary": "Upstream failed.",
                "next_actions": [],
                "error": {
                    "code": "upstream_failed",
                    "message": "Upstream failed.",
                    "retryable": True,
                    "stopReason": "Stop after one retry.",
                },
            },
            {
                "status": "error",
                "summary": "Upstream failed.",
                "next_actions": ["Check upstream."],
                "error": {
                    "code": "upstream_failed",
                    "message": "Upstream failed.",
                    "retryable": "yes",
                    "stopReason": "Stop after one retry.",
                },
            },
            {
                "status": "error",
                "summary": "Upstream failed.",
                "next_actions": ["Check upstream."],
                "error": {
                    "code": "upstream_failed",
                    "message": "Upstream failed.",
                    "retryable": True,
                    "stopReason": "",
                },
            },
        ]
        for body in invalid:
            with self.subTest(body=body):
                self.assert_contract_rejection(self.call_with_response(body))

    def test_sources_require_iso_timestamp_stable_locator_and_known_fields(self):
        invalid_sources = [
            {"id": "PMID:1", "source": "pubmed", "retrievedAt": "yesterday"},
            {"source": "pubmed", "retrievedAt": "2026-07-16T00:00:00Z"},
            {
                "url": "/relative",
                "source": "pubmed",
                "retrievedAt": "2026-07-16T00:00:00Z",
            },
            {
                "id": "PMID:1",
                "source": "pubmed",
                "retrievedAt": "2026-07-16T00:00:00Z",
                "unexpected": True,
            },
        ]
        for source in invalid_sources:
            with self.subTest(source=source):
                result = self.call_with_response({
                    "data": {"items": [{"id": "PMID:1"}]},
                    "sources": [source],
                })
                self.assert_contract_rejection(result)

    def test_valid_prewrapped_success_keeps_contract_and_adds_input_provenance(self):
        os.environ["OPEN_SCIENCE_USER_ID"] = "user-1"
        os.environ["OPEN_SCIENCE_PROJECT_ID"] = "project-1"
        os.environ["OPEN_SCIENCE_WORKSPACE_DIR"] = "/workspace"
        body = {
            "status": "success",
            "summary": "Evidence returned.",
            "data": {"items": [{"id": "PMID:1", "title": "Observed evidence"}]},
            "sources": [{
                "id": "PMID:1",
                "title": "Observed evidence",
                "url": "https://pubmed.ncbi.nlm.nih.gov/1/",
                "source": "pubmed",
                "retrievedAt": "2026-07-16T00:00:00Z",
            }],
        }
        result = self.call_with_response(body, {"query": "observed", "limit": 3})
        self.assertEqual(result["status"], "success")
        self.assertEqual(result["summary"], "Evidence returned.")
        self.assertEqual(result["data"]["provenance"], {
            "tool": "literature_search",
            "arguments": {"query": "observed", "limit": 3},
            "scope": {
                "tenantId": "user-1",
                "userId": "user-1",
                "projectId": "project-1",
                "workspaceDir": "/workspace",
            },
        })
        # Unchanged but for the evidence badge this server stamps on every
        # source: a PubMed record with no publication types is `other`.
        self.assertEqual(result["sources"], [{**source, "sourceType": "other"} for source in body["sources"]])

    def test_valid_prewrapped_warning_adds_input_provenance(self):
        os.environ["OPEN_SCIENCE_USER_ID"] = "user-1"
        os.environ["OPEN_SCIENCE_PROJECT_ID"] = "project-1"
        os.environ["OPEN_SCIENCE_WORKSPACE_DIR"] = "/workspace"
        body = {
            "status": "warning",
            "summary": "Evidence coverage is partial.",
            "data": {"items": [{"id": "PMID:1"}]},
            "sources": [{
                "id": "PMID:1",
                "source": "pubmed",
                "retrievedAt": "2026-07-16T00:00:00Z",
            }],
            "warnings": ["One configured source was unavailable."],
            "next_actions": ["Retry once after checking source readiness."],
        }
        result = self.call_with_response(body, {"query": "observed", "limit": 3})
        self.assertEqual(result["status"], "warning")
        self.assertEqual(result["data"]["provenance"], {
            "tool": "literature_search",
            "arguments": {"query": "observed", "limit": 3},
            "scope": {
                "tenantId": "user-1",
                "userId": "user-1",
                "projectId": "project-1",
                "workspaceDir": "/workspace",
            },
        })

    def test_adapter_refuses_redirects_without_contacting_the_second_hop(self):
        second_hop_requests = []

        class TargetHandler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_GET(self):
                second_hop_requests.append(self.path)
                self.send_response(200)
                self.end_headers()

            def do_POST(self):
                second_hop_requests.append(self.path)
                self.send_response(200)
                self.end_headers()

        target = ThreadingHTTPServer(("127.0.0.1", 0), TargetHandler)
        target_thread = threading.Thread(target=target.serve_forever, daemon=True)
        target_thread.start()

        class RedirectHandler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                return

            def do_POST(self):
                self.send_response(302)
                self.send_header(
                    "location", f"http://127.0.0.1:{target.server_port}/second-hop"
                )
                self.end_headers()

        redirect = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        redirect_thread = threading.Thread(target=redirect.serve_forever, daemon=True)
        redirect_thread.start()
        try:
            os.environ["EVIMED_LITERATURE_SEARCH_URL"] = (
                f"http://127.0.0.1:{redirect.server_port}/redirect"
            )
            result = self.server.call_tool(
                "literature_search", {"query": "observed"}
            )
        finally:
            redirect.shutdown()
            redirect_thread.join()
            redirect.server_close()
            target.shutdown()
            target_thread.join()
            target.server_close()

        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "adapter_redirect_forbidden")
        self.assertFalse(result["error"]["retryable"])
        # Named by path, not by count. Both servers bind port 0, and a request
        # for a bare "/" has been observed arriving here about one run in three:
        # the OS recycles an ephemeral port another test has just released, and
        # a client that has not noticed lands on this one. That is noise about
        # port reuse, not evidence about the adapter — following the redirect
        # would arrive as "/second-hop" and nothing else would.
        self.assertNotIn(
            "/second-hop",
            second_hop_requests,
            "the adapter refused the redirect and must not have fetched its target",
        )


class ProtocolTests(unittest.TestCase):
    def test_stdio_json_rpc_supports_initialize_list_call_and_notification(self):
        messages = [
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
            {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            {
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {"name": "health", "arguments": {}},
            },
        ]
        proc = subprocess.run(
            [sys.executable, str(SERVER_FILE)],
            input="".join(json.dumps(message) + "\n" for message in messages),
            text=True,
            capture_output=True,
            check=False,
            timeout=5,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertEqual(proc.stderr, "")
        lines = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertEqual([line["id"] for line in lines], [1, 2, 3])
        self.assertEqual(lines[0]["result"]["serverInfo"]["name"], "evimed-research")
        names = {tool["name"] for tool in lines[1]["result"]["tools"]}
        self.assertIn("health", names)
        tool_result = lines[2]["result"]["structuredContent"]
        self.assertEqual(tool_result["status"], "success")
        self.assertEqual(
            json.loads(lines[2]["result"]["content"][0]["text"]), tool_result
        )

    def test_unknown_method_uses_json_rpc_error_without_stdout_noise(self):
        request = {"jsonrpc": "2.0", "id": 9, "method": "unknown", "params": {}}
        proc = subprocess.run(
            [sys.executable, str(SERVER_FILE)],
            input=json.dumps(request) + "\n",
            text=True,
            capture_output=True,
            check=False,
            timeout=5,
        )
        self.assertEqual(proc.returncode, 0)
        response = json.loads(proc.stdout)
        self.assertEqual(response["error"]["code"], -32601)
        self.assertEqual(proc.stderr, "")

    def test_oversized_stdio_frame_is_rejected_and_next_request_still_runs(self):
        oversized = b'{"jsonrpc":"2.0","id":41,"padding":"' + (b"x" * (1024 * 1024)) + b'"}\n'
        valid = json.dumps({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "tools/call",
            "params": {"name": "health", "arguments": {}},
        }).encode() + b"\n"
        proc = subprocess.run(
            [sys.executable, str(SERVER_FILE)],
            input=oversized + valid,
            capture_output=True,
            check=False,
            timeout=5,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        responses = [json.loads(line) for line in proc.stdout.splitlines()]
        self.assertIn(responses[0]["error"]["code"], {-32600, -32700})
        self.assertEqual(responses[1]["id"], 42)
        self.assertEqual(responses[1]["result"]["structuredContent"]["status"], "success")

    def test_internal_error_preserves_the_parsed_request_id(self):
        server = load_server()
        response = server.process_frame(
            json.dumps({"jsonrpc": "2.0", "id": "request-7", "method": "tools/list"}).encode(),
            handler=lambda _request: (_ for _ in ()).throw(RuntimeError("boom")),
        )
        self.assertEqual(response["id"], "request-7")
        self.assertEqual(response["error"]["code"], -32603)


    def test_an_unpaired_surrogate_neither_exits_the_server_nor_fails_the_call(self):
        # Production 2026-10-30: a tool result carrying half of a character ("\\ud835", text cut by UTF-16 index
        # upstream) raised UnicodeEncodeError in the frame loop, the server exited and the next calls read
        # "Connection closed". The result is written with the surrogate as its JSON escape; the request is read
        # with it replaced, so a later UTF-8 encode of the arguments cannot fail either.
        server = load_server()
        seen = []
        response = server.process_frame(
            b'{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"x","arguments":{"q":"a\\ud835b"}}}',
            handler=lambda request: (seen.append(request), {"jsonrpc": "2.0", "id": 9, "result": {"text": "c\ud835d"}})[1],
        )
        self.assertEqual(seen[0]["params"]["arguments"]["q"], "a\ufffdb")
        line = server.wire_json(response)
        line.encode("utf-8")
        self.assertEqual(json.loads(line)["result"]["text"], "c\ud835d")
        self.assertEqual(json.loads(server.wire_json({"t": "\U0001d400 中"}))["t"], "\U0001d400 中")

        # An unknown tool's name is echoed in its error: the old frame loop exited on this line with rc=1.
        frames = b'{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"no_such_\\ud835","arguments":{}}}\n'
        frames += b'{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"health","arguments":{}}}\n'
        proc = subprocess.run([sys.executable, str(SERVER_FILE)], input=frames, capture_output=True, check=False, timeout=5)
        self.assertEqual(proc.returncode, 0, proc.stderr.decode())
        self.assertEqual([json.loads(line)["id"] for line in proc.stdout.splitlines()], [1, 2])


class DisabledToolsTests(unittest.TestCase):
    """A deployment that does not offer a tool must neither advertise it nor run
    it -- and must say which of the two reasons applies, because "switched off"
    and "the adapter is missing" call for opposite responses from a run."""

    @classmethod
    def setUpClass(cls):
        cls.server = load_server()

    def setUp(self):
        self._previous = os.environ.get("EVIMED_DISABLED_TOOLS")

    def tearDown(self):
        if self._previous is None:
            os.environ.pop("EVIMED_DISABLED_TOOLS", None)
        else:
            os.environ["EVIMED_DISABLED_TOOLS"] = self._previous

    def test_unset_offers_the_whole_roster(self):
        os.environ.pop("EVIMED_DISABLED_TOOLS", None)
        self.assertEqual(len(self.server.list_tools()), len(self.server.TOOL_DEFINITIONS))
        self.assertEqual(self.server.disabled_tools(), set())

    def test_a_disabled_tool_leaves_the_catalog_and_is_refused_by_name(self):
        os.environ["EVIMED_DISABLED_TOOLS"] = "patent_search"
        names = [tool["name"] for tool in self.server.list_tools()]
        self.assertNotIn("patent_search", names)
        self.assertEqual(len(names), len(self.server.TOOL_DEFINITIONS) - 1)
        # Hiding it is not enough: a model that remembers the name from an
        # earlier session, or a caller that hard-codes it, must be told.
        refused = self.server.call_tool("patent_search", {"query": "x", "limit": 1})
        self.assertEqual(refused["status"], "error")
        self.assertEqual(refused["error"]["code"], "tool_disabled")
        self.assertFalse(refused["error"]["retryable"], "a switched-off tool is not worth retrying")
        # The control: the same call, with the tool offered, must NOT answer
        # `tool_disabled` -- otherwise the assertion above would hold for a
        # server that refused everything.
        os.environ.pop("EVIMED_DISABLED_TOOLS", None)
        offered = self.server.call_tool("patent_search", {"query": "x", "limit": 1})
        self.assertNotEqual(offered.get("error", {}).get("code"), "tool_disabled")

    def test_a_name_nothing_matches_is_ignored_rather_than_fatal(self):
        # The roster ships with the image and the environment does not, so a
        # stale entry must not stop a container that is otherwise correct.
        os.environ["EVIMED_DISABLED_TOOLS"] = " no_such_tool , "
        self.assertEqual(len(self.server.list_tools()), len(self.server.TOOL_DEFINITIONS))
        self.assertEqual(self.server.disabled_tools(), {"no_such_tool"})


class PreservedSourceProvenanceTests(unittest.TestCase):
    """A preserved artifact path must survive the provenance contract.

    The guideline connector writes a retrieved guideline's own prose into the
    workspace and returns the path on the source, because that path is what the
    delivery gate reads a quote back out of. `_validated_sources` did not list
    the key, so it rejected the whole call as an invalid source shape: the
    tool failed precisely when preservation had succeeded, and only on a
    deployment where the guideline upstream is reachable -- which is why no
    test and no local run ever saw it.
    """

    @classmethod
    def setUpClass(cls):
        cls.server = load_server()

    def source(self, **overrides):
        value = {
            "id": "g-1",
            "source": "evimed-guideline",
            "title": "\u6025\u6027\u80f8\u75db\u6025\u8bca\u8bca\u7597\u4e13\u5bb6\u5171\u8bc6",
            "retrievedAt": "2026-09-03T00:00:00Z",
        }
        value.update(overrides)
        return value

    def test_a_preserved_guideline_source_is_accepted(self):
        source = self.source(artifactPath=".evimed-sources/evimed-guidelines/abc123/guideline.md")
        self.assertEqual(self.server._validated_sources([source]), [source])

    def test_an_escaping_or_absolute_artifact_path_is_refused(self):
        for path in ("/etc/passwd", "../outside/guideline.md", "a/../../b.md", "", "   "):
            with self.assertRaises(ValueError, msg=path):
                self.server._validated_sources([self.source(artifactPath=path)])
        with self.assertRaises(ValueError):
            self.server._validated_sources([self.source(artifactPath=17)])

    def test_an_unknown_key_is_still_refused(self):
        with self.assertRaises(ValueError):
            self.server._validated_sources([self.source(retrievalDiary="I searched PubMed first")])


if __name__ == "__main__":
    unittest.main()
