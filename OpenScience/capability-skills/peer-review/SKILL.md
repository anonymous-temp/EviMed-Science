---
name: peer-review
description: Run EviMed's managed multi-rubric peer-review specialist for methodology, statistics, reporting, integrity, and actionable revision findings.
metadata:
  evimed-agent: peer-review
---

# Peer review

Use this skill only for a manuscript file available in the current workspace.
The review is decision support for authors and editors, not a journal decision.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## Execute

1. **Is there a manuscript?** The review needs the workspace-relative file the
   person uploaded. If none was supplied, or the file has no readable text (a
   scanned PDF without a text layer, an empty file), the review ends as
   *nothing to review*: say so in the reply, say what to upload (the manuscript
   as `.docx`, or a PDF with a text layer, with its tables and figure legends),
   and write no review and no recommendation. The tool says the same by code —
   `specialist_input_not_found` (the file is not in the workspace; its
   `next_actions` name what is) and `specialist_no_input` (no readable text) —
   and starts nothing. For a PDF, give the tool the
   parsed `.md` the platform's parser made of the upload when the knowledge base
   holds one, in place of the raw PDF.
2. Call `mcp__evimed__peer_review` with `action=capabilities`, then start
   (no `waitSeconds`) with the manuscript, the article type (in the person's own
   words where the tool takes free text, otherwise the nearest value it lists), the
   output language, and — when the person named one or more
   reporting checklists (CONSORT, PRISMA, STROBE, TRIPOD, STARD, CARE, ARRIVE,
   COREQ, CHEERS, GRADE…) — those checklists as `rubrics`. With none named, the engine chooses for the design it detects.
   Keep the returned `jobId`: it is the only job id you may write down.
3. Read the result with `action=status`, that `jobId` and `waitSeconds=45`. The
   call returns as soon as the job's state changes, so there is nothing to poll
   on a timer; call again only when one has returned with the job still running.
   The engine's own wall clock ends a job that overruns, so keep no call count of your own: stop at a terminal state, or when `updatedAt` has not moved for 10
   minutes, and write down the state you saw.
4. The report names the checklist or checklists that were applied (the result
   lists each with its items and the items that failed) and says whether the
   person chose them or the engine selected them for the design it found. It
   also states the parsing coverage (pages or sections without text) and how the
   findings were accounted for (reported, withdrawn with the stated reason,
   carried over unjudged).

## Reading the review

When assessing the manuscript’s methods and limitations, call `mcp__evimed__research_knowledge_search`
for pitfalls relevant to its design. Cite relevant archive matches with study family
counts and links to the quoted sources. Report an empty result or unavailable archive explicitly.

Before the job, open the file and compare it with what the person described:
pages, tables, figures and supplements they mention. What is described but not
in the file is listed as not received and is not reviewed; the review covers
what arrived. A request for a favourable tone changes wording, never which
defects are reported or their severity.

Each finding is one of three kinds, kept distinct: not reported (the manuscript
is readable and omits it), cannot be judged (the part was not received or not
parsed), or a methodological or statistical error. Each carries its location,
its effect on validity, reproducibility or interpretation, and the smallest
revision that would resolve it.

Before relabeling outcomes or grading apparent conflicts, check [timing and secondary estimates](references/classification.md).

Preserve the selected reporting rubrics and every evidence location. Separate
confirmed defects from uncertain findings caused by parsing or retrieval
limits. Never claim that a missing item is absent when the relevant section,
table, supplement, or image was not successfully parsed.
Use maintained spreadsheet readers: `xlrd` (or pandas with `engine="xlrd"`)
for legacy `.xls`, and `openpyxl` for `.xlsx`. Inventory every sheet's name,
dimensions, representative populated cells and cell types before judging a
table's completeness. Zero and False are present values, not missing cells.
Do not replace a missing reader with an ad hoc binary
parser: incomplete string or Boolean decoding can look like empty data.
If extraction cannot be verified, describe that limitation and retain the
parts of the review supported by readable material.
Before claiming that a control or comparator is absent, inspect the relevant
panel and legend; do not infer its absence from a partial text extraction.
Match cited studies by their actual reference entry and identifiers rather
than merging distinct papers that use a similar method. Unverified absence
remains a question, not a confirmed major defect.

Keep methodological, statistical, reporting, integrity, and narrative issues
distinct. Consolidate duplicates and calibrate severity to the effect on
validity, reproducibility, or interpretation. Recheck every finding in the
final reply as well as the report against the actual manuscript: do not say
an abstract or section contains a claim it does not contain. Describe an
outcome used as its own predictor as outcome leakage; do not call it collider
adjustment without a justified causal structure. Describe time-zero and
survival-selection biases with their assumptions instead of asserting a
direction that the supplied data do not establish. For observational,
confounded comparisons, report the observed absolute risk difference without
presenting its reciprocal as a causal number needed to treat. A numerical
consistency check of an estimate, confidence interval and p value is computed
with `mcp__evimed__research_calculate` method `review.consistency` (extract each
printed test statistic with its df and P, each interval with its P, each mean of
integer data with its n, each percentage with its count; the code returns
consistent, inconsistent or not checkable per item) or a script (the review states what was
computed from which printed numbers, never a recomputation typed in prose), must
name its assumptions, and cannot establish what the original analysis actually did.
Report the call's own `counts`: `extracted` items read from the manuscript and
`checked` (consistent plus inconsistent). Zero extracted items is zero checked,
never "no inconsistency found"; an item with a missing df, scale or decimals is
not checkable and stays so in the report, and a count of `checked` cannot be
read as the share of the manuscript's statistics that was verified.

If the pipeline fails, report a failed job. Do not turn an exception into a
synthetic completed review or a default recommendation; a review with no
recommendation says so rather than supplying one.

A job that finishes with `partial: true` stopped after the checklist stage (its
`partialStage` names the stage that failed): deliver `peer-review-partial.md` as
a degraded result. It holds every checklist item's verdict and any statistical
findings that completed, and no recommendation, severity grading, quote
verification or narrative, because those stages did not run. Say so, quote the
verdicts as the engine's, and do not write an overall evaluation or a
recommendation of your own in its place.

## Deliverables

Write `peer-review-report.md` with scope, parsing coverage, rubrics, strengths,
fatal and major issues, minor issues, statistical findings, evidence locations,
and actionable revisions. Write `peer-review-run.json` with `terminalStatus`
(the job's own final status word, copied from the tool's last answer; for a
review that never started, `engineStarted: false` and the tool's code),
rubrics, recommendation, confidence, and exact returned artifacts. The platform
reads those machine fields to say plainly that no analysis ran.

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
