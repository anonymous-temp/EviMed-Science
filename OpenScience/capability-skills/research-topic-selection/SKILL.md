---
name: research-topic-selection
description: Run EviMed's evidence-grounded research-topic specialist to identify gaps, contradictions, feasible questions, and a prioritized research agenda.
metadata:
  evimed-agent: research-topic-selection
---

# Research topic selection

Use this skill when a user has a broad biomedical direction and needs concrete,
testable research questions. Topic novelty must be supported by the retrieved
evidence set; absence from a small search is not proof of novelty.

Use `dataset-research-scoping` instead when the user already has a file. That
entry point starts from the data and decides what it can carry; this one starts
from a direction and never touches data.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## The specialist job is an input, not the report

`mcp__evimed__research_topic_selection` runs the topic agent. Its retrieval starts
with the internal evidence service and also queries PubMed for public identifiers
and metadata. Inspect the returned source records and diagnostics: availability,
coverage and failures are response-dependent. The specialist result is a first
map for the wider novelty and feasibility assessment below.

The job gives you a first map. The evidence expansion below is what turns it
into a judgment, and where the two disagree, say so — a candidate the job ranked
highly that the wider search shows was answered in 2024 is a finding.

## When the topics asked for are reviews or Meta-analyses

The specialist job designs primary studies: asked for Meta topics it returned new-trial and real-world designs, took 25 minutes and was discarded (2026-11-02). For systematic-review or Meta topics, do not start it. Go straight to the duplicate check below, and build `research-portfolio.json` and `evidence-records.json` by the fallback shapes under Deliverables, with `research-topic-run.json` saying so: `{"jobStarted": false, "reason": "<one sentence>"}`.

Depth follows the request: 「找几个」 is three to five candidates per direction, each one short — the question, the closest existing work, what is left, how many primary studies a pooling would rest on, and why it is worth doing. No study protocol, timetable or scoring table unless asked for.

## The duplicate check

A candidate is called open only after this, and it is the check that decides what the report says about it. Record each query you ran and its hit count in `evidence-map.md` (a short "Queries" table: source, query as sent, hits, how many were read), so the novelty statement can be re-run by someone else. In one real test (2026-11-02) ten of sixteen claimed gaps did not survive it: the runs had searched PubMed alone, with long queries, four to six records a query, and no registry of reviews.

1. **Short queries.** Two or three core terms, in each language. PubMed needs every word to match and the index ranks by meaning, so a long query finds nothing in one and noise in the other.
2. **Existing reviews.** `mcp__evimed__literature_search` with the core terms and `meta-analysis` (or `articleTypes: ["系统综述/Meta分析"]`). When `data.outcome` says more exist, read on until no new same-topic review appears. "Retrieved 4 of 86" is not a search. Then the same in Chinese with `databases: ["internal"]`, `language: "zh"`.
3. **Registered reviews.** `mcp__evimed__biomedical_source_search` with `source: prospero`: read the titles and statuses. A completed or ongoing registration on the same question is occupied until shown otherwise.
4. **The studies a pooling would rest on.** `mcp__evimed__clinical_trial_search` in all three registries, and the same literature queries limited to trials. Count them by name for the exact population and comparison. A Meta needs at least two comparable studies; name them, and do not count a study from another population to reach the number.
5. **Read before counting.** `queryTermsFound` says which index records hold the words: a record with none may be a translation or may be off topic. An empty or irrelevant result is not a gap, and neither is a source that failed: say so instead.

