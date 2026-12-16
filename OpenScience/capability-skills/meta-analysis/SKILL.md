---
name: meta-analysis
description: Run EviMed's automated systematic-review and meta-analysis pipeline and preserve its evidence, calculation, and release-gate contracts.
metadata:
  evimed-agent: meta-analysis
---

# Automated meta-analysis

Use this skill for a systematic review, quantitative evidence synthesis, pairwise
or network meta-analysis, diagnostic-accuracy synthesis, prevalence or incidence
synthesis, dose-response analysis, prognosis, prediction-model performance, or
IPD meta-analysis. The managed MetaAgent combines LLM-assisted evidence work with
deterministic statistical engines. Do not replace its calculated values with a
language-model estimate.

The language of the request decides the job's `outputLanguage` and every
deliverable: Simplified Chinese when the request is in Chinese or names none,
English for an English request. Preserve study titles, identifiers, and
statistical notation.

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

## Scope the question

Make the research question concrete enough to identify population, intervention
or exposure, comparator, outcomes, and eligible study designs, and write all of
them into `topic`: the engine reads that one string, so a comparator or design
restriction stated anywhere else never reaches it. State reasonable assumptions
when they do not materially alter eligibility. If the requested
method is unsupported, preserve MetaAgent's fail-closed result instead of
silently switching to an easier analysis.

Uploaded full texts may be supplied through a workspace-relative PDF directory.
IPD input must be a workspace-relative JSON file. Never use a path outside the
current workspace and never describe an abstract or bibliographic record as
full text.

## Execute

For managed jobs, send `action=start` with only the declared analysis inputs;
omit `waitSeconds` on `start` and `capabilities`. Save the returned `jobId`,
then call `action=status` with that exact id and `waitSeconds=45`.

Record only actual managed worker ids, terminal states and returned artifacts.
If no managed worker ran, distinguish supported in-session interpretation from
managed execution that was not performed. Do not invent a job id, substitute
a platform run/session id, or claim uncomputed managed results. Advisory
bookkeeping notices never justify discarding supported work.


1. Call `mcp__evimed__meta_analysis` with `action=capabilities`. If it is unavailable,
   stop and report the exact deployment precondition.
2. Call it with `action=start`, the complete topic, language, and only the
   applicable optional inputs. Supply `maxPapers` only when the researcher
   explicitly requested a screening cap; an arbitrary small cap can remove
   landmark studies before screening. If no cap was requested, omit it and
   disclose the engine's actual retrieval and screening limits. A named trial
   is a candidate to retrieve and screen against the protocol, not an automatic
   inclusion: report whether its primary report was actually retrieved and
   assessed. Record the returned job id immediately.
   A start with exactly the same request returns the job already running (`data.duplicateOf` names it; no second worker starts) or
   finished for it, and resumes a failed one from its last completed step; if
   you lose the job id, repeat the identical request rather than a reworded one.
   A finished job, whatever its release status, is returned and never run again.
   While a job runs, a different request is refused with the running job's id.
3. Call `action=status` with that job id and `waitSeconds=45`: the call returns
   when the job's state changes or after 45 s, so it is the wait itself - add no
   sleep or interval of your own. A queued or running response is not a completed
   review. Do not manufacture interim study counts, effects, GRADE ratings,
   figures, or conclusions.
   The engine's own wall clock ends a job that overruns, so keep no call count
   of your own. Treat the job as failed only on a terminal failure or when
   `updatedAt` has not moved for 10 minutes, and record the state you observed
   either way.
4. At the terminal response, record the exact `releaseStatus`, artifact paths,
   warnings, blockers, and next actions in `meta-analysis-run.json`. The
   terminal response is the answer to this request. A job that wrote its
   manuscript (`deliverable` true) is delivered whatever its `releaseStatus`:
   `ready` passed every release check; `ready_with_warnings` carries advisory
   findings (style, completeness, bookkeeping) a reader can see; `blocked` means
   a check that protects the reader failed - a pooled number whose study inputs
   were not verified, a pooled result the manuscript does not state as computed,
   a citation number with no reference - so the manuscript is presented as
   unverified, with those findings. Never start the job again, reworded or not,
   to clear a finding or reach a better status: it repeats the retrieval and
   extraction and reproduces the result. The job no longer stops for a request
   it can plan only approximately or for too few studies to pool: it records
   the deviation, or writes the narrative evidence-gap report, and delivers. A
   job that still stops before writing a manuscript says why; report that as
   the finding and do not restate the request to get past it. A failed job names
   the steps it completed and the files it wrote; report them as partial work,
   resume once as its next action says, and never present them as a review.
   The job decides some things without asking, and its `modules` name each:
   studies excluded at full text (unusable text, unresolved design), results
   left out of pooling with the reason their verification gave (the verifier
   judged the comparison ineligible, the source contradicts itself, a number
   was not found, the verifier gave no usable answer), unregistered trials
   counted by their own publication, a protocol that differs from the question
   (which outcome was analysed as primary, which as secondary, and why), and a
   narrative synthesis written because too few studies could be pooled. Name
   each, with its reason in plain words, in the limitations; a left-out result
   was not pooled.

MetaAgent may legitimately conclude that quantitative synthesis is impossible
or that direct evidence is absent. Report that result as an evidence gap, not as
evidence of no effect. Keep source-acquired facts, extracted values, deterministic
calculations, LLM interpretations, and unresolved review items distinguishable.

## Deliverables

**The engine's manuscript is the review.** When the job is terminal and wrote
one, hand it over at once with `present` — the manuscript, its forest plots and
its GRADE summary, as the engine wrote them — and answer the person's questions
about it from its own files. Never regenerate, re-narrate or restyle the
manuscript or any of its sections in the conversation: rewriting it took about
nine minutes on a measured run and added nothing the engine had not written.
A defect you find in it is named in the cover below, not fixed by a rewrite.
For practice advice in it, read [practice implications](references/practice-implications.md).

