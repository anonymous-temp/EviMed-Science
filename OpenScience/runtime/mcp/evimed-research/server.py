#!/usr/bin/env python3
"""EviMed Research MCP server.

The process uses newline-delimited JSON-RPC over stdio. Standard output is
reserved for protocol messages; adapters use explicit HTTP boundaries and never
invent evidence when an upstream service is unavailable.
"""

import concurrent.futures
import hashlib
import json
import math
import os
import re
import stat
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import public_sources
import evidence_answer
import trial_linkage
import source_outcome
import science_connectors
import drug_assessment
import open_access_fulltext
import web_read
import quote_locator
import source_types
from source_identity import evidence_item_id, source_id_collisions
import search_ledger
import drug_label_index
from immutable_capture import ImmutableCaptureError, managed_workspace, preserve
import meta_agent
import specialist_jobs
import terminology
import source_catalog
import geo_probe
import web_search
import kb_search
import kb_browse
import frontier_search
import geo_platform
import vcr_platform
import research_calculate
import clinical_scores
import data_semantics
import gene_expression_tools


SERVER_NAME = "evimed-research"
SERVER_VERSION = "1.6.0"
PROTOCOL_VERSION = "2024-11-05"
MAX_FRAME_BYTES = 1024 * 1024


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, _req, _fp, _code, _msg, _headers, _newurl):
        return None


NO_REDIRECT_OPENER = urllib.request.build_opener(_NoRedirectHandler())
WORKLOAD_TOKEN_MAX_BYTES = 8 * 1024
_ADAPTER_CIRCUITS = {}
_CIRCUIT_LOCK = threading.Lock()


def object_schema(properties, required=()):
    schema = {
        "type": "object",
        "properties": properties,
        "additionalProperties": False,
    }
    if required:
        schema["required"] = list(required)
    return schema


