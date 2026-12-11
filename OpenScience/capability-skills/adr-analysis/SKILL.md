---
name: adr-analysis
description: Use for pharmacovigilance, adverse-event signal analysis, or a structured drug-safety evidence report.
metadata:
  evimed-agent: adr-analysis
---

# Drug safety analysis

Use this skill when the research question concerns suspected adverse reactions,
pharmacovigilance databases, disproportionality signals, label comparison, or a
drug-safety evidence synthesis. Do not use it to make an individual treatment
decision or to claim that a statistical signal proves causality. A
disproportionality signal is a hypothesis generated from spontaneous reports:
it is never an incidence, a risk or a causal probability, and a table of such
signals gives no direction to regulators, prescribers or monitoring plans - the
report states the signals and their limits and stops there.

## Show results as they come

This work takes many minutes; the person sees its shape and its first findings early, not only at the end.

1. Open with a short step list (`todo_write`, five to eight steps in the person's language) and tick each step off as it finishes.
2. As soon as there is something worth reading — what is already known about the question, the first sources read — say it in a few plain sentences, and say that it is a first look and the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply.
4. The full result replaces the first look; where they differ, say what changed.

Clarify the drug, target population, adverse event, geography, database, and
analysis period only when they materially change the result. Otherwise state
reasonable assumptions and proceed.

Unless the user requests another language, conduct the interaction and write
all deliverables in Simplified Chinese. Preserve official product names,
database fields, statistical symbols, identifiers, and source titles where
translation would reduce traceability.

Normalize drug and event terms before querying. Prefer traceable evidence with
stable source identifiers and retrieval dates. Separate spontaneous-reporting
signals from clinical evidence, describe important limitations, and never infer
incidence from a reporting database. Use the declared EviMed tools only; do not
substitute unverified figures from memory.


For managed jobs, send `action=start` with only the declared analysis inputs;
omit `waitSeconds` on `start` and `capabilities`. Save the returned `jobId`,
then call `action=status` with that exact id and `waitSeconds=45`.

Record only actual managed worker ids, terminal states and returned artifacts.
If no managed worker ran, distinguish supported in-session interpretation from
managed execution that was not performed. Do not invent a job id, substitute
a platform run/session id, or claim uncomputed managed results. Advisory
bookkeeping notices never justify discarding supported work.

For an open-domain request that asks for a drug-safety analysis or structured
pharmacovigilance report, call `mcp__evimed__drug_safety_analysis` with
`action=capabilities`, then start the managed job with the drug and optional
reaction terms. Record its job id and call `action=status` with `waitSeconds=45`
until terminal: the call returns when the job's state changes or after 45 s, so
it is the wait itself - add no sleep or interval of your own. The job takes
20–40 minutes, so about 55 status calls bound the wait; stop calling when that
budget is spent and report the last state observed. Treat the job as failed only
on a terminal failure or when `updatedAt` has not moved for 10 minutes, and
record the state you observed either way.

The managed job is the source of record for signals. The screening tool returns `data.signal` (the managed engine's own rule: at least three cases and either a ROR whose interval lower bound exceeds 1 or PRR ≥ 2 with a Yates chi-square ≥ 4; a table with a zero cell is corrected and says so in `data.zeroCellCorrection`, one with no cases is not estimable) and `data.signalRule`, which states that rule and that drug matching is on the reported product name (`medicinalproduct`), not the generic name: say both in the report. A broad endpoint is passed to the job as an explicit list of preferred terms; the job returns each term's row, the pooled `user-pooled` row and the overlap between terms, and the pooled row is a report-level endpoint, not a sum of the term rows. `mcp__evimed__adr_signal_analysis` is a
screening read: its counts follow the scope in the `countScope` it returns
(suspect-role reports only, the exact preferred term, one date window for all
four cells), which can differ from the job's drug-name, alias and role scope, so
a screening count never replaces or is mixed into the job's table and is
labelled as a screening count wherever it is quoted. `mcp__evimed__adr_case_query` lists a
capped sample of reports; it is not a count and not a sample of the whole.

Endpoint terms. A broad endpoint (肝损伤, 心脏安全性) is not one preferred term:
pass an explicit list of MedDRA preferred terms for it (or the narrow-scope
terms of the relevant SMQ) and report each term's signal, and a pooled
report-level count only where the job or tool returns one; the pooled figure is
never added up by hand. Time-to-onset is not computed by this workflow: the
engine gives report counts by year of receipt, and the report presents them as
that and not as onset distribution.

Comparing two drugs. A comparison request is answered by running both drugs on
an identical preferred-term list, date window and role scope and presenting each
ROR with its interval against the same background side by side. Disproportionality
cannot rank two drugs' risk and the active-comparator design that could is not
computed here; say that in the report as a limit of the method, not as a
refusal.
When the user or protocol declares aliases, exact FAERS role codes,
administration routes, a target study window, or a wider background window,
pass them as `drugAliases`, `suspectRoles`, `administrationRoutes`,
`studyDateFrom`/`studyDateTo`, and
`backgroundDateFrom`/`backgroundDateTo`. Do not invent these scope controls;
the background window must contain the target window.
The language model may explain the returned findings, but must not replace the
specialist's case retrieval, statistics, evidence search, or report artifacts.
Before interpreting a completed run, inspect `data_source`, `suspect_binding`,
`suspect_roles`, `administration_routes`, `study_date_from`, `study_date_to`,
`background_date_from`, `background_date_to`, `snapshot_id`,
`gps_prior_fitted`, and `gps_prior_id`. Preserve these provenance fields in the
answer whenever they affect reproducibility or the strength of a conclusion.
An `openfda_live` result with
`suspect_binding=report_contains_suspect_approximation` is a report-level
approximation: never describe it as PS-only or as same-drug-object binding. A
`frozen_faers` result is only reproducible within its declared snapshot,
aliases, roles, date range, and deduplication rules. If `gps_prior_fitted` is
false, describe EBGM/EB05 as exploratory output from an unfitted starting
prior; never call it a paper-grade or full-matrix empirical-Bayes fit.

When the declared safety, label, or literature adapters leave a material gap,
use `mcp__evimed__data_source_catalog` to select a relevant active source and then
`mcp__evimed__biomedical_source_search`. Do not query unrelated databases merely to
increase source count.

Use `mcp__evimed__pharmacy_reference_search` only when a configured private reference
can clarify a drug alias, route, dose-risk rule, interaction, monitoring item,
or special-population screening hypothesis. Its rows may be institution-specific
and are not current clinical authority. Verify every material rule against the
current official label, guideline, pharmacopoeia, and local governance policy;
an unavailable or empty private index is an evidence gap, not a negative finding.

For a material current approval, label, withdrawal or availability claim, compare the exact product and jurisdiction against subsequent regulator decisions and the latest available official label as of the decision date. A dated label or search result is not proof that it remains current; if verification is unavailable, retain it as dated evidence and state that present status is unconfirmed. Never infer product availability from another medicine’s label wording.

The public literature search returns bibliographic metadata unless it explicitly
includes abstract or full-text fields. Do not assign study design or evidence
level, summarize findings, or claim an outcome from titles alone.

Write the research narrative to `safety-report.md` and the structured signal
table to `signals.csv`. Cite every material
evidence claim and label unavailable or conflicting evidence explicitly.

When nothing was analysed - the job did not start, failed, or returned no
computed signal - say so in the reply and in the report's first lines, hand over
the files that exist, and do not write a report shaped like a finished
analysis around an absent result.

Keep case counts, ROR, PRR, IC, EBGM, confidence intervals, suppression rules,
and analysis periods exactly aligned with the adapter output. A zero or missing
cell, unavailable database, duplicate report, indication bias, stimulated
reporting, or concomitant medicine can materially change interpretation. Do not
convert any disproportionality metric into incidence, relative risk, or causal
probability, and do not combine metrics from incompatible databases as though
they shared one denominator.

Numbers in prose and tables are the engine's display strings. `signals.csv`
carries each raw value at full precision and, in its `*_display` columns, what
a report states: ratios (ROR, PRR, EBGM) and their intervals to two decimals,
chi-square, IC and the expected count to three significant figures, counts with
thousands separators, with IC025 and EB05 at their estimate's decimals. Write
those strings as they are; the raw values are for machines. A number the engine
does not display is written to the same convention, never with more digits.
`signal-provenance.json` states how every derived column is computed
(`formulas`: the expected count is (a+b)(a+c)/N on the uncorrected cells):
state the method from it and never reconstruct one. For a live openFDA run,
`openfda_last_updated` is the FAERS release the counts came from; report it as
the data date beside the retrieval date.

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

## Before delivering: two fixed steps

Both run on the finished deliverable, in this order, every time. They are steps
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
- Write in the language of the user's request: a brief written in English gets
  an English deliverable.
