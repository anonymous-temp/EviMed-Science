---
name: bibliometric-analysis
description: Run EviMed's managed bibliometric specialist for traceable publication trends, networks, topic evolution, and research-frontier analysis.
metadata:
  evimed-agent: bibliometric-analysis
---

# Bibliometric analysis

Use this skill for research-landscape questions based on publication metadata.
It does not estimate clinical efficacy, treatment effects, or evidence certainty.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## Execute

The analysis is the managed engine's: it searches PubMed, cleans the records,
builds the networks and bursts and writes its own report and tables. Your work
is to run it, read what it returned, and write the deliverable from that.

1. Settle the topic as controlled biomedical concepts (a long natural-language
   conclusion makes a poor query) and an optional year window. Ask for the topic
   once if the request has none.
2. Call `mcp__evimed__bibliometric_analysis` with `action=capabilities`, then
   `action=start` with only the declared inputs (no `waitSeconds` on either).
   Keep the returned `jobId`: it is the only job id you may write down.
3. Read the result with `action=status` and that `jobId`, `waitSeconds=45`. The
   call returns as soon as the job's state changes, so there is nothing to poll
   on a timer; make a further call only when one has returned with the job still
   running. The engine's own wall clock ends a job that overruns, so keep no call count of your own: stop at a terminal state, or when `updatedAt` has not
   moved for 10 minutes, and write down the state you saw.
4. The engine reports the corpus it analysed (`corpus` in its result: the number
   PubMed matched, the number analysed, whether the set was cut and by what rule)
   and each module's state. Say both in the report: a corpus cut to the bound is a
   sample, stated up front with the year distribution of what was kept
   (`year_census.csv`); when the matched number exceeds the bound, offer a
   narrower query or window.

## When the engine did not run, or computed nothing

If the job did not start, failed, or returned no records, say so plainly in the
reply and in the first lines of the report, with the error the tool returned and
what was searched. Hand over only what tools returned (a `mcp__evimed__literature_search`
record list, labelled with its source and its count). Do not rebuild the
analysis by hand from web pages or scripts and present it as the engine's, and
do not write a report shaped like a finished landscape around no result: with no
engine run, the networks, bursts and frontier sections do not exist, and the
report says each was not produced.

When the engine ran but a module failed, report that module as failed and every
other module's output as it is.

## What the report states, and from where

- The query, the database, the retrieval date, the record count and the cleaning
  rules are the engine's, copied from its result (`methods` in `result.json` and
  `data/search_metadata.json`, plus `report.md`). State the engine's applied
  author-name normalization rule from its human-readable description (for example,
  whether full given names are kept or reduced to initials and whether
  disambiguation is applied), along with the deduplication key, the counting
  unit (records, authorships, distinct name strings), the network thresholds,
  any sampling rule and the clustering seed; never write or assume a
  normalization rule from memory.
- Each concept's search field is read from the query as sent: a term tagged
  `[ti]` was required in the title, `[tiab]` in title or abstract. Describe the
  corpus by those tags, never by what the topic implies.
- A calendar year the retrieval date falls in, or one the engine marks
  incomplete, is labelled partial wherever it appears and is left out of any
  growth rate, peak or direction word.
- What the corpus is about is counted from its records, never paraphrased from
  the query: a query may ask for a concept in titles only or in title or abstract,
  and a record can hold the concept only in its abstract. Count the share of
  titles holding each concept of the query with `corpus_composition.py --records
  <the job's data/cleaned_records.csv> --concept "label=term|term" ...` (the
  helpers are in `$EVIMED_CAPABILITY_SKILLS_DIR/bibliometric-analysis/scripts/`)
  and write the script's numbers with its stated matching rule.
- A count states what it counts (distinct author name strings, authorships,
  records) and a share names its denominator: 14,690 distinct names are not
  14,690 signatures, and an average over records with at least one author is not
  an average over all records.
- A trend or share is read from the table it comes from. A direction word
  (rising, falling, steadily, monotonic) is a claim about that table's rows: write
  it only when the rows show it, and otherwise give the figures.
- The publication trend's direction comes from `data/growth_model.json`
  (`growth_model` in the report), not from comparing counts: the annual percent
  change relative to PubMed's own annual output, with its 95% CI. Write
  "rising" or "falling" only when `trend` says so (the whole interval is on one
  side of 0); `no_clear_trend` is "no clear trend", and `not_tested` is "not
  tested". When `normalization` is `none` PubMed's totals were unreachable: the
  change is a raw count change that indexing growth alone can produce, and the
  sentence says so. Never turn raw counts into a growth rate of your own.
- Lotka's Law is a goodness-of-fit result in `stats.bib_laws.lotka` (`gof`):
  the discrete power-law exponent with its bootstrap interval, the KS distance
  and the bootstrap p. `rejected` and `not_rejected` are the only verdicts, and
  `not_rejected` is never "conforms" or "proves the law". `not_tested`
  (fewer than 50 authors) carries no exponent: say it was not tested. The
  exponent depends on the author-normalisation mode the result names. Bradford
  and Zipf are descriptive; neither earns a conformity verdict.
- A result's narrative sections can be deterministic templates when the model
  call failed (`data/narrative_generation.json`, the `narrative` module in the
  result, and a note at the end of `report.md`). Say which sections those are;
  never present a template section as model-written interpretation.
- A trend word that covers several series ("all rose together") holds for
  every one of them; check each series' first and last complete-year values.
- A measure the engine did not compute (a burst, a frontier ranking, a
  centrality) is written as not computed, with the engine's own reason when it
  gave one and no other. Not computed is not "no burst" or "no hotspot", and an
  absence of a field a measure does not use (term bursts use only years and
  terms) is not its reason.
- A concept group built from a hand-made term list is named by what its terms
  match (titles with observational-design words), not by a broader label.
- Citation, co-authorship, keyword co-occurrence, burst and frontier measures are
  bibliometric signals. They say nothing about study quality, effect or clinical
  importance.

## Deliverables

Write `bibliometric-analysis-report.md` with scope, search strategy, corpus,
methods, trends, networks, topic evolution, frontiers, limits, and links to the
managed figures and tables. Copy each figure and table the report links into the
deliverable's directory and run `check_links.py --document
bibliometric-analysis-report.md` from the same directory; repair every link it lists as missing, by
copying the file or by removing the link. The engine rounds its measures where
it computes them and its own `report.md` renders them to the display convention
every engine report shares (other estimates to three significant figures, p
values to two or three decimals and `<0.001`, percentages to two significant
figures, counts with thousands separators): write numbers as rendered there, and
any other number to the same convention.
Write `bibliometric-analysis-run.json` with the terminal job state (or that no
job ran), corpus count, query, and exact returned artifacts.

## Method priors

The statistics are the engine's; the reading of them is yours, and two shipped
skills carry the method priors for it — load them before you write the results:
`statistical-analysis` (the estimand, assumptions and their diagnostics, effect
sizes with intervals, multiplicity, missing data, sensitivity analyses) and
`stats-integrity` (report the estimate and its uncertainty as the software
produced it; no causal reading the design does not support). The independent
review checks the report against the reporting checklist for this design and
traces every stated result to the job's own output files, so a number typed from
memory comes back as a finding. Write each result from the display value the
engine record gives; rounding is checked, not forbidden.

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