STRING = {"type": "string", "minLength": 1, "maxLength": 512}
SHORT_STRING = {"type": "string", "minLength": 1, "maxLength": 128}
LONG_STRING = {"type": "string", "minLength": 1, "maxLength": 4000}
MR_COLUMN_KEYS = ("snp", "beta", "se", "effect_allele", "other_allele", "eaf", "pval")
MR_SCALE_SCHEMA = object_schema({key: {"type": "string", "minLength": 1, "maxLength": 1000} for key in ("unit", "transformation", "evidence")})
MR_SOURCE_SCHEMA = {
    "oneOf": [
        object_schema(
            {
                "type": {"type": "string", "enum": ["local_file"]},
                "path": {
                    **STRING,
                    "description": (
                        "Uploaded workspace-relative CSV or TSV path; "
                        "never an absolute path."
                    ),
                },
                "columnMapping": object_schema(
                    {key: SHORT_STRING for key in (*MR_COLUMN_KEYS, "samplesize")}, MR_COLUMN_KEYS
                ),
                "effectScale": MR_SCALE_SCHEMA,
                "sampleSize": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 1_000_000_000_000,
                },
                "population": {"type": "string", "minLength": 1, "maxLength": 1000},
                "instrumentsPreclumped": {"type": "boolean"},
                "clumpingProvenance": LONG_STRING,
            },
            ("type", "path", "columnMapping", "instrumentsPreclumped"),
        ),
        object_schema(
            {
                "type": {"type": "string", "enum": ["opengwas"]},
                "effectScale": MR_SCALE_SCHEMA,
                "gwasId": {
                    "type": "string",
                    "pattern": r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$",
                },
            },
            ("type", "gwasId"),
        ),
        # Open NHGRI-EBI GWAS Catalog summary statistics: no credential.
        object_schema(
            {
                "type": {"type": "string", "enum": ["gwas_catalog"]},
                "effectScale": MR_SCALE_SCHEMA,
                "accession": {"type": "string", "pattern": r"^GCST\d{6,9}$"},
            },
            ("type", "accession"),
        ),
        object_schema(
            {
                "type": {"type": "string", "enum": ["gwas_catalog"]},
                "effectScale": MR_SCALE_SCHEMA,
                "pubmedId": {"type": "string", "pattern": r"^\d{1,9}$"},
            },
            ("type", "pubmedId"),
        ),
    ],
}
NUMBER = {"type": "number"}
LIMIT = {"type": "integer", "minimum": 1, "maximum": 200}
EVIMED_SEARCH_LIMIT = {"type": "integer", "minimum": 1, "maximum": 100}
# The study-type labels the EviMed evidence API accepts, in its own words; the
# control plane's gateway refuses anything else (EVIMED_ENUMERATED_FILTERS).
EVIMED_ARTICLE_TYPES = (
    "系统综述/Meta分析", "指南/共识", "传统综述", "随机对照试验", "临床试验", "队列研究",
    "病例对照研究", "横断面研究", "病例系列", "病例报告", "经济学评价", "专家意见和评价",
    "动物实验", "体外实验", "其他",
)
LABEL_LIMIT = {"type": "integer", "minimum": 1, "maximum": 10}
LABEL_SECTIONS = {"type": "array", "maxItems": 17, "items": SHORT_STRING}
DATE = {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"}
YEAR = {"type": "integer", "minimum": 1900, "maximum": 2100}
STATUS_WAIT_MAX_SECONDS = 45
MANAGED_JOB_ID_DESCRIPTION = "Use the actual jobId returned by action=start; never invent it or substitute a platform run/session id."
STATUS_WAIT_SECONDS = {
    "type": "integer",
    "minimum": 0,
    "maximum": STATUS_WAIT_MAX_SECONDS,
    "description": "Only for action=status polling. Omit on start and capabilities; start returns the jobId without waiting. The call returns as soon as the job ends or its reported stage changes, or after this many seconds; the result's data.waited says which, and data.elapsedSeconds and data.progress show where the job is. While the job is still working the server holds each status call 30-120 s itself (longer with each poll), so call status again directly; do not sleep between polls.",
}

ACTION = {"type": "string", "enum": ["requirements", "retrieve", "compile"]}
# The checklist ids of the peer-review engine (`项目代码/论文审稿/src/agents/rubric_selector.py` AVAILABLE_RUBRICS; a test holds the two equal).
PEER_REVIEW_CHECKLISTS = {
    "universal_rubric": "general academic paper",
    "prisma_2020": "systematic review / meta-analysis (PRISMA 2020)",
    "prisma_scr": "scoping review (PRISMA-ScR)",
    "consort_2025": "randomized controlled trial (CONSORT 2025)",
    "strobe": "observational study: cohort, case-control, cross-sectional (STROBE)",
    "stard": "diagnostic accuracy study (STARD)",
    "tripod_ai": "prediction model or machine-learning study (TRIPOD+AI)",
    "arrive": "animal experiment (ARRIVE 2.0)",
    "agree_ii": "clinical practice guideline (AGREE II)",
    "care": "case report (CARE)",
    "cheers_2022": "health economic evaluation (CHEERS 2022)",
    "coreq": "qualitative study (COREQ)",
    "cobidas_mri": "neuroimaging study (COBIDAS)",
    "miame_minseqe": "genomics / sequencing / omics study (MIAME/MINSEQE)",
    "miflowcyt": "flow cytometry study (MIFlowCyt)",
}
EVIDENCE_IDS = {
    "type": "array",
    "maxItems": 200,
    "items": SHORT_STRING,
}
FULL_TEXT_EVIDENCE_IDS = {
    "type": "array",
    "minItems": 1,
    "maxItems": 200,
    "items": SHORT_STRING,
}
SOURCE_INVENTORY = {
    "type": "array",
    "minItems": 1,
    "maxItems": 500,
    "items": object_schema(
        {
            "id": SHORT_STRING,
            "title": {"type": "string", "minLength": 1, "maxLength": 2048},
            "url": {"type": "string", "minLength": 1, "maxLength": 2048},
            "source": SHORT_STRING,
            "retrievedAt": {"type": "string", "minLength": 1, "maxLength": 64},
            "evidenceAccess": {
                "type": "string",
                "enum": [
                    "full_text",
                    "abstract",
                    "regulatory_record",
                    "registry_record",
                    "bibliographic_only",
                    "user_provided_full_text",
                    "user_provided_other",
                ],
            },
        },
        ("id", "source", "retrievedAt"),
    ),
}
LABEL_COMPARISONS = {
    "type": "array",
    "minItems": 1,
    "maxItems": 42,
    "description": "One row per label axis and label read. Several versions, products or jurisdictions of one axis may each have a row: only rows of the target jurisdiction decide the classification, and disagreeing versions are reported as a conflict.",
    "items": object_schema(
        {
            "dimension": {"type": "string", "enum": list(drug_assessment.LABEL_DIMENSIONS)},
            "status": {"type": "string", "enum": ["match", "mismatch", "unclear", "not_assessed"]},
            "jurisdiction": SHORT_STRING,
            "product": SHORT_STRING,
            "labelVersion": SHORT_STRING,
            "labelCoverage": {
                "type": "string",
                "enum": ["complete", "partial", "not_retrieved"],
                "description": "Whether the relevant label sections were read in full. Omitting labelCoverage or supplying partial leaves a mismatch unconfirmed for label classification. Supply complete after reading those sections in full so a sourced mismatch can count. Use not_retrieved with an unclear or unassessed axis.",
            },
            "evidenceIds": EVIDENCE_IDS,
            "rationale": LONG_STRING,
        },
        ("dimension", "status", "jurisdiction", "evidenceIds", "rationale"),
    ),
}
ITEM_POINTS = {
    "type": "array",
    "minItems": 1,
    "maxItems": 50,
    "description": "Optional item-level scoring: the domain score is the sum of points, and the items' maxPoints must add up to scaleMax (a 0-based scale).",
    "items": object_schema(
        {
            "itemId": SHORT_STRING,
            "points": NUMBER,
            "maxPoints": NUMBER,
            "evidenceIds": EVIDENCE_IDS,
        },
        ("itemId", "points", "maxPoints"),
    ),
}
COMPARISON_BASIS = object_schema(
    {
        "comparator": {**SHORT_STRING, "description": "What this row was compared with (placebo, a named drug, standard care, or the other candidate)."},
        "endpoint": {**SHORT_STRING, "description": "The endpoint the favourable / neutral / unfavourable judgement rests on."},
        "directness": {
            "type": "string",
            "enum": ["direct", "indirect", "not_applicable"],
            "description": "direct = candidates compared with each other in one study; indirect = each against its own comparator in separate studies; not_applicable = a label or product fact.",
        },
        "population": {**SHORT_STRING, "description": "The population the result was measured in. Omitting it from a comparative row prevents a cross-candidate ranking on that basis, while conditional scores can still be reported. Optional for label or product facts."},
        "timeWindow": {**SHORT_STRING, "description": "The follow-up or time point of the endpoint. Omitting it from a comparative row prevents a cross-candidate ranking on that basis, while conditional scores can still be reported. Optional for label or product facts."},
        "studyId": {**SHORT_STRING, "description": "The same trial identifier from a shared cited study on all direct comparison rows. Omitting it leaves the direct comparison unconfirmed for ranking, while conditional scores can still be reported."},
        "comparableGroup": {**SHORT_STRING, "description": "Optional grouping label. It never makes rows comparable by itself: rows are ordered only when comparator, endpoint, population and time window agree, word for word or through a sourced conceptMappings entry."},
    },
    ("comparator", "endpoint", "directness"),
)
CONCEPT_MAPPINGS = {
    "type": "array",
    "maxItems": 50,
    "description": "Sourced statements that different wordings of a comparison-basis field name one concept (for example 'VKA' and 'warfarin', or two names of one endpoint definition). Without one, only identical wordings are treated as the same.",
    "items": object_schema(
        {
            "field": {"type": "string", "enum": ["comparator", "endpoint", "population", "timeWindow"]},
            "concept": SHORT_STRING,
            "terms": {"type": "array", "minItems": 1, "maxItems": 10, "items": SHORT_STRING},
            "evidenceIds": {**EVIDENCE_IDS, "minItems": 1},
            "rationale": LONG_STRING,
        },
        ("field", "concept", "terms", "evidenceIds", "rationale"),
    ),
}


def rubric_domains(enum):
    return {
        "type": "array",
        "minItems": 1,
        "maxItems": 10,
        "description": "The scoring rubric as data: one entry per scored domain. A composite score or ranking is computed only over these domains; if a rubric domain is not assessed for every candidate the score is withheld with the reason.",
        "items": object_schema(
            {
                "domain": {"type": "string", "enum": list(enum)},
                "weight": NUMBER,
                "scaleMin": NUMBER,
                "scaleMax": NUMBER,
                "direction": {"type": "string", "enum": ["higher_is_better", "lower_is_better"]},
            },
            ("domain", "weight", "scaleMin", "scaleMax", "direction"),
        ),
    }


SELECTION_ASSESSMENTS = {
    "type": "array",
    "minItems": 1,
    "maxItems": 400,
    "items": object_schema(
        {
            "candidate": SHORT_STRING,
            "domain": {"type": "string", "enum": list(drug_assessment.SELECTION_DOMAINS)},
            "status": {"type": "string", "enum": ["favorable", "neutral", "unfavorable", "unclear", "not_assessed"]},
            "evidenceIds": EVIDENCE_IDS,
            "rationale": LONG_STRING,
            "comparisonBasis": COMPARISON_BASIS,
            "score": NUMBER,
            "items": ITEM_POINTS,
            "scaleMin": NUMBER,
            "scaleMax": NUMBER,
            "direction": {"type": "string", "enum": ["higher_is_better", "lower_is_better"]},
            "weight": NUMBER,
            "scoreOrigin": {"type": "string", "enum": ["validated_adapter", "institutional_rubric"]},
            "ruleVersion": SHORT_STRING,
        },
        ("candidate", "domain", "status", "evidenceIds", "rationale"),
    ),
}
COMPREHENSIVE_ASSESSMENTS = {
    "type": "array",
    "minItems": 1,
    "maxItems": 40,
    "items": object_schema(
        {
            "domain": {"type": "string", "enum": list(drug_assessment.COMPREHENSIVE_DOMAINS)},
            "status": {"type": "string", "enum": ["favorable", "mixed", "unfavorable", "unclear", "not_assessed"]},
            "certainty": {"type": "string", "enum": ["high", "moderate", "low", "very_low", "not_rated"]},
            "certaintyBasis": LONG_STRING,
            "certaintyOrigin": {
                "type": "string",
                "enum": ["validated_adapter", "user_supplied_formal_assessment"],
            },
            "certaintyFramework": SHORT_STRING,
            "certaintyJudgments": object_schema(
                {
                    "riskOfBias": LONG_STRING,
                    "inconsistency": LONG_STRING,
                    "indirectness": LONG_STRING,
                    "imprecision": LONG_STRING,
                    "publicationBias": LONG_STRING,
                },
                ("riskOfBias", "inconsistency", "indirectness", "imprecision", "publicationBias"),
            ),
            "fullTextEvidenceIds": FULL_TEXT_EVIDENCE_IDS,
            "evidenceIds": EVIDENCE_IDS,
            "rationale": LONG_STRING,
            "score": NUMBER,
            "items": ITEM_POINTS,
            "scaleMin": NUMBER,
            "scaleMax": NUMBER,
            "direction": {"type": "string", "enum": ["higher_is_better", "lower_is_better"]},
            "weight": NUMBER,
            "scoreOrigin": {"type": "string", "enum": ["validated_adapter", "institutional_rubric"]},
            "ruleVersion": SHORT_STRING,
        },
        ("domain", "status", "evidenceIds", "rationale"),
    ),
}
OFF_LABEL_EVIDENCE_ASSESSMENTS = {
    "type": "array",
    "maxItems": 9,
    "items": object_schema(
        {
            "evidenceType": {"type": "string", "enum": list(drug_assessment.OFF_LABEL_EVIDENCE_TYPES)},
            "status": {"type": "string", "enum": ["supports", "mixed", "does_not_support", "unclear", "not_found", "not_assessed"]},
            "applicability": {"type": "string", "enum": ["direct", "indirect", "not_assessed"]},
            "qualityAppraisalTool": {"type": "string", "enum": list(drug_assessment.QUALITY_APPRAISAL_TOOLS)},
            "qualityRating": SHORT_STRING,
            "externalRatingSystem": SHORT_STRING,
            "effectivenessRating": SHORT_STRING,
            "recommendationRating": SHORT_STRING,
            "evidenceRating": SHORT_STRING,
            "evidenceIds": EVIDENCE_IDS,
            "rationale": LONG_STRING,
        },
        ("evidenceType", "status", "applicability", "evidenceIds", "rationale"),
    ),
}
PRICE_ROWS = {
    "type": "array",
    "maxItems": 100,
    "description": "Optional per-candidate prices. Economic comparability is withheld when unit, currency, price date or source type differ across candidates.",
    "items": object_schema(
        {
            "candidate": SHORT_STRING,
            "price": NUMBER,
            "unit": SHORT_STRING,
            "strength": SHORT_STRING,
            "date": DATE,
            "supersededOn": {**DATE, "description": "The first date this price no longer applied (supplier disqualified, tender or listing replaced); omit when no later decision is known."},
            "sourceType": SHORT_STRING,
            "currency": SHORT_STRING,
        },
        ("candidate", "price", "unit", "date", "sourceType"),
    ),
}
ECONOMIC_CONTEXT = object_schema(
    {
        "currency": SHORT_STRING,
        "priceDate": DATE,
        "priceSupersededOn": {**DATE, "description": "The first date the price no longer applied (supplier disqualified, tender or listing replaced); omit when no later decision is known. When decisionDate is given, economics stays unresolved for a price dated after that date or superseded on or before it."},
        "dosageBasis": STRING,
        "treatmentDuration": SHORT_STRING,
        "jurisdiction": SHORT_STRING,
        "perspective": SHORT_STRING,
    }
)


TOOL_DEFINITIONS = [
    {
        "name": "health",
        "description": "Check whether the local EviMed Research MCP process is ready.",
        "inputSchema": object_schema({}),
    },
    {
        "name": "data_source_catalog",
        "description": "Search the audited EviMed registry of biomedical and scientific data sources, including active connectors, credential requirements, licenses, and explicit blockers.",
        "inputSchema": object_schema(
            {
                "query": STRING,
                "domain": SHORT_STRING,
                "status": {
                    "type": "string",
                    "enum": [
                        "connected_public", "skill_guidance", "catalog_only", "ready_credentials",
                        "adapter_credentials_required",
                        "ready_private_adapter", "blocked_license", "blocked_approval", "blocked_no_api",
                    ],
                },
                "accessClass": {
                    "type": "string",
                    "enum": [
                        "public_api", "public_terms", "credentialed_api", "internal", "commercial",
                        "controlled", "website_or_partnership", "skill_or_dataset",
                        "retired_service", "licensed_dataset",
                    ],
                },
                "limit": {"type": "integer", "minimum": 1, "maximum": 124},
            }
        ),
    },
    {
        "name": "biomedical_source_search",
        "description": "Query one audited public biomedical source through a bounded, traceable connector; `prospero` is the register of planned and ongoing systematic reviews. Results are metadata or selected public fields and require primary-record verification.",
        "inputSchema": object_schema(
            {
                "source": {"type": "string", "enum": list(public_sources.QUERYABLE_BIOMEDICAL_SOURCE_IDS)},
                "query": STRING,
                "limit": {"type": "integer", "minimum": 1, "maximum": 50},
                "offset": {"type": "integer", "minimum": 0, "maximum": 499, "description": "Only for `prospero`: registrations to skip. data.outcome says when more matched and what offset reads on; a topic is not open on a partial read."},
            },
            ("source", "query"),
        ),
    },
    {
        "name": "web_read",
        "description": (
            "Read one public web page or online document (HTML, PDF, office file) through the platform gateway and "
            "preserve it in the workspace as a snapshot with a sha256 receipt. The page itself can be the primary "
            "source: an official site, documentation, a release note, a policy text. A long page returns its opening "
            "and an outline of the saved file (read sections of it by line range); page=N pages through the text. "
            "Pages from regulators, guideline bodies and trial registries are marked official."
        ),
        "inputSchema": object_schema(
            {
                "url": {"type": "string", "minLength": 1, "maxLength": 2048},
                "page": {"type": "integer", "minimum": 1, "maximum": 1000, "description": "Default 1. A long page's page 1 is its opening and an outline; page N returns the N-th 12,000-character slice of the text."},
            },
            ("url",),
        ),
    },
    {
        "name": "web_search",
        "description": "Search the open web through the platform's search gateway. Use it for current information and anything public: official sites, documentation and release pages, policy and regulatory notices, companies and markets, news, and what bibliographic indexes do not carry. Results are search hits, not the pages themselves: read one with web_read before relying on it, and give the reader the page's own address. A hit may carry its date, its site and authority (0-4, the engine's rating of the site). The query may use site:, after: and before: (a date).",
        "inputSchema": object_schema(
            {
                "query": {"type": "string", "minLength": 1, "maxLength": 128},
                "limit": {"type": "integer", "minimum": 1, "maximum": 25},
                "language": {"type": "string", "minLength": 2, "maxLength": 5},
                "timeRange": {"type": "string", "enum": ["day", "week", "month", "year"]},
            },
            ("query",),
        ),
    },
    {
        "name": "geo_visibility_probe",
        "description": (
            "Ask the consumer LLM front-ends (DeepSeek, Doubao, Kimi, Qianwen, Yuanbao) a question the way a patient would, "
            "and record what they answer. This is a measurement with a denominator, not a retrieval: a vendor that failed to "
            "answer is not a vendor that did not mention the product, and a vendor that is not logged in was never asked. "
            "Use op=providers before a batch, op=ask per question, op=screenshot to retrieve the evidence image by name. "
            "An ask still being answered returns pending with a requestId: read it later with op=result, never ask again."
        ),
        "inputSchema": object_schema(
            {
                "op": {"type": "string", "enum": ["providers", "ask", "result", "screenshot"]},
                "question": {"type": "string", "minLength": 1, "maxLength": 2000},
                "requestId": {"type": "string", "pattern": "^[a-f0-9]{32}$"},
                "providers": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 5,
                    "items": {"type": "string", "enum": ["deepseek", "doubao", "kimi", "qianwen", "yuanbao"]},
                },
                "deep": {"type": "integer", "enum": [0, 1]},
                "newChat": {"type": "integer", "enum": [1]},
                "name": {"type": "string", "minLength": 1, "maxLength": 160},
            },
            ("op",),
        ),
    },
    {
        "name": "open_access_full_text",
        "description": (
            "Resolve a PMCID, PMID or DOI through Europe PMC and preserve the open-access full text (publisher JATS XML, "
            "else the open-access PDF) with its tables as cells, its PMC version and its license. When Europe PMC is "
            "unavailable (an error status or no answer in time) NCBI PMC serves the same JATS instead and the result "
            "says so (data.route ncbi-pmc-xml, data.fallbackFrom); a refusal such as not open access is never retried "
            "elsewhere. data.contentLevel says what "
            "the text is; an abstract is never full text. supplements=true also fetches the article's supplementary files, "
            "checks each against the md5 the article declares and preserves them (up to ~150 s; a cut-short archive keeps "
            "the files that arrived whole). intake=true hands the text and supplements to the project's knowledge base. "
            "Refusals, timeouts and no-supplement answers are named in data.outcome and data.supplementaryFiles. "
            "To read two independent papers together use identifiers instead of identifier; results are in data.articles "
            "in input order. Intake and supplements are available only with one identifier."
        ),
        "inputSchema": object_schema(
            {
                "identifier": {"type": "string", "minLength": 1, "maxLength": 512},
                "identifiers": {"type": "array", "items": STRING, "minItems": 2, "maxItems": 2, "uniqueItems": True},
                "supplements": {"type": "boolean", "description": "Default false. Fetch and preserve the supplementary files."},
                "intake": {"type": "boolean", "description": "Default false. Offer the preserved text and supplements to the knowledge base."},
            },
        ),
    },
    {
        "name": "locate_quote",
        "description": (
            "Find a quotation in a source this run preserved, judged exactly as the delivery gate judges a claim's "
            "supportQuote (case, quotation marks, dashes, whitespace, full-width forms, CJK spacing, PDF line breaks, "
            "inline citation markers and marked \u2026 elisions are forgiven; anything else is not). found=true only for a "
            "match the gate accepts; each match has character offsets into the preserved file, its line and context. "
            "When not found, match=near passages show what the source actually says, to quote instead. Read-only."
        ),
        "inputSchema": object_schema(
            {
                "sourceId": {
                    "type": "string", "minLength": 1, "maxLength": 512,
                    "description": "The .evimed-sources/... path a preserving tool returned, or the id it reported "
                                   "(PMCID, DOI, web-page:<hash>, EVIMED-GUIDE:<id>, label:<approval number>#<section>).",
                },
                "quote": {"type": "string", "minLength": 1, "maxLength": quote_locator.MAX_QUOTE_CHARS},
                "maxResults": {"type": "integer", "minimum": 1, "maximum": quote_locator.MAX_RESULTS},
            },
            ("sourceId", "quote"),
        ),
    },
    {
        "name": "term_normalize",
        "description": "Normalize a medical term, Chinese or English. With the deployment's terminology file, `matches` give the entities the term names: English and Chinese names, synonyms, codes (ICD-10, MeSH, NCIt, HPO, HGNC, CIViC) and their source and version; without it a short built-in table answers and the answer says so. A match is a name and its codes, not a finding about a patient. scale returns the wording of a scale the term names (ECOG, Karnofsky, NYHA, Child-Pugh, Glasgow Coma). annotate adds PubTator3 concept identifiers, which a relation query in literature_search is addressed with; mesh maps an English term to its MeSH descriptor (entry terms, tree numbers, a PubMed query).",
        "inputSchema": object_schema(
            {
                "term": STRING,
                "domain": {
                    "type": "string",
                    "enum": ["general", "drug", "disease", "indication", "adverse_event"],
                },
                "annotate": {"type": "boolean"},
                "mesh": {"type": "boolean"},
                "language": {"type": "string", "enum": ["zh", "en"]},
                "kinds": {
                    "type": "array", "maxItems": len(terminology.KINDS), "items": {"type": "string", "enum": list(terminology.KINDS)},
                },
                "limit": {"type": "integer", "minimum": 1, "maximum": terminology.LIMIT_MAX},
                "scale": {"type": "boolean"},
            },
            ("term",),
        ),
    },
    {
        "name": "drug_term_normalize",
        "description": "Normalize a drug name against the public RxNorm vocabulary (curated local table as fallback) and return known deterministic synonyms and the drug's WHO ATC codes as RxNorm carries them.",
        "inputSchema": object_schema({"term": STRING}, ("term",)),
    },
    {
        "name": "evidence_deduplicate",
        "description": "Deduplicate exact evidence records by DOI, PMID, URL, then normalized title; annotate suspected same-trial publications without merging them.",
        "inputSchema": object_schema(
            {
                "items": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 500,
                    "items": object_schema(
                        {
                            "id": SHORT_STRING,
                            "title": {"type": "string", "minLength": 1, "maxLength": 2048},
                            "abstract": {"type": "string", "maxLength": 20000},
                            "doi": SHORT_STRING,
                            "pmid": SHORT_STRING,
                            "url": {"type": "string", "minLength": 1, "maxLength": 2048},
                        },
                        ("title",),
                    ),
                }
            },
            ("items",),
        ),
    },
    {
        "name": "literature_search",
        "description": "Search the biomedical and scientific literature through the EviMed evidence adapter. The EviMed index reaches CNKI, Wanfang, VIP and SinoMed and some Embase-linked records; PubMed is searched directly. By default the answer leads with PubMed's Best Match records and adds the index's records that PubMed did not return (up to `limit` from each; an index record is compact — abstract cut to 800 characters, no AI summary), so leave `databases` out unless you mean to narrow it. `databases` [\"pubmed\"] asks PubMed alone and leaves all of those out; [\"internal\"] asks the index alone and is how to search the Chinese literature (add `language`: \"zh\" and Chinese words). The index ranks by meaning: each of its records says how many query words it holds (`queryTermsFound`), and few or unrelated results are not evidence of a gap. Supply `relation` instead to retrieve the literature PubTator3 records a relation in — papers that assert the relation, not papers where both terms merely co-occur; get the concept identifiers from term_normalize. Supply `pmids` instead to fetch the abstracts, publication types and MeSH headings of PubMed records you have screened in (up to 60); each abstract is preserved and quotable, and past about 12,000 characters an item names its preserved file instead of carrying the text. Public results are bibliographic metadata unless abstract or full-text fields are explicitly present; never infer study design, evidence level, outcomes, or effect estimates from a title.",
        "inputSchema": object_schema(
            {
                "query": STRING,
                "pmids": {
                    "type": "array", "minItems": 1, "maxItems": public_sources.MAX_PUBMED_ABSTRACT_PMIDS,
                    "items": {"type": "string", "pattern": r"^\s*(?:PMID\s*:?\s*)?\d{1,9}\s*$"},
                },
                "relation": object_schema(
                    {
                        "subject": {"type": "string", "pattern": "^@[A-Z]+_[A-Za-z0-9_,.:+-]{1,180}$"},
                        "type": {"type": "string", "enum": list(public_sources.PUBTATOR_RELATION_TYPES)},
                        "object": {"type": "string", "pattern": "^@[A-Z]+_[A-Za-z0-9_,.:+-]{1,180}$"},
                    },
                    ("subject",),
                ),
                "limit": EVIMED_SEARCH_LIMIT,
                "offset": {"type": "integer", "minimum": 0, "maximum": 9999, "description": "Results to skip, in PubMed's list or, with databases [\"internal\"], in the index's first 100. data.outcome says when more exist and what to pass."},
                "dateFrom": DATE,
                "dateTo": DATE,
                "articleTypes": {
                    "type": "array",
                    "maxItems": 15,
                    "items": {"type": "string", "enum": list(EVIMED_ARTICLE_TYPES)},
                    "description": "EviMed's own study-type labels, e.g. 随机对照试验 for randomized controlled trials.",
                },
                "hasPdf": {"type": "boolean"},
                "language": {"type": "string", "enum": ["zh", "en"], "description": "EviMed index only: records whose title is in this language."},
                "minImpactFactor": {"type": "number", "minimum": 0, "maximum": 10000},
                "maxImpactFactor": {"type": "number", "minimum": 0, "maximum": 10000},
                "journalTiers": {
                    "type": "array",
                    "maxItems": 3,
                    "items": {"type": "string", "enum": ["北大核心", "科技核心", "南大核心"]},
                },
                "databases": {
                    "type": "array",
                    "maxItems": 8,
                    "items": {"type": "string", "enum": ["internal", "pubmed", "crossref"]},
                    "description": "Default (omit it): PubMed first, then the EviMed index's extra records, compact. [\"pubmed\"]: PubMed only. [\"internal\"]: the EviMed index only (CNKI, Wanfang, VIP, SinoMed, some Embase-linked records), compact. [\"crossref\"]: Crossref.",
                },
                "fullRecords": {"type": "boolean", "description": "With databases [\"internal\"]: whole abstracts and AI summaries instead of compact records."},
            },
        ),
    },
    {
        "name": "reference_list",
        "description": (
            "The reference list of a paper — what it cites, in its own order — or the papers that cite it, from "
            "Europe PMC's citation network, addressed by PMID, PMCID or DOI. Use it to trace a field's landmark "
            "trials: take the newest guideline or systematic review on the question, read its references, and "
            "fetch the abstracts of the trials and reviews you choose with literature_search pmids. Bibliographic "
            "metadata only: a citation is not evidence that the cited work supports anything."
        ),
        "inputSchema": object_schema(
            {
                "identifier": {
                    "type": "string", "minLength": 3, "maxLength": 300,
                    "description": "A PMID (\"30153985\" or \"PMID: 30153985\"), a PMCID (\"PMC6143516\") or a DOI.",
                },
                "direction": {"type": "string", "enum": ["references", "cited_by"],
                              "description": "references (default): what the paper cites; cited_by: newer papers citing it."},
                "limit": {"type": "integer", "minimum": 1, "maximum": public_sources.MAX_REFERENCE_LIST},
            },
            ("identifier",),
        ),
    },
    {
        "name": "identifier_resolve",
        "description": (
            "Link PMIDs, PMCIDs and DOIs to one another (up to 200) and preserve the answer: NCBI's ID converter, then "
            "Europe PMC, PubMed and Crossref for what it cannot place. Each identifier ends resolved, conflict, not_found, "
            "invalid or unchecked. A PMID that is not in PMC has no PMCID, which is not the same as not existing. "
            "Returns the linked ids, title, PMC versions, which source said what, and the preserved links.json."
        ),
        "inputSchema": object_schema(
            {
                "identifiers": {
                    "type": "array", "minItems": 1, "maxItems": public_sources.MAX_IDENTIFIER_BATCH,
                    "items": {"type": "string", "minLength": 1, "maxLength": 300},
                    "description": "PMIDs (\"30221596\", \"PMID: 30221596\"), PMCIDs (\"PMC6426126\") and DOIs, in any mix.",
                },
            },
            ("identifiers",),
        ),
    },
    {
        "name": "clinical_trial_snapshot",
        "description": (
            "Read one ClinicalTrials.gov record whole, with posted results, and preserve it as a snapshot: record.json, a "
            "quotable record.md and alignment.json (populations, registered and reported endpoints, timepoints). Each read "
            "is compared with the snapshot held before it and the changes are listed by kind (endpoint_timeframe_changed, "
            "enrollment_changed, result_values_changed ...). The registry's API serves only the current record, so versions "
            "older than your first snapshot are not available and the result says so."
        ),
        "inputSchema": object_schema(
            {
                "nctId": {"type": "string", "pattern": r"^[Nn][Cc][Tt]\d{8}$", "description": "NCT and eight digits."},
                "compareTo": {"type": "string", "maxLength": 64, "description": "previous (default), none, or the leading hex of a held snapshot directory."},
                "intake": {"type": "boolean", "description": "Default false. Offer record.md to the knowledge base."},
            },
            ("nctId",),
        ),
    },
    {
        "name": "dailymed_label",
        "description": (
            "United States (FDA) drug labels from DailyMed, by version. drug=... searches (paged: data.outcome says how many "
            "more and which page to ask for). setid=... reads one label at one version (default the current; version=N for an "
            "older one, compareVersion=M to list section-level changes between two) and preserves the SPL XML, a quotable "
            "label.md and normalised label.json (ingredients with UNII, products with NDC, forms, routes, strengths, "
            "marketing category, labeler). Every result says it is the US label; another jurisdiction is refused, never "
            "substituted. Use drug_label_search for China."
        ),
        "inputSchema": object_schema(
            {
                "drug": {"type": "string", "minLength": 1, "maxLength": 128, "description": "Brand or generic name; search mode."},
                "setid": {"type": "string", "pattern": "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$", "description": "A DailyMed set id; read mode."},
                "version": {"type": "integer", "minimum": 1, "maximum": 100000, "description": "SPL version to read; default the current."},
                "compareVersion": {"type": "integer", "minimum": 1, "maximum": 100000, "description": "Another version to compare with; default the nearest earlier held one."},
                "limit": {"type": "integer", "minimum": 1, "maximum": 100, "description": "Search page size; default 10."},
                "page": {"type": "integer", "minimum": 1, "maximum": 1000, "description": "Search page; default 1."},
                "jurisdiction": SHORT_STRING,
                "intake": {"type": "boolean", "description": "Default false. Offer label.md to the knowledge base."},
            },
        ),
    },
    {
        "name": "guideline_search",
        "description": "Search configured clinical-guideline sources.",
        "inputSchema": object_schema(
            {
                "query": STRING,
                "jurisdiction": SHORT_STRING,
                "limit": EVIMED_SEARCH_LIMIT,
                "mode": {"type": "string", "enum": ["records", "blocks"]},
                "language": {"type": "string", "enum": ["zh", "en"]},
                "publisher": SHORT_STRING,
                "startYear": YEAR,
                "endYear": YEAR,
            },
            ("query",),
        ),
    },
    {
        "name": "clinical_trial_search",
        "description": "Search one clinical-trial registry at a time: ClinicalTrials.gov unless `registry` says otherwise. A duplicate or existence check asks all three, because each holds trials the others do not. A registry asked by name answers for itself: no records means this registry matched nothing, and no other is asked in its place.",
        "inputSchema": object_schema(
            {
                "query": STRING,
                "recruitmentStatus": SHORT_STRING,
                "limit": EVIMED_SEARCH_LIMIT,
                "registry": {"type": "integer", "minimum": 0, "maximum": 2, "description": "0 ChiCTR (Chinese words, one or two work best); 1 ClinicalTrials.gov (default); 2 Cochrane CENTRAL (English words; controlled-trial reports from PubMed, Embase and others)."},
                "pageToken": {"type": "string", "maxLength": 200, "pattern": "^[A-Za-z0-9_-]+$", "description": "ClinicalTrials.gov continuation from data.outcome.next; same query."},
                "startYear": YEAR,
                "endYear": YEAR,
                "status": {"type": "array", "maxItems": 20, "items": SHORT_STRING},
                "phase": {"type": "array", "maxItems": 20, "items": SHORT_STRING},
                "studyType": {"type": "array", "maxItems": 20, "items": SHORT_STRING},
                "hasArticles": {"type": "array", "maxItems": 1, "items": {"type": "integer", "minimum": 0, "maximum": 1}},
                "source": {"type": "string", "enum": ["PubMed", "Embase", "ICTRP", "CT.gov", "CINAHL"], "description": "registry 2 only: CENTRAL records that came from this database."},
                "minSampleSize": {"type": "integer", "minimum": 0, "maximum": 10000000},
                "maxSampleSize": {"type": "integer", "minimum": 0, "maximum": 10000000},
            },
            ("query",),
        ),
    },
    {
        "name": "patent_search",
        "description": "Search traceable EviMed patent records for research-landscape discovery; results are not legal opinions, clinical evidence, or freedom-to-operate conclusions.",
        "inputSchema": object_schema(
            {"query": STRING, "limit": EVIMED_SEARCH_LIMIT},
            ("query",),
        ),
    },
    {
        "name": "research_knowledge_search",
        "description": (
            "Find methods, pitfalls and open problems in a frozen PMC archive by keyword (prefer English). "
            "Support counts distinct study families, with report counts separate and a source link for each quote. "
            "This reflects only the archive up to its freeze date, not a current literature search. "
            "Search without tool by default. A tool slug is only a weak suggestion from any contributing article. "
            "Filter by kind or latest report year (since). Background gaps may have been answered by the study."
        ),
        "inputSchema": object_schema(
            {
                "query": STRING,
                "tool": SHORT_STRING,
                "kind": {"type": "string", "enum": ["method", "pitfall", "problem"]},
                "since": {"type": "integer", "minimum": 1000, "maximum": 9999},
                "limit": {"type": "integer", "minimum": 1, "maximum": 20},
            },
            ("query",),
        ),
    },
    {
        "name": "pharmacy_reference_search",
        "description": "Search the optional private curated pharmacy reference index. Results are decision-support context, not current clinical authority, and require verification against current official sources.",
        "inputSchema": object_schema(
            {"query": STRING, "limit": {"type": "integer", "minimum": 1, "maximum": 50}},
            ("query",),
        ),
    },
    {
        "name": "drug_label_search",
        "description": "Search drug labels by drug (name, brand or approval number), optionally product and manufacturer: Chinese labels from the EviMed label index, US labels with jurisdiction US. Read one label by labelId (optionally sections): it is preserved, each section citable as label:<approval>#<section>. Indexed copies are snapshots; verify against the current official label.",
        "inputSchema": object_schema(
            {
                "drug": SHORT_STRING,
                "product": SHORT_STRING,
                "manufacturer": SHORT_STRING,
                "jurisdiction": SHORT_STRING,
                "limit": LABEL_LIMIT,
                "labelId": {"type": "string", "minLength": 1, "maxLength": 160},
                "sections": LABEL_SECTIONS,
            },
            (),
        ),
    },
    {
        "name": "adr_case_query",
        "description": "Query adverse-event cases through the configured pharmacovigilance adapter.",
        "inputSchema": object_schema(
            {
                "drug": SHORT_STRING,
                "adverseEvent": SHORT_STRING,
                "dateFrom": DATE,
                "dateTo": DATE,
                "limit": LIMIT,
            },
            ("drug",),
        ),
    },
    {
        "name": "adr_signal_analysis",
        "description": "Run configured ADR signal analysis and return traceable source evidence.",
        "inputSchema": object_schema(
            {
                "drug": SHORT_STRING,
                "adverseEvent": SHORT_STRING,
                "dateFrom": DATE,
                "dateTo": DATE,
                "metrics": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 4,
                    "items": {"type": "string", "enum": ["ror", "prr", "ic", "ebgm"]},
                },
            },
            ("drug",),
        ),
    },
    {
        "name": "offlabel_evidence_packet",
        "description": "Retrieve an evidence packet or deterministically compile separate label-dimension and evidence-type assessments for a proposed off-label use. Compilation never authorizes use.",
        "inputSchema": object_schema(
            {
                "action": ACTION,
                "drug": SHORT_STRING,
                "product": SHORT_STRING,
                "proposedUse": STRING,
                "population": STRING,
                "dose": SHORT_STRING,
                "route": SHORT_STRING,
                "frequency": SHORT_STRING,
                "duration": SHORT_STRING,
                "formulation": SHORT_STRING,
                "jurisdiction": SHORT_STRING,
                "decisionDate": DATE,
                "sourceInventory": SOURCE_INVENTORY,
                "labelComparisons": LABEL_COMPARISONS,
                "evidenceSupportAssessments": OFF_LABEL_EVIDENCE_ASSESSMENTS,
            },
            ("drug", "proposedUse"),
        ),
    },
    {
        "name": "comprehensive_drug_evaluation",
        "description": "Retrieve comprehensive medicine evidence or deterministically compile traceable domain assessments and, only with a complete supplied rubric, an assisted score without an automatic recommendation.",
        "inputSchema": object_schema(
            {
                "action": ACTION,
                "drug": SHORT_STRING,
                "indication": STRING,
                "comparator": SHORT_STRING,
                "population": STRING,
                "jurisdiction": SHORT_STRING,
                "outcomes": LONG_STRING,
                "careSetting": SHORT_STRING,
                "timeHorizon": SHORT_STRING,
                "decisionDate": DATE,
                "economicContext": ECONOMIC_CONTEXT,
                "quantitativeScoringRequested": {"type": "boolean"},
                "evaluationDomains": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 10,
                    "items": {"type": "string", "enum": list(drug_assessment.COMPREHENSIVE_DOMAINS)},
                },
                "scoringRubric": LONG_STRING,
                "rubricDomains": rubric_domains(drug_assessment.COMPREHENSIVE_DOMAINS),
                "scoringPolicyVersion": SHORT_STRING,
                "sourceInventory": SOURCE_INVENTORY,
                "domainAssessments": COMPREHENSIVE_ASSESSMENTS,
            },
            ("drug", "indication"),
        ),
    },
    {
        "name": "drug_selection_evaluation",
        "description": "Retrieve candidate evidence or deterministically compile a traceable formulary assessment. Ranking is withheld unless every scale, weight, source, economic context and comparison basis (comparator, endpoint, population, time window) is comparable; each candidate's rubric score is still returned.",
        "inputSchema": object_schema(
            {
                "action": ACTION,
                "candidateDrugs": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 50,
                    "items": SHORT_STRING,
                },
                "indication": STRING,
                "population": STRING,
                "jurisdiction": SHORT_STRING,
                "selectionCriteria": {
                    "type": "array",
                    "maxItems": 16,
                    "items": SHORT_STRING,
                },
                "selectionDomains": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 8,
                    "items": {"type": "string", "enum": list(drug_assessment.SELECTION_DOMAINS)},
                },
                "budgetContext": STRING,
                "careSetting": SHORT_STRING,
                "productSpecifications": LONG_STRING,
                "scoringRubric": LONG_STRING,
                "rubricDomains": rubric_domains(drug_assessment.SELECTION_DOMAINS),
                "scoringPolicyVersion": SHORT_STRING,
                "decisionDate": DATE,
                "economicContext": ECONOMIC_CONTEXT,
                "priceRows": PRICE_ROWS,
                "conceptMappings": CONCEPT_MAPPINGS,
                "sourceInventory": SOURCE_INVENTORY,
                "domainAssessments": SELECTION_ASSESSMENTS,
            },
            ("candidateDrugs", "indication"),
        ),
    },
    {
        "name": "meta_analysis",
        "description": "Start or inspect a managed MetaAgent systematic-review and meta-analysis job. The job runs with DeepSeek V4.1 Flash, writes its auditable package into the current workspace, and preserves release-gate status.",
        "inputSchema": object_schema(
            {
                "action": {"type": "string", "enum": ["capabilities", "start", "status", "cancel"]},
                "topic": {"type": "string", "minLength": 1, "maxLength": 4000},
                "jobId": {"type": "string", "pattern": r"^meta-[a-z0-9-]{8,80}$", "description": MANAGED_JOB_ID_DESCRIPTION},
                "waitSeconds": STATUS_WAIT_SECONDS,
                "outputLanguage": {"type": "string", "enum": ["zh", "en"]},
                "maxPapers": {"type": "integer", "minimum": 2, "maximum": 200},
                "analysisType": {"type": "string", "enum": ["pairwise", "network"]},
                "userPdfDirectory": {"type": "string", "minLength": 1, "maxLength": 512},
                "ipdData": {"type": "string", "minLength": 1, "maxLength": 512},
            },
            ("action",),
        ),
    },
    {
        "name": "mendelian_randomization",
        "description": 'Start or inspect a managed Mendelian-randomization job. '
        'Uploaded sources require the configured isolated MR adapter; '
        'the same-container fallback accepts legacy text only. For '
        'uploaded CSV/TSV supply both exposureSource and '
        'outcomeSource with explicit roles and seven-column mappings. '
        'Without an OpenGWAS token, give both sources as open GWAS '
        'Catalog studies ({"type": "gwas_catalog", "accession": '
        '"GCST..."}, or "pubmedId" for a paper with one such study; '
        'forward only, one direction per job), or two local files '
        'with preclumped instruments and provenance for every '
        'analyzed exposure. Mixed OpenGWAS inputs require the '
        'existing configured credential. Omit both sources for '
        'legacy remote text selection. Statistics come only from '
        'the installed MR engines.',
        "inputSchema": object_schema(
            {
                "action": {"type": "string", "enum": ["capabilities", "start", "status", "cancel"]},
                "exposure": STRING,
                "outcome": STRING,
                "jobId": {"type": "string", "pattern": r"^mr-[a-z0-9-]{8,80}$", "description": MANAGED_JOB_ID_DESCRIPTION},
                "waitSeconds": STATUS_WAIT_SECONDS,
                "outputLanguage": {"type": "string", "enum": ["zh", "en"]},
                "analysisDirection": {"type": "string", "enum": ["forward", "bidirectional"]},
                "exposureSource": MR_SOURCE_SCHEMA,
                "outcomeSource": MR_SOURCE_SCHEMA,
            },
            ("action",),
        ),
    },
    {
        "name": "bibliometric_analysis",
        "description": "Start or inspect a managed PubMed bibliometric-analysis job with traceable records, networks, figures, and a research-frontier report.",
        "inputSchema": object_schema(
            {
                "action": {"type": "string", "enum": ["capabilities", "start", "status", "cancel"]},
                "topic": STRING,
                "jobId": {"type": "string", "pattern": r"^bibliometric-[a-z0-9-]{8,80}$", "description": MANAGED_JOB_ID_DESCRIPTION},
                "waitSeconds": STATUS_WAIT_SECONDS,
                "dateFrom": {"type": "string", "pattern": r"^\d{4}$"},
                "dateTo": {"type": "string", "pattern": r"^\d{4}$"},
                "maxRecords": {"type": "integer", "minimum": 20, "maximum": 5000},
                "outputLanguage": {"type": "string", "enum": ["zh", "en"]},
            },
            ("action",),
        ),
    },
    {
        "name": "research_topic_selection",
        "description": "Start or inspect a managed research-topic selection job that retrieves evidence, maps gaps, and proposes testable research directions.",
        "inputSchema": object_schema(
            {
                "action": {"type": "string", "enum": ["capabilities", "start", "status", "cancel"]},
                "researchDirection": {"type": "string", "minLength": 1, "maxLength": 4000},
                "availableData": {"type": "string", "minLength": 1, "maxLength": 4000},
                "population": {"type": "string", "minLength": 1, "maxLength": 1000},
                "studySetting": {"type": "string", "minLength": 1, "maxLength": 1000},
                "resourceConstraints": {"type": "array", "maxItems": 20,
                                        "items": {"type": "string", "minLength": 1, "maxLength": 200}},
                "jobId": {"type": "string", "pattern": r"^topic-[a-z0-9-]{8,80}$", "description": MANAGED_JOB_ID_DESCRIPTION},
                "waitSeconds": STATUS_WAIT_SECONDS,
                "outputLanguage": {"type": "string", "enum": ["zh", "en"]},
            },
            ("action",),
        ),
    },
    {
        "name": "peer_review",
        "description": (
            "Start or inspect a managed multi-checklist peer review for a workspace manuscript. "
            "A checklist the person names in `rubrics` is applied as asked (the engine selects the rest only when none is named); "
            "`articleType` is the person's own wording of the design. The result lists the `checklists` applied and the `findings` "
            "with their accounting (reported / withdrawn with the reason / carried over). A manuscript with no readable text ends as "
            "`specialist_no_input` with what is missing. A pipeline error is returned as an error and never disguised as a completed review."
        ),
        "inputSchema": object_schema(
            {
                "action": {"type": "string", "enum": ["capabilities", "start", "status", "cancel"]},
                "manuscript": {"type": "string", "minLength": 1, "maxLength": 512},
                "jobId": {"type": "string", "pattern": r"^review-[a-z0-9-]{8,80}$", "description": MANAGED_JOB_ID_DESCRIPTION},
                "waitSeconds": STATUS_WAIT_SECONDS,
                "rubrics": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 8,
                    "items": {"type": "string", "enum": list(PEER_REVIEW_CHECKLISTS)},
                    "description": "Reporting checklists to apply, by id (the person's choice reaches the engine unchanged): " + "; ".join("%s = %s" % item for item in PEER_REVIEW_CHECKLISTS.items()) + ". Omit to let the engine choose from the manuscript.",
                },
                "articleType": {**SHORT_STRING, "maxLength": 80, "description": "The study design in the person's own words, for example: randomized controlled trial; systematic review and meta-analysis; observational cohort study; case report; diagnostic accuracy study; prediction model; qualitative interview study."},
                "outputLanguage": {"type": "string", "enum": ["zh", "en"]},
            },
            ("action",),
        ),
    },
    {
        "name": "drug_safety_analysis",
        "description": "Start or inspect the managed pharmacovigilance specialist. It runs the deterministic signal pipeline, evidence retrieval, and report generation instead of estimating safety metrics in the language model.",
        "inputSchema": object_schema(
            {
                "action": {"type": "string", "enum": ["capabilities", "start", "status", "cancel"]},
                "drug": SHORT_STRING,
                "reactions": {
                    "type": "array",
                    "maxItems": 50,
                    "items": SHORT_STRING,
                },
                "drugAliases": {"type": "array", "maxItems": 20, "items": SHORT_STRING},
                "suspectRoles": {
                    "type": "array",
                    "minItems": 1,
                    "maxItems": 4,
                    "items": {"type": "string", "enum": ["PS", "SS", "C", "I"]},
                },
                "administrationRoutes": {"type": "array", "maxItems": 20, "items": SHORT_STRING},
                "studyDateFrom": DATE,
                "studyDateTo": DATE,
                "backgroundDateFrom": DATE,
                "backgroundDateTo": DATE,
                "indication": {
                    "type": "string",
                    "minLength": 1,
                    "maxLength": 200,
                    "description": "Optional English MedDRA indication term. When given, the live openFDA analysis adds a same-indication sensitivity stratum: each row's 2x2 is recomputed with the drug set, background and N all restricted to reports listing this indication. Omit it for no stratum and no extra queries.",
                },
                "jobId": {"type": "string", "pattern": r"^safety-[a-z0-9-]{8,80}$", "description": MANAGED_JOB_ID_DESCRIPTION},
                "waitSeconds": STATUS_WAIT_SECONDS,
                "outputLanguage": {"type": "string", "enum": ["zh", "en"]},
            },
            ("action",),
        ),
    },
]