Write `meta-analysis-report.md` as a short cover over that manuscript (about
one page), a navigation and interpretation layer, not a second review:
question, protocol scope, search and eligibility summary, synthesis method,
primary results, certainty, limitations, and, in plain words, whether the
engine's own manuscript is ready for release and why not - each finding of
`package/release_decision.json` (its failed and warning gates, with their
details and locations) said as what it means for the reader. Every numerical
claim must match the generated artifacts and every evidence claim must remain
traceable. Every count and total - records, exclusions, studies, participants -
is copied from the engine's records (the project's `prisma_flow.json` and
`package/evidence_accounting.json`, which also states whether the counts add
up), never added up in the report. Release and blocker codes, job ids,
file paths and field names are bookkeeping for `meta-analysis-run.json` and
`revision-notes.md`, not for the reader; nor does the report carry author,
funding or conflict-of-interest declarations - the run is not an author.

Preserve evidence statuses when compressing the accounting into prose: rows
with unconfirmed quotes are not verified results, while a verified row omitted
to avoid duplication is a different case. Raw database retrieval counts and
post-deduplication flow counts use different denominators; state each scope
separately unless a recorded mapping establishes their overlap. Keep usable
analyses while describing these limits, without inventing an adjudication step.

**Every prespecified outcome.** The protocol's outcomes are the review's
commitment. The cover gives each one its fate, read from the analysis
directory's `synthesis_result.json` (the primary estimate and the other
outcomes beside it): pooled, with its estimate; or not pooled, with the reason
the engine recorded — no included study reported it, one study reported it, or
the results formed no eligible analysis set. An outcome that was not pooled is
an evidence gap stated as such, never omitted and never computed by hand. A
review that pooled one of three outcomes says so in its first lines.

**Trials, not reports.** Studies, participants and contrasts are counted by
trial. A protocol, its main report, companion and subgroup papers and a
correction are one trial; the engine recognises them by registration or trial
name and lets one report contribute each comparison of a trial, naming the
others it left out in its `modules`. A
multi-arm trial's shared control enters a pooled analysis once, with its arms'
covariance, or the extra contrast is left out; describe what the engine did,
never split or reuse a control group yourself.

**Certainty.** The unattended job rates only the GRADE domains code can compute
(for instance inconsistency and imprecision) and records the rest as not
assessed, with no downgrade applied. Read `method_certainty.json` in the
project's analysis directory: where an outcome's `certainty_basis` is
`assessed_domains_only`, state its certainty as a partial rating from the
domains assessed, name each domain in `domains_not_assessed` in plain words, and
say that no downgrade was applied for it. A judgement the person supplied
(indirectness, a minimal important difference) is reported as theirs beside the
engine's rating, never folded into it.

**Search cut.** A very large search is screened up to a relevance cut that the
PRISMA flow states as records not screened; say in the report that the review
screened the most relevant records up to that cut, with its number from
`prisma_flow.json`.

**Figures and links.** The engine writes its figures under the project path.
Link each one by its workspace path, or copy it into this deliverable's
directory and link the copy; before delivering, run
`python3 scripts/report_links.py meta-analysis-report.md` and resolve every
target it lists as missing.

**When nothing was analysed.** If the job did not start, failed, or pooled
nothing, say so in the reply and in the report's first lines, hand over the
files that exist (a narrative evidence-gap report is one), and do not write a
report shaped like a finished meta-analysis around an absent result.

Write `meta-analysis-run.json` with the job id, terminal job status, release
status, project path, returned artifacts, warnings or blockers, and the retrieval
time. Do not claim completion until both files exist and the managed job is
terminal. This is research evidence synthesis, not an individual treatment
recommendation.

## Method priors

The statistics are the engine's; the reading of them is yours, and two shipped
skills carry the method priors for it — load them before you write the results:
`statistical-analysis` (the estimand, assumptions and their diagnostics, effect
sizes with intervals, multiplicity, missing data, sensitivity analyses) and
`stats-integrity` (report the estimate and its uncertainty as the software
produced it; no causal reading the design does not support). The independent
review checks the report against the reporting checklist for this design and
traces every stated result to the job's own output files. Write each result from
the engine's display value; rounding is checked, not forbidden.

Choose effect measure from the research question and estimand; differences in
baseline risk can affect interpretation on both relative and absolute scales.
Different sample sizes or observed control rates alone do not establish
between-study effect heterogeneity or justify a random-effects model. Explain
clinical and methodological variation and the assumptions behind the model.
With few studies, a low I² or a nonsignificant Q does not establish homogeneity.
In leave-one-out analyses compare effect estimates and intervals, not merely
whether each p value crosses 0.05; removing data changes precision.

## Before delivering: two fixed steps

Both run on the finished cover (`meta-analysis-report.md`), never on the
engine's manuscript, in this order, every time. They are steps
of this capability, not options the run weighs — a pass that happens only when
the model remembers it is a pass that happens on the easy runs and not the hard
ones.

1. **`traceability-review`** — run by a fresh reviewer, never the writer: every
   citation resolves, no number appears in prose without a source in the
   artifacts, and every figure or table matches the code that produced it. The
   reviewer returns the flagged sentences; the writer repairs each as an edit of
   that sentence, and the report is not re-emitted. Findings are repaired before
   the next step, not after: humanizing prose around a citation that does not
   resolve only makes the defect read better.
2. **`manuscript-humanize`** — register cleanup as edits of the flagged spans
   only, with every quotation, number, citation index and claim marker
   byte-identical. Load the language-matched upstream rules it names. It is the
   last thing that touches the document.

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
