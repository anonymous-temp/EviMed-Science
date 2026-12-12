---
name: deep-research
description: Conduct multi-query, multi-source scientific research with reproducible search records, source inspection, evidence synthesis, and explicit uncertainty.
---

# Deep Research

Use this skill when a question requires more than a short factual answer or a single-source lookup.

## Workflow

1. Decompose the question into the answerable subquestions it needs; when the request gives an outline, decompose each of its sections.
2. Define the evidence hierarchy and inclusion criteria before searching.
3. Vary the query for each major subquestion (synonyms, class names, population and outcome terms) until further variants stop surfacing relevant records.
4. Search more than one source class. For biomedical work, combine literature indexes, guideline sources, and authoritative regulatory or public-health documents.
5. Preserve every query, filter, date, result count, identifier, access level, and screening decision.
6. Deduplicate by DOI, PMID, stable URL, then normalized title.
7. Inspect the most important records beyond title-only metadata. Prefer full text; label abstract-only evidence accurately.
8. Build a source inventory and claim-to-source ledger before drafting.
9. Synthesize agreement, conflict, directness, bias, precision, recency, and applicability. Do not write a source-by-source annotated list as the final analysis.
10. Stop or narrow the conclusion when the evidence cannot support the requested scope.

For an explicitly bounded task, the supplied call budget overrides the broad search expansion above. Count each attempted search or source-read tool invocation, including failures and retries, before making it; returned document counts are separate. When the next call would exceed the budget, stop acquisition and report the evidence gap rather than silently extending the task.

## EviMed tools

Select only relevant tools from the agent's declared contract:

- `mcp__evimed__data_source_catalog`
- `mcp__evimed__biomedical_source_search`
- `mcp__evimed__literature_search`
- `mcp__evimed__guideline_search`
- `mcp__evimed__web_read`
- `mcp__evimed__open_access_full_text`
- `mcp__evimed__evidence_deduplicate`

Search results are discovery records. They do not establish study design, recommendations, effects, or causality unless the returned record exposes the exact supporting content.

## Iterative retrieval

Run retrieval as an explicit search → read → refine → re-search loop:

1. Search with the initial query variants and record every query and result count.
2. Read the most relevant records at the deepest available access level, noting which subquestions remain uncovered.
3. Refine the query from what was read: add newly found synonyms, drug class names, and population or outcome terms, and drop terms that returned only irrelevant records.
4. Re-search with the refined queries and deduplicate against earlier result sets.

Stop a subquestion as soon as a refined query adds no new relevant source, or when what remains uncovered is a gap no reachable source fills; repeating a query that already came back empty is not a further search. Then report what the loop covered and what it could not reach.

## Quality rules

- Let the number of sources follow the scope: a comprehensive review may need hundreds, a narrow question a few.
- Inspect in full every source a conclusion rests on, and more where clinical evidence is heterogeneous.
- Every material factual claim must resolve to a source actually inspected at the required access level.
- Cross-check high-consequence conclusions against more than one independent source.
- Label model synthesis and clinical inference separately from directly reported findings.
- Prefer current authoritative evidence, but retain older landmark evidence when historically or methodologically necessary.
- Report negative or conflicting findings rather than selecting only supportive studies.
- Do not count duplicates, inaccessible records, empty searches, or failed tools as evidence.
- Source quantity never excuses low relevance or incorrect citation metadata.

## Deliverable standard

A form or length the person asked for comes first; a short answer still states its scope, its uncertainty and the sources it rests on. Otherwise the final report includes:

- a concise research question and scope;
- reproducible search and selection methods;
- evidence characteristics and appraisal;
- thematic synthesis;
- conflicts and uncertainty;
- limitations and applicability;
- a complete, consistently formatted reference list;
- supporting search, citation, and provenance artifacts required by the calling specialist.