# The seven first-party science connectors, mounted from their own module.
#
# They existed, were tested, and were reachable by nothing: the module ran as a
# standalone stdio bridge that no deployment starts, so every tool in it was
# absent from `tools/list` and therefore from the model. Mounting them here is
# the whole of "reachable" — the outbound path was already correct, since
# `public_sources._open_remote` sends every URL through the server gateway when
# one is configured, and all eight hosts are on its allowlist.
TOOL_DEFINITIONS.extend(science_connectors.tool_definitions())
TOOL_DEFINITIONS.append(evidence_answer.TOOL)
TOOL_DEFINITIONS.extend(kb_search.tool_definitions())
# The same knowledge base as a tree (2026-10-13): the documents, the wiki compiled from them and the
# knowledge graph, through the server's browse gateway (EVIMED_KB_BROWSE_GATEWAY_URL).
TOOL_DEFINITIONS.extend(kb_browse.tool_definitions())
# The feed of recent medical developments (「前沿动态」, 2026-09-22): leads a
# model may look up when a question is about what is new, never evidence.
TOOL_DEFINITIONS.extend(frontier_search.tool_definitions())
# 「循证 GEO」's platform data and social channel (2026-09-25): offered only where
# the module is on and open to the account (EVIMED_GEO_GATEWAY_URL), and used by
# the GEO capabilities' runs.
TOOL_DEFINITIONS.extend(geo_platform.tool_definitions())
# 「虚拟临床研究」's platform data, its deterministic engine behind a submit/poll
# pair, and the two evidence tools it parameterizes from (2026-09-28): offered
# only where the module is on and open to the account
# (EVIMED_VCR_GATEWAY_URL), and used by the module's five capabilities' runs.
# None of them computes in the model: `vcr_simulate` queues a frozen scenario.
TOOL_DEFINITIONS.extend(vcr_platform.tool_definitions())
TOOL_DEFINITIONS.extend(research_calculate.tool_definitions())
# Clinical scales and multi-step clinical formulas, computed from their published definitions (2026-11-02). Local and
# deterministic: it needs no gateway, no execution context and no account, so a deployment offers it unless an operator
# names it in EVIMED_DISABLED_TOOLS.
TOOL_DEFINITIONS.extend(clinical_scores.tool_definitions())
# What a project's datasets mean, and the deterministic checks of its files against that (2026-10-04, N03):
# offered to the two capabilities that start from a researcher's own data. With the module off it answers a
# warning and `check` still runs on what the call declares, so it is not an optional tool.
TOOL_DEFINITIONS.extend(data_semantics.tool_definitions())
# The NCBI Gene Expression Omnibus workflow (2026-10-04, N17): a series preserved and identity-checked, and the
# differential-expression computation the platform's engine does (never the model). Not the 循证 GEO module.
TOOL_DEFINITIONS.extend(gene_expression_tools.tool_definitions())