The report states which sources were actually searched. Before writing that a source was not covered, check `mcp__evimed__data_source_catalog`: `reachedThrough` is the call that reaches it. Embase is reached only in part (CENTRAL's Embase-sourced records and some Embase-linked index records): say that and not "Embase searched"; CNKI, Wanfang, VIP and SinoMed are "searched through the EviMed index", which is not each database's whole holding.

## Execute

Send `action=start` with only the declared analysis inputs; omit `waitSeconds`
on `start` and `capabilities`. Keep the returned `jobId`: it is the only job id
you may write down. Do not substitute a platform run or session id, and do not
claim results the managed job did not compute.

1. Preserve the user's disease, population, intervention or exposure, outcomes,
   available data, methods, and feasibility constraints. State only assumptions
   that do not materially change the direction.
2. Unless the topics asked for are reviews or Meta-analyses (above), call
   `mcp__evimed__research_topic_selection` with `action=capabilities`, start the
   job and record the job id. Read it with `action=status`, that id and
   `waitSeconds=45`: the call returns as soon as the job's state changes, so
   there is nothing to poll on a timer; call again only when one has returned
   with the job still running; the engine's own wall clock ends a job that
   overruns, so keep no call count of your own. Stop at a terminal state, or when `updatedAt` has not moved for 10 minutes,
   and record the state you observed either way.
   Keep `researchDirection` as the original retrieval direction. Pass supplied
   context separately as `availableData` (string, at most 4000 characters),
   `population` and `studySetting` (strings, at most 1000 characters each), and
   `resourceConstraints` (at most 20 nonempty strings, at most 200 characters
   each). Omit unspecified fields; do not stringify arrays/objects, silently
   shorten a brief, or place infrastructure settings into these fields. A data
   description is not permission or confirmation of data access.
3. Run the evidence expansion below **while the job runs** — it is long, and the
   two do not depend on each other. If the job fails or returns nothing usable,
   say so in the reply and in the report's scope section, and write the report
   from the evidence expansion alone, as the fallback below describes; a report
   never stands in for a job that did not run.
4. Keep the evidence landscape, contradictions, candidate gaps, proposed study
   designs, feasibility, risks, and prioritization rationale distinct. A topic
   is not high priority merely because it sounds novel.
5. Do not fabricate search counts, citations, data availability, sample sizes,
   effect assumptions, or publication probability.
6. Use `mcp__evimed__pharmacy_reference_search` only when configured private
   terminology or rule coverage materially informs feasibility, phenotype or
   exposure definition, or data-readiness questions. Private rows are
   institution-specific discovery context, not proof of novelty, prevalence,
   clinical validity, or current guidance; verify material assumptions against
   current authoritative sources.

## What the specialist job returns

Read these from its result and carry them into the report instead of
re-deriving them: the search window and the per-query cap (`evidence-stats.json`
states them: the retrieval is not limited to recent years unless a window is
named); `unsupportedValues`, `malformedPmids`, `placeholders` and
`uncalibratedScores`, which name numbers and identifiers the job could not stand
behind; and its `notices`. Each value the job lists as unsupported is checked
against its source or written as 「待核对」 in the report, with the reason. A job
that ended with `no_traceable_opportunity`, `empty_report` or
`insufficient_grounded_opportunities` found nothing it could trace: say that, and
what was searched. The result also lists `excludedRecords` (what the relevance
judge took out of the evidence, by title) and `relevanceUnjudged` (records it
could not judge): state both in the summary to the person, so a record the
judge removed can be put back by them. A job that ended `llm_analysis_failed`
failed at the model, not at the topic: start it once more with the same request
and report the failure if it repeats.

## Evidence expansion

Before settling on a gap, call `mcp__evimed__research_knowledge_search`
for open problems and conflicting observations. Cite relevant archive matches with study family
counts and links to the quoted sources. Report an empty result or unavailable archive explicitly.

Use the configured MCP tools for evidence expansion. Consult
`mcp__evimed__data_source_catalog` and each response for supported operations,
limits, source provenance and availability. The channels below serve different
questions; use those relevant to the candidate rather than a fixed channel quota.

| Channel | Tool call | What only this one gives you |
|---|---|---|
| PubMed + EviMed index | `mcp__evimed__literature_search`, `databases` left out | MeSH-indexed subject search and publication types, then what only the index holds |
| Chinese literature | `mcp__evimed__literature_search` with `databases: ["internal"]`, `language: "zh"` and Chinese words | CNKI, Wanfang, VIP, SinoMed. Records name their `database` |
| Registered reviews | `mcp__evimed__biomedical_source_search` with `source: prospero` | PROSPERO: reviews planned or in progress, invisible to every literature search |
| Europe PMC | `source: europe-pmc` | **Full-text** search — a method or a limitation stated only in a Discussion section |
| OpenAlex | `source: openalex` | Citation counts, concepts, publication year: how large a topic is and how fast it is moving |
| Semantic Scholar | `source: semantic-scholar` | References and citing works — who built on a paper, and who did not. Rate-limited without a key; retry with backoff |
| Crossref | `source: crossref` | Very recent DOIs, ahead of MEDLINE indexing |
| Preprints | `mcp__evimed__biomedical_source_search` with `source: europe-pmc` and `SRC:PPR` in the query | What is being done right now and is not yet published. `source: biorxiv`/`medrxiv` resolves a DOI you already have — it is a lookup, not a search |
| Full text | `mcp__evimed__open_access_full_text` | The actual Methods and Limitations paragraphs |
| Ongoing studies | `mcp__evimed__clinical_trial_search`: `registry` 1 ClinicalTrials.gov (default), 0 ChiCTR (Chinese words), 2 Cochrane CENTRAL (English words; `source: "Embase"` narrows to its Embase-sourced records) | Registered questions, recruitment state and planned outcomes; a registration is not a completed finding |
| Guidelines | `mcp__evimed__guideline_search`, `mcp__evimed__web_read` | What practice already recommends, and on what evidence grade |
| Drug and gene facts | `source: dailymed` / `openfda` / `rxnorm` / `clinpgx-pharmgkb` | Label text, adverse-event counts, pharmacogenomic annotation |
| Trend analysis | `mcp__evimed__bibliometric_analysis` | Publication-volume curve, author and institution clusters, emergent terms |
| Open web | `mcp__evimed__web_search` | Everything the indexes do not carry — funding calls, conference programmes, society pages, registries, a method a group describes only on its own site |

Do not infer a permanent outage from an old host probe. Inspect current tool
responses; use bounded retries for transient errors and record unavailable
channels as limitations. An unavailable source is not an empty literature.

Check the material actually returned. A title alone cannot support study design,
evidence level, outcomes or effect size. Abstracts support only what they state;
retrieve full text for Methods or Limitations on which the proposed design rests.
Respect limits advertised by the current tool schema rather than assuming a
universal maximum.

Open-web results are discovery leads. Follow material claims to the primary
record and preserve its identifier and URL when available. Official registry,
funder or society pages can document their own records; an unreviewed summary
cannot substitute for the underlying study. Engine coverage varies by response
and language. Record which searches answered and which failed, including both
Chinese and English queries when relevant to the user's population or setting.

Search every candidate direction four ways. A missing axis is what makes an
agenda thin:

1. **Subject** — the direction as the user framed it.
2. **Method** — how a question of this shape is answered: the design, the
   estimator, the reporting guideline. A design without a precedent is a risk
   the user has to be told about.
3. **Comparator** — the published numbers a result would be placed against.
4. **Absence** — what a recent review or a preprint says is still open. This is
   where an unoccupied question actually shows up; nothing else finds it.

## The novelty ledger

Before ruling out a gap, check [what the cited figures and comparisons support](../evidence-numbers/references/comparisons.md).

Every candidate question gets: **what already answers it, at what n, in which
population, published where and when — and what precisely is left.** Three
outcomes, all legitimate, each stated out loud:

- **No direct answer identified in this search** — state the bounded search
  scope, unresolved coverage gaps and closest neighbours. Do not assert that the
  question is unoccupied across the whole field. Keep that same bounded wording
  in the final reply: a missing exact design is not the absence of related local
  studies. Name the closest work and the specific remaining difference.
- **Occupied, but not in this population, setting, or era** — name the closest
  work and the exact axis of difference. Most real papers live here.
- **Answered** — drop it and say so. A direction removed because the field has
  settled it is a finding, not a failure.

"Clinically important" is not a novelty statement. The field agreeing that a
topic matters is the reason it may already be answered.

Count studies, not papers. Two papers that report the same cohort (same
source population, period or sample, shared authors) are one dataset, never
independent replication; a registration whose reworded title asks the same
population, comparison and outcome is the same question. Say which overlap you
found and on what it rests. A registry that was not searched or did not answer
leaves the overlap check open: write that, not "none registered".

Words stay within what the evidence shows: one observational study does not
"settle" a causal question. Describe the estimate and uncertainty even when
the interval includes the null. A claim that this is the only setting where
measurement is possible needs a source. A falsification criterion must be
estimable: excluding the exposed days removes the exposure it would test.
A threshold you set yourself (a minimum
sample, an event count) is labelled the proposal's own with its inputs;
prediction-model validation size is driven by events, not patients.

Check the closest completed work and relevant ongoing or registered studies.
State which endpoints and settings they already cover before proposing a new
question. Separate a proposed hypothesis or method from an established finding;
a registry entry or protocol establishes a planned study, not an observed effect.
If the relevant registry is unavailable, record the unresolved overlap check.

Before specifying designs, fallbacks or rankings, check [estimands, interactions, per-question feasibility and staffing](references/design.md). Decide keep, drop or conditional per question with `scripts/feasibility_matrix.py` (inputs and rule in that reference), and report an evidence-chain figure only as a share with its denominator, never as a completeness score.

## Proportional evidence coverage

Evidence count is a coverage diagnostic, not proof of novelty or a universal
completion threshold. Match search breadth and full-text depth to the claim and
candidate. A rare topic may have few records; a mature topic may require broader
comparison to show that its proposed question has not already been answered.
Record source availability, search scope, closest prior work and unresolved
gaps. Retrieve methods evidence for designs you recommend. Do not pad citations
to meet a count, invent scores or sample sizes, or promote sparse retrieval into
a claim of novelty. Explain feasibility against the supplied resources; mark
missing information and incompatible conditions explicitly.

## Deliverables

Write `research-topic-report.md` with search scope, field map, evidence gaps,
candidate questions, design and data needs, feasibility, risks, prioritization,
and a recommended next step. Each candidate question carries a labelled
`新颖性：` / `Novelty:` line.

Write `evidence-map.md`, one row per work:

```
| Work | Identifier | URL | Channel | Axis | Used for | Full text |
|---|---|---|---|---|---|---|
| Tveit 2020, national TDM audit | PMID 31000417 | https://pubmed.ncbi.nlm.nih.gov/31000417/ | pubmed | comparator | population C/D percentiles for Q1 | yes |
```

`Used for` is the column that keeps this honest: a row that cannot say which
sentence depends on it should not be in the table. Every work a number in the
report comes from has a row here, and a record in `evidence-records.json` with
the id the lookup returned and the abstract or passage the number was read
from, so a cited figure can be traced from the package alone. Every cited work,
not only the job's sweep, gets that record; a work with none is cited without
numbers or not at all.

Every number the report states has one of three origins, and the sentence it is
in says which. A published figure carries the `[n]` of the work it comes from in
the same sentence. A figure from the specialist job is copied as the display
string beside it in the job's own output files (`display` in
`evidence-stats.json`, and beside the M2 keyword centralities) — never
re-derived by hand; rounding is checked, not forbidden. A design choice or
projection (a window, a sample size, an event-count
estimate) is stated as the proposal's own, with its inputs; a sample size or
event count comes from `mcp__evimed__research_calculate` (the `design.` methods),
and where it cannot compute the design the report gives no number and names what
it would need. The independent
review traces every uncited result to the job's outputs, and each one it cannot
find is a finding you answer.

