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

For resumption, rechallenge or dose adjustment, read the cited source text and
keep every condition with the action, including any recovery threshold. Omit
the instruction if the text is incomplete. If currency is unverified, omit it
or mark it there as historical and unverified. Check [label conditions](references/endpoints.md).

## Show results as they come

This work takes many minutes. The person sees early what is under way and gets each sound result as soon as it exists; the full deliverable still arrives at the end. A form, length or file type the person asked for overrides these defaults.

1. When the work has several stages the person would want to follow, track them with `todo_write`: as many steps as the work actually has, each ticked off as it finishes.
2. Once there is something sourced to say — what is already known about the question, the first sources read — give a first look in a few plain sentences and say that the full result follows (「先给初步看法，完整结果完成后更新」). It carries no number and no advice that a source you read or a tool you ran does not give, and it names nothing internal. With nothing sourced yet, say what is under way instead of writing one. While an engine job runs, the first look is the question as the job received it and the stage it reports, never an interim result it has not written.
3. Hand over each file that stands on its own with `present` the moment it exists — tables, extracted data, computed results and figures before the prose about them — and the full deliverable at the end. Without `present` (a delegated part of a larger plan), name those files in your reply. A file already handed over is rewritten only when its inputs or the request changed.
4. The full result replaces the first look; where they differ, say what changed, without repeating what did not.

Clarify the drug, target population, adverse event, geography, database, and
analysis period only when they materially change the result. Otherwise state
reasonable assumptions and proceed.

Unless the user requests another language, conduct the interaction and write
all deliverables in Simplified Chinese. Preserve official product names,
database fields, statistical symbols, identifiers, and source titles where
translation would reduce traceability.

Normalize drug and event terms before querying, and send several endpoints to one job; read [query terms and endpoints](references/endpoints.md). Prefer traceable evidence with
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
it is the wait itself. Add no extra sleep. Stop on a terminal response, the
engine deadline, or ten minutes without a change to `updatedAt`. Report the last
observed state. A stale response alone does not prove a terminal failure.

The managed job is the source of record for signals. The screening tool returns `data.signal` (the managed engine's own rule: at least three cases and either a ROR whose interval lower bound exceeds 1 or PRR ≥ 2 with a Yates chi-square ≥ 4; no continuity correction is applied: a ratio that a zero cell leaves undefined is not estimable, a warning names it and the verdict is withheld (`data.signal.isSignal` null), never reported as negative; a table with no cases is not estimable; the shrunk IC and its IC025 come with the crude IC) and `data.signalRule`, which states that rule and that drug matching is on the reported product name (`medicinalproduct`), not the generic name: say both in the report. A broad endpoint is passed to the job as an explicit list of preferred terms; the job returns each term's row, the pooled `user-pooled` row and the overlap between terms, and the pooled row is a report-level endpoint, not a sum of the term rows. `mcp__evimed__adr_signal_analysis` is a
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
never added up by hand.

Time-to-onset. Read `timeToOnsetAvailable` in the job result
(`time_to_onset_available` in a class-analysis result) before writing about onset.
True means the engine computed an onset analysis (Weibull shape on a schema-v3
frozen snapshot): report that result with its own method and the cases that had
a usable onset date, and no onset claim beyond it. False or absent means it was
not computed: the single-drug signal job gives report counts by year of receipt,
and the report presents them as that, never as an onset distribution. Do not
say onset cannot be computed when the flag is true, and do not describe an
onset result when it is false.

Robust signal versus screening hit. The job's `signal` flag is a union rule, the
most sensitive and least specific choice, and the automatic panel draws on up to
100 candidate preferred terms. Read `signalConcordance` (also in
`signal-provenance.json` and the report's "信号一致性" block): how many PTs were
screened, how many pass each criterion (ROR lower bound above 1 with at least 3
cases, Evans, IC025 above 0, EB05 at least 2) and how many pass all four. State
the screened count with the signal count; call a pair that passes the union rule
but not IC025 and EB05 a screening hit, not a robust signal. The counts carry no
multiplicity adjustment, and a frozen snapshot's EB05 and a live run's EB05 do not
share a prior (`eb05_prior`). Say which deduplication tier the counts have
(`dedup_tier`): a frozen snapshot keeps the latest case version; live openFDA has
no case-level deduplication, so one case reported by several manufacturers can
be counted more than once.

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

Same-indication stratum. `indication` is optional and takes one English MedDRA
indication term (the indications listed in the drug's case profile are the
usual source). Pass it when the person or protocol asks for a same-indication
comparison, or when confounding by indication is the question that decides the
reading; without it the job sends no stratum query. The job keeps the main
table and adds to each row a second 2×2 over the same report set restricted to
reports that list the indication: the drug set, the background and N are all
restricted, so the stratum never borrows the whole-database denominator. The
restriction is report-level (the indication may belong to another drug in the
report) and live-tier only. Present it as a sensitivity analysis beside the
main row, never in its place. Say in words what the stratum's and each row's
status mean — computed; no exposed report with that indication; no comparator
reports; counts that did not form a consistent subset and were dropped; not
estimable because no report in the stratum carries the term; failed; or not
computed on a frozen snapshot or for a non-English term — and never fill a
missing stratum estimate yourself or read a non-estimable stratum as no
signal. A signal that weakens within the stratum is consistent with confounding
by indication but does not prove it: the stratum is smaller, its intervals are
wider, and it does not control severity, co-medication or reporting motives.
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
On the live tier the job's exposure set is the union of three drug-name fields
(standardized generic name, reporter-supplied active substance, product name);
`drug_coverage` gives each field's count alone and the union, and the report
quotes it as the job states it.

Each signal row carries `pt_category` and `clinical_signal`. `is_signal` is the
statistical rule alone; `clinical_signal` is true only when the term is also an
adverse reaction, not a product issue, medication error, use circumstance, lack
of efficacy, non-specific outcome (such as death) or the disease's own course.
Present a non-reaction row by its category, never as a drug-safety finding;
a term the person asked for is reported either way. A label-check verdict of
`undetermined` means the term was not found in the excerpt of the label the
check read: write it as not determined, never as absent from the label.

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