TOOLS = {tool["name"]: tool for tool in TOOL_DEFINITIONS}

ADAPTER_ENV = {
    "biomedical_source_search": "EVIMED_BIOMEDICAL_SOURCE_SEARCH_URL",
    "literature_search": "EVIMED_LITERATURE_SEARCH_URL",
    "guideline_search": "EVIMED_GUIDELINE_SEARCH_URL",
    "clinical_trial_search": "EVIMED_CLINICAL_TRIAL_SEARCH_URL",
    "patent_search": "EVIMED_PATENT_SEARCH_URL",
    "research_knowledge_search": "EVIMED_RESEARCH_KNOWLEDGE_SEARCH_URL",
    "pharmacy_reference_search": "EVIMED_PHARMACY_REFERENCE_SEARCH_URL",
    # Not a tool: the terminology file served by the evidence adapter to the runtimes that cannot read it (term_normalize).
    "terminology_lookup": "EVIMED_TERMINOLOGY_SEARCH_URL",
    "drug_label_search": "EVIMED_DRUG_LABEL_SEARCH_URL",
    "adr_case_query": "EVIMED_ADR_CASE_QUERY_URL",
    "adr_signal_analysis": "EVIMED_ADR_SIGNAL_ANALYSIS_URL",
    "offlabel_evidence_packet": "EVIMED_OFFLABEL_EVIDENCE_PACKET_URL",
    "comprehensive_drug_evaluation": "EVIMED_COMPREHENSIVE_DRUG_EVALUATION_URL",
    "drug_selection_evaluation": "EVIMED_DRUG_SELECTION_EVALUATION_URL",
    "meta_analysis": "EVIMED_META_ANALYSIS_URL",
    "mendelian_randomization": "EVIMED_MR_ANALYSIS_URL",
    "bibliometric_analysis": "EVIMED_BIBLIOMETRIC_ANALYSIS_URL",
    "research_topic_selection": "EVIMED_RESEARCH_TOPIC_SELECTION_URL",
    "peer_review": "EVIMED_PEER_REVIEW_URL",
    "drug_safety_analysis": "EVIMED_DRUG_SAFETY_ANALYSIS_URL",
}

TERM_VOCABULARY = {
    "acetaminophen": ("paracetamol", ["acetaminophen", "paracetamol", "对乙酰氨基酚"]),
    "paracetamol": ("paracetamol", ["acetaminophen", "paracetamol", "对乙酰氨基酚"]),
    "对乙酰氨基酚": ("paracetamol", ["acetaminophen", "paracetamol", "对乙酰氨基酚"]),
    "aspirin": ("aspirin", ["aspirin", "acetylsalicylic acid", "阿司匹林"]),
    "阿司匹林": ("aspirin", ["aspirin", "acetylsalicylic acid", "阿司匹林"]),
    "心肌梗死": ("myocardial infarction", ["myocardial infarction", "heart attack", "心肌梗死"]),
    "myocardial infarction": ("myocardial infarction", ["myocardial infarction", "heart attack", "心肌梗死"]),
}


def disabled_tools():
    """Tools this deployment deliberately does not offer.

    Distinct from an unconfigured adapter, and the difference matters to a run.
    An unconfigured adapter means "this should work and does not" -- the tool is
    advertised, the model reaches for it, and it fails with
    `adapter_unconfigured`, which is the right answer to a misconfiguration. A
    disabled tool means "this deployment does not do that at all", and
    advertising one costs a wasted call and a failure the run then has to
    reason about.

    Base names, comma-separated, in EVIMED_DISABLED_TOOLS. A name nothing
    matches is ignored rather than fatal: the roster is versioned with the image
    and the environment is not, so a stale entry must not stop a container that
    is otherwise correct.
    """
    raw = os.environ.get("EVIMED_DISABLED_TOOLS", "")
    return {name.strip() for name in raw.split(",") if name.strip()}


# Which capabilities a deployment may decline to offer at all.
#
# The environment variable above is what a container reads, and a container is
# right to obey it: a stale entry must not stop a runtime that is otherwise
# correct. But the release gate has the opposite job. `notOffered` is a
# denominator, and "25 of 25 certified" is a different claim from "25 of 26,
# one switched off" -- so an operator must not be able to reach a green audit
# by switching off whatever failed. This list is the reviewed answer to "what
# is this product allowed not to do", it lives in git where a change to it is
# a change somebody approved, and `verify_release_audit.py` refuses any
# `notOffered` set that is not a subset of it.
#
# patent_search: the EviMed ecosystem does not use patent evidence (2026-09-03).
# web_read: reading arbitrary public pages has one switch of its own,
# `OPEN_SCIENCE_WEB_READ_ENABLED` (plan §3.5); a deployment that turns it off
# still answers from the bibliographic and regulatory APIs (2026-09-20).
# frontier_search: 「前沿动态」 is a module a deployment may not run at all
# (`OPEN_SCIENCE_FRONTIER_ENABLED`, off by default), and its results were only
# ever leads; without it every question is still answered (2026-09-22).
# geo_read, geo_write, social_posts_search, geo_visibility_probe: 「循证 GEO」
# may be off (`OPEN_SCIENCE_GEO_ENABLED`, off by default). Social search and
# the visibility probe also require their respective upstream services.
# vcr_read, vcr_write, vcr_simulate, trial_registry_record, curve_digitize, evidence_pool:
# 「虚拟临床研究」 is a module a deployment may not run at all
# (`OPEN_SCIENCE_VCR_ENABLED`, off by default), and its six tools answer
# `vcr_disabled` without asking where it is not open to this account; every
# research question is answered without them (2026-09-28).
# clinical_score: a local calculator with no dependency, so nothing here withholds it; an operator may still switch it off
# with EVIMED_DISABLED_TOOLS, and every question is answered without it, as it was before it existed (2026-11-02).
# The frozen archive can be switched off independently of current literature searches.
OPTIONAL_TOOLS = frozenset({"patent_search", "evidence_answer", "web_read", "frontier_search", "geo_read", "geo_write", "social_posts_search", "geo_visibility_probe",
                            "vcr_read", "vcr_write", "vcr_simulate", "trial_registry_record", "curve_digitize", "evidence_pool", "research_calculate",
                            "clinical_score", "research_knowledge_search"})


def list_tools():
    disabled = disabled_tools()
    if not disabled:
        return TOOL_DEFINITIONS
    return [tool for tool in TOOL_DEFINITIONS if tool["name"] not in disabled]


def success(summary, **fields):
    return {"status": "success", "summary": summary, **fields}


def warning(summary, warnings, next_actions, **fields):
    return {
        "status": "warning",
        "summary": summary,
        **fields,
        "warnings": warnings,
        "next_actions": next_actions,
    }


def failure(code, message, retryable, stop_reason, next_actions, retry_after=None):
    result = {
        "status": "error",
        "summary": message,
        "next_actions": next_actions,
        "error": {
            "code": code,
            "message": message,
            "retryable": retryable,
            "stopReason": stop_reason,
        },
    }
    # How long a refusal that is a pace asked the caller to wait; absent when nobody said.
    if retry_after is not None:
        result["error"]["retryAfterSeconds"] = int(retry_after)
    return result


def _public_source_failure(error, stop_reason, next_actions):
    """A public-source error as a tool failure.

    A source nobody configured for this researcher is told plainly — which
    source was left out, that the user can add it under 设置 → 数据源, and that the
    rest of the request goes on with the sources it has — and is never offered
    as an outage to retry: retrying cannot change it, and the model is told so.
    Everything else keeps its caller's own stop reason and next actions.
    """
    if isinstance(error, public_sources.SourceNotConfigured):
        return failure(error.code, str(error), False, error.STOP_REASON, error.next_actions())
    # A retrieval that ended in one of the three failure names says what to do
    # about that one (source_outcome.py): refused, out of time, or unreachable.
    if isinstance(error, source_outcome.SourceError):
        return failure(error.code, str(error), error.retryable, error.stop_reason(), error.next_actions())
    # A request the run built wrongly is the run's to correct, not an outage to retry.
    if isinstance(error.code, str) and error.code.endswith("_invalid") and not error.retryable:
        return failure(error.code, str(error), False, "Stop until the tool input is corrected.", ["Correct the named field and call again."])
    return failure(error.code, str(error), error.retryable, stop_reason, next_actions)


def _validate(value, schema, path):
    if "oneOf" in schema:
        matches = 0
        for candidate in schema["oneOf"]:
            try:
                _validate(value, candidate, path)
                matches += 1
            except ValueError:
                continue
        if matches != 1:
            raise ValueError("%s must match exactly one allowed input form" % path)
    expected = schema.get("type")
    if isinstance(expected, list):
        # JSON Schema type arrays are a union, not oneOf: an integer can match both integer and number.
        for allowed in expected:
            try:
                _validate(value, {**schema, "type": allowed}, path)
                return
            except ValueError:
                continue
        raise ValueError("%s must have one of the allowed types: %s" % (path, ", ".join(expected)))
    if expected == "null":
        if value is not None:
            raise ValueError("%s must be null" % path)
    elif expected == "object":
        if not isinstance(value, dict):
            raise ValueError("%s must be an object" % path)
        properties = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                raise ValueError("%s.%s is required" % (path, key))
        if schema.get("additionalProperties") is False:
            unknown = sorted(set(value) - set(properties))
            if unknown:
                raise ValueError(
                    "%s contains unsupported field %s" % (path, unknown[0])
                )
        for key, item in value.items():
            if key in properties:
                _validate(item, properties[key], "%s.%s" % (path, key))
    elif expected == "array":
        if not isinstance(value, list):
            raise ValueError("%s must be an array" % path)
        if len(value) < schema.get("minItems", 0):
            raise ValueError("%s has too few items" % path)
        if len(value) > schema.get("maxItems", len(value)):
            raise ValueError("%s has too many items" % path)
        for index, item in enumerate(value):
            _validate(item, schema["items"], "%s[%d]" % (path, index))
    elif expected == "string":
        if not isinstance(value, str):
            raise ValueError("%s must be a string" % path)
        if len(value.strip()) < schema.get("minLength", 0):
            raise ValueError("%s must not be empty" % path)
        if len(value) > schema.get("maxLength", len(value)):
            raise ValueError("%s is too long" % path)
        if "enum" in schema and value not in schema["enum"]:
            raise ValueError("%s is not an allowed value" % path)
        if "pattern" in schema and re.match(schema["pattern"], value) is None:
            raise ValueError("%s has an invalid format" % path)
    elif expected == "boolean":
        if not isinstance(value, bool):
            raise ValueError("%s must be a boolean" % path)
    elif expected == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError("%s must be an integer" % path)
        if value < schema.get("minimum", value) or value > schema.get("maximum", value):
            raise ValueError("%s is outside the allowed range" % path)
    elif expected == "number":
        if (
            isinstance(value, bool)
            or not isinstance(value, (int, float))
            or not math.isfinite(value)
        ):
            raise ValueError("%s must be a finite number" % path)
        if value < schema.get("minimum", value) or value > schema.get("maximum", value):
            raise ValueError("%s is outside the allowed range" % path)


# The entity types a domain leans towards: they sort first, nothing is filtered out by a domain.
_DOMAIN_TYPES = {
    "drug": ["drug", "chemical"],
    "disease": ["disease", "phenotype", "finding"],
    "indication": ["disease", "phenotype", "finding"],
    "adverse_event": ["finding", "disease", "phenotype"],
}


def _terminology_matches(arguments):
    """The terminology file's answer for a term: `(lookup, None)`, or `(None, reason)` when it cannot answer. Never raises: a lookup that fails or
    finds nothing leaves the built-in table to answer, and the answer says which it was."""
    request = {"term": arguments["term"], "limit": arguments.get("limit", terminology.LIMIT_DEFAULT)}
    for key in ("language", "kinds"):
        if arguments.get(key):
            request[key] = arguments[key]
    prefer = _DOMAIN_TYPES.get(arguments.get("domain", "general"))
    if prefer:
        request["prefer"] = prefer
    try:
        if os.environ.get("EVIMED_TERMINOLOGY_SEARCH_URL", "").strip():
            result = _adapter_call("terminology_lookup", request)
            found = result.get("data") if isinstance(result, dict) and result.get("status") in ("success", "warning") else None
            if isinstance(found, dict) and found.get("available"):
                return {key: value for key, value in found.items() if key != "provenance"}, None
            return None, "terminology_adapter_unavailable"
        if terminology.configured():
            found = terminology.lookup(request["term"], request["limit"], request.get("language"), request.get("kinds"), prefer)
            return (found, None) if found.get("available") else (None, found.get("reason", "terminology_unavailable"))
    except Exception:  # noqa: BLE001 -- a lookup must never end the turn; the built-in table answers
        return None, "terminology_lookup_failed"
    return None, "terminology_unconfigured"


def _with_terminology(data, arguments, builtin_hit, outcome, reason, annotation_warnings):
    """Adds what the terminology file and the scale definitions know to a `term_normalize` answer, and returns the finished result when they changed
    its outcome (a match or a scale where the built-in table had none); `None` leaves the caller's own ending in place.

    The built-in table keeps `preferred` and `synonyms` where it has the term; where it has not, the first match supplies them. `terminology` always
    says whether the file answered, so a term with no match is not mistaken for a lookup that was never made."""
    warnings = annotation_warnings  # the caller's list: what is said here reaches its own ending too
    matches = list(outcome.get("matches", [])) if outcome else []
    data["terminology"] = (
        {"available": True, "release": outcome.get("release"), "sources": outcome.get("sources", []), "found": outcome.get("found", 0)}
        if outcome else {"available": False, "reason": reason}
    )
    if matches:
        data["matches"] = matches
        if not builtin_hit:
            top = matches[0]
            names = [name for name in (top.get("english"), top.get("chinese")) if name]
            data["preferred"] = top.get("english") or top.get("chinese")
            data["synonyms"] = list(dict.fromkeys(names + top["synonyms"]["en"] + top["synonyms"]["zh"]))[:12]
            data["vocabulary"] = "evimed-terminology"
    scale = None
    if arguments.get("scale"):
        scale = terminology.scale(arguments["term"])
        if scale:
            data["scale"] = {"note": terminology.scales()["note"], **scale}
        else:
            warnings.append("No scale definition is held for this name; the scales held are: %s." % ", ".join(terminology.scale_names()))
    if not matches and not scale:
        return None
    sources = [{
        "id": item["id"], "source": item["id"], "retrievedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "title": "%s %s" % (item["name"], item["version"]) if item.get("version") else item["name"],
    } for item in (outcome or {}).get("sources", [])]
    if scale:
        sources.append({
            "id": "scale:%s" % scale["id"], "source": "cdisc-sdtm", "retrievedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "title": scale["source"]["name"],
        })
    summary = ("Returned the definition of the %s scale%s." % (scale["name"], " and %d terminology matches" % len(matches) if matches else "")) if scale else (
        "Found %d terminology matches for the term." % len(matches))
    data = _data_with_provenance(data, "term_normalize", arguments, _scope())
    if warnings:
        return warning(summary, warnings, ["Use what was found; the warnings say what was not."], data=data, sources=sources)
    return success(summary, data=data, sources=sources)


def _normalize_term(term):
    normalized = " ".join(term.strip().split()).casefold()
    preferred, synonyms = TERM_VOCABULARY.get(normalized, (normalized, [normalized]))
    return {"input": term.strip(), "preferred": preferred, "synonyms": synonyms}


def _normalize_doi(value):
    text = value.strip().casefold()
    text = re.sub(r"^https?://(?:dx\.)?doi\.org/", "", text)
    text = re.sub(r"^doi:\s*", "", text)
    return text


def _normalize_url(value):
    parsed = urllib.parse.urlsplit(value.strip())
    return urllib.parse.urlunsplit(
        (parsed.scheme.casefold(), parsed.netloc.casefold(), parsed.path.rstrip("/"), parsed.query, "")
    )


def _normalize_title(value):
    return " ".join(re.findall(r"[\w]+", value.casefold(), flags=re.UNICODE))


def _usable_identifier(value):
    normalized = value.strip().casefold()
    return normalized not in {"", "-", "n/a", "na", "none", "null", "unknown", "not available"}