Write `research-topic-run.json` with the terminal job state and exact returned
artifacts. `research-portfolio.json` and `evidence-records.json` are required:
preserve the specialist job's actual files and IDs. If the managed job fails,
build fallback records only from identifiers returned by evidence tools, record
the failed job in the run receipt, and never recreate IDs from report prose.
A fallback uses the job's own shapes, field for field: `research-portfolio.json`
declares `schemaVersion` `"1.0.0"`, `researchDirection`, `researchContext` and
`candidates`; `evidence-records.json` is a top-level JSON array of records, each
with a string `id`; each entry of `candidates` carries `candidateId`, `title`, one
`sourceOpportunityId` (a string, not a list), `supportLevel` (`direct`,
`indirect` or `speculative`), `sourceEvidenceIds` (the record ids it rests on,
at least one), `sourceEvidencePmids` (may be empty) and `gaps` (strings).
Keep each candidate linked to its source
opportunity and evidence IDs, with the supplied researcher context, hypothesis,
study design/estimand, data requirements, falsification, feasibility and novelty
basis. Null fields and `gaps` mean information was not supplied; they are not
permission to invent it: a design field the candidate has no answer for (a short
Meta candidate has no sample size or data requirement) is listed in its `gaps`. Reconcile the companion with any candidate removed or
reframed after evidence expansion, keeping the original lineage and documenting
the reason: a reframed candidate is rewritten in both files, so its title,
`titleEn`, hypothesis and design in `research-portfolio.json` are the report's
reframed question, with the original title kept as `reframedFrom` and the reason
as `reframeReason`; lineage ids stay the original's, and an id the report does
not rely on is not listed.