def _deduplicate(items):
    unique = []
    duplicates = []
    indexes = {"doi": {}, "pmid": {}, "url": {}, "title": {}}
    for item in items:
        item_id = evidence_item_id(item)
        keys = []
        if item.get("doi") and _usable_identifier(item["doi"]):
            keys.append(("doi", _normalize_doi(item["doi"])))
        if item.get("pmid") and _usable_identifier(item["pmid"]):
            keys.append(("pmid", item["pmid"].strip().casefold().removeprefix("pmid:")))
        if item.get("url") and _usable_identifier(item["url"]):
            keys.append(("url", _normalize_url(item["url"])))
        keys.append(("title", _normalize_title(item["title"])))

        match = next(
            ((kind, indexes[kind][key]) for kind, key in keys if key and key in indexes[kind]),
            None,
        )
        if match:
            duplicates.append(
                {"duplicateId": item_id, "canonicalId": match[1], "matchedBy": match[0]}
            )
            continue
        unique.append(item)
        for kind, key in keys:
            if key:
                indexes[kind][key] = item_id
    return {"items": unique, "duplicates": duplicates}


def _scope():
    return {
        "tenantId": os.environ.get("OPEN_SCIENCE_TENANT_ID", os.environ.get("OPEN_SCIENCE_USER_ID", "")),
        "userId": os.environ.get("OPEN_SCIENCE_USER_ID", ""),
        "projectId": os.environ.get("OPEN_SCIENCE_PROJECT_ID", ""),
        "workspaceDir": os.environ.get("OPEN_SCIENCE_WORKSPACE_DIR", ""),
    }


def _validated_sources(value):
    if not isinstance(value, list):
        raise ValueError("sources must be an array")
    output = []
    # `artifactPath` belongs here because the evidence contract already asks
    # for it: a synthesized claim names the preserved file it quotes, and the
    # delivery gate reads the quote back out of that file. The guideline
    # connector preserves a guideline's own prose and hands the path back on
    # the source, which is how the model learns what it may quote -- but the
    # key was missing from this set, so every guideline search that succeeded
    # in preserving text failed the whole call as "sources[0] has an invalid
    # shape". Preserving more made the tool work less.
    # `sourceType` is the evidence badge (packages/domain/src/source-types.json):
    # this server stamps it on the way out, and an adapter that already knows
    # it may send it. An unknown value is dropped by the stamping, not refused.
    allowed = {"id", "title", "url", "source", "retrievedAt", "evidenceAccess", "artifactPath", "sourceType"}
    for index, source in enumerate(value):
        if not isinstance(source, dict) or set(source) - allowed:
            raise ValueError("sources[%d] has an invalid shape" % index)
        if not isinstance(source.get("source"), str) or not source["source"].strip():
            raise ValueError("sources[%d].source is required" % index)
        retrieved_at = source.get("retrievedAt")
        if not isinstance(retrieved_at, str) or not retrieved_at.strip():
            raise ValueError("sources[%d].retrievedAt is required" % index)
        try:
            timestamp = datetime.fromisoformat(retrieved_at.strip().replace("Z", "+00:00"))
        except ValueError:
            raise ValueError("sources[%d].retrievedAt must be an ISO timestamp" % index)
        if "T" not in retrieved_at or timestamp.tzinfo is None:
            raise ValueError("sources[%d].retrievedAt must include a timezone" % index)
        source_id = source.get("id")
        if source_id is not None and (not isinstance(source_id, str) or not source_id.strip()):
            raise ValueError("sources[%d].id must be a non-empty string" % index)
        title = source.get("title")
        if title is not None and (not isinstance(title, str) or not title.strip()):
            raise ValueError("sources[%d].title must be a non-empty string" % index)
        artifact_path = source.get("artifactPath")
        if artifact_path is not None:
            if not isinstance(artifact_path, str) or not artifact_path.strip():
                raise ValueError("sources[%d].artifactPath must be a non-empty string" % index)
            parts = PurePosixPath(artifact_path.replace("\\", "/")).parts
            if artifact_path.startswith("/") or ".." in parts:
                raise ValueError("sources[%d].artifactPath must be workspace-relative" % index)
        evidence_access = source.get("evidenceAccess")
        if evidence_access is not None and evidence_access not in {
            "full_text", "abstract", "regulatory_record", "registry_record",
            "bibliographic_only", "user_provided_full_text", "user_provided_other",
        }:
            raise ValueError("sources[%d].evidenceAccess is invalid" % index)
        source_url = source.get("url")
        valid_url = False
        if source_url is not None:
            if not isinstance(source_url, str) or not source_url.strip():
                raise ValueError("sources[%d].url must be a non-empty string" % index)
            parsed = urllib.parse.urlsplit(source_url)
            valid_url = (
                parsed.scheme in ("http", "https")
                and bool(parsed.netloc)
                and not parsed.username
                and not parsed.password
            )
            if not valid_url:
                raise ValueError("sources[%d].url must be an absolute HTTP(S) URL" % index)
        if not (isinstance(source_id, str) and source_id.strip()) and not valid_url:
            raise ValueError("sources[%d] requires an id or absolute HTTP(S) URL" % index)
        output.append(source)
    return output


def _is_empty_data(data):
    if data is None or data == {} or data == []:
        return True
    if isinstance(data, dict):
        if isinstance(data.get("items"), list):
            return len(data["items"]) == 0
        # Recognize empty tabular/collection responses such as `{count: 0, rows: []}`
        # so empty query answers are classified as empty rather than `adapter_contract_invalid` (A4).
        collection_keys = ("rows", "records", "results", "matches", "entries")
        present_collections = [key for key in collection_keys if isinstance(data.get(key), list)]
        if present_collections and all(len(data[key]) == 0 for key in present_collections):
            non_meta = [
                key for key, value in data.items()
                if key not in (*collection_keys, "count", "total", "totalCount", "returned", "outcome", "provenance", "query", "limit", "offset")
                and value not in (None, "", 0, False, [], {})
            ]
            count_val = data.get("count", data.get("total", 0))
            if not non_meta and (count_val in (None, 0) or count_val == "0"):
                return True
    return False


def _nonempty_strings(value):
    return (
        isinstance(value, list)
        and len(value) > 0
        and all(isinstance(item, str) and bool(item.strip()) for item in value)
    )


def _adapter_contract_failure(name, detail):
    return failure(
        "adapter_contract_invalid",
        "%s returned an invalid ToolResult contract: %s" % (name, detail),
        False,
        "Stop until the upstream adapter satisfies the EviMed ToolResult contract.",
        ["Correct the adapter response contract before retrying."],
    )


def _data_with_provenance(data, name, arguments, scope):
    provenance = {
        "tool": name,
        "arguments": arguments,
        "scope": scope,
    }
    if isinstance(data, dict):
        return {**data, "provenance": provenance}
    return {"value": data, "provenance": provenance}


def _read_workload_token():
    token_file = os.environ.get("EVIMED_WORKLOAD_TOKEN_FILE", "")
    if not token_file or "\0" in token_file:
        raise ValueError("workload token file is not configured")
    descriptor = None
    try:
        nofollow = getattr(os, "O_NOFOLLOW", None)
        if nofollow is None:
            raise ValueError("this platform cannot enforce no-follow token reads")
        descriptor = os.open(
            token_file,
            os.O_RDONLY | nofollow,
        )
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode):
            raise ValueError("workload token path is not a regular file")
        if before.st_size <= 0 or before.st_size > WORKLOAD_TOKEN_MAX_BYTES:
            raise ValueError("workload token file has an invalid size")
        if before.st_mode & 0o077:
            raise ValueError("workload token file permissions are too broad")
        chunks = []
        remaining = WORKLOAD_TOKEN_MAX_BYTES + 1
        while remaining > 0:
            chunk = os.read(descriptor, min(remaining, 4096))
            if not chunk:
                break
            chunks.append(chunk)
            remaining -= len(chunk)
        raw = b"".join(chunks)
        after = os.fstat(descriptor)
        if (
            len(raw) > WORKLOAD_TOKEN_MAX_BYTES
            or before.st_dev != after.st_dev
            or before.st_ino != after.st_ino
            or before.st_size != after.st_size
            or before.st_mtime_ns != after.st_mtime_ns
        ):
            raise ValueError("workload token file changed while it was read")
        text = raw.decode("utf-8")
        if text.endswith("\n"):
            text = text[:-1]
            if text.endswith("\r"):
                text = text[:-1]
        if not text or any(character.isspace() for character in text):
            raise ValueError("workload token has an invalid format")
        return text
    finally:
        if descriptor is not None:
            os.close(descriptor)


def _bounded_number(env_name, fallback, minimum, maximum):
    try:
        return min(max(float(os.environ.get(env_name, str(fallback))), minimum), maximum)
    except ValueError:
        return fallback


def _circuit_settings():
    return {
        "threshold": int(_bounded_number("EVIMED_ADAPTER_CIRCUIT_FAILURES", 3, 1, 20)),
        "cooldown": _bounded_number("EVIMED_ADAPTER_CIRCUIT_COOLDOWN_SECONDS", 30, 1, 3600),
    }


def _circuit_snapshot(name, url, now=None):
    now = time.monotonic() if now is None else now
    current = _ADAPTER_CIRCUITS.get(name)
    if current is None or current.get("url") != url:
        return {"state": "closed", "failures": 0, "retryAfterSeconds": 0}
    retry_after = max(0, current.get("openUntil", 0) - now)
    state = current.get("state", "closed")
    if state == "open" and retry_after <= 0:
        state = "half-open"
    return {
        "state": state,
        "failures": current.get("failures", 0),
        "retryAfterSeconds": int(retry_after + 0.999) if retry_after > 0 else 0,
    }


def _circuit_before_call(name, url, display_name=None):
    with _CIRCUIT_LOCK:
        return _circuit_before_call_locked(name, url, display_name)


def _circuit_before_call_locked(name, url, display_name):
    snapshot = _circuit_snapshot(name, url)
    if snapshot["state"] == "open":
        return failure(
            "adapter_circuit_open",
            "%s is temporarily paused after repeated upstream failures." % (display_name or name),
            True,
            "Stop until the adapter circuit cooldown expires.",
            ["Retry after approximately %d seconds." % snapshot["retryAfterSeconds"]],
        )
    if snapshot["state"] == "half-open":
        current = _ADAPTER_CIRCUITS[name]
        current["state"] = "half-open"
    return None


def _circuit_failure(name, url):
    settings = _circuit_settings()
    with _CIRCUIT_LOCK:
        current = _ADAPTER_CIRCUITS.get(name)
        if current is None or current.get("url") != url:
            current = {"url": url, "state": "closed", "failures": 0, "openUntil": 0}
        current["failures"] += 1
        if current["state"] == "half-open" or current["failures"] >= settings["threshold"]:
            current["state"] = "open"
            current["openUntil"] = time.monotonic() + settings["cooldown"]
        _ADAPTER_CIRCUITS[name] = current


def _circuit_success(name):
    with _CIRCUIT_LOCK:
        _ADAPTER_CIRCUITS.pop(name, None)


def _adapter_health():
    adapters = []
    for name, env_name in ADAPTER_ENV.items():
        url = os.environ.get(env_name, "").strip()
        local_meta = name == "meta_analysis" and bool(os.environ.get("EVIMED_META_AGENT_ROOT", "").strip())
        specialist_spec = specialist_jobs.SPECS.get(name)
        local_specialist = bool(
            specialist_spec
            and os.environ.get(specialist_spec["rootEnv"], "").strip()
        )
        public = not url and public_sources.enabled() and public_sources.configured(name)
        circuit_url = url or ("public://%s" % name if public else "")
        snapshot = _circuit_snapshot(name, circuit_url) if circuit_url else {
            "state": "unconfigured", "failures": 0, "retryAfterSeconds": 0
        }
        adapters.append({
            "tool": name,
            "configured": bool(url) or public or local_meta or local_specialist,
            "connector": "private" if url else ("managed-local" if local_meta or local_specialist else ("public" if public else "none")),
            **snapshot,
        })
    return adapters


def _public_adapter_call(name, arguments):
    source_id = arguments.get("source") if name == "biomedical_source_search" else None
    circuit_name = "%s:%s" % (name, source_id) if source_id else name
    circuit_url = "public://%s" % circuit_name
    circuit_error = _circuit_before_call(circuit_name, circuit_url, name)
    if circuit_error is not None:
        return circuit_error
    scope = _scope()
    try:
        body = public_sources.call(name, arguments)
    except public_sources.PublicSourceError as error:
        if error.retryable:
            _circuit_failure(circuit_name, circuit_url)
        return _public_source_failure(
            error,
            "Stop after one retry if the public source remains unavailable." if error.retryable else "The source refused this request; asking again unchanged gets the same answer.",
            ["Retry once, then go on without this source and say it was not searched." if error.retryable else "Change the request (shorter terms, fewer filters), or go on without this source and say it was not searched."],
        )
    _circuit_success(circuit_name)
    if not isinstance(body, dict):
        return _adapter_contract_failure(name, "public connector returned non-object JSON")
    if "status" in body:
        return _normalize_tool_result(name, body, arguments, scope)
    ordinary_fields = {"summary", "data", "sources"}
    if set(body) - ordinary_fields:
        return _adapter_contract_failure(name, "public connector returned unsupported fields")
    data = body.get("data")
    try:
        sources = _validated_sources(body.get("sources", []))
    except ValueError as error:
        return _adapter_contract_failure(name, "invalid public source provenance: %s" % error)
    if _is_empty_data(data):
        return warning(
            body.get("summary") or "%s returned no evidence." % name,
            ["The public sources returned an empty evidence set."],
            ["Broaden the query; an empty answer is not evidence that nothing exists."],
            data=data if data is not None else {"items": []},
            sources=sources,
        )
    if not sources:
        return failure(
            "adapter_missing_provenance",
            "%s returned public evidence without source provenance." % name,
            False,
            "Stop until the connector supplies traceable sources.",
            ["Correct the public connector response before retrying."],
        )
    return success(
        body.get("summary") or "%s returned public evidence." % name,
        data=_data_with_provenance(data, name, arguments, scope),
        sources=sources,
    )


# Adapters that compute synchronously inside the call, and how long they are
# measured to take. adr_signal_analysis pulls openFDA counts and computes the
# disproportionality statistics in the request: 10-15 s against the 15 s
# default, so the 2026-09-28 production tool probe timed out on its first call.
# A deployment can still set EVIMED_ADAPTER_TIMEOUT_SECONDS_<TOOL>.
ADAPTER_TIMEOUT_DEFAULTS = {"adr_signal_analysis": 45}


def _adapter_timeout_seconds(arguments, name=None):
    tool_default = ADAPTER_TIMEOUT_DEFAULTS.get(name or "", 15)
    raw = os.environ.get("EVIMED_ADAPTER_TIMEOUT_SECONDS_" + (name or "").upper()) if name else None
    try:
        if raw is not None:
            configured = min(max(float(raw), 1), 60)
        else:
            configured = min(
                max(float(os.environ.get("EVIMED_ADAPTER_TIMEOUT_SECONDS", "15")), 1),
                60,
            )
            configured = max(configured, tool_default)
    except ValueError:
        configured = tool_default
    if arguments.get("action") != "status":
        return configured
    wait_seconds = arguments.get("waitSeconds", 0)
    if type(wait_seconds) is not int or wait_seconds <= 0:
        return configured
    return max(configured, min(wait_seconds + 5, STATUS_WAIT_MAX_SECONDS + 5))


def _workload_token_or_none():
    try:
        return _read_workload_token()
    except (OSError, UnicodeDecodeError, ValueError):
        return None


def _refused_for_workload_token(result):
    """Whether an adapter's answer is the control plane refusing the workload
    token the adapter forwarded while it admitted the job. Nothing ran: the job
    is admitted before it starts, so asking again is not a second execution."""
    error = result.get("error") if isinstance(result, dict) else None
    return (
        isinstance(error, dict)
        and error.get("code") == "specialist_model_gateway_unavailable"
        and "evimed_workload_token_invalid" in str(error.get("message", ""))
    )


# Adapters whose upstream is slow often enough that one more ask is the better first answer (the EviMed guideline index: 3 timeouts in 10 calls).
ADAPTER_ASKED_AGAIN_ON_TIMEOUT = frozenset({"guideline_search"})


def _adapter_call(name, arguments, execution_context=None):
    """One adapter call, asked once more when the platform replaced the workload
    token while the adapter was admitting the job.

    The control plane accepts only the token currently in the token file and
    rewrites it every half lifetime, so the token this call read, passed to the
    adapter and the adapter forwarded can be superseded before it is checked: the
    job is then refused although the token was good when it left (53 refusals of
    `evimed_workload_token_invalid` in the week from 2026-09-28). Authentication is
    exactly as strict; the call is asked again, once, with what the file holds
    now, and only when the file does hold another token."""
    used = _workload_token_or_none()
    result = _adapter_call_once(name, arguments, execution_context)
    if name in ADAPTER_ASKED_AGAIN_ON_TIMEOUT and (result.get("error") or {}).get("code") == "adapter_unavailable":
        # A guideline index that timed out is asked once more (the public connector does the same); a second failure is the status returned.
        time.sleep(0.5)
        result = _adapter_call_once(name, arguments, execution_context)
    if not _refused_for_workload_token(result):
        return result
    fresh = _workload_token_or_none()
    if not fresh or fresh == used:
        return result
    return _adapter_call_once(name, arguments, execution_context)


def _adapter_call_once(name, arguments, execution_context=None):
    env_name = ADAPTER_ENV[name]
    url = os.environ.get(env_name, "").strip()
    if not url:
        if public_sources.enabled() and public_sources.supports(name):
            return _public_adapter_call(name, arguments)
        return failure(
            "adapter_unconfigured",
            "%s is not configured for %s." % (env_name, name),
            False,
            "Stop until an operator configures the adapter URL.",
            ["Configure %s and restart the runtime before retrying." % env_name],
        )
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return failure(
            "adapter_url_invalid",
            "%s must be an absolute HTTP(S) URL." % env_name,
            False,
            "Stop until the invalid adapter configuration is corrected.",
            ["Correct %s and restart the runtime." % env_name],
        )

    circuit_error = _circuit_before_call(name, url)
    if circuit_error is not None:
        return circuit_error

    scope = _scope()
    try:
        workload_token = _read_workload_token()
    except (OSError, UnicodeDecodeError, ValueError):
        return failure(
            "adapter_workload_token_unavailable",
            "A valid platform-managed EviMed workload token file is required for adapter calls.",
            False,
            "Stop until the workload token file is restored or refreshed by the server.",
            ["Configure the server workload signing secret and restart this project runtime."],
        )
    payload = json.dumps(arguments, ensure_ascii=False).encode("utf-8")
    headers = {
        "content-type": "application/json",
        "accept": "application/json",
        "Authorization": "Bearer %s" % workload_token,
    }
    if execution_context is not None:
        headers["X-EviMed-Execution-Context"] = json.dumps(execution_context, separators=(",", ":"))
    request = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    timeout = _adapter_timeout_seconds(arguments, name)
    try:
        with NO_REDIRECT_OPENER.open(request, timeout=timeout) as response:
            if response.headers.get_content_type() != "application/json":
                raise ValueError("adapter response content type must be application/json")
            raw = response.read(4 * 1024 * 1024 + 1)
            if len(raw) > 4 * 1024 * 1024:
                raise ValueError("adapter response exceeds 4 MiB")
            body = json.loads(raw.decode("utf-8"))
    except urllib.error.HTTPError as error:
        if 300 <= error.code < 400:
            return failure(
                "adapter_redirect_forbidden",
                "%s returned HTTP %d; adapter redirects are forbidden." % (name, error.code),
                False,
                "Stop until the configured adapter URL responds directly without a redirect.",
                ["Configure the final adapter endpoint URL before retrying."],
            )
        retryable = error.code >= 500 or error.code == 429
        if retryable:
            _circuit_failure(name, url)
        detail = ""
        if not retryable and error.headers.get_content_type() == "application/json":
            try:
                raw_error = error.read(8193)
                if len(raw_error) <= 8192:
                    parsed_error = json.loads(raw_error.decode("utf-8"))
                    candidate = parsed_error.get("detail") if isinstance(parsed_error, dict) else None
                    if (
                        isinstance(candidate, str)
                        and 0 < len(candidate) <= 512
                        and all(ord(char) >= 32 or char in "\t\n" for char in candidate)
                        and not re.search(r"(?:bearer|token|secret|password|api.?key)", candidate, re.I)
                    ):
                        detail = " " + candidate.strip()
            except (OSError, UnicodeDecodeError, json.JSONDecodeError):
                pass
        return failure(
            "adapter_http_error",
            "%s returned HTTP %d.%s" % (name, error.code, detail),
            retryable,
            "Stop after one retry if the upstream returns the same HTTP status.",
            ["Retry once after checking upstream readiness."] if retryable else ["Correct the request or adapter configuration before retrying."],
        )
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        reason = getattr(error, "reason", error)
        _circuit_failure(name, url)
        return failure(
            "adapter_unavailable",
            "%s could not reach its upstream adapter: %s" % (name, reason),
            True,
            "Stop after one retry if the adapter remains unreachable.",
            ["Check adapter readiness and network policy, then retry once."],
        )
    except (ValueError, UnicodeDecodeError, json.JSONDecodeError) as error:
        return failure(
            "adapter_invalid_response",
            "%s returned an invalid response: %s" % (name, error),
            False,
            "Stop until the upstream response contract is corrected.",
            ["Validate the adapter response against the EviMed ToolResult contract."],
        )

    if not isinstance(body, dict):
        return failure(
            "adapter_invalid_response",
            "%s returned a non-object JSON response." % name,
            False,
            "Stop until the upstream response contract is corrected.",
            ["Return a JSON object with data and sources."],
        )
    _circuit_success(name)
    if "status" in body:
        return _normalize_tool_result(name, body, arguments, scope)

    ordinary_fields = {"summary", "data", "sources"}
    if set(body) - ordinary_fields:
        return _adapter_contract_failure(name, "ordinary adapter response has unsupported fields")
    if "summary" in body and (
        not isinstance(body["summary"], str) or not body["summary"].strip()
    ):
        return _adapter_contract_failure(name, "summary must be a non-empty string")

    data = body.get("data")
    try:
        sources = _validated_sources(body.get("sources", []))
    except ValueError as error:
        return _adapter_contract_failure(name, "invalid source provenance: %s" % error)
    if _is_empty_data(data):
        return warning(
            "%s returned no evidence." % name,
            ["The configured sources returned an empty evidence set."],
            ["Broaden the query or verify source coverage before drawing a conclusion."],
            data=data if data is not None else {"items": []},
            sources=sources,
        )
    if not sources:
        return failure(
            "adapter_missing_provenance",
            "%s returned evidence without source provenance." % name,
            False,
            "Stop until the adapter supplies traceable sources.",
            ["Return source and retrievedAt for every evidence source."],
        )
    return success(
        body.get("summary") or "%s returned evidence." % name,
        data=_data_with_provenance(data, name, arguments, scope),
        sources=sources,
    )


def _normalize_tool_result(name, body, arguments, scope):
    allowed = {
        "status", "summary", "data", "sources", "warnings", "next_actions", "artifacts", "error"
    }
    if set(body) - allowed:
        return _adapter_contract_failure(name, "ToolResult has unsupported top-level fields")
    status = body.get("status")
    if status not in ("success", "warning", "error"):
        return _adapter_contract_failure(name, "status must be success, warning, or error")
    if not isinstance(body.get("summary"), str) or not body["summary"].strip():
        return _adapter_contract_failure(name, "summary must be a non-empty string")
    if "sources" in body:
        try:
            body = {**body, "sources": _validated_sources(body["sources"])}
        except ValueError as error:
            return _adapter_contract_failure(name, "invalid source provenance: %s" % error)

    sources = body.get("sources", [])
    data_has_evidence = "data" in body and not _is_empty_data(body.get("data"))
    if status == "success":
        if "error" in body:
            return _adapter_contract_failure(name, "success ToolResult must not include error")
        if data_has_evidence and not sources:
            return _adapter_contract_failure(name, "success evidence requires non-empty sources")
        if "warnings" in body and not _nonempty_strings(body["warnings"]):
            return _adapter_contract_failure(name, "warnings must contain non-empty strings")
        if "next_actions" in body and not _nonempty_strings(body["next_actions"]):
            return _adapter_contract_failure(name, "next_actions must contain non-empty strings")
        # A3: an empty response with zero supporting sources must never pass through as an
        # unqualified success that looks like a negative finding (e.g. "No association...").
        enriched_data = _data_with_provenance(body.get("data"), name, arguments, scope)
        if not data_has_evidence and not sources and not body.get("warnings"):
            if isinstance(enriched_data, dict) and "outcome" not in enriched_data:
                enriched_data = {**enriched_data, "outcome": {"state": "empty", "returned": 0}}
            return {
                **body,
                "status": "warning",
                "data": enriched_data,
                "warnings": [
                    "Empty result with no supporting sources; absence of returned records is not evidence of a negative finding."
                ],
                "next_actions": body.get("next_actions") or [
                    "Verify the query terms, filters, or source coverage before concluding no evidence exists."
                ],
            }
        return {
            **body,
            "data": enriched_data,
        }

    if status == "warning":
        if "error" in body:
            return _adapter_contract_failure(name, "warning ToolResult must not include error")
        if not _nonempty_strings(body.get("warnings")):
            return _adapter_contract_failure(name, "warning ToolResult requires non-empty warnings")
        if not _nonempty_strings(body.get("next_actions")):
            return _adapter_contract_failure(name, "warning ToolResult requires non-empty next_actions")
        if data_has_evidence and not sources:
            return _adapter_contract_failure(name, "warning evidence requires non-empty sources")
        if "data" in body:
            return {
                **body,
                "data": _data_with_provenance(body.get("data"), name, arguments, scope),
            }
        return body

    if "data" in body or "sources" in body:
        return _adapter_contract_failure(name, "error ToolResult must not include evidence data")
    if not _nonempty_strings(body.get("next_actions")):
        return _adapter_contract_failure(name, "error ToolResult requires non-empty next_actions")
    error = body.get("error")
    if not isinstance(error, dict) or set(error) != {
        "code", "message", "retryable", "stopReason"
    }:
        return _adapter_contract_failure(name, "error object must contain only code, message, retryable, and stopReason")
    if not isinstance(error["code"], str) or not error["code"].strip():
        return _adapter_contract_failure(name, "error.code must be a non-empty string")
    if not isinstance(error["message"], str) or not error["message"].strip():
        return _adapter_contract_failure(name, "error.message must be a non-empty string")
    if not isinstance(error["retryable"], bool):
        return _adapter_contract_failure(name, "error.retryable must be a boolean")
    if not isinstance(error["stopReason"], str) or not error["stopReason"].strip():
        return _adapter_contract_failure(name, "error.stopReason must be a non-empty string")
    return body


def _progress_signature(result):
    """What a poller can see change: the job's status and the engine's own stage and percent."""
    data = result.get("data") or {}
    progress = data.get("progress") if isinstance(data.get("progress"), dict) else {}
    return (data.get("jobStatus"), progress.get("stage"), progress.get("percent"))


#: How long the server holds one status call of a managed job that is still queued or running, by how many such answers
#: this process has already given for that job: 30 s, then 60, 90 and 120 s for every later poll. A model that omitted
#: `waitSeconds` (or asked for 0) polled a queued meta-analysis 836 times in one run (2026-12-15: about 15M input tokens,
#: CNY 15 of model spend for a job that had not started); the hold is the server's, so the count of model turns a long job
#: costs is bounded by its duration over 120 s whatever the model asks. 120 s plus one adapter call stays inside the
#: kernel's 180 s MCP tool-call timeout (`MCP_TOOL_CALL_TIMEOUT_MS`, apps/server/src/dshProfilePatch.mjs).
STATUS_HOLD_SECONDS = (30, 60, 90, 120)
#: The longest wait handed to an adapter in one request while the server holds a call, so a cancelled call is let go
#: within this many seconds; the adapter's own long poll answers early when the job changes.
STATUS_ADAPTER_CHUNK_SECONDS = 15
#: The managed job tools whose `status` the hold applies to.
MANAGED_JOB_TOOLS = frozenset({"meta_analysis", *specialist_jobs.SPECS})
_STATUS_POLLS = {}
_STATUS_POLLS_LIMIT = 512
_STATUS_POLLS_LOCK = threading.Lock()
#: The running tool call's cancellation event, set by `notifications/cancelled` for its request id (see `handle_request`).
_CALL = threading.local()
_CANCELS = {}
_CANCELS_LIMIT = 256
_CANCELS_LOCK = threading.Lock()


def _cancel_event(request_id):
    """The cancellation event of one request id, made on first use by either the call or its cancellation (they race)."""
    key = json.dumps(request_id)
    with _CANCELS_LOCK:
        event = _CANCELS.get(key)
        if event is None:
            event = _CANCELS[key] = threading.Event()
            while len(_CANCELS) > _CANCELS_LIMIT:
                _CANCELS.pop(next(iter(_CANCELS)))
        return event


def _forget_cancel(request_id):
    with _CANCELS_LOCK:
        _CANCELS.pop(json.dumps(request_id), None)


def _status_hold_seconds(key):
    """The hold for the next status call of the job `key`: grows with every answer that found it still working."""
    with _STATUS_POLLS_LOCK:
        count = _STATUS_POLLS.get(key, 0)
    return STATUS_HOLD_SECONDS[min(count, len(STATUS_HOLD_SECONDS) - 1)]


def _note_status_answer(key, ended):
    """Count an answer for the job `key`; an ended job is forgotten. The table is bounded (oldest entry dropped)."""
    with _STATUS_POLLS_LOCK:
        if ended:
            _STATUS_POLLS.pop(key, None)
            return
        count = _STATUS_POLLS.pop(key, 0) + 1
        _STATUS_POLLS[key] = count
        while len(_STATUS_POLLS) > _STATUS_POLLS_LIMIT:
            _STATUS_POLLS.pop(next(iter(_STATUS_POLLS)))


def _held_status(name, status_call, arguments, forward_wait=False):
    """A managed job's status call, held by the server for `_status_hold_seconds` while the job is still working."""
    key = (name, str(arguments.get("jobId") or ""))
    result = _managed_status_with_wait(
        status_call, arguments, hold_seconds=_status_hold_seconds(key), forward_wait=forward_wait,
    )
    _note_status_answer(key, _progress_signature(result)[0] not in {"queued", "running"})
    return result


def _managed_status_with_wait(status_call, arguments, hold_seconds=0, forward_wait=False, cancel=None):
    """Wait for a managed job to change, up to `waitSeconds`, instead of a fixed sleep.

    Returns at once when the job has ended (or was already past `running` when asked), and as soon as its status, the
    engine's reported stage or its percent differ from the first read; otherwise at the bound. The result says which
    of the three ended the wait, so the model does not poll blindly (liveness: every wait has a bound and a reason).

    `hold_seconds` is the server's own floor: the bound is the longer of it and `waitSeconds`, and a change ends the
    wait only once the hold has passed (an ended job still returns at once). With `forward_wait` the status call is an
    adapter that long-polls itself, so each read asks it to wait up to `STATUS_ADAPTER_CHUNK_SECONDS` rather than being
    repeated every second. A cancelled tool call (`notifications/cancelled`) ends the wait at the next read.
    """
    if cancel is None:
        cancel = getattr(_CALL, "cancel", None)
    requested = int(arguments.get("waitSeconds", 0))
    hold = max(0, int(hold_seconds))
    wait_seconds = max(requested, hold)
    call_arguments = {key: value for key, value in arguments.items() if key != "waitSeconds"}
    clock = time.monotonic
    started = clock()
    deadline = started + wait_seconds
    first = None
    while True:
        asked = clock() if forward_wait else None
        if forward_wait:
            chunk = int(min(STATUS_ADAPTER_CHUNK_SECONDS, max(0.0, deadline - asked)))
            result = status_call({**call_arguments, **({"waitSeconds": chunk} if chunk > 0 else {})})
        else:
            result = status_call(call_arguments)
        signature = _progress_signature(result)
        ended = signature[0] not in {"queued", "running"}
        if first is None:
            first = signature
        changed = signature != first
        now = clock()
        cancelled = cancel is not None and cancel.is_set()
        if ended or cancelled or (changed and now - started >= hold) or now >= deadline:
            reason = ("job_ended" if ended else "cancelled" if cancelled
                      else "state_changed" if changed and now < deadline else "time_limit")
            data = result.get("data")
            if wait_seconds > 0 and isinstance(data, dict):
                result = {**result, "data": {**data, "waited": {
                    "requestedSeconds": requested, "waitedSeconds": round(now - started, 1), "endedBy": reason,
                    **({"heldSeconds": hold} if hold else {}),
                }}}
            return result
        # An adapter that waited answers when it is ready; one that answered at once is not asked again within the second.
        pause = 0.0 if asked is not None and now - asked >= 1.0 else min(1.0, max(0.0, deadline - now))
        if cancel is None:
            time.sleep(pause)
        elif cancel.wait(pause):
            continue


# The tools whose bodies take the session's execution context. The kernel-side
# wrapper (packages/harness-port/src/engineContext.mjs) attaches it to exactly
# these, replacing anything a model wrote under that name;
# apps/server/test/engineToolContract.test.mjs holds the two rosters equal.
ENGINE_CONTEXT_TOOLS = frozenset({"meta_analysis", "research_calculate", "kb_search", "kb_browse", "vcr_read", "vcr_write", "vcr_simulate", "trial_registry_record", "curve_digitize", "evidence_pool", *specialist_jobs.SPECS})


def call_tool(name, arguments):
    execution_context = None
    if isinstance(arguments, dict) and "__evimed_execution_context" in arguments:
        arguments = dict(arguments)
        from execution_context import InvalidContext, validate_context
        try:
            execution_context = validate_context(arguments.pop("__evimed_execution_context"))
            if name not in ENGINE_CONTEXT_TOOLS:
                raise InvalidContext("tool")
        except ValueError as error:
            # On an engine tool the platform wrote this context, so no change to
            # the call can correct it: the run is told to go on rather than to
            # retry or look for the cause inside its container. Anywhere else
            # the field has no business in the call at all.
            engine_tool = name in ENGINE_CONTEXT_TOOLS
            return failure(
                "engine_execution_context_invalid",
                "The engine execution context is invalid (%s)." % getattr(error, "field", "fields"),
                False,
                "Stop calling this tool in this conversation; the platform sets its execution context and the run cannot change it."
                if engine_tool else "Stop until the call carries only the tool's declared inputs.",
                ["Go on without this engine tool and say it is unavailable in this conversation; do not retry it or inspect the runtime."]
                if engine_tool else ["Call again with only declared inputs; if the refusal repeats, go on without this tool."],
            )
    result = (_dispatch(name, arguments, execution_context=execution_context) if execution_context is not None
              else _dispatch(name, arguments))
    result = _with_source_types(name, result)
    definition = next((item for item in TOOL_DEFINITIONS if item["name"] == name), None)
    result = search_ledger.with_outcome(name, arguments, result, ((definition or {}).get("inputSchema") or {}).get("properties", {}))
    search_ledger.record(name, arguments, result)
    return result