When a lookup returned an evidence record's publication status, record it:
`publicationStatus` is `active`, `corrected`, `retracted`, or `unknown`, with
`statusCheckedAt` and `statusSource`. Never fill these in by hand to complete the
file. A retracted record may be discussed as excluded context, but cannot support a
recommended candidate.

## Before claiming completion

Run this capability's preflight to verify required paths and mapped citations,
and inspect proportional coverage diagnostics. Review novelty and feasibility
as evidence-based judgments; numeric counts cannot establish them.

```bash
python3 "scripts/preflight.py" --workspace .
```

It is this capability's tooling, not a second delivery gate: fix what it reports
as an issue and assess its advisory warnings. Then submit the package.

Submission runs the delivery gate and the independent scientific reviewer in one
call and answers with both. Repair each finding that applies, and answer every
finding marked 需回应 in the next submission's `responses`: `fixed`, or
`declined` with a one-sentence reason. A submission that changes no file and
only answers is fine. The review reads only `responses`; an answer written in
`revision-notes.md` reaches nobody, and an unanswered finding is shown to the
reader as ignored. The files stay editable for the rest of this conversation
turn — what freezes them is the turn ending — so a finding that arrives with an
acceptance can still be repaired. To hear the reviewer mid-draft instead, call
it yourself:

```
evimed_review_run{deliverableId: "<your deliverable id>"}
```

```
evimed_submit_deliverable{deliverableId: "<your deliverable id>"}
```

The submission answers with the delivery verdict in place. A first submission
that comes back with issues is the normal case, not a failure: fix everything it
lists as 必修 and submit again until it answers `ok`.

## Before delivering: two passes, applied as edits

Both run once on the finished deliverable, in this order. Each returns a list of
flagged sentences, and each flagged sentence is changed in place with the edit
tool: the file is not written out again, because re-emitting a whole report
loses content and costs minutes. The reviewer is a fresh context, never the
writer.

1. **`traceability-review`** — flags every sentence whose citation does not
   resolve, whose number has no source in the artifacts, or whose figure or
   table does not match the code that produced it. Repair those sentences
   before the next pass: humanizing prose around a citation that does not
   resolve only makes the defect read better.
2. **`manuscript-humanize`** — flags the sentences that read as machine-written
   and rewrites only those, with every quotation, number, citation index and
   claim marker byte-identical. Load the language-matched upstream rules it
   names. It is the last thing that touches the document.

Write what changed and why to `revision-notes.md` in this deliverable's
directory. That file is the designated home for revision notes, replies to a
rejection, and process description; the report itself carries none of them, and
no check reads the notes as report prose.

**What the reader gets.** The deliverable is read by a clinician, pharmacist or
reviewer, not by this platform.

- The package's bookkeeping — which acceptance or checklist item is answered
  where, where a number came from, why an item does not apply — goes to
  `revision-notes.md`, never into a section of the deliverable. A statement
  nobody gave you (conflicts of interest, funding, authorship) is not written.
- Nothing about how the run went, in the report or in the reply: no specialist job or parallel work, no gate, submission, review round or limit of this platform. If a limit changes what the reader can rely on, say what they can rely on.
- Say what a field, status or file means, never its name: 「未排序（未提供评分
  细则）」, not `ranking: withheld`. No JSON keys, enum values, job or run ids,
  file paths, or sentences about this deployment, its tools or its routing.
- A count, sum, share or formula result the run makes itself — sources, rows,
  categories, placeholders — is computed by a script over the file that holds
  the items and copied from its output, with its definition beside it; count
  again after the items change. Where a tool does not state how it computed a
  value, say so; never reconstruct the formula.
- Reference entries — title, authors, journal, year, DOI, PMID — are copied
  from the record the retrieval tool returned, never typed from memory.
- Write in the language of the user's request: a brief written in English gets
  an English deliverable.