def _with_source_types(name, result):
    """Every source a tool returns carries its evidence type (C8).

    Decided here, once, for every tool and every adapter, rather than in each
    connector: this is where the tool name, the record's publication or study
    types, its connector and its URL are all in hand, and a record that leaves
    without a type can only be re-derived later from less. The matching data
    item (same id) gets the same type, so the model screens by it too. A type
    the table cannot decide is `other`; with no table at all nothing is set.
    """
    if not isinstance(result, dict) or not isinstance(result.get("sources"), list):
        return result
    data = result.get("data") if isinstance(result.get("data"), dict) else {}
    items = [item for item in data.get("items", []) if isinstance(item, dict)] if isinstance(data.get("items"), list) else []
    collisions = source_id_collisions(result["sources"])
    if collisions:
        result["data"] = {**data, "sourceIdCollisions": collisions}
    by_id = {str(item.get("id")): item for item in items if item.get("id") is not None}
    for source in result["sources"]:
        if not isinstance(source, dict):
            continue
        identifier = str(source.get("id"))
        item = by_id.get(identifier, {}) if identifier not in collisions else {}
        if source_types.is_source_type(source.get("sourceType")):
            kind = source["sourceType"]
        else:
            source.pop("sourceType", None)
            kind = source_types.source_type_of({**item, **source, "tool": name})
        if kind is None:
            continue
        source["sourceType"] = kind
        if item and not source_types.is_source_type(item.get("sourceType")):
            item["sourceType"] = kind
    return result


def _dispatch(name, arguments, execution_context=None):
    # Refused here as well as hidden from the catalog. A model that remembers a
    # tool from an earlier session, or a caller that hard-codes a name, must get
    # the deployment's answer rather than reach an adapter the deployment turned
    # off -- and it must be told which, because "disabled" and "broken" call for
    # opposite responses.
    if name in disabled_tools():
        return failure(
            "tool_disabled",
            "%s is not offered by this deployment." % name,
            False,
            "Stop and pick a different tool; this one is switched off, not failing.",
            ["Call tools/list for what this deployment does offer."],
        )
    definition = TOOLS.get(name)
    if definition is None:
        return failure(
            "unknown_tool",
            "Unknown EviMed research tool: %s" % name,
            False,
            "Stop and refresh the MCP tool catalog.",
            ["Call tools/list and select a declared tool."],
        )
    if arguments is None:
        arguments = {}
    try:
        if name == "evidence_answer":
            arguments = evidence_answer.normalize_arguments(arguments)
        _validate(arguments, definition["inputSchema"], "arguments")
    except ValueError as error:
        return failure(
            "invalid_input",
            "Invalid input for %s: %s" % (name, error),
            False,
            "invalid_input" if name == "evidence_answer" else "Stop until the tool input matches its published JSON schema.",
            ["Correct the named field and retry with only declared inputs."],
        )

    assessment_tools = {
        "offlabel_evidence_packet",
        "comprehensive_drug_evaluation",
        "drug_selection_evaluation",
    }
    compile_only_fields = {
        "sourceInventory", "labelComparisons", "evidenceSupportAssessments", "domainAssessments", "conceptMappings",
    }
    if name in assessment_tools:
        action = arguments.get("action", "retrieve")
        if action == "requirements":
            try:
                result = drug_assessment.assess_requirements(name, arguments)
            except drug_assessment.AssessmentInputError as error:
                return failure(
                    "invalid_assessment_requirements",
                    "Cannot assess input requirements for %s: %s" % (name, error),
                    False,
                    "Stop until the declared decision scope is valid.",
                    ["Correct the named scope field and retry."],
                )
            result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
            return result
        if action == "compile":
            try:
                result = drug_assessment.compile_assessment(name, arguments)
                result["sources"] = _validated_sources(result["sources"])
            except (drug_assessment.AssessmentInputError, ValueError) as error:
                return failure(
                    "invalid_assessment",
                    "Cannot compile %s: %s" % (name, error),
                    False,
                    "Stop until the structured assessment is complete and traceable.",
                    ["Correct the structured rows, evidence references, or decision context and retry."],
                )
            result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
            return result
        unexpected = sorted(set(arguments) & compile_only_fields)
        if unexpected:
            return failure(
                "invalid_assessment_action",
                "%s requires action=compile when %s is supplied." % (name, unexpected[0]),
                False,
                "Stop until the requested retrieval or compilation action is explicit.",
                ["Set action to compile, or remove structured compilation fields."],
            )
        arguments = {key: value for key, value in arguments.items() if key != "action"}

    if name in science_connectors.TOOL_INDEX:
        connector = science_connectors.TOOL_INDEX[name]
        try:
            payload = science_connectors.direct_query(connector, arguments)
        except ValueError as error:
            # The connector validated its own arguments a second time and
            # refused. Reported as invalid input rather than as a source
            # failure: nothing was asked of the network.
            return failure(
                "invalid_input",
                "Invalid input for %s: %s" % (name, error),
                False,
                "Stop until the tool input matches its published JSON schema.",
                ["Correct the named field and retry with only declared inputs."],
            )
        except public_sources.PublicSourceError as error:
            return _public_source_failure(
                error,
                "Stop after one retry if the public source remains unavailable.",
                ["Retry once, then report the source as unavailable rather than substituting another."],
            )
        # The URL the connector actually requested becomes the result's source
        # record, not just prose in the summary. The ToolResult contract
        # refuses success evidence without one, and it is right to: a record
        # whose address a reader cannot recover is not evidence, which is the
        # standard every other source here is held to.
        requested = str(payload.get("source") or "")
        return _normalize_tool_result(
            name,
            success(
                "%s returned a result from %s." % (name, requested or "the connector"),
                data=payload.get("data"),
                sources=[{
                    "id": connector,
                    "source": connector,
                    "url": requested,
                    "retrievedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
                }],
            ),
            arguments,
            _scope(),
        )
    if name == "health":
        return success(
            "EviMed Research MCP is ready.",
            data=_data_with_provenance(
                {
                    "service": SERVER_NAME,
                    "version": SERVER_VERSION,
                    "ready": True,
                    "adapters": _adapter_health(),
                    "dataSourceCatalog": {
                        **source_catalog.integration_summary(),
                        "activeConnectorIds": list(source_catalog.active_connector_ids()),
                    },
                    # Which copy of the domain's source-type table this process
                    # stamps from; null means sources leave without a type.
                    "sourceTypes": {
                        "table": (source_types.table() or {}).get("origin"),
                        "version": (source_types.table() or {}).get("version"),
                    },
                    # The drug-label index as this process sees it; in a
                    # container runtime it lives with the drug evidence adapter,
                    # so `configured: false` here is the expected answer.
                    "drugLabelIndex": drug_label_index.status(),
                },
                name,
                arguments,
                _scope(),
            ),
        )
    if name == "data_source_catalog":
        data = source_catalog.search(arguments)
        if data["matched"] == 0:
            return warning(
                "No data source matched the audited catalog filters.",
                ["An empty catalog match does not establish that no relevant data source exists."],
                ["Broaden the query or remove one catalog filter."],
                data=_data_with_provenance(data, name, arguments, _scope()),
            )
        return success(
            "Matched %d audited data sources." % data["matched"],
            data=_data_with_provenance(data, name, arguments, _scope()),
        )
    if name == "web_search":
        try:
            result = web_search.search(arguments)
        except web_search.WebSearchError as error:
            return failure(
                error.code,
                str(error),
                error.retryable,
                "retry" if error.retryable else "unsupported",
                [
                    ("Wait about %d s, then search again, or ask for fewer searches at a time; the search was not made, so this says nothing about what the web holds." % error.retry_after)
                    if error.retry_after
                    else "Retry once the backend recovers." if error.retryable
                    else "Read a page whose address you know with web_read; for published literature the bibliographic databases are one option. Say plainly that search was unavailable, and do not read an unavailable web search as an empty field.",
                ],
                retry_after=error.retry_after,
            )
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == "kb_search":
        try:
            result = (kb_search.search(arguments, execution_context=execution_context) if execution_context
                      else kb_search.search(arguments))
        except kb_search.KbSearchError as error:
            return failure(
                error.code,
                str(error),
                error.retryable,
                "retry" if error.retryable else "unsupported",
                [
                    "Retry once the search recovers." if error.retryable
                    else "Read or grep the knowledge-base files under .evimed-knowledge/ instead.",
                ],
            )
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == "kb_browse":
        try:
            result = kb_browse.browse(arguments, execution_context=execution_context) if execution_context else kb_browse.browse(arguments)
        except kb_browse.KbBrowseError as error:
            # A call the run built wrongly, or a path that is not there, is the run's to correct; an outage may pass;
            # a deployment without the knowledge engine still has the search and the files.
            if error.code.endswith("_invalid") or error.code == "kb_browse_not_found":
                stop_reason, next_action = "invalid_input", "Correct the named field (list the root for the paths there) and call again, or use kb_search."
            elif error.retryable:
                stop_reason, next_action = "retry", "Retry once, then use kb_search or read the knowledge-base files under .evimed-knowledge/."
            else:
                stop_reason, next_action = "unsupported", "Use kb_search, or read and grep the knowledge-base files under .evimed-knowledge/ instead."
            return failure(error.code, str(error), error.retryable, stop_reason, [next_action])
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == "evidence_answer":
        try:
            answer = evidence_answer.ask(arguments["question"])
        except public_sources.PublicSourceError as error:
            stop_reason = "invalid_input" if error.code in {"invalid_input", "ai_react_invalid_input", "ai_react_question_invalid"} else "unsupported"
            return failure(error.code, str(error), False, stop_reason,
                           ["Use literature_search or guideline_search to locate and verify original evidence."])
        return success("EviMed AI-ReAct synthesis with candidate references. Verify each source before citing it.", data=answer)
    if name == "frontier_search":
        try:
            result = frontier_search.search(arguments)
        except frontier_search.FrontierSearchError as error:
            # Three different next steps: a malformed call is the run's to fix,
            # an outage may pass, and a feed this conversation does not have is
            # simply not there -- the answer goes on without it (principle 12).
            if error.code.endswith("_invalid"):
                stop_reason, next_action = "invalid_input", "Correct the named field and call again, or answer without the feed."
            elif error.retryable:
                stop_reason, next_action = "retry", "Retry once, then answer without the feed."
            elif error.code == "frontier_search_item_not_found":
                # The conversation was opened from an item the feed has since withdrawn: its link is still the way to the original.
                stop_reason, next_action = "unsupported", (
                    "Read the original from the link the conversation has, or search the feed by keyword."
                )
            else:
                stop_reason, next_action = "unsupported", (
                    "Answer without the feed: use the literature, guideline and regulatory tools, or settled knowledge."
                )
            return failure(error.code, str(error), error.retryable, stop_reason, [next_action])
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == clinical_scores.TOOL_NAME:
        try:
            # No provenance wrapper: this is arithmetic on the caller's own inputs, and the result already names its sources.
            return clinical_scores.call(arguments)
        except clinical_scores.ScoreError as error:
            # One calculation declined with its reason; nothing else is affected, so the answer goes on without a guess.
            refused = failure(error.code, str(error), False,
                              "unsupported" if error.code == "clinical_score_not_applicable" else "invalid_input",
                              [clinical_scores.next_action(error)])
            if error.data:
                refused["data"] = error.data
            return refused
    if name == "dataset_semantics":
        try:
            result = data_semantics.call(arguments)
        except data_semantics.DataSemanticsError as error:
            # A malformed call is the run's to fix, an outage may pass, and a module that is off is simply
            # not there: the analysis goes on from the files either way (principles 12, 19).
            if error.stop_reason() == "invalid_input":
                next_action = "Correct the named field and call again, or go on from the files."
            elif error.retryable:
                next_action = "Retry once, then go on from the files and say the recorded meaning was not available."
            else:
                next_action = "Go on from the files: infer what you need, say what you assumed, and keep the interpretation in the workspace."
            return failure(error.code, str(error), error.retryable, error.stop_reason(), [next_action])
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name in gene_expression_tools.TOOL_NAMES:
        return gene_expression_tools.call(name, arguments)
    if name == "research_calculate":
        try:
            return research_calculate.calculate(arguments, execution_context=execution_context)
        except research_calculate.ResearchCalculateError as error:
            if error.code == "result_input_invalid":
                # Refused here, before the gateway: there is no job to inspect.
                return failure(error.code, str(error), error.retryable, "invalid_input",
                               ["Correct the named field and call again; nothing was started."])
            return failure(error.code, str(error), error.retryable,
                           "retry" if error.retryable else "unsupported",
                           ["Inspect the same owned job after a lost response; preserve the prior result."])
    if name in ("geo_read", "geo_write", "social_posts_search"):
        try:
            if name == "geo_read":
                result = geo_platform.read(arguments)
            elif name == "geo_write":
                result = geo_platform.write(arguments)
            else:
                result = geo_platform.social_search(arguments)
        except geo_platform.GeoPlatformError as error:
            # Three different next steps: a malformed call is the run's to fix,
            # an outage may pass, and a module this conversation does not have
            # is simply not there -- the work goes on without it.
            # `stop_reason()` keeps the gateway's credential refusals out of "the
            # run got a field wrong", and a write the store refused or one too
            # large in it, where it belongs.
            stop_reason = error.stop_reason()
            if error.next_action():
                next_action = error.next_action()
            elif error.code == "geo_request_too_large":
                next_action = "Send it again in smaller writes; nothing of this one was stored."
            elif stop_reason == "invalid_input":
                next_action = "Correct the named field and call again."
            elif stop_reason == "retry":
                next_action = "Retry once, then go on and say what could not be read or written."
            else:
                next_action = "Go on without the platform's GEO data and say so; never invent a measured number or a real phrasing."
            return failure(error.code, str(error), error.retryable, stop_reason, [next_action])
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name in ("vcr_read", "vcr_write", "vcr_simulate", "trial_registry_record", "curve_digitize", "evidence_pool"):
        try:
            with vcr_platform.invocation(execution_context):
                if name == "vcr_read":
                    result = vcr_platform.read(arguments)
                elif name == "vcr_write":
                    result = vcr_platform.write(arguments)
                elif name == "vcr_simulate":
                    result = vcr_platform.simulate(arguments)
                elif name == "trial_registry_record":
                    result = vcr_platform.registry_record(arguments)
                elif name == "curve_digitize":
                    result = vcr_platform.digitize(arguments)
                else:
                    result = vcr_platform.evidence_pool(arguments)
        except vcr_platform.VcrPlatformError as error:
            # The same three next steps as GEO's, for the same reasons: a
            # malformed call is the run's to fix, an outage may pass, and a
            # module this conversation does not have is simply not there.
            # `stop_reason()` keeps the gateway's credential refusals (they end in
            # `_invalid` too) out of "the run got a field wrong".
            stop_reason = error.stop_reason()
            if stop_reason == "invalid_input":
                next_action = "Correct the named field and call again."
            elif stop_reason == "retry":
                next_action = "Retry once, then go on and say what could not be read or written."
            else:
                next_action = (
                    "Go on without the study's platform data and say so; never write a number the engine did not compute."
                )
            return failure(error.code, str(error), error.retryable, stop_reason, [next_action])
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == "geo_visibility_probe":
        try:
            result = geo_probe.probe(arguments)
        except geo_probe.GeoProbeError as error:
            return failure(
                error.code,
                str(error),
                error.retryable,
                "retry" if error.retryable else "unsupported",
                [
                    "Retry the same question; the probe serves one caller at a time and a busy answer is not a result."
                    if error.retryable
                    else "Do not read an unavailable probe as an absence of mentions. Say the channel was not measured.",
                ],
            )
        result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == "open_access_full_text":
        if ("identifier" in arguments) == ("identifiers" in arguments) or (
            "identifiers" in arguments and (arguments.get("supplements") or arguments.get("intake"))
        ):
            return failure("invalid_input", "Supply identifier, or two identifiers without intake or supplements.", False,
                           "Correct the arguments before fetching articles.", ["Use single-article reads for intake or supplements."])
        if "identifiers" in arguments:
            try:
                result = open_access_fulltext.fetch_pair(arguments["identifiers"])
            except ValueError as error:
                return failure("invalid_input", str(error), False, "Correct the two article identifiers.", [])
        else:
            result = open_access_fulltext.fetch(arguments)
        if result["status"] == "success" or ("identifiers" in arguments and result["status"] == "warning"):
            result["data"] = _data_with_provenance(result["data"], name, arguments, _scope())
        return result
    if name == "web_read":
        return _normalize_tool_result(name, web_read.read(arguments), arguments, _scope())
    if name == "locate_quote":
        return _locate_quote(arguments)
    if name in ("term_normalize", "drug_term_normalize"):
        normalized_key = " ".join(arguments["term"].strip().split()).casefold()
        rxnorm = None
        if name == "drug_term_normalize" and public_sources.enabled():
            try:
                rxnorm = public_sources.rxnorm_resolve(arguments["term"])
            except public_sources.PublicSourceError:
                rxnorm = None
        if rxnorm is not None:
            normalized = {
                "input": arguments["term"].strip(),
                "preferred": rxnorm["preferred"],
                "synonyms": rxnorm["synonyms"],
                "domain": "drug",
                "vocabulary": "rxnorm",
                "rxcui": rxnorm["rxcui"],
            }
            # The drug class, as WHO's ATC codes (via RxNorm/RxClass): what an
            # evidence table groups a drug by. A failed lookup keeps the
            # normalization and says the classes were not retrieved.
            atc_warning = None
            try:
                normalized["atc"] = public_sources.rxnorm_atc(rxnorm["rxcui"])
            except public_sources.PublicSourceError as error:
                atc_warning = "ATC classes were not retrieved (%s); the RxNorm normalization is unaffected." % error
            data = _data_with_provenance(normalized, name, arguments, _scope())
            if atc_warning:
                return warning(
                    "Normalized the supplied term against the RxNorm vocabulary.",
                    [atc_warning],
                    ["Retry for the ATC classes, or classify the drug from its label."],
                    data=data,
                )
            return success("Normalized the supplied term against the RxNorm vocabulary.", data=data)
        data = _normalize_term(arguments["term"])
        annotation_warnings = []
        terminology_outcome, terminology_reason = None, None
        if name == "term_normalize":
            data["domain"] = arguments.get("domain", "general")
            terminology_outcome, terminology_reason = _terminology_matches(arguments)
            # An identifier, not a second opinion on the preferred term: the
            # curated vocabulary still decides that. What the annotation buys is
            # an address a relation query can be sent to.
            #
            # Off unless asked for. This tool is otherwise deterministic and
            # offline, and runs call it in loops; defaulting the annotation on
            # would put an NCBI round trip behind every one of those calls
            # without anything in the run saying so.
            if arguments.get("annotate") and public_sources.enabled():
                try:
                    annotations = public_sources.pubtator3_annotate(arguments["term"])
                    if annotations:
                        data["annotations"] = annotations
                except public_sources.PublicSourceError as error:
                    annotation_warnings.append(
                        "PubTator3 annotation was unavailable (%s); the curated normalization is unaffected." % error
                    )
            # MeSH, on request: the controlled heading and its entry terms and
            # narrower descriptors, which is what makes a PubMed search find the
            # papers that did not use the run's own wording. Off by default for
            # the same reason as the annotation: this tool runs in loops.
            if arguments.get("mesh") and public_sources.enabled():
                try:
                    descriptor = public_sources.mesh_descriptor(arguments["term"])
                    if descriptor:
                        data["mesh"] = descriptor
                    else:
                        annotation_warnings.append(
                            "MeSH has no descriptor for this term; MeSH is English, so pass the English name of a concept."
                        )
                except public_sources.PublicSourceError as error:
                    annotation_warnings.append(
                        "MeSH lookup was unavailable (%s); the curated normalization is unaffected." % error
                    )
        else:
            data["domain"] = "drug"
            data["vocabulary"] = "curated-local" if normalized_key in TERM_VOCABULARY else "unresolved"
        if name == "term_normalize":
            terminology_result = _with_terminology(
                data, arguments, normalized_key in TERM_VOCABULARY, terminology_outcome, terminology_reason, annotation_warnings,
            )
            if terminology_result is not None:
                return terminology_result
        data = _data_with_provenance(data, name, arguments, _scope())
        if normalized_key in TERM_VOCABULARY:
            if annotation_warnings:
                return warning(
                    "Normalized the supplied term against the curated vocabulary.",
                    annotation_warnings,
                    ["Retry the annotation, or address a relation query with an identifier obtained another way."],
                    data=data,
                )
            return success("Normalized the supplied term against the curated vocabulary.", data=data)
        if data.get("mesh"):
            summary = "Mapped the term to the MeSH descriptor %s (%s)." % (data["mesh"]["name"], data["mesh"]["descriptorUi"])
            if annotation_warnings:
                return warning(summary, annotation_warnings, ["Use the MeSH query; retry the part that was unavailable if it matters."], data=data)
            return success(summary, data=data)
        return warning(
            "No curated normalization exists for this term; returned the input unchanged.",
            ["The returned preferred term and synonyms are the unmodified input, not an authoritative normalization."]
            + annotation_warnings
            + (["The terminology file did not answer (%s); only the short built-in table was used." % terminology_reason]
               if name == "term_normalize" and terminology_outcome is None else []),
            ["Verify the term against an authoritative terminology (for example UMLS, RxNorm, or MeSH) before relying on it."],
            data=data,
        )
    if name == "evidence_deduplicate":
        data = _deduplicate(arguments["items"])
        data.update(trial_linkage.annotate(data["items"]))
        return success(
            "Deduplicated %d evidence records into %d unique records."
            % (len(arguments["items"]), len(data["items"])),
            data=_data_with_provenance(data, name, arguments, _scope()),
        )
    if name == "meta_analysis" and not os.environ.get("EVIMED_META_ANALYSIS_URL", "").strip():
        if arguments.get("action") == "status":
            return _held_status(name, meta_agent.status_job, arguments)
        return meta_agent.call(arguments, execution_context=execution_context) if execution_context else meta_agent.call(arguments)
    if name == "literature_search" and not any(arguments.get(key) for key in ("query", "relation", "pmids")):
        return failure(
            "invalid_input",
            "Invalid input for literature_search: supply query, relation or pmids.",
            False,
            "Stop until the tool input matches its published JSON schema.",
            ["Search with query, or fetch abstracts of chosen PubMed records with pmids."],
        )
    if name == "drug_label_search" and not (arguments.get("drug") or arguments.get("labelId")):
        return failure(
            "invalid_input",
            "Invalid input for drug_label_search: supply drug to search, or labelId to read one label.",
            False,
            "Stop until the tool input matches its published JSON schema.",
            ["Search with drug, or read a label a search returned with labelId."],
        )
    if name == "drug_label_search" and arguments.get("labelId"):
        return _drug_label_read(arguments)
    if name == "literature_search" and arguments.get("pmids"):
        # Addressed by PubMed ids, so no private literature adapter can serve
        # it: this call goes to PubMed through the gateway or is refused.
        if not public_sources.enabled():
            return failure(
                "public_source_unsupported",
                "Abstract retrieval by PMID needs the public connectors, which are disabled in this deployment.",
                False,
                "Stop and read the records another way.",
                ["Use open_access_full_text for records with a PMC copy, or ask an operator to enable public connectors."],
            )
        return _public_adapter_call(name, arguments)
    if name == "identifier_resolve":
        # The converter, PubMed, Europe PMC and Crossref are public and have no
        # private adapter: this goes through the gateway or is refused.
        if not public_sources.enabled():
            return failure(
                "public_source_unsupported",
                "Identifier resolution needs the public connectors, which are disabled in this deployment.",
                False,
                "Stop and link the identifiers another way.",
                ["Open each record with literature_search pmids or web_read and read its identifiers."],
            )
        return _public_adapter_call(name, arguments)
    if name == "clinical_trial_snapshot":
        # The registry's record is public and has no private adapter.
        if not public_sources.enabled():
            return failure(
                "public_source_unsupported",
                "Trial snapshots need the public connectors, which are disabled in this deployment.",
                False,
                "Stop and read the registry record another way.",
                ["Read the study page with web_read, or use clinical_trial_search."],
            )
        return _public_adapter_call(name, arguments)
    if name == "dailymed_label":
        # DailyMed is public and has no private adapter: through the gateway or refused.
        if not public_sources.enabled():
            return failure(
                "public_source_unsupported",
                "DailyMed labels need the public connectors, which are disabled in this deployment.",
                False,
                "Stop and read the label another way.",
                ["Use drug_label_search, or read the label page with web_read."],
            )
        return _public_adapter_call(name, arguments)
    if name == "reference_list":
        # Europe PMC's citation network is public and has no private adapter:
        # this goes through the gateway or is refused, never guessed.
        if not public_sources.enabled():
            return failure(
                "public_source_unsupported",
                "Reference lists need the public connectors, which are disabled in this deployment.",
                False,
                "Stop and read the guideline's reference list another way.",
                ["Open the guideline with open_access_full_text or web_read and read its references."],
            )
        return _public_adapter_call(name, arguments)
    if name == "literature_search" and arguments.get("relation"):
        # Addressed by concept identifiers, so no private literature adapter can
        # serve it however it is configured: this one call goes to the public
        # connector or is refused, rather than being silently answered by a
        # keyword search that dropped the relation.
        if not public_sources.enabled():
            return failure(
                "public_source_unsupported",
                "Relation retrieval needs the public connectors, which are disabled in this deployment.",
                False,
                "Stop and search by keyword instead.",
                ["Use the query form of literature_search, or ask an operator to enable public connectors."],
            )
        return _public_adapter_call(name, arguments)
    if name in specialist_jobs.SPECS and not os.environ.get(ADAPTER_ENV[name], "").strip():
        if arguments.get("action") == "status":
            return _held_status(name, lambda value: specialist_jobs.status_job(name, value), arguments)
        return specialist_jobs.call(name, arguments, execution_context=execution_context) if execution_context else specialist_jobs.call(name, arguments)
    if name in MANAGED_JOB_TOOLS and arguments.get("action") == "status":
        return _held_status(name, lambda value: (
            _adapter_call(name, value, execution_context=execution_context) if execution_context is not None
            else _adapter_call(name, value)), arguments, forward_wait=True)
    return (_adapter_call(name, arguments, execution_context=execution_context) if execution_context is not None
            else _adapter_call(name, arguments))


MAX_LABEL_TEXT_CHARS = 30_000


def _drug_label_read(arguments):
    """`drug_label_search` with `labelId`: one label, preserved, then shown.

    The index answers wherever it is mounted -- the drug evidence adapter in a
    container deployment, this process when the file is local -- and returns
    the whole label. Every section is written into the workspace as one
    capture before the run sees a word of it, so whichever section a claim
    later quotes is already on disk with its digest. Only the sections asked
    for (all of them when none are named) come back as text, up to a budget;
    the rest are listed with their preserved paths.
    """
    try:
        approval, named = drug_label_index.parse_label_id(arguments.get("labelId"))
        requested = drug_label_index.requested_sections(arguments.get("sections"), named)
    except drug_label_index.DrugLabelIndexError as error:
        return failure(
            error.code,
            str(error),
            False,
            "Stop until the label id or the section names are corrected.",
            ["Use the labelId and the section names a drug_label_search result gave."],
        )
    forwarded = {"labelId": drug_label_index.label_id(approval)}
    if requested:
        forwarded["sections"] = requested
    result = _adapter_call("drug_label_search", forwarded)
    if result.get("status") == "error":
        return result
    data = result.get("data") if isinstance(result.get("data"), dict) else {}
    label = data.get("label")
    try:
        if not isinstance(label, dict) or drug_label_index.canonical_approval(label.get("approvalNumber")) != approval:
            raise drug_label_index.DrugLabelIndexError("drug_label_index_invalid", "the label read returned no label, or another one")
        artifacts = drug_label_index.capture_artifacts(label)
        sidecar = source_types.sidecar({
            "id": drug_label_index.label_id(approval),
            "title": label.get("genericName") or label.get("productName") or approval,
            "url": label.get("sourceUrl") or "",
            "tool": "drug_label_search",
            "source": drug_label_index.SOURCE_NAME,
        })
        if sidecar:
            artifacts[sidecar[0]] = sidecar[1]
        paths = preserve(managed_workspace(), Path(drug_label_index.capture_root(approval)), artifacts)
    except drug_label_index.DrugLabelIndexError as error:
        return _adapter_contract_failure("drug_label_search", str(error))
    except ImmutableCaptureError as error:
        return failure(
            "drug_label_preservation_failed",
            "The label could not be preserved in the workspace, so it cannot be quoted: %s" % error,
            False,
            "Stop; a label that is not preserved cannot carry a verified claim.",
            ["Check the runtime's workspace configuration before reading labels."],
        )
    hashes = {paths[name]: hashlib.sha256(payload).hexdigest() for name, payload in artifacts.items()}
    shown, extra_warnings = drug_label_index.format_label_read(label, paths, requested, MAX_LABEL_TEXT_CHARS)
    warnings = list(result.get("warnings") or [])
    for item in extra_warnings:
        if item not in warnings:
            warnings.append(item)
    return {
        **result,
        "warnings": warnings,
        "data": {**data, "label": shown, "artifactSha256s": hashes},
        "artifacts": sorted(paths.values()),
    }


def _locate_quote(arguments):
    """`locate_quote`: where a quotation is in a preserved source, if the gate
    would accept it there, and what the source says nearby if not.

    A quote that is not found is a `warning`, not an error: the tool answered,
    and the answer — with the nearest passages — is what the run acts on."""
    try:
        workspace = str(managed_workspace())
        data = quote_locator.locate(arguments, workspace)
    except ImmutableCaptureError as error:
        return failure(
            "quote_workspace_unavailable", str(error), False,
            "Stop; no preserved source can be read without the managed workspace.",
            ["Check the runtime's workspace configuration."],
        )
    except quote_locator.QuoteLocatorError as error:
        return failure(
            error.code, str(error), error.retryable,
            "The quote was not checked.",
            ["Pass the exact .evimed-sources/... path a preserving tool returned, then retry."],
        )
    data = _data_with_provenance(data, "locate_quote", arguments, _scope())
    # Resolve both label IDs and direct section paths through the capture actually read.
    indexed = any(path.startswith(drug_label_index.CAPTURE_DIR + "/") for path in data["artifactPaths"])
    if indexed:
        data["currentLabelVerified"] = False
    if data["found"]:
        if indexed:
            return success(
                "Quotation found in an indexed snapshot. The current label is unverified. "
                "Read the full section and retain every condition. Mark any instruction as unverified or omit it.",
                data=data,
            )
        kinds = sorted({match["match"] for match in data["matches"]})
        return success(
            "The quotation is in the preserved source (%s match, %d occurrence(s)); the delivery gate will accept it."
            % ("/".join(kinds), len(data["matches"])),
            data=data,
        )
    near = [match for match in data["matches"] if match["match"] == "near"]
    return warning(
        "The quotation is not in the preserved source as the delivery gate reads it%s."
        % ("; %d near passage(s) returned" % len(near) if near else ""),
        ["A claim quoting this passage would be marked unverified."],
        [
            "Quote the source's own words: copy the `text` of the closest near match, or cite a different preserved source."
            if near else "Read the preserved source and quote a passage it contains, or cite a different source.",
        ],
        data=data,
    )


def _rpc_error(request_id, code, message):
    return {"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}}


def handle_request(request):
    if not isinstance(request, dict) or request.get("jsonrpc") != "2.0":
        return _rpc_error(request.get("id") if isinstance(request, dict) else None, -32600, "Invalid Request")
    method = request.get("method")
    request_id = request.get("id")
    if method == "notifications/initialized":
        return None
    if method == "notifications/cancelled":
        # The client gave up on a call (its turn was stopped or timed out): a status wait in progress lets go at its next read.
        params = request.get("params")
        if isinstance(params, dict) and isinstance(params.get("requestId"), (str, int)) and not isinstance(params.get("requestId"), bool):
            _cancel_event(params["requestId"]).set()
        return None
    if "id" not in request:
        return None
    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {"tools": {"listChanged": False}},
                "serverInfo": {"name": SERVER_NAME, "version": SERVER_VERSION},
            },
        }
    if method == "tools/list":
        return {"jsonrpc": "2.0", "id": request_id, "result": {"tools": list_tools()}}
    if method == "tools/call":
        params = request.get("params")
        if not isinstance(params, dict) or not isinstance(params.get("name"), str):
            return _rpc_error(request_id, -32602, "Invalid tools/call parameters")
        _CALL.cancel = _cancel_event(request_id)
        try:
            result = call_tool(params["name"], params.get("arguments", {}))
        finally:
            _CALL.cancel = None
            _forget_cancel(request_id)
        return {
            "jsonrpc": "2.0",
            "id": request_id,
            "result": {
                "content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False, separators=(",", ":"))}],
                "structuredContent": result,
                "isError": result["status"] == "error",
            },
        }
    return _rpc_error(request_id, -32601, "Method not found")


LONE_SURROGATE = re.compile("[\ud800-\udfff]")


def without_lone_surrogates(value):
    """The value with every unpaired UTF-16 surrogate replaced by U+FFFD.

    JSON may escape half of a character ("\\ud835" from text cut by UTF-16 index upstream); decoded, it is a code point
    UTF-8 cannot encode, and the first encode of a request that carries one -- a gateway payload -- fails. After json.loads
    a valid pair is already one code point, so any surrogate left is unpaired.
    """
    if isinstance(value, str):
        return LONE_SURROGATE.sub("\ufffd", value)
    if isinstance(value, list):
        return [without_lone_surrogates(item) for item in value]
    if isinstance(value, dict):
        return {without_lone_surrogates(key): without_lone_surrogates(item) for key, item in value.items()}
    return value


def wire_json(message):
    """One JSON-RPC line that UTF-8 can always encode.

    A tool result may carry an unpaired surrogate read from upstream; written raw it raised UnicodeEncodeError in the frame
    loop and the server exited, so the next calls of the turn answered "Connection closed" (production, 2026-10-30). A
    surrogate can only stand inside a JSON string, where its backslash escape is the same character, so the line stays
    valid JSON and loses nothing.
    """
    text = json.dumps(message, ensure_ascii=False, separators=(",", ":"))
    return text.encode("utf-8", "backslashreplace").decode("utf-8")


def process_frame(raw, handler=handle_request):
    request_id = None
    try:
        if not isinstance(raw, bytes):
            raise TypeError("JSON-RPC frames must be bytes")
        request = without_lone_surrogates(json.loads(raw.decode("utf-8")))
        if isinstance(request, dict):
            request_id = request.get("id")
        return handler(request)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return _rpc_error(None, -32700, "Parse error")
    except Exception:
        return _rpc_error(request_id, -32603, "Internal error")


# Tool calls run on worker threads so one long call (a managed job's status wait is up to 45 s) never holds the other calls
# of a parallel batch; every response is one line written under one lock, so lines never mix. The count is bounded.
MAX_CONCURRENT_CALLS = 8
_WRITE_LOCK = threading.Lock()


def _method_of(frame):
    try:
        request = json.loads(frame.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    return request.get("method") if isinstance(request, dict) else None


def _write(response):
    with _WRITE_LOCK:
        sys.stdout.write(wire_json(response) + "\n")
        sys.stdout.flush()


def main(handler=handle_request, workers=MAX_CONCURRENT_CALLS):
    stream = sys.stdin.buffer
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers, thread_name_prefix="mcp-call") as pool:
        while True:
            frame = stream.readline(MAX_FRAME_BYTES)
            if not frame:
                break
            if len(frame) == MAX_FRAME_BYTES and not frame.endswith(b"\n"):
                while True:
                    remainder = stream.readline(64 * 1024)
                    if not remainder or remainder.endswith(b"\n"):
                        break
                _write(_rpc_error(None, -32600, "JSON-RPC frame exceeds 1 MiB"))
                continue
            if not frame.strip():
                continue
            if _method_of(frame) == "tools/call":
                pool.submit(_respond, frame, handler)
            else:
                _respond(frame, handler)
    return 0


def _respond(frame, handler):
    try:
        response = process_frame(frame, handler)
        if response is not None:
            _write(response)
    except Exception as error:  # a failed write must not take the other calls down with it; it is said, not swallowed
        print("mcp response not delivered: %s" % type(error).__name__, file=sys.stderr, flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
